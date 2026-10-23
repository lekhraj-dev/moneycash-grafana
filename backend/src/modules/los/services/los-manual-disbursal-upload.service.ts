import { BadRequestException, Injectable } from '@nestjs/common';
import { istCalendarDateUtc } from '../../../common/loan/loan-calculation.util';
import type { UploadedFileLike } from '../../../common/types/uploaded-file';
import { readFirstSheetRows, XlsxReadError, type XlsxCellValue } from '../../../common/xlsx/read-xlsx';
import { PrismaService } from '../../../prisma/prisma.service';
import { LosDisbursementService } from './los-disbursement.service';

export const MAX_MANUAL_DISBURSAL_FILE_BYTES = 5 * 1024 * 1024;
const MAX_DATA_ROWS = 500;
const HEADER_SEARCH_ROWS = 10;
const EXCEL_SERIAL_EPOCH_MS = Date.UTC(1899, 11, 30);
const DAY_MS = 86_400_000;
/** 12:00 IST, used as the disbursed time for back-dated rows. */
const NOON_IST_UTC_HOURS = 6;
const NOON_IST_UTC_MINUTES = 30;

export type ManualDisbursalRowOutcome = 'ready' | 'disbursed' | 'already_disbursed' | 'skipped' | 'error';

export type ManualDisbursalUploadRow = {
  rowNumber: number;
  applicationNumber: string | null;
  disbursedDate: string | null;
  amount: number | null;
  bankTransferStatus: string | null;
  utr: string | null;
  outcome: ManualDisbursalRowOutcome;
  message: string | null;
};

export type ManualDisbursalUploadResult = {
  dryRun: boolean;
  fileName: string;
  summary: Record<ManualDisbursalRowOutcome, number> & { total: number };
  rows: ManualDisbursalUploadRow[];
};

type ColumnKey =
  | 'applicationNumber'
  | 'transactionDate'
  | 'bankTransferStatus'
  | 'utr'
  | 'amount'
  | 'accountNumber'
  | 'ifsc'
  | 'beneficiaryName'
  | 'debitAccountNumber';

const COLUMN_ALIASES: Record<ColumnKey, readonly string[]> = {
  applicationNumber: ['custom header - 1', 'application id', 'application number', 'application no'],
  transactionDate: ['transaction date', 'disbursed date', 'disbursal date'],
  // IDFC return sheets use "Status"; older bank summaries used "Bank Transfer Status".
  bankTransferStatus: ['status', 'bank transfer status'],
  utr: ['utr number', 'utr'],
  amount: ['amount'],
  accountNumber: ['beneficiary account number'],
  ifsc: ['ifsc'],
  beneficiaryName: ['beneficiary name'],
  debitAccountNumber: ['debit account number', 'debit account no'],
};

const REQUIRED_COLUMNS: Array<[ColumnKey, string]> = [
  ['applicationNumber', 'Custom Header – 1 (application ID)'],
  ['transactionDate', 'Transaction Date'],
  ['bankTransferStatus', 'Status'],
];

