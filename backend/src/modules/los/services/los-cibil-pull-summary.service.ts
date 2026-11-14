import { BadRequestException, ConflictException, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Response } from 'express';
import { selectCibilFetchedCountsSql } from '../../../common/vendor/cibil-report-fetched.sql';
import { streamXlsxWorkbook, type SimpleXlsxCell } from '../../../common/xlsx/simple-xlsx';
import { parseExportDatetimeRange, requireAtLeastOneExportFilter } from '../../../common/xlsx/export-row-filter.util';
import { PrismaService } from '../../../prisma/prisma.service';
import type {
  ExportCibilPullSummaryQueryDto,
  ListCibilPullSummaryQueryDto,
} from '../los-data.controller';
import {
  addCibilPullSummaryCounts,
  eachIstDate,
  emptyCibilPullSummaryCounts,
  formatIstCalendarDate,
  type CibilPullSummaryCounts,
} from './cibil-pull-summary.util';

/**
 * A missing closed day is classified with read-only queries, then stored once.
 * The page request only reads the snapshot, so it stays inside Cloudflare's
 * ~100 second limit. `vendor_api_log` is never updated.
 */
const BACKFILL_CHUNK = 15;

const CLOSED_DAY_MESSAGE = 'The CIBIL pull summary is available through yesterday.';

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
  private readonly logger = new Logger(LosCibilPullSummaryService.name);
  private readonly backfillQueued = new Set<string>();
  private backfillTail: Promise<void> = Promise.resolve();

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
        pendingClassification: 0,
      };
    }

    const { rows, pendingClassification } = await this.aggregate(query, range);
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
      pendingClassification,
    };
  }

  async exportCibilPullSummaryWorkbook(
    query: ExportCibilPullSummaryQueryDto,
    res: Response,
    filename: string,
  ): Promise<void> {
    requireAtLeastOneExportFilter(
      [query.pulledAt],
      'Apply a date range before downloading the CIBIL pull summary.',
    );
    const range = this.parseRange(query.pulledAt);
    const { rows: aggregated, pendingClassification } = await this.aggregate(query, range);
    if (pendingClassification > 0) {
      throw new ConflictException(
        `Older CIBIL pulls are still being classified (${pendingClassification.toLocaleString('en-IN')} left). Download again once the successful and unsuccessful counts finish updating.`,
      );
    }
    const rows = sortSummaryRows(aggregated, 'pulledAt', 'asc');
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');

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
    const dateStart = formatIstCalendarDate(parsed.start);
    const dateEnd = formatIstCalendarDate(parsed.end);
    const today = formatIstCalendarDate(new Date());
    if (dateStart >= today || dateEnd >= today) {
      throw new BadRequestException(CLOSED_DAY_MESSAGE);
    }
    return { ...parsed, dateStart, dateEnd };
  }

  private async aggregate(
    query: ExportCibilPullSummaryQueryDto,
    range: { dateStart: string; dateEnd: string },
  ): Promise<{ rows: CibilPullSummaryRow[]; pendingClassification: number }> {
    const days = eachIstDate(range.dateStart, range.dateEnd);
    const savedDayList = await this.savedDays(range.dateStart, range.dateEnd);
    const saved = new Set(savedDayList);
    const byDay = await this.savedProviderCounts(range.dateStart, range.dateEnd, query.provider);
    const providers = new Set<string>();
    for (const key of byDay.keys()) providers.add(providerFromKey(key));

    const pendingDays: string[] = [];
    let pendingClassification = 0;
    for (const day of days) {
      if (saved.has(day)) continue;
      pendingClassification += await this.countHttp200(day);
      pendingDays.push(day);
    }
    if (pendingDays.length > 0) this.scheduleDayBuild(pendingDays);

    return {
      rows: expandDailyRows(range.dateStart, range.dateEnd, [...providers], byDay),
      pendingClassification,
    };
  }

  /** Classifies missing days one at a time, then stores each day once it is complete. */
  private scheduleDayBuild(days: string[]): void {
    const queued = days.filter((day) => !this.backfillQueued.has(day));
    if (queued.length === 0) return;
    for (const day of queued) this.backfillQueued.add(day);
    this.backfillTail = this.backfillTail
      .then(async () => {
        for (const day of queued) {
          try {
            await this.storeDay(day);
          } catch (err: unknown) {
            const message = err instanceof Error ? err.message : String(err);
            this.logger.warn(`CIBIL pull day ${day} was not saved: ${message}`);
          } finally {
            this.backfillQueued.delete(day);
          }
        }
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        this.logger.warn(`CIBIL pull classification failed: ${message}`);
      });
  }

  private async countHttp200(day: string): Promise<number> {
    const rows = await this.prisma.client.$queryRaw<Array<{ pending: unknown }>>(Prisma.sql`
      SELECT COUNT(*) AS pending
      FROM vendor_api_log
      WHERE ${this.dayWhere(istDayBounds(day))}
        AND http_status = 200
    `);
    return toCount(rows[0]?.pending);
  }

  /** Reads HTTP 200 bodies in small slices and returns successful / unsuccessful totals. */
  private async classifyHttp200(day: string): Promise<Map<string, { successful: number; unsuccessful: number }>> {
    const idRows = await this.prisma.client.$queryRaw<Array<{ id: bigint }>>(Prisma.sql`
      SELECT id
      FROM vendor_api_log
      WHERE ${this.dayWhere(istDayBounds(day))}
        AND http_status = 200
      ORDER BY id
    `);
    const totals = new Map<string, { successful: number; unsuccessful: number }>();
    for (let index = 0; index < idRows.length; index += BACKFILL_CHUNK) {
      const ids = idRows.slice(index, index + BACKFILL_CHUNK).map((row) => row.id);
      const groups = await this.prisma.client.$queryRaw<FetchedCountRow[]>(selectCibilFetchedCountsSql(ids));
      for (const group of groups) {
        const providerName = group.provider_name.trim() || 'Unknown';
        const current = totals.get(providerName) ?? { successful: 0, unsuccessful: 0 };
        current.successful += toCount(group.successful);
        current.unsuccessful += toCount(group.unsuccessful);
        totals.set(providerName, current);
      }
    }
    return totals;
  }

  private async savedDays(dateStart: string, dateEnd: string): Promise<string[]> {
    const rows = await this.prisma.client.$queryRaw<Array<{ pulled_on: string | Date }>>(Prisma.sql`
      SELECT pulled_on
      FROM cibil_pull_summary_day
      WHERE pulled_on >= ${dateStart}
        AND pulled_on <= ${dateEnd}
    `);
    return rows.flatMap((row) => {
      const day = normalizeSqlDate(row.pulled_on);
      return day ? [day] : [];
    });
  }

  private async savedProviderCounts(
    dateStart: string,
    dateEnd: string,
    provider: string | undefined,
  ): Promise<Map<string, CibilPullSummaryCounts>> {
    const providerFilter = provider?.trim()
      ? Prisma.sql`AND provider_name LIKE ${containsLike(provider.trim())}`
      : Prisma.empty;
    const rows = await this.prisma.client.$queryRaw<SnapshotRow[]>(Prisma.sql`
      SELECT
        pulled_on,
        provider_name,
        total_hits,
        http_4xx,
        http_5xx,
        successful,
        unsuccessful
      FROM cibil_pull_summary
      WHERE pulled_on >= ${dateStart}
        AND pulled_on <= ${dateEnd}
        ${providerFilter}
    `);
    const byDay = new Map<string, CibilPullSummaryCounts>();
    for (const row of rows) {
      const day = normalizeSqlDate(row.pulled_on);
      if (!day) continue;
      const providerName = row.provider_name.trim() || 'Unknown';
      byDay.set(dayKey(day, providerName), {
        totalHits: toCount(row.total_hits),
        http4xx: toCount(row.http_4xx),
        http5xx: toCount(row.http_5xx),
        successful: toCount(row.successful),
        unsuccessful: toCount(row.unsuccessful),
      });
    }
    return byDay;
  }

  /** Stores one closed day. A day that was already stored is left unchanged. */
  private async storeDay(day: string): Promise<void> {
    const groups = await this.prisma.client.$queryRaw<DayCountRow[]>(Prisma.sql`
      SELECT
        provider_name AS provider_name,
        COUNT(*) AS hits,
        SUM(CASE WHEN http_status BETWEEN 400 AND 499 THEN 1 ELSE 0 END) AS http4xx,
        SUM(CASE WHEN http_status >= 500 THEN 1 ELSE 0 END) AS http5xx
      FROM vendor_api_log
      WHERE ${this.dayWhere(istDayBounds(day))}
      GROUP BY provider_name
    `);
    const counts = mergeProviderCounts(day, groups);
    const fetched = await this.classifyHttp200(day);
    for (const [providerName, outcome] of fetched) {
      const key = dayKey(day, providerName);
      const current = counts.get(key) ?? emptyCibilPullSummaryCounts();
      current.successful += outcome.successful;
      current.unsuccessful += outcome.unsuccessful;
      counts.set(key, current);
    }
    await this.prisma.client.$transaction(async (tx) => {
      const dayInserted = await tx.$executeRaw`
        INSERT IGNORE INTO cibil_pull_summary_day (pulled_on, computed_at)
        VALUES (${day}, UTC_TIMESTAMP(3))
      `;
      if (Number(dayInserted) === 0) return;
      for (const [key, row] of counts) {
        const providerName = providerFromKey(key);
        await tx.$executeRaw`
          INSERT INTO cibil_pull_summary (
            pulled_on,
            provider_name,
            total_hits,
            http_4xx,
            http_5xx,
            successful,
            unsuccessful
          ) VALUES (
            ${day},
            ${providerName},
            ${row.totalHits},
            ${row.http4xx},
            ${row.http5xx},
            ${row.successful},
            ${row.unsuccessful}
          )
        `;
      }
    });
  }

  /** One Asia/Kolkata day of CIBIL service calls. Does not touch `response_payload`. */
  private dayWhere(range: { start: Date; end: Date }): Prisma.Sql {
    return Prisma.sql`
      requested_at >= ${range.start}
      AND requested_at <= ${range.end}
      AND (
        service_name LIKE '%cibil%'
        OR service_name LIKE '%experian%'
        OR service_name LIKE '%credit-report%'
      )
    `;
  }
}

