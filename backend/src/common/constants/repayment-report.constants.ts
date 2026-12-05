/**
 * LOS Repayment Report: one row per `loan_repayment` transaction whose repayment date
 * (`paid_at`) falls in the selected IST date range.
 */

/** Asia/Kolkata is UTC+05:30 with no DST. Used to write IST wall-clock times into Excel cells. */
export const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export const REPAYMENT_REPORT_DEFAULT_PAGE_SIZE = 50;
export const REPAYMENT_REPORT_MAX_PAGE_SIZE = 500;
export const REPAYMENT_REPORT_EXPORT_BATCH_SIZE = 500;

/**
 * Status filter values. `COLLECTED` is SUCCESS + PARTIAL (money received) and is what the LOS
 * table applies by default; an empty filter returns every status, failed attempts included.
 */
export const REPAYMENT_REPORT_STATUS_FILTER = {
  COLLECTED: 'COLLECTED',
  SUCCESS: 'SUCCESS',
  PARTIAL: 'PARTIAL',
  FAILED: 'FAILED',
} as const;

export const REPAYMENT_REPORT_STATUS_FILTER_VALUES = Object.values(REPAYMENT_REPORT_STATUS_FILTER);

export type RepaymentReportStatusFilter =
  (typeof REPAYMENT_REPORT_STATUS_FILTER)[keyof typeof REPAYMENT_REPORT_STATUS_FILTER];

/** Mirrors the Prisma `LoanRepaymentPaymentMode` enum, for validating the payment-mode filter. */
export const REPAYMENT_REPORT_PAYMENT_MODES = [
  'UPI',
  'NEFT',
  'IMPS',
  'CASH',
  'CARD',
  'NETBANKING',
  'WALLET',
] as const;

/** Excel columns, in the same order as the LOS table. */
export const REPAYMENT_REPORT_HEADERS = [
  'Loan ID',
  'Repayment date',
  'Repayment amount',
  'Payment mode',
  'Status',
  'Total loan amount',
  'Mobile',
  'Name',
  'Email ID',
  'UTR no',
  'Merchant ID (txnid)',
  'Transaction ID',
  'Disbursal date',
] as const;
