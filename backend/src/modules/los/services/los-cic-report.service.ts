import { BadRequestException, Injectable } from '@nestjs/common';
import type { Response } from 'express';
import type { Prisma } from '@prisma/client';
import {
  CIC_ACCOUNT_TYPE_SHORT_TERM_PERSONAL_LOAN,
  CIC_ADDRESS_CATEGORY_PERMANENT,
  CIC_ADDRESS_CATEGORY_RESIDENCE,
  CIC_OWNERSHIP_INDIVIDUAL,
  CIC_PAYMENT_FREQUENCY_BULLET,
  cicMemberCode,
  cicMemberShortName,
  formatCicDateDdMmYyyy,
  mapGenderKeyToCicCode,
  mapStateToCicCode,
} from '../../../common/cic/cic-tudf-codes';
import { COLLECTED_REPAYMENT_STATUSES } from '../../../common/constants/loan-repayment.constants';
import { LOAN_STATUS } from '../../../common/constants/loan.constants';
import { pickDigilockerAadhaarString } from '../../../common/kyc/digilocker-form-profile.util';
import { maskAadhaarNumber } from '../../../common/kyc/aadhaar-xml-otp.util';
import { overdueDaysFromMaturity } from '../../../common/loan/bounce-charge.util';
import { decimalToNumber, istCalendarDateUtc } from '../../../common/loan/loan-calculation.util';
import {
  matchesExportTextFilter,
  parseExportDateRange,
  parseExportDatetimeRange,
  requireAtLeastOneExportFilter,
} from '../../../common/xlsx/export-row-filter.util';
import { streamXlsxWorkbook, type SimpleXlsxCell } from '../../../common/xlsx/simple-xlsx';
import { PrismaService } from '../../../prisma/prisma.service';
import { formatLosPersonName } from '../format-los-person-name';
import type { ExportCicReportsQueryDto, ListCicReportsQueryDto } from '../los-data.controller';

const EXPORT_BATCH_SIZE = 150;
const CLOSED_STATUS_NAMES = [LOAN_STATUS.CLOSED, LOAN_STATUS.SETTLED, LOAN_STATUS.WRITTEN_OFF] as const;

/** TUDF data-row headers matching the CIC Reporting template (row 10). */
export const CIC_REPORT_HEADERS = [
  'Consumer Name',
  'Date of Birth',
  'Gender',
  'Income Tax ID Number',
  'Passport Number',
  'Passport Issue Date',
  'Passport Expiry Date',
  'Voter ID Number',
  'Driving License Number',
  'Driving License Issue Date',
  'Driving License Expiry Date',
  'Ration Card Number',
  'Universal ID Number',
  'Additional ID #1',
  'Additional ID #2',
  'Telephone No.Mobile',
  'Telephone No.Residence',
  'Telephone No.Office',
  'Extension Office',
  'Telephone No.Other ',
  'Extension Other',
  'Email ID 1',
  'Email ID 2',
  'Address 1',
  'State Code 1',
  'PIN Code 1',
  'Address Category 1',
  'Address 2',
  'State Code 2',
  'PIN Code 2',
  'Address Category 2',
  'Residence Code 2',
  'Current/New Member Code',
  'Current/New Member Short Name',
  'Curr/New Account No',
  'Account Type',
  'Ownership Indicator',
  'Date Opened/Disbursed',
  'Date of Last Payment',
  'Date Closed',
  'Date Reported',
  'High Credit/Sanctioned Amt',
  'Current  Balance',
  'Amt Overdue',
  'No of Days Past Due',
  'Old Mbr Code',
  'Old Mbr Short Name',
  'Old Acc No',
  'Old Acc Type',
  'Old Ownership Indicator',
  'Suit Filed / Wilful Default',
  'Written-off and Settled Status',
  'Asset Classification',
  'Value of Collateral',
  'Type of Collateral',
  'Credit Limit',
  'Cash Limit',
  'Rate of Interest',
  'RepaymentTenure',
  'EMI Amount',
  'Written- off Amount (Total) ',
  'Written- off Principal Amount',
  'Settlement Amt',
  'Payment Frequency',
  'Actual Payment Amt',
  'Occupation Code',
  'Income',
  'Net/Gross Income Indicator',
  'Monthly/Annual Income Indicator',
] as const;

