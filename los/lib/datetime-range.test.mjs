// Run: node --test lib/datetime-range.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesDateRange, serializeDatetimeRange } from './datetime-range.ts';

const range = (fromYmd, toYmd) =>
  serializeDatetimeRange({ fromYmd, fromHm: '00:00', toYmd, toHm: '23:59' });

test('timestamps are bucketed by IST calendar day, not UTC', () => {
  // 20:00Z on May 10 is 01:30 IST on May 11.
  assert.equal(matchesDateRange('2026-05-10T20:00:00Z', range('2026-05-11', '2026-05-11')), true);
  assert.equal(matchesDateRange('2026-05-10T20:00:00Z', range('2026-05-10', '2026-05-10')), false);
});

test('IST day boundary: 18:29Z is still May 10, 18:30Z is May 11', () => {
  const may10 = range('2026-05-10', '2026-05-10');
  assert.equal(matchesDateRange('2026-05-10T18:29:00Z', may10), true);
  assert.equal(matchesDateRange('2026-05-10T18:30:00Z', may10), false);
});

test('bare YYYY-MM-DD (DOB / due date) is compared as-is', () => {
  assert.equal(matchesDateRange('2000-05-10', range('2000-05-10', '2000-05-10')), true);
  assert.equal(matchesDateRange('2000-05-10', range('2000-05-11', '2000-05-12')), false);
});

test('range is inclusive and empty filter matches everything', () => {
  assert.equal(matchesDateRange('2026-05-12', range('2026-05-10', '2026-05-12')), true);
  assert.equal(matchesDateRange(null, ''), true);
  assert.equal(matchesDateRange(null, range('2026-05-10', '2026-05-12')), false);
});
