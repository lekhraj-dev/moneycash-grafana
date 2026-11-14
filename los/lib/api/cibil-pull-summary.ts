import { authorizedLosRequest, downloadAuthenticatedWorkbook } from './_shared';

export type LosCibilPullSummaryRow = {
  /** Asia/Kolkata calendar day, `YYYY-MM-DD`. */
  date: string;
  providerName: string;
  totalHits: number;
  http4xx: number;
  http5xx: number;
  successful: number;
  unsuccessful: number;
};

export type LosCibilPullSummaryResult = {
  items: LosCibilPullSummaryRow[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  summary: {
    providers: number;
    dateStart: string | null;
    dateEnd: string | null;
    totalHits: number;
    http4xx: number;
    http5xx: number;
    successful: number;
    unsuccessful: number;
  };
  /** HTTP 200 pulls in this range whose fetched flag is not stored yet. */
  pendingClassification: number;
};

export type CibilPullSummaryQuery = {
  page?: number;
  pageSize?: number;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  [filter: string]: string | number | undefined;
};

export async function getCibilPullSummary(
  token: string,
  query: CibilPullSummaryQuery = {},
): Promise<LosCibilPullSummaryResult> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value == null || value === '') continue;
    params.set(key, String(value));
  }
  const qs = params.toString();
  return authorizedLosRequest<LosCibilPullSummaryResult>(
    token,
    `/cibil-pull-summary${qs ? `?${qs}` : ''}`,
    { method: 'GET', cache: 'no-store' },
    'Failed to load the CIBIL pull summary',
  );
}

export async function downloadCibilPullSummaryExport(
  token: string,
  filters: Partial<Record<string, string>>,
): Promise<void> {
  return downloadAuthenticatedWorkbook({
    token,
    path: '/cibil-pull-summary/export',
    filters,
    timeoutMessage: 'Download timed out while building the CIBIL pull summary. Please try again.',
    fallbackErrorMessage: 'Failed to download the CIBIL pull summary',
    fallbackFilename: 'CIBIL pull summary.xlsx',
  });
}