const cicReportInclude = {
  customer: {
    select: {
      uuid: true,
      mobileNumber: true,
      customerKycs: {
        orderBy: { createdAt: 'desc' as const },
        take: 1,
        select: { aadhaarData: true, aadhaarVerifiedAt: true },
      },
    },
  },
  repayments: {
    where: { status: { in: COLLECTED_REPAYMENT_STATUSES } },
    orderBy: { paidAt: 'desc' as const },
    select: { paidAt: true, amount: true },
  },
  loanStatus: { select: { name: true, displayName: true } },
  application: {
    select: {
      uuid: true,
      applicationNumber: true,
      details: {
        select: {
          emailId: true,
          aadhaarNumber: true,
        },
      },
      lead: {
        select: {
          uuid: true,
          leadDetail: {
            select: {
              fullName: true,
              dateOfBirth: true,
              panNumber: true,
              emailId: true,
              addressLine1: true,
              addressLine2: true,
              pincode: true,
              gender: { select: { key: true, name: true } },
              city: {
                select: {
                  name: true,
                  state: { select: { code: true, name: true } },
                },
              },
            },
          },
        },
      },
    },
  },
} satisfies Prisma.LoanAccountInclude;

type CicLoanRecord = Prisma.LoanAccountGetPayload<{ include: typeof cicReportInclude }>;

/** End of the collection day in IST, or `undefined` when no collection date is set. */
function parseCollectionCutoff(raw: string | undefined): Date | undefined {
  const ymd = raw?.trim();
  if (!ymd) return undefined;
  const cutoff = new Date(`${ymd}T23:59:59.999+05:30`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd) || Number.isNaN(cutoff.getTime())) {
    throw new BadRequestException('collectionDate must be a YYYY-MM-DD date.');
  }
  return cutoff;
}

/**
 * As-of calendar day for DPD / Date Reported / overdue status.
 * Collection date wins when set (status snapshot for that IST day); otherwise repayment-range end.
 */
function resolveDateReported(repayment: string, collectionDate: string | undefined): Date {
  const cutoff = parseCollectionCutoff(collectionDate);
  if (cutoff) return istCalendarDateUtc(cutoff);
  return parseRequiredRepaymentRange(repayment).endDay;
}

/** Same include as `cicReportInclude`, but only repayments paid on or before the collection cutoff. */
function buildCicReportInclude(collectionDate: string | undefined) {
  const cutoff = parseCollectionCutoff(collectionDate);
  if (!cutoff) return cicReportInclude;
  return {
    ...cicReportInclude,
    repayments: {
      ...cicReportInclude.repayments,
      where: { ...cicReportInclude.repayments.where, paidAt: { lte: cutoff } },
    },
  } satisfies Prisma.LoanAccountInclude;
}

