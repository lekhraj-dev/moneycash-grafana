import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_PENAL_CHARGE_CONFIG } from './bounce-charge.util';
import { resolveLoanBalanceSnapshot, type LoanBalanceInput, type LoanBalanceSnapshot } from './loan-balance-snapshot.util';

const baseLoan: LoanBalanceInput = {
  principalAmount: 10_000,
  interestRate: 1,
  interestAmount: 1_500,
  totalRepaymentAmount: 11_500,
  disbursedAt: new Date('2026-11-01T06:00:00.000Z'),
  loanMaturityDate: new Date('2026-11-15T00:00:00.000Z'),
  closedAt: null,
  waivedAmount: 0,
};

const options = { penal: DEFAULT_PENAL_CHARGE_CONFIG, coolingPeriodDays: 0 };

const r2 = (n: number) => Math.round(n * 100) / 100;

function assertReconciles(s: LoanBalanceSnapshot) {
  assert.equal(r2(s.principalInr + s.interestInr + s.overdueChargesInr), s.totalPayableInr);
  assert.equal(r2(s.penalInr + s.overdueInterestInr), s.overdueChargesInr);
  assert.equal(r2(s.totalPayableInr - s.waivedInr), s.billDueNowInr);
}

describe('resolveLoanBalanceSnapshot', () => {
  it('has no overdue charges before the due date and owes the whole bill when nothing is paid', () => {
    const s = resolveLoanBalanceSnapshot(baseLoan, {
      ...options,
      totalPaidInr: 0,
      asOf: new Date('2026-11-10T06:00:00.000Z'),
    });
    assertReconciles(s);
    assert.equal(s.overdueDays, 0);
    assert.equal(s.overdueChargesInr, 0);
    assert.equal(s.waivedInr, 0);
    assert.equal(s.principalInr, 10_000);
    assert.equal(s.totalPaidInr, 0);
    assert.equal(s.outstandingInr, s.totalPayableInr);
    assert.ok(s.interestInr > 0);
  });

  it('adds penal + overdue interest past the due date; waiver and payments reduce what is left', () => {
    const asOf = new Date('2026-11-20T06:00:00.000Z'); // 5 IST days after maturity
    const s = resolveLoanBalanceSnapshot(
      { ...baseLoan, waivedAmount: 200 },
      { ...options, totalPaidInr: 3_000, asOf },
    );
    assertReconciles(s);
    assert.equal(s.overdueDays, 5);
    assert.equal(s.penalInr, 1_000); // 10% of principal, within min/max
    assert.equal(s.overdueInterestInr, 500); // 10000 × 1% × 5
    assert.equal(s.overdueChargesInr, 1_500); // before waiver
    assert.equal(s.waivedInr, 200);
    assert.equal(s.totalPaidInr, 3_000);
    assert.equal(s.outstandingInr, r2(s.totalPayableInr - 200 - 3_000));
  });

  it('caps the waiver at the overdue charges', () => {
    const s = resolveLoanBalanceSnapshot(
      { ...baseLoan, waivedAmount: 99_999 },
      { ...options, totalPaidInr: 0, asOf: new Date('2026-11-20T06:00:00.000Z') },
    );
    assertReconciles(s);
    assert.equal(s.waivedInr, 1_500);
  });

  it('never goes negative when paid exceeds the bill', () => {
    const s = resolveLoanBalanceSnapshot(baseLoan, {
      ...options,
      totalPaidInr: 50_000,
      asOf: new Date('2026-11-10T06:00:00.000Z'),
    });
    assert.equal(s.outstandingInr, 0);
  });

  it('reports zero remaining once closed, keeping the full payable and overdue history', () => {
    const s = resolveLoanBalanceSnapshot(
      { ...baseLoan, closedAt: new Date('2026-11-18T06:00:00.000Z'), waivedAmount: 300 },
      { ...options, totalPaidInr: 12_500, asOf: new Date('2026-11-25T06:00:00.000Z') },
    );
    assertReconciles(s);
    assert.equal(s.overdueDays, 3);
    assert.equal(s.overdueChargesInr, 1_300); // penal 1000 + interest 300
    assert.equal(s.interestInr, 1_500);
    assert.equal(s.totalPayableInr, 12_800);
    assert.equal(s.waivedInr, 300);
    assert.equal(s.totalPaidInr, 12_500);
    assert.equal(s.outstandingInr, 0);
  });
});
