import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  isLeadNumberUniqueConflict,
  isPrismaUniqueConflict,
  withLeadNumberConflictRetry,
} from './lead-number-conflict.util';

describe('isPrismaUniqueConflict', () => {
  it('detects P2002 by code without relying on instanceof', () => {
    assert.equal(isPrismaUniqueConflict({ code: 'P2002', meta: { target: ['email'] } }), true);
    assert.equal(isPrismaUniqueConflict({ code: 'P2025' }), false);
    assert.equal(isPrismaUniqueConflict(new Error('Unique constraint failed on the constraint: `x`')), true);
  });
});

describe('isLeadNumberUniqueConflict', () => {
  it('matches lead_id target and constraint name', () => {
    assert.equal(
      isLeadNumberUniqueConflict({ code: 'P2002', meta: { target: 'lead_lead_id_key' } }),
      true,
    );
    assert.equal(
      isLeadNumberUniqueConflict({ code: 'P2002', meta: { target: ['lead_id'] } }),
      true,
    );
    assert.equal(
      isLeadNumberUniqueConflict({ code: 'P2002', meta: { target: ['leadNumber'] } }),
      true,
    );
  });

  it('matches message-only shape used by some MariaDB adapter errors', () => {
    assert.equal(
      isLeadNumberUniqueConflict(
        new Error('Unique constraint failed on the constraint: `lead_lead_id_key`'),
      ),
      true,
    );
  });

  it('ignores other unique constraints', () => {
    assert.equal(
      isLeadNumberUniqueConflict({ code: 'P2002', meta: { target: ['uuid'] } }),
      false,
    );
    assert.equal(
      isLeadNumberUniqueConflict({ code: 'P2002', meta: { target: 'customer_mobile_number_key' } }),
      false,
    );
  });
});

describe('withLeadNumberConflictRetry', () => {
  it('retries lead-number conflicts then succeeds', async () => {
    let calls = 0;
    const value = await withLeadNumberConflictRetry(async () => {
      calls += 1;
      if (calls < 3) {
        throw { code: 'P2002', meta: { target: 'lead_lead_id_key' } };
      }
      return 'ok';
    });
    assert.equal(value, 'ok');
    assert.equal(calls, 3);
  });

  it('does not retry unrelated errors', async () => {
    let calls = 0;
    await assert.rejects(
      () =>
        withLeadNumberConflictRetry(async () => {
          calls += 1;
          throw new Error('boom');
        }),
      /boom/,
    );
    assert.equal(calls, 1);
  });
});
