import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { toPersistedHeadMovement, type HeadMovementInspection } from './kyc-head-movement.util';
import {
  evaluateHeadMovementIdentity,
  finalizeHeadMovement,
  KYC_LIVENESS_IDENTITY_MISMATCH_REASON,
  KYC_LIVENESS_IDENTITY_NEED_FRONTAL_REASON,
  KYC_LIVENESS_IDENTITY_SECOND_FACE_REASON,
  type HeadMovementIdentityFrame,
} from './kyc-head-movement-identity.util';

const MAX_FRONTAL = 0.6;

function frame(
  yaw: number | null,
  distance: number | null,
  foregroundFaceCount = 1,
): HeadMovementIdentityFrame {
  return { yaw, distance, foregroundFaceCount };
}

function movement(passed: boolean): HeadMovementInspection {
  return {
    passed,
    score: passed ? 0.8 : 0.1,
    minScoreRequired: 0.35,
    framesAnalyzed: 6,
    framesWithFace: 6,
    yawRange: passed ? 0.4 : 0.05,
    pitchRange: 0,
    rollRangeDeg: 0,
    directions: passed ? ['left', 'right'] : [],
    headTurnLeftDetected: passed,
    headTurnRightDetected: passed,
    headTiltUpDetected: false,
    headTiltDownDetected: false,
    reason: passed ? null : 'We did not detect enough head movement.',
  };
}

describe('evaluateHeadMovementIdentity', () => {
  it('passes when frontal frames match and the turn stays within the looser cap', () => {
    const result = evaluateHeadMovementIdentity({
      maxFrontalDistance: MAX_FRONTAL,
      frames: [
        frame(0, 0.3),
        frame(0.1, 0.35),
        frame(-0.1, 0.4),
        frame(0.2, 0.45),
        frame(0.4, 0.62),
        frame(-0.45, 0.7),
      ],
    });

    assert.equal(result.passed, true);
    assert.equal(result.failure, null);
    assert.equal(result.reason, null);
    assert.equal(result.bestFrontalDistance, 0.3);
    assert.equal(result.framesCompared, 6);
    assert.equal(result.framesMatched, 6);
  });

  it('fails when the frontal face is a different person', () => {
    const result = evaluateHeadMovementIdentity({
      maxFrontalDistance: MAX_FRONTAL,
      frames: [frame(0, 0.85), frame(0.1, 0.9), frame(-0.05, 0.88), frame(0.2, 0.91)],
    });

    assert.equal(result.passed, false);
    assert.equal(result.failure, 'mismatch');
    assert.equal(result.reason, KYC_LIVENESS_IDENTITY_MISMATCH_REASON);
  });

  it('fails when a matching frontal face is followed by someone else turning', () => {
    const result = evaluateHeadMovementIdentity({
      maxFrontalDistance: MAX_FRONTAL,
      frames: [
        frame(0, 0.3),
        frame(0.05, 0.32),
        frame(-0.05, 0.34),
        frame(0.5, 0.92),
      ],
    });

    assert.equal(result.passed, false);
    assert.equal(result.failure, 'mismatch');
    assert.equal(result.reason, KYC_LIVENESS_IDENTITY_MISMATCH_REASON);
    assert.equal(result.bestFrontalDistance, 0.3);
  });

  it('asks the customer to face the camera when there are not enough frontal frames', () => {
    const result = evaluateHeadMovementIdentity({
      maxFrontalDistance: MAX_FRONTAL,
      frames: [frame(0.05, 0.3), frame(0.1, 0.32), frame(0.4, 0.5), frame(-0.5, 0.55)],
    });

    assert.equal(result.passed, false);
    assert.equal(result.failure, 'need-frontal');
    assert.equal(result.reason, KYC_LIVENESS_IDENTITY_NEED_FRONTAL_REASON);
    assert.notEqual(result.reason, KYC_LIVENESS_IDENTITY_MISMATCH_REASON);
  });

  it('fails a second foreground face even when the distances match', () => {
    const result = evaluateHeadMovementIdentity({
      maxFrontalDistance: MAX_FRONTAL,
      frames: [frame(0, 0.3, 2), frame(0.1, 0.3), frame(-0.1, 0.3), frame(0.4, 0.5)],
    });

    assert.equal(result.passed, false);
    assert.equal(result.failure, 'second-face');
    assert.equal(result.reason, KYC_LIVENESS_IDENTITY_SECOND_FACE_REASON);
  });

  it('accepts a turned frame sitting exactly on the profile cap', () => {
    const result = evaluateHeadMovementIdentity({
      maxFrontalDistance: MAX_FRONTAL,
      frames: [frame(0, 0.4), frame(0.1, 0.4), frame(-0.1, 0.4), frame(0.4, 0.75)],
    });

    assert.equal(result.passed, true);
    assert.equal(result.framesMatched, 4);
  });
});

describe('finalizeHeadMovement', () => {
  it('keeps a passing movement when identity was not run', () => {
    const result = finalizeHeadMovement(movement(true), null);

    assert.equal(result.passed, true);
    assert.equal(result.identityMatchPassed, null);
    assert.equal(result.identityFramesCompared, null);
  });

  it('reports the impostor when the clip moved but the face does not match', () => {
    const identity = evaluateHeadMovementIdentity({
      maxFrontalDistance: MAX_FRONTAL,
      frames: [frame(0, 0.9), frame(0.1, 0.9), frame(-0.1, 0.9)],
    });
    const result = finalizeHeadMovement(movement(true), identity);

    assert.equal(result.passed, false);
    assert.equal(result.reason, KYC_LIVENESS_IDENTITY_MISMATCH_REASON);
    assert.equal(result.identityMatchPassed, false);
    assert.equal(result.score, 0.8);

    const persisted = toPersistedHeadMovement(result, 'clip.webm');
    assert.equal(persisted.passed, false);
    assert.equal(persisted.identityMatchPassed, false);
    assert.equal(persisted.reason, KYC_LIVENESS_IDENTITY_MISMATCH_REASON);
    assert.equal(persisted.headMovementScore, 0.8);
  });

  it('keeps the movement reason when the same person did not move enough', () => {
    const identity = evaluateHeadMovementIdentity({
      maxFrontalDistance: MAX_FRONTAL,
      frames: [frame(0, 0.3), frame(0.05, 0.3), frame(-0.05, 0.3)],
    });
    const result = finalizeHeadMovement(movement(false), identity);

    assert.equal(result.passed, false);
    assert.equal(result.identityMatchPassed, true);
    assert.match(result.reason ?? '', /head movement/);
  });
});
