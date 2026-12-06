import { BadRequestException, Injectable } from '@nestjs/common';
import type { Response } from 'express';
import type { LoanRepaymentPaymentMode, Prisma } from '@prisma/client';
import { COLLECTED_REPAYMENT_STATUSES } from '../../../common/constants/loan-repayment.constants';
import {
  IST_OFFSET_MS,
  REPAYMENT_REPORT_DEFAULT_PAGE_SIZE,
  REPAYMENT_REPORT_EXPORT_BATCH_SIZE,
  REPAYMENT_REPORT_HEADERS,
  REPAYMENT_REPORT_MAX_PAGE_SIZE,
  REPAYMENT_REPORT_PAYMENT_MODES,
  REPAYMENT_REPORT_STATUS_FILTER,
} from '../../../common/constants/repayment-report.constants';
import { decimalToNumber } from '../../../common/loan/loan-calculation.util';
import {
  parseExportDatetimeRange,
  parseExportMultiSelect,
} from '../../../common/xlsx/export-row-filter.util';
import { streamXlsxWorkbook, type SimpleXlsxCell } from '../../../common/xlsx/simple-xlsx';
import { PrismaService } from '../../../prisma/prisma.service';
import { formatLosPersonName } from '../format-los-person-name';
import type {
  ExportRepaymentReportsQueryDto,
  ListRepaymentReportsQueryDto,
} from '../los-data.controller';

const repaymentReportSelect = {
  id: true,
  uuid: true,
  amount: true,
  paymentMode: true,
  status: true,
  utr: true,
  vendorRef: true,
  merchantTxnid: true,
  paidAt: true,
  loanAccount: {
    select: {
      uuid: true,
      loanNumber: true,
      loanAccountNumber: true,
      totalRepaymentAmount: true,
      disbursedAt: true,
      customer: { select: { uuid: true, mobileNumber: true } },
      application: {
        select: {
          uuid: true,
          details: { select: { emailId: true } },
          lead: {
            select: {
              uuid: true,
              leadDetail: { select: { fullName: true, emailId: true } },
            },
          },
        },
      },
    },
  },
} satisfies Prisma.LoanRepaymentSelect;

type RepaymentReportRecord = Prisma.LoanRepaymentGetPayload<{ select: typeof repaymentReportSelect }>;

function mapRepaymentReportRow(record: RepaymentReportRecord) {
  const loan = record.loanAccount;
  const leadDetail = loan.application.lead.leadDetail;
  return {
    uuid: record.uuid,
    loanUuid: loan.uuid,
    loanNumber: loan.loanNumber?.trim() || loan.loanAccountNumber,
    totalLoanAmount: (decimalToNumber(loan.totalRepaymentAmount) ?? 0).toFixed(2),
    mobileNumber: loan.customer.mobileNumber,
    fullName: formatLosPersonName(leadDetail?.fullName) ?? null,
    email: leadDetail?.emailId?.trim() || loan.application.details?.emailId?.trim() || null,
    repaymentAmount: (decimalToNumber(record.amount) ?? 0).toFixed(2),
    utr: record.utr?.trim() || null,
    merchantTxnid: record.merchantTxnid?.trim() || null,
    transactionId: record.vendorRef?.trim() || null,
    /** `loan_repayment.paid_at`. The report's date filter and default sort use this. */
    repaymentAt: record.paidAt.toISOString(),
    disbursedAt: loan.disbursedAt.toISOString(),
    paymentMode: record.paymentMode,
    status: record.status,
    applicationUuid: loan.application.uuid,
    leadUuid: loan.application.lead.uuid,
    customerUuid: loan.customer.uuid,
  };
}

type RepaymentReportRow = ReturnType<typeof mapRepaymentReportRow>;

/** IST wall-clock `Date` for an Excel cell (the xlsx writer serialises dates as UTC wall-clock). */
function toIstExcelDateTime(iso: string): Date {
  return new Date(new Date(iso).getTime() + IST_OFFSET_MS);
}

