import { Logger } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { extractPanCardName } from './pan-card-name.util';
import { panNsdlVendorServiceNames } from './pan-nsdl-snapshot.util';

const BATCH_SIZE = 200;
const log = new Logger('PanCardNameBackfill');

/**
 * Fills `lead_detail.pan_card_name` from the latest PAN NSDL vendor log for leads
 * that do not have one yet. One-off; not used on the report request path.
 */
export async function backfillPanCardNames(db: PrismaClient): Promise<number> {
  const serviceNames = panNsdlVendorServiceNames();
  let cursorId: bigint | undefined;
  let updated = 0;
  let scanned = 0;

  for (;;) {
    const details = await db.leadDetail.findMany({
      where: {
        panCardName: null,
        ...(cursorId != null ? { id: { gt: cursorId } } : {}),
      },
      orderBy: { id: 'asc' },
      take: BATCH_SIZE,
      select: { id: true, leadId: true, fullName: true },
    });
    if (details.length === 0) break;
    scanned += details.length;

    const logs = await db.vendorApiLog.findMany({
      where: {
        leadId: { in: details.map((row) => row.leadId) },
        serviceName: { in: serviceNames },
      },
      orderBy: [{ respondedAt: 'desc' }, { id: 'desc' }],
      select: { leadId: true, requestPayload: true, responsePayload: true },
    });

    const latestByLead = new Map<string, (typeof logs)[number]>();
    for (const row of logs) {
      if (row.leadId == null) continue;
      const key = row.leadId.toString();
      if (!latestByLead.has(key)) latestByLead.set(key, row);
    }

    const writes = [];
    for (const detail of details) {
      const vendorLog = latestByLead.get(detail.leadId.toString());
      if (!vendorLog) continue;
      const panCardName = extractPanCardName({
        responsePayload: vendorLog.responsePayload,
        requestPayload: vendorLog.requestPayload,
        fallback: detail.fullName,
      });
      if (!panCardName) continue;
      writes.push(
        db.leadDetail.update({
          where: { id: detail.id },
          data: { panCardName },
        }),
      );
    }
    if (writes.length > 0) {
      await db.$transaction(writes);
      updated += writes.length;
    }

    cursorId = details[details.length - 1]!.id;
    log.log(`PAN card name backfill scanned ${scanned}, updated ${updated}`);
    if (details.length < BATCH_SIZE) break;
  }

  return updated;
}
