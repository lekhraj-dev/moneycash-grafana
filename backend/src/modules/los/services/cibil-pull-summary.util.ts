import { mapCibilVendorName } from '../../../common/vendor/cibil-vendor.util';
import { isTenacioBureauSuccessPayload } from '../../../common/vendor/tenacio-bureau-payload.mapper';
import { unwrapVendorApiLogPayload } from '../../../common/vendor/vendor-api-log-payload.util';
import { wrapCibilHitJson } from './los-check-cibil.service';

/**
 * Counts for one CIBIL provider over a pull-date range.
 *
 * Buckets are exclusive:
 * - `http4xx` is HTTP 400–499
 * - `http5xx` is HTTP 500 and above
 * - `successful` is HTTP 200 and the vendor body is a fetched bureau report
 * - `unsuccessful` is HTTP 200 whose body is not a fetched report (no-hit, NTC, service error)
 *
 * `totalHits` includes those buckets plus any other status (timeouts, 3xx, non-200 2xx).
 */
export type CibilPullSummaryCounts = {
  totalHits: number;
  http4xx: number;
  http5xx: number;
  successful: number;
  unsuccessful: number;
};

export function emptyCibilPullSummaryCounts(): CibilPullSummaryCounts {
  return { totalHits: 0, http4xx: 0, http5xx: 0, successful: 0, unsuccessful: 0 };
}

export function addCibilPullSummaryCounts(
  target: CibilPullSummaryCounts,
  extra: CibilPullSummaryCounts,
): void {
  target.totalHits += extra.totalHits;
  target.http4xx += extra.http4xx;
  target.http5xx += extra.http5xx;
  target.successful += extra.successful;
  target.unsuccessful += extra.unsuccessful;
}

/** Adds a status-only slice. HTTP 200 outcomes are counted separately once the body is classified. */
export function addCibilPullHttpStatusCounts(
  counts: CibilPullSummaryCounts,
  httpStatus: number | null,
  hits: number,
): void {
  if (hits <= 0) return;
  counts.totalHits += hits;
  if (httpStatus != null && httpStatus >= 500) counts.http5xx += hits;
  else if (httpStatus != null && httpStatus >= 400) counts.http4xx += hits;
}

/**
 * True when an HTTP 200 CIBIL pull actually returned a bureau report.
 * Surepass and CIBIL07 logs store the raw vendor body; this wraps that body
 * the same way the live pull does, then applies the Tenacio success check.
 */
export function isFetchedCibilReport(params: {
  providerName: string | null;
  serviceName: string | null;
  responsePayload: unknown;
}): boolean {
  const wrapped = wrapCibilHitJson({
    providerName: params.providerName,
    serviceName: params.serviceName,
    httpStatus: 200,
    originalJson: unwrapVendorApiLogPayload(params.responsePayload),
  });
  return isTenacioBureauSuccessPayload(wrapped);
}

/**
 * Small fields read from a stored CIBIL body (including a truncated `{ parsed }`
 * audit wrapper). The summary query selects only these, never the full report.
 */
export type CibilReportProbe = {
  providerName: string | null;
  serviceName: string | null;
  status: string | null;
  serviceStatusCode: number | null;
  hasCibilData: boolean;
  success: boolean | null;
  statusCode: number | null;
  hasData: boolean;
  hasScore: boolean;
  hasAccounts: boolean;
};

/** Same decision as {@link isFetchedCibilReport}, using probe fields instead of the full JSON. */
export function isFetchedCibilReportFromProbe(probe: CibilReportProbe): boolean {
  const service = (probe.serviceName ?? '').toLowerCase();
  const kind = mapCibilVendorName(probe.providerName ?? '');
  if (kind === 'cibil07' || service.includes('cibil-soft-pull')) return isCibil07ProbeFetched(probe);
  if (kind === 'surepass' || service.includes('credit-report-cibil')) return isSurepassProbeFetched(probe);
  return isTenacioProbeFetched(probe);
}

function isTenacioProbeFetched(probe: CibilReportProbe): boolean {
  if (probe.status?.trim().toLowerCase() === 'error') return false;
  if (probe.serviceStatusCode != null && probe.serviceStatusCode !== 200) return false;
  return probe.hasCibilData;
}