function toRepaymentReportCells(row: RepaymentReportRow): SimpleXlsxCell[] {
  return [
    row.loanNumber,
    toIstExcelDateTime(row.repaymentAt),
    Number(row.repaymentAmount),
    row.paymentMode,
    row.status,
    Number(row.totalLoanAmount),
    row.mobileNumber,
    row.fullName ?? '',
    row.email ?? '',
    row.utr ?? '',
    row.merchantTxnid ?? '',
    row.transactionId ?? '',
    toIstExcelDateTime(row.disbursedAt),
  ];
}

function parseRequiredRepaymentRange(raw: string | undefined): { start: Date; end: Date } {
  const range = parseExportDatetimeRange(raw, 'repaymentAt');
  if (!range) {
    throw new BadRequestException('Select a repayment date range to load the repayment report.');
  }
  return range;
}

function buildStatusWhere(status: string | undefined): Prisma.LoanRepaymentWhereInput | null {
  switch (status?.trim()) {
    case REPAYMENT_REPORT_STATUS_FILTER.COLLECTED:
      return { status: { in: COLLECTED_REPAYMENT_STATUSES } };
    case REPAYMENT_REPORT_STATUS_FILTER.SUCCESS:
    case REPAYMENT_REPORT_STATUS_FILTER.PARTIAL:
    case REPAYMENT_REPORT_STATUS_FILTER.FAILED:
      return { status: status!.trim() as RepaymentReportRow['status'] };
    default:
      return null;
  }
}

function buildPaymentModeWhere(raw: string | undefined): Prisma.LoanRepaymentWhereInput | null {
  const selected = parseExportMultiSelect(raw).map((mode) => mode.toUpperCase());
  if (selected.length === 0) return null;
  const allowed = new Set<string>(REPAYMENT_REPORT_PAYMENT_MODES);
  const invalid = selected.filter((mode) => !allowed.has(mode));
  if (invalid.length > 0) {
    throw new BadRequestException(`Unknown payment mode: ${invalid.join(', ')}.`);
  }
  return { paymentMode: { in: selected as LoanRepaymentPaymentMode[] } };
}

function buildRepaymentReportWhere(
  query: ExportRepaymentReportsQueryDto,
): Prisma.LoanRepaymentWhereInput {
  const { start, end } = parseRequiredRepaymentRange(query.repaymentAt);
  const and: Prisma.LoanRepaymentWhereInput[] = [
    { paidAt: { gte: start, lte: end } },
    { loanAccount: { application: { lead: { isInternalTesting: false } } } },
  ];

  const status = buildStatusWhere(query.status);
  if (status) and.push(status);

  const paymentMode = buildPaymentModeWhere(query.paymentMode);
  if (paymentMode) and.push(paymentMode);

  const loan = query.loan?.trim();
  if (loan) {
    and.push({
      loanAccount: {
        OR: [{ loanNumber: { contains: loan } }, { loanAccountNumber: { contains: loan } }],
      },
    });
  }

  const customer = query.customer?.trim();
  if (customer) {
    and.push({
      loanAccount: { application: { lead: { leadDetail: { fullName: { contains: customer } } } } },
    });
  }

  const mobile = query.mobile?.trim();
  if (mobile) and.push({ loanAccount: { customer: { mobileNumber: { contains: mobile } } } });

  const email = query.email?.trim();
  if (email) {
    and.push({
      loanAccount: {
        application: {
          OR: [
            { lead: { leadDetail: { emailId: { contains: email } } } },
            { details: { emailId: { contains: email } } },
          ],
        },
      },
    });
  }

  const utr = query.utr?.trim();
  if (utr) and.push({ utr: { contains: utr } });

  const merchantTxnid = query.merchantTxnid?.trim();
  if (merchantTxnid) and.push({ merchantTxnid: { contains: merchantTxnid } });

  const transactionId = query.transactionId?.trim();
  if (transactionId) and.push({ vendorRef: { contains: transactionId } });

  return { AND: and };
}

