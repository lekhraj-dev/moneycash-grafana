import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { Response } from 'express';
import { APPLICATION_STATUS } from '../../../common/constants/application.constants';
import { closeLoanStatusName, isClosedLoanStatus, LOAN_STATUS } from '../../../common/constants/loan.constants';
import { LEAD_STATUS } from '../../../common/constants/lead.constants';
import { mapEasebuzzTransferLog } from '../../../common/easebuzz/easebuzz-transfer-log.util';
import { KycFilesService } from '../../../common/kyc/kyc-files.service';
import {
  calendarDaysBetween,
  computeAmountDueNowInr,
  computeInterestAmountInr,
  computeTenureDays,
  resolveContractedTenureDays,
  decimalToNumber,
  istCalendarDateUtc,
} from '../../../common/loan/loan-calculation.util';
import { loadRepayCoolingPeriodDays } from '../../../common/loan/repay-cooling-period.util';
import {
  computePenalChargeInr,
  daysToMaturityIst,
  isRepaymentPastDue,
  overdueDaysFromMaturity,
} from '../../../common/loan/bounce-charge.util';
import { BounceChargeTierResolverService } from '../../../common/loan/bounce-charge-tier.resolver';
import { canDeactivateConvertedLeadForReapply } from '../../../common/loan/customer-open-loan.util';
import {
  billDueNowAfterWaiverInr,
  maxWaiverGivenPaymentsInr,
  waivedAmountFromLoan,
} from '../../../common/loan/loan-charge-waiver.util';
import { CustomerTypeService } from '../../../common/customer-type/customer-type.service';
import { resolveEffectiveLoanStatus } from '../../../common/loan/effective-loan-status.util';
import {
  remainingDueInr,
  roundInr2,
  shouldCloseLoanAfterPayment,
  sumSuccessfulRepaymentsInr,
} from '../../../common/loan/loan-repayment-outstanding.util';
import {
  isCollectedRepaymentStatus,
  LOAN_REPAYMENT_STATUS,
} from '../../../common/constants/loan-repayment.constants';
import { computeFeeAmountsFromLoanDetail } from '../../../common/loan/loan-disbursement-view.util';
import { NocLetterService } from '../../../common/noc/noc-letter.service';
import { kfsLenderCodesFromFilter, nbfcPartnerFromCode } from '../../../common/constants/loan-document.constants';
import { formatLosPersonName } from '../format-los-person-name';
import { PrismaService } from '../../../prisma/prisma.service';
import { streamXlsxWorkbook, type SimpleXlsxCell } from '../../../common/xlsx/simple-xlsx';
import {
  matchesExportTextFilter,
  parseExportDateRange,
  parseExportDatetimeRange,
  parseExportMultiSelect,
  requireAtLeastOneExportFilter,
} from '../../../common/xlsx/export-row-filter.util';
import { CIBIL_GRADE_SET, type CibilGrade } from '../../../common/cibil/cibil-credit-assessment.engine';
import type { ExportLoansQueryDto, ListLoansQueryDto } from '../los-data.controller';
import { LosLoanRepaymentSyncService } from './los-loan-repayment-sync.service';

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

const LOAN_DUMP_HEADERS = [
  'Loan number',
  'Application ID',
  'Name',
  'Mobile',
  'Email',
  'Grade',
  'Customer type',
  'NBFC',
  'Principal',
  'Net disbursed',
  'Interest rate %',
  'Repayment amount',
  'Repayment + penal',
  'Overdue interest',
  'Penal amount',
  'Waived amount',
  'Waived by',
  'Overdue days',
  'Processing fee',
  'GST',
  'Bank name',
  'Bank account (masked)',
  'IFSC',
  'UTR',
  'Loan status',
  'Application status',
  'Disbursed at',
  'Repay by',
  'Closed at',
  'Loan UUID',
  'Application UUID',
  'Customer UUID',
] as const;

function displayName(name: string, displayNameValue: string | null | undefined): string {
  return displayNameValue?.trim() || name;
}

/** Batch size for the export's cursor-paged fetch. */
const EXPORT_BATCH_SIZE = 200;

function maskAccountNumber(value: string | null | undefined): string | null {
  const raw = value?.trim();
  if (!raw) return null;
  if (raw.length <= 4) return raw;
  return `${'*'.repeat(Math.max(raw.length - 4, 0))}${raw.slice(-4)}`;
}

