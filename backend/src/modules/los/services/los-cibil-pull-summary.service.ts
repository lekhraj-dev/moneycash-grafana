import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Response } from 'express';
import { streamXlsxWorkbook, type SimpleXlsxCell } from '../../../common/xlsx/simple-xlsx';
import { parseExportDatetimeRange, requireAtLeastOneExportFilter } from '../../../common/xlsx/export-row-filter.util';
import { PrismaService } from '../../../prisma/prisma.service';
import type {
  ExportCibilPullSummaryQueryDto,
  ListCibilPullSummaryQueryDto,
} from '../los-data.controller';
import {
  addCibilPullHttpStatusCounts,
  addCibilPullSummaryCounts,
  eachIstDate,
  emptyCibilPullSummaryCounts,
  formatIstCalendarDate,
  isFetchedCibilReportFromProbe,
  type CibilPullSummaryCounts,
  type CibilReportProbe,
} from './cibil-pull-summary.util';

/**
 * Each HTTP 200 batch only reads a few JSON keys. Pulling the full bureau JSON
 * holds a pool connection past MariaDB's leak timeout and surfaces as
 * "Operation timeout".
 */
const HTTP_200_BATCH_SIZE = 40;

export const CIBIL_PULL_SUMMARY_HEADERS = [
  'Date',
  'Provider name',
  'Total hits',
  'Total HTTP 400-499',
  'Total HTTP 500+',
  'Successful response (HTTP 200, report fetched)',
  'Unsuccessful response (HTTP 200, report not fetched)',
] as const;

export type CibilPullSummaryRow = CibilPullSummaryCounts & {
  /** Asia/Kolkata calendar day, `YYYY-MM-DD`. */
  date: string;
  providerName: string;
};

const SORT_KEYS = new Set([
  'pulledAt',
  'date',
  'provider',
  'totalHits',
  'http4xx',
  'http5xx',
  'successful',
  'unsuccessful',
]);

@Injectable()
export class LosCibilPullSummaryService {
  constructor(private readonly prisma: PrismaService) {}

