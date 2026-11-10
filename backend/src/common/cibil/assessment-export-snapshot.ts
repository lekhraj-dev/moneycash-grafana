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

/**
 * After MySQL 1114 / disk-full, further snapshot writes only burn pool connections and spam logs.
 * Stays off for the process lifetime; restart after freeing disk/tablespace.
 */
let persistDisabledReason: string | null = null;

function isIsoDateString(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value);
}

/** True when InnoDB/MySQL rejected the write because the table, tablespace, or disk is full. */
export function isDatabaseCapacityError(err: unknown): boolean {
  const text = errorText(err);
  return (
    text.includes('1114') ||
    (text.includes('the table') && text.includes('is full')) ||
    text.includes('disk is full') ||
    text.includes('no space left on device') ||
    text.includes('errcode 28')
  );
}

export function areAssessmentExportSnapshotPersistsDisabled(): boolean {
  return persistDisabledReason != null;
}

export function disableAssessmentExportSnapshotPersists(reason: string): void {
  if (persistDisabledReason != null) return;
  persistDisabledReason = reason;
  log.error(
    `Assessment export snapshot writes disabled for this process (${reason}). Free MySQL disk/tablespace and restart the API.`,
  );
}

/** Test helper — clears the process-wide circuit breaker. */
export function resetAssessmentExportSnapshotPersistGateForTests(): void {
  persistDisabledReason = null;
}

function errorText(err: unknown): string {
  const parts: string[] = [];
  let current: unknown = err;
  for (let i = 0; i < 6 && current; i += 1) {
    if (typeof current === 'object' && current) {
      const record = current as { code?: unknown; message?: unknown; cause?: unknown };
      if (record.code != null) parts.push(String(record.code));
      if (typeof record.message === 'string') parts.push(record.message);
      else if (current instanceof Error) parts.push(current.name, current.message);
      current = record.cause ?? (current instanceof Error ? current.cause : undefined);
      continue;
    }
    parts.push(String(current));
    break;
  }
  return parts.join(' ').toLowerCase();
}

function tripPersistGateIfCapacityError(err: unknown): boolean {
  if (!isDatabaseCapacityError(err)) return false;
  const message = err instanceof Error ? err.message : String(err);
  disableAssessmentExportSnapshotPersists(message);
  return true;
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
  if (persistDisabledReason != null) return;

  try {
    await db.$transaction(
      rows.map((row) =>
        db.bureauReport.update({
          where: { id: row.id },
          data: { assessmentExportSnapshot: row.snapshot as unknown as Prisma.InputJsonValue },
        }),
      ),
    );
  } catch (err) {
    tripPersistGateIfCapacityError(err);
    throw err;
  }
}

/**
 * Computes and stores `assessment_export_snapshot` for reports that predate the column.
 * Call once at process startup (non-blocking). Failed passes retry on next startup.
 */
export function startAssessmentExportSnapshotBackfill(db: PrismaClient): Promise<void> {
  if (complete) return Promise.resolve();
  if (persistDisabledReason != null) return Promise.resolve();
  if (inFlight) return inFlight;

  inFlight = backfillAllMissingSnapshots(db)
    .then(() => {
      complete = true;
    })
    .catch((err: unknown) => {
      tripPersistGateIfCapacityError(err);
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
  if (persistDisabledReason != null) return;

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
    if (persistDisabledReason != null) {
      log.warn(
        `Assessment export snapshot backfill aborted after ${updated}/${pending}: ${persistDisabledReason}`,
      );
      return;
    }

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
