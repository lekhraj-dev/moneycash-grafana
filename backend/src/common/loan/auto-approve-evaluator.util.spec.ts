import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  evaluateAutoApproveConditions,
  toDobYmd,
  type AutoApproveIdentityInput,
  type AutoApproveScoreInput,
  type AutoApproveThresholds,
} from './auto-approve-evaluator.util';

const thresholds: AutoApproveThresholds = {
  enabled: true,
  selfieQualityMin: 0.7,
  aadhaarFaceMatchMin: 0.6,
  activeLivenessMin: 0.95,
  requireNameMatch: true,
  requireDobMatch: true,
};

const passingScores: AutoApproveScoreInput = {
  selfieQualityScore: 0.8,
  aadhaarFaceMatchScore: 0.7,
  activeLivenessScore: 0.96,
};

const passingIdentity: AutoApproveIdentityInput = {
  applicationName: 'Ram Kumar Sharma',
  panName: 'SHARMA RAM KUMAR',
  aadhaarName: 'Ram Kumar Sharma',
  cibilName: 'Ram Kumar Sharma',
  bankName: 'RAM KUMAR SHARMA',
  applicationDobYmd: '1990-05-15',
  panDobYmd: '1990-05-15',
  aadhaarDobYmd: '1990-05-15',
  cibilDobYmd: '1990-05-15',
};

describe('evaluateAutoApproveConditions', () => {
  it('passes when all gates succeed', () => {
    const result = evaluateAutoApproveConditions({
      thresholds,
      hardBlock: null,
      scores: passingScores,
      identity: passingIdentity,
    });
    assert.equal(result.passed, true);
    assert.deepEqual(result.failures, []);
  });

  it('fails when disabled', () => {
    const result = evaluateAutoApproveConditions({
      thresholds: { ...thresholds, enabled: false },
      hardBlock: null,
      scores: passingScores,
      identity: passingIdentity,
    });
    assert.equal(result.passed, false);
    assert.deepEqual(result.failures, ['disabled']);
  });

  it('returns hard block without evaluating scores', () => {
    const result = evaluateAutoApproveConditions({
      thresholds,
      hardBlock: 'bank_name_review_pending',
      scores: { selfieQualityScore: 0, aadhaarFaceMatchScore: 0, activeLivenessScore: 0 },
      identity: passingIdentity,
    });
    assert.equal(result.passed, false);
    assert.deepEqual(result.failures, ['bank_name_review_pending']);
  });

  it('fails selfie quality below threshold', () => {
    const result = evaluateAutoApproveConditions({
      thresholds,
      hardBlock: null,
      scores: { ...passingScores, selfieQualityScore: 0.69 },
      identity: passingIdentity,
    });
    assert.equal(result.passed, false);
    assert.ok(result.failures.includes('selfie_quality'));
  });

  it('fails face match below threshold', () => {
    const result = evaluateAutoApproveConditions({
      thresholds,
      hardBlock: null,
      scores: { ...passingScores, aadhaarFaceMatchScore: 0.59 },
      identity: passingIdentity,
    });
    assert.equal(result.passed, false);
    assert.ok(result.failures.includes('aadhaar_face_match'));
  });

  it('fails active liveness below threshold', () => {
    const result = evaluateAutoApproveConditions({
      thresholds,
      hardBlock: null,
      scores: { ...passingScores, activeLivenessScore: 0.94 },
      identity: passingIdentity,
    });
    assert.equal(result.passed, false);
    assert.ok(result.failures.includes('active_liveness'));
  });

  it('fails when a name source is missing', () => {
    const result = evaluateAutoApproveConditions({
      thresholds,
      hardBlock: null,
      scores: passingScores,
      identity: { ...passingIdentity, cibilName: null },
    });
    assert.equal(result.passed, false);
    assert.ok(result.failures.includes('name_missing'));
  });

  it('fails when names do not match', () => {
    const result = evaluateAutoApproveConditions({
      thresholds,
      hardBlock: null,
      scores: passingScores,
      identity: { ...passingIdentity, bankName: 'Someone Else' },
    });
    assert.equal(result.passed, false);
    assert.ok(result.failures.includes('name_match'));
  });

  it('fails when DOBs do not match', () => {
    const result = evaluateAutoApproveConditions({
      thresholds,
      hardBlock: null,
      scores: passingScores,
      identity: { ...passingIdentity, cibilDobYmd: '1991-01-01' },
    });
    assert.equal(result.passed, false);
    assert.ok(result.failures.includes('dob_match'));
  });

  it('skips name/dob checks when toggled off', () => {
    const result = evaluateAutoApproveConditions({
      thresholds: { ...thresholds, requireNameMatch: false, requireDobMatch: false },
      hardBlock: null,
      scores: passingScores,
      identity: {
        applicationName: null,
        panName: null,
        aadhaarName: null,
        cibilName: null,
        bankName: null,
        applicationDobYmd: null,
        panDobYmd: null,
        aadhaarDobYmd: null,
        cibilDobYmd: null,
      },
    });
    assert.equal(result.passed, true);
  });
});

describe('toDobYmd', () => {
  it('formats Date and ISO strings', () => {
    assert.equal(toDobYmd(new Date('1990-05-15T00:00:00.000Z')), '1990-05-15');
    assert.equal(toDobYmd('1990-05-15'), '1990-05-15');
    assert.equal(toDobYmd(null), null);
  });
});
