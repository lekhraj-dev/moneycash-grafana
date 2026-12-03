import { Injectable, Logger, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { LeadAttributionChannel, type Prisma } from '@prisma/client';
import type { Response } from 'express';
import { APPLICATION_STATUS } from '../../../common/constants/application.constants';
import { LOAN_STATUS } from '../../../common/constants/loan.constants';
import { COLLECTED_REPAYMENT_STATUSES } from '../../../common/constants/loan-repayment.constants';
import { BounceChargeTierResolverService } from '../../../common/loan/bounce-charge-tier.resolver';
import type { PenalChargeConfig } from '../../../common/loan/bounce-charge.util';
import { resolveLoanBalanceSnapshot } from '../../../common/loan/loan-balance-snapshot.util';
import { roundInr2 } from '../../../common/loan/loan-repayment-outstanding.util';
import { loadRepayCoolingPeriodDays } from '../../../common/loan/repay-cooling-period.util';
import { REJECTION_REASON, rejectionReasonDisplayLabel, toRejectionReasonDto } from '../../../common/constants/rejection-reason.constants';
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
import {
  backfilledBureauDateOfBirthByUuid,
  startBureauDateOfBirthBackfill,
  storeBureauDateOfBirth,
} from '../../../common/cibil/bureau-date-of-birth';
import { backfilledHighestDpdByUuid, startHighestDpdBackfill } from '../../../common/cibil/highest-dpd';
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
import { isMissingDatabaseColumnError } from '../../../../prisma/prisma-client';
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
      panCardName: true,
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
          dateOfBirth: true,
          dateOfBirthResolved: true,
          cibilCreditAssessment: { select: { category: true } },
        },
      },
    },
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
      references: {
        orderBy: { referenceIndex: 'asc' as const },
        select: {
          referenceIndex: true,
          fullName: true,
          mobileNumber: true,
          relation: { select: { name: true } },
        },
      },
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
          id: true,
          uuid: true,
          loanNumber: true,
          principalAmount: true,
          netDisbursedAmount: true,
          interestRate: true,
          interestAmount: true,
          waivedAmount: true,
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

/** Same read shape for a database that has not applied `pan_card_name` yet. */
const leadReportIncludeWithoutPanCardName = {
  ...leadReportInclude,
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
          dateOfBirth: true,
          dateOfBirthResolved: true,
          cibilCreditAssessment: { select: { category: true } },
        },
      },
    },
  },
} satisfies Prisma.LeadInclude;

type LeadReportRecord = Prisma.LeadGetPayload<{ include: typeof leadReportInclude }>;

/** Batch size for the export's cursor-paged fetch. Rows are narrow (no vendor JSON). */
const EXPORT_BATCH_SIZE = 1000;

/** Unfiltered book cards. They do not depend on the table filters. */
const SUMMARY_TTL_MS = 60_000;

type LeadReportSummary = {
  total: number;
  withApplication: number;
  disbursed: number;
  overdue: number;
  paid: number;
};

/** PAN card name column: stored NSDL name, otherwise the name the customer entered. */
function leadReportCustomerWhere(customer: string, panCardNameColumn: boolean): Prisma.LeadWhereInput {
  const text = customer.trim();
  if (!panCardNameColumn) return { leadDetail: { fullName: { contains: text } } };
  return {
    OR: [
      { leadDetail: { panCardName: { contains: text } } },
      { leadDetail: { fullName: { contains: text } } },
    ],
  };
}

/**
 * Superset of the report's rejection-reason text match (code, display label, note,
 * and the synthetic penny-drop label when the lead has no reason of its own).
 * `matchesExportFilters` still checks the exact displayed value.
 */
