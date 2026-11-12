// Run: node --test lib/datetime-range.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  capDatetimeRange,
  datetimeRangeFromPreset,
  istYmd,
  getIstParts,
  matchesDateRange,
  serializeDatetimeRange,
} from './datetime-range.ts';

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

test('event presets stop at today when a max date is set', () => {
  const now = new Date('2026-11-12T08:00:00+05:30');
  const today = istYmd(getIstParts(now));
  assert.equal(today, '2026-11-12');

  const month = datetimeRangeFromPreset('thisMonth', now, today);
  assert.equal(month.fromYmd, '2026-11-01');
  assert.equal(month.toYmd, '2026-11-12');

  const week = datetimeRangeFromPreset('thisWeek', now, today);
  assert.equal(week.fromYmd, '2026-11-09');
  assert.equal(week.toYmd, '2026-11-12');

  const uncapped = datetimeRangeFromPreset('thisMonth', now);
  assert.equal(uncapped.toYmd, '2026-11-30');

  assert.deepEqual(
    capDatetimeRange({ fromYmd: '2026-11-10', fromHm: '00:00', toYmd: '2026-12-01', toHm: '23:59' }, today),
    { fromYmd: '2026-11-10', fromHm: '00:00', toYmd: '2026-11-12', toHm: '23:59' },
  );
});

test('range is inclusive and empty filter matches everything', () => {
  assert.equal(matchesDateRange('2026-05-12', range('2026-05-10', '2026-05-12')), true);
  assert.equal(matchesDateRange(null, ''), true);
  assert.equal(matchesDateRange(null, range('2026-05-10', '2026-05-12')), false);
});
