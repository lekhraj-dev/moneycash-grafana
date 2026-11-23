export const LEAD_STATUS = {
  NEW: 'NEW',
  /** Lead is being worked (email verified, profile / details in progress). */
  IN_PROGRESS: 'IN_PROGRESS',
  /** Lead handed off; application owns the rest of the journey. */
  CONVERTED: 'CONVERTED',
  REJECTED: 'REJECTED',
  /** Too many consecutive rejections — locked out for BLACKLIST_DURATION_DAYS. */
  BLACKLISTED: 'BLACKLISTED',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;

export type LeadStatus = (typeof LEAD_STATUS)[keyof typeof LEAD_STATUS];

/**
 * `lead_detail.net_monthly_income` / `annual_turnover` / `annual_profit` are DECIMAL(12, 2),
 * so at most 10 digits before the decimal point (max ₹9,999,999,999). Larger values make
 * MySQL reject the upsert with "Out of range value for column".
 * Sent to the customer app via the session response (`inrAmountMaxDigits`).
 */
export const LEAD_INR_AMOUNT_MAX_DIGITS = 10;
