import { decimalToNumber, type DecimalLike } from './loan-calculation.util';
import { roundInr2 } from './loan-repayment-outstanding.util';

/** Penal + overdue-days interest — the only charges that can be waived. */
export function negotiableOverdueChargesInr(penalInr: number, overdueInterestInr: number): number {
  return roundInr2(Math.max(0, penalInr) + Math.max(0, overdueInterestInr));
}

export function appliedChargeWaiverInr(
  negotiableInr: number,
  waivedAmountInr: number | null | undefined,
): number {
  const negotiable = Math.max(0, roundInr2(negotiableInr));
  const waived = Math.max(0, roundInr2(waivedAmountInr ?? 0));
  return Math.min(waived, negotiable);
}

/**
 * Hard ceiling: principal + tenure/overdue interest already in `amountDueBeforePenal` + penal.
 * Customer cannot pay more than this.
 */
export function fullPayableBeforeWaiverInr(amountDueBeforePenal: number, penalInr: number): number {
  return roundInr2(Math.max(0, amountDueBeforePenal) + Math.max(0, penalInr));
}

/** Minimum collect after applying a waiver: fullPayable − appliedWaiver. */
export function minCollectAfterWaiverInr(fullPayableInr: number, appliedWaiverInr: number): number {
  return roundInr2(Math.max(0, roundInr2(fullPayableInr) - Math.max(0, roundInr2(appliedWaiverInr))));
}

/**
 * Max admin can waive given money already collected:
 * cannot exceed negotiable charges or the unpaid shortfall (fullPayable − totalPaid).
 */
export function maxWaiverGivenPaymentsInr(
  fullPayableInr: number,
  negotiableInr: number,
  totalPaidInr: number,
): number {
  const shortfall = roundInr2(Math.max(0, roundInr2(fullPayableInr) - Math.max(0, roundInr2(totalPaidInr))));
  return roundInr2(Math.min(Math.max(0, roundInr2(negotiableInr)), shortfall));
}

/**
 * After a payment, sync stored waiver downward so paid + waived = fullPayable
 * (capped by negotiable and by the admin-approved stored waiver — never increases W).
 */
export function adjustedWaiverGivenPaymentsInr(
  fullPayableInr: number,
  negotiableInr: number,
  totalPaidInr: number,
  storedWaiverInr: number,
): number {
  const shortfall = roundInr2(Math.max(0, roundInr2(fullPayableInr) - Math.max(0, roundInr2(totalPaidInr))));
  const stored = Math.max(0, roundInr2(storedWaiverInr));
  const negotiable = Math.max(0, roundInr2(negotiableInr));
  return roundInr2(Math.min(negotiable, stored, shortfall));
}

/**
 * Live bill after a LOS waiver of penal + overdue-days interest.
 * `amountDueBeforePenal` is principal + tenure interest + overdue-days interest.
 */
export function billDueNowAfterWaiverInr(input: {
  amountDueBeforePenal: number;
  penalInr: number;
  overdueInterestInr: number;
  waivedAmountInr: number | null | undefined;
}): {
  negotiableInr: number;
  appliedWaiverInr: number;
  remainingNegotiableInr: number;
  billDueNow: number;
  fullPayableInr: number;
} {
  const negotiableInr = negotiableOverdueChargesInr(input.penalInr, input.overdueInterestInr);
  const appliedWaiverInr = appliedChargeWaiverInr(negotiableInr, input.waivedAmountInr);
  const remainingNegotiableInr = roundInr2(negotiableInr - appliedWaiverInr);
  const fullPayableInr = fullPayableBeforeWaiverInr(input.amountDueBeforePenal, input.penalInr);
  return {
    negotiableInr,
    appliedWaiverInr,
    remainingNegotiableInr,
    fullPayableInr,
    billDueNow: roundInr2(fullPayableInr - appliedWaiverInr),
  };
}

export function waivedAmountFromLoan(value: DecimalLike): number {
  return decimalToNumber(value) ?? 0;
}
