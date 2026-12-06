import { authorizedLosRequest, downloadAuthenticatedWorkbook } from './_shared';

export type LosRepaymentStatus = 'SUCCESS' | 'PARTIAL' | 'FAILED';

export type LosRepaymentReportListItem = {
  uuid: string;
  loanUuid: string;
  loanNumber: string;
  /** Total repayable on the loan (principal + interest). */
  totalLoanAmount: string;
  mobileNumber: string;
  fullName: string | null;
  email: string | null;
  repaymentAmount: string;
  utr: string | null;
  merchantTxnid: string | null;
  transactionId: string | null;
  /** `loan_repayment.paid_at`; the date filter and default sort apply to this. */
  repaymentAt: string;
  disbursedAt: string;
  paymentMode: string;
  status: LosRepaymentStatus;
  applicationUuid: string;
  leadUuid: string;
  customerUuid: string;
};

export type LosRepaymentReportListResult = {
  items: LosRepaymentReportListItem[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  summary: {
    transactions: number;
    repaymentAmount: string;
    loans: number;
  };
};

export type RepaymentReportListQuery = {
  page?: number;
  pageSize?: number;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  [filter: string]: string | number | undefined;
};

export async function getRepaymentReports(
  token: string,
  query: RepaymentReportListQuery = {},
): Promise<LosRepaymentReportListResult> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value == null || value === '') continue;
    params.set(key, String(value));
  }
  const qs = params.toString();
  return authorizedLosRequest<LosRepaymentReportListResult>(
    token,
    `/repayment-reports${qs ? `?${qs}` : ''}`,
    { method: 'GET', cache: 'no-store' },
    'Failed to load repayment report',
  );
}

export async function downloadRepaymentReportsExport(
  token: string,
  filters: Partial<Record<string, string>>,
): Promise<void> {
  return downloadAuthenticatedWorkbook({
    token,
    path: '/repayment-reports/export',
    filters,
    timeoutMessage: 'Download timed out while building the repayment workbook. Please try again.',
    fallbackErrorMessage: 'Failed to download repayment report',
    fallbackFilename: 'Repayment report.xlsx',
  });
}
