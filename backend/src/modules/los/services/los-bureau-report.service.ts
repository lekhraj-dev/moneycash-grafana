import { BadRequestException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { Response } from 'express';
import { PrismaService } from '../../../prisma/prisma.service';
import { formatLosPersonName } from '../format-los-person-name';
import {
  areAssessmentExportSnapshotPersistsDisabled,
  buildAssessmentExportSnapshot,
  cellsFromAssessmentExportSnapshot,
  persistAssessmentExportSnapshots,
  startAssessmentExportSnapshotBackfill,
} from '../../../common/cibil/assessment-export-snapshot';
import { CIBIL_ASSESSMENT_EXPORT_HEADERS } from '../../../common/cibil/cibil-assessment-export';
import { CUSTOMER_TYPE_KEY } from '../../../common/constants/customer-type.constants';
import { CustomerTypeService } from '../../../common/customer-type/customer-type.service';
import { streamXlsxWorkbook, type SimpleXlsxCell } from '../../../common/xlsx/simple-xlsx';
import {
  exportNumberRangeBounds,
  parseExportDatetimeRange,
  parseExportNumberRange,
  requireAtLeastOneExportFilter,
} from '../../../common/xlsx/export-row-filter.util';
import { CIBIL_GRADE_SET, type CibilGrade } from '../../../common/cibil/cibil-credit-assessment.engine';
import { startBureauDateOfBirthBackfill } from '../../../common/cibil/bureau-date-of-birth';
import {
  backfilledHighestDpdByUuid,
  startHighestDpdBackfill,
} from '../../../common/cibil/highest-dpd';
import type { ExportBureauReportsQueryDto, ListBureauReportsQueryDto } from '../los-data.controller';

const DEFAULT_PAGE_SIZE = 100;
const MAX_PAGE_SIZE = 100;
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

const RELATION_SORT_KEYS = new Set(['lead', 'customer', 'pan', 'customerType']);

/** Midnight at the start of today in India, as a UTC instant. */
function startOfTodayIst(now = new Date()): Date {
  const shifted = new Date(now.getTime() + IST_OFFSET_MS);
  return new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()) - IST_OFFSET_MS);
}

function compareNullableText(left: string | null, right: string | null, dir: 'asc' | 'desc'): number {
  const sign = dir === 'asc' ? 1 : -1;
  if (left == null && right == null) return 0;
  if (left == null) return sign;
  if (right == null) return -sign;
  return left.localeCompare(right, undefined, { numeric: true, sensitivity: 'base' }) * sign;
}

/** Snapshot-only rows are tiny — large batches keep the wire busy for Cloudflare/ALB idle limits. */
const EXPORT_SNAPSHOT_BATCH_SIZE = 200;
/**
 * Cold rows still need `raw_payload`. Keep this small so each batch finishes and flushes ZIP
 * bytes before proxy idle timeouts (and so we never load hundreds of CIBIL JSONs at once).
 */
const EXPORT_RAW_PAYLOAD_BATCH_SIZE = 25;

const bureauReportListSelect = {
  id: true,
  uuid: true,
  cibilScore: true,
  highestDpd: true,
  dummyFetched: true,
  createdAt: true,
  customer: { select: { uuid: true, mobileNumber: true } },
  leadDetails: {
    orderBy: { createdAt: 'desc' as const },
    take: 1,
    select: {
      fullName: true,
      panNumber: true,
      lead: {
        select: {
          uuid: true,
          leadNumber: true,
          customerType: { select: { customerTypeKey: true, displayName: true } },
          applications: {
            orderBy: { createdAt: 'desc' as const },
            take: 1,
            select: { uuid: true, applicationNumber: true },
          },
        },
      },
    },
  },
  cibilCreditAssessment: { select: { category: true } },
} satisfies Prisma.BureauReportSelect;

@Injectable()
export class LosBureauReportService implements OnModuleInit {
  private readonly logger = new Logger(LosBureauReportService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly customerTypeService: CustomerTypeService,
  ) {}

