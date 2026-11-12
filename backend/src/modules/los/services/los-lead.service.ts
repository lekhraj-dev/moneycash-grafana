import { BadRequestException, ConflictException, Injectable, InternalServerErrorException, Logger, NotFoundException } from '@nestjs/common';
import type { Response } from 'express';
import { LeadAttributionChannel, LeadSourceType, Prisma, type PrismaClient } from '@prisma/client';
import { BUREAU_FETCHED } from '../../../common/constants/bureau-fetch.constants';
import { LEAD_STATUS } from '../../../common/constants/lead.constants';
import { REJECTION_REASON, toRejectionReasonDto } from '../../../common/constants/rejection-reason.constants';
import { kfsLenderCodesFromFilter, nbfcPartnerFromCode } from '../../../common/constants/loan-document.constants';
import { PAN_VERIFIED } from '../../../common/constants/pan-verification.constants';
import { attributionOwnerSourceLabel } from '../../../common/lead/lead-attribution.util';
import { generateLeadNumber } from '../../../common/loan/application-number.util';
import { customerHasOpenLoan } from '../../../common/loan/customer-open-loan.util';
import { CustomerTypeService } from '../../../common/customer-type/customer-type.service';
import { resolveCustomerTypeForNewLead } from '../../../common/loan/customer-recurring-status.util';
import { loadBreSettings } from '../../../common/bre/bre-settings.loader';
import { PreBreCheckService } from '../../../common/bre/pre-bre-check.service';
import { BureauReportPdfService } from '../../../common/cibil/bureau-report-pdf.service';
import { CibilCreditAssessmentService } from '../../../common/cibil/cibil-credit-assessment.service';
import { KycFilesService } from '../../../common/kyc/kyc-files.service';
import { SmsService } from '../../../common/sms/sms.service';
import { PrismaService } from '../../../prisma/prisma.service';
import { formatLosPersonName } from '../format-los-person-name';
import { streamXlsxWorkbook, type SimpleXlsxCell } from '../../../common/xlsx/simple-xlsx';
import { panNsdlVendorServiceNames } from '../../../common/vendor/pan-nsdl-snapshot.util';
import { resolveCibilVendorDisplayName } from '../../../common/vendor/cibil-vendor.util';
import {
  exportNumberRangeBounds,
  parseExportDatetimeRange,
  parseExportMultiSelect,
  parseExportNumberRange,
  requireAtLeastOneExportFilter,
} from '../../../common/xlsx/export-row-filter.util';
import type { ExportLeadsQueryDto, ListLeadsQueryDto } from '../los-data.controller';

function displayName(name: string, custom: string | null): string {
  return (custom?.trim() || name).trim();
}

/** Start and end of the current calendar day in Asia/Kolkata. */
function istDayBounds(now = new Date()): { gte: Date; lt: Date } {
  const day = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  const gte = new Date(`${day}T00:00:00+05:30`);
  return { gte, lt: new Date(gte.getTime() + 24 * 60 * 60 * 1000) };
}

function panVerifiedStatusLabel(code: number): string {
  switch (code) {
    case PAN_VERIFIED.NOT_CHECKED:
      return 'Not checked';
    case PAN_VERIFIED.VERIFIED:
      return 'Verified';
    case PAN_VERIFIED.NOT_VERIFIED:
      return 'Not verified';
    case PAN_VERIFIED.API_FAILURE:
      return 'API failure';
    case PAN_VERIFIED.API_DISABLED:
      return 'Disabled';
    default:
      return `Unknown (${code})`;
  }
}

function bureauFetchedStatusLabel(code: number): string {
  switch (code) {
    case BUREAU_FETCHED.NOT_FETCHED:
      return 'Not fetched';
    case BUREAU_FETCHED.SUCCESS:
      return 'Fetched';
    case BUREAU_FETCHED.FAILED:
      return 'Failed';
    default:
      return `Unknown (${code})`;
  }
}

/** Reads PAN NSDL `data.nameMatch` from a stored vendor_api_log payload. */
function extractNsdlNameMatch(payload: unknown): boolean | null {
  if (!payload || typeof payload !== 'object') return null;
  const root = payload as Record<string, unknown>;
  const data = root.data;
  const nested =
    data && typeof data === 'object' && !Array.isArray(data)
      ? (data as Record<string, unknown>).nameMatch
      : undefined;
  const value = nested ?? root.nameMatch;
  return typeof value === 'boolean' ? value : null;
}

