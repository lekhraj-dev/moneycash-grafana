import type { LosCheckCibilOutcome, LosCheckCibilResult } from '@/lib/api/check-cibil';

/** Matches backend `REJECTION_REASON.BUREAU_SOFT_PULL_FAILED`. */
export const BUREAU_SOFT_PULL_FAILED = 'BUREAU_SOFT_PULL_FAILED';

/** Matches backend recoverable soft-pull note prefix (including legacy rejects). */
export const BUREAU_SOFT_PULL_NOTE_PREFIX = 'Bureau soft-pull failed';

/**
 * True when this listing row was rejected for a recoverable bureau soft-pull failure.
 * Aligned with backend `isRecoverableBureauSoftPullRejection`.
 */
export function isRecoverableBureauSoftPullRejectionRow(input: {
  leadStatusCode: string;
  rejectionReasonCode?: string | null;
  leadStatusNote?: string | null;
}): boolean {
  if (input.leadStatusCode !== 'REJECTED') return false;
  if (input.rejectionReasonCode === BUREAU_SOFT_PULL_FAILED) return true;
  const note = input.leadStatusNote?.trim() ?? '';
  return note.startsWith(BUREAU_SOFT_PULL_NOTE_PREFIX);
}

export const BULK_RECHECK_CIBIL_CONCURRENCY = 2;

export type BulkRecheckCibilSummary = {
  checked: number;
  passed: number;
  postBreFailed: number;
  bureauFailed: number;
  otherRejected: number;
  errors: Array<{ label: string; message: string }>;
};

function tallyOutcome(summary: BulkRecheckCibilSummary, outcome: LosCheckCibilOutcome): void {
  switch (outcome) {
    case 'fetched_and_passed':
      summary.passed += 1;
      break;
    case 'post_bre_failed':
      summary.postBreFailed += 1;
      break;
    case 'bureau_failed':
    case 'not_configured':
      summary.bureauFailed += 1;
      break;
    default:
      summary.otherRejected += 1;
      break;
  }
}

/** Run check-cibil for many rows with limited concurrency; updates progress as each finishes. */
export async function runBulkRecheckCibil<T>(opts: {
  targets: T[];
  concurrency?: number;
  onProgress: (done: number, total: number) => void;
  check: (item: T) => Promise<LosCheckCibilResult>;
  labelOf: (item: T) => string;
}): Promise<BulkRecheckCibilSummary> {
  const { targets, onProgress, check, labelOf } = opts;
  const concurrency = Math.max(1, Math.min(opts.concurrency ?? BULK_RECHECK_CIBIL_CONCURRENCY, targets.length || 1));
  const summary: BulkRecheckCibilSummary = {
    checked: 0,
    passed: 0,
    postBreFailed: 0,
    bureauFailed: 0,
    otherRejected: 0,
    errors: [],
  };

  if (targets.length === 0) return summary;

  let cursor = 0;
  const worker = async () => {
    while (cursor < targets.length) {
      const item = targets[cursor++];
      try {
        const result = await check(item);
        tallyOutcome(summary, result.outcome);
      } catch (err) {
        summary.errors.push({
          label: labelOf(item),
          message: err instanceof Error ? err.message : 'Failed to recheck CIBIL.',
        });
      }
      summary.checked += 1;
      onProgress(summary.checked, targets.length);
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return summary;
}

export function formatBulkRecheckCibilSummary(summary: BulkRecheckCibilSummary): string {
  const parts: string[] = [];
  if (summary.passed) parts.push(`${summary.passed} passed`);
  if (summary.postBreFailed) parts.push(`${summary.postBreFailed} post-BRE failed`);
  if (summary.bureauFailed) parts.push(`${summary.bureauFailed} bureau failed`);
  if (summary.otherRejected) parts.push(`${summary.otherRejected} rejected`);
  if (summary.errors.length) parts.push(`${summary.errors.length} errored`);
  return parts.length > 0 ? parts.join(', ') : 'no changes';
}
