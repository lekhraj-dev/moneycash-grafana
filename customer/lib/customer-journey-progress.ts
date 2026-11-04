import { isBankVerificationRetryExhausted, type CustomerSessionResponse } from '@/lib/api/customer-session';
import { isLoanDocumentsJourneyComplete } from '@/lib/loan-documents-journey';

/**
 * Customer portal journey progress steps (dashboard / account Overview).
 * Order matches `customer-journey-guard` + session flags, with Mobile as the auth gate
 * and Sanction OTP after references (`loanDocumentsAccepted` / acceptedAt).
 *
 * After eSign, post-decision stages are appended:
 * - Auto path: Auto Approved → Approved → Disbursed
 * - Review path: Review → Approved → Disbursed
 *
 * Aligned with LOS `APPLICATION_JOURNEY_STAGES` (customer-facing labels).
 */
export const CUSTOMER_JOURNEY_BASE_STEPS = [
  { key: 'mobile', label: 'Mobile verified', shortLabel: 'Mobile' },
  { key: 'details', label: 'Details', shortLabel: 'Details' },
  { key: 'loan', label: 'Loan selection', shortLabel: 'Loan' },
  { key: 'email', label: 'Email verification', shortLabel: 'Email' },
  { key: 'letter', label: 'Sanction letter review', shortLabel: 'Letter' },
  { key: 'digilockerKyc', label: 'DigiLocker KYC', shortLabel: 'Aadhaar' },
  { key: 'livenessKyc', label: 'Liveness KYC', shortLabel: 'Liveness' },
  { key: 'bank', label: 'Bank details', shortLabel: 'Bank' },
  { key: 'references', label: 'References', shortLabel: 'Refs' },
  { key: 'esign', label: 'eSign', shortLabel: 'eSign' },
] as const;

export const CUSTOMER_JOURNEY_POST_ESIGN_AUTO_STEPS = [
  { key: 'autoApproved', label: 'Auto Approved', shortLabel: 'Auto' },
  { key: 'approved', label: 'Approved', shortLabel: 'Approved' },
  { key: 'disbursed', label: 'Disbursed', shortLabel: 'Disbursed' },
] as const;

export const CUSTOMER_JOURNEY_POST_ESIGN_REVIEW_STEPS = [
  { key: 'review', label: 'Review', shortLabel: 'Review' },
  { key: 'approved', label: 'Approved', shortLabel: 'Approved' },
  { key: 'disbursed', label: 'Disbursed', shortLabel: 'Disbursed' },
] as const;

/** Pre-eSign list (Mobile → eSign). Prefer `resolveCustomerJourneyProgressSteps` for the full bar. */
export const CUSTOMER_JOURNEY_PROGRESS_STEPS = CUSTOMER_JOURNEY_BASE_STEPS;

export type CustomerJourneyProgressStepKey =
  | (typeof CUSTOMER_JOURNEY_BASE_STEPS)[number]['key']
  | 'autoApproved'
  | 'review'
  | 'approved'
  | 'disbursed';

export type CustomerJourneyStepState = 'done' | 'current' | 'todo' | 'failed';

export type CustomerJourneyProgressStep = {
  key: CustomerJourneyProgressStepKey;
  label: string;
  shortLabel: string;
  state: CustomerJourneyStepState;
};

export type CustomerJourneyProgress = {
  steps: CustomerJourneyProgressStep[];
  nextLabel: string;
  completed: number;
  total: number;
  percent: number;
};

type StepDef = { key: CustomerJourneyProgressStepKey; label: string; shortLabel: string };

const POST_APPROVAL_STATUSES = new Set([
  'APPROVED',
  'DISBURSAL_INPROCESS',
  'DISBURSAL_FAILED',
  'DISBURSED',
]);

/**
 * DigiLocker Aadhaar (and selfie when already captured) for the customer progress-dot.
 */
export function isCustomerDigilockerKycStepDone(
  session: CustomerSessionResponse | null | undefined,
): boolean {
  if (!session || session.authenticated !== true) return false;
  if (session.journey.kycCompleted === true) return true;
  return Boolean(session.kycFaceProgress?.digilockerAadhaarCaptured);
}

/**
 * Liveness KYC progress-dot is done when the face pipeline has passed
 * (selfie quality + Aadhaar match + active liveness).
 */
