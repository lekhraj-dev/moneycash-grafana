export const LOAN_STATUS = {
  ACTIVE: 'ACTIVE',
  OVERDUE: 'OVERDUE',
  CLOSED: 'CLOSED',
  SETTLED: 'SETTLED',
  WRITTEN_OFF: 'WRITTEN_OFF',
} as const;

/** Fully repaid loans: CLOSED, or SETTLED (paid in full after a charge waiver). Written-off does not count. */
export const REPAID_LOAN_STATUS_NAMES = [LOAN_STATUS.CLOSED, LOAN_STATUS.SETTLED];

/** Shared `loan_account` filter for "fully repaid": repaid status name (active status row) and a closed date. */
export const REPAID_LOAN_ACCOUNT_WHERE = {
  closedAt: { not: null },
  loanStatus: { name: { in: REPAID_LOAN_STATUS_NAMES }, isActive: true },
} as const satisfies { closedAt: { not: null }; loanStatus: { name: { in: string[] }; isActive: boolean } };

export type LoanStatusName = (typeof LOAN_STATUS)[keyof typeof LOAN_STATUS];

export function isClosedLoanStatus(name: string | null | undefined): boolean {
  const n = (name ?? '').toUpperCase();
  return n === LOAN_STATUS.CLOSED || n === LOAN_STATUS.SETTLED || n === LOAN_STATUS.WRITTEN_OFF;
}

/** Full payoff after a charge waiver is recorded as SETTLED instead of CLOSED. */
export function closeLoanStatusName(appliedWaiverInr: number): 'CLOSED' | 'SETTLED' {
  return appliedWaiverInr > 0.009 ? LOAN_STATUS.SETTLED : LOAN_STATUS.CLOSED;
}
