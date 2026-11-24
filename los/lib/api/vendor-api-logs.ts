import { authorizedLosRequest, buildExportFilterParams, cachedAuthorizedLosGet, downloadAuthenticatedWorkbook } from './_shared';

export type VendorApiLogOutcome = 'success' | 'failure';

export type LosVendorApiLogListItem = {
  id: string;
  uuid: string;
  providerName: string;
  serviceName: string;
  requestMethod: string;
  requestPath: string | null;
  leadId: string | null;
  applicationUuid: string | null;
  applicationNumber: string | null;
  httpStatus: number | null;
  requestedAt: string;
  respondedAt: string;
  durationMs: number;
  outcome: VendorApiLogOutcome;
};

export type LosVendorApiLogDetail = LosVendorApiLogListItem & {
  requestHeaders: unknown;
  requestPayload: unknown;
  responsePayload: unknown;
};

export type ListVendorApiLogsParams = {
  page?: number;
  pageSize?: number;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  providerName?: string;
  serviceName?: string;
  requestMethod?: string;
  httpStatus?: string;
  id?: string;
  leadId?: string;
  applicationNumber?: string;
  requestPath?: string;
  outcome?: string;
  /** Serialized `from|to` date range (see `lib/datetime-range.ts`). */
  requestedAt?: string;
};

export type ListVendorApiLogsResponse = {
  items: LosVendorApiLogListItem[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
};

export type VendorApiLogFilterOptions = {
  providerNames: string[];
  serviceNames: string[];
};

function buildQuery(params: ListVendorApiLogsParams): string {
  const s = buildExportFilterParams(params).toString();
  return s ? `?${s}` : '';
}

export async function listVendorApiLogs(
  token: string,
  params: ListVendorApiLogsParams = {},
): Promise<ListVendorApiLogsResponse> {
  return authorizedLosRequest<ListVendorApiLogsResponse>(
    token,
    `/developer-tools/vendor-api-logs${buildQuery(params)}`,
    { method: 'GET', cache: 'no-store' },
    'Unable to load vendor API logs.',
  );
}

/**
 * Authenticated workbook download for the vendor API logs dump. Caller must pass at least one
 * filter — the backend rejects an unfiltered export.
 */
export async function downloadVendorApiLogsExport(
  token: string,
  filters: Partial<Record<string, string>>,
): Promise<void> {
  return downloadAuthenticatedWorkbook({
    token,
    path: '/developer-tools/vendor-api-logs/export',
    filters,
    timeoutMessage: 'Download timed out while building the vendor API logs workbook. Please try again.',
    fallbackErrorMessage: 'Failed to download vendor API logs',
    fallbackFilename: 'Vendor API Logs.xlsx',
  });
}

/** Distinct provider/service names for the Provider/Service filter dropdowns. */
export async function getVendorApiLogFilterOptions(token: string): Promise<VendorApiLogFilterOptions> {
  return cachedAuthorizedLosGet<VendorApiLogFilterOptions>(
    token,
    '/developer-tools/vendor-api-logs/filter-options',
    'Unable to load vendor API log filter options.',
  );
}

export async function getVendorApiLog(
  token: string,
  uuid: string,
): Promise<LosVendorApiLogDetail> {
  return authorizedLosRequest<LosVendorApiLogDetail>(
    token,
    `/developer-tools/vendor-api-logs/${encodeURIComponent(uuid)}`,
    { method: 'GET', cache: 'no-store' },
    'Unable to load vendor API log detail.',
  );
}


export type VendorApiLogStatsDay = {
  date: string; // 'YYYY-MM-DD'
  total: number;
  success: number;
  failure: number;
  status2xx: number;
  status4xx: number;
  status5xx: number;
  noResponse: number;
};

export type VendorApiLogStats = {
  totals: {
    total: number;
    success: number;
    failure: number;
    status2xx: number;
    status4xx: number;
    status5xx: number;
    noResponse: number;
  };
  byStatus: Array<{ httpStatus: string; count: number }>;
  byService: Array<{
    providerName: string;
    serviceName: string;
    total: number;
    success: number;
    failure: number;
  }>;
  byDay: VendorApiLogStatsDay[];
};

export async function getVendorApiLogStats(
  token: string,
  params: { provider?: string; service?: string; from?: string; to?: string } = {},
): Promise<VendorApiLogStats> {
  // drop empty values so "All providers" / "All services" send no filter
  const clean = Object.fromEntries(
    Object.entries(params).filter(([, v]) => v !== undefined && v !== ''),
  );
  return authorizedLosRequest<VendorApiLogStats>(
    token,
    `/developer-tools/vendor-api-logs/stats${buildQuery(clean)}`,
    { method: 'GET', cache: 'no-store' },
    'Unable to load vendor API stats.',
  );
}