function leadReportReasonWhere(reason: string): Prisma.LeadWhereInput {
  const text = reason.trim();
  const needle = text.toLowerCase();
  const or: Prisma.LeadWhereInput[] = [
    { rejectionReason: { name: { contains: text } } },
    { leadStatusNote: { contains: text } },
  ];
  const labelCodes = (Object.values(REJECTION_REASON) as string[]).filter((code) =>
    rejectionReasonDisplayLabel(code).toLowerCase().includes(needle),
  );
  if (labelCodes.length > 0) {
    or.push({ rejectionReason: { name: { in: labelCodes } } });
  }
  const pennyLabel = rejectionReasonDisplayLabel(REJECTION_REASON.PENNYDROP_FAILED).toLowerCase();
  if (
    pennyLabel.includes(needle) ||
    REJECTION_REASON.PENNYDROP_FAILED.toLowerCase().includes(needle)
  ) {
    or.push({
      rejectionReasonId: null,
      applications: {
        some: { applicationStatus: { name: APPLICATION_STATUS.PENNYDROP_FAILED } },
      },
    });
  }
  return { OR: or };
}

function moneyOrNull(value: number | null | undefined): string | null {
  if (value == null || !Number.isFinite(value)) return null;
  return (Math.round(value * 100) / 100).toFixed(2);
}

/** Per-request inputs for the loan balance columns (paid / remaining / overdue). */
type LeadReportBalanceContext = {
  /** Collected repayment total keyed by `loan_account.id`. */
  paidByLoanId: ReadonlyMap<string, number>;
  penal: PenalChargeConfig;
  coolingPeriodDays: number;
};

type LeadReportReference = LeadReportRecord['applications'][number]['references'][number];

function referenceAt(references: LeadReportReference[] | undefined, index: number) {
  const ref = references?.find((r) => r.referenceIndex === index) ?? null;
  return {
    name: ref ? formatLosPersonName(ref.fullName) : null,
    mobile: ref?.mobileNumber?.trim() || null,
    relation: ref?.relation?.name ?? null,
  };
}

