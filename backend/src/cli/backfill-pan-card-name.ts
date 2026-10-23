/**
 * One-off backfill of `lead_detail.pan_card_name` from the latest PAN NSDL vendor log.
 * Run after the pan_card_name migration:
 *   npm run pan-card-name:backfill
 */
import '../load-env';
import { Logger } from '@nestjs/common';
import { createPrismaClient } from '../../prisma/prisma-client';
import { backfillPanCardNames } from '../common/vendor/pan-card-name-backfill';

async function main(): Promise<void> {
  const db = createPrismaClient();
  try {
    const updated = await backfillPanCardNames(db);
    Logger.log(`PAN card name backfill complete: ${updated} lead(s) updated.`, 'backfill-pan-card-name');
  } finally {
    await db.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