export function isCustomerLivenessKycStepDone(
  session: CustomerSessionResponse | null | undefined,
): boolean {
  if (!session || session.authenticated !== true) return false;
  if (session.journey.kycCompleted === true) return true;
  const kyc = session.kycFaceProgress;
  return Boolean(kyc?.livenessPassed && kyc.selfieCaptured);
}

/**
 * Full KYC is done when both DigiLocker + selfie/liveness are complete.
 */
export function isCustomerKycJourneyStepDone(
  session: CustomerSessionResponse | null | undefined,
): boolean {
  if (!session || session.authenticated !== true) return false;
  return session.journey.kycCompleted === true;
}

function journeyMeta(session: CustomerSessionResponse | null | undefined) {
  const authed = Boolean(session && session.authenticated === true);
  const j = authed && session && session.authenticated ? session.journey : null;
  const status = (j?.applicationStatus ?? '').toUpperCase();
  const isAutoApproved = Boolean(j?.isAutoApproved) || status === 'AUTO_APPROVED';
  const applicationApproved = Boolean(j?.applicationApproved) || POST_APPROVAL_STATUSES.has(status);
  const disbursed = Boolean(j?.disbursed) || status === 'DISBURSED';
  return {
    authed,
    j,
    emailVerified: Boolean(
      authed && session && session.authenticated && session.lead?.emailVerified,
    ),
    esignDone: Boolean(j?.loanDocumentsAccepted),
    isAutoApproved,
    applicationApproved,
    disbursed,
    status,
  };
}

/** Post-eSign stages only after OTP acceptance; path follows auto vs review. */
export function resolveCustomerJourneyProgressSteps(
  session: CustomerSessionResponse | null | undefined,
): readonly StepDef[] {
  const { esignDone, isAutoApproved } = journeyMeta(session);
  const base: StepDef[] = [...CUSTOMER_JOURNEY_BASE_STEPS];
  if (!esignDone) return base;
  if (isAutoApproved) return [...base, ...CUSTOMER_JOURNEY_POST_ESIGN_AUTO_STEPS];
  return [...base, ...CUSTOMER_JOURNEY_POST_ESIGN_REVIEW_STEPS];
}

function completionFlags(
  session: CustomerSessionResponse | null | undefined,
): Partial<Record<CustomerJourneyProgressStepKey, boolean>> {
  const { authed, j, emailVerified, esignDone, isAutoApproved, applicationApproved, disbursed, status } =
    journeyMeta(session);

  return {
    mobile: authed,
    details: Boolean(j?.detailsCompleted),
    loan: Boolean(j?.loanSelectionCompleted),
    email: emailVerified,
    letter: isLoanDocumentsJourneyComplete(session),
    digilockerKyc: isCustomerDigilockerKycStepDone(session),
    livenessKyc: isCustomerLivenessKycStepDone(session),
    bank: Boolean(
      (j?.bankDetailsCompleted && !j?.bankNameReviewPending) ||
        (authed && isBankVerificationRetryExhausted(session)),
    ),
    references: Boolean(j?.referencesCompleted),
    esign: esignDone,
    // Auto Approved step: done once the case entered AUTO_APPROVED (flag retained after promote).
    autoApproved: isAutoApproved || status === 'AUTO_APPROVED',
    // Review step: done once credit has approved (or later).
    review: applicationApproved,
    approved: applicationApproved,
    disbursed,
  };
}

/** Builds done/current/todo steps + next-label for the account Overview journey card. */
export function buildCustomerJourneyProgress(
  session: CustomerSessionResponse | null | undefined,
): CustomerJourneyProgress {
  const stepDefs = resolveCustomerJourneyProgressSteps(session);
  const total = stepDefs.length;
  const flags = completionFlags(session);
  const nameReviewFailed = Boolean(
    session && session.authenticated === true && session.journey.bankNameReviewPending,
  );

  let foundCurrent = false;
  let completed = 0;
  const steps: CustomerJourneyProgressStep[] = stepDefs.map((s) => {
    if (s.key === 'bank' && nameReviewFailed) {
      return { ...s, state: 'failed' as const };
    }
    if (flags[s.key]) {
      completed += 1;
      return { ...s, state: 'done' as const };
    }
    if (!foundCurrent) {
      foundCurrent = true;
      return { ...s, state: 'current' as const };
    }
    return { ...s, state: 'todo' as const };
  });

  const next = steps.find((s) => s.state === 'current');
  const percent = Math.round((completed / total) * 100);

  return {
    steps,
    nextLabel: next ? next.label : 'All steps complete',
    completed,
    total,
    percent,
  };
}