  async listCibilPullSummary(query: ListCibilPullSummaryQueryDto) {
    const page = Math.max(1, query.page ?? 1);
    const pageSize = Math.min(500, Math.max(1, query.pageSize ?? 50));
    const range = this.tryParseRange(query.pulledAt);
    if (!range) {
      return {
        items: [] as CibilPullSummaryRow[],
        page,
        pageSize,
        total: 0,
        totalPages: 0,
        summary: {
          ...emptyCibilPullSummaryCounts(),
          providers: 0,
          dateStart: null,
          dateEnd: null,
        },
      };
    }

    const rows = await this.aggregate(query, range);
    const sorted = sortSummaryRows(rows, query.sortBy, query.sortDir);
    const total = sorted.length;
    const start = (page - 1) * pageSize;
    return {
      items: sorted.slice(start, start + pageSize),
      page,
      pageSize,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / pageSize),
      summary: {
        ...sumRows(sorted),
        providers: total,
        dateStart: range.dateStart,
        dateEnd: range.dateEnd,
      },
    };
  }

  async exportCibilPullSummaryWorkbook(
    query: ExportCibilPullSummaryQueryDto,
    res: Response,
  ): Promise<void> {
    requireAtLeastOneExportFilter(
      [query.pulledAt],
      'Apply a date range before downloading the CIBIL pull summary.',
    );
    const range = this.parseRange(query.pulledAt);
    const rows = sortSummaryRows(await this.aggregate(query, range), 'pulledAt', 'asc');

    await streamXlsxWorkbook(res, {
      sheetName: 'CIBIL pull summary',
      headers: [...CIBIL_PULL_SUMMARY_HEADERS],
      rows: this.streamRows(rows),
    });
  }

  private async *streamRows(rows: CibilPullSummaryRow[]): AsyncGenerator<SimpleXlsxCell[]> {
    const totals = emptyCibilPullSummaryCounts();
    for (const row of rows) {
      addCibilPullSummaryCounts(totals, row);
      yield this.sheetRow(row.date, row.providerName, row);
    }
    if (rows.length > 0) {
      yield this.sheetRow('Total', '', totals);
    }
  }

  private sheetRow(
    date: string,
    providerName: string,
    counts: CibilPullSummaryCounts,
  ): SimpleXlsxCell[] {
    return [
      date,
      providerName,
      counts.totalHits,
      counts.http4xx,
      counts.http5xx,
      counts.successful,
      counts.unsuccessful,
    ];
  }

  private tryParseRange(raw: string | undefined): { start: Date; end: Date; dateStart: string; dateEnd: string } | null {
    if (!raw?.trim()) return null;
    return this.parseRange(raw);
  }

  private parseRange(raw: string | undefined): { start: Date; end: Date; dateStart: string; dateEnd: string } {
    const parsed = parseExportDatetimeRange(raw, 'pulledAt');
    if (!parsed) {
      throw new BadRequestException('Apply a date range before loading the CIBIL pull summary.');
    }
    return {
      ...parsed,
      dateStart: formatIstCalendarDate(parsed.start),
      dateEnd: formatIstCalendarDate(parsed.end),
    };
  }

  private async aggregate(
    query: ExportCibilPullSummaryQueryDto,
    range: { start: Date; end: Date; dateStart: string; dateEnd: string },
  ): Promise<CibilPullSummaryRow[]> {
    const where = this.pullWhere(query, range);
    const statusGroups = await this.prisma.read.$queryRaw<StatusCountRow[]>(Prisma.sql`
      SELECT
        ${PULLED_ON} AS pulled_on,
        provider_name AS provider_name,
        http_status AS http_status,
        COUNT(*) AS hits
      FROM vendor_api_log
      WHERE ${where}
      GROUP BY ${PULLED_ON}, provider_name, http_status
    `);

    const byDay = new Map<string, CibilPullSummaryCounts>();
    const providers = new Set<string>();
    for (const group of statusGroups) {
      const providerName = group.provider_name.trim() || 'Unknown';
      const day = normalizeSqlDate(group.pulled_on);
      if (!day) continue;
      providers.add(providerName);
      const key = dayKey(day, providerName);
      const counts = byDay.get(key) ?? emptyCibilPullSummaryCounts();
      addCibilPullHttpStatusCounts(counts, toNullableInt(group.http_status), toCount(group.hits));
      byDay.set(key, counts);
    }

    let cursorId = 0n;
    for (;;) {
      const batch = await this.prisma.read.$queryRaw<ProbeRow[]>(Prisma.sql`
        SELECT
          id,
          ${PULLED_ON} AS pulled_on,
          provider_name AS provider_name,
          service_name AS service_name,
          JSON_UNQUOTE(JSON_EXTRACT(${BODY}, '$.status')) AS status_text,
          JSON_UNQUOTE(JSON_EXTRACT(${BODY}, '$.serviceStatusCode')) AS service_status_code,
          JSON_CONTAINS_PATH(
            ${BODY},
            'one',
            '$.data.cibilData',
            '$.cibilData',
            '$.data.data.cibilData',
            '$.data.GetCustomerAssetsResponse',
            '$.GetCustomerAssetsResponse'
          ) AS has_cibil_data,
          JSON_UNQUOTE(JSON_EXTRACT(${BODY}, '$.success')) AS success_text,
          JSON_UNQUOTE(JSON_EXTRACT(${BODY}, '$.status_code')) AS status_code,
          JSON_TYPE(JSON_EXTRACT(${BODY}, '$.data')) = 'OBJECT' AS has_data,
          (
            CHAR_LENGTH(TRIM(JSON_UNQUOTE(JSON_EXTRACT(${BODY}, '$.data.data.cibil[0].score')))) > 0
            OR CHAR_LENGTH(TRIM(JSON_UNQUOTE(JSON_EXTRACT(${BODY}, '$.data.cibil[0].score')))) > 0
            OR CHAR_LENGTH(TRIM(JSON_UNQUOTE(JSON_EXTRACT(${BODY}, '$.data.result.cibil[0].score')))) > 0
            OR CHAR_LENGTH(TRIM(JSON_UNQUOTE(JSON_EXTRACT(${BODY}, '$.data.payload.cibil[0].score')))) > 0
          ) AS has_score,
          (
            IFNULL(JSON_LENGTH(JSON_EXTRACT(${BODY}, '$.data.data.loan_type')), 0) > 0
            OR IFNULL(JSON_LENGTH(JSON_EXTRACT(${BODY}, '$.data.loan_type')), 0) > 0
            OR IFNULL(JSON_LENGTH(JSON_EXTRACT(${BODY}, '$.data.result.loan_type')), 0) > 0
            OR IFNULL(JSON_LENGTH(JSON_EXTRACT(${BODY}, '$.data.payload.loan_type')), 0) > 0
          ) AS has_accounts
        FROM vendor_api_log
        WHERE ${where}
          AND http_status = 200
          AND id > ${cursorId}
        ORDER BY id ASC
        LIMIT ${Prisma.raw(String(HTTP_200_BATCH_SIZE))}
      `);
      if (batch.length === 0) break;

      for (const row of batch) {
        const providerName = row.provider_name.trim() || 'Unknown';
        const day = normalizeSqlDate(row.pulled_on);
        if (!day) continue;
        providers.add(providerName);
        const key = dayKey(day, providerName);
        const counts = byDay.get(key) ?? emptyCibilPullSummaryCounts();
        if (isFetchedCibilReportFromProbe(probeFromRow(row))) counts.successful += 1;
        else counts.unsuccessful += 1;
        byDay.set(key, counts);
      }

      cursorId = toBigInt(batch[batch.length - 1]?.id);
      if (batch.length < HTTP_200_BATCH_SIZE) break;
    }

    return expandDailyRows(range.dateStart, range.dateEnd, [...providers], byDay);
  }

  /** Date range plus CIBIL service names. Does not touch `response_payload`. */
  private pullWhere(
    query: ExportCibilPullSummaryQueryDto,
    range: { start: Date; end: Date },
  ): Prisma.Sql {
    const provider = query.provider?.trim();
    const providerFilter = provider
      ? Prisma.sql`AND provider_name LIKE ${containsLike(provider)}`
      : Prisma.empty;
    return Prisma.sql`
      requested_at >= ${range.start}
      AND requested_at <= ${range.end}
      AND (
        service_name LIKE '%cibil%'
        OR service_name LIKE '%experian%'
        OR service_name LIKE '%credit-report%'
      )
      ${providerFilter}
    `;
  }
}

