import type { LosApplicationDetails } from '@/lib/api';
import { buildWorkspaceAlertText, isWorkspaceRecordRejected } from '@/lib/workspace-alert';
import { BANK_DETAIL_FAILED_LABEL, isBankDetailFailed, isPennyDropFailedNote } from '@/lib/penny-drop-grant-retry-eligibility';

/** True when payout failed (status is DISBURSAL_FAILED — not a successful DISBURSED read). */
export function isApplicationDisbursalFailed(row: Pick<LosApplicationDetails, 'statusCode'>): boolean {
  return row.statusCode.toUpperCase() === 'DISBURSAL_FAILED';
}

/**
 * Human-readable ops/vendor note for the application status.
 * SCREAMING_SNAKE codes (e.g. ACCOUNT_NOT_DEBITED) become "Account not debited".
 */
export function formatApplicationStatusNote(note: string | null | undefined): string | null {
  const raw = note?.trim();
  if (!raw) return null;
  if (/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(raw)) {
    return raw
      .split('_')
      .map((part, index) => {
        const lower = part.toLowerCase();
        if (index === 0) return lower.charAt(0).toUpperCase() + lower.slice(1);
        return lower;
      })
      .join(' ');
  }
  return raw;
}

export function isApplicationRecordRejected(row: LosApplicationDetails): boolean {
  return (
    isWorkspaceRecordRejected(row.statusCode) ||
    isWorkspaceRecordRejected(row.lead.statusCode, row.lead.rejectionReason?.label) ||
    row.statusCode.toUpperCase() === 'KYC_FAILED' ||
    row.statusCode.toUpperCase() === 'PENNYDROP_FAILED'
  );
}

export function applicationRejectionHeadline(row: LosApplicationDetails): string {
  if (row.lead.statusCode.toUpperCase().includes('REJECT')) return row.lead.statusLabel;
  if (row.statusCode.toUpperCase().includes('REJECT')) return row.statusLabel;
  if (row.statusCode.toUpperCase() === 'KYC_FAILED') return row.kycStatusLabel;
  if (row.statusCode.toUpperCase() === 'PENNYDROP_FAILED') {
    return row.lead.rejectionReason?.label || row.statusLabel || BANK_DETAIL_FAILED_LABEL;
  }
  return 'Rejected';
}

/** Human-readable rejection / failure context for the application workspace banner. */
export function buildApplicationWorkspaceAlertText(row: LosApplicationDetails): string | null {
  if (row.lead.statusCode.toUpperCase().includes('REJECT')) {
    const reasonLabel = row.lead.rejectionReason?.label;
    const identityMessage = row.aadhaarIdentityFailure?.message?.trim();
    return buildWorkspaceAlertText({
      statusCode: row.lead.statusCode,
      rejectionReason: reasonLabel,
      leadStatusNote:
        identityMessage ||
        (reasonLabel && isPennyDropFailedNote(row.lead.leadStatusNote) ? null : row.lead.leadStatusNote),
      bureauFetchedNote: row.lead.bureauFetchedNote,
      panVerified: row.lead.panVerified,
      bureauFetched: row.lead.bureauFetched,
    });
  }

  if (row.statusCode.toUpperCase().includes('REJECT')) {
    return buildWorkspaceAlertText({ statusCode: row.statusCode });
  }

  if (row.statusCode.toUpperCase() === 'KYC_FAILED') {
    return row.aadhaarIdentityFailure?.message?.trim() || row.kycStatusLabel || 'KYC verification failed.';
  }

  if (row.statusCode.toUpperCase() === 'PENNYDROP_FAILED' || isBankDetailFailed(row)) {
    return row.lead.rejectionReason?.label || BANK_DETAIL_FAILED_LABEL;
  }

  if (isApplicationDisbursalFailed(row)) {
    return (
      formatApplicationStatusNote(row.statusNote) ||
      row.statusLabel ||
      'Disbursal failed — the payout did not complete.'
    );
  }

  return null;
}