  /**
   * One pass for reports pulled before `highest_dpd` / `assessment_export_snapshot`
   * existed. Not called from list or export handlers — after each finishes, later
   * requests do not start that backfill again.
   */
  onModuleInit(): void {
    void startHighestDpdBackfill(this.prisma.client);
    void startBureauDateOfBirthBackfill(this.prisma.client);
    void startAssessmentExportSnapshotBackfill(this.prisma.client);
  }

  async listBureauReports(query: ListBureauReportsQueryDto) {
    const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, query.pageSize ?? DEFAULT_PAGE_SIZE));
    const requestedPage = Math.max(1, query.page ?? 1);
    const sortDir = query.sortDir === 'asc' ? 'asc' : 'desc';
    const sortBy = query.sortBy?.trim() || 'fetched';
    const where = await this.buildExportWhere(query);
    const filled = backfilledHighestDpdByUuid();

    const [filteredTotal, summary] = await Promise.all([
      this.prisma.read.bureauReport.count({ where }),
      this.bureauReportSummary(),
    ]);
    const totalPages = Math.max(1, Math.ceil(filteredTotal / pageSize));
    const page = Math.min(requestedPage, totalPages);
    const skip = (page - 1) * pageSize;

    const reports = RELATION_SORT_KEYS.has(sortBy)
      ? await this.pageByRelationSort(where, sortBy, sortDir, skip, pageSize)
      : await this.pageByColumnSort(where, sortBy, sortDir, skip, pageSize);

    return {
      items: reports.map((row) => this.toListItem(row, filled)),
      page,
      pageSize,
      total: filteredTotal,
      totalPages,
      summary,
    };
  }

  /** Unfiltered counts for the summary cards. Not affected by the table filters. */
  private async bureauReportSummary(): Promise<{ total: number; fetchedToday: number; dummy: number }> {
    const todayStart = startOfTodayIst();
    const [total, fetchedToday, dummy] = await Promise.all([
      this.prisma.read.bureauReport.count(),
      this.prisma.read.bureauReport.count({ where: { createdAt: { gte: todayStart } } }),
      this.prisma.read.bureauReport.count({ where: { dummyFetched: true } }),
    ]);
    return { total, fetchedToday, dummy };
  }

  /**
   * Page the bureau rows first, then load lead and application links for that page only.
   * Joining those relations before `LIMIT` makes the list scan the whole book.
   */
  private async pageByColumnSort(
    where: Prisma.BureauReportWhereInput,
    sortBy: string,
    sortDir: 'asc' | 'desc',
    skip: number,
    take: number,
  ) {
    const idRows = await this.prisma.read.bureauReport.findMany({
      where,
      orderBy: this.columnOrderBy(sortBy, sortDir),
      skip,
      take,
      select: { id: true },
    });
    const pageIds = idRows.map((row) => row.id);
    if (pageIds.length === 0) return [];
    const rows = await this.prisma.read.bureauReport.findMany({
      where: { id: { in: pageIds } },
      select: bureauReportListSelect,
    });
    const byId = new Map(rows.map((row) => [row.id.toString(), row]));
    return pageIds.flatMap((id) => {
      const row = byId.get(id.toString());
      return row ? [row] : [];
    });
  }

  /** Columns stored on `bureau_report` or a to-one relation. These use `skip`/`take` in SQL. */
  private columnOrderBy(
    sortBy: string,
    sortDir: 'asc' | 'desc',
  ): Prisma.BureauReportOrderByWithRelationInput[] {
    const primary: Prisma.BureauReportOrderByWithRelationInput = (() => {
      switch (sortBy) {
        case 'cibil':
          return { cibilScore: sortDir };
        case 'highestDpd':
          return { highestDpd: sortDir };
        case 'grade':
          return { cibilCreditAssessment: { category: sortDir } };
        case 'source':
          return { dummyFetched: sortDir };
        case 'mobile':
          return { customer: { mobileNumber: sortDir } };
        case 'fetched':
        default:
          return { createdAt: sortDir };
      }
    })();
    return [primary, { id: 'desc' }];
  }

  /**
   * Lead number, name, PAN, and customer type live on the latest linked lead, which is a
   * to-many relation Prisma cannot `ORDER BY` with `LIMIT`. Load only those sort keys for the
   * filtered set, then hydrate the page. The default fetched-date sort does not use this path.
   */
  private async pageByRelationSort(
    where: Prisma.BureauReportWhereInput,
    sortBy: string,
    sortDir: 'asc' | 'desc',
    skip: number,
    take: number,
  ) {
    const keys = await this.prisma.read.bureauReport.findMany({
      where,
      select: {
        id: true,
        leadDetails: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            fullName: true,
            panNumber: true,
            lead: {
              select: {
                leadNumber: true,
                customerType: { select: { displayName: true } },
              },
            },
          },
        },
      },
    });
    const sortValue = (row: (typeof keys)[number]): string | null => {
      const attached = row.leadDetails[0];
      const lead = attached?.lead;
      switch (sortBy) {
        case 'customer':
          return attached?.fullName?.trim() || null;
        case 'pan':
          return attached?.panNumber?.trim().toUpperCase() || null;
        case 'customerType':
          return lead?.customerType?.displayName?.trim() || null;
        case 'lead':
        default:
          return lead?.leadNumber?.trim() || null;
      }
    };
    keys.sort((left, right) => {
      const compared = compareNullableText(sortValue(left), sortValue(right), sortDir);
      if (compared !== 0) return compared;
      return left.id > right.id ? -1 : left.id < right.id ? 1 : 0;
    });
    const pageIds = keys.slice(skip, skip + take).map((row) => row.id);
    if (pageIds.length === 0) return [];
    const rows = await this.prisma.read.bureauReport.findMany({
      where: { id: { in: pageIds } },
      select: bureauReportListSelect,
    });
    const byId = new Map(rows.map((row) => [row.id.toString(), row]));
    return pageIds.flatMap((id) => {
      const row = byId.get(id.toString());
      return row ? [row] : [];
    });
  }

  private toListItem(
    row: Prisma.BureauReportGetPayload<{ select: typeof bureauReportListSelect }>,
    filled: ReadonlyMap<string, number>,
  ) {
    const attached = row.leadDetails[0] ?? null;
    const lead = attached?.lead ?? null;
    const customerType = lead?.customerType?.customerTypeKey ?? CUSTOMER_TYPE_KEY.NEW;
    const customerTypeLabel = lead?.customerType?.displayName ?? '';
    return {
      uuid: row.uuid,
      leadUuid: lead?.uuid ?? null,
      leadNumber: lead?.leadNumber ?? null,
      customerUuid: row.customer.uuid,
      applicationUuid: lead?.applications[0]?.uuid ?? null,
      applicationNumber: lead?.applications[0]?.applicationNumber ?? null,
      fullName: formatLosPersonName(attached?.fullName),
      mobileNumber: row.customer.mobileNumber,
      panNumber: attached?.panNumber?.trim().toUpperCase() || null,
      cibilScore: row.cibilScore,
      highestDpd: row.highestDpd ?? filled.get(row.uuid) ?? null,
      cibilCreditAssessmentCategory: row.cibilCreditAssessment?.category ?? null,
      customerType,
      customerTypeLabel,
      dummyFetched: Boolean(row.dummyFetched),
      fetchedAt: row.createdAt.toISOString(),
    };
  }

  /**
   * Builds the "Credit Assessment data" workbook (raw per-report feature columns) for LOS Reports
   * → Bureau Report. Mirrors the LOS Bureau Report table's own column filters (same field names as
   * the table's column keys) as a Prisma `where`, pushed into the same batched cursor query used to
   * avoid loading every `raw_payload` CIBIL JSON at once — streamed straight to `res` as each batch
   * comes back, rather than buffered into one in-memory workbook. Requires at least one filter,
   * same as the download button staying disabled until a filter matches at least one report.
   */
  async exportBureauReportsWorkbook(query: ExportBureauReportsQueryDto, res: Response): Promise<void> {
    requireAtLeastOneExportFilter(
      Object.values(query),
      'Apply at least one filter before downloading the bureau report dump.',
    );
    const where = await this.buildExportWhere(query);

    await streamXlsxWorkbook(res, {
      sheetName: 'Sheet1',
      headers: ['Lead ID', 'Customer type', 'Highest DPD', ...CIBIL_ASSESSMENT_EXPORT_HEADERS],
      rows: this.streamRowsForExport(where),
    });
  }

  // Batch so we never load every `raw_payload` CIBIL JSON into memory at once
  // (that query stalls, OOMs, and 500s the Next proxy after ~30s).
  // Sort only the ids. Prefer `assessment_export_snapshot`; load `raw_payload` only for
  // rows still missing a snapshot (lazy-fill + persist).
  private async *streamRowsForExport(
    where: Prisma.BureauReportWhereInput,
  ): AsyncGenerator<SimpleXlsxCell[]> {
    let cursorId: bigint | undefined;
    let index = 0;
    /** Start conservative until we know snapshots are populated for this dump. */
    let batchSize = EXPORT_RAW_PAYLOAD_BATCH_SIZE;

    for (;;) {
      const take = batchSize;
      const idRows = await this.prisma.read.bureauReport.findMany({
        take,
        ...(cursorId != null ? { skip: 1, cursor: { id: cursorId } } : {}),
        where,
        orderBy: { id: 'desc' },
        select: { id: true },
      });
      if (idRows.length === 0) return;

      const ids = idRows.map((row) => row.id);
      const loaded = await this.prisma.read.bureauReport.findMany({
        where: { id: { in: ids } },
        select: {
          id: true,
          cibilScore: true,
          highestDpd: true,
          assessmentExportSnapshot: true,
          leadDetails: {
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { lead: { select: { leadNumber: true, customerType: true } } },
          },
        },
      });
      const byId = new Map(loaded.map((row) => [row.id.toString(), row]));
      const batch = ids.flatMap((id) => {
        const row = byId.get(id.toString());
        return row ? [row] : [];
      });

      const missingSnapshotIds = new Set(
        batch
          .filter((report) => cellsFromAssessmentExportSnapshot(report.assessmentExportSnapshot, 0) == null)
          .map((report) => report.id.toString()),
      );
      batchSize =
        missingSnapshotIds.size > 0 ? EXPORT_RAW_PAYLOAD_BATCH_SIZE : EXPORT_SNAPSHOT_BATCH_SIZE;

      const snapshotsToPersist: Array<{
        id: bigint;
        snapshot: ReturnType<typeof buildAssessmentExportSnapshot>;
      }> = [];
      const rawById = new Map<string, unknown>();

      // Walk the batch in order. Load raw_payload only for the next cold slice so ZIP
      // bytes keep flowing (avoids long silent gaps that Cloudflare/ALB cut as partial transfers).
      for (let i = 0; i < batch.length; i += 1) {
        const report = batch[i]!;
        if (
          missingSnapshotIds.has(report.id.toString()) &&
          !rawById.has(report.id.toString())
        ) {
          const pending: bigint[] = [];
          for (let j = i; j < batch.length && pending.length < EXPORT_RAW_PAYLOAD_BATCH_SIZE; j += 1) {
            const candidate = batch[j]!;
            const key = candidate.id.toString();
            if (missingSnapshotIds.has(key) && !rawById.has(key)) pending.push(candidate.id);
          }
          if (pending.length > 0) {
            const rawRows = await this.prisma.read.bureauReport.findMany({
              where: { id: { in: pending } },
              select: { id: true, rawPayload: true },
            });
            for (const row of rawRows) rawById.set(row.id.toString(), row.rawPayload);
          }
        }

        const lead = report.leadDetails[0]?.lead ?? null;
        const customerTypeLabel = lead?.customerType?.displayName ?? '';

        index += 1;
        let featureCells =
          cellsFromAssessmentExportSnapshot(report.assessmentExportSnapshot, index) ?? null;

        if (featureCells == null) {
          try {
            const rawPayload = rawById.get(report.id.toString());
            const snapshot = buildAssessmentExportSnapshot(rawPayload, report.cibilScore);
            snapshotsToPersist.push({ id: report.id, snapshot });
            featureCells = cellsFromAssessmentExportSnapshot(snapshot, index);
          } catch (err) {
            this.logger.warn(
              `Skipping malformed bureau payload in export (lead=${lead?.leadNumber ?? 'n/a'}): ${
                err instanceof Error ? err.message : String(err)
              }`,
            );
            featureCells = null;
          }
        }

        yield [
          lead?.leadNumber ?? '',
          customerTypeLabel,
          report.highestDpd,
          ...(featureCells ?? CIBIL_ASSESSMENT_EXPORT_HEADERS.map(() => null)),
        ];
      }

      // Best-effort cache fill. Await so we do not stack fire-and-forget transactions
      // (that flooded the pool when MySQL returned 1114 table-full). Export cells already
      // streamed above; a capacity trip disables further writes for this process.
      if (snapshotsToPersist.length > 0 && !areAssessmentExportSnapshotPersistsDisabled()) {
        try {
          await persistAssessmentExportSnapshots(this.prisma.client, snapshotsToPersist);
        } catch (err: unknown) {
          this.logger.warn(
            `Failed to persist assessment export snapshots during dump: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }

      cursorId = ids[ids.length - 1]!;
      if (idRows.length < take) return;
    }
  }

  /** Builds the Prisma `where` from the Bureau Report column filters. An empty filter set matches every row. */
  private async buildExportWhere(query: ExportBureauReportsQueryDto): Promise<Prisma.BureauReportWhereInput> {
    const and: Prisma.BureauReportWhereInput[] = [];

    const customerTypes = await this.customerTypeService.parseFilterOrThrow(query.customerType);
    if (customerTypes) {
      and.push({ leadDetails: { some: { lead: { customerType: { customerTypeKey: { in: customerTypes } } } } } });
    }

    const leadText = query.lead?.trim();
    if (leadText) {
      and.push({ leadDetails: { some: { lead: { leadNumber: { contains: leadText } } } } });
    }

    const customerText = query.customer?.trim();
    if (customerText) {
      and.push({ leadDetails: { some: { fullName: { contains: customerText } } } });
    }

    const mobileText = query.mobile?.trim();
    if (mobileText) {
      and.push({ customer: { mobileNumber: { contains: mobileText } } });
    }

    const panText = query.pan?.trim();
    if (panText) {
      and.push({ leadDetails: { some: { panNumber: { contains: panText } } } });
    }

    const cibilRange = parseExportNumberRange(query.cibil, 'cibil');
    if (cibilRange) {
      and.push({ cibilScore: exportNumberRangeBounds(cibilRange) });
    }

    const highestDpdRange = parseExportNumberRange(query.highestDpd, 'highestDpd');
    if (highestDpdRange) {
      and.push({ highestDpd: exportNumberRangeBounds(highestDpdRange) });
    }

    const gradeText = query.grade?.trim();
    if (gradeText) {
      const grades = [...new Set(gradeText.split(',').map((g) => g.trim().toUpperCase()).filter(Boolean))];
      for (const grade of grades) {
        if (!CIBIL_GRADE_SET.has(grade as CibilGrade)) {
          throw new BadRequestException('grade must be a comma-separated list of A-H.');
        }
      }
      if (grades.length > 0) {
        and.push({ cibilCreditAssessment: { category: { in: grades } } });
      }
    }

    const sourceText = query.source?.trim().toLowerCase();
    if (sourceText) {
      if (sourceText !== 'live' && sourceText !== 'dummy') {
        throw new BadRequestException('source must be "live" or "dummy".');
      }
      and.push({ dummyFetched: sourceText === 'dummy' });
    }

    const fetchedRange = parseExportDatetimeRange(query.fetched, 'fetched');
    if (fetchedRange) {
      and.push({ createdAt: { gte: fetchedRange.start, lte: fetchedRange.end } });
    }

    return and.length > 0 ? { AND: and } : {};
  }
}
