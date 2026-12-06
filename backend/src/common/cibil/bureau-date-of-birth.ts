import { Logger } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { dateOfBirthFromBureauPayload } from './cibil-bureau-rules.parser';

const log = new Logger('BureauDateOfBirth');

const BATCH_SIZE = 20;
/** Pause between batches so the backfill never saturates the database. */
const BATCH_PAUSE_MS = 200;

function toIsoDateOnly(d: Date | null): string | null {
  if (!d) return null;
  return d.toISOString().slice(0, 10);
}

/** uuid → ISO `YYYY-MM-DD` or null written by the in-process backfill (covers replica lag on the next list read). */
const filledByUuid = new Map<string, string | null>();

let inFlight: Promise<void> | null = null;
let complete = false;

export function backfilledBureauDateOfBirthByUuid(): ReadonlyMap<string, string | null> {
  return filledByUuid;
}

export async function storeBureauDateOfBirth(
  db: PrismaClient,
  rows: Array<{ id: bigint; rawPayload: unknown }>,
): Promise<Map<string, string | null>> {
  const stored = new Map<string, string | null>();
  if (rows.length === 0) return stored;

  const computed = rows.map((row) => ({
    id: row.id,
    dateOfBirth: dateOfBirthFromBureauPayload(row.rawPayload),
  }));

  await db.$transaction(
    computed.map((row) =>
      db.bureauReport.update({
        where: { id: row.id },
        data: { dateOfBirth: row.dateOfBirth, dateOfBirthResolved: true },
      }),
    ),
  );

  for (const row of computed) stored.set(row.id.toString(), toIsoDateOnly(row.dateOfBirth));
  return stored;
}

/**
 * Computes and stores bureau borrower DOB for reports pulled before the column existed.
 * Call once at process startup. After a successful pass, further calls return immediately
 * and do not read `raw_payload` again. A failed pass can be retried only by the next startup.
 */
export function startBureauDateOfBirthBackfill(db: PrismaClient): Promise<void> {
  if (complete) return Promise.resolve();
  if (inFlight) return inFlight;

  inFlight = backfillAllMissingBureauDateOfBirth(db)
    .then(() => {
      complete = true;
    })
    .catch((err: unknown) => {
      log.warn(
        `Bureau DOB backfill stopped: ${err instanceof Error ? err.message : String(err)}`,
      );
    })
    .finally(() => {
      inFlight = null;
    });

  return inFlight;
}

async function backfillAllMissingBureauDateOfBirth(db: PrismaClient): Promise<void> {
  const pending = await db.bureauReport.count({ where: { dateOfBirthResolved: false } });
  if (pending === 0) return;

  log.log(`Backfilling bureau DOB for ${pending} previous bureau report${pending === 1 ? '' : 's'}`);

  let updated = 0;
  // Two steps per batch, walking down the primary key from where the last batch ended:
  //  1. ids only — a primary-key range scan that never reads `raw_payload`;
  //  2. `raw_payload` for just those ids.
  // The old single query had no cursor and selected `raw_payload` while filtering on
  // the unindexed flag, so every batch re-read all rows already resolved, payloads
  // included (8+ minutes per batch in production). No index or migration is needed.
  let beforeId: bigint | null = null;
  for (;;) {
    const ids: Array<{ id: bigint }> = await db.bureauReport.findMany({
      where: {
        dateOfBirthResolved: false,
        ...(beforeId != null ? { id: { lt: beforeId } } : {}),
      },
      orderBy: { id: 'desc' },
      take: BATCH_SIZE,
      select: { id: true },
    });
    if (ids.length === 0) break;
    beforeId = ids[ids.length - 1]!.id;

    const batch: Array<{ id: bigint; uuid: string; rawPayload: unknown }> =
      await db.bureauReport.findMany({
        where: { id: { in: ids.map((row) => row.id) }, dateOfBirthResolved: false },
        select: { id: true, uuid: true, rawPayload: true },
      });
    if (batch.length === 0) {
      if (ids.length < BATCH_SIZE) break;
      continue;
    }

    const byId = await storeBureauDateOfBirth(
      db,
      batch.map((row) => ({ id: row.id, rawPayload: row.rawPayload })),
    );
    for (const row of batch) {
      filledByUuid.set(row.uuid, byId.get(row.id.toString()) ?? null);
    }

    updated += batch.length;
    log.log(`Bureau DOB backfill ${updated}/${pending}`);
    if (ids.length < BATCH_SIZE) break;
    await new Promise((resolve) => setTimeout(resolve, BATCH_PAUSE_MS));
  }

  log.log(`Bureau DOB backfill complete: ${updated} previous report${updated === 1 ? '' : 's'}`);
}