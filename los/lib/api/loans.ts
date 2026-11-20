import { authorizedLosRequest, downloadAuthenticatedWorkbook } from './_shared';

export type LosLoan = {
  uuid: string;
  loanNumber: string;
  loanAccountNumber: string;
  applicationUuid: string;
  applicationNumber: string;
  customerUuid: string;
  leadUuid: string;
  fullName: string | null;
  /** CIBIL credit-assessment grade (A–H) from the current bureau report. */
  cibilCreditAssessmentCategory: string | null;
  /** 'NEW' (no prior repaid loan) or 'RECURRING' (has a fully repaid loan under a different lead). */
  customerType: string;
  customerTypeLabel: string;
  /** Sanction-letter lender (`application_detail.kfs_lender`). */
  kfsLender: 'AASRA' | 'ZONEX' | null;
  nbfcName: string | null;
  mobileNumber: string;
  email: string | null;
  principalAmount: string;
  netDisbursedAmount: string;
  interestRate: string;
  interestAmount: string;
  totalRepaymentAmount: string;
  /** Unused for overdue charges (penal % applies instead); kept for API compatibility. */
  bounceRatePerDayInr: string;
  /** Penal charge (rate % of principal, min/max capped); "0.00" unless past due. */
  penalAmount: string;
  /** Interest for overdue days only; "0.00" unless past due. */
  overdueInterestInr: string;
  /** Waiver of penal + overdue-days interest. */
  waivedAmountInr: string;
  waivedByName: string | null;
  waivedAt: string | null;
  /** `totalRepaymentAmount` plus overdue-days interest and the penal charge, minus waiver. */
  totalRepaymentWithPenalAmount: string;
  /** IST calendar days past maturity; 0 when not overdue. */
  overdueDays: number;
  processingFeeAmount: string | null;
  gstAmount: string | null;
  disbursedAt: string;
  loanMaturityDate: string;
  utr: string | null;
  bankName: string | null;
  bankAccountMasked: string | null;
  ifscCode: string | null;
  loanStatusCode: string;
  loanStatusLabel: string;
  applicationStatusCode: string;
  applicationStatusLabel: string;
  closedAt: string | null;
  isNocSent: boolean;
  /** Pay Now link was initiated and is not yet recorded as a SUCCESS repayment. */
  unsettledPaymentLink: boolean;
};

export type LosLoanListResult = {
  items: LosLoan[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  /** Unfiltered book totals for the summary cards. */
  summary: {
    total: number;
    active: number;
    overdue: number;
    netDisbursedAmount: string;
  };
};

export type LoanListQuery = {
  page?: number;
  pageSize?: number;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  [filter: string]: string | number | undefined;
};

export type LosLoanDisbursementTransfer = {
  id: string | null;
  uniqueRequestNumber: string | null;
  uniqueTransactionReference: string | null;
  status: string | null;
  paymentMode: string | null;
  amount: string | null;
  currency: string | null;
  narration: string | null;
  failureReason: string | null;
  serviceCharge: string | null;
  gstAmount: string | null;
  serviceChargeWithGst: string | null;
  beneficiaryAccountName: string | null;
  beneficiaryAccountNumber: string | null;
  beneficiaryAccountIfsc: string | null;
  beneficiaryBankName: string | null;
  sourceVirtualAccount: string | null;
  transferDate: string | null;
  successAt: string | null;
  createdAt: string | null;
  raw: Record<string, unknown>;
};

export type LosLoanDetails = LosLoan & {
  panNumber: string | null;
  address: string | null;
  purposeOfLoan: string | null;
  expectedRepaymentDays: number | null;
  daysToMaturity: number;
  bankAccountNumber: string | null;
  loanDocumentsAcceptedAt: string | null;
  keyFactReady: boolean;
  nocSentAt: string | null;
  nocLetterNumber: string | null;
  totalPaidAmount: string;
  outstandingAmount: string;
  /** Processing fee % saved on the application at selection. */
  processingFeePercentage: string | null;
  /** GST % on processing fee saved on the application. */
  gstPercentage: string | null;
  /** Inclusive days from disbursement through today (or closedAt if closed). */
  daysOutstanding: number | null;
  /** Interest charged if paid today (actual days inside cooling; full tenure + overdue days after due). */
  interestTillToday: string | null;
  /** Principal + interest due today (includes overdue interest; callers add penal). */
  amountDueToday: string | null;
  /** True when pay-now interest is the contracted full tenure (cooling period has passed). */
  usedFullTenureInterest: boolean;
  bounceFeeInr: string | null;
  isDisbursedApplication: boolean;
  disbursementTransfer: LosLoanDisbursementTransfer | null;
  repayments: Array<{
    uuid: string;
    amount: string;
    paymentMode: string;
  status: 'SUCCESS' | 'FAILED' | 'PARTIAL';
    utr: string | null;
    failureMessage: string | null;
    /** txnid sent to Easebuzz. */
    merchantTxnid: string | null;
    /** Easebuzz payment id (`easepayid`), when different from the merchant txnid. */
    gatewayPaymentId: string | null;
    /** Transaction time reported by Easebuzz. */
    gatewayTxnAt: string | null;
    paidAt: string;
    createdAt: string;
  }>;
};

export async function getLoans(token: string, query: LoanListQuery = {}): Promise<LosLoanListResult> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value == null || value === '') continue;
    params.set(key, String(value));
  }
  const qs = params.toString();
  return authorizedLosRequest<LosLoanListResult>(
    token,
    `/loans${qs ? `?${qs}` : ''}`,
    { method: 'GET', cache: 'no-store' },
    'Failed to fetch loans',
  );
}

