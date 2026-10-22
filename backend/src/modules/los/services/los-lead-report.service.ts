import { Injectable, NotFoundException } from '@nestjs/common';
import { LeadAttributionChannel, type Prisma } from '@prisma/client';
import type { Response } from 'express';
import { APPLICATION_STATUS } from '../../../common/constants/application.constants';
import { LOAN_STATUS } from '../../../common/constants/loan.constants';
import { REJECTION_REASON, toRejectionReasonDto } from '../../../common/constants/rejection-reason.constants';
import { attributionOwnerSourceLabel } from '../../../common/lead/lead-attribution.util';
import { CustomerTypeService } from '../../../common/customer-type/customer-type.service';
import { resolveEffectiveLoanStatus } from '../../../common/loan/effective-loan-status.util';
import {
  LEAD_REPORT_REPAYMENT_STATUS,
  resolveLeadReportRepaymentStatus,
} from '../../../common/loan/lead-report-repayment-status.util';
import { istCalendarDateUtc } from '../../../common/loan/loan-calculation.util';
import { computeFeeAmountsFromLoanDetail } from '../../../common/loan/loan-disbursement-view.util';
import { overlayLiveRepaymentDueDateIfSelected, resolveRepaymentDueDateUtc } from '../../../common/loan/repayment-due-date.util';
import { backfilledHighestDpdByUuid } from '../../../common/cibil/highest-dpd';
import { highestDpdDaysFromBureauPayload } from '../../../common/cibil/cibil-bureau-rules.parser';
import { TENACIO_SERVICE_PAN_NAME_DOB } from '../../../common/vendor/tenacio/tenacio-client.service';
import { streamXlsxWorkbook, type SimpleXlsxCell } from '../../../common/xlsx/simple-xlsx';
import {
  EXPORT_EMPTY_FILTER_VALUE,
  matchesExportDateRangeFilter,
  matchesExportDatetimeRangeFilter,
  matchesExportMultiSelectFilter,
  matchesExportNumberRangeFilter,
  matchesExportTextFilter,
  parseExportDateRange,
  parseExportDatetimeRange,
  parseExportNumberRange,
  requireAtLeastOneExportFilter,
} from '../../../common/xlsx/export-row-filter.util';
import { PrismaService } from '../../../prisma/prisma.service';
import { formatLosPersonName } from '../format-los-person-name';
import type { ExportLeadReportsQueryDto, ListLeadReportsQueryDto } from '../los-data.controller';

