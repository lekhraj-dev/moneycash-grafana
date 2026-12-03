import { authorizedLosRequest, cachedAuthorizedLosGet, downloadAuthenticatedWorkbook } from './_shared';

export type LosLeadReportListItem = {
  uuid: string;
  leadNumber: string;
  customerUuid: string;
  fullName: string | null;
  panCardName: string | null;
  mobileNumber: string;
  email: string | null;
  dateOfBirth: string | null;
  /** Borrower DOB from the lead's bureau report payload. */
  cibilDateOfBirth: string | null;
  panNumber: string | null;
  gender: string | null;
  occupation: string | null;
  city: string | null;
  state: string | null;
  stateCode: string | null;
  pincode: string | null;
  address: string | null;
  netMonthlyIncome: string | null;
  cibilScore: number | null;
  /** Highest days-past-due on the lead's bureau payment history. Null when no bureau report is stored. */
  highestDpd: number | null;
  /** CIBIL credit-assessment grade (A–H) from the current bureau report. */
  cibilCreditAssessmentCategory: string | null;
  /** 'NEW' (no prior repaid loan) or 'RECURRING' (has a fully repaid loan under a different lead). */
  customerType: string;
  customerTypeLabel: string;
  leadStatusCode: string;
  leadStatusLabel: string;
  rejectionReasonCode: string | null;
  rejectionReasonLabel: string | null;
  rejectionNote: string | null;
  attributionChannel: 'MARKETING' | 'ORGANIC' | 'REPEAT';
  ownerSource: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmTerm: string | null;
  utmContent: string | null;
  latestSource: string | null;
  latestMedium: string | null;
  latestCampaign: string | null;
  latestUtmAt: string | null;
  previousOwnerSource: string | null;
  ownerChangedAt: string | null;
  applicationUuid: string | null;
  applicationNumber: string | null;
  applicationStatusCode: string | null;
  applicationStatusLabel: string | null;
  purposeOfLoan: string | null;
  loanOfferAmount: string | null;
  loanSelectedAmount: string | null;
  interestRate: string | null;
  processingFeePercent: string | null;
  processingFeeAmount: string | null;
  gstPercent: string | null;
  gstAmount: string | null;
  expectedRepaymentDays: number | null;
  expectedRepaymentDate: string | null;
  repaymentAmount: string | null;
  loanUuid: string | null;
  loanNumber: string | null;
  loanStatusCode: string | null;
  loanStatusLabel: string | null;
  principalAmount: string | null;
  netDisbursedAmount: string | null;
  interestAmount: string | null;
  totalRepaymentAmount: string | null;
  disbursedAt: string | null;
  loanMaturityDate: string | null;
  repaymentStatusCode: string;
  repaymentStatusLabel: string;
  latestRepaymentAmount: string | null;
  latestRepaymentAt: string | null;
  /** IST days past the due date (through payoff for closed loans). Null when there's no loan. */
  overdueDays: number | null;
  /** Penal + overdue-days interest, before any waiver. Null when there's no loan. */
  overdueAmount: string | null;
  /** Principal + interest + overdue charges, before waiver and payments. Null when there's no loan. */
  totalPayableAmount: string | null;
  /** LOS waiver applied against the overdue charges. Null when there's no loan. */
  waivedAmount: string | null;
  /** Sum of collected (success / partial) repayments. Null when there's no loan. */
  totalPaidAmount: string | null;
  /** Live amount still owed today; 0 once the loan is closed. Null when there's no loan. */
  remainingAmount: string | null;
  /** Amount collected to close a SETTLED loan (paid off after a charge waiver). Null for any other status. */
  settlementAmount: string | null;
  reference1Name: string | null;
  reference1Mobile: string | null;
  reference1Relation: string | null;
  reference2Name: string | null;
  reference2Mobile: string | null;
  reference2Relation: string | null;
  createdAt: string;
  updatedAt: string;
};

export type LosLeadReportDetails = LosLeadReportListItem;

export type LosLeadReportListResult = {
  items: LosLeadReportListItem[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  /** Unfiltered book totals for the summary cards. */
  summary: {
    total: number;
    withApplication: number;
    disbursed: number;
    overdue: number;
    paid: number;
  };
};

export type LeadReportListQuery = {
  page?: number;
  pageSize?: number;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  [filter: string]: string | number | undefined;
};

export async function getLeadReports(
  token: string,
  query: LeadReportListQuery = {},
): Promise<LosLeadReportListResult> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value == null || value === '') continue;
    params.set(key, String(value));
  }
  const qs = params.toString();
  return authorizedLosRequest<LosLeadReportListResult>(
    token,
    `/lead-reports${qs ? `?${qs}` : ''}`,
    { method: 'GET', cache: 'no-store' },
    'Failed to load lead reports',
  );
}

export async function getLeadReportDetails(token: string, leadUuid: string): Promise<LosLeadReportDetails> {
  return cachedAuthorizedLosGet<LosLeadReportDetails>(
    token,
    `/lead-reports/${encodeURIComponent(leadUuid)}`,
    'Failed to load lead report',
  );
}

/**
 * Authenticated workbook download — uses the Bearer header, not a query token. Caller must pass the
 * table's active column filters (same keys as the Lead Report table's columns) — the backend
 * rejects an empty set.
 */
export async function downloadLeadReportsExport(
  token: string,
  filters: Partial<Record<string, string>>,
): Promise<void> {
  return downloadAuthenticatedWorkbook({
    token,
    path: '/lead-reports/export',
    filters,
    timeoutMessage: 'Download timed out while building the lead report. Please try again.',
    fallbackErrorMessage: 'Failed to download lead report',
    fallbackFilename: 'Lead report.xlsx',
  });
}
