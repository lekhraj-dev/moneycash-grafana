import { Logger } from '@nestjs/common';
import { Prisma, type PrismaClient } from '@prisma/client';
import {
  buildCibilAssessmentExportRow,
  CIBIL_ASSESSMENT_EXPORT_HEADERS,
  type CibilAssessmentExportCell,
  type CibilAssessmentExportRow,
} from './cibil-assessment-export';

const log = new Logger('AssessmentExportSnapshot');

/** Startup backfill — larger than export's raw path; runs in the background only. */
const BATCH_SIZE = 40;
const SNAPSHOT_VERSION = 1 as const;

/** JSON shape stored on `bureau_report.assessment_export_snapshot`. */
export type AssessmentExportSnapshotV1 = {
  v: typeof SNAPSHOT_VERSION;
  /** Cells aligned with `CIBIL_ASSESSMENT_EXPORT_HEADERS`; `user_id` slot is 0 (set at export time). */
  cells: Array<string | number | null>;
};

let inFlight: Promise<void> | null = null;
let complete = false;

function isIsoDateString(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value);
}

/** Serializes export cells for JSON storage (Dates → ISO UTC). */
export function serializeAssessmentExportCells(
  cells: CibilAssessmentExportRow,
): AssessmentExportSnapshotV1['cells'] {
  return cells.map((cell) => {
    if (cell instanceof Date) return cell.toISOString();
    if (typeof cell === 'string' || typeof cell === 'number') return cell;
    return null;
  });
}

/** Builds a versioned snapshot from bureau `raw_payload` (`user_id` left as 0). */
export function buildAssessmentExportSnapshot(
  rawPayload: unknown,
  cibilScore: number | null,
): AssessmentExportSnapshotV1 {
  const cells = buildCibilAssessmentExportRow(rawPayload, 0, cibilScore);
  return { v: SNAPSHOT_VERSION, cells: serializeAssessmentExportCells(cells) };
}

export function isAssessmentExportSnapshot(value: unknown): value is AssessmentExportSnapshotV1 {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  return (
    rec.v === SNAPSHOT_VERSION &&
    Array.isArray(rec.cells) &&
    rec.cells.length === CIBIL_ASSESSMENT_EXPORT_HEADERS.length
  );
}

/** Revives a stored snapshot into export cells and stamps the sequential `user_id`. */
export function cellsFromAssessmentExportSnapshot(
  snapshot: unknown,
  userId: number,
): CibilAssessmentExportRow | null {
  if (!isAssessmentExportSnapshot(snapshot)) return null;
  const cells: CibilAssessmentExportCell[] = snapshot.cells.map((cell) => {
    if (typeof cell === 'string' && isIsoDateString(cell)) {
      const date = new Date(cell);
      return Number.isFinite(date.getTime()) ? date : cell;
    }
    return cell;
  });
  cells[0] = userId;
  return cells;
}

export async function persistAssessmentExportSnapshots(
  db: PrismaClient,
  rows: Array<{ id: bigint; snapshot: AssessmentExportSnapshotV1 }>,
): Promise<void> {
  if (rows.length === 0) return;
  await db.$transaction(
    rows.map((row) =>
      db.bureauReport.update({
        where: { id: row.id },
        data: { assessmentExportSnapshot: row.snapshot as unknown as Prisma.InputJsonValue },
      }),
    ),
  );
}

/**
 * Computes and stores `assessment_export_snapshot` for reports that predate the column.
 * Call once at process startup (non-blocking). Failed passes retry on next startup.
 */
export function startAssessmentExportSnapshotBackfill(db: PrismaClient): Promise<void> {
  if (complete) return Promise.resolve();
  if (inFlight) return inFlight;

  inFlight = backfillAllMissingSnapshots(db)
    .then(() => {
      complete = true;
    })
    .catch((err: unknown) => {
      log.warn(
        `Assessment export snapshot backfill stopped: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    })
    .finally(() => {
      inFlight = null;
    });

  return inFlight;
}

async function backfillAllMissingSnapshots(db: PrismaClient): Promise<void> {
  const pending = await db.bureauReport.count({
    where: { assessmentExportSnapshot: { equals: Prisma.DbNull } },
  });
  if (pending === 0) return;

  log.log(
    `Backfilling assessment export snapshot for ${pending} previous bureau report${
      pending === 1 ? '' : 's'
    }`,
  );

  let updated = 0;
  for (;;) {
    const batch = await db.bureauReport.findMany({
      where: { assessmentExportSnapshot: { equals: Prisma.DbNull } },
      orderBy: { id: 'desc' },
      take: BATCH_SIZE,
      select: { id: true, cibilScore: true, rawPayload: true },
    });
    if (batch.length === 0) break;

    const toStore: Array<{ id: bigint; snapshot: AssessmentExportSnapshotV1 }> = [];
    for (const row of batch) {
      try {
        toStore.push({
          id: row.id,
          snapshot: buildAssessmentExportSnapshot(row.rawPayload, row.cibilScore),
        });
      } catch (err) {
        log.warn(
          `Skipping snapshot backfill for bureauReportId=${row.id.toString()}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        // Mark as empty object so we do not retry forever on permanently bad payloads.
        toStore.push({
          id: row.id,
          snapshot: {
            v: SNAPSHOT_VERSION,
            cells: CIBIL_ASSESSMENT_EXPORT_HEADERS.map(() => null),
          },
        });
      }
    }

    await persistAssessmentExportSnapshots(db, toStore);
    updated += batch.length;
    log.log(`Assessment export snapshot backfill ${updated}/${pending}`);
    if (batch.length < BATCH_SIZE) break;
  }

  log.log(
    `Assessment export snapshot backfill complete: ${updated} previous report${
      updated === 1 ? '' : 's'
    }`,
  );
}
