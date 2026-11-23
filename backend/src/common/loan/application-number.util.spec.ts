import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  APPLICATION_NUMBER_LENGTH,
  APPLICATION_NUMBER_PREFIX,
  LEGACY_APPLICATION_NUMBER_PREFIX,
  applicationNumberFromLegacyId,
  generateApplicationNumber,
  generateLeadNumber,
  isApplicationNumber,
  loanAccountNumberForApplication,
} from './application-number.util';

const APP_NUMBER = 'APP2026K7M2Q';
const MCA_NUMBER = 'MCA2026K7M2Q';

describe('generateApplicationNumber', () => {
  it('mints a 12-character MCA journey id for the UTC year', () => {
    const value = generateApplicationNumber(new Date('2026-06-01T00:00:00.000Z'));
    assert.equal(value.length, APPLICATION_NUMBER_LENGTH);
    assert.equal(value.startsWith(`${APPLICATION_NUMBER_PREFIX}2026`), true);
    assert.equal(isApplicationNumber(value), true);
  });

  it('uses the same generator for lead numbers', () => {
    const value = generateLeadNumber(new Date('2026-06-01T00:00:00.000Z'));
    assert.equal(value.startsWith(`${APPLICATION_NUMBER_PREFIX}2026`), true);
    assert.equal(value.length, APPLICATION_NUMBER_LENGTH);
  });
});

describe('isApplicationNumber', () => {
  it('accepts new MCA ids and stored APP ids', () => {
    assert.equal(isApplicationNumber(MCA_NUMBER), true);
    assert.equal(isApplicationNumber(APP_NUMBER), true);
    assert.equal(isApplicationNumber(`  ${APP_NUMBER.toLowerCase()}  `), true);
  });

  it('rejects other prefixes and wrong lengths', () => {
    assert.equal(isApplicationNumber('XYZ2026K7M2Q'), false);
    assert.equal(isApplicationNumber('MCA2026K7M2'), false);
    assert.equal(isApplicationNumber('MCA26K7M2Q'), false);
  });
});

describe('loanAccountNumberForApplication', () => {
  it('copies both prefixes through unchanged when the id is 12 characters', () => {
    assert.equal(loanAccountNumberForApplication(MCA_NUMBER), MCA_NUMBER);
    assert.equal(loanAccountNumberForApplication(APP_NUMBER.toLowerCase()), APP_NUMBER);
  });
});

describe('applicationNumberFromLegacyId', () => {
  it('keeps the historical APP prefix', () => {
    const value = applicationNumberFromLegacyId(1, new Date('2026-01-15T00:00:00.000Z'));
    assert.equal(value.startsWith(`${LEGACY_APPLICATION_NUMBER_PREFIX}2026`), true);
    assert.equal(value.startsWith(APPLICATION_NUMBER_PREFIX), false);
    assert.equal(value.length, APPLICATION_NUMBER_LENGTH);
  });
});
