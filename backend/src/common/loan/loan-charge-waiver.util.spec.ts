import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  adjustedWaiverGivenPaymentsInr,
  appliedChargeWaiverInr,
  billDueNowAfterWaiverInr,
  fullPayableBeforeWaiverInr,
  maxWaiverGivenPaymentsInr,
  minCollectAfterWaiverInr,
  negotiableOverdueChargesInr,
} from './loan-charge-waiver.util';
import { remainingDueInr } from './loan-repayment-outstanding.util';

describe('loan-charge-waiver', () => {
  it('caps the waiver at penal + overdue-days interest', () => {
    assert.equal(negotiableOverdueChargesInr(400, 600), 1000);
    assert.equal(appliedChargeWaiverInr(1000, 1500), 1000);
    assert.equal(appliedChargeWaiverInr(1000, 500), 500);
    assert.equal(appliedChargeWaiverInr(1000, 0), 0);
  });

  it('reduces the live bill by the waived portion of X+Y only', () => {
    // P 10000 + Z 800 + Y 600 = 11400 before penal; X 400; waive 500 of X+Y.
    const result = billDueNowAfterWaiverInr({
      amountDueBeforePenal: 11_400,
      penalInr: 400,
      overdueInterestInr: 600,
      waivedAmountInr: 500,
    });
    assert.equal(result.negotiableInr, 1000);
    assert.equal(result.appliedWaiverInr, 500);
    assert.equal(result.remainingNegotiableInr, 500);
    assert.equal(result.fullPayableInr, 11_800);
    assert.equal(result.billDueNow, 11_300);
  });

  it('lets a full X+Y waiver leave principal + tenure interest', () => {
    // amountDueBeforePenal already includes overdue interest Y=600 → P+tenure = 10200
    const result = billDueNowAfterWaiverInr({
      amountDueBeforePenal: 10_800,
      penalInr: 400,
      overdueInterestInr: 600,
      waivedAmountInr: 1000,
    });
    assert.equal(result.fullPayableInr, 11_200);
    assert.equal(result.billDueNow, 10_200);
    assert.equal(result.appliedWaiverInr, 1000);
  });

  it('computes full payable, min collect, and payment-aware waiver caps', () => {
    // APP2026L93DC-style: 25000 + 200 oi in amountDue + penal 2000 = 27200
    const full = fullPayableBeforeWaiverInr(25_200, 2_000);
    assert.equal(full, 27_200);
    assert.equal(minCollectAfterWaiverInr(27_200, 1_700), 25_500);
    assert.equal(maxWaiverGivenPaymentsInr(27_200, 2_200, 26_100), 1_100);
    assert.equal(maxWaiverGivenPaymentsInr(27_200, 2_200, 0), 2_200);
  });

  it('shrinks stored waiver when customer pays above the post-waiver minimum', () => {
    const negotiable = 2_200;
    // Pay exact min with W=1700 → keep 1700
    assert.equal(adjustedWaiverGivenPaymentsInr(27_200, negotiable, 25_500, 1_700), 1_700);
    // Pay 26100 with W=1700 → shrink to 1100
    assert.equal(adjustedWaiverGivenPaymentsInr(27_200, negotiable, 26_100, 1_700), 1_100);
    // Pay full → waiver 0
    assert.equal(adjustedWaiverGivenPaymentsInr(27_200, negotiable, 27_200, 1_700), 0);
    // Partial below min → keep admin waiver
    assert.equal(adjustedWaiverGivenPaymentsInr(27_200, negotiable, 1_000, 1_700), 1_700);
  });

  it('caps waive after payments so remaining can auto-settle', () => {
    // Paid 26100 of 27200 → max waive 1100 (not 1700)
    assert.equal(maxWaiverGivenPaymentsInr(27_200, 2_200, 26_100), 1_100);
    const capped = maxWaiverGivenPaymentsInr(27_200, 2_200, 26_100);
    assert.equal(minCollectAfterWaiverInr(27_200, capped), 26_100);
    assert.equal(remainingDueInr(minCollectAfterWaiverInr(27_200, capped), 26_100), 0);
  });
});
