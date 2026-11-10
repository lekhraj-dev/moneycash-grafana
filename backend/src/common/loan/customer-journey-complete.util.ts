import { APPLICATION_KYC_STATUS } from '../constants/application.constants';

const PAN_VERIFIED = 1;
const BUREAU_FETCHED_SUCCESS = 1;

/** Snapshot used to decide if the customer journey is complete and ready for LOS approval. */
export type CustomerJourneyCompleteInput = {
  fullName: string | null | undefined;
  panVerified: number | null | undefined;
  bureauFetched: number | null | undefined;
  hasBureauReport?: boolean;
  selectedLoanAmount: { toString(): string } | string | number | null | undefined;
  emailVerifiedAt: Date | string | null | undefined;
  loanDocumentsAcceptedAt: Date | string | null | undefined;
  kycStatus: number | null | undefined;
  kycCompletedAt: Date | string | null | undefined;
  bankAccountNumber: string | null | undefined;
  referencesCount: number;
};

/** Steps still required before the customer journey is complete. Empty means complete. */
export function customerJourneyGaps(input: CustomerJourneyCompleteInput): string[] {
  const gaps: string[] = [];
  if (!input.fullName?.trim()) gaps.push('Profile name');
  if ((input.panVerified ?? 0) !== PAN_VERIFIED) gaps.push('PAN verification');
  if ((input.bureauFetched ?? 0) !== BUREAU_FETCHED_SUCCESS && !input.hasBureauReport) {
    gaps.push('Bureau report');
  }
  if (input.selectedLoanAmount == null || String(input.selectedLoanAmount).trim() === '') {
    gaps.push('Loan offer');
  }
  if (!input.emailVerifiedAt) gaps.push('Email verification');
  if (!input.loanDocumentsAcceptedAt) gaps.push('Sanction eSign');
  if ((input.kycStatus ?? 0) !== APPLICATION_KYC_STATUS.COMPLETED || !input.kycCompletedAt) {
    gaps.push('KYC');
  }
  if (!input.bankAccountNumber?.trim()) gaps.push('Bank account');
  if ((input.referencesCount ?? 0) < 2) gaps.push('References');
  return gaps;
}

export function isCustomerJourneyComplete(input: CustomerJourneyCompleteInput): boolean {
  return customerJourneyGaps(input).length === 0;
}
