import { authorizedLosRequest } from './_shared';

export type AutoApproveMetricStatus = 'passed' | 'failed' | 'skipped';

export type AutoApproveMetricCheck = {
  key: string;
  label: string;
  status: AutoApproveMetricStatus;
  actual: string | null;
  required: string | null;
  detail: string | null;
};

export type AutoApproveMetrics = {
  applicationUuid: string;
  statusCode: string;
  statusLabel: string;
  wouldAutoApprove: boolean;
  note: string | null;
  passedCount: number;
  failedCount: number;
  checks: AutoApproveMetricCheck[];
};

export async function getApplicationAutoApproveMetrics(
  token: string,
  applicationUuid: string,
): Promise<AutoApproveMetrics> {
  return authorizedLosRequest(
    token,
    `/applications/${encodeURIComponent(applicationUuid)}/auto-approve-metrics`,
    { method: 'GET' },
    'Failed to load auto-approve metrics.',
  );
}