/** Vendor body, or the inner `parsed` object when the audit row was truncated. */
const BODY = Prisma.raw(`IFNULL(JSON_EXTRACT(response_payload, '$.parsed'), response_payload)`);

/** `requested_at` is stored in UTC (`timezone: 'Z'`). 330 minutes shifts it to Asia/Kolkata. */
const PULLED_ON = Prisma.raw(
  `DATE_FORMAT(DATE_ADD(requested_at, INTERVAL 330 MINUTE), '%Y-%m-%d')`,
);

type StatusCountRow = {
  pulled_on: string | Date;
  provider_name: string;
  http_status: bigint | number | null;
  hits: bigint | number;
};

type ProbeRow = {
  id: bigint | number;
  pulled_on: string | Date;
  provider_name: string;
  service_name: string;
  status_text: string | null;
  service_status_code: unknown;
  has_cibil_data: unknown;
  success_text: string | null;
  status_code: unknown;
  has_data: unknown;
  has_score: unknown;
  has_accounts: unknown;
};

function probeFromRow(row: ProbeRow): CibilReportProbe {
  return {
    providerName: row.provider_name,
    serviceName: row.service_name,
    status: row.status_text?.trim() || null,
    serviceStatusCode: jsonInt(row.service_status_code),
    hasCibilData: jsonFlag(row.has_cibil_data),
    success: jsonBool(row.success_text),
    statusCode: jsonInt(row.status_code),
    hasData: jsonFlag(row.has_data),
    hasScore: jsonFlag(row.has_score),
    hasAccounts: jsonFlag(row.has_accounts),
  };
}