type DayCountRow = {
  provider_name: string;
  hits: unknown;
  http4xx: unknown;
  http5xx: unknown;
};

type FetchedCountRow = {
  provider_name: string;
  successful: unknown;
  unsuccessful: unknown;
};

type SnapshotRow = {
  pulled_on: string | Date;
  provider_name: string;
  total_hits: unknown;
  http_4xx: unknown;
  http_5xx: unknown;
  successful: unknown;
  unsuccessful: unknown;
};

function istDayBounds(ymd: string): { start: Date; end: Date } {
  return {
    start: new Date(`${ymd}T00:00:00.000+05:30`),
    end: new Date(`${ymd}T23:59:59.999+05:30`),
  };
}

function mergeProviderCounts(
  day: string,
  groups: DayCountRow[],
): Map<string, CibilPullSummaryCounts> {
  const counts = new Map<string, CibilPullSummaryCounts>();
  for (const group of groups) {
    const providerName = group.provider_name.trim() || 'Unknown';
    const key = dayKey(day, providerName);
    const current = counts.get(key) ?? emptyCibilPullSummaryCounts();
    current.totalHits += toCount(group.hits);
    current.http4xx += toCount(group.http4xx);
    current.http5xx += toCount(group.http5xx);
    counts.set(key, current);
  }
  return counts;
}

function providerFromKey(key: string): string {
  const split = key.indexOf('\u0000');
  return split < 0 ? key : key.slice(split + 1);
}

function containsLike(value: string): string {
  return `%${value.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

function toCount(value: unknown): number {
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (value != null && typeof value === 'object') {
    const parsed = Number(String(value));
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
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