function mapLeadReport(
  lead: LeadReportRecord,
  liveRepayDate: Date | null | undefined,
  balanceContext: LeadReportBalanceContext,
  filledHighestDpd?: ReadonlyMap<string, number>,
  filledCibilDob?: ReadonlyMap<string, string | null>,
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
  const balance = loan
    ? resolveLoanBalanceSnapshot(
        {
          principalAmount: loan.principalAmount,
          interestRate: loan.interestRate,
          interestAmount: loan.interestAmount,
          totalRepaymentAmount: loan.totalRepaymentAmount,
          disbursedAt: loan.disbursedAt,
          loanMaturityDate: loan.loanMaturityDate,
          closedAt: loan.closedAt,
          waivedAmount: loan.waivedAmount,
          expectedRepaymentDate: application?.details?.expectedRepaymentDate,
          expectedRepaymentDays: application?.details?.expectedRepaymentDays,
        },
        {
          totalPaidInr: balanceContext.paidByLoanId.get(loan.id.toString()) ?? 0,
          penal: balanceContext.penal,
          coolingPeriodDays: balanceContext.coolingPeriodDays,
        },
      )
    : null;
  const reference1 = referenceAt(application?.references, 1);
  const reference2 = referenceAt(application?.references, 2);

  return {
    uuid: lead.uuid,
    leadNumber: lead.leadNumber,
    customerUuid: lead.customer.uuid,
    fullName: enteredName,
    panCardName: formatLosPersonName(profile && 'panCardName' in profile ? profile.panCardName : null) ?? enteredName,
    mobileNumber: lead.customer.mobileNumber,
    email: profile?.emailId?.trim() || details?.emailId?.trim() || null,
    dateOfBirth: isoDateOnly(profile?.dateOfBirth),
    cibilDateOfBirth:
      isoDateOnly(profile?.bureauReport?.dateOfBirth) ??
      (profile?.bureauReport ? filledCibilDob?.get(profile.bureauReport.uuid) ?? null : null),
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
    /** With a loan: the interest inside `totalPayableAmount` (excludes overdue-days interest). */
    interestAmount: balance
      ? moneyOrNull(balance.interestInr)
      : (loan?.interestAmount?.toString() ?? moneyOrNull(fees.interestAmount)),
    totalRepaymentAmount: loan?.totalRepaymentAmount?.toString() ?? moneyOrNull(fees.repaymentAmount),
    disbursedAt: loan?.disbursedAt?.toISOString() ?? null,
    loanMaturityDate: isoDateOnly(loan?.loanMaturityDate),
    repaymentStatusCode: repayment.code,
    repaymentStatusLabel: repayment.label,
    latestRepaymentAmount: latestRepayment?.amount?.toString() ?? null,
    latestRepaymentAt: latestRepayment?.paidAt?.toISOString() ?? null,
    overdueDays: balance ? balance.overdueDays : null,
    /** Penal + overdue-days interest, before waiver. */
    overdueAmount: balance ? moneyOrNull(balance.overdueChargesInr) : null,
    /** Principal + interest + overdue charges, before waiver and payments. */
    totalPayableAmount: balance ? moneyOrNull(balance.totalPayableInr) : null,
    waivedAmount: balance ? moneyOrNull(balance.waivedInr) : null,
    totalPaidAmount: balance ? moneyOrNull(balance.totalPaidInr) : null,
    remainingAmount: balance ? moneyOrNull(balance.outstandingInr) : null,
    /** SETTLED = paid off after a LOS charge waiver; this is what was actually collected. */
    settlementAmount:
      balance && effectiveLoan?.code === LOAN_STATUS.SETTLED ? moneyOrNull(balance.totalPaidInr) : null,
    reference1Name: reference1.name,
    reference1Mobile: reference1.mobile,
    reference1Relation: reference1.relation,
    reference2Name: reference2.name,
    reference2Mobile: reference2.mobile,
    reference2Relation: reference2.relation,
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
  'Customer DOB',
  'CIBIL DOB',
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
  'Loan amount (principal)',
  'Net disbursed',
  'Interest amount',
  'Overdue days',
  'Overdue amount',
  'Total payable',
  'Waived amount',
  'Total paid',
  'Remaining amount',
  'Settlement amount',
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
  'Disbursed at',
  'Due date',
  'Repayment status',
  'Latest repayment amount',
  'Latest repayment at',
  'Reference 1 name',
  'Reference 1 relation',
  'Reference 1 mobile',
  'Reference 2 name',
  'Reference 2 relation',
  'Reference 2 mobile',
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
export class LosLeadReportService implements OnModuleInit {
  private readonly logger = new Logger(LosLeadReportService.name);
  private summaryCache: { at: number; value: LeadReportSummary } | null = null;
  private summaryInflight: Promise<LeadReportSummary> | null = null;
  /** Null until the first read probes `lead_detail.pan_card_name`. */
  private panCardNameColumn: boolean | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly customerTypeService: CustomerTypeService,
    private readonly bounceChargeTiers: BounceChargeTierResolverService,
  ) {}

  /** Settings shared by every row's balance calculation — load once per request / export. */
  private async loadBalanceSettings(): Promise<Omit<LeadReportBalanceContext, 'paidByLoanId'>> {
    const [penal, coolingPeriodDays] = await Promise.all([
      this.bounceChargeTiers.loadPenalConfig(),
      loadRepayCoolingPeriodDays(this.prisma.read),
    ]);
    return { penal, coolingPeriodDays };
  }

  /** Collected (SUCCESS / PARTIAL) repayment totals for the loans on these leads, in one query. */
  private async paidByLoanId(leads: LeadReportRecord[]): Promise<Map<string, number>> {
    const loanIds: bigint[] = [];
    for (const lead of leads) {
      const loanId = lead.applications[0]?.loanAccount?.id;
      if (loanId != null) loanIds.push(loanId);
    }
    const paid = new Map<string, number>();
    if (loanIds.length === 0) return paid;
    const rows = await this.prisma.read.loanRepayment.groupBy({
      by: ['loanAccountId'],
      where: { loanAccountId: { in: loanIds }, status: { in: COLLECTED_REPAYMENT_STATUSES } },
      _sum: { amount: true },
    });
    for (const row of rows) {
      paid.set(row.loanAccountId.toString(), roundInr2(Number(row._sum.amount ?? 0)));
    }
    return paid;
  }

  /** Fills missing `highest_dpd` in the background. List and export only read the stored column. */
  onModuleInit(): void {
    void startHighestDpdBackfill(this.prisma.client);
    void startBureauDateOfBirthBackfill(this.prisma.client);
  }

  /**
   * Production can be serving this build before migration
   * `20261024120000_lead_report_pan_card_name` is applied. Reads then use the entered name
   * instead of failing the report with a 500.
   */
  private async panCardNameColumnReady(): Promise<boolean> {
    if (this.panCardNameColumn != null) return this.panCardNameColumn;
    try {
      await this.prisma.client.$queryRaw`SELECT pan_card_name FROM lead_detail LIMIT 0`;
      this.panCardNameColumn = true;
    } catch (err) {
      if (!isMissingDatabaseColumnError(err)) throw err;
      this.panCardNameColumn = false;
      this.logger.error(
        'lead_detail.pan_card_name is missing. Apply migration 20261024120000_lead_report_pan_card_name. The lead report is using the entered name until then.',
      );
    }
    return this.panCardNameColumn;
  }

  private async leadReportReadInclude() {
    return (await this.panCardNameColumnReady()) ? leadReportInclude : leadReportIncludeWithoutPanCardName;
  }

  async listLeadReports(query: ListLeadReportsQueryDto = {}) {
    const pageSize = Math.min(500, Math.max(1, query.pageSize ?? 100));
    const requestedPage = Math.max(1, query.page ?? 1);
    const sortDir = query.sortDir === 'asc' ? 'asc' : 'desc';
    const sortBy = query.sortBy?.trim() || 'created';
    const include = await this.leadReportReadInclude();
    const where = await this.listWhere(query);

    const [filteredTotal, summary, liveRepayDate, balanceSettings] = await Promise.all([
      this.prisma.read.lead.count({ where }),
      this.leadReportSummary(),
      resolveRepaymentDueDateUtc(this.prisma.client),
      this.loadBalanceSettings(),
    ]);
    const totalPages = Math.max(1, Math.ceil(filteredTotal / pageSize));
    const page = Math.min(requestedPage, totalPages);
    const leads = await this.prisma.read.lead.findMany({
      where,
      orderBy: this.leadOrderBy(sortBy, sortDir),
      skip: (page - 1) * pageSize,
      take: pageSize,
      include,
    });
    const filled = backfilledHighestDpdByUuid();
    const filledCibilDob = backfilledBureauDateOfBirthByUuid();
    const balanceContext = {
      ...balanceSettings,
      paidByLoanId: await this.paidByLoanId(leads as LeadReportRecord[]),
    };
    const items = leads.map((lead) =>
      mapLeadReport(lead as LeadReportRecord, liveRepayDate, balanceContext, filled, filledCibilDob),
    );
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
  private leadReportSummary(): Promise<LeadReportSummary> {
    const cached = this.summaryCache;
    if (cached && Date.now() - cached.at < SUMMARY_TTL_MS) {
      return Promise.resolve(cached.value);
    }
    if (!this.summaryInflight) {
      this.summaryInflight = this.loadLeadReportSummary()
        .then((value) => {
          this.summaryCache = { at: Date.now(), value };
          return value;
        })
        .finally(() => {
          this.summaryInflight = null;
        });
    }
    return this.summaryInflight;
  }

  private async loadLeadReportSummary(): Promise<LeadReportSummary> {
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
    return { total, withApplication, disbursed, overdue, paid };
  }

  private async listWhere(query: ListLeadReportsQueryDto): Promise<Prisma.LeadWhereInput> {
    const parts: Prisma.LeadWhereInput[] = [{ isInternalTesting: false }];
    const columns = await this.buildExportWhere(query);
    if (Object.keys(columns).length > 0) parts.push(columns);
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
        case 'cibilDob':
          return { leadDetail: { bureauReport: { dateOfBirth: sortDir } } };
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
    const include = await this.leadReportReadInclude();
    const [lead, liveRepayDate, balanceSettings] = await Promise.all([
      this.prisma.read.lead.findUnique({
        where: { uuid: leadUuid },
        include,
      }),
      resolveRepaymentDueDateUtc(this.prisma.client),
      this.loadBalanceSettings(),
    ]);
    if (!lead) {
      throw new NotFoundException('Lead not found');
    }
    const record = lead as LeadReportRecord;
    const [paidByLoanId] = await Promise.all([
      this.paidByLoanId([record]),
      this.fillMissingCibilDob([record]),
    ]);
    const filledCibilDob = backfilledBureauDateOfBirthByUuid();
    return mapLeadReport(
      record,
      liveRepayDate,
      { ...balanceSettings, paidByLoanId },
      backfilledHighestDpdByUuid(),
      filledCibilDob,
    );
  }

  private matchesExportFilters(
    row: ReturnType<typeof mapLeadReport>,
    query: ExportLeadReportsQueryDto,
  ): boolean {
    if (query.lead && !matchesExportTextFilter(row.leadNumber, query.lead)) return false;
    if (
      query.customer &&
      !matchesExportTextFilter(row.panCardName, query.customer) &&
      !matchesExportTextFilter(row.fullName, query.customer)
    )
      return false;
    if (query.mobile && !matchesExportTextFilter(row.mobileNumber, query.mobile)) return false;
    if (query.pan && !matchesExportTextFilter(row.panNumber, query.pan)) return false;
    if (query.dob && !matchesExportDateRangeFilter(row.dateOfBirth, query.dob, 'dob')) return false;
    if (
      query.cibilDob &&
      !matchesExportDateRangeFilter(row.cibilDateOfBirth, query.cibilDob, 'cibilDob')
    )
      return false;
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
      toExcelDate(row.cibilDateOfBirth),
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
      toExcelNumber(row.principalAmount),
      toExcelNumber(row.netDisbursedAmount),
      toExcelNumber(row.interestAmount),
      row.overdueDays,
      toExcelNumber(row.overdueAmount),
      toExcelNumber(row.totalPayableAmount),
      toExcelNumber(row.waivedAmount),
      toExcelNumber(row.totalPaidAmount),
      toExcelNumber(row.remainingAmount),
      toExcelNumber(row.settlementAmount),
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
      toExcelDate(row.disbursedAt),
      toExcelDate(row.loanMaturityDate),
      row.repaymentStatusCode === 'NOT_APPLICABLE' ? null : row.repaymentStatusLabel,
      toExcelNumber(row.latestRepaymentAmount),
      toExcelDate(row.latestRepaymentAt),
      row.reference1Name,
      row.reference1Relation,
      row.reference1Mobile,
      row.reference2Name,
      row.reference2Relation,
      row.reference2Mobile,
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
   * Streams the filtered lead report. Column filters are pushed into SQL
   * (`buildExportWhere`), including customer name and rejection reason. `matchesExportFilters`
   * still re-checks each row so a superset predicate (latest-application `some`, effective
   * loan status, repayment status) cannot add a row the table would hide. Requires at least
   * one filter. Streams straight to `res`, cursor-paged from the DB.
   */
  async exportLeadReportsWorkbook(query: ExportLeadReportsQueryDto, res: Response): Promise<void> {
    requireAtLeastOneExportFilter(
      Object.values(query),
      'Apply at least one filter before downloading the lead report dump.',
    );
    await this.panCardNameColumnReady();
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

    const customerText = query.customer?.trim();
    if (customerText) and.push(leadReportCustomerWhere(customerText, this.panCardNameColumn === true));

    const mobileText = query.mobile?.trim();
    if (mobileText) and.push({ customer: { mobileNumber: { contains: mobileText } } });

    const panText = query.pan?.trim();
    if (panText) and.push({ leadDetail: { panNumber: { contains: panText } } });

    const dob = parseExportDateRange(query.dob, 'dob');
    if (dob) and.push({ leadDetail: { dateOfBirth: { gte: dob.start, lte: dob.end } } });

    const cibilDob = parseExportDateRange(query.cibilDob, 'cibilDob');
    if (cibilDob) {
      and.push({
        leadDetail: { bureauReport: { dateOfBirth: { gte: cibilDob.start, lte: cibilDob.end } } },
      });
    }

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

    const reasonText = query.reason?.trim();
    if (reasonText) and.push(leadReportReasonWhere(reasonText));

    const reasonNoteText = query.reasonNote?.trim();
    if (reasonNoteText) and.push({ leadStatusNote: { contains: reasonNoteText } });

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

  /** Resolves bureau borrower DOB for leads whose bureau row is not stored yet. */
  private async fillMissingCibilDob(leads: LeadReportRecord[]): Promise<void> {
    const filled = backfilledBureauDateOfBirthByUuid();
    const missingIds: bigint[] = [];
    const seen = new Set<string>();
    for (const lead of leads) {
      const bureau = lead.leadDetail?.bureauReport;
      if (!bureau || bureau.dateOfBirthResolved) continue;
      if (filled.has(bureau.uuid)) {
        const iso = filled.get(bureau.uuid);
        bureau.dateOfBirth = iso ? new Date(`${iso}T00:00:00.000Z`) : null;
        bureau.dateOfBirthResolved = true;
        continue;
      }
      const key = bureau.id.toString();
      if (seen.has(key)) continue;
      seen.add(key);
      missingIds.push(bureau.id);
    }
    if (missingIds.length === 0) return;

    const stored = new Map<string, string | null>();
    for (let offset = 0; offset < missingIds.length; offset += 20) {
      const slice = missingIds.slice(offset, offset + 20);
      const payloads = await this.prisma.client.bureauReport.findMany({
        where: { id: { in: slice } },
        select: { id: true, rawPayload: true },
      });
      const byId = await storeBureauDateOfBirth(
        this.prisma.client,
        payloads.map((row) => ({ id: row.id, rawPayload: row.rawPayload })),
      );
      for (const [id, iso] of byId) stored.set(id, iso);
    }
    for (const lead of leads) {
      const bureau = lead.leadDetail?.bureauReport;
      if (!bureau || bureau.dateOfBirthResolved) continue;
      const iso = stored.get(bureau.id.toString());
      if (!stored.has(bureau.id.toString())) continue;
      bureau.dateOfBirth = iso ? new Date(`${iso}T00:00:00.000Z`) : null;
      bureau.dateOfBirthResolved = true;
    }
  }

  private async *streamLeadReportsForExport(
    where: Prisma.LeadWhereInput,
    query: ExportLeadReportsQueryDto,
  ): AsyncGenerator<SimpleXlsxCell[]> {
    let cursorId: bigint | undefined;
    const [liveRepayDate, balanceSettings] = await Promise.all([
      resolveRepaymentDueDateUtc(this.prisma.client),
      this.loadBalanceSettings(),
    ]);
    const include = await this.leadReportReadInclude();

    for (;;) {
      const batch = await this.prisma.read.lead.findMany({
        relationLoadStrategy: 'join',
        take: EXPORT_BATCH_SIZE,
        ...(cursorId != null ? { skip: 1, cursor: { id: cursorId } } : {}),
        where: { isInternalTesting: false, ...where },
        orderBy: { id: 'desc' },
        include,
      });
      if (batch.length === 0) break;

      const [paidByLoanId] = await Promise.all([
        this.paidByLoanId(batch as LeadReportRecord[]),
        this.fillMissingCibilDob(batch as LeadReportRecord[]),
      ]);
      const balanceContext = { ...balanceSettings, paidByLoanId };
      const filled = backfilledHighestDpdByUuid();
      const filledCibilDob = backfilledBureauDateOfBirthByUuid();

      for (const record of batch) {
        const row = mapLeadReport(
          record as LeadReportRecord,
          liveRepayDate,
          balanceContext,
          filled,
          filledCibilDob,
        );
        if (!this.matchesExportFilters(row, query)) continue;
        yield this.leadReportRowCells(row);
      }

      cursorId = batch[batch.length - 1]!.id;
      if (batch.length < EXPORT_BATCH_SIZE) break;
    }
  }
}