function containsLike(value: string): string {
  return `%${value.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

function toCount(value: bigint | number | null | undefined): number {
  const count = Number(value ?? 0);
  return Number.isFinite(count) ? count : 0;
}

function toNullableInt(value: bigint | number | null): number | null {
  if (value == null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : null;
}

function toBigInt(value: bigint | number | undefined): bigint {
  if (typeof value === 'bigint') return value;
  return BigInt(value ?? 0);
}

function jsonFlag(value: unknown): boolean {
  if (value === true || value === 1 || value === 1n) return true;
  if (typeof value === 'string') return value === '1' || value.toLowerCase() === 'true';
  return false;
}

function jsonBool(value: string | null): boolean | null {
  if (value == null || value === 'null' || value === '') return null;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  return null;
}

function jsonInt(value: unknown): number | null {
  if (value == null) return null;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed || trimmed === 'null') return null;
    const parsed = Number.parseInt(trimmed, 10);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function dayKey(day: string, providerName: string): string {
  return `${day}\u0000${providerName}`;
}

function normalizeSqlDate(value: string | Date): string | null {
  if (value instanceof Date) return formatIstCalendarDate(value);
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(String(value).trim());
  return match?.[1] ?? null;
}

/** One row per calendar day in the range, for every provider that pulled in that range. Quiet days stay at zero. */
function expandDailyRows(
  dateStart: string,
  dateEnd: string,
  providers: string[],
  byDay: Map<string, CibilPullSummaryCounts>,
): CibilPullSummaryRow[] {
  const names = [...providers].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  const days = eachIstDate(dateStart, dateEnd);
  if (names.length === 0) {
    return days.map((date) => ({ date, providerName: '—', ...emptyCibilPullSummaryCounts() }));
  }
  const rows: CibilPullSummaryRow[] = [];
  for (const date of days) {
    for (const providerName of names) {
      rows.push({
        date,
        providerName,
        ...(byDay.get(dayKey(date, providerName)) ?? emptyCibilPullSummaryCounts()),
      });
    }
  }
  return rows;
}

function sumRows(rows: CibilPullSummaryRow[]): CibilPullSummaryCounts {
  const totals = emptyCibilPullSummaryCounts();
  for (const row of rows) addCibilPullSummaryCounts(totals, row);
  return totals;
}

function sortSummaryRows(
  rows: CibilPullSummaryRow[],
  sortBy: string | undefined,
  sortDir: 'asc' | 'desc' | undefined,
): CibilPullSummaryRow[] {
  const key = sortBy && SORT_KEYS.has(sortBy) ? sortBy : 'pulledAt';
  const direction = sortDir === 'desc' ? -1 : 1;
  return [...rows].sort((a, b) => {
    const cmp = compareSortValue(sortValue(a, key), sortValue(b, key));
    if (cmp !== 0) return cmp * direction;
    if (key !== 'pulledAt' && key !== 'date') {
      const dateCmp = a.date.localeCompare(b.date);
      if (dateCmp !== 0) return dateCmp;
    }
    return a.providerName.localeCompare(b.providerName, undefined, { sensitivity: 'base' });
  });
}

function sortValue(row: CibilPullSummaryRow, key: string): string | number {
  if (key === 'pulledAt' || key === 'date') return row.date;
  if (key === 'provider') return row.providerName;
  if (key === 'http4xx') return row.http4xx;
  if (key === 'http5xx') return row.http5xx;
  if (key === 'successful') return row.successful;
  if (key === 'unsuccessful') return row.unsuccessful;
  return row.totalHits;
}

function compareSortValue(a: string | number, b: string | number): number {
  if (typeof a === 'string' && typeof b === 'string') {
    return a.localeCompare(b, undefined, { sensitivity: 'base' });
  }
  return Number(a) - Number(b);
}
