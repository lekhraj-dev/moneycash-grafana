import type { PrismaClient } from '@prisma/client';
import { SettingKey } from '../constants/setting.constants';

/** Capped credit limits are offered in whole ₹500 steps, rounded down. */
export const CREDIT_LIMIT_ROUND_DOWN_INR = 500;

// #region agent log
function agentDebugLog(hypothesisId: string, location: string, message: string, data: Record<string, unknown>): void {
  const payload = { sessionId: '5ed938', hypothesisId, location, message, data, timestamp: Date.now() };
  const line = `${JSON.stringify(payload)}\n`;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('fs') as typeof import('fs');
    const paths = [
      '/Users/saurabhagarwal/Projects/moneyCash/.cursor/debug-5ed938.log',
      '/workspace/.cursor/debug-5ed938.log',
      '/workspace/backend/debug-5ed938.log',
    ];
    for (const path of paths) {
      try {
        fs.mkdirSync(require('path').dirname(path), { recursive: true });
        fs.appendFileSync(path, line);
      } catch {
        /* path not mounted in this process */
      }
    }
  } catch {
    /* ignore */
  }
  const body = JSON.stringify(payload);
  for (const url of [
    'http://127.0.0.1:7466/ingest/138be94e-acae-485f-874b-e3471013cfc1',
    'http://host.docker.internal:7466/ingest/138be94e-acae-485f-874b-e3471013cfc1',
  ]) {
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Debug-Session-Id': '5ed938' },
      body,
    }).catch(() => {});
  }
}
// #endregion

export function averageUnsecuredExposureInr(
  lines: ReadonlyArray<{ exposureInr: number }>,
): number | null {
  if (lines.length === 0) return null;
  const sum = lines.reduce((total, line) => total + line.exposureInr, 0);
  return Math.floor(sum / lines.length);
}

export function roundDownToNearestInr(amountInr: number, stepInr = CREDIT_LIMIT_ROUND_DOWN_INR): number {
  if (stepInr <= 1) return Math.floor(amountInr);
  return Math.floor(amountInr / stepInr) * stepInr;
}

export type AverageUnsecuredCapOutcome =
  | { kind: 'offer'; amountInr: number; averageInr: number | null; capped: boolean }
  | { kind: 'no_offer'; averageInr: number; minLoanAmountInr: number };

/**
 * After the tier amount is clamped to product min/max: if the cap setting is on and the
 * assigned amount is above the average unsecured exposure, offer that average rounded
 * down to the nearest ₹500. No offer when the average, or that rounded amount, is below
 * the product minimum.
 */
export function applyAverageUnsecuredCap(input: {
  enabled: boolean;
  assignedInr: number;
  lines: ReadonlyArray<{ exposureInr: number }>;
  minLoanAmountInr: number;
}): AverageUnsecuredCapOutcome {
  const averageInr = averageUnsecuredExposureInr(input.lines);
  const roundedAverageInr = averageInr == null ? null : roundDownToNearestInr(averageInr);
  // #region agent log
  agentDebugLog('A', 'credit-limit-average-cap.ts:apply', 'cap inputs', {
    enabled: input.enabled,
    assignedInr: input.assignedInr,
    averageInr,
    roundedAverageInr,
    lineCount: input.lines.length,
    minLoanAmountInr: input.minLoanAmountInr,
    skippedBecauseAssignedNotAboveAverage:
      averageInr != null && input.assignedInr <= averageInr,
  });
  // #endregion
  if (!input.enabled || averageInr == null || input.assignedInr <= averageInr) {
    return { kind: 'offer', amountInr: input.assignedInr, averageInr, capped: false };
  }
  if (averageInr < input.minLoanAmountInr) {
    return { kind: 'no_offer', averageInr, minLoanAmountInr: input.minLoanAmountInr };
  }
  const amountInr = roundDownToNearestInr(averageInr);
  if (amountInr < input.minLoanAmountInr) {
    return { kind: 'no_offer', averageInr, minLoanAmountInr: input.minLoanAmountInr };
  }
  return { kind: 'offer', amountInr, averageInr, capped: true };
}

function parseEnabled(raw: string): boolean {
  const value = raw.trim().toLowerCase();
  return value === '1' || value === 'true' || value === 'yes' || value === 'on';
}

/** Active row with a truthy value. Missing or inactive row leaves the cap off. */
export async function loadCapAtAvgUnsecuredLoanEnabled(db: PrismaClient): Promise<boolean> {
  const row = await db.setting.findFirst({
    where: { key: SettingKey.CAP_AT_AVG_UNSECURED_LOAN.key, isActive: true },
    select: { value: true },
  });
  if (!row?.value) return false;
  return parseEnabled(row.value);
}
