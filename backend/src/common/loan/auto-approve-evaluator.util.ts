import {
  dateToUtcYmd,
  personNamesMatch,
} from '../kyc/aadhaar-lead-identity-match.util';

export type AutoApproveThresholds = {
  enabled: boolean;
  selfieQualityMin: number;
  aadhaarFaceMatchMin: number;
  activeLivenessMin: number;
  requireNameMatch: boolean;
  requireDobMatch: boolean;
};

export type AutoApproveScoreInput = {
  selfieQualityScore: number | null;
  aadhaarFaceMatchScore: number | null;
  activeLivenessScore: number | null;
};

export type AutoApproveIdentityInput = {
  applicationName: string | null;
  panName: string | null;
  aadhaarName: string | null;
  cibilName: string | null;
  bankName: string | null;
  applicationDobYmd: string | null;
  panDobYmd: string | null;
  aadhaarDobYmd: string | null;
  cibilDobYmd: string | null;
};

export type AutoApproveHardBlock =
  | 'disabled'
  | 'journey_incomplete'
  | 'bank_name_review_pending'
  | 'aadhaar_name_review_pending'
  | 'status_not_eligible';

export type AutoApproveFailure =
  | AutoApproveHardBlock
  | 'selfie_quality'
  | 'aadhaar_face_match'
  | 'active_liveness'
  | 'name_match'
  | 'dob_match'
  | 'name_missing'
  | 'dob_missing';

export type AutoApproveEvaluation = {
  passed: boolean;
  failures: AutoApproveFailure[];
};

function scoreMeetsMin(score: number | null, min: number): boolean {
  return score != null && Number.isFinite(score) && score >= min;
}

function allNamesMatch(names: Array<string | null>): boolean {
  const present = names.map((n) => n?.trim() ?? '').filter(Boolean);
  if (present.length < names.length) return false;
  const anchor = present[0]!;
  return present.every((n) => personNamesMatch(anchor, n));
}

function allDobsMatch(ymds: Array<string | null>): boolean {
  const present = ymds.map((d) => d?.trim() ?? '').filter(Boolean);
  if (present.length < ymds.length) return false;
  const anchor = present[0]!;
  return present.every((d) => d === anchor);
}

/** Pure gate check used after eSign (and in unit tests). */
export function evaluateAutoApproveConditions(params: {
  thresholds: AutoApproveThresholds;
  hardBlock: AutoApproveHardBlock | null;
  scores: AutoApproveScoreInput;
  identity: AutoApproveIdentityInput;
}): AutoApproveEvaluation {
  const failures: AutoApproveFailure[] = [];

  if (params.hardBlock) {
    return { passed: false, failures: [params.hardBlock] };
  }
  if (!params.thresholds.enabled) {
    return { passed: false, failures: ['disabled'] };
  }

  if (!scoreMeetsMin(params.scores.selfieQualityScore, params.thresholds.selfieQualityMin)) {
    failures.push('selfie_quality');
  }
  if (!scoreMeetsMin(params.scores.aadhaarFaceMatchScore, params.thresholds.aadhaarFaceMatchMin)) {
    failures.push('aadhaar_face_match');
  }
  if (!scoreMeetsMin(params.scores.activeLivenessScore, params.thresholds.activeLivenessMin)) {
    failures.push('active_liveness');
  }

  if (params.thresholds.requireNameMatch) {
    const names = [
      params.identity.applicationName,
      params.identity.panName,
      params.identity.aadhaarName,
      params.identity.cibilName,
      params.identity.bankName,
    ];
    if (names.some((n) => !n?.trim())) {
      failures.push('name_missing');
    } else if (!allNamesMatch(names)) {
      failures.push('name_match');
    }
  }

  if (params.thresholds.requireDobMatch) {
    const dobs = [
      params.identity.applicationDobYmd,
      params.identity.panDobYmd,
      params.identity.aadhaarDobYmd,
      params.identity.cibilDobYmd,
    ];
    if (dobs.some((d) => !d?.trim())) {
      failures.push('dob_missing');
    } else if (!allDobsMatch(dobs)) {
      failures.push('dob_match');
    }
  }

  return { passed: failures.length === 0, failures };
}

export function toDobYmd(value: Date | string | null | undefined): string | null {
  if (value == null) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return dateToUtcYmd(value);
  }
  const raw = String(value).trim();
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return null;
  return dateToUtcYmd(parsed);
}

/** Statuses that must not be overwritten by auto-approve evaluation. */
export const AUTO_APPROVE_SKIP_STATUSES = new Set<string>([
  'AUTO_APPROVED',
  'APPROVED',
  'DISBURSED',
  'DISBURSAL_INPROCESS',
  'DISBURSAL_FAILED',
  'REJECTED',
  'CANCELLED',
  'KYC_FAILED',
  'PENNYDROP_FAILED',
  'ACTIVE',
]);
