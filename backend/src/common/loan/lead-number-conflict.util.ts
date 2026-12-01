/**
 * Helpers for `lead.lead_id` (`leadNumber`) unique collisions.
 *
 * Prisma interactive transactions cannot continue after a failed statement, so
 * retries must re-run the whole `$transaction` (not loop `create` on the same `tx`).
 */

export const LEAD_NUMBER_CREATE_ATTEMPTS = 8;

function errorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  if ('code' in error && error.code != null) return String(error.code);
  if ('cause' in error) return errorCode((error as { cause: unknown }).cause);
  return undefined;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object' && 'message' in error) {
    return String((error as { message: unknown }).message ?? '');
  }
  return String(error ?? '');
}

function errorTargets(error: unknown): string[] {
  if (!error || typeof error !== 'object') return [];
  const meta =
    'meta' in error && error.meta && typeof error.meta === 'object'
      ? (error.meta as { target?: unknown })
      : undefined;
  const target = meta?.target;
  if (Array.isArray(target)) return target.map(String);
  if (target != null) return [String(target)];
  if ('cause' in error) return errorTargets((error as { cause: unknown }).cause);
  return [];
}

/** True when the error is a Prisma (or wrapped) unique-constraint violation. */
export function isPrismaUniqueConflict(error: unknown): boolean {
  if (errorCode(error) === 'P2002') return true;
  return /Unique constraint failed/i.test(errorMessage(error));
}

/**
 * True when the unique conflict is on the public journey id
 * (`lead.lead_id` / Prisma `leadNumber` / index `lead_lead_id_key`).
 */
export function isLeadNumberUniqueConflict(error: unknown): boolean {
  if (!isPrismaUniqueConflict(error)) return false;
  const targets = errorTargets(error);
  if (targets.some((t) => /lead_id|leadNumber|lead_lead_id_key/i.test(t))) {
    return true;
  }
  return /lead_lead_id_key|(?:^|[^\w])lead_id(?:[^\w]|$)|leadNumber/i.test(errorMessage(error));
}

/** Re-run `operation` when it fails on a lead-number unique conflict. */
export async function withLeadNumberConflictRetry<T>(
  operation: () => Promise<T>,
  attempts: number = LEAD_NUMBER_CREATE_ATTEMPTS,
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await operation();
    } catch (err) {
      lastError = err;
      if (isLeadNumberUniqueConflict(err) && attempt < attempts - 1) {
        continue;
      }
      throw err;
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error('Failed to allocate a unique lead id.');
}