function displayName(name: string, custom: string | null | undefined): string {
  return (custom?.trim() || name).trim();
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

function samePublicId(left: string | null | undefined, right: string | null | undefined): boolean {
  const a = left?.trim().toUpperCase();
  const b = right?.trim().toUpperCase();
  return Boolean(a && b && a === b);
}

function isoDateOnly(d: Date | null | undefined): string | null {
  if (!d) return null;
  return d.toISOString().slice(0, 10);
}

/**
 * Same fallback as the Applications table's `mapLeadRejectionReason`: a penny-drop failure only
 * sets `rejectionReasonId` on the application, not the lead, so a lead with no `rejectionReason`
 * of its own still needs the synthetic "Penny drop failed" label when its latest application
 * status says so — otherwise that row's rejection reason reads blank.
 */
function mapLeadRejectionReason(
  reason: { name: string } | null | undefined,
  applicationStatusName?: string | null,
): { code: string; label: string } | null {
  const mapped = toRejectionReasonDto(reason ?? null);
  if (mapped) return mapped;
  if (applicationStatusName === APPLICATION_STATUS.PENNYDROP_FAILED) {
    return toRejectionReasonDto({ name: REJECTION_REASON.PENNYDROP_FAILED });
  }
  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function panNsdlServiceNames(): string[] {
  return [...new Set(
    [(process.env.TENACIO_PAN_NSDL_SERVICE ?? '').trim(), TENACIO_SERVICE_PAN_NAME_DOB].filter(Boolean),
  )];
}

function pickPersonName(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  return formatLosPersonName(value);
}

/** PAN name from NSDL vendor response, else the name submitted for PAN verification. */
function extractPanCardName(input: {
  responsePayload?: unknown;
  requestPayload?: unknown;
  fallback: string | null;
}): string | null {
  const response = asRecord(input.responsePayload);
  const responseData = asRecord(response?.data);
  const request = asRecord(input.requestPayload);
  const requestInput = asRecord(request?.input);
  const candidates = [
    responseData?.fullName,
    responseData?.name,
    responseData?.registeredName,
    responseData?.panName,
    response?.fullName,
    response?.name,
    requestInput?.name,
    requestInput?.fullName,
    request?.name,
  ];
  for (const value of candidates) {
    const name = pickPersonName(value);
    if (name) return name;
  }
  return input.fallback;
}

/**
 * Safe-superset raw `loan_status.name` values for a Lead Report repayment-status filter value —
 * the reverse of `resolveLeadReportRepaymentStatus`'s branches. `null` means there's no safe
 * stored-column equivalent (`NOT_APPLICABLE` means "no loan at all"), so that value's rows stay
 * entirely on the JS pass.
 */
function repaymentStatusRawLoanStatusSuperset(effective: string): string[] | null {
  switch (effective.toUpperCase()) {
    case LEAD_REPORT_REPAYMENT_STATUS.WRITTEN_OFF:
      return [LOAN_STATUS.WRITTEN_OFF];
    case LEAD_REPORT_REPAYMENT_STATUS.PAID:
      return [LOAN_STATUS.SETTLED, LOAN_STATUS.CLOSED];
    case LEAD_REPORT_REPAYMENT_STATUS.OVERDUE:
      return [LOAN_STATUS.OVERDUE, LOAN_STATUS.ACTIVE];
    // FAILED / PARTIALLY_PAID / PENDING are only reached when the effective loan status is
    // ACTIVE (not past maturity) — the raw repayment status further narrows within the JS pass.
    case LEAD_REPORT_REPAYMENT_STATUS.FAILED:
    case LEAD_REPORT_REPAYMENT_STATUS.PARTIALLY_PAID:
    case LEAD_REPORT_REPAYMENT_STATUS.PENDING:
      return [LOAN_STATUS.ACTIVE];
    default:
      return null;
  }
}

const leadReportInclude = {
  customerType: { select: { customerTypeKey: true, displayName: true } },
  customer: { select: { uuid: true, mobileNumber: true } },
  leadStatus: { select: { name: true, displayName: true } },
  rejectionReason: { select: { name: true } },
  source: { select: { name: true } },
  leadDetail: {
    select: {
      fullName: true,
      dateOfBirth: true,
      panNumber: true,
      pincode: true,
      addressLine1: true,
      addressLine2: true,
      emailId: true,
      netMonthlyIncome: true,
      city: { select: { name: true, state: { select: { name: true, code: true } } } },
      gender: { select: { name: true } },
      occupation: { select: { name: true } },
      bureauReport: {
        select: {
          id: true,
          uuid: true,
          cibilScore: true,
          highestDpd: true,
          cibilCreditAssessment: { select: { category: true } },
        },
      },
    },
  },
  vendorApiLogs: {
    where: { serviceName: { in: panNsdlServiceNames() } },
    orderBy: [{ respondedAt: 'desc' as const }, { id: 'desc' as const }],
    take: 1,
    select: { requestPayload: true, responsePayload: true },
  },
  attributionUtm: {
    select: { utmSource: true, utmMedium: true, utmCampaign: true, utmTerm: true, utmContent: true },
  },
  applications: {
    orderBy: { createdAt: 'desc' as const },
    take: 1,
    select: {
      uuid: true,
      applicationNumber: true,
      preApprovedLoanAmount: true,
      applicationStatus: { select: { name: true, displayName: true } },
      details: {
        select: {
          emailId: true,
          selectedLoanAmount: true,
          interestRate: true,
          processingFeePercentage: true,
          gstPercentage: true,
          expectedRepaymentDays: true,
          expectedRepaymentDate: true,
          reasonForLoan: { select: { name: true } },
        },
      },
      loanAccount: {
        select: {
          uuid: true,
          loanNumber: true,
          principalAmount: true,
          netDisbursedAmount: true,
          interestAmount: true,
          totalRepaymentAmount: true,
          disbursedAt: true,
          loanMaturityDate: true,
          closedAt: true,
          loanStatus: { select: { name: true, displayName: true } },
          repayments: {
            orderBy: { paidAt: 'desc' as const },
            take: 1,
            select: { status: true, amount: true, paidAt: true },
          },
        },
      },
    },
  },
} satisfies Prisma.LeadInclude;

type LeadReportRecord = Prisma.LeadGetPayload<{ include: typeof leadReportInclude }>;

/** Batch size for the export's cursor-paged fetch. */
const EXPORT_BATCH_SIZE = 100;

function moneyOrNull(value: number | null | undefined): string | null {
  if (value == null || !Number.isFinite(value)) return null;
  return (Math.round(value * 100) / 100).toFixed(2);
}

function mapLeadReport(
  lead: LeadReportRecord,
  liveRepayDate: Date | null | undefined,
  filledHighestDpd?: ReadonlyMap<string, number>,
) {
  const profile = lead.leadDetail;
  const application = lead.applications[0] ?? null;
  const loan = application?.loanAccount ?? null;
  const details = loan
    ? application?.details ?? null
    : overlayLiveRepaymentDueDateIfSelected(application?.details, liveRepayDate) ??
      application?.details ??
      null;
  const latestRepayment = loan?.repayments[0] ?? null;
  const effectiveLoan = loan
    ? resolveEffectiveLoanStatus({
        statusName: loan.loanStatus.name,
        statusDisplayName: loan.loanStatus.displayName,
        loanMaturityDate: loan.loanMaturityDate,
        closedAt: loan.closedAt,
      })
    : null;
  const repayment = resolveLeadReportRepaymentStatus({
    hasLoan: loan != null,
    loanStatusCode: effectiveLoan?.code ?? null,
    latestRepaymentStatus: latestRepayment?.status ?? null,
  });
  const enteredName = formatLosPersonName(profile?.fullName);
  const rejectionReason = mapLeadRejectionReason(lead.rejectionReason, application?.applicationStatus.name);
  const customerType = lead.customerType.customerTypeKey;
  const customerTypeLabel = lead.customerType.displayName;
  const panLog = lead.vendorApiLogs[0];
  const ownerUtm = lead.attributionUtm;
  const ownerSource = attributionOwnerSourceLabel(
    lead.attributionChannel,
    ownerUtm?.utmSource,
    lead.source?.name,
  );
  const fees = computeFeeAmountsFromLoanDetail(
    details
      ? {
          selectedLoanAmount: details.selectedLoanAmount,
          interestRate: details.interestRate,
          processingFeePercentage: details.processingFeePercentage,
          gstPercentage: details.gstPercentage,
          expectedRepaymentDays: details.expectedRepaymentDays,
          expectedRepaymentDate: details.expectedRepaymentDate,
        }
      : null,
    { preferStoredTenure: loan != null },
  );

  return {
    uuid: lead.uuid,
    leadNumber: lead.leadNumber,
    customerUuid: lead.customer.uuid,
    fullName: enteredName,
    panCardName: extractPanCardName({
      responsePayload: panLog?.responsePayload,
      requestPayload: panLog?.requestPayload,
      fallback: enteredName,
    }),
    mobileNumber: lead.customer.mobileNumber,
    email: profile?.emailId?.trim() || details?.emailId?.trim() || null,
    dateOfBirth: isoDateOnly(profile?.dateOfBirth),
    panNumber: profile?.panNumber?.trim().toUpperCase() || null,
    gender: profile?.gender?.name ?? null,
    occupation: profile?.occupation?.name ?? null,
    city: profile?.city?.name ?? null,
    state: profile?.city?.state?.name ?? null,
    stateCode: profile?.city?.state?.code ?? null,
    pincode: profile?.pincode ?? null,
    address: [profile?.addressLine1, profile?.addressLine2].filter(Boolean).join(', ') || null,
    netMonthlyIncome: profile?.netMonthlyIncome?.toString() ?? null,
    cibilScore: profile?.bureauReport?.cibilScore ?? null,
    highestDpd:
      profile?.bureauReport?.highestDpd ??
      (profile?.bureauReport ? filledHighestDpd?.get(profile.bureauReport.uuid) ?? null : null),
    cibilCreditAssessmentCategory: profile?.bureauReport?.cibilCreditAssessment?.category ?? null,
    leadStatusCode: lead.leadStatus.name,
    leadStatusLabel: displayName(lead.leadStatus.name, lead.leadStatus.displayName),
    rejectionReasonCode: rejectionReason?.code ?? null,
    rejectionReasonLabel: rejectionReason?.label ?? null,
    rejectionNote: lead.leadStatusNote?.trim() || null,
    customerType,
    customerTypeLabel: customerTypeLabel,
    attributionChannel: lead.attributionChannel,
    ownerSource,
    utmSource: ownerUtm?.utmSource ?? null,
    utmMedium: ownerUtm?.utmMedium ?? null,
    utmCampaign: ownerUtm?.utmCampaign ?? null,
    utmTerm: ownerUtm?.utmTerm ?? null,
    utmContent: ownerUtm?.utmContent ?? null,
    latestSource: lead.latestSource,
    latestMedium: lead.latestMedium,
    latestCampaign: lead.latestCampaign,
    latestUtmAt: lead.latestUtmAt?.toISOString() ?? null,
    previousOwnerSource: lead.previousOwnerSource,
    ownerChangedAt: lead.ownerChangedAt?.toISOString() ?? null,
    applicationUuid: application?.uuid ?? null,
    applicationNumber: application?.applicationNumber ?? null,
    applicationStatusCode: application?.applicationStatus.name ?? null,
    applicationStatusLabel: application
      ? displayName(application.applicationStatus.name, application.applicationStatus.displayName)
      : null,
    purposeOfLoan: details?.reasonForLoan?.name ?? null,
    loanOfferAmount: application?.preApprovedLoanAmount?.toString() ?? null,
    loanSelectedAmount: details?.selectedLoanAmount?.toString() ?? null,
    interestRate: details?.interestRate?.toString() ?? null,
    processingFeePercent: details?.processingFeePercentage?.toString() ?? null,
    processingFeeAmount: moneyOrNull(fees.processingFeeAmount),
    gstPercent: details?.gstPercentage?.toString() ?? null,
    gstAmount: moneyOrNull(fees.gstAmount),
    expectedRepaymentDays: details?.expectedRepaymentDays ?? fees.tenureDays ?? null,
    expectedRepaymentDate: isoDateOnly(details?.expectedRepaymentDate),
    repaymentAmount: loan?.totalRepaymentAmount?.toString() ?? moneyOrNull(fees.repaymentAmount),
    loanUuid: loan?.uuid ?? null,
    loanNumber: loan?.loanNumber ?? null,
    loanStatusCode: effectiveLoan?.code ?? null,
    loanStatusLabel: effectiveLoan?.label ?? null,
    principalAmount: loan?.principalAmount?.toString() ?? null,
    netDisbursedAmount: loan?.netDisbursedAmount?.toString() ?? moneyOrNull(fees.disburseAmount),
    interestAmount: loan?.interestAmount?.toString() ?? moneyOrNull(fees.interestAmount),
    totalRepaymentAmount: loan?.totalRepaymentAmount?.toString() ?? moneyOrNull(fees.repaymentAmount),
    disbursedAt: loan?.disbursedAt?.toISOString() ?? null,
    loanMaturityDate: isoDateOnly(loan?.loanMaturityDate),
    repaymentStatusCode: repayment.code,
    repaymentStatusLabel: repayment.label,
    latestRepaymentAmount: latestRepayment?.amount?.toString() ?? null,
    latestRepaymentAt: latestRepayment?.paidAt?.toISOString() ?? null,
    createdAt: lead.createdAt.toISOString(),
    updatedAt: lead.updatedAt.toISOString(),
  };
}

const LEAD_REPORT_HEADERS = [
  'Lead ID',
  'PAN card name',
  'Name',
  'Mobile',
  'Email',
  'DOB',
  'PAN',
  'Gender',
  'Occupation',
  'City',
  'State',
  'PIN',
  'Address',
  'Monthly income',
  'CIBIL',
  'Highest DPD',
  'Grade',
  'Customer type',
  'Purpose of loan',
  'Loan offer amount',
  'Loan selected amount',
  'Tenure days',
  'Interest rate %',
  'Processing fee %',
  'Processing fee amount',
  'GST %',
  'GST amount',
  'Expected repay date',
  'Repayment amount',
  'Lead status',
  'Rejection reason',
  'Rejection note',
  'Application ID',
  'Application status',
  'Loan ID',
  'Loan status',
  'Principal',
  'Net disbursed',
  'Interest amount',
  'Disbursed at',
  'Due date',
  'Repayment status',
  'Latest repayment amount',
  'Latest repayment at',
  'Channel',
  'Owner source',
  'UTM source',
  'UTM medium',
  'UTM campaign',
  'UTM term',
  'UTM content',
  'Latest source',
  'Previous owner source',
  'Owner changed at',
  'Created',
  'Lead UUID',
  'Customer UUID',
  'Application UUID',
  'Loan UUID',
] as const;

@Injectable()
export class LosLeadReportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly customerTypeService: CustomerTypeService,
  ) {}

  async listLeadReports(query: ListLeadReportsQueryDto = {}) {
    const pageSize = Math.min(500, Math.max(1, query.pageSize ?? 100));
    const requestedPage = Math.max(1, query.page ?? 1);
    const sortDir = query.sortDir === 'asc' ? 'asc' : 'desc';
    const sortBy = query.sortBy?.trim() || 'created';
    const where = await this.listWhere(query);

    const startedAt = Date.now();
    const countStartedAt = Date.now();
    const [filteredTotal, summary, liveRepayDate, summaryMs] = await (async () => {
      const summaryStartedAt = Date.now();
      const [total, cards, repayDate] = await Promise.all([
        this.prisma.read.lead.count({ where }),
        this.leadReportSummary(),
        resolveRepaymentDueDateUtc(this.prisma.client),
      ]);
      return [total, cards, repayDate, Date.now() - summaryStartedAt] as const;
    })();
    const countMs = Date.now() - countStartedAt;
    const totalPages = Math.max(1, Math.ceil(filteredTotal / pageSize));
    const page = Math.min(requestedPage, totalPages);
    const findStartedAt = Date.now();
    const leads = await this.prisma.read.lead.findMany({
      where,
      orderBy: this.leadOrderBy(sortBy, sortDir),
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: leadReportInclude,
    });
    const findMs = Date.now() - findStartedAt;
    const mapStartedAt = Date.now();
    const filled = backfilledHighestDpdByUuid();
    const items = leads.map((lead) => mapLeadReport(lead, liveRepayDate, filled));
    const mapMs = Date.now() - mapStartedAt;
    // #region agent log
    fetch('http://127.0.0.1:7874/ingest/5773de29-5e55-4542-84d3-46fc93d4f34b',{method:'POST',headers:{'Content-Type':'application/json','X-Debug-Session-Id':'0c68ca'},body:JSON.stringify({sessionId:'0c68ca',hypothesisId:'A',location:'los-lead-report.service.ts:listLeadReports',message:'Lead report list timings',data:{page,pageSize,sortBy,filteredTotal,rowCount:leads.length,countAndSummaryMs:countMs,summaryWallMs:summaryMs,findManyMs:findMs,mapMs,totalMs:Date.now()-startedAt,vendorPayloadRows:leads.filter((lead)=>lead.vendorApiLogs.length>0).length},timestamp:Date.now()})}).catch(()=>{});
    // #endregion
    return {
      items,
      page,
      pageSize,
      total: filteredTotal,
      totalPages,
      summary,
    };
  }

  /** Unfiltered book totals for the summary cards. Not affected by the table filters. */
  private async leadReportSummary() {
    const summaryStartedAt = Date.now();
    const base: Prisma.LeadWhereInput = { isInternalTesting: false };
    const today = istCalendarDateUtc();
    const [total, withApplication, disbursed, overdue, paid] = await Promise.all([
      this.prisma.read.lead.count({ where: base }),
      this.prisma.read.lead.count({ where: { ...base, applications: { some: {} } } }),
      this.prisma.read.lead.count({
        where: { ...base, applications: { some: { loanAccount: { isNot: null } } } },
      }),
      this.prisma.read.lead.count({
        where: {
          ...base,
          applications: {
            some: {
              loanAccount: {
                OR: [
                  { loanStatus: { name: LOAN_STATUS.OVERDUE } },
                  {
                    closedAt: null,
                    loanStatus: { name: LOAN_STATUS.ACTIVE },
                    loanMaturityDate: { lt: today },
                  },
                ],
              },
            },
          },
        },
      }),
      this.prisma.read.lead.count({
        where: {
          ...base,
          applications: {
            some: { loanAccount: { loanStatus: { name: { in: [LOAN_STATUS.CLOSED, LOAN_STATUS.SETTLED] } } } },
          },
        },
      }),
    ]);
    // #region agent log
    fetch('http://127.0.0.1:7874/ingest/5773de29-5e55-4542-84d3-46fc93d4f34b',{method:'POST',headers:{'Content-Type':'application/json','X-Debug-Session-Id':'0c68ca'},body:JSON.stringify({sessionId:'0c68ca',hypothesisId:'B',location:'los-lead-report.service.ts:leadReportSummary',message:'Lead report summary counts finished',data:{total,withApplication,disbursed,overdue,paid,summaryMs:Date.now()-summaryStartedAt},timestamp:Date.now()})}).catch(()=>{});
    // #endregion
    return { total, withApplication, disbursed, paid };
  }

  private async listWhere(query: ListLeadReportsQueryDto): Promise<Prisma.LeadWhereInput> {
    const parts: Prisma.LeadWhereInput[] = [{ isInternalTesting: false }];
    const columns = await this.buildExportWhere(query);
    if (Object.keys(columns).length > 0) parts.push(columns);
    const customer = query.customer?.trim();
    if (customer) parts.push({ leadDetail: { fullName: { contains: customer } } });
    const reason = query.reason?.trim();
    if (reason) {
      parts.push({
        OR: [
          { rejectionReason: { name: { contains: reason } } },
          { leadStatusNote: { contains: reason } },
        ],
      });
    }
    const reasonNote = query.reasonNote?.trim();
    if (reasonNote) parts.push({ leadStatusNote: { contains: reasonNote } });
    return { AND: parts };
  }

  /** Columns that live on the lead or a to-one relation. Other sorts stay on created date. */
  private leadOrderBy(sortBy: string, sortDir: 'asc' | 'desc'): Prisma.LeadOrderByWithRelationInput[] {
    const primary: Prisma.LeadOrderByWithRelationInput = (() => {
      switch (sortBy) {
        case 'lead':
          return { leadNumber: sortDir };
        case 'customer':
          return { leadDetail: { fullName: sortDir } };
        case 'mobile':
          return { customer: { mobileNumber: sortDir } };
        case 'pan':
          return { leadDetail: { panNumber: sortDir } };
        case 'dob':
          return { leadDetail: { dateOfBirth: sortDir } };
        case 'city':
          return { leadDetail: { city: { name: sortDir } } };
        case 'state':
          return { leadDetail: { city: { state: { name: sortDir } } } };
        case 'cibil':
          return { leadDetail: { bureauReport: { cibilScore: sortDir } } };
        case 'highestDpd':
          return { leadDetail: { bureauReport: { highestDpd: sortDir } } };
        case 'grade':
          return { leadDetail: { bureauReport: { cibilCreditAssessment: { category: sortDir } } } };
        case 'customerType':
          return { customerType: { displayName: sortDir } };
        case 'leadStatus':
          return { leadStatus: { displayName: sortDir } };
        case 'reasonNote':
          return { leadStatusNote: sortDir };
        case 'attributionChannel':
        case 'channel':
          return { attributionChannel: sortDir };
        case 'ownerSource':
          return { attributionUtm: { utmSource: sortDir } };
        case 'latestSource':
          return { latestSource: sortDir };
        case 'previousOwnerSource':
          return { previousOwnerSource: sortDir };
        case 'ownerChangedAt':
          return { ownerChangedAt: sortDir };
        case 'created':
        default:
          return { createdAt: sortDir };
      }
    })();
    return [primary, { id: 'desc' }];
  }

  async getLeadReportDetails(leadUuid: string) {
    const [lead, liveRepayDate] = await Promise.all([
      this.prisma.read.lead.findUnique({
        where: { uuid: leadUuid },
        include: leadReportInclude,
      }),
      resolveRepaymentDueDateUtc(this.prisma.client),
    ]);
    if (!lead) {
      throw new NotFoundException('Lead not found');
    }
    await this.fillMissingHighestDpd([lead]);
    return mapLeadReport(lead, liveRepayDate);
  }

  private matchesExportFilters(
    row: ReturnType<typeof mapLeadReport>,
    query: ExportLeadReportsQueryDto,
  ): boolean {
    if (query.lead && !matchesExportTextFilter(row.leadNumber, query.lead)) return false;
    if (query.customer && !matchesExportTextFilter(row.panCardName ?? row.fullName, query.customer))
      return false;
    if (query.mobile && !matchesExportTextFilter(row.mobileNumber, query.mobile)) return false;
    if (query.pan && !matchesExportTextFilter(row.panNumber, query.pan)) return false;
    if (query.dob && !matchesExportDateRangeFilter(row.dateOfBirth, query.dob, 'dob')) return false;
    if (query.city && !matchesExportMultiSelectFilter(row.city, query.city)) return false;
    if (query.state && !matchesExportMultiSelectFilter(row.state, query.state)) return false;
    if (query.purpose && !matchesExportMultiSelectFilter(row.purposeOfLoan, query.purpose)) return false;
    if (
      query.offerAmount &&
      !matchesExportNumberRangeFilter(row.loanOfferAmount, query.offerAmount, 'offerAmount')
    )
      return false;
    if (
      query.selectedAmount &&
      !matchesExportNumberRangeFilter(row.loanSelectedAmount, query.selectedAmount, 'selectedAmount')
    )
      return false;
    if (query.cibil && !matchesExportNumberRangeFilter(row.cibilScore, query.cibil, 'cibil')) return false;
    if (
      query.highestDpd &&
      !matchesExportNumberRangeFilter(row.highestDpd, query.highestDpd, 'highestDpd')
    )
      return false;
    if (query.grade && !matchesExportMultiSelectFilter(row.cibilCreditAssessmentCategory, query.grade))
      return false;
    if (query.leadStatus && !matchesExportMultiSelectFilter(row.leadStatusCode, query.leadStatus))
      return false;
    if (query.reason) {
      const haystack = [row.rejectionReasonCode, row.rejectionReasonLabel, row.rejectionNote]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(query.reason.trim().toLowerCase())) return false;
    }
    if (query.reasonNote && !matchesExportTextFilter(row.rejectionNote, query.reasonNote)) return false;
    if (
      query.attributionChannel &&
      !matchesExportMultiSelectFilter(row.attributionChannel, query.attributionChannel)
    )
      return false;
    if (query.ownerSource && !matchesExportTextFilter(row.ownerSource, query.ownerSource)) return false;
    if (query.utmSource && !matchesExportTextFilter(row.utmSource, query.utmSource)) return false;
    if (query.utmMedium && !matchesExportTextFilter(row.utmMedium, query.utmMedium)) return false;
    if (query.utmCampaign && !matchesExportTextFilter(row.utmCampaign, query.utmCampaign)) return false;
    if (query.utmTerm && !matchesExportTextFilter(row.utmTerm, query.utmTerm)) return false;
    if (query.utmContent && !matchesExportTextFilter(row.utmContent, query.utmContent)) return false;
    if (query.latestSource && !matchesExportTextFilter(row.latestSource, query.latestSource)) return false;
    if (
      query.previousOwnerSource &&
      !matchesExportTextFilter(row.previousOwnerSource, query.previousOwnerSource)
    )
      return false;
    if (
      query.ownerChangedAt &&
      !matchesExportDatetimeRangeFilter(row.ownerChangedAt, query.ownerChangedAt, 'ownerChangedAt')
    )
      return false;
    if (
      query.applicationStatus &&
      !matchesExportMultiSelectFilter(row.applicationStatusCode, query.applicationStatus)
    )
      return false;
    if (query.loanStatus && !matchesExportMultiSelectFilter(row.loanStatusCode, query.loanStatus))
      return false;
    if (
      query.repaymentStatus &&
      !matchesExportMultiSelectFilter(row.repaymentStatusCode, query.repaymentStatus)
    )
      return false;
    if (query.created && !matchesExportDatetimeRangeFilter(row.createdAt, query.created, 'created'))
      return false;
    return true;
  }

  private leadReportRowCells(row: ReturnType<typeof mapLeadReport>): SimpleXlsxCell[] {
    return [
      row.leadNumber,
      row.panCardName,
      row.fullName,
      row.mobileNumber,
      row.email,
      toExcelDate(row.dateOfBirth),
      row.panNumber,
      row.gender,
      row.occupation,
      row.city,
      row.state,
      row.pincode,
      row.address,
      toExcelNumber(row.netMonthlyIncome),
      toExcelNumber(row.cibilScore),
      toExcelNumber(row.highestDpd),
      row.cibilCreditAssessmentCategory,
      row.customerTypeLabel,
      row.purposeOfLoan,
      toExcelNumber(row.loanOfferAmount),
      toExcelNumber(row.loanSelectedAmount),
      row.expectedRepaymentDays,
      toExcelNumber(row.interestRate),
      toExcelNumber(row.processingFeePercent),
      toExcelNumber(row.processingFeeAmount),
      toExcelNumber(row.gstPercent),
      toExcelNumber(row.gstAmount),
      toExcelDate(row.expectedRepaymentDate),
      toExcelNumber(row.repaymentAmount),
      row.leadStatusLabel,
      row.rejectionReasonLabel,
      row.rejectionNote,
      samePublicId(row.leadNumber, row.applicationNumber) ? null : row.applicationNumber,
      row.applicationStatusLabel,
      samePublicId(row.leadNumber, row.loanNumber) ? null : row.loanNumber,
      row.loanStatusLabel,
      toExcelNumber(row.principalAmount),
      toExcelNumber(row.netDisbursedAmount),
      toExcelNumber(row.interestAmount),
      toExcelDate(row.disbursedAt),
      toExcelDate(row.loanMaturityDate),
      row.repaymentStatusCode === 'NOT_APPLICABLE' ? null : row.repaymentStatusLabel,
      toExcelNumber(row.latestRepaymentAmount),
      toExcelDate(row.latestRepaymentAt),
      row.attributionChannel,
      row.ownerSource,
      row.utmSource,
      row.utmMedium,
      row.utmCampaign,
      row.utmTerm,
      row.utmContent,
      row.latestSource,
      row.previousOwnerSource,
      toExcelDate(row.ownerChangedAt),
      toExcelDate(row.createdAt),
      row.uuid,
      row.customerUuid,
      row.applicationUuid,
      row.loanUuid,
    ];
  }

  /**
   * Mirrors the LOS Lead Report table's own column filters (same field names as the table's
   * column keys). Almost every column here is a derived label computed by `mapLeadReport` (loan
   * status, repayment status, panCardName's vendor-log fallback, …) rather than a plain stored
   * column, so the JS matcher pass (`matchesExportFilters`) stays the source of truth for every
   * field, exactly as before. But most fields here *do* map 1:1 (or as a safe superset, via a
   * relation `some`) onto a real column, so `buildExportWhere` pushes those down as a Prisma
   * `where` to shrink what the batched fetch pulls back — including `loanStatus` and
   * `repaymentStatus`, via the exhaustive raw-`loan_status.name` supersets in
   * `repaymentStatusRawLoanStatusSuperset`. Loan status is filtered from the effective label
   * (an open ACTIVE loan past maturity counts as Overdue). Only `customer` has no safe
   * SQL equivalent at all (it falls back to a panCardName parsed from a vendor-log JSON payload) and
   * is left entirely to the JS pass. Requires at least one filter, same as the download button
   * staying disabled until a filter matches a row. Streams straight to `res`, cursor-paged from the
   * DB in batches.
   */
  async exportLeadReportsWorkbook(query: ExportLeadReportsQueryDto, res: Response): Promise<void> {
    requireAtLeastOneExportFilter(
      Object.values(query),
      'Apply at least one filter before downloading the lead report dump.',
    );
    const where = await this.buildExportWhere(query);

    await streamXlsxWorkbook(res, {
      sheetName: 'Lead report',
      headers: LEAD_REPORT_HEADERS,
      rows: this.streamLeadReportsForExport(where, query),
    });
  }

  /**
   * Best-effort SQL pre-filter for `exportLeadReportsWorkbook` — every condition here is either an
   * exact 1:1 mapping to a stored column, or (for `applications`/`attributionUtm`, which the report only
   * reads the *latest* row of) a `some` match that's a safe superset of the JS pass's real
   * condition. Either way `matchesExportFilters` still re-checks every row afterward, so a bug here
   * can only ever over-fetch, never silently drop a row that should be in the report.
   */
  private async buildExportWhere(query: ExportLeadReportsQueryDto): Promise<Prisma.LeadWhereInput> {
    const and: Prisma.LeadWhereInput[] = [];

    const leadText = query.lead?.trim();
    if (leadText) and.push({ leadNumber: { contains: leadText } });

    const mobileText = query.mobile?.trim();
    if (mobileText) and.push({ customer: { mobileNumber: { contains: mobileText } } });

    const panText = query.pan?.trim();
    if (panText) and.push({ leadDetail: { panNumber: { contains: panText } } });

    const dob = parseExportDateRange(query.dob, 'dob');
    if (dob) and.push({ leadDetail: { dateOfBirth: { gte: dob.start, lte: dob.end } } });

    const cityValues = this.multiSelectSqlValues(query.city);
    if (cityValues) and.push({ leadDetail: { city: { name: { in: cityValues } } } });

    const stateValues = this.multiSelectSqlValues(query.state);
    if (stateValues) and.push({ leadDetail: { city: { state: { name: { in: stateValues } } } } });

    const purposeValues = this.multiSelectSqlValues(query.purpose);
    if (purposeValues) {
      and.push({
        applications: { some: { details: { reasonForLoan: { name: { in: purposeValues } } } } },
      });
    }

    const offerAmountRange = parseExportNumberRange(query.offerAmount, 'offerAmount');
    if (offerAmountRange) {
      and.push({
        applications: {
          some: {
            preApprovedLoanAmount: {
              ...(offerAmountRange.min != null ? { gte: offerAmountRange.min } : {}),
              ...(offerAmountRange.max != null ? { lte: offerAmountRange.max } : {}),
            },
          },
        },
      });
    }

    const selectedAmountRange = parseExportNumberRange(query.selectedAmount, 'selectedAmount');
    if (selectedAmountRange) {
      and.push({
        applications: {
          some: {
            details: {
              selectedLoanAmount: {
                ...(selectedAmountRange.min != null ? { gte: selectedAmountRange.min } : {}),
                ...(selectedAmountRange.max != null ? { lte: selectedAmountRange.max } : {}),
              },
            },
          },
        },
      });
    }

    const cibilRange = parseExportNumberRange(query.cibil, 'cibil');
    if (cibilRange) {
      and.push({
        leadDetail: {
          bureauReport: {
            cibilScore: {
              ...(cibilRange.min != null ? { gte: cibilRange.min } : {}),
              ...(cibilRange.max != null ? { lte: cibilRange.max } : {}),
            },
          },
        },
      });
    }

    const highestDpdRange = parseExportNumberRange(query.highestDpd, 'highestDpd');
    if (highestDpdRange) {
      and.push({
        leadDetail: {
          bureauReport: {
            highestDpd: {
              ...(highestDpdRange.min != null ? { gte: highestDpdRange.min } : {}),
              ...(highestDpdRange.max != null ? { lte: highestDpdRange.max } : {}),
            },
          },
        },
      });
    }

    const gradeValues = this.multiSelectSqlValues(query.grade);
    if (gradeValues) {
      and.push({
        leadDetail: { bureauReport: { cibilCreditAssessment: { category: { in: gradeValues } } } },
      });
    }

    const customerTypes = await this.customerTypeService.parseFilterOrThrow(query.customerType);
    if (customerTypes) and.push({ customerType: { customerTypeKey: { in: customerTypes } } });

    const leadStatusValues = this.multiSelectSqlValues(query.leadStatus);
    if (leadStatusValues) and.push({ leadStatus: { name: { in: leadStatusValues } } });

    const applicationStatusValues = this.multiSelectSqlValues(query.applicationStatus);
    if (applicationStatusValues) {
      and.push({
        applications: { some: { applicationStatus: { name: { in: applicationStatusValues } } } },
      });
    }

    const channelValues = this.multiSelectSqlValues(query.attributionChannel);
    if (channelValues) {
      const channels = channelValues
        .map((value) => value.toUpperCase())
        .filter((value): value is LeadAttributionChannel =>
          (Object.values(LeadAttributionChannel) as string[]).includes(value),
        );
      if (channels.length > 0) and.push({ attributionChannel: { in: channels } });
    }

    const ownerSourceText = query.ownerSource?.trim();
    if (ownerSourceText) {
      const lower = ownerSourceText.toLowerCase();
      const ownerOr: Prisma.LeadWhereInput[] = [
        { attributionUtm: { utmSource: { contains: ownerSourceText } } },
      ];
      if ('repeat'.includes(lower)) ownerOr.push({ attributionChannel: LeadAttributionChannel.REPEAT });
      if ('organic'.includes(lower)) ownerOr.push({ attributionChannel: LeadAttributionChannel.ORGANIC });
      and.push({ OR: ownerOr });
    }

    const utmSourceText = query.utmSource?.trim();
    if (utmSourceText) and.push({ attributionUtm: { utmSource: { contains: utmSourceText } } });

    const utmMediumText = query.utmMedium?.trim();
    if (utmMediumText) and.push({ attributionUtm: { utmMedium: { contains: utmMediumText } } });

    const utmCampaignText = query.utmCampaign?.trim();
    if (utmCampaignText) and.push({ attributionUtm: { utmCampaign: { contains: utmCampaignText } } });

    const utmTermText = query.utmTerm?.trim();
    if (utmTermText) and.push({ attributionUtm: { utmTerm: { contains: utmTermText } } });

    const utmContentText = query.utmContent?.trim();
    if (utmContentText) and.push({ attributionUtm: { utmContent: { contains: utmContentText } } });

    const latestSourceText = query.latestSource?.trim();
    if (latestSourceText) and.push({ latestSource: { contains: latestSourceText } });

    const previousOwnerSourceText = query.previousOwnerSource?.trim();
    if (previousOwnerSourceText) {
      and.push({ previousOwnerSource: { contains: previousOwnerSourceText } });
    }

    const ownerChangedRange = parseExportDatetimeRange(query.ownerChangedAt, 'ownerChangedAt');
    if (ownerChangedRange) {
      and.push({ ownerChangedAt: { gte: ownerChangedRange.start, lte: ownerChangedRange.end } });
    }

    const createdRange = parseExportDatetimeRange(query.created, 'created');
    if (createdRange) and.push({ createdAt: { gte: createdRange.start, lte: createdRange.end } });

    // `loanStatus` and `repaymentStatus` are derived labels, not stored columns, but each maps onto
    // a known, exhaustive superset of raw `loan_status.name` values (see the two helpers above) —
    // pushing that superset down still shrinks what the batched fetch pulls back, and
    // `matchesExportFilters` re-checks the exact effective value on every row afterward, so this can
    // only ever over-fetch, never silently drop a row that should be in the report.
    const loanStatusValues = this.multiSelectSqlValues(query.loanStatus);
    if (loanStatusValues) {
      const today = istCalendarDateUtc();
      const or: Prisma.LeadWhereInput[] = loanStatusValues.map((value) => {
        const code = value.toUpperCase();
        if (code === LOAN_STATUS.OVERDUE) {
          return {
            applications: {
              some: {
                loanAccount: {
                  OR: [
                    { loanStatus: { name: LOAN_STATUS.OVERDUE } },
                    {
                      closedAt: null,
                      loanStatus: { name: LOAN_STATUS.ACTIVE },
                      loanMaturityDate: { lt: today },
                    },
                  ],
                },
              },
            },
          };
        }
        if (code === LOAN_STATUS.ACTIVE) {
          return {
            applications: {
              some: {
                loanAccount: {
                  loanStatus: { name: LOAN_STATUS.ACTIVE },
                  NOT: { closedAt: null, loanMaturityDate: { lt: today } },
                },
              },
            },
          };
        }
        return {
          applications: { some: { loanAccount: { loanStatus: { name: code } } } },
        };
      });
      and.push(or.length === 1 ? or[0]! : { OR: or });
    }

    const repaymentStatusValues = this.multiSelectSqlValues(query.repaymentStatus);
    if (repaymentStatusValues) {
      const rawSupersets = repaymentStatusValues.map((value) => repaymentStatusRawLoanStatusSuperset(value));
      // Any value with no safe superset (`NOT_APPLICABLE` — no loan at all) forces the whole filter
      // back onto the JS pass instead of risking a `some` that can't express "no loan".
      if (rawSupersets.every((set) => set != null)) {
        const rawStatuses = [...new Set(rawSupersets.flatMap((set) => set as string[]))];
        and.push({ applications: { some: { loanAccount: { loanStatus: { name: { in: rawStatuses } } } } } });
      }
    }

    // Not pushed to SQL — no safe stored-column equivalent, JS pass (`matchesExportFilters`)
    // stays the only judge:
    //  - `customer`: matches panCardName (parsed from a vendor-log JSON payload) falling back to
    //    fullName — a DB `contains` on fullName alone could exclude rows that only match via
    //    panCardName.
    //  - `reason`: matches across rejection reason code, label, *and* the free-text lead status
    //    note (plus the synthetic penny-drop fallback) — same rationale as the Applications
    //    table's own `reason` filter.

    return and.length > 0 ? { AND: and } : {};
  }

  /**
   * Parses a comma-separated multi-select filter value into the list to use in a SQL `in`. Returns
   * null (meaning: don't add a SQL condition, leave this field entirely to the JS pass) when the
   * filter is unset, or when it includes the "(blank)" sentinel — matching that would require an
   * `OR field IS NULL` this helper doesn't attempt, and skipping is always safe (over-fetch only).
   */
  private multiSelectSqlValues(filterValue: string | undefined): string[] | null {
    const trimmed = filterValue?.trim();
    if (!trimmed) return null;
    const selected = [...new Set(trimmed.split(',').map((v) => v.trim()).filter(Boolean))];
    if (selected.length === 0) return null;
    if (selected.some((v) => v.toLowerCase() === EXPORT_EMPTY_FILTER_VALUE.toLowerCase())) return null;
    return selected;
  }

  /** Computes highest DPD for exported or opened leads whose bureau row is not stored yet. */
  private async fillMissingHighestDpd(leads: LeadReportRecord[]): Promise<void> {
    const filled = backfilledHighestDpdByUuid();
    const missingIds: bigint[] = [];
    const seen = new Set<string>();
    for (const lead of leads) {
      const bureau = lead.leadDetail?.bureauReport;
      if (!bureau || bureau.highestDpd != null) continue;
      const remembered = filled.get(bureau.uuid);
      if (remembered != null) {
        bureau.highestDpd = remembered;
        continue;
      }
      const key = bureau.id.toString();
      if (seen.has(key)) continue;
      seen.add(key);
      missingIds.push(bureau.id);
    }
    if (missingIds.length === 0) return;

    const stored = new Map<string, number>();
    for (let offset = 0; offset < missingIds.length; offset += 20) {
      const slice = missingIds.slice(offset, offset + 20);
      const payloads = await this.prisma.read.bureauReport.findMany({
        where: { id: { in: slice } },
        select: { id: true, rawPayload: true },
      });
      for (const row of payloads) {
        stored.set(row.id.toString(), highestDpdDaysFromBureauPayload(row.rawPayload));
      }
    }
    for (const lead of leads) {
      const bureau = lead.leadDetail?.bureauReport;
      if (!bureau || bureau.highestDpd != null) continue;
      const days = stored.get(bureau.id.toString());
      if (days != null) bureau.highestDpd = days;
    }
  }

  private async *streamLeadReportsForExport(
    where: Prisma.LeadWhereInput,
    query: ExportLeadReportsQueryDto,
  ): AsyncGenerator<SimpleXlsxCell[]> {
    let cursorId: bigint | undefined;
    const exportStartedAt = Date.now();
    let batches = 0;
    let scanned = 0;
    let yielded = 0;
    let findMs = 0;
    let dpdMs = 0;
    const liveRepayDate = await resolveRepaymentDueDateUtc(this.prisma.client);

    for (;;) {
      const findStartedAt = Date.now();
      const batch = await this.prisma.read.lead.findMany({
        take: EXPORT_BATCH_SIZE,
        ...(cursorId != null ? { skip: 1, cursor: { id: cursorId } } : {}),
        where: { isInternalTesting: false, ...where },
        orderBy: { id: 'desc' },
        include: leadReportInclude,
      });
      findMs += Date.now() - findStartedAt;
      if (batch.length === 0) break;

      const dpdStartedAt = Date.now();
      await this.fillMissingHighestDpd(batch);
      dpdMs += Date.now() - dpdStartedAt;
      batches += 1;
      scanned += batch.length;

      for (const record of batch) {
        const row = mapLeadReport(record, liveRepayDate);
        if (!this.matchesExportFilters(row, query)) continue;
        yielded += 1;
        yield this.leadReportRowCells(row);
      }

      cursorId = batch[batch.length - 1]!.id;
      if (batch.length < EXPORT_BATCH_SIZE) break;
    }
    // #region agent log
    fetch('http://127.0.0.1:7874/ingest/5773de29-5e55-4542-84d3-46fc93d4f34b',{method:'POST',headers:{'Content-Type':'application/json','X-Debug-Session-Id':'0c68ca'},body:JSON.stringify({sessionId:'0c68ca',hypothesisId:'C',location:'los-lead-report.service.ts:streamLeadReportsForExport',message:'Lead report export timings',data:{batches,scanned,yielded,findMs,dpdMs,totalMs:Date.now()-exportStartedAt,sqlFilterCount:Object.keys(where).length},timestamp:Date.now()})}).catch(()=>{});
    // #endregion
  }
}