function toExcelDate(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const parsed = new Date(iso);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

function toExcelNumber(value: string | number | null | undefined): number | null {
  if (value == null || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function leadSourceLabel(lead: {
  ownerSource: string | null;
  sourceName: string | null;
  sourceType: string | null;
  utmSource: string | null;
  utmMedium: string | null;
}): string | null {
  if (lead.ownerSource) return lead.ownerSource;
  if (lead.sourceName) {
    return lead.sourceType ? `${lead.sourceName} · ${lead.sourceType}` : lead.sourceName;
  }
  if (lead.utmSource) {
    return lead.utmMedium ? `${lead.utmSource} · ${lead.utmMedium}` : lead.utmSource;
  }
  return null;
}

/** Matches the grid's `"City, ST"` label, and a partial city or state code while typing. */
function cityContainsFilter(text: string): Prisma.LeadWhereInput {
  const comma = text.lastIndexOf(',');
  if (comma > 0) {
    const name = text.slice(0, comma).trim();
    const code = text.slice(comma + 1).trim();
    const and: Prisma.LeadWhereInput[] = [];
    if (name) and.push({ leadDetail: { city: { name: { contains: name } } } });
    if (code) and.push({ leadDetail: { city: { state: { code: { contains: code } } } } });
    return and.length === 1 ? and[0]! : { AND: and };
  }
  return {
    OR: [
      { leadDetail: { city: { name: { contains: text } } } },
      { leadDetail: { city: { state: { code: { contains: text } } } } },
    ],
  };
}

const LEAD_SOURCE_TYPES = Object.values(LeadSourceType);

function sourceFieldContains(text: string): Prisma.LeadWhereInput {
  const lower = text.toLowerCase();
  const types = LEAD_SOURCE_TYPES.filter((value) => value.toLowerCase().includes(lower));
  const or: Prisma.LeadWhereInput[] = [
    { source: { name: { contains: text } } },
    { attributionUtm: { utmSource: { contains: text } } },
    { attributionUtm: { utmMedium: { contains: text } } },
    { latestSource: { contains: text } },
    { previousOwnerSource: { contains: text } },
  ];
  if ('repeat'.includes(lower)) or.push({ attributionChannel: LeadAttributionChannel.REPEAT });
  if ('organic'.includes(lower)) or.push({ attributionChannel: LeadAttributionChannel.ORGANIC });
  if ('marketing'.includes(lower)) or.push({ attributionChannel: LeadAttributionChannel.MARKETING });
  if (types.length > 0) or.push({ source: { type: { in: types } } });
  return { OR: or };
}

/** Matches the grid source label, including rows shown as Unattributed. */
function sourceContainsFilter(text: string): Prisma.LeadWhereInput {
  const parts = text.split('·').map((part) => part.trim()).filter(Boolean);
  const clauses: Prisma.LeadWhereInput[] = [];
  if (parts.length >= 2) clauses.push({ AND: parts.map(sourceFieldContains) });
  else if (parts.length === 1) clauses.push(sourceFieldContains(parts[0]!));
  if ('unattributed'.includes(text.toLowerCase())) {
    clauses.push({
      sourceId: null,
      attributionUtmId: null,
      attributionChannel: LeadAttributionChannel.MARKETING,
    });
  }
  if (clauses.length === 0) return {};
  return clauses.length === 1 ? clauses[0]! : { OR: clauses };
}

const LEAD_LIST_SORT: Record<string, (dir: Prisma.SortOrder) => Prisma.LeadOrderByWithRelationInput> = {
  'lead-id': (dir) => ({ leadNumber: dir }),
  mobile: (dir) => ({ customer: { mobileNumber: dir } }),
  customer: (dir) => ({ leadDetail: { fullName: dir } }),
  'pan-number': (dir) => ({ leadDetail: { panNumber: dir } }),
  occupation: (dir) => ({ leadDetail: { occupation: { name: dir } } }),
  city: (dir) => ({ leadDetail: { city: { name: dir } } }),
  cibil: (dir) => ({ leadDetail: { bureauReport: { cibilScore: dir } } }),
  customerType: (dir) => ({ customerType: { displayName: dir } }),
  'pan-verified': (dir) => ({ leadDetail: { panVerified: dir } }),
  status: (dir) => ({ leadStatus: { displayName: dir } }),
  reason: (dir) => ({ rejectionReason: { name: dir } }),
  reasonNote: (dir) => ({ leadStatusNote: dir }),
  source: (dir) => ({ source: { name: dir } }),
  created: (dir) => ({ createdAt: dir }),
};

function leadListOrderBy(
  sortBy: string | undefined,
  sortDir: 'asc' | 'desc' | undefined,
): Prisma.LeadOrderByWithRelationInput[] {
  const dir: Prisma.SortOrder = sortDir === 'asc' ? 'asc' : 'desc';
  const primary = LEAD_LIST_SORT[sortBy ?? 'created']?.(dir) ?? { createdAt: dir };
  return [primary, { id: dir }];
}

/** Batch size for the export's cursor-paged fetch. */
const EXPORT_BATCH_SIZE = 200;

const LEAD_DUMP_HEADERS = [
  'Lead ID',
  'Application ID',
  'Name',
  'Mobile',
  'Email',
  'PAN',
  'PAN verified',
  'CIBIL score',
  'Occupation',
  'City',
  'Customer type',
  'NBFC',
  'Status',
  'Rejection reason',
  'Rejection note',
  'Source',
  'Source type',
  'Channel',
  'Owner source',
  'UTM source',
  'UTM medium',
  'UTM campaign',
  'Latest source',
  'Latest medium',
  'Latest campaign',
  'Latest UTM at',
  'Previous owner source',
  'Owner changed at',
  'Created',
  'Last modified',
  'Lead UUID',
  'Customer UUID',
] as const;

@Injectable()
export class LosLeadService {
  private readonly logger = new Logger(LosLeadService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly customerTypeService: CustomerTypeService,
    private readonly bureauReportPdf: BureauReportPdfService,
    private readonly kycFiles: KycFilesService,
    private readonly cibilCreditAssessment: CibilCreditAssessmentService,
    private readonly preBreCheck: PreBreCheckService,
    private readonly sms: SmsService,
  ) {}

  private readonly leadListInclude = {
    customerType: { select: { customerTypeKey: true, displayName: true } },
    customer: { select: { uuid: true, mobileNumber: true } },
    leadStatus: { select: { name: true, displayName: true } },
    rejectionReason: { select: { name: true } },
    source: { select: { name: true, type: true } },
    attributionUtm: { select: { utmSource: true, utmMedium: true, utmCampaign: true } },
    leadDetail: {
      select: {
        fullName: true,
        panNumber: true,
        panVerified: true,
        occupation: { select: { name: true } },
        city: { select: { name: true, state: { select: { code: true } } } },
        emailId: true,
        bureauReport: { select: { cibilScore: true } },
      },
    },
    applications: {
      orderBy: { createdAt: 'desc' as const },
      take: 1,
      select: {
        applicationNumber: true,
        details: { select: { emailId: true, kfsLender: true } },
      },
    },
  } satisfies Prisma.LeadInclude;

  private toLeadListItem(lead: Prisma.LeadGetPayload<{ include: LosLeadService['leadListInclude'] }>) {
    const ownerUtm = lead.attributionUtm;
    const detail = lead.leadDetail;
    const cityName = detail?.city?.name ?? null;
    const stateCode = detail?.city?.state?.code ?? null;
    const city = cityName != null ? (stateCode ? `${cityName}, ${stateCode}` : cityName) : null;
    const cibilScore = detail?.bureauReport?.cibilScore ?? null;
    const customerType = lead.customerType.customerTypeKey;
    const customerTypeLabel = lead.customerType.displayName;
    const nbfc = nbfcPartnerFromCode(lead.applications[0]?.details?.kfsLender);
    const ownerSource = attributionOwnerSourceLabel(
      lead.attributionChannel,
      ownerUtm?.utmSource,
      lead.source?.name,
    );

    return {
      id: Number(lead.id),
      uuid: lead.uuid,
      leadNumber: lead.leadNumber,
      customerUuid: lead.customer.uuid,
      applicationNumber: lead.applications[0]?.applicationNumber ?? null,
      fullName: formatLosPersonName(detail?.fullName),
      panNumber: detail?.panNumber?.trim().toUpperCase() || null,
      mobileNumber: lead.customer.mobileNumber,
      email: detail?.emailId?.trim() || lead.applications[0]?.details?.emailId || null,
      occupation: detail?.occupation?.name ?? null,
      city,
      cibilScore,
      customerType,
      customerTypeLabel: customerTypeLabel,
      kfsLender: nbfc.kfsLender,
      nbfcName: nbfc.nbfcName,
      panVerified: detail?.panVerified ?? 0,
      panVerifiedLabel: panVerifiedStatusLabel(detail?.panVerified ?? 0),
      rejectionReason: toRejectionReasonDto(lead.rejectionReason),
      leadStatusNote: lead.leadStatusNote?.trim() || null,
      statusCode: lead.leadStatus.name,
      statusLabel: displayName(lead.leadStatus.name, lead.leadStatus.displayName),
      sourceName: lead.source?.name ?? null,
      sourceType: lead.source?.type ?? null,
      attributionChannel: lead.attributionChannel,
      ownerSource,
      utmSource: ownerUtm?.utmSource ?? null,
      utmMedium: ownerUtm?.utmMedium ?? null,
      utmCampaign: ownerUtm?.utmCampaign ?? null,
      latestSource: lead.latestSource,
      latestMedium: lead.latestMedium,
      latestCampaign: lead.latestCampaign,
      latestUtmAt: lead.latestUtmAt?.toISOString() ?? null,
      previousOwnerSource: lead.previousOwnerSource,
      ownerChangedAt: lead.ownerChangedAt?.toISOString() ?? null,
      createdAt: lead.createdAt.toISOString(),
      updatedAt: lead.updatedAt.toISOString(),
    };
  }

  /** Baseline restriction shared by the lead queue and the filtered export dump. */
  private leadQueueWhere(extraWhere?: Prisma.LeadWhereInput): Prisma.LeadWhereInput {
    return {
      isActive: true,
      isInternalTesting: false,
      // Handed off to Applications — hide from lead queue once converted with an app row.
      NOT: {
        leadStatus: { name: LEAD_STATUS.CONVERTED },
        applications: { some: {} },
      },
      ...(extraWhere ?? {}),
    };
  }

  /**
   * Leads created during the current Asia/Kolkata calendar day, including ones already
   * converted into an application. The queue itself still hides those rows.
   */
  private async countLeadsCreatedToday(): Promise<number> {
    const { gte, lt } = istDayBounds();
    return this.prisma.read.lead.count({
      where: {
        isActive: true,
        isInternalTesting: false,
        createdAt: { gte, lt },
      },
    });
  }

  /**
   * One page of the lead queue. `queueTotal`, `createdToday`, `panVerified`, and
   * `highCibil` describe the whole queue. `total` is the filtered row count for the pager.
   */
  async listLeads(query: ListLeadsQueryDto = {}) {
    const pageSize = Math.min(500, Math.max(1, query.pageSize ?? 100));
    const requestedPage = Math.max(1, query.page ?? 1);
    const where = this.leadQueueWhere(await this.buildExportWhere(query));
    const queueWhere = this.leadQueueWhere();

    const [total, createdToday, queueTotal, panVerified, highCibil] = await Promise.all([
      this.prisma.read.lead.count({ where }),
      this.countLeadsCreatedToday(),
      this.prisma.read.lead.count({ where: queueWhere }),
      this.prisma.read.lead.count({
        where: this.leadQueueWhere({ leadDetail: { panVerified: PAN_VERIFIED.VERIFIED } }),
      }),
      this.prisma.read.lead.count({
        where: this.leadQueueWhere({ leadDetail: { bureauReport: { cibilScore: { gte: 700 } } } }),
      }),
    ]);

    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(requestedPage, totalPages);
    const leads =
      total === 0
        ? []
        : await this.prisma.read.lead.findMany({
            where,
            orderBy: leadListOrderBy(query.sortBy, query.sortDir),
            skip: (page - 1) * pageSize,
            take: pageSize,
            include: this.leadListInclude,
          });

    return {
      leads: leads.map((lead) => this.toLeadListItem(lead)),
      total,
      page,
      pageSize,
      queueTotal,
      createdToday,
      panVerified,
      highCibil,
    };
  }

  /**
   * Dump export for LOS Leads → Download dump. Uses the same column filters as the paged
   * lead list, including city, source, and rejection reason. Requires at least one filter.
   * Streams straight to `res`, cursor-paged from the DB in batches.
   */
  async exportLeadsWorkbook(query: ExportLeadsQueryDto, res: Response): Promise<void> {
    const { access_token: _accessToken, ...filterFields } = query;
    requireAtLeastOneExportFilter(
      Object.values(filterFields),
      'Apply at least one filter before downloading the leads dump.',
    );
    const where = await this.buildExportWhere(query);

    await streamXlsxWorkbook(res, {
      sheetName: 'Leads',
      headers: LEAD_DUMP_HEADERS,
      rows: this.streamLeadsForExport(where),
    });
  }

  private async *streamLeadsForExport(
    extraWhere: Prisma.LeadWhereInput,
  ): AsyncGenerator<SimpleXlsxCell[]> {
    let cursorId: bigint | undefined;
    const where = this.leadQueueWhere(extraWhere);

    for (;;) {
      const batch = await this.prisma.read.lead.findMany({
        take: EXPORT_BATCH_SIZE,
        ...(cursorId != null ? { skip: 1, cursor: { id: cursorId } } : {}),
        where,
        orderBy: { id: 'desc' },
        include: this.leadListInclude,
      });
      if (batch.length === 0) return;

      for (const record of batch) {
        const lead = this.toLeadListItem(record);
        yield [
          lead.leadNumber,
          lead.applicationNumber,
          lead.fullName,
          lead.mobileNumber,
          lead.email,
          lead.panNumber,
          lead.panVerifiedLabel,
          toExcelNumber(lead.cibilScore),
          lead.occupation,
          lead.city,
          lead.customerTypeLabel,
          lead.nbfcName,
          lead.statusLabel,
          lead.rejectionReason?.label ?? null,
          lead.leadStatusNote,
          leadSourceLabel(lead),
          lead.sourceType,
          lead.attributionChannel,
          lead.ownerSource,
          lead.utmSource,
          lead.utmMedium,
          lead.utmCampaign,
          lead.latestSource,
          lead.latestMedium,
          lead.latestCampaign,
          toExcelDate(lead.latestUtmAt),
          lead.previousOwnerSource,
          toExcelDate(lead.ownerChangedAt),
          toExcelDate(lead.createdAt),
          toExcelDate(lead.updatedAt),
          lead.uuid,
          lead.customerUuid,
        ];
      }

      cursorId = batch[batch.length - 1]!.id;
      if (batch.length < EXPORT_BATCH_SIZE) return;
    }
  }

  /** Column filters shared by the paged lead list and the dump. Empty filters match the whole queue. */
  private async buildExportWhere(query: ExportLeadsQueryDto): Promise<Prisma.LeadWhereInput> {
    const and: Prisma.LeadWhereInput[] = [];

    const leadIdText = query['lead-id']?.trim();
    if (leadIdText) {
      and.push({ leadNumber: { contains: leadIdText } });
    }

    const customerText = query.customer?.trim();
    if (customerText) {
      and.push({ leadDetail: { fullName: { contains: customerText } } });
    }

    const panText = query['pan-number']?.trim();
    if (panText) {
      and.push({ leadDetail: { panNumber: { contains: panText } } });
    }

    const mobileText = query.mobile?.trim();
    if (mobileText) {
      and.push({ customer: { mobileNumber: { contains: mobileText } } });
    }

    const occupationText = query.occupation?.trim();
    if (occupationText) {
      and.push({ leadDetail: { occupation: { name: occupationText } } });
    }

    const cibilText = query.cibil?.trim();
    if (cibilText) {
      const cibilRange = parseExportNumberRange(cibilText, 'cibil')!;
      and.push({ leadDetail: { bureauReport: { cibilScore: exportNumberRangeBounds(cibilRange) } } });
    }

    const customerTypes = await this.customerTypeService.parseFilterOrThrow(query.customerType);
    if (customerTypes) {
      and.push({ customerType: { customerTypeKey: { in: customerTypes } } });
    }

    const nbfcPartners = kfsLenderCodesFromFilter(query.nbfc);
    if (nbfcPartners) {
      and.push({ applications: { some: { details: { kfsLender: { in: nbfcPartners } } } } });
    }

    const panVerifiedValues = parseExportMultiSelect(query['pan-verified']).map(Number);
    if (panVerifiedValues.length > 0) {
      if (panVerifiedValues.some((value) => !Number.isInteger(value))) {
        throw new BadRequestException('pan-verified must be one or more numbers.');
      }
      and.push({ leadDetail: { panVerified: { in: panVerifiedValues } } });
    }

    const statuses = parseExportMultiSelect(query.status);
    if (statuses.length > 0) {
      and.push({ leadStatus: { name: { in: statuses } } });
    }

    const createdRange = parseExportDatetimeRange(query.created, 'created');
    if (createdRange) {
      and.push({ createdAt: { gte: createdRange.start, lte: createdRange.end } });
    }

    const reasons = parseExportMultiSelect(query.reason);
    if (reasons.length > 0) {
      and.push({ rejectionReason: { name: { in: reasons } } });
    }

    const reasonNote = query.reasonNote?.trim();
    if (reasonNote) and.push({ leadStatusNote: { contains: reasonNote } });

    const city = query.city?.trim();
    if (city) and.push(cityContainsFilter(city));

    const source = query.source?.trim();
    if (source) and.push(sourceContainsFilter(source));

    return and.length > 0 ? { AND: and } : {};
  }

  async getLeadDetails(leadUuid: string, db: PrismaClient = this.prisma.read) {
    const lead = await db.lead.findUnique({
      where: { uuid: leadUuid },
      include: {
        customer: { select: { uuid: true, mobileNumber: true, createdAt: true } },
        leadStatus: { select: { name: true, displayName: true } },
        source: { select: { name: true, type: true } },
        leadDetail: {
          include: {
            city: { select: { name: true, state: { select: { name: true, code: true } } } },
            gender: { select: { name: true } },
            occupation: { select: { name: true } },
            bureauReport: {
              select: { id: true, uuid: true, cibilScore: true, createdAt: true, vendorName: true },
            },
          },
        },
        attributionUtm: {
          select: { utmSource: true, utmMedium: true, utmCampaign: true, utmTerm: true, utmContent: true },
        },
        rejectionReason: { select: { name: true } },
        applications: {
          include: {
            applicationStatus: { select: { name: true, displayName: true } },
            details: { select: { selectedLoanAmount: true, expectedRepaymentDays: true, emailId: true, kfsLender: true } },
          },
          orderBy: { createdAt: 'desc' },
        },
        vendorApiLogs: {
          where: { serviceName: { in: panNsdlVendorServiceNames() } },
          orderBy: [{ respondedAt: 'desc' }, { id: 'desc' }],
          take: 1,
          select: { responsePayload: true },
        },
      },
    });

    if (!lead) {
      throw new NotFoundException('Lead not found');
    }

    const ownerUtm = lead.attributionUtm;
    const detail = lead.leadDetail;
    const noteTrimmed = lead.leadStatusNote?.trim() ?? null;
    const bureauNoteTrimmed = detail?.bureauFetchedNote?.trim() ?? null;
    const currentBureau = detail?.bureauReport ?? null;
    const ownerSource = attributionOwnerSourceLabel(
      lead.attributionChannel,
      ownerUtm?.utmSource,
      lead.source?.name,
    );
    const nbfc = nbfcPartnerFromCode(lead.applications[0]?.details?.kfsLender);

    return {
      uuid: lead.uuid,
      leadNumber: lead.leadNumber,
      customerUuid: lead.customer.uuid,
      mobileNumber: lead.customer.mobileNumber,
      email: detail?.emailId?.trim() || lead.applications[0]?.details?.emailId || null,
      statusCode: lead.leadStatus.name,
      statusLabel: displayName(lead.leadStatus.name, lead.leadStatus.displayName),
      panVerified: detail?.panVerified ?? 0,
      panVerifiedLabel: panVerifiedStatusLabel(detail?.panVerified ?? 0),
      panNameMatch: extractNsdlNameMatch(lead.vendorApiLogs[0]?.responsePayload),
      bureauFetched: detail?.bureauFetched ?? 0,
      bureauFetchedLabel: bureauFetchedStatusLabel(detail?.bureauFetched ?? 0),
      leadStatusNote: noteTrimmed,
      bureauFetchedNote: bureauNoteTrimmed,
      rejectionReason: toRejectionReasonDto(lead.rejectionReason),
      sourceName: lead.source?.name ?? null,
      sourceType: lead.source?.type ?? null,
      kfsLender: nbfc.kfsLender,
      nbfcName: nbfc.nbfcName,
      attributionChannel: lead.attributionChannel,
      ownerSource,
      latestSource: lead.latestSource,
      latestMedium: lead.latestMedium,
      latestCampaign: lead.latestCampaign,
      latestUtmAt: lead.latestUtmAt?.toISOString() ?? null,
      previousOwnerSource: lead.previousOwnerSource,
      ownerChangedAt: lead.ownerChangedAt?.toISOString() ?? null,
      utm: ownerUtm
        ? {
            source: ownerUtm.utmSource,
            medium: ownerUtm.utmMedium,
            campaign: ownerUtm.utmCampaign,
            term: ownerUtm.utmTerm,
            content: ownerUtm.utmContent,
          }
        : null,
      createdAt: lead.createdAt.toISOString(),
      updatedAt: lead.updatedAt.toISOString(),
      profile: detail
        ? {
            fullName: formatLosPersonName(detail.fullName),
            dateOfBirth: detail.dateOfBirth ? detail.dateOfBirth.toISOString().slice(0, 10) : null,
            panNumber: detail.panNumber,
            pincode: detail.pincode,
            addressLine1: detail.addressLine1,
            addressLine2: detail.addressLine2,
            emailId: detail.emailId?.trim() || null,
            city: detail.city?.name ?? null,
            state: detail.city?.state?.name ?? null,
            stateCode: detail.city?.state?.code ?? null,
            gender: detail.gender?.name ?? null,
            occupation: detail.occupation?.name ?? null,
            netMonthlyIncome: detail.netMonthlyIncome?.toString() ?? null,
            annualTurnover: detail.annualTurnover?.toString() ?? null,
            annualProfit: detail.annualProfit?.toString() ?? null,
            cibilConsentAt: detail.cibilConsentAt?.toISOString() ?? null,
          }
        : null,
      bureauReport: currentBureau
        ? {
            id: currentBureau.id.toString(),
            uuid: currentBureau.uuid,
            cibilScore: currentBureau.cibilScore,
            fetchedAt: currentBureau.createdAt.toISOString(),
            vendorName: resolveCibilVendorDisplayName({ storedVendorName: currentBureau.vendorName }),
          }
        : null,
      applications: lead.applications.map((application) => {
        const applicationNbfc = nbfcPartnerFromCode(application.details?.kfsLender);
        return {
          uuid: application.uuid,
          applicationNumber: application.applicationNumber,
          statusCode: application.applicationStatus.name,
          statusLabel: displayName(application.applicationStatus.name, application.applicationStatus.displayName),
          loanAmount: application.details?.selectedLoanAmount?.toString() ?? null,
          loanTenure: application.details?.expectedRepaymentDays ?? null,
          kfsLender: applicationNbfc.kfsLender,
          nbfcName: applicationNbfc.nbfcName,
          createdAt: application.createdAt.toISOString(),
          updatedAt: application.updatedAt.toISOString(),
        };
      }),
    };
  }

  async getLeadCibilReport(leadUuid: string) {
    const lead = await this.prisma.read.lead.findUnique({
      where: { uuid: leadUuid },
      select: {
        id: true,
        customer: { select: { uuid: true } },
        leadDetail: {
          select: {
            bureauReport: {
              select: {
                id: true,
                uuid: true,
                rawPayload: true,
                createdAt: true,
                vendorName: true,
              },
            },
          },
        },
      },
    });

    if (!lead) {
      throw new NotFoundException('Lead not found');
    }

    const bureauReportRow = lead.leadDetail?.bureauReport;

    if (!bureauReportRow) {
      throw new NotFoundException('No bureau report found for this lead');
    }

    if (bureauReportRow.rawPayload == null) {
      throw new NotFoundException('Bureau report has no stored JSON payload');
    }

    const pdfResult = await this.bureauReportPdf.ensurePdfForLead({
      leadId: lead.id,
      customerUuid: lead.customer.uuid,
    });

    const report = await this.bureauReportPdf.buildReportViewData(bureauReportRow.rawPayload);
    const creditAssessment = await this.cibilCreditAssessment.getViewForBureauReportId(
      bureauReportRow.id,
      this.prisma.read,
    );

    return {
      bureauReportUuid: bureauReportRow.uuid,
      fetchedAt: bureauReportRow.createdAt.toISOString(),
      vendorName: resolveCibilVendorDisplayName({
        storedVendorName: bureauReportRow.vendorName,
        vendorBody: bureauReportRow.rawPayload,
      }),
      reportPdfUrl: this.resolveBureauReportPdfUrl(leadUuid, pdfResult, true),
      rawPayload: bureauReportRow.rawPayload,
      report,
      creditAssessment,
    };
  }

  async serveLeadCibilReportPdf(leadUuid: string, res: Response): Promise<void> {
    const lead = await this.prisma.read.lead.findUnique({
      where: { uuid: leadUuid },
      select: {
        id: true,
        customer: { select: { uuid: true } },
      },
    });

    if (!lead) {
      throw new NotFoundException('Lead not found');
    }

    const pdfResult = await this.bureauReportPdf.ensurePdfForLead({
      leadId: lead.id,
      customerUuid: lead.customer.uuid,
      force: true,
    });
    if (!pdfResult?.relativePath) {
      throw new NotFoundException('Bureau report PDF is not available for this lead.');
    }

    let buf: Buffer;
    try {
      buf = await this.kycFiles.readBytes(pdfResult.relativePath);
    } catch (err) {
      if (isStorageObjectMissing(err)) {
        throw new NotFoundException('Bureau report PDF file is missing from storage.');
      }
      throw err;
    }

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="cibil-summary-report.pdf"');
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.send(buf);
  }

  private resolveBureauReportPdfUrl(
    leadUuid: string,
    pdfResult: { relativePath: string; publicUrl: string | null } | null,
    hasBureauReport: boolean,
  ): string | null {
    if (!hasBureauReport) return null;
    if (pdfResult?.publicUrl) return pdfResult.publicUrl;
    return `/leads/${leadUuid}/cibil-report/pdf`;
  }

  async rejectLead(leadUuid: string, input: { rejectionReasonId: number; note?: string | null }) {
    const lead = await this.prisma.client.lead.findUnique({
      where: { uuid: leadUuid },
      select: { id: true, leadStatus: { select: { name: true } } },
    });

    if (!lead) {
      throw new NotFoundException('Lead not found');
    }

    const currentStatus = lead.leadStatus.name;
    if (currentStatus === LEAD_STATUS.REJECTED) {
      throw new ConflictException('This lead has already been rejected.');
    }
    if (currentStatus === LEAD_STATUS.CONVERTED) {
      throw new BadRequestException('A converted lead cannot be rejected.');
    }

    const [rejectedStatus, rejectionReason] = await Promise.all([
      this.prisma.client.leadStatus.findUnique({
        where: { name: LEAD_STATUS.REJECTED },
        select: { id: true },
      }),
      this.prisma.client.rejectionReason.findUnique({
        where: { id: input.rejectionReasonId },
        select: { id: true, isActive: true },
      }),
    ]);

    if (!rejectedStatus) {
      throw new NotFoundException('Rejected lead status is not configured.');
    }
    if (!rejectionReason) {
      throw new NotFoundException('Rejection reason not found.');
    }
    if (!rejectionReason.isActive) {
      throw new BadRequestException('Selected rejection reason is inactive.');
    }

    await this.prisma.client.lead.update({
      where: { id: lead.id },
      data: {
        leadStatusId: rejectedStatus.id,
        rejectionReasonId: rejectionReason.id,
        leadStatusNote: input.note?.trim() || null,
      },
    });

    return this.getLeadDetails(leadUuid, this.prisma.client);
  }

  /**
   * Admin-only: open a new NEW lead from a rejected case, copy profile/PAN number
   * where safe, and deactivate the rejected lead. Bureau, KYC, bank, and loan
   * selection are not copied — pre-BRE runs here, then the customer must re-submit
   * PAN so post-BRE (and CIBIL reuse/fetch) run again.
   */
  async restartRejectedJourney(leadUuid: string) {
    return this.createRestartedLeadFromRejected({ leadUuid });
  }

  async restartRejectedJourneyFromApplication(applicationUuid: string) {
    const application = await this.prisma.client.application.findUnique({
      where: { uuid: applicationUuid },
      select: { uuid: true, lead: { select: { uuid: true } } },
    });
    if (!application) {
      throw new NotFoundException('Application not found');
    }
    return this.createRestartedLeadFromRejected({ leadUuid: application.lead.uuid });
  }

  private async createRestartedLeadFromRejected(params: { leadUuid: string }) {
    const source = await this.prisma.client.lead.findUnique({
      where: { uuid: params.leadUuid },
      include: {
        leadStatus: { select: { name: true } },
        rejectionReason: { select: { name: true } },
        leadDetail: true,
        leadUtms: { orderBy: { createdAt: 'desc' }, take: 1 },
        attributionUtm: {
          select: { utmSource: true, utmMedium: true, utmCampaign: true, utmTerm: true, utmContent: true },
        },
      },
    });
    if (!source) {
      throw new NotFoundException('Lead not found');
    }
    if (source.leadStatus.name !== LEAD_STATUS.REJECTED) {
      throw new BadRequestException('Reapply is only available for rejected leads.');
    }

    if (await customerHasOpenLoan(this.prisma.client, source.customerId)) {
      throw new ConflictException(
        'This customer has an active or overdue loan. Close that loan before reapplying.',
      );
    }

    const otherActive = await this.prisma.client.lead.findFirst({
      where: {
        customerId: source.customerId,
        isActive: true,
        id: { not: source.id },
        leadStatus: { name: { notIn: [LEAD_STATUS.REJECTED, LEAD_STATUS.BLACKLISTED] } },
      },
      include: { leadStatus: { select: { name: true } } },
    });
    if (otherActive) {
      throw new ConflictException(
        `Customer already has an active ${otherActive.leadStatus.name} lead (${otherActive.leadNumber}). Use that journey instead.`,
      );
    }

    const newStatus = await this.prisma.client.leadStatus.findFirst({
      where: { name: LEAD_STATUS.NEW, isActive: true },
      select: { id: true },
    });
    if (!newStatus) {
      throw new InternalServerErrorException('Lead status NEW is missing. Run database seeds.');
    }

    const panRejection =
      source.rejectionReason?.name === REJECTION_REASON.PAN_VERIFICATION_FAILED ||
      source.rejectionReason?.name === REJECTION_REASON.PAN_ALREADY_LINKED_TO_PHONE;
    const detail = source.leadDetail;

    const cloned = await this.prisma.client.$transaction(async (tx) => {
      await tx.lead.updateMany({
        where: { customerId: source.customerId, isActive: true },
        data: { isActive: false },
      });

      const created = await this.insertLeadWithUniqueNumber(tx, {
        customerId: source.customerId,
        leadStatusId: newStatus.id,
        sourceId: source.sourceId,
        isInternalTesting: source.isInternalTesting,
        previousCustomerTypeId: source.customerTypeId,
        leadStatusNote: `Reapplied by LOS admin from rejected lead ${source.leadNumber}.`,
        attributionUtmId: source.attributionUtmId,
        attributionChannel: source.attributionChannel,
        latestSource: source.latestSource,
        latestMedium: source.latestMedium,
        latestCampaign: source.latestCampaign,
        latestUtmAt: source.latestUtmAt,
        previousOwnerSource: source.previousOwnerSource,
        ownerChangedAt: source.ownerChangedAt,
      });

      const copiedFields: string[] = [];
      if (detail) {
        await tx.leadDetail.create({
          data: {
            leadId: created.id,
            fullName: detail.fullName,
            dateOfBirth: detail.dateOfBirth,
            genderId: detail.genderId,
            cityId: detail.cityId,
            pincode: detail.pincode,
            addressLine1: detail.addressLine1,
            addressLine2: detail.addressLine2,
            emailId: detail.emailId,
            occupationId: detail.occupationId,
            netMonthlyIncome: detail.netMonthlyIncome,
            annualTurnover: detail.annualTurnover,
            annualProfit: detail.annualProfit,
            cibilConsentAt: detail.cibilConsentAt,
            panNumber: panRejection ? null : detail.panNumber,
            panVerified: PAN_VERIFIED.NOT_CHECKED,
            panVerifiedAt: null,
            panValidationAttempts: 0,
            bureauFetched: BUREAU_FETCHED.NOT_FETCHED,
            bureauFetchedAt: null,
            bureauFetchedNote: null,
            bureauReportId: null,
          },
        });
        if (detail.fullName?.trim()) copiedFields.push('name');
        if (detail.dateOfBirth) copiedFields.push('date of birth');
        if (detail.genderId) copiedFields.push('gender');
        if (detail.cityId || detail.pincode || detail.addressLine1) copiedFields.push('address');
        if (detail.emailId?.trim()) copiedFields.push('email');
        if (detail.occupationId) copiedFields.push('occupation');
        if (detail.netMonthlyIncome != null || detail.annualTurnover != null) copiedFields.push('income');
        if (!panRejection && detail.panNumber) copiedFields.push('PAN number');
        if (detail.cibilConsentAt) copiedFields.push('bureau consent');
      }

      if (
        source.attributionUtmId != null ||
        source.attributionChannel !== LeadAttributionChannel.ORGANIC ||
        source.latestSource ||
        source.previousOwnerSource
      ) {
        copiedFields.push('attribution');
      }

      const utm = source.leadUtms[0] ?? source.attributionUtm;
      if (utm) {
        await tx.leadUtm.create({
          data: {
            leadId: created.id,
            utmSource: utm.utmSource,
            utmMedium: utm.utmMedium,
            utmCampaign: utm.utmCampaign,
            utmTerm: utm.utmTerm,
            utmContent: utm.utmContent,
          },
        });
        copiedFields.push('UTM');
      }

      return { created, copiedFields };
    });

    const preBreRejected = await this.runPreBreForRestartedLead(cloned.created.id);
    if (preBreRejected) {
      cloned.copiedFields.push('pre-BRE rejected');
    }

    return {
      success: true as const,
      sourceLeadUuid: source.uuid,
      sourceLeadNumber: source.leadNumber,
      newLeadUuid: cloned.created.uuid,
      newLeadNumber: cloned.created.leadNumber,
      copiedFields: cloned.copiedFields,
      preBreRejected,
    };
  }

  private async runPreBreForRestartedLead(leadId: bigint): Promise<boolean> {
    const lead = await this.prisma.client.lead.findUnique({
      where: { id: leadId },
      select: {
        id: true,
        customer: { select: { mobileNumber: true } },
        leadDetail: {
          select: {
            dateOfBirth: true,
            genderId: true,
            occupationId: true,
            pincode: true,
            cityId: true,
            gender: { select: { name: true } },
            occupation: { select: { name: true } },
            city: { select: { id: true, name: true, stateId: true, state: { select: { code: true } } } },
          },
        },
      },
    });
    const detail = lead?.leadDetail;
    if (!detail) return false;

    const breSettings = await loadBreSettings(this.prisma);
    const preBreResult = await this.preBreCheck.run(
      {
        dateOfBirth: detail.dateOfBirth,
        genderId: detail.genderId,
        occupationId: detail.occupationId,
        genderDisplay: detail.gender?.name,
        occupationDisplay: detail.occupation?.name,
        pincode: detail.pincode,
        cityId: detail.city?.id ?? detail.cityId,
        stateId: detail.city?.stateId ?? null,
        cityName: detail.city?.name ?? null,
        stateCode: detail.city?.state?.code ?? null,
      },
      breSettings,
    );
    if (preBreResult.passed) return false;

    this.logger.log(
      `Pre-BRE rejected restarted lead ${leadId.toString()}: ${preBreResult.rejectionReasonCode ?? 'unknown'}`,
    );
    const [rejected, reason] = await Promise.all([
      this.prisma.client.leadStatus.findFirst({
        where: { name: LEAD_STATUS.REJECTED, isActive: true },
        select: { id: true },
      }),
      preBreResult.rejectionReasonCode
        ? this.prisma.client.rejectionReason.findFirst({
            where: { name: preBreResult.rejectionReasonCode, isActive: true },
            select: { id: true },
          })
        : Promise.resolve(null),
    ]);
    if (!rejected) {
      this.logger.warn('LeadStatus REJECTED not found — skipping pre-BRE rejection on reapply.');
      return true;
    }
    await this.prisma.client.lead.update({
      where: { id: leadId },
      data: {
        leadStatusId: rejected.id,
        leadStatusNote: (preBreResult.rejectReason ?? 'BRE check failed').slice(0, 256),
        ...(reason ? { rejectionReasonId: reason.id } : {}),
      },
    });
    const mobile = lead?.customer.mobileNumber?.trim();
    if (mobile) {
      void this.sms.sendRejectionSms(mobile, leadId).catch((err) => {
        this.logger.error('Failed to send rejection SMS', err instanceof Error ? err.stack : err);
      });
    }
    return true;
  }

  private async insertLeadWithUniqueNumber(
    tx: Prisma.TransactionClient,
    data: {
      customerId: bigint;
      leadStatusId: number;
      sourceId: number | null;
      isInternalTesting: boolean;
      leadStatusNote: string;
      previousCustomerTypeId?: number | null;
      attributionUtmId?: bigint | null;
      attributionChannel?: LeadAttributionChannel;
      latestSource?: string | null;
      latestMedium?: string | null;
      latestCampaign?: string | null;
      latestUtmAt?: Date | null;
      previousOwnerSource?: string | null;
      ownerChangedAt?: Date | null;
    },
  ) {
    // Reapply keeps the old lead's customer type; otherwise derive it from loan history.
    const customerTypeId =
      data.previousCustomerTypeId ??
      (await this.customerTypeService.getIdByKey(await resolveCustomerTypeForNewLead(tx, data.customerId)));
    let lastError: unknown;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      try {
        return await tx.lead.create({
          data: {
            customerId: data.customerId,
            customerTypeId,
            leadStatusId: data.leadStatusId,
            leadNumber: generateLeadNumber(),
            sourceId: data.sourceId,
            isInternalTesting: data.isInternalTesting,
            leadStatusNote: data.leadStatusNote,
            isActive: true,
            ...(data.attributionChannel != null ? { attributionChannel: data.attributionChannel } : {}),
            ...(data.attributionUtmId !== undefined ? { attributionUtmId: data.attributionUtmId } : {}),
            ...(data.latestSource !== undefined ? { latestSource: data.latestSource } : {}),
            ...(data.latestMedium !== undefined ? { latestMedium: data.latestMedium } : {}),
            ...(data.latestCampaign !== undefined ? { latestCampaign: data.latestCampaign } : {}),
            ...(data.latestUtmAt !== undefined ? { latestUtmAt: data.latestUtmAt } : {}),
            ...(data.previousOwnerSource !== undefined
              ? { previousOwnerSource: data.previousOwnerSource }
              : {}),
            ...(data.ownerChangedAt !== undefined ? { ownerChangedAt: data.ownerChangedAt } : {}),
          },
        });
      } catch (err) {
        lastError = err;
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          continue;
        }
        throw err;
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new InternalServerErrorException('Failed to allocate a unique lead id.');
  }

  async markInternalTesting(leadUuid: string): Promise<{ success: true; leadUuid: string }> {
    const lead = await this.prisma.client.lead.findUnique({
      where: { uuid: leadUuid },
      select: { id: true, uuid: true, isInternalTesting: true },
    });
    if (!lead) {
      throw new NotFoundException('Lead not found');
    }
    if (!lead.isInternalTesting) {
      await this.prisma.client.lead.update({
        where: { id: lead.id },
        data: { isInternalTesting: true },
      });
    }
    return { success: true, leadUuid: lead.uuid };
  }
}

function isStorageObjectMissing(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes('NoSuchKey') || msg.includes('S3 GET failed (404)') || msg.includes('S3 HEAD failed (404)');
}
