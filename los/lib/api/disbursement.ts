import {
  authorizedLosRequest,
  fetchWithTimeout,
  isFetchTimeoutError,
  resolveLosClientApiUrl,
  saveWorkbookResponse,
  WORKBOOK_DOWNLOAD_TIMEOUT_MS,
} from './_shared';

export type ApproveApplicationResult = {
  success: true;
  applicationUuid: string;
  statusCode: string;
  alreadyApproved: boolean;
};

export type DisburseApplicationResult = {
  success: true;
  applicationUuid: string;
  statusCode: string;
  message: string | null;
  loan: {
    uuid: string;
    loanNumber: string;
    loanAccountNumber: string;
    principalAmount: string;
    netDisbursedAmount: string;
    disbursedAt: string;
  } | null;
  paymentGateway: 'easebuzz' | 'skipped';
  transfer: {
    uniqueRequestNumber: string;
    utr: string | null;
    vendorStatus: string | null;
  } | null;
};

export async function approveApplication(
  token: string,
  applicationUuid: string,
): Promise<ApproveApplicationResult> {
  return authorizedLosRequest(
    token,
    `/applications/${encodeURIComponent(applicationUuid)}/approve`,
    { method: 'POST' },
    'Failed to approve application.',
  );
}

export async function approveBankNameMatch(
  token: string,
  applicationUuid: string,
): Promise<{ success: true; applicationUuid: string; statusCode: string }> {
  return authorizedLosRequest(
    token,
    `/applications/${encodeURIComponent(applicationUuid)}/bank/approve-name-match`,
    { method: 'POST' },
    'Failed to approve bank name match.',
  );
}

export async function approveAadhaarNameMatch(
  token: string,
  applicationUuid: string,
): Promise<{ success: true; applicationUuid: string }> {
  return authorizedLosRequest(
    token,
    `/applications/${encodeURIComponent(applicationUuid)}/kyc/approve-aadhaar-name-match`,
    { method: 'POST' },
    'Failed to approve Aadhaar name match.',
  );
}

// Easebuzz LOS disburse disabled.
// export async function disburseApplication(
//   token: string,
//   applicationUuid: string,
// ): Promise<DisburseApplicationResult> {
//   return authorizedLosRequest(
//     token,
//     `/applications/${encodeURIComponent(applicationUuid)}/disburse`,
//     { method: 'POST' },
//     'Failed to disburse loan.',
//     90_000,
//   );
// }

export type DisbursalStatusCheckOutcome =
  | 'disbursed'
  | 'failed'
  | 'in_process'
  | 'status_unavailable'
  | 'already_disbursed'
  | 'no_transfer';

export type CheckDisbursementStatusResult = DisburseApplicationResult & {
  outcome: DisbursalStatusCheckOutcome;
};

export async function checkDisbursementStatus(
  token: string,
  applicationUuid: string,
): Promise<CheckDisbursementStatusResult> {
  return authorizedLosRequest(
    token,
    `/applications/${encodeURIComponent(applicationUuid)}/check-disbursement-status`,
    { method: 'POST' },
    'Failed to check disbursal status.',
    90_000,
  );
}

/** Downloads the IDFC BLKPAY workbook for manually paying out the given APPROVED / DISBURSAL_FAILED applications. */
export async function downloadManualDisbursalWorkbook(token: string, applicationUuids: string[]): Promise<void> {
  let response: Response;
  try {
    response = await fetchWithTimeout(
      resolveLosClientApiUrl('/applications/manual-disbursal-export'),
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ applicationUuids }),
      },
      WORKBOOK_DOWNLOAD_TIMEOUT_MS,
    );
  } catch (err) {
    if (isFetchTimeoutError(err)) {
      throw new Error('Manual disbursal download timed out. Try again with fewer applications.');
    }
    throw err;
  }
  await saveWorkbookResponse(response, 'Failed to download the manual disbursal file.', 'BLKPAY.xlsx');
}

export type ManualDisbursalRowOutcome = 'ready' | 'disbursed' | 'already_disbursed' | 'skipped' | 'error';

export type ManualDisbursalUploadResult = {
  dryRun: boolean;
  fileName: string;
  summary: Record<ManualDisbursalRowOutcome, number> & { total: number };
  rows: Array<{
    rowNumber: number;
    applicationNumber: string | null;
    disbursedDate: string | null;
    amount: number | null;
    bankTransferStatus: string | null;
    utr: string | null;
    outcome: ManualDisbursalRowOutcome;
    message: string | null;
  }>;
};

/**
 * Uploads the IDFC bank return sheet. `dryRun` only validates each row; with `dryRun: false`
 * rows with Status SUCCESS are marked DISBURSED and the UTR is stored (no Easebuzz payout).
 */
export async function uploadManualDisbursalFile(
  token: string,
  file: File,
  dryRun: boolean,
): Promise<ManualDisbursalUploadResult> {
  const form = new FormData();
  form.append('file', file);
  try {
    return await authorizedLosRequest<ManualDisbursalUploadResult>(
      token,
      `/applications/manual-disbursal-upload?dryRun=${dryRun ? 'true' : 'false'}`,
      { method: 'POST', body: form },
      'Failed to process the disbursal file.',
      WORKBOOK_DOWNLOAD_TIMEOUT_MS,
    );
  } catch (err) {
    if (isFetchTimeoutError(err)) {
      throw new Error('Processing the disbursal file timed out. Refresh to see which applications were updated.');
    }
    throw err;
  }
}