function isoDateOnly(d: Date | null | undefined): string | null {
  if (!d) return null;
  return d.toISOString().slice(0, 10);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function extractAadhaarAddress(aadhaarData: unknown): {
  address: string;
  stateCode: string;
  pincode: string;
} {
  if (!isRecord(aadhaarData)) return { address: '', stateCode: '', pincode: '' };
  const addressBag = isRecord(aadhaarData.address) ? aadhaarData.address : aadhaarData;
  const parts = [
    pickDigilockerAadhaarString(aadhaarData, ['fullAddress', 'full_address', 'residentAddress', 'resident_address']),
    typeof aadhaarData.address === 'string' ? aadhaarData.address.trim() : null,
    pickDigilockerAadhaarString(addressBag, ['house', 'houseNo', 'house_no']),
    pickDigilockerAadhaarString(addressBag, ['street', 'streetName', 'street_name', 'loc']),
    pickDigilockerAadhaarString(addressBag, ['landmark']),
    pickDigilockerAadhaarString(addressBag, ['locality', 'vtc', 'villageTownCity', 'city']),
    pickDigilockerAadhaarString(addressBag, ['district', 'dist']),
    pickDigilockerAadhaarString(addressBag, ['state']),
    pickDigilockerAadhaarString(addressBag, ['pincode', 'pin', 'pinCode']),
  ].filter((part): part is string => Boolean(part));
  const address = parts.length > 0 ? [...new Set(parts)].join(', ') : '';
  const stateName =
    pickDigilockerAadhaarString(addressBag, ['state', 'stateName', 'state_name']) ??
    pickDigilockerAadhaarString(aadhaarData, ['state', 'stateName']);
  const pincode =
    pickDigilockerAadhaarString(addressBag, ['pincode', 'pin', 'pinCode']) ??
    pickDigilockerAadhaarString(aadhaarData, ['pincode', 'pin', 'pinCode']) ??
    '';
  return {
    address,
    stateCode: stateName ? mapStateToCicCode({ name: stateName }) : '',
    pincode: pincode.replace(/\D/g, '').slice(0, 6),
  };
}

function resolveMaskedAadhaar(loan: CicLoanRecord): string {
  const entered = loan.application.details?.aadhaarNumber?.trim();
  if (entered && /^\d{12}$/.test(entered)) return maskAadhaarNumber(entered);
  const aadhaarData = loan.customer.customerKycs[0]?.aadhaarData;
  const fromJson = pickDigilockerAadhaarString(aadhaarData, [
    'maskedAadhaar',
    'masked_aadhaar',
    'maskedaadhaar',
    'uid',
    'aadhaarNumber',
    'aadhaar_number',
    'aadhaar',
  ]);
  if (!fromJson) return '';
  const digits = fromJson.replace(/\D/g, '');
  if (digits.length === 12) return maskAadhaarNumber(digits);
  if (/x{4,}/i.test(fromJson) || fromJson.includes('XXXX')) return fromJson.toUpperCase();
  return fromJson;
}

function parseRequiredRepaymentRange(raw: string | undefined): { start: Date; end: Date; endDay: Date } {
  const trimmed = raw?.trim();
  if (!trimmed) {
    throw new BadRequestException('Apply a repayment date range before loading or downloading the CIC report.');
  }
  const datetime = parseExportDatetimeRange(trimmed, 'repayment');
  const dateOnly = parseExportDateRange(trimmed, 'repayment');
  if (!datetime || !dateOnly) {
    throw new BadRequestException('repayment must be an ISO "from|to" datetime range.');
  }
  return { start: datetime.start, end: datetime.end, endDay: dateOnly.end };
}

function buildCicInclusionWhere(repayment: string): Prisma.LoanAccountWhereInput {
  const { start, end, endDay } = parseRequiredRepaymentRange(repayment);
  // Due day itself is not overdue — require maturity strictly before range-end calendar day.
  return {
    OR: [
      {
        closedAt: null,
        loanMaturityDate: { lt: endDay },
        loanStatus: { name: { in: [LOAN_STATUS.ACTIVE, LOAN_STATUS.OVERDUE] } },
      },
      {
        closedAt: { gte: start, lte: end },
        loanStatus: { name: { in: [...CLOSED_STATUS_NAMES] } },
      },
    ],
  };
}

function mapCicRow(loan: CicLoanRecord, dateReported: Date) {
  const profile = loan.application.lead.leadDetail;
  const details = loan.application.details;
  const aadhaarData = loan.customer.customerKycs[0]?.aadhaarData ?? null;
  const aadhaarAddress = extractAadhaarAddress(aadhaarData);
  const leadAddress = [profile?.addressLine1?.trim(), profile?.addressLine2?.trim()]
    .filter(Boolean)
    .join(', ');
  const leadStateCode = mapStateToCicCode({
    code: profile?.city?.state?.code,
    name: profile?.city?.state?.name,
  });
  const leadPin = (profile?.pincode ?? '').trim();

  const latestRepayment = loan.repayments[0] ?? null;
  const totalPaid = loan.repayments.reduce((sum, row) => sum + Number(row.amount), 0);
  const principal = decimalToNumber(loan.principalAmount) ?? 0;
  const bookedTotal = decimalToNumber(loan.totalRepaymentAmount) ?? principal;
  const isClosed = loan.closedAt != null;
  const asOf = isClosed ? loan.closedAt! : dateReported;
  const dpdRaw = overdueDaysFromMaturity(loan.loanMaturityDate, asOf);
  const isOverdueOpen = !isClosed && dpdRaw > 0;
  const daysPastDue = isOverdueOpen ? Math.max(dpdRaw, 1) : 0;
  const outstanding = isClosed ? 0 : Math.max(Math.round((bookedTotal - totalPaid) * 100) / 100, 0);
  const amtOverdue = isOverdueOpen ? outstanding : 0;
  const accountNo =
    (loan.loanAccountNumber?.trim() || loan.loanNumber?.trim() || loan.application.applicationNumber).trim();
  const email =
    profile?.emailId?.trim() || details?.emailId?.trim() || '';
  const writtenOff =
    loan.loanStatus.name === LOAN_STATUS.WRITTEN_OFF
      ? 'Written-off'
      : loan.loanStatus.name === LOAN_STATUS.SETTLED
        ? 'Settled'
        : '';

  return {
    uuid: loan.uuid,
    loanNumber: loan.loanNumber?.trim() || accountNo,
    accountNo,
    fullName: formatLosPersonName(profile?.fullName) ?? '',
    mobileNumber: loan.customer.mobileNumber,
    panNumber: profile?.panNumber?.trim().toUpperCase() || '',
    statusLabel: isOverdueOpen
      ? 'Overdue'
      : loan.loanStatus.displayName || loan.loanStatus.name,
    statusCode: isOverdueOpen ? LOAN_STATUS.OVERDUE : loan.loanStatus.name,
    disbursedAt: loan.disbursedAt.toISOString(),
    dueDate: isoDateOnly(loan.loanMaturityDate),
    closedAt: loan.closedAt?.toISOString() ?? null,
    daysPastDue: isOverdueOpen ? daysPastDue : null,
    outstandingAmount: outstanding.toFixed(2),
    principalAmount: principal.toFixed(2),
    // TUDF cells
    consumerName: formatLosPersonName(profile?.fullName) ?? '',
    dob: formatCicDateDdMmYyyy(profile?.dateOfBirth),
    gender: mapGenderKeyToCicCode(profile?.gender?.key),
    pan: profile?.panNumber?.trim().toUpperCase() || '',
    universalId: resolveMaskedAadhaar(loan),
    mobile: loan.customer.mobileNumber,
    email,
    address1: aadhaarAddress.address,
    stateCode1: aadhaarAddress.address ? aadhaarAddress.stateCode || '99' : '',
    pinCode1: aadhaarAddress.address ? aadhaarAddress.pincode : '',
    addressCategory1: aadhaarAddress.address ? CIC_ADDRESS_CATEGORY_PERMANENT : '',
    address2: leadAddress,
    stateCode2: leadAddress ? leadStateCode : '',
    pinCode2: leadAddress ? leadPin : '',
    addressCategory2: leadAddress ? CIC_ADDRESS_CATEGORY_RESIDENCE : '',
    memberCode: cicMemberCode(),
    memberShortName: cicMemberShortName(),
    accountType: CIC_ACCOUNT_TYPE_SHORT_TERM_PERSONAL_LOAN,
    ownership: CIC_OWNERSHIP_INDIVIDUAL,
    dateOpened: formatCicDateDdMmYyyy(loan.disbursedAt),
    dateLastPayment: latestRepayment ? formatCicDateDdMmYyyy(latestRepayment.paidAt) : '',
    dateClosed: isClosed ? formatCicDateDdMmYyyy(loan.closedAt) : '',
    dateReported: formatCicDateDdMmYyyy(dateReported),
    highCredit: Math.round(principal),
    currentBalance: Math.round(outstanding),
    amtOverdue: amtOverdue > 0 ? Math.round(amtOverdue) : '',
    dpd: isOverdueOpen ? daysPastDue : '',
    writtenOffSettled: writtenOff,
    interestRate: decimalToNumber(loan.interestRate) ?? '',
    repaymentTenure: 1,
    emiAmount: Math.round(bookedTotal),
    paymentFrequency: CIC_PAYMENT_FREQUENCY_BULLET,
    actualPaymentAmt: latestRepayment ? Math.round(Number(latestRepayment.amount)) : '',
  };
}

type CicMappedRow = ReturnType<typeof mapCicRow>;

function toCicExcelCells(row: CicMappedRow): SimpleXlsxCell[] {
  return [
    row.consumerName,
    row.dob,
    row.gender,
    row.pan,
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    row.universalId,
    '',
    '',
    row.mobile,
    '',
    '',
    '',
    '',
    '',
    row.email,
    '',
    row.address1,
    row.stateCode1,
    row.pinCode1,
    row.addressCategory1,
    row.address2,
    row.stateCode2,
    row.pinCode2,
    row.addressCategory2,
    '',
    row.memberCode,
    row.memberShortName,
    row.accountNo,
    row.accountType,
    row.ownership,
    row.dateOpened,
    row.dateLastPayment,
    row.dateClosed,
    row.dateReported,
    row.highCredit,
    row.currentBalance,
    row.amtOverdue,
    row.dpd,
    '',
    '',
    '',
    '',
    '',
    '',
    row.writtenOffSettled,
    '',
    '',
    '',
    '',
    '',
    row.interestRate,
    row.repaymentTenure,
    row.emiAmount,
    '',
    '',
    '',
    row.paymentFrequency,
    row.actualPaymentAmt,
    '',
    '',
    '',
    '',
  ];
}

function matchesCicListFilters(row: CicMappedRow, query: ExportCicReportsQueryDto): boolean {
  if (query.loan && !matchesExportTextFilter(row.loanNumber, query.loan)) return false;
  if (query.customer && !matchesExportTextFilter(row.fullName, query.customer)) return false;
  if (query.mobile && !matchesExportTextFilter(row.mobileNumber, query.mobile)) return false;
  if (query.pan && !matchesExportTextFilter(row.panNumber, query.pan)) return false;
  if (query.status && !matchesExportTextFilter(row.statusLabel, query.status)) return false;
  return true;
}

@Injectable()
export class LosCicReportService {
  constructor(private readonly prisma: PrismaService) {}

  async listCicReports(query: ListCicReportsQueryDto) {
    const repayment = query.repayment?.trim();
    if (!repayment) {
      return {
        items: [],
        page: 1,
        pageSize: query.pageSize ?? 50,
        total: 0,
        totalPages: 0,
        summary: { total: 0, overdue: 0, closedInRange: 0 },
      };
    }

    const where = this.buildWhere(query);
    const include = buildCicReportInclude(query.collectionDate);
    const page = Math.max(1, query.page ?? 1);
    const pageSize = Math.min(500, Math.max(1, query.pageSize ?? 50));
    const [total, overdue, closedInRange, batch] = await Promise.all([
      this.prisma.read.loanAccount.count({ where }),
      this.countOverdue(repayment),
      this.countClosedInRange(repayment),
      this.prisma.read.loanAccount.findMany({
        where,
        include,
        orderBy: this.buildOrderBy(query),
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);

    const dateReported = resolveDateReported(repayment, query.collectionDate);
    const items = batch.map((loan) => {
      const row = mapCicRow(loan, dateReported);
      return {
        uuid: row.uuid,
        loanNumber: row.loanNumber,
        accountNo: row.accountNo,
        fullName: row.fullName || null,
        mobileNumber: row.mobileNumber,
        panNumber: row.panNumber || null,
        statusLabel: row.statusLabel,
        statusCode: row.statusCode,
        disbursedAt: row.disbursedAt,
        dueDate: row.dueDate,
        closedAt: row.closedAt,
        daysPastDue: row.daysPastDue,
        outstandingAmount: row.outstandingAmount,
        principalAmount: row.principalAmount,
        applicationUuid: loan.application.uuid,
        leadUuid: loan.application.lead.uuid,
        customerUuid: loan.customer.uuid,
      };
    });

    return {
      items,
      page,
      pageSize,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / pageSize),
      summary: { total: overdue + closedInRange, overdue, closedInRange },
    };
  }

  async exportCicReportsWorkbook(query: ExportCicReportsQueryDto, res: Response): Promise<void> {
    requireAtLeastOneExportFilter(
      [query.repayment],
      'Apply a repayment date range before downloading the CIC report.',
    );
    const where = this.buildWhere(query);
    const include = buildCicReportInclude(query.collectionDate);
    const dateReported = resolveDateReported(query.repayment ?? '', query.collectionDate);

    await streamXlsxWorkbook(res, {
      sheetName: 'CIC Report',
      headers: [...CIC_REPORT_HEADERS],
      rows: this.streamRows(where, include, query, dateReported),
    });
  }

  private async *streamRows(
    where: Prisma.LoanAccountWhereInput,
    include: typeof cicReportInclude,
    query: ExportCicReportsQueryDto,
    dateReported: Date,
  ): AsyncGenerator<SimpleXlsxCell[]> {
    let cursorId: bigint | undefined;
    for (;;) {
      const batch = await this.prisma.read.loanAccount.findMany({
        take: EXPORT_BATCH_SIZE,
        ...(cursorId != null ? { skip: 1, cursor: { id: cursorId } } : {}),
        where,
        orderBy: { id: 'desc' },
        include,
      });
      if (batch.length === 0) return;
      for (const loan of batch) {
        const row = mapCicRow(loan, dateReported);
        if (!matchesCicListFilters(row, query)) continue;
        yield toCicExcelCells(row);
      }
      cursorId = batch[batch.length - 1]!.id;
      if (batch.length < EXPORT_BATCH_SIZE) return;
    }
  }

  private buildWhere(query: ExportCicReportsQueryDto): Prisma.LoanAccountWhereInput {
    const and: Prisma.LoanAccountWhereInput[] = [buildCicInclusionWhere(query.repayment ?? '')];

    const mobile = query.mobile?.trim();
    if (mobile) and.push({ customer: { mobileNumber: { contains: mobile } } });

    const pan = query.pan?.trim();
    if (pan) {
      and.push({
        application: { lead: { leadDetail: { panNumber: { contains: pan.toUpperCase() } } } },
      });
    }

    const customer = query.customer?.trim();
    if (customer) {
      and.push({
        application: { lead: { leadDetail: { fullName: { contains: customer } } } },
      });
    }

    const loan = query.loan?.trim();
    if (loan) {
      and.push({
        OR: [
          { loanNumber: { contains: loan } },
          { loanAccountNumber: { contains: loan } },
          { application: { applicationNumber: { contains: loan } } },
        ],
      });
    }

    const status = query.status?.trim().toLowerCase();
    if (status) {
      if ('overdue'.includes(status) || status.includes('overdue')) {
        and.push({
          closedAt: null,
          loanMaturityDate: { lt: istCalendarDateUtc() },
          loanStatus: { name: { in: [LOAN_STATUS.ACTIVE, LOAN_STATUS.OVERDUE] } },
        });
      } else if (status.includes('written')) {
        and.push({ loanStatus: { name: LOAN_STATUS.WRITTEN_OFF } });
      } else if (status.includes('settled')) {
        and.push({ loanStatus: { name: LOAN_STATUS.SETTLED } });
      } else if (status.includes('closed')) {
        and.push({ loanStatus: { name: LOAN_STATUS.CLOSED } });
      } else {
        and.push({
          OR: [
            { loanStatus: { displayName: { contains: query.status!.trim() } } },
            { loanStatus: { name: { contains: query.status!.trim() } } },
          ],
        });
      }
    }

    return { AND: and };
  }

  private buildOrderBy(query: ListCicReportsQueryDto): Prisma.LoanAccountOrderByWithRelationInput[] {
    const dir = query.sortDir === 'asc' ? 'asc' : 'desc';
    switch (query.sortBy) {
      case 'loan':
        return [{ loanNumber: dir }];
      case 'disbursedAt':
        return [{ disbursedAt: dir }];
      case 'dueDate':
        return [{ loanMaturityDate: dir }];
      case 'closedAt':
        return [{ closedAt: dir }];
      case 'customer':
        return [{ application: { lead: { leadDetail: { fullName: dir } } } }];
      default:
        return [{ disbursedAt: 'desc' }];
    }
  }

  private async countOverdue(repayment: string): Promise<number> {
    const { endDay } = parseRequiredRepaymentRange(repayment);
    return this.prisma.read.loanAccount.count({
      where: {
        closedAt: null,
        loanMaturityDate: { lt: endDay },
        loanStatus: { name: { in: [LOAN_STATUS.ACTIVE, LOAN_STATUS.OVERDUE] } },
      },
    });
  }

  private async countClosedInRange(repayment: string): Promise<number> {
    const { start, end } = parseRequiredRepaymentRange(repayment);
    return this.prisma.read.loanAccount.count({
      where: {
        closedAt: { gte: start, lte: end },
        loanStatus: { name: { in: [...CLOSED_STATUS_NAMES] } },
      },
    });
  }
}
