import { authorizedLosRequest, clientApiUrl, fetchWithTimeout, messageFromBody, parseJsonResponse } from './_shared';

export type LosCibilHitLog = {
  id: string;
  kind: 'vendor' | 'report';
  at: string;
  providerName: string | null;
  serviceName: string | null;
  httpStatus: number | null;
  outcome: 'success' | 'failure';
  dummyFetched: boolean;
  vendorLogUuid: string | null;
  bureauReportUuid: string | null;
  originalJson: unknown | null;
  /** Vendor payload converted to a Tenacio-style bureau response JSON. */
  wrappedJson: unknown | null;
};

export type LosCibilHitsPayload = {
  hitCount: number;
  hits: LosCibilHitLog[];
};

/** Vendor chosen from the application RECHECK menu. */
export type LosCibilRecheckVendor = 'tenacio' | 'cibil07';

export type LosCheckCibilOutcome =
  | 'fetched_and_passed'
  | 'post_bre_failed'
  | 'ntc'
  | 'bureau_identity_failed'
  | 'bureau_failed'
  | 'not_configured';

export type LosCheckCibilResult = LosCibilHitsPayload & {
  ok: boolean;
  rejected: boolean;
  outcome: LosCheckCibilOutcome;
  message: string;
  cibilScore: number | null;
  bureauFetched: number;
  leadStatusCode: string;
  leadStatusLabel: string;
  rejectionReason: { code: string; label: string } | null;
  postBre: {
    passed: boolean;
    rejectReason: string | null;
    rejectionReasonCode: string | null;
  } | null;
};

const CHECK_CIBIL_TIMEOUT_MS = 90_000;

export async function getLeadCibilHits(token: string, leadUuid: string): Promise<LosCibilHitsPayload> {
  return authorizedLosRequest<LosCibilHitsPayload>(
    token,
    `/leads/${encodeURIComponent(leadUuid)}/cibil-hits`,
    { method: 'GET', cache: 'no-store' },
    'Failed to load CIBIL hit logs.',
  );
}

export async function getApplicationCibilHits(
  token: string,
  applicationUuid: string,
): Promise<LosCibilHitsPayload> {
  return authorizedLosRequest<LosCibilHitsPayload>(
    token,
    `/applications/${encodeURIComponent(applicationUuid)}/cibil-hits`,
    { method: 'GET', cache: 'no-store' },
    'Failed to load CIBIL hit logs.',
  );
}

export async function checkLeadCibilScore(
  token: string,
  leadUuid: string,
  /** Omit to follow the configured `cibil_fetch` vendor chain. */
  vendor?: LosCibilRecheckVendor,
): Promise<LosCheckCibilResult> {
  return authorizedLosRequest<LosCheckCibilResult>(
    token,
    `/leads/${encodeURIComponent(leadUuid)}/check-cibil`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(vendor ? { vendor } : {}),
    },
    'Failed to check CIBIL score.',
    CHECK_CIBIL_TIMEOUT_MS,
  );
}

export async function fetchCibilHitPdf(
  token: string,
  hitId: string,
  scope: { applicationUuid?: string; leadUuid?: string },
): Promise<Blob> {
  const separator = hitId.indexOf(':');
  const kind = separator > 0 ? hitId.slice(0, separator) : '';
  const sourceUuid = separator > 0 ? hitId.slice(separator + 1) : '';
  const encodedKind = encodeURIComponent(kind);
  const encodedSourceUuid = encodeURIComponent(sourceUuid);
  const path = scope.applicationUuid
    ? `/applications/${encodeURIComponent(scope.applicationUuid)}/cibil-hits/${encodedKind}/${encodedSourceUuid}/pdf`
    : `/leads/${encodeURIComponent(scope.leadUuid ?? '')}/cibil-hits/${encodedKind}/${encodedSourceUuid}/pdf`;
  const response = await fetchWithTimeout(
    `${clientApiUrl()}${path}`,
    { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' },
    CHECK_CIBIL_TIMEOUT_MS,
  );
  if (!response.ok) {
    const body = await parseJsonResponse(response);
    throw new Error(messageFromBody(body) ?? 'Failed to open CIBIL report PDF.');
  }
  return response.blob();
}

export async function checkApplicationCibilScore(
  token: string,
  applicationUuid: string,
  /** Omit to follow the configured `cibil_fetch` vendor chain. */
  vendor?: LosCibilRecheckVendor,
): Promise<LosCheckCibilResult> {
  return authorizedLosRequest<LosCheckCibilResult>(
    token,
    `/applications/${encodeURIComponent(applicationUuid)}/check-cibil`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(vendor ? { vendor } : {}),
    },
    'Failed to check CIBIL score.',
    CHECK_CIBIL_TIMEOUT_MS,
  );
}