function normalizeHeader(value: XlsxCellValue): string {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

function cellText(value: XlsxCellValue | undefined): string {
  if (value == null) return '';
  return String(value).trim();
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatDdMmYyyy(dateUtc: Date): string {
  return `${pad2(dateUtc.getUTCDate())}/${pad2(dateUtc.getUTCMonth() + 1)}/${dateUtc.getUTCFullYear()}`;
}

/** Calendar date (as UTC midnight) from `DD/MM/YYYY`, `DD-MM-YYYY`, `YYYY-MM-DD`, or an Excel date serial. */
function parseCalendarDate(value: XlsxCellValue | undefined): Date | null {
  if (typeof value === 'number') {
    if (value < 1 || value > 2_958_465) return null;
    return new Date(EXCEL_SERIAL_EPOCH_MS + Math.floor(value) * DAY_MS);
  }
  const text = cellText(value);
  let y: number;
  let m: number;
  let d: number;
  const dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(text);
  const ymd = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text);
  if (dmy) {
    [d, m, y] = [Number(dmy[1]), Number(dmy[2]), Number(dmy[3])];
  } else if (ymd) {
    [y, m, d] = [Number(ymd[1]), Number(ymd[2]), Number(ymd[3])];
  } else {
    return null;
  }
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? date : null;
}

function parseAmount(value: XlsxCellValue | undefined): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = cellText(value).replace(/[₹,\s]/g, '');
  if (!text) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

/** "Disbursed - YES" / "Success" count as paid; anything with NO / failed / pending / returned does not. */
function isBankTransferDisbursed(status: string): boolean {
  const s = status.toUpperCase();
  if (/\b(NO|NOT|FAIL|FAILED|FAILURE|REJECT|REJECTED|PENDING|RETURN|RETURNED|REVERSED)\b/.test(s)) return false;
  return /\b(YES|SUCCESS|SUCCESSFUL|PAID|DISBURSED)\b/.test(s);
}

function emptySummary(): ManualDisbursalUploadResult['summary'] {
  return { total: 0, ready: 0, disbursed: 0, already_disbursed: 0, skipped: 0, error: 0 };
}

@Injectable()
export class LosManualDisbursalUploadService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly disbursement: LosDisbursementService,
  ) {}

  /**
   * Marks applications DISBURSED from the IDFC bank return sheet (BLKPAY layout + Status /
   * UTR Number). Rows whose status is paid get a loan account dated to their Transaction Date —
   * no payout is sent. Each row is independent; failures are reported per row.
   */
  async processUpload(input: {
    file: UploadedFileLike | undefined;
    dryRun: boolean;
    uploadedByEmail: string;
  }): Promise<ManualDisbursalUploadResult> {
    const { file, dryRun } = input;
    if (!file?.buffer?.length) {
      throw new BadRequestException('Upload the bank summary .xlsx file.');
    }
    if (!/\.xlsx$/i.test(file.originalname)) {
      throw new BadRequestException('Only .xlsx files are supported.');
    }

    let sheet: XlsxCellValue[][];
    try {
      sheet = readFirstSheetRows(file.buffer);
    } catch (error) {
      throw new BadRequestException(error instanceof XlsxReadError ? error.message : 'Could not read the workbook.');
    }

    const { headerIndex, columns } = this.locateColumns(sheet);
    const cell = (row: XlsxCellValue[], key: ColumnKey) =>
      columns[key] == null ? undefined : row[columns[key]!];

    const dataRows = sheet
      .map((row, index) => ({ row, rowNumber: index + 1 }))
      .slice(headerIndex + 1)
      .filter(({ row }) => row.some((value) => cellText(value) !== ''));
    if (dataRows.length > MAX_DATA_ROWS + 1) {
      throw new BadRequestException(`The file has more than ${MAX_DATA_ROWS} rows. Split it and upload again.`);
    }

    const todayIst = istCalendarDateUtc();
    const now = new Date();
    const results: ManualDisbursalUploadRow[] = [];
    const pending: Array<{
      result: ManualDisbursalUploadRow;
      disbursedAt: Date;
      row: XlsxCellValue[];
      status: string;
      utr: string;
    }> = [];
    const seen = new Set<string>();

    dataRows.forEach(({ row, rowNumber }, position) => {
      const appCell = cellText(cell(row, 'applicationNumber'));
      // Row right under the header is the bank template's instruction row.
      if (position === 0 && /\s/.test(appCell)) return;

      const applicationNumber = appCell.toUpperCase();
      const status = cellText(cell(row, 'bankTransferStatus'));
      const utr = cellText(cell(row, 'utr')).slice(0, 50);
      const date = parseCalendarDate(cell(row, 'transactionDate'));
      const accountNumber = cellText(cell(row, 'accountNumber'));
      const ifscCode = cellText(cell(row, 'ifsc'));
      const result: ManualDisbursalUploadRow = {
        rowNumber,
        applicationNumber: applicationNumber || null,
        disbursedDate: date ? formatDdMmYyyy(date) : cellText(cell(row, 'transactionDate')) || null,
        amount: parseAmount(cell(row, 'amount')),
        bankTransferStatus: status || null,
        utr: utr || null,
        outcome: 'error',
        message: null,
      };
      results.push(result);

      if (!/^[A-Z0-9]{6,20}$/.test(applicationNumber)) {
        result.message = applicationNumber ? 'Invalid application ID.' : 'Application ID is missing.';
        return;
      }
      if (seen.has(applicationNumber)) {
        result.message = 'Duplicate row for this application in the file.';
        return;
      }
      seen.add(applicationNumber);

      if (!isBankTransferDisbursed(status)) {
        result.outcome = 'skipped';
        result.message = status ? `Status is "${status}".` : 'Status is blank.';
        return;
      }
      if (!utr) {
        result.message = 'UTR Number is missing.';
        return;
      }
      if (!accountNumber) {
        result.message = 'Beneficiary Account Number is missing.';
        return;
      }
      if (!ifscCode) {
        result.message = 'IFSC is missing.';
        return;
      }
      if (!date) {
        result.message = 'Transaction Date must be DD/MM/YYYY.';
        return;
      }
      if (date.getTime() > todayIst.getTime()) {
        result.message = 'Transaction Date is in the future.';
        return;
      }
      if (columns.amount != null && result.amount == null) {
        result.message = 'Amount is missing or not a number.';
        return;
      }

      const disbursedAt =
        date.getTime() === todayIst.getTime()
          ? now
          : new Date(date.getTime() + (NOON_IST_UTC_HOURS * 60 + NOON_IST_UTC_MINUTES) * 60_000);
      pending.push({ result, disbursedAt, row, status, utr });
    });

    const applications = await this.prisma.client.application.findMany({
      where: { applicationNumber: { in: pending.map((p) => p.result.applicationNumber!) } },
      select: { uuid: true, applicationNumber: true },
    });
    const uuidByNumber = new Map(applications.map((app) => [app.applicationNumber.toUpperCase(), app.uuid]));

    for (const { result, disbursedAt, row, status, utr } of pending) {
      const applicationUuid = uuidByNumber.get(result.applicationNumber!);
      if (!applicationUuid) {
        result.message = 'Application not found.';
        continue;
      }
      try {
        const outcome = await this.disbursement.markManuallyDisbursed({
          applicationUuid,
          disbursedAt,
          paidAmountInr: result.amount,
          bankAccountNumber: cellText(cell(row, 'accountNumber')) || null,
          ifscCode: cellText(cell(row, 'ifsc')) || null,
          beneficiaryName: cellText(cell(row, 'beneficiaryName')) || null,
          debitAccountNumber: cellText(cell(row, 'debitAccountNumber')) || null,
          bankTransferStatus: status,
          utr,
          fileName: file.originalname.slice(0, 120),
          uploadedByEmail: input.uploadedByEmail,
          dryRun,
        });
        result.outcome = outcome.outcome;
        result.message =
          outcome.outcome === 'already_disbursed'
            ? 'Already disbursed in the system.'
            : outcome.outcome === 'ready'
              ? 'Will be marked disbursed.'
              : `Marked disbursed (loan ${outcome.loanNumber}).`;
      } catch (error) {
        result.outcome = 'error';
        result.message = error instanceof Error ? error.message : 'Failed to mark disbursed.';
      }
    }

    const summary = emptySummary();
    for (const row of results) {
      summary.total += 1;
      summary[row.outcome] += 1;
    }
    return { dryRun, fileName: file.originalname, summary, rows: results };
  }

  private locateColumns(sheet: XlsxCellValue[][]): {
    headerIndex: number;
    columns: Partial<Record<ColumnKey, number>>;
  } {
    for (let r = 0; r < Math.min(HEADER_SEARCH_ROWS, sheet.length); r += 1) {
      const headers = (sheet[r] ?? []).map(normalizeHeader);
      const columns: Partial<Record<ColumnKey, number>> = {};
      for (const key of Object.keys(COLUMN_ALIASES) as ColumnKey[]) {
        const index = headers.findIndex((h) => COLUMN_ALIASES[key].includes(h));
        if (index >= 0) columns[key] = index;
      }
      if (REQUIRED_COLUMNS.every(([key]) => columns[key] != null)) {
        return { headerIndex: r, columns };
      }
    }
    throw new BadRequestException(
      `Could not find the required columns: ${REQUIRED_COLUMNS.map(([, label]) => label).join(', ')}.`,
    );
  }
}
