import { Logger } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { highestDpdDaysFromBureauPayload } from './cibil-bureau-rules.parser';

const log = new Logger('HighestDpd');

const BATCH_SIZE = 20;

/** uuid → days written by the in-process backfill (covers replica lag on the next list read). */
const filledByUuid = new Map<string, number>();

let inFlight: Promise<void> | null = null;
let complete = false;

export function backfilledHighestDpdByUuid(): ReadonlyMap<string, number> {
  return filledByUuid;
}

export async function storeHighestDpd(
  db: PrismaClient,
  rows: Array<{ id: bigint; rawPayload: unknown }>,
): Promise<Map<string, number>> {
  const stored = new Map<string, number>();
  if (rows.length === 0) return stored;

  const computed = rows.map((row) => ({
    id: row.id,
    highestDpd: highestDpdDaysFromBureauPayload(row.rawPayload),
  }));

  await db.$transaction(
    computed.map((row) =>
      db.bureauReport.update({
        where: { id: row.id },
        data: { highestDpd: row.highestDpd },
      }),
    ),
  );

  for (const row of computed) stored.set(row.id.toString(), row.highestDpd);
  return stored;
}

/**
 * Computes and stores `highest_dpd` for bureau reports pulled before the column existed.
 * Call once at process startup. After a successful pass, further calls return immediately
 * and do not read `raw_payload` again. A failed pass can be retried only by the next startup.
 */
export function startHighestDpdBackfill(db: PrismaClient): Promise<void> {
  if (complete) return Promise.resolve();
  if (inFlight) return inFlight;

  inFlight = backfillAllMissingHighestDpd(db)
    .then(() => {
      complete = true;
    })
    .catch((err: unknown) => {
      log.warn(
        `Highest DPD backfill stopped: ${err instanceof Error ? err.message : String(err)}`,
      );
    })
    .finally(() => {
      inFlight = null;
    });

  return inFlight;
}

async function backfillAllMissingHighestDpd(db: PrismaClient): Promise<void> {
  const pending = await db.bureauReport.count({ where: { highestDpd: null } });
  if (pending === 0) return;

  log.log(`Backfilling highest DPD for ${pending} previous bureau report${pending === 1 ? '' : 's'}`);

  let updated = 0;
  for (;;) {
    const batch = await db.bureauReport.findMany({
      where: { highestDpd: null },
      orderBy: { id: 'desc' },
      take: BATCH_SIZE,
      select: { id: true, uuid: true, rawPayload: true },
    });
    if (batch.length === 0) break;

    const byId = await storeHighestDpd(
      db,
      batch.map((row) => ({ id: row.id, rawPayload: row.rawPayload })),
    );
    for (const row of batch) {
      const days = byId.get(row.id.toString());
      if (days != null) filledByUuid.set(row.uuid, days);
    }

    updated += batch.length;
    log.log(`Highest DPD backfill ${updated}/${pending}`);
    if (batch.length < BATCH_SIZE) break;
  }

  log.log(`Highest DPD backfill complete: ${updated} previous report${updated === 1 ? '' : 's'}`);
}
