import type { HeadMovementInspection } from './kyc-head-movement.util';
import { isKycFaceMatchDisabled, KYC_FACE_MATCH_MAX_DISTANCE } from './kyc-face-match.util';
import { isKycMlAvailable, isNonProductionNodeEnv } from './kyc-ml-runtime';

/**
 * Binds a head-movement clip to the stored selfie.
 *
 * Face-api descriptors are reliable face-on and drift as the head turns, so near-frontal
 * frames use the Aadhaar match cutoff and off-angle frames use a looser cap. A second person
 * who only turns, or who flashes the real face and then turns, fails one of those two checks.
 */

/** |yaw| at or below this (nose offset / interocular distance) counts as near-frontal. */
export const KYC_LIVENESS_IDENTITY_MAX_FRONTAL_YAW = 0.25;

/** Near-frontal frames required before the clip can be accepted as the same person. */
export const KYC_LIVENESS_IDENTITY_MIN_FRONTAL_FRAMES = 3;

/** Share of near-frontal frames that must fall within the Aadhaar face-match cutoff. */
export const KYC_LIVENESS_IDENTITY_MIN_FRONTAL_MATCH_RATIO = 0.8;

/**
 * Euclidean descriptor distance allowed on a turned frame. Wider than the frontal cutoff
 * because a genuine profile drifts, and tighter than a different person's typical distance.
 */
export const KYC_LIVENESS_IDENTITY_MAX_PROFILE_DISTANCE = 0.75;

export const KYC_LIVENESS_IDENTITY_MISMATCH_REASON =
  'The person in this recording does not match your selfie. The same person must complete the head-movement check.';

export const KYC_LIVENESS_IDENTITY_NEED_FRONTAL_REASON =
  'Start facing the camera, then slowly turn your head.';

export const KYC_LIVENESS_IDENTITY_SECOND_FACE_REASON =
  'More than one person is in the recording. Only you should be in frame.';

export const KYC_LIVENESS_IDENTITY_UNAVAILABLE_REASON =
  'We could not compare this recording to your selfie. Please record again.';

export const KYC_LIVENESS_IDENTITY_VIDEO_UNREADABLE_REASON =
  'We could not read the head-movement recording. Please record again.';

export type HeadMovementIdentityFailure =
  | 'second-face'
  | 'mismatch'
  | 'need-frontal'
  | 'unavailable';

export type HeadMovementIdentityFrame = {
  /** Null when this frame had no measurable pose. */
  yaw: number | null;
  /** Euclidean distance to the selfie descriptor. Null when this frame had no descriptor. */
  distance: number | null;
  foregroundFaceCount: number;
};

export type HeadMovementIdentityInspection = {
  passed: boolean;
  failure: HeadMovementIdentityFailure | null;
  reason: string | null;
  /** Smallest distance among near-frontal frames, or null when none were comparable. */
  bestFrontalDistance: number | null;
  framesCompared: number;
  framesMatched: number;
};

/** Fields stored on the `activeLiveness` block. Null when the gate was not run. */
export type HeadMovementIdentityPersist = {
  identityMatchPassed: boolean | null;
  identityBestFrontalDistance: number | null;
  identityFramesCompared: number | null;
  identityFramesMatched: number | null;
};

export type ScoredHeadMovement = HeadMovementInspection & HeadMovementIdentityPersist;

/**
 * Same skip as Aadhaar face match: the gate is off, or TensorFlow is missing outside production.
 * In production with models loaded, a clip that cannot be compared fails closed.
 */
export function isLivenessIdentityGateSkipped(): boolean {
  return isKycFaceMatchDisabled() || (!isKycMlAvailable() && isNonProductionNodeEnv());
}

export function livenessIdentityUnavailable(
  reason = KYC_LIVENESS_IDENTITY_UNAVAILABLE_REASON,
): HeadMovementIdentityInspection {
  return {
    passed: false,
    failure: 'unavailable',
    reason,
    bestFrontalDistance: null,
    framesCompared: 0,
    framesMatched: 0,
  };
}

function finiteOrNull(value: number | null): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function ratioAtLeast(matched: number, total: number, ratio: number): boolean {
  if (total <= 0) return false;
  return matched / total >= ratio - 1e-9;
}

