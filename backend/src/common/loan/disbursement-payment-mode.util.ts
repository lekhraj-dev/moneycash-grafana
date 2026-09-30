import type { PrismaClient } from '@prisma/client';
import { SettingKey } from '../constants/setting.constants';

const META = SettingKey.DISBURSEMENT_PAYMENT_MODE;

export const DISBURSEMENT_PAYMENT_MODES = ['IMPS', 'NEFT'] as const;
export type DisbursementPaymentMode = (typeof DISBURSEMENT_PAYMENT_MODES)[number];

export function parseDisbursementPaymentMode(
  raw: string | null | undefined,
): DisbursementPaymentMode | null {
  const normalized = raw?.trim().toUpperCase();
  return (DISBURSEMENT_PAYMENT_MODES as readonly string[]).includes(normalized ?? '')
    ? (normalized as DisbursementPaymentMode)
    : null;
}

/** Active `DISBURSEMENT_PAYMENT_MODE` row, or `null` (missing / inactive / invalid) so the caller can fall back. */
export async function loadDisbursementPaymentMode(
  client: Pick<PrismaClient, 'setting'>,
): Promise<DisbursementPaymentMode | null> {
  const row = await client.setting.findFirst({
    where: { key: META.key, isActive: true },
    select: { value: true },
  });
  return parseDisbursementPaymentMode(row?.value);
}
