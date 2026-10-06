import { Logger } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { highestDpdDaysFromBureauPayload } from './cibil-bureau-rules.parser';

const log = new Logger('HighestDpd');

const BATCH_SIZE = 20;

/** Newest reports first — matches the report tables' default sort. */
const INTERACTIVE_BUDGET_MS = 12_000;
/** Continues through older reports after the list response is sent. */
const BACKGROUND_BUDGET_MS = 180_000;

let background: Promise<void> | null = null;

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
 * Fills `bureau_report.highest_dpd` for rows that predate the column.
 * Returns uuid → days for rows written in this call so a list response can
 * show them before a replica catches up.
 */
export async function backfillMissingHighestDpd(
  db: PrismaClient,
  budgetMs: number,
  order: 'newest' | 'oldest',
): Promise<Map<string, number>> {
  const filled = new Map<string, number>();
  const deadline = Date.now() + budgetMs;

  for (;;) {
    if (Date.now() >= deadline) break;
    const batch = await db.bureauReport.findMany({
      where: { highestDpd: null },
      orderBy: { id: order === 'newest' ? 'desc' : 'asc' },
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
      if (days != null) filled.set(row.uuid, days);
    }
    if (batch.length < BATCH_SIZE) break;
  }

  if (filled.size > 0) {
    log.log(`Stored highest DPD for ${filled.size} bureau report${filled.size === 1 ? '' : 's'}`);
  }
  return filled;
}

/** Short newest-first pass for the open report table, then older rows in the background. */
export async function warmHighestDpd(db: PrismaClient): Promise<Map<string, number>> {
  const filled = await backfillMissingHighestDpd(db, INTERACTIVE_BUDGET_MS, 'newest');
  if (!background) {
    background = backfillMissingHighestDpd(db, BACKGROUND_BUDGET_MS, 'oldest')
      .then(() => undefined)
      .catch((err: unknown) => {
        log.warn(
          `Highest DPD backfill stopped: ${err instanceof Error ? err.message : String(err)}`,
        );
      })
      .finally(() => {
        background = null;
      });
  }
  return filled;
}
