/** `loan_account.gateway_transfer_json.source` for loans paid outside Easebuzz (IDFC BLKPAY upload). */
export const MANUAL_BANK_DISBURSAL_SOURCE = 'MANUAL_BANK_UPLOAD';

/** Recorded from the rejected-case disbursal screen. No Easebuzz payout was sent. */
export const REJECTED_CASE_DISBURSAL_SOURCE = 'rejected-disbursal';

/**
 * Transfer-shaped record so the LOS loan view's disbursement transfer card still renders; `source`
 * marks it so Easebuzz status checks never touch the loan.
 */
export function buildManualDisbursalTransferJson(input: {
  amountInr: number;
  transferDate: Date;
  beneficiaryAccountNumber: string;
  beneficiaryAccountIfsc: string;
  beneficiaryAccountName: string | null;
  sourceAccountNumber: string | null;
  bankTransferStatus: string;
  utr: string;
  fileName: string | null;
  uploadedByEmail: string;
  uploadedAt: Date;
}): Record<string, unknown> {
  return {
    source: MANUAL_BANK_DISBURSAL_SOURCE,
    status: 'success',
    payment_mode: 'NEFT',
    amount: input.amountInr,
    currency: 'INR',
    narration: 'Manual disbursal (bank file upload)',
    transfer_date: input.transferDate.toISOString(),
    unique_transaction_reference: input.utr,
    beneficiary_account_number: input.beneficiaryAccountNumber,
    beneficiary_account_ifsc: input.beneficiaryAccountIfsc,
    beneficiary_account_name: input.beneficiaryAccountName,
    source_virtual_account: input.sourceAccountNumber,
    manual: {
      bankTransferStatus: input.bankTransferStatus,
      utr: input.utr,
      fileName: input.fileName,
      uploadedBy: input.uploadedByEmail,
      uploadedAt: input.uploadedAt.toISOString(),
    },
  };
}

function gatewayTransferSource(gatewayTransferJson: unknown): string | null {
  let value = gatewayTransferJson;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      return null;
    }
  }
  if (typeof value !== 'object' || value === null) return null;
  const source = (value as { source?: unknown }).source;
  return typeof source === 'string' ? source : null;
}

export function isManualBankDisbursal(gatewayTransferJson: unknown): boolean {
  return gatewayTransferSource(gatewayTransferJson) === MANUAL_BANK_DISBURSAL_SOURCE;
}

export function isRejectedCaseDisbursal(gatewayTransferJson: unknown): boolean {
  return gatewayTransferSource(gatewayTransferJson) === REJECTED_CASE_DISBURSAL_SOURCE;
}
