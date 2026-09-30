import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import { APPLICATION_STATUS } from '../../../common/constants/application.constants';
import { computeFeeAmountsFromLoanDetail } from '../../../common/loan/loan-disbursement-view.util';
import { computeTenureDays, istCalendarDateUtc } from '../../../common/loan/loan-calculation.util';
import { resolveRepaymentDueDateUtc } from '../../../common/loan/repayment-due-date.util';
import { RedisService } from '../../../common/redis/redis.service';
import { streamXlsxWorkbook, type SimpleXlsxCell } from '../../../common/xlsx/simple-xlsx';
import { PrismaService } from '../../../prisma/prisma.service';

/** Debit (source) account the Easebuzz Wire payouts are funded from. */
const DEFAULT_DEBIT_ACCOUNT_NUMBER = '10289407830';
const TRANSACTION_TYPE = 'NEFT';
const CURRENCY = 'INR';
const REMARKS = 'Loan Disbursement';
const FILE_SEQUENCE_TTL_SEC = 3 * 24 * 60 * 60;
const MANUAL_DISBURSAL_STATUSES: ReadonlySet<string> = new Set([
  APPLICATION_STATUS.APPROVED,
  APPLICATION_STATUS.DISBURSAL_FAILED,
]);

/** Row 1 of the IDFC FIRST Bank bulk payment (BLKPAY) template. */
const BLKPAY_HEADERS: readonly string[] = [
  'Beneficiary Name',
  'Beneficiary Account Number',
  'IFSC',
  'Transaction Type',
  'Debit Account Number',
  'Transaction Date',
  'Amount',
  'Currency',
  'Beneficiary Email ID',
  'Remarks',
  'Custom Header – 1',
  'Custom Header – 2',
  'Custom Header – 3',
  'Custom Header – 4',
  'Custom Header – 5',
];

/** Row 2 of the template; the bank's upload expects it before the payment rows. */
const BLKPAY_INSTRUCTIONS: readonly string[] = [
  'Enter beneficiary name.\nMANDATORY',
  'Enter beneficiary account number. \nThis can be IDFC FIRST Bank account or other Bank account.\nMANDATORY',
  'Enter beneficiary bank IFSC code. Required only for Inter bank (NEFT/RTGS) payment.',
  'Enter payment type:\nIFT - Within Bank payment\nNEFT - Inter-Bank(NEFT) payment\nRTGS - Inter-Bank(RTGS) payment\nMANDATORY',
  'Enter debit account number. This should be IDFC FIRST Bank account only. User should have access to do transaction on this account',
  "Enter transaction value date. Should be today's date or future date.\nMANDATORY\nDD/MM/YYYY format",
  'Enter payment amount.\nMANDATORY',
  'Enter transaction currency. Should be INR only.\nMANDATORY',
  'Enter beneficiary email id\nOPTIONAL',
  'Enter remarks\nOPTIONAL',
  'Credit Advice:\nEnter Custom Info -1\nNote: Header label is editable in Row 1\nOPTIONAL',
  'Credit Advice:\nEnter Custom Info -2\nNote: Header label is editable in Row 1\nOPTIONAL',
  'Credit Advice:\nEnter Custom Info -3\nNote: Header label is editable in Row 1\nOPTIONAL',
  'Credit Advice:\nEnter Custom Info -4\nNote: Header label is editable in Row 1\nOPTIONAL',
  'Credit Advice:\nEnter Custom Info -5\nNote: Header label is editable in Row 1\nOPTIONAL',
];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

async function* iterateRows(rows: SimpleXlsxCell[][]): AsyncGenerator<SimpleXlsxCell[]> {
  for (const row of rows) yield row;
}

function cleanName(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim();
}

@Injectable()
export class LosManualDisbursalExportService {
  private readonly logger = new Logger(LosManualDisbursalExportService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly config: ConfigService,
  ) {}

