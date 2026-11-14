import { computePenalChargeInr, overdueDaysFromMaturity, type PenalChargeConfig } from './bounce-charge.util';
import {
  computeAmountDueNowInr,
  computeInterestAmountInr,
  decimalToNumber,
  resolveContractedTenureDays,
  type DecimalLike,
} from './loan-calculation.util';
import { billDueNowAfterWaiverInr, waivedAmountFromLoan } from './loan-charge-waiver.util';
import { remainingDueInr, roundInr2 } from './loan-repayment-outstanding.util';

export type LoanBalanceInput = {
  principalAmount: DecimalLike;
  interestRate: DecimalLike;
  interestAmount: DecimalLike;
  totalRepaymentAmount: DecimalLike;
  disbursedAt: Date;
  loanMaturityDate: Date;
  closedAt: Date | null;
  waivedAmount: DecimalLike;
  expectedRepaymentDate?: Date | null;
  expectedRepaymentDays?: number | null;
};

/**
 * Reconciles as: `principalInr + interestInr + overdueChargesInr = totalPayableInr`
 * and (while open) `totalPayableInr − waivedInr − totalPaidInr = outstandingInr`.
 */
export type LoanBalanceSnapshot = {
  principalInr: number;
  /** Interest excluding overdue-days interest (accrued-to-date inside the cooling period, else full tenure). */
  interestInr: number;
  /** IST calendar days past maturity (through payoff when closed); 0 when not overdue. */
  overdueDays: number;
  overdueInterestInr: number;
  penalInr: number;
  /** Penal + overdue-days interest, before any waiver. */
  overdueChargesInr: number;
  /** LOS waiver actually applied (capped at the overdue charges). */
  waivedInr: number;
  /** Principal + interest + overdue charges, before waiver and payments. */
  totalPayableInr: number;
  /** Live bill after waiver (what LOS / the customer app ask for), before subtracting payments. */
  billDueNowInr: number;
  totalPaidInr: number;
  /** 0 once the loan is closed. */
  outstandingInr: number;
};

/**
 * Live balance of one loan account — same arithmetic as the LOS loan detail view
 * (`LosLoanService` amount-due / outstanding block), so reports and the loan screen agree.
 */
export function resolveLoanBalanceSnapshot(
  loan: LoanBalanceInput,
  options: {
    totalPaidInr: number;
    penal: PenalChargeConfig;
    coolingPeriodDays: number;
    asOf?: Date;
  },
): LoanBalanceSnapshot {
  const asOf = options.asOf ?? new Date();
  const totalPaidInr = roundInr2(Math.max(0, options.totalPaidInr));
  const principal = decimalToNumber(loan.principalAmount);
  const dailyRate = decimalToNumber(loan.interestRate);
  const contractedTenureDays = resolveContractedTenureDays({
    disbursedAt: loan.disbursedAt,
    maturityDate: loan.loanMaturityDate,
    expectedRepaymentDate: loan.expectedRepaymentDate,
    storedDays: loan.expectedRepaymentDays,
    asOf,
  });

  const daysPastDue = overdueDaysFromMaturity(loan.loanMaturityDate, loan.closedAt ?? asOf);
  const overdueDays = daysPastDue > 0 ? Math.max(daysPastDue, 1) : 0;
  const penalInr = principal != null ? computePenalChargeInr(principal, overdueDays, options.penal) : 0;
  const storedWaiverInr = waivedAmountFromLoan(loan.waivedAmount);

  if (loan.closedAt == null && principal != null && dailyRate != null) {
    const due = computeAmountDueNowInr(principal, dailyRate, loan.disbursedAt, {
      asOf,
      coolingPeriodDays: options.coolingPeriodDays,
      tenureDays: contractedTenureDays ?? 1,
      overdueDays,
    });
    const bill = billDueNowAfterWaiverInr({
      amountDueBeforePenal: due.amountDue,
      penalInr,
      overdueInterestInr: due.overdueInterestAmount,
      waivedAmountInr: storedWaiverInr,
    });
    return {
      principalInr: principal,
      interestInr: due.interestAmount,
      overdueDays,
      overdueInterestInr: due.overdueInterestAmount,
      penalInr,
      overdueChargesInr: bill.negotiableInr,
      waivedInr: bill.appliedWaiverInr,
      totalPayableInr: roundInr2(due.amountDue + penalInr),
      billDueNowInr: bill.billDueNow,
      totalPaidInr,
      outstandingInr: remainingDueInr(bill.billDueNow, totalPaidInr),
    };
  }

  // Closed (or missing rate): settlement rewrites `interest_amount` to the interest it billed
  // (excluding overdue-days interest), so principal + stored interest is the contractual part.
  const overdueInterestInr =
    principal != null && dailyRate != null && overdueDays > 0
      ? computeInterestAmountInr(principal, dailyRate, overdueDays)
      : 0;
  const bill = billDueNowAfterWaiverInr({
    amountDueBeforePenal: overdueInterestInr,
    penalInr,
    overdueInterestInr,
    waivedAmountInr: storedWaiverInr,
  });
  const interestBooked = decimalToNumber(loan.interestAmount);
  const bookedTotal =
    principal != null && interestBooked != null
      ? roundInr2(principal + interestBooked)
      : (decimalToNumber(loan.totalRepaymentAmount) ?? 0);
  const principalInr = principal ?? 0;
  const totalPayableInr = roundInr2(bookedTotal + bill.negotiableInr);
  const billDueNowInr = roundInr2(totalPayableInr - bill.appliedWaiverInr);

  return {
    principalInr,
    interestInr: roundInr2(bookedTotal - principalInr),
    overdueDays,
    overdueInterestInr,
    penalInr,
    overdueChargesInr: bill.negotiableInr,
    waivedInr: bill.appliedWaiverInr,
    totalPayableInr,
    billDueNowInr,
    totalPaidInr,
    outstandingInr: loan.closedAt != null ? 0 : remainingDueInr(billDueNowInr, totalPaidInr),
  };
}
