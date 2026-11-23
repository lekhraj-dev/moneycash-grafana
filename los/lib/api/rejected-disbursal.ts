import { authorizedLosRequest } from './_shared';

const JSON_HEADERS = { 'Content-Type': 'application/json' };
/** PDF generation and email can run for each application in the batch. */
const REJECTED_DISBURSAL_TIMEOUT_MS = 600_000;

export type RejectedCaseDisbursalKfsEmail = 'sent' | 'failed' | 'not_requested';

export type RejectedCaseDisbursalRow = {
  applicationNumber: string;
  outcome: 'disbursed' | 'skipped';
  message: string | null;
  loanNumber: string | null;
  kfsEmail: RejectedCaseDisbursalKfsEmail;
  kfsMessage: string | null;
};

export type RejectedCaseDisbursalResult = {
  nbfc: 'AASRA' | 'ZONEX';
  disbursedAt: string;
  utr: string;
  sendSanctionKfs: boolean;
  summary: { total: number; disbursed: number; skipped: number };
  rows: RejectedCaseDisbursalRow[];
};

export async function disburseRejectedApplications(
  token: string,
  body: {
    applicationNumbers: string[];
    nbfc: 'AASRA' | 'ZONEX';
    disbursedDate: string;
    utr: string;
    sendSanctionKfs: boolean;
  },
): Promise<RejectedCaseDisbursalResult> {
  return authorizedLosRequest<RejectedCaseDisbursalResult>(
    token,
    '/applications/rejected-disbursal',
    { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) },
    'Failed to mark rejected applications disbursed',
    REJECTED_DISBURSAL_TIMEOUT_MS,
  );
}
