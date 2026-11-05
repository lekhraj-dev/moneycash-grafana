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

export type AutoApproveMetricStatus = 'passed' | 'failed' | 'skipped';

/** One auto-approve parameter, with the observed value and the requirement. */
export type AutoApproveMetricCheck = {
  key: string;
  label: string;
  status: AutoApproveMetricStatus;
  actual: string | null;
  required: string | null;
  detail: string | null;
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

function formatUnitScore(score: number): string {
  return `${(score * 100).toFixed(1)}%`;
}

function scoreActual(score: number | null): string {
  if (score == null || !Number.isFinite(score)) return 'Not captured';
  return formatUnitScore(score);
}

function scoreCheck(
  key: string,
  label: string,
  score: number | null,
  min: number,
): AutoApproveMetricCheck {
  return {
    key,
    label,
    status: scoreMeetsMin(score, min) ? 'passed' : 'failed',
    actual: scoreActual(score),
    required: `≥ ${formatUnitScore(min)}`,
    detail: null,
  };
}

function textCheck(params: {
  key: string;
  label: string;
  value: string | null;
  required: boolean;
  anchor: string | null;
  isAnchor: boolean;
  matches: (anchor: string, value: string) => boolean;
  matchRequiredLabel: string;
}): AutoApproveMetricCheck {
  const value = params.value?.trim() || null;
  const anchor = params.anchor?.trim() || null;
  const matched = Boolean(value && anchor && params.matches(anchor, value));
  const rows = {
    skipped: {
      status: 'skipped' as const,
      actual: value ?? 'Not captured',
      required: 'Not required',
      detail: null,
    },
    missing: {
      status: 'failed' as const,
      actual: 'Missing',
      required: params.isAnchor ? 'Present' : params.matchRequiredLabel,
      detail: null,
    },
    present: {
      status: 'passed' as const,
      actual: value ?? '',
      required: 'Present',
      detail: null,
    },
    uncomparable: {
      status: 'failed' as const,
      actual: value ?? '',
      required: params.matchRequiredLabel,
      detail: 'Application value is missing, so this source cannot be compared.',
    },
    matched: {
      status: 'passed' as const,
      actual: value ?? '',
      required: params.matchRequiredLabel,
      detail: null,
    },
    mismatch: {
      status: 'failed' as const,
      actual: value ?? '',
      required: params.matchRequiredLabel,
      detail: 'Does not match the application value.',
    },
  };
  const outcome =
    (
      [
        ['skipped', !params.required],
        ['missing', value == null],
        ['present', params.isAnchor],
        ['uncomparable', anchor == null],
        ['matched', matched],
      ] as const
    ).find(([, active]) => active)?.[0] ?? 'mismatch';

  return { key: params.key, label: params.label, ...rows[outcome] };
}

/**
 * Every auto-approve parameter, including ones a hard block would skip during apply.
 * Name and DOB rows follow the same anchor rules as `evaluateAutoApproveConditions`.
 */
export function buildAutoApproveMetricChecks(params: {
  thresholds: AutoApproveThresholds;
  journeyComplete: boolean;
  journeyGaps: string[];
  bankNameReviewPending: boolean;
  aadhaarNameReviewPending: boolean;
  scores: AutoApproveScoreInput;
  identity: AutoApproveIdentityInput;
}): AutoApproveMetricCheck[] {
  const applicationName = params.identity.applicationName?.trim() || null;
  const applicationDob = params.identity.applicationDobYmd?.trim() || null;

  const names: Array<{ key: string; label: string; value: string | null; isAnchor: boolean }> = [
    { key: 'application_name', label: 'Application name', value: params.identity.applicationName, isAnchor: true },
    { key: 'pan_name', label: 'PAN name', value: params.identity.panName, isAnchor: false },
    { key: 'aadhaar_name', label: 'Aadhaar name', value: params.identity.aadhaarName, isAnchor: false },
    { key: 'cibil_name', label: 'CIBIL name', value: params.identity.cibilName, isAnchor: false },
    { key: 'bank_name', label: 'Bank name', value: params.identity.bankName, isAnchor: false },
  ];
  const dobs: Array<{ key: string; label: string; value: string | null; isAnchor: boolean }> = [
    { key: 'application_dob', label: 'Application date of birth', value: params.identity.applicationDobYmd, isAnchor: true },
    { key: 'pan_dob', label: 'PAN date of birth', value: params.identity.panDobYmd, isAnchor: false },
    { key: 'aadhaar_dob', label: 'Aadhaar date of birth', value: params.identity.aadhaarDobYmd, isAnchor: false },
    { key: 'cibil_dob', label: 'CIBIL date of birth', value: params.identity.cibilDobYmd, isAnchor: false },
  ];

  return [
    {
      key: 'enabled',
      label: 'Auto-approve enabled',
      status: params.thresholds.enabled ? 'passed' : 'failed',
      actual: params.thresholds.enabled ? 'On' : 'Off',
      required: 'On',
      detail: null,
    },
    {
      key: 'journey_complete',
      label: 'Customer journey',
      status: params.journeyComplete ? 'passed' : 'failed',
      actual: params.journeyComplete ? 'Complete' : 'Incomplete',
      required: 'Complete',
      detail: params.journeyGaps.length > 0 ? `Missing: ${params.journeyGaps.join(', ')}` : null,
    },
    {
      key: 'bank_name_review',
      label: 'Bank name review',
      status: params.bankNameReviewPending ? 'failed' : 'passed',
      actual: params.bankNameReviewPending ? 'Pending' : 'Clear',
      required: 'Clear',
      detail: params.bankNameReviewPending
        ? 'Bank name did not auto-match and is waiting for credit.'
        : null,
    },
    {
      key: 'aadhaar_name_review',
      label: 'Aadhaar name review',
      status: params.aadhaarNameReviewPending ? 'failed' : 'passed',
      actual: params.aadhaarNameReviewPending ? 'Pending' : 'Clear',
      required: 'Clear',
      detail: params.aadhaarNameReviewPending
        ? 'Aadhaar name does not match the application and is waiting for credit.'
        : null,
    },
    scoreCheck(
      'selfie_quality',
      'Selfie quality',
      params.scores.selfieQualityScore,
      params.thresholds.selfieQualityMin,
    ),
    scoreCheck(
      'aadhaar_face_match',
      'Aadhaar face match',
      params.scores.aadhaarFaceMatchScore,
      params.thresholds.aadhaarFaceMatchMin,
    ),
    scoreCheck(
      'active_liveness',
      'Active liveness',
      params.scores.activeLivenessScore,
      params.thresholds.activeLivenessMin,
    ),
    ...names.map((row) =>
      textCheck({
        key: row.key,
        label: row.label,
        value: row.value,
        required: params.thresholds.requireNameMatch,
        anchor: applicationName,
        isAnchor: row.isAnchor,
        matches: personNamesMatch,
        matchRequiredLabel: 'Matches application name',
      }),
    ),
    ...dobs.map((row) =>
      textCheck({
        key: row.key,
        label: row.label,
        value: row.value,
        required: params.thresholds.requireDobMatch,
        anchor: applicationDob,
        isAnchor: row.isAnchor,
        matches: (anchor, value) => anchor === value,
        matchRequiredLabel: 'Matches application date of birth',
      }),
    ),
  ];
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