function buildRepaymentReportOrderBy(
  query: ListRepaymentReportsQueryDto,
): Prisma.LoanRepaymentOrderByWithRelationInput[] {
  const dir = query.sortDir === 'asc' ? 'asc' : 'desc';
  const primary: Prisma.LoanRepaymentOrderByWithRelationInput = (() => {
    switch (query.sortBy) {
      case 'loan':
        return { loanAccount: { loanNumber: dir } };
      case 'totalLoanAmount':
        return { loanAccount: { totalRepaymentAmount: dir } };
      case 'customer':
        return { loanAccount: { application: { lead: { leadDetail: { fullName: dir } } } } };
      case 'repaymentAmount':
        return { amount: dir };
      case 'disbursedAt':
        return { loanAccount: { disbursedAt: dir } };
      case 'paymentMode':
        return { paymentMode: dir };
      case 'status':
        return { status: dir };
      default:
        return { paidAt: dir };
    }
  })();
  return [primary, { id: dir }];
}

@Injectable()
export class LosRepaymentReportService {
  constructor(private readonly prisma: PrismaService) {}

  /** One page of repayment transactions in the repayment date range, with count and amount totals. */
  async listRepaymentReports(query: ListRepaymentReportsQueryDto) {
    const pageSize = Math.min(
      REPAYMENT_REPORT_MAX_PAGE_SIZE,
      Math.max(1, query.pageSize ?? REPAYMENT_REPORT_DEFAULT_PAGE_SIZE),
    );
    if (!query.repaymentAt?.trim()) {
      return {
        items: [],
        page: 1,
        pageSize,
        total: 0,
        totalPages: 0,
        summary: { transactions: 0, repaymentAmount: '0.00', loans: 0 },
      };
    }

    const where = buildRepaymentReportWhere(query);
    const page = Math.max(1, query.page ?? 1);
    const [aggregate, loans, records] = await Promise.all([
      this.prisma.read.loanRepayment.aggregate({ where, _count: { _all: true }, _sum: { amount: true } }),
      this.prisma.read.loanRepayment.groupBy({ by: ['loanAccountId'], where }),
      this.prisma.read.loanRepayment.findMany({
        where,
        select: repaymentReportSelect,
        orderBy: buildRepaymentReportOrderBy(query),
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);

    const total = aggregate._count._all;
    return {
      items: records.map(mapRepaymentReportRow),
      page,
      pageSize,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / pageSize),
      summary: {
        transactions: total,
        repaymentAmount: (decimalToNumber(aggregate._sum.amount) ?? 0).toFixed(2),
        loans: loans.length,
      },
    };
  }

  /** Streams every matching row (same filters as the table) as an .xlsx, newest repayment first. */
  async exportRepaymentReportsWorkbook(
    query: ExportRepaymentReportsQueryDto,
    res: Response,
    filename: string,
  ): Promise<void> {
    // Validate filters first so a 400 goes out as JSON, before the xlsx headers are set.
    const where = buildRepaymentReportWhere(query);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    await streamXlsxWorkbook(res, {
      sheetName: 'Repayment report',
      headers: [...REPAYMENT_REPORT_HEADERS],
      rows: this.streamRows(where),
    });
  }

  private async *streamRows(where: Prisma.LoanRepaymentWhereInput): AsyncGenerator<SimpleXlsxCell[]> {
    let cursorId: bigint | undefined;
    for (;;) {
      const batch = await this.prisma.read.loanRepayment.findMany({
        take: REPAYMENT_REPORT_EXPORT_BATCH_SIZE,
        ...(cursorId != null ? { skip: 1, cursor: { id: cursorId } } : {}),
        where,
        orderBy: [{ paidAt: 'desc' }, { id: 'desc' }],
        select: repaymentReportSelect,
      });
      if (batch.length === 0) return;
      for (const record of batch) yield toRepaymentReportCells(mapRepaymentReportRow(record));
      cursorId = batch[batch.length - 1]!.id;
      if (batch.length < REPAYMENT_REPORT_EXPORT_BATCH_SIZE) return;
    }
  }
}