export function evaluateHeadMovementIdentity(params: {
  frames: HeadMovementIdentityFrame[];
  /** Defaults to the Aadhaar face-match cutoff. */
  maxFrontalDistance?: number;
}): HeadMovementIdentityInspection {
  const maxFrontalDistance = params.maxFrontalDistance ?? KYC_FACE_MATCH_MAX_DISTANCE;
  // A raised frontal cutoff must not make a turned frame stricter than a face-on one.
  const profileDistance = Math.max(KYC_LIVENESS_IDENTITY_MAX_PROFILE_DISTANCE, maxFrontalDistance);

  const comparable = params.frames.flatMap((frame) => {
    const distance = finiteOrNull(frame.distance);
    if (distance == null) return [];
    const yaw = finiteOrNull(frame.yaw);
    const frontal = yaw != null && Math.abs(yaw) <= KYC_LIVENESS_IDENTITY_MAX_FRONTAL_YAW;
    return [{ distance, frontal }];
  });

  const frontal = comparable.filter((frame) => frame.frontal);
  const offAngle = comparable.filter((frame) => !frame.frontal);
  const bestFrontalDistance = frontal.length
    ? Math.min(...frontal.map((frame) => frame.distance))
    : null;
  const framesCompared = comparable.length;
  const framesMatched = comparable.filter((frame) =>
    frame.distance <= (frame.frontal ? maxFrontalDistance : profileDistance),
  ).length;

  const counts = { bestFrontalDistance, framesCompared, framesMatched };

  if (params.frames.some((frame) => frame.foregroundFaceCount > 1)) {
    return {
      ...counts,
      passed: false,
      failure: 'second-face',
      reason: KYC_LIVENESS_IDENTITY_SECOND_FACE_REASON,
    };
  }

  if (frontal.length < KYC_LIVENESS_IDENTITY_MIN_FRONTAL_FRAMES) {
    return {
      ...counts,
      passed: false,
      failure: 'need-frontal',
      reason: KYC_LIVENESS_IDENTITY_NEED_FRONTAL_REASON,
    };
  }

  const frontalMatched = frontal.filter((frame) => frame.distance <= maxFrontalDistance).length;
  if (!ratioAtLeast(frontalMatched, frontal.length, KYC_LIVENESS_IDENTITY_MIN_FRONTAL_MATCH_RATIO)) {
    return {
      ...counts,
      passed: false,
      failure: 'mismatch',
      reason: KYC_LIVENESS_IDENTITY_MISMATCH_REASON,
    };
  }

  if (offAngle.some((frame) => frame.distance > profileDistance)) {
    return {
      ...counts,
      passed: false,
      failure: 'mismatch',
      reason: KYC_LIVENESS_IDENTITY_MISMATCH_REASON,
    };
  }

  return {
    ...counts,
    passed: true,
    failure: null,
    reason: null,
  };
}

const EMPTY_IDENTITY_PERSIST: HeadMovementIdentityPersist = {
  identityMatchPassed: null,
  identityBestFrontalDistance: null,
  identityFramesCompared: null,
  identityFramesMatched: null,
};

/**
 * Movement and identity both have to pass. A clear impostor or a second face wins the
 * customer-facing reason; otherwise a movement failure is reported first.
 */
export function finalizeHeadMovement(
  movement: HeadMovementInspection,
  identity: HeadMovementIdentityInspection | null,
): ScoredHeadMovement {
  if (!identity) {
    return { ...movement, ...EMPTY_IDENTITY_PERSIST };
  }

  const identityFields: HeadMovementIdentityPersist = {
    identityMatchPassed: identity.passed,
    identityBestFrontalDistance: identity.bestFrontalDistance,
    identityFramesCompared: identity.framesCompared,
    identityFramesMatched: identity.framesMatched,
  };

  const fraud =
    identity.failure === 'mismatch' ||
    identity.failure === 'second-face' ||
    identity.failure === 'unavailable';

  if (fraud) {
    return {
      ...movement,
      ...identityFields,
      passed: false,
      reason: identity.reason,
    };
  }

  if (!movement.passed) {
    return { ...movement, ...identityFields, passed: false };
  }

  if (!identity.passed) {
    return {
      ...movement,
      ...identityFields,
      passed: false,
      reason: identity.reason,
    };
  }

  return {
    ...movement,
    ...identityFields,
    passed: true,
    reason: null,
  };
}