  /**
   * Streams an IDFC BLKPAY workbook for manually paying out APPROVED / DISBURSAL_FAILED applications.
   * Validates every application before any bytes are written, so a bad selection gets a clean 4xx.
   */
  async streamManualDisbursalWorkbook(applicationUuids: string[], res: Response): Promise<void> {
    const uuids = [...new Set(applicationUuids.map((uuid) => uuid.trim()).filter(Boolean))];
    if (uuids.length === 0) {
      throw new BadRequestException('Select at least one approved or disbursal-failed application.');
    }

    const applications = await this.prisma.client.application.findMany({
      where: { uuid: { in: uuids } },
      select: {
        uuid: true,
        applicationNumber: true,
        applicationStatus: { select: { name: true } },
        loanAccount: { select: { id: true } },
        details: {
          select: {
            emailId: true,
            selectedLoanAmount: true,
            interestRate: true,
            processingFeePercentage: true,
            gstPercentage: true,
            expectedRepaymentDays: true,
            expectedRepaymentDate: true,
            bankAccountNumber: true,
            ifscCode: true,
          },
        },
        bankAccountDetails: {
          where: { status: true },
          orderBy: { createdAt: 'desc' },
          select: { bankAccountNumber: true, nameAtBank: true, accountHolderName: true },
        },
        lead: { select: { leadDetail: { select: { fullName: true } } } },
      },
    });

    const byUuid = new Map(applications.map((app) => [app.uuid, app]));
    const missing = uuids.filter((uuid) => !byUuid.has(uuid));
    if (missing.length > 0) {
      throw new NotFoundException(`Application not found: ${missing.join(', ')}`);
    }

    const ineligible = applications.filter(
      (app) => !MANUAL_DISBURSAL_STATUSES.has(app.applicationStatus.name) || app.loanAccount,
    );
    if (ineligible.length > 0) {
      throw new BadRequestException(
        `Only approved or disbursal-failed applications without a loan account can be downloaded for manual disbursal: ${ineligible
          .map((app) => app.applicationNumber)
          .join(', ')}`,
      );
    }

    // Same amount the Disburse action would send today: tenure runs from today to the live repay date.
    const now = new Date();
    const today = istCalendarDateUtc(now);
    const liveRepayDate = await resolveRepaymentDueDateUtc(this.prisma.client, now);
    const liveTenureDays = computeTenureDays(today, liveRepayDate);
    const transactionDate = `${pad2(today.getUTCDate())}/${pad2(today.getUTCMonth() + 1)}/${today.getUTCFullYear()}`;
    const debitAccountNumber =
      this.config.get<string>('MANUAL_DISBURSAL_DEBIT_ACCOUNT_NUMBER')?.trim() || DEFAULT_DEBIT_ACCOUNT_NUMBER;

    const rows: SimpleXlsxCell[][] = [];
    const incomplete: string[] = [];
    for (const uuid of uuids) {
      const app = byUuid.get(uuid)!;
      const details = app.details;
      const accountNumber = details?.bankAccountNumber?.trim() ?? '';
      const ifsc = details?.ifscCode?.trim().toUpperCase() ?? '';
      const verifiedBank = app.bankAccountDetails.find((row) => row.bankAccountNumber.trim() === accountNumber);
      const beneficiaryName =
        cleanName(verifiedBank?.nameAtBank) ||
        cleanName(app.lead.leadDetail?.fullName) ||
        cleanName(verifiedBank?.accountHolderName);
      const fees =
        details?.selectedLoanAmount && details.expectedRepaymentDate
          ? computeFeeAmountsFromLoanDetail(
              { ...details, expectedRepaymentDate: liveRepayDate, expectedRepaymentDays: liveTenureDays },
              now,
            )
          : null;
      const amount = fees?.disburseAmount;

      const problems = [
        !accountNumber || !ifsc ? 'bank account' : null,
        !beneficiaryName ? 'beneficiary name' : null,
        amount == null || !(amount > 0) ? 'disbursal amount' : null,
      ].filter(Boolean);
      if (problems.length > 0) {
        incomplete.push(`${app.applicationNumber} (missing ${problems.join(', ')})`);
        continue;
      }

      rows.push([
        beneficiaryName,
        accountNumber,
        ifsc,
        TRANSACTION_TYPE,
        debitAccountNumber,
        transactionDate,
        Math.round(amount! * 100) / 100,
        CURRENCY,
        details?.emailId?.trim() || null,
        REMARKS,
        app.applicationNumber,
        null,
        null,
        null,
        null,
      ]);
    }
    if (incomplete.length > 0) {
      throw new BadRequestException(`Cannot build the manual disbursal file: ${incomplete.join('; ')}`);
    }

    const filename = await this.nextFilename(today);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    await streamXlsxWorkbook(res, {
      headers: BLKPAY_HEADERS,
      rows: iterateRows([[...BLKPAY_INSTRUCTIONS], ...rows]),
    });
  }

  /** `BLKPAY_YYYYMMDD_<n>.xlsx`, where n counts the day's downloads (IST). */
  private async nextFilename(todayIst: Date): Promise<string> {
    const ymd = `${todayIst.getUTCFullYear()}${pad2(todayIst.getUTCMonth() + 1)}${pad2(todayIst.getUTCDate())}`;
    let sequence = 1;
    try {
      const key = `los:manual-disbursal:blkpay-seq:${ymd}`;
      sequence = await this.redis.client.incr(key);
      if (sequence === 1) {
        await this.redis.client.expire(key, FILE_SEQUENCE_TTL_SEC);
      }
    } catch (error) {
      this.logger.warn(
        `[manual-disbursal] Failed to bump BLKPAY file sequence: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return `BLKPAY_${ymd}_${sequence}.xlsx`;
  }
}
