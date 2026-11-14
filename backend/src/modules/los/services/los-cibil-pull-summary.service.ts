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
  type CibilPullSummaryCounts,
} from './cibil-pull-summary.util';

/**
 * HTTP 200 rows are classified in the database and only the day/provider
 * totals come back. Walking every bureau JSON into Node (about 36k pulls for
 * a busy month) runs long enough that the gateway returns an HTML error
 * without CORS headers, which the browser shows as a network error.
 */
const HTTP_200_CHUNK = 120;
const HTTP_200_CONCURRENCY = 8;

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

    const idRows = await this.prisma.read.$queryRaw<Array<{ id: bigint }>>(Prisma.sql`
      SELECT id
      FROM vendor_api_log
      WHERE ${where}
        AND http_status = 200
      ORDER BY id
    `);
    const chunks: bigint[][] = [];
    for (let index = 0; index < idRows.length; index += HTTP_200_CHUNK) {
      chunks.push(idRows.slice(index, index + HTTP_200_CHUNK).map((row) => row.id));
    }

    for (let index = 0; index < chunks.length; index += HTTP_200_CONCURRENCY) {
      const wave = chunks.slice(index, index + HTTP_200_CONCURRENCY);
      const groups = await Promise.all(wave.map((ids) => this.countFetchedChunk(ids)));
      for (const row of groups.flat()) {
        const providerName = row.provider_name.trim() || 'Unknown';
        const day = normalizeSqlDate(row.pulled_on);
        if (!day) continue;
        providers.add(providerName);
        const key = dayKey(day, providerName);
        const counts = byDay.get(key) ?? emptyCibilPullSummaryCounts();
        counts.successful += toCount(row.successful);
        counts.unsuccessful += toCount(row.unsuccessful);
        byDay.set(key, counts);
      }
    }

    return expandDailyRows(range.dateStart, range.dateEnd, [...providers], byDay);
  }

  /** Classifies one id slice in SQL and returns only the day/provider totals. */
  private countFetchedChunk(ids: bigint[]): Promise<FetchedCountRow[]> {
    return this.prisma.read.$queryRaw<FetchedCountRow[]>(Prisma.sql`
      SELECT
        pulled_on,
        provider_name,
        SUM(is_fetched) AS successful,
        SUM(1 - is_fetched) AS unsuccessful
      FROM (
        SELECT
          ${PULLED_ON} AS pulled_on,
          provider_name,
          ${FETCHED} AS is_fetched
        FROM (
          SELECT
            provider_name,
            service_name,
            requested_at,
            IFNULL(JSON_EXTRACT(response_payload, '$.parsed'), response_payload) AS body
          FROM vendor_api_log
          WHERE id IN (${Prisma.join(ids)})
        ) src
      ) classified
      GROUP BY pulled_on, provider_name
    `);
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

/** `requested_at` is stored in UTC (`timezone: 'Z'`). 330 minutes shifts it to Asia/Kolkata. */
const PULLED_ON = Prisma.raw(
  `DATE_FORMAT(DATE_ADD(requested_at, INTERVAL 330 MINUTE), '%Y-%m-%d')`,
);

/**
 * 1 when an HTTP 200 body is a fetched bureau report. Mirrors
 * `isFetchedCibilReportFromProbe`. `body` is the vendor JSON, or `$.parsed`
 * when the audit row was truncated.
 */
const FETCHED = Prisma.raw(`
CASE
  WHEN LOWER(REPLACE(REPLACE(REPLACE(provider_name, ' ', ''), '_', ''), '-', '')) IN ('cibil07', 'mymoneybazaar', 'mmb', 'paymeindia')
    OR service_name LIKE '%cibil-soft-pull%'
  THEN
    CASE
      WHEN IFNULL(JSON_UNQUOTE(JSON_EXTRACT(body, '$.success')), '') <> 'true'
        AND UPPER(IFNULL(JSON_UNQUOTE(JSON_EXTRACT(body, '$.status')), '')) IN ('NOT_CONFIGURED', 'TIMEOUT', 'VENDOR_ERROR')
      THEN 0
      WHEN (
        CHAR_LENGTH(TRIM(JSON_UNQUOTE(JSON_EXTRACT(body, '$.data.data.cibil[0].score')))) > 0
        OR CHAR_LENGTH(TRIM(JSON_UNQUOTE(JSON_EXTRACT(body, '$.data.cibil[0].score')))) > 0
        OR CHAR_LENGTH(TRIM(JSON_UNQUOTE(JSON_EXTRACT(body, '$.data.result.cibil[0].score')))) > 0
        OR CHAR_LENGTH(TRIM(JSON_UNQUOTE(JSON_EXTRACT(body, '$.data.payload.cibil[0].score')))) > 0
        OR IFNULL(JSON_LENGTH(JSON_EXTRACT(body, '$.data.data.loan_type')), 0) > 0
        OR IFNULL(JSON_LENGTH(JSON_EXTRACT(body, '$.data.loan_type')), 0) > 0
        OR IFNULL(JSON_LENGTH(JSON_EXTRACT(body, '$.data.result.loan_type')), 0) > 0
        OR IFNULL(JSON_LENGTH(JSON_EXTRACT(body, '$.data.payload.loan_type')), 0) > 0
      ) THEN 1
      WHEN JSON_CONTAINS_PATH(
          body, 'one',
          '$.data.cibilData', '$.cibilData', '$.data.data.cibilData',
          '$.data.GetCustomerAssetsResponse', '$.GetCustomerAssetsResponse'
        )
        AND LOWER(IFNULL(JSON_UNQUOTE(JSON_EXTRACT(body, '$.status')), '')) NOT IN ('error', 'failed', 'failure')
        AND IFNULL(JSON_UNQUOTE(JSON_EXTRACT(body, '$.success')), '') <> 'false'
      THEN 1
      ELSE 0
    END
  WHEN LOWER(REPLACE(REPLACE(REPLACE(provider_name, ' ', ''), '_', ''), '-', '')) = 'surepass'
    OR service_name LIKE '%credit-report-cibil%'
  THEN
    CASE
      WHEN JSON_UNQUOTE(JSON_EXTRACT(body, '$.success')) = 'true'
        AND (
          JSON_EXTRACT(body, '$.status_code') IS NULL
          OR CAST(JSON_UNQUOTE(JSON_EXTRACT(body, '$.status_code')) AS SIGNED) = 200
        )
        AND JSON_TYPE(JSON_EXTRACT(body, '$.data')) = 'OBJECT'
      THEN 1
      ELSE 0
    END
  ELSE
    CASE
      WHEN LOWER(IFNULL(JSON_UNQUOTE(JSON_EXTRACT(body, '$.status')), '')) = 'error' THEN 0
      WHEN JSON_EXTRACT(body, '$.serviceStatusCode') IS NOT NULL
        AND CAST(JSON_UNQUOTE(JSON_EXTRACT(body, '$.serviceStatusCode')) AS SIGNED) <> 200
      THEN 0
      WHEN JSON_CONTAINS_PATH(
        body, 'one',
        '$.data.cibilData', '$.cibilData', '$.data.data.cibilData',
        '$.data.GetCustomerAssetsResponse', '$.GetCustomerAssetsResponse'
      ) THEN 1
      ELSE 0
    END
END
`);

type StatusCountRow = {
  pulled_on: string | Date;
  provider_name: string;
  http_status: bigint | number | null;
  hits: bigint | number;
};

type FetchedCountRow = {
  pulled_on: string | Date;
  provider_name: string;
  successful: bigint | number;
  unsuccessful: bigint | number;
};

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
