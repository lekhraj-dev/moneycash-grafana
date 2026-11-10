import { authorizedLosRequest, downloadAuthenticatedWorkbook } from './_shared';

export type LosCicReportListItem = {
  uuid: string;
  loanNumber: string;
  accountNo: string;
  fullName: string | null;
  mobileNumber: string;
  panNumber: string | null;
  statusLabel: string;
  statusCode: string;
  disbursedAt: string;
  dueDate: string | null;
  closedAt: string | null;
  daysPastDue: number | null;
  outstandingAmount: string;
  principalAmount: string;
  applicationUuid: string;
  leadUuid: string;
  customerUuid: string;
};

export type LosCicReportListResult = {
  items: LosCicReportListItem[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  summary: {
    total: number;
    overdue: number;
    closedInRange: number;
  };
};

export type CicReportListQuery = {
  page?: number;
  pageSize?: number;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  [filter: string]: string | number | undefined;
};

export async function getCicReports(
  token: string,
  query: CicReportListQuery = {},
): Promise<LosCicReportListResult> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value == null || value === '') continue;
    params.set(key, String(value));
  }
  const qs = params.toString();
  return authorizedLosRequest<LosCicReportListResult>(
    token,
    `/cic-reports${qs ? `?${qs}` : ''}`,
    { method: 'GET', cache: 'no-store' },
    'Failed to load CIC reports',
  );
}

export async function downloadCicReportsExport(
  token: string,
  filters: Partial<Record<string, string>>,
): Promise<void> {
  return downloadAuthenticatedWorkbook({
    token,
    path: '/cic-reports/export',
    filters,
    timeoutMessage: 'Download timed out while building the CIC workbook. Please try again.',
    fallbackErrorMessage: 'Failed to download CIC report',
    fallbackFilename: 'CIC report.xlsx',
  });
}
