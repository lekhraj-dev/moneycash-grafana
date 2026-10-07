import { authorizedLosRequest, downloadAuthenticatedWorkbook } from './_shared';

export type LosBureauReportListItem = {
  uuid: string;
  leadUuid: string | null;
  /** Public journey ID (`lead.lead_id`); same value as application ID when an application exists. */
  leadNumber: string | null;
  customerUuid: string;
  applicationUuid: string | null;
  applicationNumber: string | null;
  fullName: string | null;
  mobileNumber: string;
  panNumber: string | null;
  cibilScore: number | null;
  /** Highest days-past-due on the bureau payment history. Null until computed. */
  highestDpd: number | null;
  /** Rule-based CIBIL credit-assessment category (A best .. H worst); null if not yet computed. */
  cibilCreditAssessmentCategory: string | null;
  /** 'NEW' (no prior repaid loan) or 'RECURRING' (has a fully repaid loan under a different lead). */
  customerType: string;
  customerTypeLabel: string;
  dummyFetched: boolean;
  fetchedAt: string;
};

export type LosBureauReportListResult = {
  items: LosBureauReportListItem[];
  page: number;
  pageSize: number;
  /** Rows matching the current filters. */
  total: number;
  totalPages: number;
  /** Unfiltered book totals for the summary cards. */
  summary: {
    total: number;
    fetchedToday: number;
    dummy: number;
  };
};

export type BureauReportListQuery = {
  page?: number;
  pageSize?: number;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  [filter: string]: string | number | undefined;
};

export async function getBureauReports(
  token: string,
  query: BureauReportListQuery = {},
): Promise<LosBureauReportListResult> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value == null || value === '') continue;
    params.set(key, String(value));
  }
  const qs = params.toString();
  return authorizedLosRequest<LosBureauReportListResult>(
    token,
    `/bureau-reports${qs ? `?${qs}` : ''}`,
    { method: 'GET', cache: 'no-store' },
    'Failed to load bureau reports',
  );
}

/**
 * Authenticated workbook download — uses the Bearer header, not a query token. Caller must pass the
 * table's active column filters (same keys as the Bureau Report table's columns) — the backend
 * rejects an empty set.
 */
export async function downloadBureauReportsExport(
  token: string,
  filters: Partial<Record<string, string>>,
): Promise<void> {
  return downloadAuthenticatedWorkbook({
    token,
    path: '/bureau-reports/export',
    filters,
    timeoutMessage: 'Download timed out while building the CIBIL workbook. Please try again.',
    fallbackErrorMessage: 'Failed to download bureau reports',
    fallbackFilename: 'Credit Assessment data.xlsx',
  });
}
