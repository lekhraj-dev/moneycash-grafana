import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyAverageUnsecuredCap,
  averageUnsecuredExposureInr,
  roundDownToNearestInr,
} from './credit-limit-average-cap';

describe('averageUnsecuredExposureInr', () => {
  it('floors the mean of every unsecured line, including zero exposure', () => {
    assert.equal(averageUnsecuredExposureInr([{ exposureInr: 10000 }, { exposureInr: 2000 }, { exposureInr: 0 }]), 4000);
  });

  it('returns null when there are no lines', () => {
    assert.equal(averageUnsecuredExposureInr([]), null);
  });
});

describe('roundDownToNearestInr', () => {
  it('rounds down to the nearest 500', () => {
    assert.equal(roundDownToNearestInr(26559), 26500);
    assert.equal(roundDownToNearestInr(6853), 6500);
    assert.equal(roundDownToNearestInr(9240), 9000);
    assert.equal(roundDownToNearestInr(4310), 4000);
    assert.equal(roundDownToNearestInr(6500), 6500);
  });
});

describe('applyAverageUnsecuredCap', () => {
  const lines = [{ exposureInr: 8000 }, { exposureInr: 4000 }];

  it('leaves the assigned amount when the setting is off', () => {
    assert.deepEqual(
      applyAverageUnsecuredCap({
        enabled: false,
        assignedInr: 10000,
        lines,
        minLoanAmountInr: 2000,
      }),
      { kind: 'offer', amountInr: 10000, averageInr: 6000, capped: false },
    );
  });

  it('leaves the assigned amount when it is not above the average', () => {
    assert.deepEqual(
      applyAverageUnsecuredCap({
        enabled: true,
        assignedInr: 10000,
        lines: [{ exposureInr: 14000 }, { exposureInr: 10000 }],
        minLoanAmountInr: 2000,
      }),
      { kind: 'offer', amountInr: 10000, averageInr: 12000, capped: false },
    );
  });

  it('caps the offer at the average when it is already a multiple of 500', () => {
    assert.deepEqual(
      applyAverageUnsecuredCap({
        enabled: true,
        assignedInr: 10000,
        lines,
        minLoanAmountInr: 2000,
      }),
      { kind: 'offer', amountInr: 6000, averageInr: 6000, capped: true },
    );
  });

  it('rounds a capped average down to the nearest 500', () => {
    const cases: Array<[number, number]> = [
      [26559, 26500],
      [6853, 6500],
      [9240, 9000],
      [4310, 4000],
    ];
    for (const [averageInr, amountInr] of cases) {
      assert.deepEqual(
        applyAverageUnsecuredCap({
          enabled: true,
          assignedInr: 30000,
          lines: [{ exposureInr: averageInr }],
          minLoanAmountInr: 2000,
        }),
        { kind: 'offer', amountInr, averageInr, capped: true },
      );
    }
  });

  it('produces no offer when rounding the average down falls below the product minimum', () => {
    assert.deepEqual(
      applyAverageUnsecuredCap({
        enabled: true,
        assignedInr: 10000,
        lines: [{ exposureInr: 2399 }],
        minLoanAmountInr: 2300,
      }),
      { kind: 'no_offer', averageInr: 2399, minLoanAmountInr: 2300 },
    );
  });

  it('produces no offer when the average is below the product minimum', () => {
    assert.deepEqual(
      applyAverageUnsecuredCap({
        enabled: true,
        assignedInr: 10000,
        lines: [{ exposureInr: 1500 }],
        minLoanAmountInr: 2000,
      }),
      { kind: 'no_offer', averageInr: 1500, minLoanAmountInr: 2000 },
    );
  });
});
