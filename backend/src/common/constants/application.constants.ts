import { LEAD_STATUS } from './lead.constants';

export const APPLICATION_STATUS = {
  DRAFT: 'DRAFT',
  IN_REVIEW: 'IN_REVIEW',
  /** Penny-drop succeeded but customer vs bank name did not auto-match — credit must decide. */
  UNDER_REVIEW: 'UNDER_REVIEW',
  /**
   * eSign complete and auto-approve gates passed — credit with
   * `applications.approve_auto_approved` promotes to APPROVED.
   */
  AUTO_APPROVED: 'AUTO_APPROVED',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
  KYC_FAILED: 'KYC_FAILED',
  PENNYDROP_FAILED: 'PENNYDROP_FAILED',
  /** Easebuzz accepted the payout; money is not in the beneficiary account yet. */
  DISBURSAL_INPROCESS: 'DISBURSAL_INPROCESS',
  /** Easebuzz reported Reversed, Cancelled, Failure, or Rejected. */
  DISBURSAL_FAILED: 'DISBURSAL_FAILED',
  DISBURSED: 'DISBURSED',
  CANCELLED: 'CANCELLED',
  ACTIVE: 'ACTIVE',
  INTERNAL_ERROR: 'INTERNAL_ERROR'
} as const;

export type ApplicationStatus = (typeof APPLICATION_STATUS)[keyof typeof APPLICATION_STATUS];

/**
 * Customer-journey statuses where a failed post-BRE still rejects the application.
 * Sanctioned and disbursed files are left for credit to decide.
 */
export const POST_BRE_ENFORCEABLE_APPLICATION_STATUSES = new Set<string>([
  APPLICATION_STATUS.DRAFT,
  APPLICATION_STATUS.IN_REVIEW,
  APPLICATION_STATUS.UNDER_REVIEW,
  APPLICATION_STATUS.AUTO_APPROVED,
  APPLICATION_STATUS.PENNYDROP_FAILED,
  APPLICATION_STATUS.INTERNAL_ERROR,
]);

export function isPostBreRejectionEnforceable(params: {
  applicationStatusName: string | null;
  hasLoanAccount: boolean;
  leadStatusName: string;
}): boolean {
  if (params.hasLoanAccount) return false;
  if (
    params.leadStatusName === LEAD_STATUS.REJECTED ||
    params.leadStatusName === LEAD_STATUS.BLACKLISTED
  ) {
    return false;
  }
  if (params.applicationStatusName == null) return true;
  return POST_BRE_ENFORCEABLE_APPLICATION_STATUSES.has(params.applicationStatusName);
}

/**
 * Loan is already on the book — do not pull CIBIL or run production post-BRE again.
 * Dry-run inspector tooling may still evaluate a stored bureau payload.
 */
export const POST_BRE_BLOCKED_AFTER_DISBURSEMENT_STATUSES = new Set<string>([
  APPLICATION_STATUS.DISBURSED,
  APPLICATION_STATUS.ACTIVE,
]);

export function isPostBreCheckBlockedAfterDisbursement(params: {
  applicationStatusName: string | null;
  hasLoanAccount: boolean;
  disbursedAt?: Date | string | null;
}): boolean {
  if (params.hasLoanAccount) return true;
  if (params.disbursedAt) return true;
  if (params.applicationStatusName == null) return false;
  return POST_BRE_BLOCKED_AFTER_DISBURSEMENT_STATUSES.has(params.applicationStatusName);
}

/** `application.kyc_status` (SmallInt). */
export const APPLICATION_KYC_STATUS = {
  NOT_DONE: 0,
  COMPLETED: 1,
  FAILED: 2,
  TECHNICAL_ISSUE: 3,
} as const;

/** IFSC: 4 bank letters + 0 + 6 branch alphanumeric (11 chars). Example: HDFC0001234 */
export const IFSC_CODE_LENGTH = 11;

export const IFSC_CODE_REGEX = /^[A-Z]{4}0[A-Z0-9]{6}$/;

export const IFSC_CODE_PATTERN = `${IFSC_CODE_REGEX.source}`;