function isSurepassProbeFetched(probe: CibilReportProbe): boolean {
  if (probe.success !== true) return false;
  if (probe.statusCode != null && probe.statusCode !== 200) return false;
  return probe.hasData;
}

function isCibil07ProbeFetched(probe: CibilReportProbe): boolean {
  const transport = probe.status?.trim().toUpperCase() ?? '';
  if (
    probe.success !== true &&
    (transport === 'NOT_CONFIGURED' || transport === 'TIMEOUT' || transport === 'VENDOR_ERROR')
  ) {
    return false;
  }
  if (probe.hasScore || probe.hasAccounts) return true;
  if (!probe.hasCibilData) return false;
  const status = probe.status?.trim().toLowerCase() ?? '';
  if (status === 'error' || status === 'failed' || status === 'failure') return false;
  if (probe.success === false) return false;
  return true;
}

/** Reads the same paths the summary SQL selects. Used to keep the probe aligned with the full parser. */
export function probeCibilPullPayload(params: {
  providerName: string | null;
  serviceName: string | null;
  responsePayload: unknown;
}): CibilReportProbe {
  const root = asRecord(unwrapVendorApiLogPayload(params.responsePayload));
  return {
    providerName: params.providerName,
    serviceName: params.serviceName,
    status: asText(root?.status),
    serviceStatusCode: asInt(root?.serviceStatusCode),
    hasCibilData: hasAnyPath(root, [
      ['data', 'cibilData'],
      ['cibilData'],
      ['data', 'data', 'cibilData'],
      ['data', 'GetCustomerAssetsResponse'],
      ['GetCustomerAssetsResponse'],
    ]),
    success: typeof root?.success === 'boolean' ? root.success : null,
    statusCode: asInt(root?.status_code),
    hasData: asRecord(root?.data) != null,
    hasScore: hasNonEmptyScore(root),
    hasAccounts: hasLoanAccounts(root),
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asInt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function readPath(root: Record<string, unknown> | null, path: string[]): unknown {
  let current: unknown = root;
  for (const key of path) {
    const record = asRecord(current);
    if (!record || !(key in record)) return undefined;
    current = record[key];
  }
  return current;
}

function hasAnyPath(root: Record<string, unknown> | null, paths: string[][]): boolean {
  return paths.some((path) => readPath(root, path) != null);
}

function hasNonEmptyScore(root: Record<string, unknown> | null): boolean {
  const paths = [
    ['data', 'data', 'cibil'],
    ['data', 'cibil'],
    ['data', 'result', 'cibil'],
    ['data', 'payload', 'cibil'],
  ];
  return paths.some((path) => {
    const list = readPath(root, path);
    const first = Array.isArray(list) ? asRecord(list[0]) : null;
    return asText(first?.score) != null || (typeof first?.score === 'number' && Number.isFinite(first.score));
  });
}

function hasLoanAccounts(root: Record<string, unknown> | null): boolean {
  const paths = [
    ['data', 'data', 'loan_type'],
    ['data', 'loan_type'],
    ['data', 'result', 'loan_type'],
    ['data', 'payload', 'loan_type'],
  ];
  return paths.some((path) => {
    const list = readPath(root, path);
    return Array.isArray(list) && list.length > 0;
  });
}

export function formatIstCalendarDate(instant: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant);
}

/** Inclusive Asia/Kolkata calendar days from `startYmd` through `endYmd` (`YYYY-MM-DD`). */
export function eachIstDate(startYmd: string, endYmd: string): string[] {
  if (startYmd > endYmd) return eachIstDate(endYmd, startYmd);
  const dates: string[] = [];
  let cursor = startYmd;
  while (cursor <= endYmd) {
    dates.push(cursor);
    const next = new Date(`${cursor}T12:00:00+05:30`).getTime() + 86_400_000;
    const stepped = formatIstCalendarDate(new Date(next));
    if (stepped <= cursor) break;
    cursor = stepped;
  }
  return dates;
}