@Injectable()
export class LosLoanService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly customerTypeService: CustomerTypeService,
    private readonly bounceChargeTiers: BounceChargeTierResolverService,
    private readonly repaymentSync: LosLoanRepaymentSyncService,
    private readonly kycFiles: KycFilesService,
    private readonly nocLetter: NocLetterService,
  ) {}

  /** List/export select. Omits `gateway_transfer_json` — that blob is only needed on the loan detail. */
  private readonly loanListSelect = {
    id: true,
    uuid: true,
    loanNumber: true,
    loanAccountNumber: true,
    principalAmount: true,
    netDisbursedAmount: true,
    interestRate: true,
    interestAmount: true,
    totalRepaymentAmount: true,
    disbursedAt: true,
    loanMaturityDate: true,
    utr: true,
    bankAccountNumber: true,
    ifscCode: true,
    closedAt: true,
    isNocSent: true,
    waivedAmount: true,
    waivedAt: true,
    loanStatus: { select: { name: true, displayName: true } },
    waivedByUser: { select: { fullName: true } },
    customer: { select: { uuid: true, mobileNumber: true } },
    application: {
      select: {
        uuid: true,
        applicationNumber: true,
        applicationStatus: { select: { name: true, displayName: true } },
        details: {
          select: {
            emailId: true,
            bankName: true,
            bankAccountNumber: true,
            ifscCode: true,
            selectedLoanAmount: true,
            processingFeePercentage: true,
            gstPercentage: true,
            interestRate: true,
            expectedRepaymentDays: true,
            kfsLender: true,
          },
        },
        lead: {
          select: {
            id: true,
            uuid: true,
            customerType: { select: { customerTypeKey: true, displayName: true } },
            leadDetail: {
              select: {
                fullName: true,
                bureauReport: {
                  select: {
                    cibilCreditAssessment: { select: { category: true } },
                  },
                },
              },
            },
          },
        },
      },
    },
  } satisfies Prisma.LoanAccountSelect;

  private async toLoanListItems(
    loans: Array<Prisma.LoanAccountGetPayload<{ select: LosLoanService['loanListSelect'] }>>,
    penal: Awaited<ReturnType<BounceChargeTierResolverService['loadPenalConfig']>>,
  ) {
    const unsettledByLoanId = await this.repaymentSync.unsettledFlagsByLoanId(loans);

    return loans.map((loan) => {
      const customerType = loan.application.lead.customerType.customerTypeKey;
      const customerTypeLabel = loan.application.lead.customerType.displayName;
      const details = loan.application.details;
      const fees = computeFeeAmountsFromLoanDetail(
        details
          ? {
              selectedLoanAmount: details.selectedLoanAmount,
              interestRate: details.interestRate,
              processingFeePercentage: details.processingFeePercentage,
              gstPercentage: details.gstPercentage,
              expectedRepaymentDays: details.expectedRepaymentDays,
            }
          : null,
        { preferStoredTenure: true },
      );
      const loanNumber = this.resolveLoanNumber(loan);
      const effectiveStatus = resolveEffectiveLoanStatus({
        statusName: loan.loanStatus.name,
        statusDisplayName: loan.loanStatus.displayName,
        loanMaturityDate: loan.loanMaturityDate,
        closedAt: loan.closedAt,
      });

      // Open: days past due as of today. Closed after due: days from maturity through payoff.
      const daysPastDue = overdueDaysFromMaturity(
        loan.loanMaturityDate,
        loan.closedAt ?? new Date(),
      );
      const overdueDays = daysPastDue > 0 ? Math.max(daysPastDue, 1) : 0;
      const pastDue = loan.closedAt == null && overdueDays > 0;
      const principal = decimalToNumber(loan.principalAmount);
      const dailyRate = decimalToNumber(loan.interestRate);
      const penalAmount =
        principal != null ? computePenalChargeInr(principal, overdueDays, penal) : 0;
      const overdueInterestInr =
        principal != null && dailyRate != null && overdueDays > 0
          ? computeInterestAmountInr(principal, dailyRate, overdueDays)
          : 0;
      const storedWaiverInr = waivedAmountFromLoan(loan.waivedAmount);
      const interestBooked = decimalToNumber(loan.interestAmount);
      const totalRepayment =
        principal != null && interestBooked != null
          ? Math.round((principal + interestBooked) * 100) / 100
          : (decimalToNumber(loan.totalRepaymentAmount) ?? 0);
      const bill = billDueNowAfterWaiverInr({
        amountDueBeforePenal: totalRepayment + overdueInterestInr,
        penalInr: penalAmount,
        overdueInterestInr,
        waivedAmountInr: storedWaiverInr,
      });

      return {
        uuid: loan.uuid,
        loanNumber,
        loanAccountNumber: loan.loanAccountNumber,
        applicationUuid: loan.application.uuid,
        applicationNumber: loan.application.applicationNumber,
        customerUuid: loan.customer.uuid,
        leadUuid: loan.application.lead.uuid,
        fullName: formatLosPersonName(loan.application.lead.leadDetail?.fullName),
        cibilCreditAssessmentCategory:
          loan.application.lead.leadDetail?.bureauReport?.cibilCreditAssessment?.category ?? null,
        customerType,
        customerTypeLabel: customerTypeLabel,
        ...nbfcPartnerFromCode(details?.kfsLender),
        mobileNumber: loan.customer.mobileNumber,
        email: details?.emailId ?? null,
        principalAmount: loan.principalAmount.toString(),
        netDisbursedAmount: loan.netDisbursedAmount.toString(),
        interestRate: loan.interestRate.toString(),
        interestAmount: interestBooked != null ? interestBooked.toFixed(2) : loan.interestAmount.toString(),
        totalRepaymentAmount: totalRepayment.toFixed(2),
        /** Unused for overdue charges (penal % applies instead); kept for API compatibility. */
        bounceRatePerDayInr: '0.00',
        /** Penal charge (rate % of principal, min/max capped); 0 unless past due and still open. */
        penalAmount: penalAmount.toFixed(2),
        overdueInterestInr: overdueInterestInr.toFixed(2),
        waivedAmountInr: (pastDue ? bill.appliedWaiverInr : storedWaiverInr).toFixed(2),
        waivedByName: loan.waivedByUser?.fullName ?? null,
        waivedAt: loan.waivedAt?.toISOString() ?? null,
        totalRepaymentWithPenalAmount: (
          Math.round((totalRepayment + overdueInterestInr + penalAmount - (pastDue ? bill.appliedWaiverInr : 0)) * 100) / 100
        ).toFixed(2),
        /** IST calendar days past maturity; 0 when not overdue. */
        overdueDays,
        processingFeeAmount: fees.processingFeeAmount != null ? fees.processingFeeAmount.toFixed(2) : null,
        gstAmount: fees.gstAmount != null ? fees.gstAmount.toFixed(2) : null,
        disbursedAt: loan.disbursedAt.toISOString(),
        loanMaturityDate: loan.loanMaturityDate.toISOString().slice(0, 10),
        utr: loan.utr,
        bankName: details?.bankName ?? null,
        bankAccountMasked: maskAccountNumber(loan.bankAccountNumber ?? details?.bankAccountNumber),
        ifscCode: loan.ifscCode ?? details?.ifscCode ?? null,
        loanStatusCode: effectiveStatus.code,
        loanStatusLabel: effectiveStatus.label,
        applicationStatusCode: loan.application.applicationStatus.name,
        applicationStatusLabel: displayName(
          loan.application.applicationStatus.name,
          loan.application.applicationStatus.displayName,
        ),
        closedAt: loan.closedAt?.toISOString() ?? null,
        isNocSent: loan.isNocSent === true,
        unsettledPaymentLink: unsettledByLoanId.get(loan.id.toString()) === true,
      };
    });
  }

  private loanQueueWhere(extraWhere?: Prisma.LoanAccountWhereInput): Prisma.LoanAccountWhereInput {
    return {
      application: { lead: { isInternalTesting: false } },
      ...(extraWhere ?? {}),
    };
  }

  /**
   * One page of the loan book. Column filters that map to stored fields are applied in SQL.
   * Loan-number and borrower searches match any of the fields the table concatenates.
   */
  async listLoans(query: ListLoansQueryDto = {}) {
    const pageSize = Math.min(500, Math.max(1, query.pageSize ?? 100));
    const requestedPage = Math.max(1, query.page ?? 1);
    const sortDir = query.sortDir === 'asc' ? 'asc' : 'desc';
    const sortBy = query.sortBy?.trim() || 'disbursed';
    const where = this.loanQueueWhere(await this.listWhere(query));

    const [filteredTotal, summary] = await Promise.all([
      this.prisma.read.loanAccount.count({ where }),
      this.loanBookSummary(),
    ]);
    const totalPages = Math.max(1, Math.ceil(filteredTotal / pageSize));
    const page = Math.min(requestedPage, totalPages);
    // Sort and page on ids, then load the full select for just this page. One findMany
    // with the nested select and a sort on a joined column (mobile, borrower, grade…)
    // built every nested subquery for every loan before LIMIT (~11 s p50 in production).
    const pageIds = await this.prisma.read.loanAccount.findMany({
      where,
      orderBy: this.loanOrderBy(sortBy, sortDir),
      skip: filteredTotal === 0 ? 0 : (page - 1) * pageSize,
      take: pageSize,
      select: { id: true },
    });
    const loanRows =
      pageIds.length === 0
        ? []
        : await this.prisma.read.loanAccount.findMany({
            where: { id: { in: pageIds.map((row) => row.id) } },
            select: this.loanListSelect,
          });
    const loanById = new Map(loanRows.map((row) => [row.id.toString(), row]));
    const loans = pageIds
      .map((row) => loanById.get(row.id.toString()))
      .filter((row): row is NonNullable<typeof row> => row != null);
    const penal = await this.bounceChargeTiers.loadPenalConfig();
    return {
      items: await this.toLoanListItems(loans, penal),
      page,
      pageSize,
      total: filteredTotal,
      totalPages,
      summary,
    };
  }

  /** Unfiltered book totals for the summary cards. Not affected by the table filters. */
  private async loanBookSummary() {
    const where = this.loanQueueWhere();
    const today = istCalendarDateUtc();
    const openPastDue: Prisma.LoanAccountWhereInput = {
      closedAt: null,
      loanMaturityDate: { lt: today },
      loanStatus: { name: { in: [LOAN_STATUS.ACTIVE, LOAN_STATUS.OVERDUE] } },
    };
    const overdueWhere: Prisma.LoanAccountWhereInput = {
      AND: [
        where,
        {
          OR: [
            { closedAt: null, loanStatus: { name: LOAN_STATUS.OVERDUE } },
            openPastDue,
          ],
        },
      ],
    };
    const activeWhere: Prisma.LoanAccountWhereInput = {
      AND: [
        where,
        { loanStatus: { name: LOAN_STATUS.ACTIVE } },
        { NOT: { OR: [{ closedAt: null, loanStatus: { name: LOAN_STATUS.OVERDUE } }, openPastDue] } },
      ],
    };
    const [total, active, overdue, sum] = await Promise.all([
      this.prisma.read.loanAccount.count({ where }),
      this.prisma.read.loanAccount.count({ where: activeWhere }),
      this.prisma.read.loanAccount.count({ where: overdueWhere }),
      this.prisma.read.loanAccount.aggregate({ where, _sum: { netDisbursedAmount: true } }),
    ]);
    return {
      total,
      active,
      overdue,
      netDisbursedAmount: sum._sum.netDisbursedAmount?.toString() ?? '0',
    };
  }

  private async listWhere(query: ListLoansQueryDto): Promise<Prisma.LoanAccountWhereInput> {
    const parts: Prisma.LoanAccountWhereInput[] = [];
    const columns = await this.buildExportWhere(query);
    if (Object.keys(columns).length > 0) parts.push(columns);
    const text = this.loanTextWhere(query);
    if (text) parts.push(text);
    return parts.length > 0 ? { AND: parts } : {};
  }

  /** Loan id and borrower search across the fields the table joins into one string. */
  private loanTextWhere(query: Pick<ListLoansQueryDto, 'loan' | 'borrower'>): Prisma.LoanAccountWhereInput | null {
    const and: Prisma.LoanAccountWhereInput[] = [];
    const loanText = query.loan?.trim();
    if (loanText) {
      and.push({
        OR: [
          { loanNumber: { contains: loanText } },
          { loanAccountNumber: { contains: loanText } },
          { application: { applicationNumber: { contains: loanText } } },
        ],
      });
    }
    const borrowerText = query.borrower?.trim();
    if (borrowerText) {
      and.push({
        OR: [
          { application: { lead: { leadDetail: { fullName: { contains: borrowerText } } } } },
          { customer: { mobileNumber: { contains: borrowerText } } },
          { application: { details: { emailId: { contains: borrowerText } } } },
        ],
      });
    }
    return and.length > 0 ? { AND: and } : null;
  }

  private loanOrderBy(sortBy: string, sortDir: 'asc' | 'desc'): Prisma.LoanAccountOrderByWithRelationInput[] {
    const primary: Prisma.LoanAccountOrderByWithRelationInput = (() => {
      switch (sortBy) {
        case 'loan':
          return { loanNumber: sortDir };
        case 'borrower':
          return { application: { lead: { leadDetail: { fullName: sortDir } } } };
        case 'mobile':
          return { customer: { mobileNumber: sortDir } };
        case 'grade':
          return {
            application: {
              lead: { leadDetail: { bureauReport: { cibilCreditAssessment: { category: sortDir } } } },
            },
          };
        case 'customerType':
          return { application: { lead: { customerType: { displayName: sortDir } } } };
        case 'principal':
          return { principalAmount: sortDir };
        case 'netDisbursed':
          return { netDisbursedAmount: sortDir };
        case 'repaymentWithPenal':
          return { totalRepaymentAmount: sortDir };
        case 'repayBy':
          return { loanMaturityDate: sortDir };
        case 'utr':
          return { utr: sortDir };
        case 'waived':
          return { waivedAmount: sortDir };
        case 'overdueDays':
          return { loanMaturityDate: sortDir === 'asc' ? 'desc' : 'asc' };
        case 'status':
          return { loanStatus: { displayName: sortDir } };
        case 'disbursed':
        default:
          return { disbursedAt: sortDir };
      }
    })();
    return [primary, { id: 'desc' }];
  }

  private loanRowCells(loan: Awaited<ReturnType<LosLoanService['toLoanListItems']>>[number]): SimpleXlsxCell[] {
    return [
      loan.loanNumber,
      loan.applicationNumber,
      loan.fullName,
      loan.mobileNumber,
      loan.email,
      loan.cibilCreditAssessmentCategory,
      loan.customerTypeLabel,
      loan.nbfcName,
      toExcelNumber(loan.principalAmount),
      toExcelNumber(loan.netDisbursedAmount),
      toExcelNumber(loan.interestRate),
      toExcelNumber(loan.totalRepaymentAmount),
      toExcelNumber(loan.totalRepaymentWithPenalAmount),
      toExcelNumber(loan.overdueInterestInr),
      toExcelNumber(loan.penalAmount),
      toExcelNumber(loan.waivedAmountInr),
      loan.waivedByName,
      loan.overdueDays,
      toExcelNumber(loan.processingFeeAmount),
      toExcelNumber(loan.gstAmount),
      loan.bankName,
      loan.bankAccountMasked,
      loan.ifscCode,
      loan.utr,
      loan.loanStatusLabel,
      loan.applicationStatusLabel,
      toExcelDate(loan.disbursedAt),
      loan.loanMaturityDate,
      toExcelDate(loan.closedAt),
      loan.uuid,
      loan.applicationUuid,
      loan.customerUuid,
    ];
  }

  /**
   * Dump export for LOS Loans → Download dump. Mirrors the LOS Loans table's own column filters
   * (same field names as the table's column keys) as real Prisma `where` conditions — including
   * "Overdue", which isn't a stored value but derived from maturity date vs. today — so the query
   * itself narrows the result at the database. "Loan" and "Borrower" are the exception: the table
   * searches them as one combined string per row (`"<loanNumber> <applicationNumber>"` /
   * `"<name> <mobile> <email>"`), so a search term spanning two of those fields can match on screen
   * without any single column containing it — they're applied as a JS filter on the already-mapped
   * rows, exactly like the table, instead of a per-column Prisma `where`. Requires at least one
   * filter, same as the button staying disabled until a filter matches at least one loan. Streams
   * straight to `res`, cursor-paged from the DB in batches.
   */
  async exportLoansWorkbook(query: ExportLoansQueryDto, res: Response): Promise<void> {
    const { access_token: _accessToken, ...filterFields } = query;
    requireAtLeastOneExportFilter(
      Object.values(filterFields),
      'Apply at least one filter before downloading the loans dump.',
    );
    const where = await this.buildExportWhere(query);
    const loanText = query.loan?.trim();
    const borrowerText = query.borrower?.trim();

    await streamXlsxWorkbook(res, {
      sheetName: 'Loans',
      headers: LOAN_DUMP_HEADERS,
      rows: this.streamLoansForExport(where, loanText, borrowerText),
    });
  }

  private async *streamLoansForExport(
    extraWhere: Prisma.LoanAccountWhereInput,
    loanText: string | undefined,
    borrowerText: string | undefined,
  ): AsyncGenerator<SimpleXlsxCell[]> {
    let cursorId: bigint | undefined;
    const where = this.loanQueueWhere(extraWhere);
    const penal = await this.bounceChargeTiers.loadPenalConfig();

    for (;;) {
      const batch = await this.prisma.read.loanAccount.findMany({
        take: EXPORT_BATCH_SIZE,
        ...(cursorId != null ? { skip: 1, cursor: { id: cursorId } } : {}),
        where,
        orderBy: { id: 'desc' },
        select: this.loanListSelect,
      });
      if (batch.length === 0) return;

      const loans = await this.toLoanListItems(batch, penal);
      for (const loan of loans) {
        if (loanText && !matchesExportTextFilter(`${loan.loanNumber} ${loan.applicationNumber}`, loanText)) {
          continue;
        }
        if (
          borrowerText &&
          !matchesExportTextFilter(
            [loan.fullName, loan.mobileNumber, loan.email].filter(Boolean).join(' '),
            borrowerText,
          )
        ) {
          continue;
        }
        yield this.loanRowCells(loan);
      }

      cursorId = batch[batch.length - 1]!.id;
      if (batch.length < EXPORT_BATCH_SIZE) return;
    }
  }

  /** Builds the export's Prisma `where` from the LOS Loans table's own filters. Throws when none are set. */
  private async buildExportWhere(query: ExportLoansQueryDto): Promise<Prisma.LoanAccountWhereInput> {
    const and: Prisma.LoanAccountWhereInput[] = [];

    const grades = parseExportMultiSelect(query.grade).map((value) => value.toUpperCase());
    if (grades.length > 0) {
      if (grades.some((grade) => !CIBIL_GRADE_SET.has(grade as CibilGrade))) {
        throw new BadRequestException('grade must be one or more of A-H.');
      }
      and.push({
        application: {
          lead: { leadDetail: { bureauReport: { cibilCreditAssessment: { category: { in: grades } } } } },
        },
      });
    }

    const customerTypes = await this.customerTypeService.parseFilterOrThrow(query.customerType);
    if (customerTypes) {
      and.push({ application: { lead: { customerType: { customerTypeKey: { in: customerTypes } } } } });
    }

    const nbfcPartners = kfsLenderCodesFromFilter(query.nbfc);
    if (nbfcPartners) {
      and.push({ application: { details: { kfsLender: { in: nbfcPartners } } } });
    }

    const repayByRange = parseExportDateRange(query.repayBy, 'repayBy');
    if (repayByRange) {
      and.push({ loanMaturityDate: { gte: repayByRange.start, lte: repayByRange.end } });
    }

    const disbursedRange = parseExportDatetimeRange(query.disbursed, 'disbursed');
    if (disbursedRange) {
      and.push({ disbursedAt: { gte: disbursedRange.start, lte: disbursedRange.end } });
    }

    const statusText = query.status?.trim();
    if (statusText) {
      and.push(this.buildStatusWhere(statusText));
    }

    const mobile = query.mobile?.trim();
    if (mobile) {
      and.push({ customer: { mobileNumber: { contains: mobile } } });
    }

    const utr = query.utr?.trim();
    if (utr) {
      and.push({ utr: { contains: utr } });
    }

    return and.length > 0 ? { AND: and } : {};
  }

  /**
   * "Overdue" isn't a stored status — it's an ACTIVE loan past its maturity date (see
   * resolveEffectiveLoanStatus). Matches the table's status filter: substring against the
   * effective label, with "Overdue" as a synthetic candidate alongside the stored display name.
   */
  private buildStatusWhere(statusText: string): Prisma.LoanAccountWhereInput {
    const needle = statusText.toLowerCase();
    const today = istCalendarDateUtc();
    const overdueCondition: Prisma.LoanAccountWhereInput = {
      closedAt: null,
      loanMaturityDate: { lt: today },
      loanStatus: { name: { in: [LOAN_STATUS.ACTIVE, LOAN_STATUS.OVERDUE] } },
    };
    const activeButOverdue: Prisma.LoanAccountWhereInput = {
      closedAt: null,
      loanMaturityDate: { lt: today },
      loanStatus: { name: LOAN_STATUS.ACTIVE },
    };

    const or: Prisma.LoanAccountWhereInput[] = [];
    if ('overdue'.includes(needle)) {
      or.push(overdueCondition);
    }
    // Raw stored label, excluding ACTIVE rows that are actually displayed as "Overdue" above.
    or.push({
      AND: [
        { OR: [{ loanStatus: { displayName: { contains: statusText } } }, { loanStatus: { name: { contains: statusText } } }] },
        { NOT: activeButOverdue },
      ],
    });

    return { OR: or };
  }

  async getLoanDetails(loanUuid: string) {
    const loan = await this.prisma.read.loanAccount.findUnique({
      where: { uuid: loanUuid },
      include: {
        loanStatus: { select: { name: true, displayName: true } },
        waivedByUser: { select: { fullName: true } },
        customer: { select: { uuid: true, mobileNumber: true } },
        application: {
          select: {
            uuid: true,
            applicationNumber: true,
            applicationStatus: { select: { name: true, displayName: true } },
            details: {
              select: {
                emailId: true,
                bankName: true,
                bankAccountNumber: true,
                ifscCode: true,
                selectedLoanAmount: true,
                processingFeePercentage: true,
                gstPercentage: true,
                interestRate: true,
                expectedRepaymentDays: true,
                expectedRepaymentDate: true,
                loanDocumentsAcceptedAt: true,
                keyFactPdfRelativePath: true,
                kfsLender: true,
                reasonForLoan: { select: { name: true } },
              },
            },
            lead: {
              select: {
                id: true,
                uuid: true,
                leadDetail: {
                  select: {
                    fullName: true,
                    panNumber: true,
                    addressLine1: true,
                    addressLine2: true,
                    pincode: true,
                    city: { select: { name: true, state: { select: { name: true } } } },
                    bureauReport: {
                      select: {
                        cibilCreditAssessment: { select: { category: true } },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!loan) {
      throw new NotFoundException('Loan not found.');
    }

    let gatewayTransferJson: unknown = (loan as { gatewayTransferJson?: unknown }).gatewayTransferJson ?? null;
    try {
      const gatewayRows = await this.prisma.read.$queryRaw<
        Array<{ gateway_transfer_json: unknown }>
      >`
        SELECT gateway_transfer_json
        FROM loan_account
        WHERE id = ${loan.id}
        LIMIT 1
      `;
      if (gatewayRows[0] && 'gateway_transfer_json' in gatewayRows[0]) {
        gatewayTransferJson = gatewayRows[0].gateway_transfer_json;
      }
    } catch {
      // Column may not exist until migration is applied; loan detail still loads.
    }

    const repaymentRows = await this.prisma.read.$queryRaw<
      Array<{
        uuid: string;
        amount: string | number;
        payment_mode: string;
        status: string;
        utr: string | null;
        failure_message: string | null;
        vendor_ref: string | null;
        merchant_txnid: string | null;
        gateway_txn_at: Date | null;
        paid_at: Date;
        created_at: Date;
      }>
    >`
      SELECT uuid, amount, payment_mode, status, utr, failure_message, vendor_ref,
             merchant_txnid, gateway_txn_at, paid_at, created_at
      FROM loan_repayment
      WHERE loan_account_id = ${loan.id}
      ORDER BY paid_at DESC
    `;

    const details = loan.application.details;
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
      { preferStoredTenure: true },
    );
    const profile = loan.application.lead.leadDetail;
    const loanNumber = this.resolveLoanNumber(loan);
    const effectiveStatus = resolveEffectiveLoanStatus({
      statusName: loan.loanStatus.name,
      statusDisplayName: loan.loanStatus.displayName,
      loanMaturityDate: loan.loanMaturityDate,
      closedAt: loan.closedAt,
    });
    // IST, so this stays the exact negation of `overdueDays` on a UTC-clocked server.
    const daysToMaturity = daysToMaturityIst(loan.loanMaturityDate);
    const totalPaid = repaymentRows
      .filter((row) => isCollectedRepaymentStatus(row.status))
      .reduce((sum, row) => sum + Number(row.amount), 0);

    const principal = decimalToNumber(loan.principalAmount);
    const dailyRate = decimalToNumber(loan.interestRate);
    const contractedTenureDays = resolveContractedTenureDays({
      disbursedAt: loan.disbursedAt,
      maturityDate: loan.loanMaturityDate,
      expectedRepaymentDate: details?.expectedRepaymentDate,
      storedDays: details?.expectedRepaymentDays,
    });
    const interestAtMaturity =
      loan.closedAt != null
        ? decimalToNumber(loan.interestAmount)
        : principal != null && dailyRate != null && contractedTenureDays != null
          ? computeInterestAmountInr(principal, dailyRate, contractedTenureDays)
          : decimalToNumber(loan.interestAmount);
    // Contractual amount due on the repay date: principal + tenure interest.
    // Closed loans must not use the stored total — settlement used to overwrite it
    // with the amount collected, which folds penal into this figure.
    const amountDueAtMaturity =
      principal != null && interestAtMaturity != null
        ? Math.round((principal + interestAtMaturity) * 100) / 100
        : decimalToNumber(loan.totalRepaymentAmount);

    // Same overdue test as `listLoans`: live days if open, days-at-payoff if closed after due.
    const daysPastDue = overdueDaysFromMaturity(
      loan.loanMaturityDate,
      loan.closedAt ?? new Date(),
    );
    const overdueDays = daysPastDue > 0 ? Math.max(daysPastDue, 1) : 0;
    const penal = await this.bounceChargeTiers.loadPenalConfig();
    const penalAmount =
      principal != null ? computePenalChargeInr(principal, overdueDays, penal) : 0;

    let daysOutstanding: number | null = null;
    let interestTillToday: string | null = null;
    let amountDueToday: string | null = null;
    let usedFullTenureInterest = false;
    let overdueInterestInr =
      principal != null && dailyRate != null && overdueDays > 0
        ? computeInterestAmountInr(principal, dailyRate, overdueDays)
        : 0;
    const storedWaiverInr = waivedAmountFromLoan(loan.waivedAmount);
    let appliedWaiverInr = storedWaiverInr;
    const bounceFeeInr = loan.closedAt == null ? penalAmount.toFixed(2) : null;

    if (loan.closedAt == null && principal != null && dailyRate != null) {
      const coolingPeriodDays = await loadRepayCoolingPeriodDays(this.prisma.client);
      const due = computeAmountDueNowInr(principal, dailyRate, loan.disbursedAt, {
        coolingPeriodDays,
        tenureDays: contractedTenureDays ?? 1,
        overdueDays,
      });
      daysOutstanding = due.daysOutstanding;
      interestTillToday = due.totalInterestAmount.toFixed(2);
      overdueInterestInr = due.overdueInterestAmount;
      const bill = billDueNowAfterWaiverInr({
        amountDueBeforePenal: due.amountDue,
        penalInr: penalAmount,
        overdueInterestInr: due.overdueInterestAmount,
        waivedAmountInr: storedWaiverInr,
      });
      appliedWaiverInr = bill.appliedWaiverInr;
      amountDueToday = bill.billDueNow.toFixed(2);
      usedFullTenureInterest = due.usedFullTenureInterest;
    } else if (loan.closedAt != null) {
      daysOutstanding = calendarDaysBetween(loan.disbursedAt, loan.closedAt) + 1;
      interestTillToday = loan.interestAmount.toFixed(2);
      amountDueToday = (amountDueAtMaturity ?? decimalToNumber(loan.totalRepaymentAmount) ?? 0).toFixed(2);
    }

    const bookedTotal = amountDueAtMaturity ?? decimalToNumber(loan.totalRepaymentAmount) ?? 0;
    const liveBill =
      amountDueToday != null ? Number.parseFloat(amountDueToday) : bookedTotal + penalAmount;
    const outstanding =
      loan.closedAt != null ? 0 : Math.max(Math.round((liveBill - totalPaid) * 100) / 100, 0);

    return {
      uuid: loan.uuid,
      loanNumber,
      loanAccountNumber: loan.loanAccountNumber,
      applicationUuid: loan.application.uuid,
      applicationNumber: loan.application.applicationNumber,
      customerUuid: loan.customer.uuid,
      leadUuid: loan.application.lead.uuid,
      fullName: formatLosPersonName(profile?.fullName),
      cibilCreditAssessmentCategory: profile?.bureauReport?.cibilCreditAssessment?.category ?? null,
      mobileNumber: loan.customer.mobileNumber,
      email: details?.emailId ?? null,
      panNumber: profile?.panNumber ?? null,
      address: [profile?.addressLine1, profile?.addressLine2, profile?.city?.name, profile?.city?.state?.name, profile?.pincode]
        .map((part) => part?.trim())
        .filter(Boolean)
        .join(', ') || null,
      purposeOfLoan: details?.reasonForLoan?.name ?? null,
      principalAmount: loan.principalAmount.toString(),
      netDisbursedAmount: loan.netDisbursedAmount.toString(),
      interestRate: loan.interestRate.toString(),
      interestAmount:
        interestAtMaturity != null ? interestAtMaturity.toFixed(2) : loan.interestAmount.toString(),
      totalRepaymentAmount:
        amountDueAtMaturity != null
          ? amountDueAtMaturity.toFixed(2)
          : loan.totalRepaymentAmount.toString(),
      bounceRatePerDayInr: '0.00',
      penalAmount: penalAmount.toFixed(2),
      overdueInterestInr: overdueInterestInr.toFixed(2),
      waivedAmountInr: (loan.closedAt != null ? storedWaiverInr : appliedWaiverInr).toFixed(2),
      waivedByName: loan.waivedByUser?.fullName ?? null,
      waivedAt: loan.waivedAt?.toISOString() ?? null,
      totalRepaymentWithPenalAmount: (
        Math.round((bookedTotal + overdueInterestInr + penalAmount - (loan.closedAt != null ? 0 : appliedWaiverInr)) * 100) / 100
      ).toFixed(2),
      overdueDays,
      processingFeeAmount: fees.processingFeeAmount != null ? fees.processingFeeAmount.toFixed(2) : null,
      gstAmount: fees.gstAmount != null ? fees.gstAmount.toFixed(2) : null,
      processingFeePercentage: details?.processingFeePercentage?.toString() ?? null,
      gstPercentage: details?.gstPercentage?.toString() ?? null,
      expectedRepaymentDays: contractedTenureDays,
      disbursedAt: loan.disbursedAt.toISOString(),
      loanMaturityDate: loan.loanMaturityDate.toISOString().slice(0, 10),
      daysToMaturity,
      utr: loan.utr,
      disbursementTransfer: mapEasebuzzTransferLog(gatewayTransferJson),
      bankName: details?.bankName ?? null,
      bankAccountNumber: loan.bankAccountNumber ?? details?.bankAccountNumber ?? null,
      bankAccountMasked: maskAccountNumber(loan.bankAccountNumber ?? details?.bankAccountNumber),
      ifscCode: loan.ifscCode ?? details?.ifscCode ?? null,
      loanStatusCode: effectiveStatus.code,
      loanStatusLabel: effectiveStatus.label,
      applicationStatusCode: loan.application.applicationStatus.name,
      applicationStatusLabel: displayName(
        loan.application.applicationStatus.name,
        loan.application.applicationStatus.displayName,
      ),
      ...nbfcPartnerFromCode(details?.kfsLender),
      loanDocumentsAcceptedAt: details?.loanDocumentsAcceptedAt?.toISOString() ?? null,
      keyFactReady: Boolean(details?.keyFactPdfRelativePath?.trim()),
      isNocSent: loan.isNocSent === true,
      nocSentAt: loan.nocSentAt?.toISOString() ?? null,
      nocLetterNumber: loan.nocLetterNumber ?? null,
      closedAt: loan.closedAt?.toISOString() ?? null,
      totalPaidAmount: totalPaid.toFixed(2),
      outstandingAmount: outstanding.toFixed(2),
      daysOutstanding,
      interestTillToday,
      amountDueToday,
      usedFullTenureInterest,
      bounceFeeInr,
      isDisbursedApplication: loan.application.applicationStatus.name === APPLICATION_STATUS.DISBURSED,
      unsettledPaymentLink: await this.repaymentSync.hasUnsettledPaymentLink({
        loanId: loan.id,
        loanUuid: loan.uuid,
        loanNumber,
        leadId: loan.application.lead.id,
        closedAt: loan.closedAt,
      }),
      repayments: repaymentRows.map((row) => ({
        uuid: row.uuid,
        amount: Number(row.amount).toFixed(2),
        paymentMode: row.payment_mode,
        status:
          row.status === 'FAILED'
            ? 'FAILED'
            : row.status === 'PARTIAL'
              ? 'PARTIAL'
              : 'SUCCESS',
        utr: row.utr,
        failureMessage: row.failure_message,
        merchantTxnid: row.merchant_txnid,
        gatewayPaymentId: row.vendor_ref && row.vendor_ref !== row.merchant_txnid ? row.vendor_ref : null,
        gatewayTxnAt: row.gateway_txn_at?.toISOString() ?? null,
        paidAt: row.paid_at.toISOString(),
        createdAt: row.created_at.toISOString(),
      })),
    };
  }

  async waiveCharges(loanUuid: string, waivedAmountInr: number, userId: string) {
    const waivedRequested = roundInr2(waivedAmountInr);
    if (!Number.isFinite(waivedRequested) || waivedRequested < 0) {
      throw new BadRequestException('Enter a waiver amount of ₹0 or more.');
    }

    const loan = await this.prisma.client.loanAccount.findUnique({
      where: { uuid: loanUuid },
      select: {
        id: true,
        uuid: true,
        closedAt: true,
        principalAmount: true,
        interestRate: true,
        disbursedAt: true,
        loanMaturityDate: true,
        loanStatus: { select: { name: true, displayName: true } },
        application: { select: { leadId: true } },
      },
    });
    if (!loan) {
      throw new NotFoundException('Loan not found.');
    }
    if (loan.closedAt != null || isClosedLoanStatus(loan.loanStatus.name)) {
      throw new BadRequestException('This loan is already closed.');
    }

    const effectiveStatus = resolveEffectiveLoanStatus({
      statusName: loan.loanStatus.name,
      statusDisplayName: loan.loanStatus.displayName,
      loanMaturityDate: loan.loanMaturityDate,
      closedAt: loan.closedAt,
    });
    const pastDue =
      effectiveStatus.code === LOAN_STATUS.OVERDUE || isRepaymentPastDue(loan.loanMaturityDate);
    const overdueDays = pastDue
      ? Math.max(overdueDaysFromMaturity(loan.loanMaturityDate), 1)
      : 0;
    const principal = decimalToNumber(loan.principalAmount);
    const dailyRate = decimalToNumber(loan.interestRate);
    if (principal == null || dailyRate == null) {
      throw new BadRequestException('Unable to compute overdue charges for this loan.');
    }
    const coolingPeriodDays = await loadRepayCoolingPeriodDays(this.prisma.client);
    const due = computeAmountDueNowInr(principal, dailyRate, loan.disbursedAt, {
      coolingPeriodDays,
      tenureDays: computeTenureDays(loan.disbursedAt, loan.loanMaturityDate),
      overdueDays,
    });
    const penal = await this.bounceChargeTiers.loadPenalConfig();
    const penalAmount = computePenalChargeInr(principal, overdueDays, penal);
    const billPreview = billDueNowAfterWaiverInr({
      amountDueBeforePenal: due.amountDue,
      penalInr: penalAmount,
      overdueInterestInr: due.overdueInterestAmount,
      waivedAmountInr: waivedRequested,
    });
    const totalPaid = await sumSuccessfulRepaymentsInr(this.prisma.client, loan.id);
    const maxWaiver = maxWaiverGivenPaymentsInr(
      billPreview.fullPayableInr,
      billPreview.negotiableInr,
      totalPaid,
    );
    if (waivedRequested > maxWaiver + 0.009) {
      throw new BadRequestException(
        totalPaid > 0.009
          ? `Waiver cannot exceed unpaid overdue charges (₹${maxWaiver.toFixed(2)}) given ₹${totalPaid.toFixed(2)} already paid.`
          : `Waiver cannot exceed penal + overdue interest (₹${maxWaiver.toFixed(2)}).`,
      );
    }
    const waived = roundInr2(Math.min(waivedRequested, maxWaiver));

    let waivedByUserId: bigint | null = null;
    try {
      waivedByUserId = waived > 0.009 ? BigInt(userId) : null;
    } catch {
      throw new BadRequestException('Signed-in LOS user is invalid.');
    }

    const bill = billDueNowAfterWaiverInr({
      amountDueBeforePenal: due.amountDue,
      penalInr: penalAmount,
      overdueInterestInr: due.overdueInterestAmount,
      waivedAmountInr: waived,
    });
    const remaining = remainingDueInr(bill.billDueNow, totalPaid);
    const closesLoan = shouldCloseLoanAfterPayment(remaining);
    const closeStatusName = closeLoanStatusName(bill.appliedWaiverInr);
    const closedStatus = closesLoan
      ? (await this.prisma.client.loanStatus.findFirst({
          where: { name: closeStatusName, isActive: true },
          select: { id: true },
        })) ??
        (closeStatusName === LOAN_STATUS.SETTLED
          ? await this.prisma.client.loanStatus.findFirst({
              where: { name: LOAN_STATUS.CLOSED, isActive: true },
              select: { id: true },
            })
          : null)
      : null;
    if (closesLoan && !closedStatus) {
      throw new BadRequestException(`${closeStatusName} loan status is not configured.`);
    }

    const now = new Date();
    const latestPaid = closesLoan
      ? await this.prisma.client.loanRepayment.findFirst({
          where: {
            loanAccountId: loan.id,
            status: { in: [LOAN_REPAYMENT_STATUS.SUCCESS, LOAN_REPAYMENT_STATUS.PARTIAL] },
          },
          orderBy: { paidAt: 'desc' },
          select: { paidAt: true, gatewayTxnAt: true },
        })
      : null;
    const closedAt = latestPaid?.gatewayTxnAt ?? latestPaid?.paidAt ?? now;

    await this.prisma.client.$transaction(async (tx) => {
      await tx.loanAccount.update({
        where: { id: loan.id },
        data:
          waived > 0.009
            ? {
                waivedAmount: waived.toFixed(2),
                waivedByUserId,
                waivedAt: now,
                ...(closesLoan && closedStatus
                  ? {
                      loanStatusId: closedStatus.id,
                      closedAt,
                      interestAmount: due.interestAmount.toFixed(2),
                      totalRepaymentAmount: roundInr2(principal + due.interestAmount).toFixed(2),
                    }
                  : {}),
              }
            : {
                waivedAmount: '0.00',
                waivedByUserId: null,
                waivedAt: null,
                ...(closesLoan && closedStatus
                  ? {
                      loanStatusId: closedStatus.id,
                      closedAt,
                      interestAmount: due.interestAmount.toFixed(2),
                      totalRepaymentAmount: roundInr2(principal + due.interestAmount).toFixed(2),
                    }
                  : {}),
              },
      });

      if (closesLoan) {
        await tx.loanRepayment.updateMany({
          where: { loanAccountId: loan.id, status: LOAN_REPAYMENT_STATUS.PARTIAL },
          data: { status: LOAN_REPAYMENT_STATUS.SUCCESS },
        });
        const lead = await tx.lead.findUnique({
          where: { id: loan.application.leadId },
          select: { id: true, isActive: true, leadStatus: { select: { name: true } } },
        });
        if (lead?.leadStatus.name === LEAD_STATUS.CONVERTED && lead.isActive) {
          const mayReapply = await canDeactivateConvertedLeadForReapply(tx, lead.id);
          if (mayReapply) {
            await tx.lead.update({ where: { id: lead.id }, data: { isActive: false } });
          }
        }
      }
    });

    return this.getLoanDetails(loan.uuid);
  }

  async serveNocPdf(loanUuid: string, res: Response): Promise<void> {
    const loan = await this.prisma.read.loanAccount.findUnique({
      where: { uuid: loanUuid },
      select: {
        isNocSent: true,
        nocPdfRelativePath: true,
        nocLetterNumber: true,
        loanNumber: true,
      },
    });
    if (!loan) throw new NotFoundException('Loan not found.');
    const rel = loan.nocPdfRelativePath?.trim() ?? '';
    if (!loan.isNocSent || !rel) {
      throw new NotFoundException('NOC letter has not been sent yet.');
    }
    let buf: Buffer;
    try {
      buf = await this.kycFiles.readBytes(rel);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('NoSuchKey') || msg.includes('S3 GET failed (404)')) {
        throw new NotFoundException('NOC letter file is missing from storage.');
      }
      throw err;
    }
    const fileName = `NOC-${loan.nocLetterNumber ?? loan.loanNumber}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${fileName}"`);
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.send(buf);
  }

  /**
   * Generate + store + email NOC for a fully repaid loan that has not been sent yet.
   * Idempotent when already sent — returns current loan details.
   */
  async sendNocLetter(loanUuid: string) {
    const loan = await this.prisma.read.loanAccount.findUnique({
      where: { uuid: loanUuid },
      select: {
        id: true,
        uuid: true,
        closedAt: true,
        isNocSent: true,
        loanStatus: { select: { name: true } },
      },
    });
    if (!loan) throw new NotFoundException('Loan not found.');

    const status = (loan.loanStatus.name ?? '').toUpperCase();
    if (status === LOAN_STATUS.WRITTEN_OFF) {
      throw new BadRequestException('NOC is not available for written-off loans.');
    }
    if (loan.closedAt == null) {
      throw new BadRequestException('NOC can only be sent after the loan is fully repaid.');
    }

    if (!loan.isNocSent) {
      const ok = await this.nocLetter.issueIfNeeded(loan.id);
      if (!ok) {
        throw new BadRequestException(
          'Failed to generate or send the NOC letter. Check email/S3 configuration and server logs.',
        );
      }
    }

    return this.getLoanDetails(loan.uuid);
  }

  private resolveLoanNumber(loan: { loanAccountNumber: string } & Record<string, unknown>): string {
    const raw = loan['loanNumber'];
    if (typeof raw === 'string' && raw.trim()) return raw.trim();
    return loan.loanAccountNumber;
  }
}