/**
 * Authenticated workbook download for the loans dump. Caller must pass the table's active column
 * filters (same keys as the Loans table's columns) — the backend rejects an empty set.
 */
export async function downloadLoansExport(
  token: string,
  filters: Partial<Record<string, string>>,
): Promise<void> {
  return downloadAuthenticatedWorkbook({
    token,
    path: '/loans/export',
    filters,
    timeoutMessage: 'Download timed out while building the loans workbook. Please try again.',
    fallbackErrorMessage: 'Failed to download loans',
    fallbackFilename: 'Loans.xlsx',
  });
}

export async function getLoanDetails(token: string, loanUuid: string): Promise<LosLoanDetails> {
  return authorizedLosRequest<LosLoanDetails>(
    token,
    `/loans/${encodeURIComponent(loanUuid)}`,
    { method: 'GET' },
    'Failed to fetch loan details.',
  );
}

export type LosRefreshPaymentResult = {
  outcome:
    | 'already_closed'
    | 'no_payment_link'
    | 'updated'
    | 'pending'
    | 'not_paid'
    | 'retrieve_failed';
  message: string;
  loanClosed: boolean;
  closedAt: string | null;
  loanStatusCode: string;
  loanStatusLabel: string;
  unsettledPaymentLink: boolean;
};

export async function waiveLoanCharges(
  token: string,
  loanUuid: string,
  waivedAmountInr: number,
): Promise<LosLoanDetails> {
  return authorizedLosRequest<LosLoanDetails>(
    token,
    `/loans/${encodeURIComponent(loanUuid)}/waive-charges`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ waivedAmountInr }),
    },
    'Failed to save the charge waiver.',
  );
}

export async function refreshLoanPayment(
  token: string,
  loanUuid: string,
): Promise<LosRefreshPaymentResult> {
  return authorizedLosRequest<LosRefreshPaymentResult>(
    token,
    `/loans/${encodeURIComponent(loanUuid)}/refresh-payment`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    },
    'Failed to refresh payment status.',
    90_000,
  );
}

export async function sendLoanNocLetter(token: string, loanUuid: string): Promise<LosLoanDetails> {
  return authorizedLosRequest<LosLoanDetails>(
    token,
    `/loans/${encodeURIComponent(loanUuid)}/noc/send`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    },
    'Failed to send NOC letter.',
    120_000,
  );
}
