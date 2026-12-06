import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { shouldDeliverSmsViaApi } from '../../../common/sms/sms-delivery.util';
import { SmsService } from '../../../common/sms/sms.service';
import type { Response } from 'express';
import { Prisma } from '@prisma/client';
import { BureauReportPdfService } from '../../../common/cibil/bureau-report-pdf.service';
import { CibilCreditAssessmentService } from '../../../common/cibil/cibil-credit-assessment.service';
import { attributionOwnerSourceLabel } from '../../../common/lead/lead-attribution.util';
import {
  extractAadhaarNameMismatchReview,
  extractDigilockerIdentityMismatch,
  isAadhaarNameMismatchPendingReview,
  isDigilockerAadhaarCaptureComplete,
  markAadhaarNameMismatchApproved,
  pickTenacioVendorErrorMessage,
} from '../../../common/kyc/aadhaar-vendor-parse.util';
import { extractVendorServiceError } from '../../../common/vendor/vendor-api-error.util';
import { summarizePennyDropResponse } from '../../../common/vendor/penny-drop-vendor.util';
import { PennyDropVendorService } from '../../../common/vendor/penny-drop-vendor.service';
import { resolveCibilVendorDisplayName } from '../../../common/vendor/cibil-vendor.util';
import { classifyVendorApiLogOutcome } from '../../../common/vendor/vendor-api-log-outcome.util';
import {
  compareAadhaarKycMismatchFlags,
  describeAadhaarIdentityFailure,
  type AadhaarIdentityFailureDetail,
} from '../../../common/kyc/aadhaar-lead-identity-match.util';
import {
  AADHAAR_KYC_TYPE,
  aadhaarKycTypeLabel,
  parseAadhaarKycType,
  type AadhaarKycType,
} from '../../../common/constants/aadhaar-kyc-process.constants';
import { extractProfileFromDigilockerFormJson, pickDigilockerAadhaarString } from '../../../common/kyc/digilocker-form-profile.util';
import {
  isAadhaarReusedFromPrior,
  pickCustomerAadhaarForApplication,
  pickCustomerAadhaarForLos,
} from '../../../common/kyc/customer-aadhaar-for-application.util';
import { KycCompletionService } from '../../../common/kyc/kyc-completion.service';
import { KycLivenessVideoIdentityService } from '../../../common/kyc/kyc-liveness-video-identity.service';
import { maskAadhaarNumber } from '../../../common/kyc/aadhaar-xml-otp.util';
import { appendPhotoCacheBuster } from '../../../common/kyc/kyc-photo-url.util';
import { buildLivenessVendorSummary } from '../../../common/kyc/kyc-liveness-summary.util';
import { extractLocalFaceMatchFromVendorJson } from '../../../common/kyc/kyc-face-match-inspection-persist.util';
import { parsePersistedSelfieFaceValidation } from '../../../common/kyc/kyc-selfie-face-inspection-persist.util';
import { KycFilesService } from '../../../common/kyc/kyc-files.service';
import { resolveLivenessVideoRelativePath } from '../../../common/kyc/kyc-liveness-video-path.util';
import { PrismaService } from '../../../prisma/prisma.service';
import { LosCheckCibilService } from './los-check-cibil.service';
import { formatLosPersonName } from '../format-los-person-name';
import { BUREAU_FETCHED } from '../../../common/constants/bureau-fetch.constants';
import { PAN_VERIFIED } from '../../../common/constants/pan-verification.constants';
import { streamXlsxWorkbook, type SimpleXlsxCell } from '../../../common/xlsx/simple-xlsx';
import { LoanDocumentApplicationService } from '../../auth/application/services/loan-document-application.service';
import { kfsLenderCodesFromFilter, LOAN_DOCUMENT_ACCEPTANCE_NAME, LOAN_DOCUMENT_TYPE, nbfcPartnerFromCode, type LoanDocumentType } from '../../../common/constants/loan-document.constants';
import {
  computeFeeAmountsFromLoanDetail,
  mapLosDisbursementApiView,
  mapLosLoanDetailsFromStaging,
} from '../../../common/loan/loan-disbursement-view.util';
import {
  overlayLiveRepaymentDueDateIfSelected,
  resolveRepaymentDueDateUtc,
  syncExpectedRepaymentDateUntilDisbursed,
} from '../../../common/loan/repayment-due-date.util';
import { overdueDaysFromMaturity } from '../../../common/loan/bounce-charge.util';
import { CustomerTypeService } from '../../../common/customer-type/customer-type.service';
import { resolveEffectiveLoanStatus } from '../../../common/loan/effective-loan-status.util';
import { APPLICATION_KYC_STATUS, APPLICATION_STATUS } from '../../../common/constants/application.constants';
import { BANK_DETAIL_FAILED_NOTE, isBankNameMatchReviewPending, PENNY_DROP_FAILED_NOTE } from '../../../common/constants/bank.constants';
import { SettingKey } from '../../../common/constants/setting.constants';
import { LEAD_STATUS } from '../../../common/constants/lead.constants';
import { REJECTION_REASON, toRejectionReasonDto } from '../../../common/constants/rejection-reason.constants';
import { canEnableAadhaarReattempt, canEnableReKyc } from '../kyc-grant-retry.util';
import { canGrantPennyDropAttempt, canRecheckPennyDrop } from '../penny-drop-grant-retry.util';
import {
  extractPanNsdlSnapshot,
  panNsdlVendorServiceNames,
} from '../../../common/vendor/pan-nsdl-snapshot.util';
import { CIBIL_GRADE_SET, type CibilGrade } from '../../../common/cibil/cibil-credit-assessment.engine';
import {
  exportNumberRangeBounds,
  matchesExportTextFilter,
  parseExportDatetimeRange,
  parseExportMultiSelect,
  parseExportNumberRange,
  requireAtLeastOneExportFilter,
} from '../../../common/xlsx/export-row-filter.util';
import type { ExportApplicationsQueryDto, ListApplicationsQueryDto } from '../los-data.controller';

function displayName(name: string, custom: string | null): string {
  return (custom?.trim() || name).trim();
}

function resolveCustomerEmail(
  applicationEmail?: string | null,
  leadEmail?: string | null,
): string | null {
  return applicationEmail?.trim() || leadEmail?.trim() || null;
}

function mapLeadRejectionReason(
  reason: { name: string } | null | undefined,
  applicationStatusName?: string,
): { code: string; label: string } | null {
  const mapped = toRejectionReasonDto(reason ?? null);
  if (mapped) return mapped;
  if (applicationStatusName === APPLICATION_STATUS.PENNYDROP_FAILED) {
    return toRejectionReasonDto({ name: REJECTION_REASON.PENNYDROP_FAILED });
  }
  return null;
}

const loanDocumentApplicationSelect = {
  id: true,
  uuid: true,
  applicationNumber: true,
  customerId: true,
  details: {
    select: {
      emailId: true,
      emailVerificationType: true,
      loanDocumentsAcceptedAt: true,
      loanDocumentsAcceptedIp: true,
      keyFactPdfRelativePath: true,
      keyFactEsigned: true,
      keyFactDisbursementPdfRelativePath: true,
      keyFactDisbursementEsigned: true,
      loanAgreementPdfRelativePath: true,
      kfsLender: true,
      selectedLoanAmount: true,
      interestRate: true,
      processingFeePercentage: true,
      gstPercentage: true,
      expectedRepaymentDays: true,
      expectedRepaymentDate: true,
      reasonForLoan: { select: { name: true } },
    },
  },
  customer: { select: { id: true, uuid: true, mobileNumber: true } },
  lead: {
    select: {
      leadDetail: {
        select: {
          panNumber: true,
          fullName: true,
          addressLine1: true,
          addressLine2: true,
          pincode: true,
          city: { select: { name: true } },
        },
      },
    },
  },
  loanAccount: { select: { id: true } },
} as const;

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function pickAadhaarString(formJson: unknown, keys: string[]): string | null {
  return pickDigilockerAadhaarString(formJson, keys);
}

function formatAadhaarDob(d: Date | null): string | null {
  if (!d) return null;
  return d.toISOString().slice(0, 10);
}

const AADHAAR_KYC_SERVICE_NAMES = [
  'aadhaar-download',
  'digilocker-download-aadhaar',
  'digilocker-generate-url',
  'xml-generate-otp',
  'xml-download',
] as const;

function aadhaarKycServiceNames(): string[] {
  const names = new Set<string>(AADHAAR_KYC_SERVICE_NAMES);
  for (const envName of [
    process.env.TENACIO_DIGILOCKER_AUDIT_SERVICE,
    process.env.TENACIO_DIGILOCKER_SERVICE,
    process.env.TENACIO_AADHAAR_DOWNLOAD_AUDIT_SERVICE,
    process.env.TENACIO_AADHAAR_DOWNLOAD_SERVICE,
    process.env.TENACIO_AADHAAR_XML_OTP_AUDIT_SERVICE,
    process.env.TENACIO_AADHAAR_XML_OTP_SERVICE,
    process.env.TENACIO_AADHAAR_XML_DOWNLOAD_AUDIT_SERVICE,
    process.env.TENACIO_AADHAAR_XML_DOWNLOAD_SERVICE,
  ]) {
    const extra = envName?.trim();
    if (extra) names.add(extra);
  }
  return [...names];
}

type LosAadhaarDownloadLogItem = {
  id: string;
  uuid: string;
  providerName: string;
  serviceName: string;
  requestMethod: string;
  requestPath: string | null;
  httpStatus: number | null;
  requestedAt: string;
  respondedAt: string;
  durationMs: number;
  outcome: 'success' | 'failure';
  errorMessage: string | null;
};

function unwrapVendorAuditPayload(payload: unknown): unknown {
  if (!isRecord(payload)) return payload;
  if (payload.parsed != null) return payload.parsed;
  return payload;
}

/** True only when DigiLocker Aadhaar was accepted — not a vendor-attempt / identity-mismatch row. */
function isAcceptedAadhaarCapture(
  formJson: unknown,
  verifiedAt?: Date | null,
  photoPath?: string | null,
): boolean {
  if (extractDigilockerIdentityMismatch(formJson)) return false;
  if (isRecord(formJson) && formJson._vendorAttempt === true) return false;
  if (verifiedAt) return true;
  if (isDigilockerAadhaarCaptureComplete(formJson)) return true;
  return !formJson && Boolean(photoPath?.trim());
}

function resolveAadhaarKycType(
  column: number | string | null | undefined,
  formJson: unknown,
): AadhaarKycType | null {
  const fromColumn = parseAadhaarKycType(column);
  if (fromColumn) return fromColumn;
  if (isRecord(formJson)) {
    const fromJson =
      parseAadhaarKycType(formJson._aadhaarKycType) ?? parseAadhaarKycType(formJson._aadhaarKycProcess);
    if (fromJson) return fromJson;
  }
  if (formJson != null) return AADHAAR_KYC_TYPE.DIGILOCKER;
  return null;
}

function buildLosAadhaarDetail(
  formJson: unknown,
  storedType?: number | string | null,
): {
  fullName: string | null;
  dateOfBirth: string | null;
  gender: string | null;
  address: string | null;
  maskedAadhaar: string | null;
  aadhaarKycType: AadhaarKycType | null;
  aadhaarKycProcess: 'DIGILOCKER' | 'OTP' | null;
  aadhaarKycProcessLabel: 'DigiLocker' | 'OTP based';
  reusedFromPrior: boolean;
} | null {
  if (!isRecord(formJson)) return null;

  const identity = extractProfileFromDigilockerFormJson(formJson);
  const gender = pickAadhaarString(formJson, ['gender', 'Gender']);
  const maskedAadhaar = pickAadhaarString(formJson, [
    'maskedAadhaar',
    'masked_aadhaar',
    'maskedaadhaar',
    'uid',
    'aadhaarNumber',
    'aadhaar_number',
    'aadhaar',
  ]);
  const addressBag = isRecord(formJson.address) ? formJson.address : formJson;
  const addressParts = [
    pickAadhaarString(formJson, ['fullAddress', 'full_address', 'residentAddress', 'resident_address']),
    typeof formJson.address === 'string' ? formJson.address.trim() : null,
    pickAadhaarString(addressBag, ['house', 'houseNo', 'house_no']),
    pickAadhaarString(addressBag, ['street', 'streetName', 'street_name', 'loc']),
    pickAadhaarString(addressBag, ['landmark']),
    pickAadhaarString(addressBag, ['locality', 'vtc', 'villageTownCity', 'city']),
    pickAadhaarString(addressBag, ['district', 'dist']),
    pickAadhaarString(addressBag, ['state']),
    pickAadhaarString(addressBag, ['pincode', 'pin', 'pinCode']),
  ].filter((part): part is string => Boolean(part));
  const address = addressParts.length > 0 ? [...new Set(addressParts)].join(', ') : null;

  if (
    !identity.fullName &&
    !identity.dateOfBirth &&
    !gender &&
    !maskedAadhaar &&
    !address
  ) {
    return null;
  }

  const aadhaarKycType = resolveAadhaarKycType(storedType, formJson);
  return {
    fullName: formatLosPersonName(identity.fullName),
    dateOfBirth: formatAadhaarDob(identity.dateOfBirth),
    gender,
    address,
    maskedAadhaar,
    aadhaarKycType,
    aadhaarKycProcess: aadhaarKycType === AADHAAR_KYC_TYPE.OTP ? 'OTP' : aadhaarKycType ? 'DIGILOCKER' : null,
    aadhaarKycProcessLabel: aadhaarKycTypeLabel(aadhaarKycType),
    reusedFromPrior: isAadhaarReusedFromPrior(formJson),
  };
}

function buildLosAadhaarIdentityFailure(params: {
  formJson: unknown;
  vendor: unknown;
  leadFullName: string | null;
  leadDateOfBirth: Date | null;
  leadGender: string | null;
  kycFailed: boolean;
  aadhaarFetched: boolean;
}): AadhaarIdentityFailureDetail | null {
  const stored = extractDigilockerIdentityMismatch(params.formJson);
  const nameReview = extractAadhaarNameMismatchReview(params.formJson);
  if (!params.aadhaarFetched && !stored && !nameReview) return null;
  if (!params.kycFailed && !stored && !nameReview) return null;
  return describeAadhaarIdentityFailure({
    leadFullName: params.leadFullName,
    leadDateOfBirth: params.leadDateOfBirth,
    leadGender: params.leadGender,
    vendor: params.vendor ?? params.formJson,
    storedReason:
      stored?.reason ??
      nameReview?.reason ??
      (params.kycFailed && params.aadhaarFetched ? 'recorded_kyc_failed' : null),
    storedMessage:
      stored?.message ??
      nameReview?.message ??
      (params.kycFailed && params.aadhaarFetched
        ? 'Aadhaar was fetched from DigiLocker, but this application was marked KYC failed.'
        : null),
  });
}

function maskBankDetails(bankName: string | null | undefined, accountNumber: string | null | undefined, ifscCode: string | null | undefined): string | null {
  const bank = bankName?.trim();
  const tail = accountNumber?.replace(/\D/g, '').slice(-4);
  const ifsc = ifscCode?.trim().toUpperCase();
  if (bank && tail && ifsc) return `${bank} ••••${tail} (${ifsc})`;
  if (bank && tail) return `${bank} ••••${tail}`;
  if (bank && ifsc) return `${bank} (${ifsc})`;
  if (bank) return bank;
  if (tail && ifsc) return `••••${tail} (${ifsc})`;
  if (tail) return `Account ••••${tail}`;
  if (ifsc) return ifsc;
  return null;
}

function applicationKycStatusLabel(code: number): string {
  switch (code) {
    case 0:
      return 'Not done';
    case 1:
      return 'Completed';
    case 2:
      return 'Failed';
    case 3:
      return 'Technical issue';
    default:
      return `Unknown (${code})`;
  }
}

function panVerifiedStatusLabel(code: number): string {
  switch (code) {
    case PAN_VERIFIED.NOT_CHECKED:
      return 'Not checked';
    case PAN_VERIFIED.VERIFIED:
      return 'Verified';
    case PAN_VERIFIED.NOT_VERIFIED:
      return 'Not verified';
    case PAN_VERIFIED.API_FAILURE:
      return 'API failure';
    case PAN_VERIFIED.API_DISABLED:
      return 'Disabled';
    default:
      return `Unknown (${code})`;
  }
}

function bureauFetchedStatusLabel(code: number): string {
  switch (code) {
    case BUREAU_FETCHED.NOT_FETCHED:
      return 'Not fetched';
    case BUREAU_FETCHED.SUCCESS:
      return 'Fetched';
    case BUREAU_FETCHED.FAILED:
      return 'Failed';
    default:
      return `Unknown (${code})`;
  }
}

const APPLICATION_DUMP_STAGE_ORDER = [
  { id: 'profile', label: 'Profile' },
  { id: 'credit', label: 'PAN & bureau' },
  { id: 'loan', label: 'Loan offer' },
  { id: 'email', label: 'Email verification' },
  { id: 'letter', label: 'Sanction letter' },
  { id: 'digilockerKyc', label: 'Aadhaar KYC' },
  { id: 'livenessKyc', label: 'Liveness KYC' },
  { id: 'bank', label: 'Bank details' },
  { id: 'refs', label: 'References' },
  { id: 'esign', label: 'eSign' },
  { id: 'autoApproved', label: 'Auto Approved' },
  { id: 'review', label: 'Review' },
  { id: 'approved', label: 'Approved' },
  { id: 'disbursed', label: 'Disbursed' },
] as const;

function dumpApplicationStageLabel(input: {
  statusCode: string;
  statusLabel: string;
  kycStatus: number;
  kycStatusLabel: string;
  kycCompletedAt: string | null;
  emailVerifiedAt: string | null;
  loanDocumentsReviewedAt: string | null;
  loanDocumentsAcceptedAt: string | null;
  livenessPassed?: boolean;
  aadhaarKycCompleted?: boolean;
  selfieCaptured?: boolean;
  selectedLoanAmount: string | null;
  referencesCount: number;
  bankAccountNumber: string | null;
  disbursedAt: string | null;
  fullName: string | null;
  leadStatusCode: string;
  leadStatusLabel: string;
  leadStatusNote?: string | null;
  panVerified: number;
  bureauFetched: number;
  nameMatchPendingReview?: boolean;
  isAutoApproved?: boolean;
}): string {
  const leadRejected = input.leadStatusCode.toUpperCase() === 'REJECTED';
  const appRejected = input.statusCode.toUpperCase().includes('REJECT');
  const kycFailed = input.statusCode.toUpperCase() === 'KYC_FAILED' || input.kycStatus === 2;
  const pennyFailed = input.statusCode.toUpperCase() === 'PENNYDROP_FAILED';

  if (leadRejected || appRejected || kycFailed || pennyFailed) {
    if (input.leadStatusCode.toUpperCase().includes('REJECT')) return input.leadStatusLabel;
    if (input.statusCode.toUpperCase().includes('REJECT')) return input.statusLabel;
    if (input.statusCode.toUpperCase() === 'KYC_FAILED') return input.kycStatusLabel;
    if (pennyFailed) return input.statusLabel || BANK_DETAIL_FAILED_NOTE;
    return 'Rejected';
  }

  if (
    (input.leadStatusNote?.trim().toLowerCase() === BANK_DETAIL_FAILED_NOTE.toLowerCase() ||
      input.leadStatusNote?.trim().toLowerCase() === PENNY_DROP_FAILED_NOTE.toLowerCase()) &&
    !input.bankAccountNumber
  ) {
    return BANK_DETAIL_FAILED_NOTE;
  }

  const aadhaarDone = Boolean(input.aadhaarKycCompleted);
  const selfieDone = Boolean(input.selfieCaptured);
  const digilockerDone = aadhaarDone && (selfieDone || input.kycStatus === 1);
  const livenessDone = input.livenessPassed === true || (input.kycStatus === 1 && input.kycCompletedAt != null);

  const status = input.statusCode.toUpperCase();
  const esignDone = Boolean(input.loanDocumentsAcceptedAt);
  const isAutoPath = Boolean(input.isAutoApproved) || status === 'AUTO_APPROVED';
  const approvedDone =
    status === 'APPROVED' ||
    status === 'DISBURSAL_INPROCESS' ||
    status === 'DISBURSAL_FAILED' ||
    status === 'DISBURSED' ||
    Boolean(input.disbursedAt);
  // A leftover loan_account.disbursed_at must not mark the stage done when payout failed / is in flight.
  const disbursedDone =
    status === 'DISBURSED' ||
    status === 'ACTIVE' ||
    (Boolean(input.disbursedAt) && status !== 'DISBURSAL_FAILED' && status !== 'DISBURSAL_INPROCESS');

  if (status === 'DISBURSAL_FAILED' || status === 'DISBURSAL_INPROCESS') {
    return input.statusLabel;
  }

  const doneById: Record<string, boolean> = {
    profile: Boolean(input.fullName?.trim()),
    credit: input.panVerified === PAN_VERIFIED.VERIFIED && input.bureauFetched === BUREAU_FETCHED.SUCCESS,
    loan: Boolean(input.selectedLoanAmount),
    email: Boolean(input.emailVerifiedAt),
    letter: Boolean(input.loanDocumentsReviewedAt ?? input.loanDocumentsAcceptedAt),
    digilockerKyc: digilockerDone,
    livenessKyc: livenessDone,
    bank: Boolean(input.bankAccountNumber || input.disbursedAt) && !input.nameMatchPendingReview,
    refs: input.referencesCount >= 2,
    esign: esignDone,
    autoApproved: isAutoPath,
    review: approvedDone,
    approved: approvedDone,
    disbursed: disbursedDone,
  };

  const active = APPLICATION_DUMP_STAGE_ORDER.find((stage) => {
    if (stage.id === 'autoApproved') return esignDone && isAutoPath && !doneById.autoApproved;
    if (stage.id === 'review') return esignDone && !isAutoPath && !doneById.review;
    if (stage.id === 'approved' || stage.id === 'disbursed') {
      return esignDone && !doneById[stage.id];
    }
    return !doneById[stage.id];
  });
  return active?.label ?? input.statusLabel;
}

function dumpApplicationStatusLabel(input: {
  leadStatusCode: string;
  leadStatusLabel: string;
  statusLabel: string;
}): string {
  if (input.leadStatusCode.toUpperCase().includes('REJECT')) return input.leadStatusLabel;
  return input.statusLabel;
}

function toExcelDate(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const parsed = new Date(iso);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

function toExcelNumber(value: string | number | null | undefined): number | null {
  if (value == null || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Batch size for the export's cursor-paged fetch. */
const EXPORT_BATCH_SIZE = 100;

const DOCUMENT_PILE_STAGES = new Set([
  'Email verification',
  'Sanction letter',
  'Aadhaar KYC',
  'Liveness KYC',
  'Bank details',
  'References',
  'eSign',
]);

const TERMINAL_QUEUE_STATUSES = ['DISBURSED', 'CANCELLED', 'ACTIVE', 'DISBURSAL_INPROCESS'];
const READY_QUEUE_STATUSES = ['APPROVED', 'DISBURSAL_FAILED'];
const NEEDS_QUEUE_STATUSES = ['IN_REVIEW', 'AUTO_APPROVED', 'INTERNAL_ERROR'];
/** How long Needs/Ready badge counts are shared between queue calls. */
const PILE_COUNTS_TTL_MS = 10_000;

type QueueStatusIds = {
  needs: number[];
  ready: number[];
  documents: number[];
  closedLead: number[];
};

type AadhaarFlagRow = {
  customer_id: bigint;
  aadhaar_verified_at: Date | null;
  aadhaar_photo_path: string | null;
  has_data: number | bigint;
  name_mismatch: string | null;
  vendor_attempt: string | null;
  identity_mismatch: string | null;
};

function jsonFlag(value: string | null | undefined): boolean {
  if (value == null) return false;
  const text = String(value).trim().toLowerCase();
  return text === 'true' || text === '1';
}

/** Enough of `aadhaar_data` for the list flags. The rest of the JSON stays in MySQL. */
function syntheticAadhaarData(row: AadhaarFlagRow): Record<string, boolean> | null {
  if (Number(row.has_data) === 0) return null;
  const data: Record<string, boolean> = {};
  if (jsonFlag(row.vendor_attempt)) data._vendorAttempt = true;
  if (jsonFlag(row.identity_mismatch)) data._identityMismatch = true;
  if (jsonFlag(row.name_mismatch)) data._nameMismatchPendingReview = true;
  return data;
}

function applicationQueuePile(app: {
  statusCode: string;
  leadStatusCode: string;
  nameMatchPendingReview?: boolean;
  aadhaarNameMatchPendingReview?: boolean;
  stage: string;
}): 'needs' | 'documents' | 'ready' | null {
  const lead = app.leadStatusCode.toUpperCase();
  const code = app.statusCode.toUpperCase();
  if (lead.includes('REJECT') || code.includes('REJECT') || code === 'KYC_FAILED' || code === 'PENNYDROP_FAILED') {
    return null;
  }
  if (
    code === 'DISBURSED' ||
    code === 'CANCELLED' ||
    code === 'ACTIVE' ||
    code === 'DISBURSAL_INPROCESS'
  ) {
    return null;
  }
  if (code === 'APPROVED' || code === 'DISBURSAL_FAILED') return 'ready';
  if (
    code === 'IN_REVIEW' ||
    code === 'AUTO_APPROVED' ||
    code === 'INTERNAL_ERROR' ||
    app.nameMatchPendingReview ||
    app.aadhaarNameMatchPendingReview
  ) {
    return 'needs';
  }
  if (DOCUMENT_PILE_STAGES.has(app.stage)) return 'documents';
  return null;
}

const APPLICATION_DUMP_HEADERS = [
  'Lead ID',
  'Application ID',
  'Name',
  'Mobile',
  'Email',
  'CIBIL score',
  'Grade',
  'Customer type',
  'NBFC',
  'Eligible loan amount',
  'Selected loan amount',
  'Repay date',
  'Repayment amount',
  'Processing fee %',
  'Processing fee amount',
  'Bank details',
  'Stage',
  'Status',
  'Lead status',
  'Rejection reason',
  'Rejection note',
  'KYC status',
  'PAN verified',
  'Bureau fetched',
  'Created',
  'Last modified',
  'Disbursed at',
  'Application UUID',
  'Customer UUID',
  'Lead UUID',
] as const;

@Injectable()
export class LosApplicationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly customerTypeService: CustomerTypeService,
    private readonly bureauReportPdf: BureauReportPdfService,
    private readonly kycFiles: KycFilesService,
    private readonly loanDocs: LoanDocumentApplicationService,
    private readonly cibilCreditAssessment: CibilCreditAssessmentService,
    private readonly kycCompletion: KycCompletionService,
    private readonly livenessVideoIdentity: KycLivenessVideoIdentityService,
    private readonly losCheckCibil: LosCheckCibilService,
    private readonly pennyDropVendors: PennyDropVendorService,
    private readonly sms: SmsService,
  ) {}

  private applicationQueueWhere(
    extraWhere?: Prisma.ApplicationWhereInput,
  ): Prisma.ApplicationWhereInput {
    return {
      lead: { isInternalTesting: false },
      ...(extraWhere ?? {}),
    };
  }

  private readonly applicationListInclude = {
    customer: {
      select: {
        uuid: true,
        mobileNumber: true,
        customerKycs: {
          orderBy: [{ aadhaarVerifiedAt: 'desc' }, { createdAt: 'desc' }],
          take: 10,
          select: { aadhaarVerifiedAt: true, aadhaarPhotoPath: true, aadhaarData: true },
        },
      },
    },
    lead: {
      select: {
        uuid: true,
        leadNumber: true,
        customerType: { select: { customerTypeKey: true, displayName: true } },
        leadStatusNote: true,
        leadDetail: {
          select: {
            fullName: true,
            panVerified: true,
            bureauFetched: true,
            emailId: true,
            bureauReport: {
              select: {
                cibilScore: true,
                cibilCreditAssessment: { select: { category: true } },
              },
            },
          },
        },
        leadStatus: { select: { name: true, displayName: true } },
        rejectionReason: { select: { name: true } },
      },
    },
    applicationStatus: { select: { name: true, displayName: true } },
    details: {
      select: {
        selectedLoanAmount: true,
        processingFeePercentage: true,
        gstPercentage: true,
        expectedRepaymentDays: true,
        expectedRepaymentDate: true,
        bankAccountNumber: true,
        ifscCode: true,
        bankName: true,
        interestRate: true,
        emailId: true,
        emailVerifiedAt: true,
        loanDocumentsReviewedAt: true,
        loanDocumentsAcceptedAt: true,
        kfsLender: true,
      },
    },
    kyc: {
      select: {
        kycStatus: true,
        kycCompletedAt: true,
        livenessPassed: true,
        livenessSelfiePath: true,
      },
    },
    _count: { select: { references: true } },
    loanAccount: {
      select: {
        totalRepaymentAmount: true,
        loanMaturityDate: true,
        disbursedAt: true,
      },
    },
  } satisfies Prisma.ApplicationInclude;

  private toApplicationListItem(
    application: Prisma.ApplicationGetPayload<{ include: LosApplicationService['applicationListInclude'] }>,
    liveRepayDate: Date | null,
  ) {
    const loanAccount = application.loanAccount;
      const customerType = application.lead.customerType.customerTypeKey;
      const customerTypeLabel = application.lead.customerType.displayName;
      const appDetails = loanAccount
        ? application.details
        : overlayLiveRepaymentDueDateIfSelected(application.details, liveRepayDate) ?? application.details;
      const fees = computeFeeAmountsFromLoanDetail(appDetails, {
        preferStoredTenure: loanAccount != null,
      });
      const kycStatus = application.kyc?.kycStatus ?? 0;
      const customerAadhaar = pickCustomerAadhaarForLos(application.customer.customerKycs, {
        applicationCreatedAt: application.createdAt,
        applicationKycStatus: kycStatus,
      });
      const repaymentAmount =
        loanAccount?.totalRepaymentAmount?.toString()
        ?? (fees.repaymentAmount != null ? fees.repaymentAmount.toFixed(2) : null);
      const eligibleLoanAmount = application.preApprovedLoanAmount?.toString() ?? null;

      return {
        uuid: application.uuid,
        applicationNumber: application.applicationNumber,
        leadId: Number(application.leadId),
        leadNumber: application.lead.leadNumber,
        customerUuid: application.customer.uuid,
        leadUuid: application.lead.uuid,
        mobileNumber: application.customer.mobileNumber,
        email: resolveCustomerEmail(appDetails?.emailId, application.lead.leadDetail?.emailId),
        fullName: formatLosPersonName(application.lead.leadDetail?.fullName),
        cibilScore: application.lead.leadDetail?.bureauReport?.cibilScore ?? null,
        cibilCreditAssessmentCategory: application.lead.leadDetail?.bureauReport?.cibilCreditAssessment?.category ?? null,
        customerType,
        customerTypeLabel: customerTypeLabel,
        ...nbfcPartnerFromCode(appDetails?.kfsLender),
        eligibleLoanAmount,
        selectedLoanAmount: appDetails?.selectedLoanAmount?.toString() ?? null,
        repayDate: loanAccount
          ? loanAccount.loanMaturityDate.toISOString().slice(0, 10)
          : appDetails?.expectedRepaymentDate?.toISOString().slice(0, 10) ?? null,
        repaymentAmount,
        emi: repaymentAmount,
        processingFeePercent: appDetails?.processingFeePercentage?.toString() ?? null,
        processingFeeAmount: fees.processingFeeAmount != null ? fees.processingFeeAmount.toFixed(2) : null,
        bankDetails: maskBankDetails(
          appDetails?.bankName,
          appDetails?.bankAccountNumber,
          appDetails?.ifscCode,
        ),
        statusCode: application.applicationStatus.name,
        statusLabel: displayName(application.applicationStatus.name, application.applicationStatus.displayName),
        autoApprovedAt: application.autoApprovedAt?.toISOString() ?? null,
        isAutoApproved: application.autoApprovedAt != null,
        nameMatchPendingReview: isBankNameMatchReviewPending({
          statusName: application.applicationStatus.name,
          statusNote: application.applicationStatusNote,
        }),
        aadhaarNameMatchPendingReview: isAadhaarNameMismatchPendingReview(customerAadhaar?.aadhaarData),
        leadStatusCode: application.lead.leadStatus.name,
        leadStatusLabel: displayName(application.lead.leadStatus.name, application.lead.leadStatus.displayName),
        leadRejectionReason: mapLeadRejectionReason(
          application.lead.rejectionReason,
          application.applicationStatus.name,
        ),
        leadStatusNote: application.lead.leadStatusNote?.trim() || null,
        kycStatus,
        kycStatusLabel: applicationKycStatusLabel(kycStatus),
        kycCompleted: kycStatus === 1,
        kycCompletedAt: application.kyc?.kycCompletedAt?.toISOString() ?? null,
        emailVerifiedAt: appDetails?.emailVerifiedAt?.toISOString() ?? null,
        loanDocumentsReviewedAt: appDetails?.loanDocumentsReviewedAt?.toISOString() ?? null,
        loanDocumentsAcceptedAt: appDetails?.loanDocumentsAcceptedAt?.toISOString() ?? null,
        livenessPassed: application.kyc?.livenessPassed ?? false,
        aadhaarKycCompleted: isAcceptedAadhaarCapture(
          customerAadhaar?.aadhaarData,
          customerAadhaar?.aadhaarVerifiedAt,
          customerAadhaar?.aadhaarPhotoPath,
        ),
        selfieCaptured: Boolean(application.kyc?.livenessSelfiePath?.trim()),
        referencesCount: application._count.references,
        bankAccountNumber: appDetails?.bankAccountNumber ?? null,
        disbursedAt: loanAccount?.disbursedAt?.toISOString() ?? null,
        panVerified: application.lead.leadDetail?.panVerified ?? 0,
        bureauFetched: application.lead.leadDetail?.bureauFetched ?? 0,
        createdAt: application.createdAt.toISOString(),
        updatedAt: application.updatedAt.toISOString(),
      };
  }

  /**
   * One page of the Applications queue. Column filters that map to columns are applied in SQL.
   * Stage, rejection reason, and the blank-name label are applied after mapping, same as the export.
   * Aadhaar JSON is not selected; capture and name-match flags come from JSON_EXTRACT on the page only.
   *
   * Needs is status-id indexed (`IN_REVIEW` / `AUTO_APPROVED` / `INTERNAL_ERROR`) —
   * no full-table `customer_kyc` JSON scan. The Documents badge is not on this critical path:
   * a warm count is returned, otherwise the client loads it from `GET /applications/piles`.
   * Exact stage membership runs only when listing the Documents pile.
   */
  async listApplications(query: ListApplicationsQueryDto = {}) {
    const pageSize = Math.min(500, Math.max(1, query.pageSize ?? 50));
    const requestedPage = Math.max(1, query.page ?? 1);
    const sortDir = query.sortDir === 'asc' ? 'asc' : 'desc';
    const sortBy = query.sortBy?.trim() || 'created';
    const pile = query.pile ?? null;
    const exportWhere = await this.buildExportWhere(query);
    const columnWhere = this.applicationQueueWhere(exportWhere);
    const derived = Boolean(query.stage?.trim() || query.reason?.trim() || query.name?.trim());
    const memorySort = sortBy === 'stage' || sortBy === 'email' || sortBy === 'reason';

    if (derived || memorySort) {
      const rows = await this.prisma.read.application.findMany({
        where: columnWhere,
        orderBy: this.applicationOrderBy(sortBy, sortDir),
        include: this.queueInclude(),
      });
      let items = this.applyDerivedQueueFilters(await this.mapQueueRows(rows), query);
      const piles = this.countPiles(items);
      if (pile) items = items.filter((item) => applicationQueuePile(item) === pile);
      if (memorySort) items = this.sortQueueItems(items, sortBy, sortDir);
      return this.pageQueueItems(items, requestedPage, pageSize, piles);
    }

    const ids = await this.queueStatusIds();
    const needsWhere = this.pileWhere(exportWhere, ids.needs, ids.closedLead);
    const readyWhere = this.pileWhere(exportWhere, ids.ready, ids.closedLead);

    if (pile === 'documents') {
      const [documentIds, { needs, ready }] = await Promise.all([
        this.documentPileApplicationIdsCached(exportWhere, ids, sortBy, sortDir),
        this.pileCounts(exportWhere, ids),
      ]);
      const documents = documentIds.length;
      const totalPages = Math.max(1, Math.ceil(documents / pageSize));
      const page = Math.min(requestedPage, totalPages);
      const pageIds =
        documents === 0 ? [] : documentIds.slice((page - 1) * pageSize, page * pageSize);
      this.rememberDocuments(this.documentsCacheKey(exportWhere, ids), documents);
      return {
        items: await this.hydrateQueuePage(pageIds),
        page,
        pageSize,
        total: documents,
        totalPages,
        piles: { needs, documents, ready },
      };
    }

    const pageWhere =
      pile === 'needs' ? needsWhere : pile === 'ready' ? readyWhere : columnWhere;
    const skip = (requestedPage - 1) * pageSize;
    const documentsKey = this.documentsCacheKey(exportWhere, ids);
    const documents = this.cachedDocuments(documentsKey);
    if (documents.fresh == null) {
      void this.loadDocumentsCount(documentsKey, () =>
        this.countDocumentPile(exportWhere, ids),
      ).catch(() => undefined);
    }

    const [{ needs, ready }, filteredTotalOrNull, provisionalIds] = await Promise.all([
      this.pileCounts(exportWhere, ids),
      pile === 'needs' || pile === 'ready'
        ? Promise.resolve(null)
        : this.prisma.read.application.count({ where: pageWhere }),
      this.queuePageIds(pageWhere, sortBy, sortDir, skip, pageSize),
    ]);

    const filteredTotal =
      pile === 'needs' ? needs : pile === 'ready' ? ready : (filteredTotalOrNull as number);
    const totalPages = Math.max(1, Math.ceil(filteredTotal / pageSize));
    const page = Math.min(requestedPage, totalPages);
    const pageIds =
      page === requestedPage || filteredTotal === 0
        ? provisionalIds
        : await this.queuePageIds(pageWhere, sortBy, sortDir, (page - 1) * pageSize, pageSize);

    return {
      items: await this.hydrateQueuePage(pageIds),
      page,
      pageSize,
      total: filteredTotal,
      totalPages,
      piles: { needs, documents: documents.fresh ?? documents.known, ready },
    };
  }

  /** Badge counts only. The list call does not wait on the Documents candidate count. */
  async applicationPileCounts(query: ListApplicationsQueryDto = {}) {
    const exportWhere = await this.buildExportWhere(query);
    const ids = await this.queueStatusIds();
    const documentsKey = this.documentsCacheKey(exportWhere, ids);
    const [{ needs, ready }, documents] = await Promise.all([
      this.pileCounts(exportWhere, ids),
      this.loadDocumentsCount(documentsKey, () => this.countDocumentPile(exportWhere, ids)),
    ]);
    return { needs, documents, ready };
  }

  /** List include without `customer_kyc.aadhaar_data`. Export keeps the full JSON include. */
  private queueInclude() {
    return {
      ...this.applicationListInclude,
      customer: {
        select: {
          uuid: true,
          mobileNumber: true,
        },
      },
    };
  }

  /**
   * One lead join: not internal testing, and not a rejected/blacklisted lead.
   * Status membership is `application_status_id IN (...)`, which can use the status index.
   */
  private pileWhere(
    exportWhere: Prisma.ApplicationWhereInput,
    statusIds: number[],
    closedLeadIds: number[],
  ): Prisma.ApplicationWhereInput {
    return {
      applicationStatusId: { in: statusIds.length > 0 ? statusIds : [-1] },
      lead: {
        isInternalTesting: false,
        ...(closedLeadIds.length > 0 ? { leadStatusId: { notIn: closedLeadIds } } : {}),
      },
      ...(Object.keys(exportWhere).length > 0 ? { AND: [exportWhere] } : {}),
    };
  }

  private applicationOrderBy(
    sortBy: string,
    sortDir: 'asc' | 'desc',
  ): Prisma.ApplicationOrderByWithRelationInput[] {
    const primary: Prisma.ApplicationOrderByWithRelationInput = (() => {
      switch (sortBy) {
        case 'app-id':
          return { applicationNumber: sortDir };
        case 'name':
          return { lead: { leadDetail: { fullName: sortDir } } };
        case 'mobile':
          return { customer: { mobileNumber: sortDir } };
        case 'cibil':
          return { lead: { leadDetail: { bureauReport: { cibilScore: sortDir } } } };
        case 'grade':
          return { lead: { leadDetail: { bureauReport: { cibilCreditAssessment: { category: sortDir } } } } };
        case 'customerType':
          return { lead: { customerType: { customerTypeKey: sortDir } } };
        case 'loan':
          return { details: { selectedLoanAmount: sortDir } };
        case 'status':
          return { applicationStatus: { displayName: sortDir } };
        case 'reasonNote':
          return { lead: { leadStatusNote: sortDir } };
        case 'modified':
          return { updatedAt: sortDir };
        case 'created':
        default:
          return { createdAt: sortDir };
      }
    })();
    return [primary, { id: 'desc' }];
  }

  /** Fields needed to derive stage / pile — not the full Applications-table row. */
  private readonly queuePileLeanSelect = {
    id: true,
    customerId: true,
    createdAt: true,
    applicationStatusNote: true,
    autoApprovedAt: true,
    applicationStatus: { select: { name: true, displayName: true } },
    lead: {
      select: {
        leadStatusNote: true,
        leadDetail: {
          select: {
            fullName: true,
            panVerified: true,
            bureauFetched: true,
          },
        },
        leadStatus: { select: { name: true, displayName: true } },
      },
    },
    details: {
      select: {
        selectedLoanAmount: true,
        emailVerifiedAt: true,
        loanDocumentsReviewedAt: true,
        loanDocumentsAcceptedAt: true,
        bankAccountNumber: true,
      },
    },
    kyc: {
      select: {
        kycStatus: true,
        kycCompletedAt: true,
        livenessPassed: true,
        livenessSelfiePath: true,
      },
    },
    _count: { select: { references: true } },
    loanAccount: { select: { disbursedAt: true } },
  } satisfies Prisma.ApplicationSelect;

  private queueIdsCache: { at: number; value: QueueStatusIds } | null = null;

  private documentsBadgeCache = new Map<string, { at: number; value: number }>();

  private documentsCountInflight = new Map<string, Promise<number>>();

  private documentIdsCache = new Map<
    string,
    { at: number; promise: Promise<bigint[]> }
  >();

  private liveRepayDateCache: { at: number; date: Date } | null = null;

  private pileCountsCache = new Map<
    string,
    { at: number; promise: Promise<{ needs: number; ready: number }> }
  >();

  private cacheKey(value: unknown): string {
    return JSON.stringify(value, (_key, nested) =>
      typeof nested === 'bigint' ? nested.toString() : nested,
    );
  }

  private async queueStatusIds(): Promise<QueueStatusIds> {
    const now = Date.now();
    if (this.queueIdsCache && now - this.queueIdsCache.at < 10 * 60_000) {
      return this.queueIdsCache.value;
    }
    const [applicationStatuses, leadStatuses] = await Promise.all([
      this.prisma.read.applicationStatus.findMany({ select: { id: true, name: true } }),
      this.prisma.read.leadStatus.findMany({ select: { id: true, name: true } }),
    ]);
    const applicationId = new Map(applicationStatuses.map((row) => [row.name, row.id]));
    const leadId = new Map(leadStatuses.map((row) => [row.name, row.id]));
    const pick = (names: readonly string[]) =>
      names.flatMap((name) => {
        const id = applicationId.get(name);
        return id == null ? [] : [id];
      });
    const closedApplication = new Set<string>([
      ...TERMINAL_QUEUE_STATUSES,
      ...READY_QUEUE_STATUSES,
      ...NEEDS_QUEUE_STATUSES,
      APPLICATION_STATUS.REJECTED,
      APPLICATION_STATUS.KYC_FAILED,
      APPLICATION_STATUS.PENNYDROP_FAILED,
    ]);
    const value: QueueStatusIds = {
      needs: pick(NEEDS_QUEUE_STATUSES),
      ready: pick(READY_QUEUE_STATUSES),
      documents: applicationStatuses
        .filter((row) => !closedApplication.has(row.name))
        .map((row) => row.id),
      closedLead: [LEAD_STATUS.REJECTED, LEAD_STATUS.BLACKLISTED].flatMap((name) => {
        const id = leadId.get(name);
        return id == null ? [] : [id];
      }),
    };
    this.queueIdsCache = { at: now, value };
    return value;
  }

  private documentsCacheKey(exportWhere: Prisma.ApplicationWhereInput, ids: QueueStatusIds): string {
    return this.cacheKey({
      exportWhere,
      documents: ids.documents,
      closedLead: ids.closedLead,
    });
  }

  private cachedDocuments(key: string): { fresh: number | null; known: number | null } {
    const hit = this.documentsBadgeCache.get(key);
    if (!hit) return { fresh: null, known: null };
    const fresh = Date.now() - hit.at <= 60_000 ? hit.value : null;
    return { fresh, known: hit.value };
  }

  private rememberDocuments(key: string, value: number) {
    this.documentsBadgeCache.set(key, { at: Date.now(), value });
    if (this.documentsBadgeCache.size > 30) {
      const oldest = this.documentsBadgeCache.keys().next().value as string | undefined;
      if (oldest) this.documentsBadgeCache.delete(oldest);
    }
  }

  private loadDocumentsCount(key: string, loader: () => Promise<number>): Promise<number> {
    const { fresh } = this.cachedDocuments(key);
    if (fresh != null) return Promise.resolve(fresh);
    const inflight = this.documentsCountInflight.get(key);
    if (inflight) return inflight;
    const job = loader()
      .then((value) => {
        this.rememberDocuments(key, value);
        this.documentsCountInflight.delete(key);
        return value;
      })
      .catch((error: unknown) => {
        this.documentsCountInflight.delete(key);
        throw error;
      });
    this.documentsCountInflight.set(key, job);
    return job;
  }

  /**
   * Needs + Ready badge counts from one grouped query, shared for a few seconds.
   *
   * The list call and the badge call each counted both piles separately, so one
   * queue load ran four near-identical COUNTs (Sentry N+1 MONEYCASH-BACKEND-5Q).
   * Concurrent and back-to-back calls with the same filters now reuse one result.
   */
  private pileCounts(
    exportWhere: Prisma.ApplicationWhereInput,
    ids: QueueStatusIds,
  ): Promise<{ needs: number; ready: number }> {
    const key = this.cacheKey({ exportWhere, needs: ids.needs, ready: ids.ready, closedLead: ids.closedLead });
    const now = Date.now();
    const cached = this.pileCountsCache.get(key);
    if (cached && now - cached.at < PILE_COUNTS_TTL_MS) return cached.promise;

    const promise = this.countNeedsAndReady(exportWhere, ids);
    this.pileCountsCache.set(key, { at: now, promise });
    // A failed count must not be served from cache.
    promise.catch(() => {
      if (this.pileCountsCache.get(key)?.promise === promise) this.pileCountsCache.delete(key);
    });
    if (this.pileCountsCache.size > 30) {
      const oldest = this.pileCountsCache.keys().next().value as string | undefined;
      if (oldest) this.pileCountsCache.delete(oldest);
    }
    return promise;
  }

  private async countNeedsAndReady(
    exportWhere: Prisma.ApplicationWhereInput,
    ids: QueueStatusIds,
  ): Promise<{ needs: number; ready: number }> {
    const statusIds = [...ids.needs, ...ids.ready];
    if (statusIds.length === 0) return { needs: 0, ready: 0 };

    let perStatus: Array<{ statusId: number; n: number }>;
    if (Object.keys(exportWhere).length === 0 && ids.closedLead.length > 0) {
      const rows = await this.prisma.read.$queryRaw<Array<{ status_id: number; n: bigint }>>(Prisma.sql`
        SELECT a.application_status_id AS status_id, COUNT(*) AS n
        FROM \`application\` a
        INNER JOIN \`lead\` l ON l.id = a.lead_id
        WHERE a.application_status_id IN (${Prisma.join(statusIds)})
          AND l.is_internal_testing = 0
          AND l.lead_status_id NOT IN (${Prisma.join(ids.closedLead)})
        GROUP BY a.application_status_id
      `);
      perStatus = rows.map((row) => ({ statusId: Number(row.status_id), n: Number(row.n) }));
    } else {
      const rows = await this.prisma.read.application.groupBy({
        by: ['applicationStatusId'],
        where: this.pileWhere(exportWhere, statusIds, ids.closedLead),
        _count: { _all: true },
      });
      perStatus = rows.map((row) => ({ statusId: Number(row.applicationStatusId), n: row._count._all }));
    }

    const needsSet = new Set(ids.needs);
    const readySet = new Set(ids.ready);
    let needs = 0;
    let ready = 0;
    for (const { statusId, n } of perStatus) {
      if (needsSet.has(statusId)) needs += n;
      if (readySet.has(statusId)) ready += n;
    }
    return { needs, ready };
  }

  private async countPile(
    exportWhere: Prisma.ApplicationWhereInput,
    statusIds: number[],
    closedLeadIds: number[],
  ): Promise<number> {
    if (statusIds.length === 0) return 0;
    if (Object.keys(exportWhere).length === 0 && closedLeadIds.length > 0) {
      const rows = await this.prisma.read.$queryRaw<Array<{ n: bigint }>>(Prisma.sql`
        SELECT COUNT(*) AS n
        FROM \`application\` a
        INNER JOIN \`lead\` l ON l.id = a.lead_id
        WHERE a.application_status_id IN (${Prisma.join(statusIds)})
          AND l.is_internal_testing = 0
          AND l.lead_status_id NOT IN (${Prisma.join(closedLeadIds)})
      `);
      return Number(rows[0]?.n ?? 0);
    }
    return this.prisma.read.application.count({
      where: this.pileWhere(exportWhere, statusIds, closedLeadIds),
    });
  }

  private async documentPileApplicationIdsCached(
    exportWhere: Prisma.ApplicationWhereInput,
    ids: QueueStatusIds,
    sortBy: string,
    sortDir: 'asc' | 'desc',
  ): Promise<bigint[]> {
    const key = this.cacheKey({ exportWhere, sortBy, sortDir, documents: ids.documents });
    const now = Date.now();
    const cached = this.documentIdsCache.get(key);
    if (cached && now - cached.at < 30_000) return cached.promise;

    const promise = this.documentPileApplicationIds(exportWhere, ids, sortBy, sortDir);
    this.documentIdsCache.set(key, { at: now, promise });
    if (this.documentIdsCache.size > 30) {
      const oldest = this.documentIdsCache.keys().next().value as string | undefined;
      if (oldest) this.documentIdsCache.delete(oldest);
    }
    return promise;
  }

  private async resolveLiveRepayDate(): Promise<Date> {
    const now = Date.now();
    if (this.liveRepayDateCache && now - this.liveRepayDateCache.at < 30_000) {
      return this.liveRepayDateCache.date;
    }
    const date = await resolveRepaymentDueDateUtc(this.prisma.client);
    this.liveRepayDateCache = { at: now, date };
    return date;
  }

  /**
   * Badge count for Documents while listing Needs/Ready.
   * Status-id count joined to lead once. Exact stage membership runs only on the Documents pile.
   */
  private countDocumentPile(
    exportWhere: Prisma.ApplicationWhereInput,
    ids: QueueStatusIds,
  ): Promise<number> {
    return this.countPile(exportWhere, ids.documents, ids.closedLead);
  }

  /**
   * Document-pile IDs in list order. Classifies candidates with a lean select + Aadhaar flag
   * extract — never loads the full queue include just to count or page.
   */
  private async documentPileApplicationIds(
    exportWhere: Prisma.ApplicationWhereInput,
    ids: QueueStatusIds,
    sortBy: string,
    sortDir: 'asc' | 'desc',
  ): Promise<bigint[]> {
    const rows = await this.prisma.read.application.findMany({
      where: this.pileWhere(exportWhere, ids.documents, ids.closedLead),
      orderBy: this.applicationOrderBy(sortBy, sortDir),
      select: this.queuePileLeanSelect,
    });
    if (rows.length === 0) return [];
    const bundles = await this.loadAadhaarBundles(rows.map((row) => row.customerId));
    const matched: bigint[] = [];
    for (const row of rows) {
      const pile = this.leanQueuePile(row, bundles.get(row.customerId.toString()) ?? []);
      if (pile === 'documents') matched.push(row.id);
    }
    return matched;
  }

  private leanQueuePile(
    row: Prisma.ApplicationGetPayload<{ select: LosApplicationService['queuePileLeanSelect'] }>,
    customerKycs: Array<{
      aadhaarVerifiedAt: Date | null;
      aadhaarPhotoPath: string | null;
      aadhaarData: Record<string, boolean> | null;
    }>,
  ): ReturnType<typeof applicationQueuePile> {
    const statusCode = row.applicationStatus.name;
    const statusLabel = displayName(row.applicationStatus.name, row.applicationStatus.displayName);
    const leadStatusCode = row.lead.leadStatus.name;
    const leadStatusLabel = displayName(row.lead.leadStatus.name, row.lead.leadStatus.displayName);
    const kycStatus = row.kyc?.kycStatus ?? 0;
    const customerAadhaar = pickCustomerAadhaarForLos(customerKycs, {
      applicationCreatedAt: row.createdAt,
      applicationKycStatus: kycStatus,
    });
    const nameMatchPendingReview = isBankNameMatchReviewPending({
      statusName: statusCode,
      statusNote: row.applicationStatusNote,
    });
    const aadhaarNameMatchPendingReview = isAadhaarNameMismatchPendingReview(customerAadhaar?.aadhaarData);
    const stageInput = {
      statusCode,
      statusLabel,
      kycStatus,
      kycStatusLabel: applicationKycStatusLabel(kycStatus),
      kycCompletedAt: row.kyc?.kycCompletedAt?.toISOString() ?? null,
      emailVerifiedAt: row.details?.emailVerifiedAt?.toISOString() ?? null,
      loanDocumentsReviewedAt: row.details?.loanDocumentsReviewedAt?.toISOString() ?? null,
      loanDocumentsAcceptedAt: row.details?.loanDocumentsAcceptedAt?.toISOString() ?? null,
      livenessPassed: row.kyc?.livenessPassed ?? false,
      aadhaarKycCompleted: isAcceptedAadhaarCapture(
        customerAadhaar?.aadhaarData,
        customerAadhaar?.aadhaarVerifiedAt,
        customerAadhaar?.aadhaarPhotoPath,
      ),
      selfieCaptured: Boolean(row.kyc?.livenessSelfiePath?.trim()),
      selectedLoanAmount: row.details?.selectedLoanAmount?.toString() ?? null,
      referencesCount: row._count.references,
      bankAccountNumber: row.details?.bankAccountNumber ?? null,
      disbursedAt: row.loanAccount?.disbursedAt?.toISOString() ?? null,
      fullName: formatLosPersonName(row.lead.leadDetail?.fullName),
      leadStatusCode,
      leadStatusLabel,
      leadStatusNote: row.lead.leadStatusNote?.trim() || null,
      panVerified: row.lead.leadDetail?.panVerified ?? 0,
      bureauFetched: row.lead.leadDetail?.bureauFetched ?? 0,
      nameMatchPendingReview,
      isAutoApproved: row.autoApprovedAt != null,
    };
    return applicationQueuePile({
      statusCode,
      leadStatusCode,
      nameMatchPendingReview,
      aadhaarNameMatchPendingReview,
      stage: dumpApplicationStageLabel(stageInput),
    });
  }

  /**
   * Ids for one sorted page. Sorting and paging run on ids only; {@link hydrateQueuePage}
   * then loads the full rows for just this page.
   *
   * One `findMany` with `include` + a sort on a joined column (mobile, name, CIBIL, status…)
   * makes MySQL build every include subquery for every filtered row before it sorts and
   * applies LIMIT. In production that took 9–14 s for a 50-row page.
   */
  private async queuePageIds(
    where: Prisma.ApplicationWhereInput,
    sortBy: string,
    sortDir: 'asc' | 'desc',
    skip: number,
    take: number,
  ): Promise<bigint[]> {
    const rows = await this.prisma.read.application.findMany({
      where,
      orderBy: this.applicationOrderBy(sortBy, sortDir),
      skip,
      take,
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  private async hydrateQueuePage(ids: bigint[]) {
    if (ids.length === 0) return [];
    const rows = await this.prisma.read.application.findMany({
      where: { id: { in: ids } },
      include: this.queueInclude(),
    });
    const byId = new Map(rows.map((row) => [row.id.toString(), row]));
    const ordered = ids
      .map((id) => byId.get(id.toString()))
      .filter((row): row is NonNullable<typeof row> => row != null);
    return this.mapQueueRows(ordered);
  }

  private applyDerivedQueueFilters<T extends { stage: string; fullName: string | null; leadRejectionReason: { code: string } | null }>(
    items: T[],
    query: ListApplicationsQueryDto,
  ): T[] {
    const stages = parseExportMultiSelect(query.stage);
    const reasons = parseExportMultiSelect(query.reason).map((code) => code.toUpperCase());
    const name = query.name?.trim();
    if (stages.length === 0 && reasons.length === 0 && !name) return items;
    return items.filter((item) => {
      if (stages.length > 0 && !stages.includes(item.stage)) return false;
      if (reasons.length > 0 && !reasons.includes((item.leadRejectionReason?.code ?? '').toUpperCase())) return false;
      if (name && !matchesExportTextFilter(item.fullName ?? 'Details pending', name)) return false;
      return true;
    });
  }

  private countPiles(items: Array<Parameters<typeof applicationQueuePile>[0]>) {
    const piles = { needs: 0, documents: 0, ready: 0 };
    for (const item of items) {
      const id = applicationQueuePile(item);
      if (id) piles[id] += 1;
    }
    return piles;
  }

  private sortQueueItems<T extends { stage: string; fullName: string | null; leadRejectionReason: { code: string } | null; email: string | null; updatedAt: string; createdAt: string }>(
    items: T[],
    sortBy: string,
    sortDir: 'asc' | 'desc',
  ): T[] {
    const sign = sortDir === 'asc' ? 1 : -1;
    const value = (item: T): string => {
      if (sortBy === 'email') return (item.email ?? '').toLowerCase();
      if (sortBy === 'reason') return (item.leadRejectionReason?.code ?? '').toLowerCase();
      if (sortBy === 'stage') return item.stage.toLowerCase();
      return item.createdAt;
    };
    return [...items].sort((a, b) => value(a).localeCompare(value(b)) * sign);
  }

  private pageQueueItems<T>(
    items: T[],
    requestedPage: number,
    pageSize: number,
    piles: { needs: number; documents: number; ready: number },
  ) {
    const total = items.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(requestedPage, totalPages);
    const start = total === 0 ? 0 : (page - 1) * pageSize;
    return {
      items: items.slice(start, start + pageSize),
      page,
      pageSize,
      total,
      totalPages,
      piles,
    };
  }

  /**
   * Attach a tiny Aadhaar stand-in (the three flags the queue reads) without selecting `aadhaar_data`.
   */
  private async mapQueueRows<T extends { customerId: bigint; customer: { uuid: string; mobileNumber: string } }>(
    rows: T[],
  ) {
    if (rows.length === 0) return [];
    const [bundles, liveRepayDate] = await Promise.all([
      this.loadAadhaarBundles(rows.map((row) => row.customerId)),
      this.resolveLiveRepayDate(),
    ]);
    return rows.map((row) => {
      const item = this.toApplicationListItem(
        {
          ...row,
          customer: {
            ...row.customer,
            customerKycs: bundles.get(row.customerId.toString()) ?? [],
          },
        } as unknown as Prisma.ApplicationGetPayload<{ include: LosApplicationService['applicationListInclude'] }>,
        liveRepayDate,
      );
      return { ...item, stage: dumpApplicationStageLabel(item) };
    });
  }

  private async loadAadhaarBundles(customerIds: bigint[]) {
    const bundles = new Map<
      string,
      Array<{ aadhaarVerifiedAt: Date | null; aadhaarPhotoPath: string | null; aadhaarData: Record<string, boolean> | null }>
    >();
    const unique = [...new Map(customerIds.map((id) => [id.toString(), id])).values()];
    const chunkSize = 400;
    for (let offset = 0; offset < unique.length; offset += chunkSize) {
      const chunk = unique.slice(offset, offset + chunkSize);
      if (chunk.length === 0) continue;
      const flags = await this.prisma.read.$queryRaw<AadhaarFlagRow[]>(Prisma.sql`
        SELECT customer_id,
               aadhaar_verified_at,
               aadhaar_photo_path,
               (aadhaar_data IS NOT NULL) AS has_data,
               JSON_UNQUOTE(JSON_EXTRACT(aadhaar_data, '$._nameMismatchPendingReview')) AS name_mismatch,
               JSON_UNQUOTE(JSON_EXTRACT(aadhaar_data, '$._vendorAttempt')) AS vendor_attempt,
               JSON_UNQUOTE(JSON_EXTRACT(aadhaar_data, '$._identityMismatch')) AS identity_mismatch
        FROM customer_kyc
        WHERE customer_id IN (${Prisma.join(chunk)})
        ORDER BY customer_id ASC, aadhaar_verified_at DESC, created_at DESC
      `);
      for (const row of flags) {
        const key = row.customer_id.toString();
        const list = bundles.get(key) ?? [];
        if (list.length >= 10) continue;
        list.push({
          aadhaarVerifiedAt: row.aadhaar_verified_at,
          aadhaarPhotoPath: row.aadhaar_photo_path,
          aadhaarData: syntheticAadhaarData(row),
        });
        bundles.set(key, list);
      }
    }
    return bundles;
  }

  private applicationRowCells(app: ReturnType<LosApplicationService['toApplicationListItem']>): SimpleXlsxCell[] {
    return [
      app.leadNumber,
      app.applicationNumber,
      app.fullName,
      app.mobileNumber,
      app.email,
      toExcelNumber(app.cibilScore),
      app.cibilCreditAssessmentCategory,
      app.customerTypeLabel,
      app.nbfcName,
      toExcelNumber(app.eligibleLoanAmount),
      toExcelNumber(app.selectedLoanAmount),
      app.repayDate,
      toExcelNumber(app.repaymentAmount),
      toExcelNumber(app.processingFeePercent),
      toExcelNumber(app.processingFeeAmount),
      app.bankDetails,
      dumpApplicationStageLabel(app),
      dumpApplicationStatusLabel(app),
      app.leadStatusLabel,
      app.leadRejectionReason?.label ?? null,
      app.leadStatusNote,
      app.kycStatusLabel,
      panVerifiedStatusLabel(app.panVerified),
      bureauFetchedStatusLabel(app.bureauFetched),
      toExcelDate(app.createdAt),
      toExcelDate(app.updatedAt),
      toExcelDate(app.disbursedAt),
      app.uuid,
      app.customerUuid,
      app.leadUuid,
    ];
  }

  /**
   * Dump export for LOS Applications → Download dump. Mirrors the LOS Applications table's own
   * column filters (same field names as the table's column keys). "Stage" and "Rejection reason"
   * are derived labels (computed from many raw signals, not stored columns), and "Name" falls back
   * to the literal `Details pending` label for a blank name, so they're applied as a JS filter on
   * the already-narrowed, mapped rows instead of a Prisma `where` condition — otherwise filtering by
   * `Details pending` (which the grid shows for a blank name) would look for that literal text in
   * the raw `fullName` column and never match. Requires at least one filter, same as the button
   * staying disabled until a filter matches at least one row. Streams straight to `res`,
   * cursor-paged from the DB in batches.
   */
  async exportApplicationsWorkbook(query: ExportApplicationsQueryDto, res: Response): Promise<void> {
    const { access_token: _accessToken, ...filterFields } = query;
    requireAtLeastOneExportFilter(
      Object.values(filterFields),
      'Apply at least one filter before downloading the applications dump.',
    );
    const where = await this.buildExportWhere(query);
    const stages = parseExportMultiSelect(query.stage);
    const reasons = parseExportMultiSelect(query.reason).map((code) => code.toUpperCase());
    const name = query.name?.trim();

    await streamXlsxWorkbook(res, {
      sheetName: 'Applications',
      headers: APPLICATION_DUMP_HEADERS,
      rows: this.streamApplicationsForExport(where, stages, reasons, name),
    });
  }

  private async *streamApplicationsForExport(
    extraWhere: Prisma.ApplicationWhereInput,
    stages: string[],
    reasons: string[],
    name: string | undefined,
  ): AsyncGenerator<SimpleXlsxCell[]> {
    let cursorId: bigint | undefined;
    const where = this.applicationQueueWhere(extraWhere);
    const liveRepayDate = await resolveRepaymentDueDateUtc(this.prisma.client);

    for (;;) {
      const batch = await this.prisma.read.application.findMany({
        take: EXPORT_BATCH_SIZE,
        ...(cursorId != null ? { skip: 1, cursor: { id: cursorId } } : {}),
        where,
        orderBy: { id: 'desc' },
        include: this.applicationListInclude,
      });
      if (batch.length === 0) return;

      for (const record of batch) {
        const app = this.toApplicationListItem(record, liveRepayDate);
        if (stages.length > 0 && !stages.includes(dumpApplicationStageLabel(app))) continue;
        if (reasons.length > 0 && !reasons.includes((app.leadRejectionReason?.code ?? '').toUpperCase())) continue;
        if (name && !matchesExportTextFilter(app.fullName ?? 'Details pending', name)) continue;
        yield this.applicationRowCells(app);
      }

      cursorId = batch[batch.length - 1]!.id;
      if (batch.length < EXPORT_BATCH_SIZE) return;
    }
  }

  /** Builds the export's Prisma `where` from the LOS Applications table's own filters. Throws when none are set. */
  private async buildExportWhere(query: ExportApplicationsQueryDto): Promise<Prisma.ApplicationWhereInput> {
    const and: Prisma.ApplicationWhereInput[] = [];

    const appIdText = query['app-id']?.trim();
    if (appIdText) {
      // Prefix match uses the unique indexes. A mid-string LIKE cannot.
      and.push({
        OR: [
          { applicationNumber: { startsWith: appIdText } },
          { lead: { leadNumber: { startsWith: appIdText } } },
          { uuid: { startsWith: appIdText } },
          { lead: { uuid: { startsWith: appIdText } } },
        ],
      });
    }

    const mobileText = query.mobile?.trim();
    if (mobileText) {
      and.push({ customer: { mobileNumber: { contains: mobileText } } });
    }

    const customerTypes = await this.customerTypeService.parseFilterOrThrow(query.customerType);
    if (customerTypes) {
      and.push({ lead: { customerType: { customerTypeKey: { in: customerTypes } } } });
    }

    const nbfcPartners = kfsLenderCodesFromFilter(query.nbfc);
    if (nbfcPartners) {
      and.push({ details: { kfsLender: { in: nbfcPartners } } });
    }

    const emailText = query.email?.trim();
    if (emailText) {
      and.push({
        OR: [
          { details: { emailId: { contains: emailText } } },
          { lead: { leadDetail: { emailId: { contains: emailText } } } },
        ],
      });
    }

    const cibilText = query.cibil?.trim();
    if (cibilText) {
      const cibilRange = parseExportNumberRange(cibilText, 'cibil')!;
      and.push({ lead: { leadDetail: { bureauReport: { cibilScore: exportNumberRangeBounds(cibilRange) } } } });
    }

    const grades = parseExportMultiSelect(query.grade).map((value) => value.toUpperCase());
    if (grades.length > 0) {
      if (grades.some((grade) => !CIBIL_GRADE_SET.has(grade as CibilGrade))) {
        throw new BadRequestException('grade must be one or more of A-H.');
      }
      and.push({
        lead: { leadDetail: { bureauReport: { cibilCreditAssessment: { category: { in: grades } } } } },
      });
    }

    const loanText = query.loan?.trim();
    if (loanText) {
      const loanRange = parseExportNumberRange(loanText, 'loan')!;
      and.push({ details: { selectedLoanAmount: exportNumberRangeBounds(loanRange) } });
    }

    const statuses = parseExportMultiSelect(query.status);
    if (statuses.length > 0) {
      const names = statuses.filter((status) => status.toUpperCase() !== 'REJECTED');
      const or: Prisma.ApplicationWhereInput[] = [];
      if (names.length < statuses.length) {
        or.push(
          { lead: { leadStatus: { name: { contains: 'REJECT' } } } },
          { applicationStatus: { name: { contains: 'REJECT' } } },
        );
      }
      if (names.length > 0) or.push({ applicationStatus: { name: { in: names } } });
      and.push({ OR: or });
    }

    const createdRange = parseExportDatetimeRange(query.created, 'created');
    if (createdRange) {
      and.push({ createdAt: { gte: createdRange.start, lte: createdRange.end } });
    }

    const modifiedRange = parseExportDatetimeRange(query.modified, 'modified');
    if (modifiedRange) {
      and.push({ updatedAt: { gte: modifiedRange.start, lte: modifiedRange.end } });
    }

    const reasonNote = query.reasonNote?.trim();
    if (reasonNote) and.push({ lead: { leadStatusNote: { contains: reasonNote } } });

    // Stage is derived in memory; an IN_REVIEW stage implies a finished journey, so skip the full table load.
    if (query.stage?.trim() === APPLICATION_STATUS.IN_REVIEW) {
      and.push({
        applicationStatus: { name: APPLICATION_STATUS.IN_REVIEW },
        lead: { leadDetail: { panVerified: PAN_VERIFIED.VERIFIED, bureauFetched: BUREAU_FETCHED.SUCCESS } },
        details: { loanDocumentsAcceptedAt: { not: null } },
      });
    }

    return and.length > 0 ? { AND: and } : {};
  }

  async getApplicationDetails(applicationUuid: string) {
    const rejectedNow = await this.losCheckCibil.rejectOpenJourneyIfPostBreFailed(applicationUuid);
    const db = rejectedNow ? this.prisma.client : this.prisma.read;
    const [application, pennyDropAttemptsAllowed] = await Promise.all([
      db.application.findUnique({
        where: { uuid: applicationUuid },
        include: {
        customer: {
          select: {
            uuid: true,
            mobileNumber: true,
            panNsdlCache: {
              select: {
                panNumber: true,
                fullName: true,
                nameVerified: true,
                nsdlResponse: true,
              },
            },
          },
        },
        lead: {
          include: {
            leadStatus: { select: { name: true, displayName: true } },
            rejectionReason: { select: { name: true } },
            source: { select: { name: true, type: true } },
            vendorApiLogs: {
              where: { serviceName: { in: panNsdlVendorServiceNames() } },
              orderBy: [{ respondedAt: 'desc' }, { id: 'desc' }],
              take: 1,
              select: { requestPayload: true, responsePayload: true },
            },
            leadDetail: {
              include: {
                city: { select: { name: true, state: { select: { name: true, code: true } } } },
                gender: { select: { name: true, key: true } },
                occupation: { select: { name: true, key: true } },
                bureauReport: {
                  select: {
                    id: true,
                    uuid: true,
                    cibilScore: true,
                    createdAt: true,
                    vendorName: true,
                    cibilCreditAssessment: { select: { category: true, creditRecommendation: true } },
                  },
                },
              },
            },
            attributionUtm: {
              select: {
                utmSource: true,
                utmMedium: true,
                utmCampaign: true,
                utmTerm: true,
                utmContent: true,
                createdAt: true,
              },
            },
            leadUtms: { orderBy: { createdAt: 'desc' } },
          },
        },
        applicationStatus: { select: { name: true, displayName: true } },
        details: {
          include: {
            reasonForLoan: { select: { name: true } },
          },
        },
        kyc: true,
        references: {
          orderBy: { referenceIndex: 'asc' },
          select: {
            referenceIndex: true,
            fullName: true,
            mobileNumber: true,
            relation: { select: { name: true } },
            createdAt: true,
          },
        },
        loanAccount: true,
        bankAccountDetails: {
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            bankAccountNumber: true,
            ifscCode: true,
            bankName: true,
            accountHolderName: true,
            nameAtBank: true,
            status: true,
            nameMatchScore: true,
            vendorName: true,
            pennyDropVendorJson: true,
            createdAt: true,
          },
        },
      },
    }),
      this.loadPennyDropRetryCount(),
    ]);

    if (!application) {
      throw new NotFoundException('Application not found');
    }

    if (!application.loanAccount && application.details?.expectedRepaymentDate) {
      const synced = await syncExpectedRepaymentDateUntilDisbursed(this.prisma.client, {
        applicationId: application.id,
        storedDate: application.details.expectedRepaymentDate,
        storedDays: application.details.expectedRepaymentDays,
        disbursed: false,
        invalidateUnsignedDocuments: !application.details.loanDocumentsAcceptedAt,
      });
      if (synced.expectedRepaymentDate) {
        application.details.expectedRepaymentDate = synced.expectedRepaymentDate;
        application.details.expectedRepaymentDays = synced.expectedRepaymentDays;
      }
      if (synced.changed && !application.details.loanDocumentsAcceptedAt) {
        application.details.keyFactPdfRelativePath = null;
        application.details.loanAgreementPdfRelativePath = null;
        application.details.keyFactEsigned = false;
      }
    }

    const lead = application.lead;
    const detail = lead.leadDetail;
    const [priorApplication, previousLoans] = await Promise.all([
      this.findPriorApplicationForCustomer(application.customerId, application.id),
      this.listPreviousLoansForCustomer(application.customerId, application.id),
    ]);

    let bureauReportRow = detail?.bureauReport ?? null;
    let bureauReportFromPriorApplication = false;
    if (!bureauReportRow) {
      const priorBureau = await this.findLatestCustomerBureauReport(application.customerId);
      if (priorBureau) {
        bureauReportRow = priorBureau;
        bureauReportFromPriorApplication = true;
      }
    }

    let bureauReportPdfUrl: string | null = null;
    if (bureauReportRow) {
      try {
        const pdfResult = await this.bureauReportPdf.ensurePdfForReport({
          bureauReportId: bureauReportRow.id,
          customerUuid: application.customer.uuid,
          bureauReportUuid: bureauReportRow.uuid,
        });
        bureauReportPdfUrl = this.resolveBureauReportPdfUrl(application.uuid, pdfResult, true);
      } catch {
        bureauReportPdfUrl = this.resolveBureauReportPdfUrl(application.uuid, null, true);
      }
    }

    const customerKycSelect = {
      aadhaarData: true,
      aadhaarPhotoPath: true,
      aadhaarVerifiedAt: true,
      aadhaarKycType: true,
      panCardNumber: true,
      panCardVerifiedAt: true,
    } as const;
    let customerKycRows = await this.prisma.read.customerKyc.findMany({
      where: { customerId: application.customerId },
      orderBy: [{ aadhaarVerifiedAt: 'desc' }, { createdAt: 'desc' }],
      take: 30,
      select: customerKycSelect,
    });
    let customerKyc = pickCustomerAadhaarForLos(customerKycRows, {
      applicationCreatedAt: application.createdAt,
      applicationKycStatus: application.kyc?.kycStatus,
    });
    if (!isAcceptedAadhaarCapture(customerKyc?.aadhaarData, customerKyc?.aadhaarVerifiedAt, customerKyc?.aadhaarPhotoPath)) {
      const linked = await this.kycCompletion.linkReusableAadhaarToApplication({
        applicationId: application.id,
        customerId: application.customerId,
        mobileNumber: application.customer.mobileNumber,
        leadFullName: detail?.fullName ?? null,
        leadDateOfBirth: detail?.dateOfBirth ?? null,
        leadGender: detail?.gender?.key ?? detail?.gender?.name ?? null,
      });
      if (linked.linked || linked.complete) {
        customerKycRows = await this.prisma.client.customerKyc.findMany({
          where: { customerId: application.customerId },
          orderBy: [{ aadhaarVerifiedAt: 'desc' }, { createdAt: 'desc' }],
          take: 30,
          select: customerKycSelect,
        });
        customerKyc = pickCustomerAadhaarForLos(customerKycRows, {
          applicationCreatedAt: application.createdAt,
          applicationKycStatus: application.kyc?.kycStatus,
        });
      } else {
        const prior = await this.kycCompletion.findLatestSuccessfulCustomerAadhaar({
          customerId: application.customerId,
          mobileNumber: application.customer.mobileNumber,
        });
        if (prior) customerKyc = prior;
      }
    }

    if (application.kyc?.livenessPassed) {
      await this.livenessVideoIdentity.recheckPassedClipIfNeeded(application.id);
      const freshKyc = await this.prisma.client.applicationKyc.findUnique({
        where: { applicationId: application.id },
        select: {
          livenessPassed: true,
          livenessVendorJson: true,
          kycStatus: true,
          kycCompletedAt: true,
        },
      });
      if (freshKyc && application.kyc) {
        application.kyc.livenessPassed = freshKyc.livenessPassed;
        application.kyc.livenessVendorJson = freshKyc.livenessVendorJson;
        application.kyc.kycStatus = freshKyc.kycStatus;
        application.kyc.kycCompletedAt = freshKyc.kycCompletedAt;
      }
    }

    const selfieRelativePath = application.kyc?.livenessSelfiePath?.trim() || null;
    const aadhaarPhotoRelativePath = customerKyc?.aadhaarPhotoPath?.trim() || null;
    const livenessVideoRelativePath = await resolveLivenessVideoRelativePath({
      columnPath: application.kyc?.livenessVideoPath,
      vendorJson: application.kyc?.livenessVendorJson,
      customerUuid: application.customer.uuid,
      applicationUuid: application.uuid,
      kycFiles: this.kycFiles,
    });
    const photoVersion = application.updatedAt.getTime();
    const [selfiePublicUrl, aadhaarPublicUrl, livenessVideoPublicUrl] = await Promise.all([
      selfieRelativePath ? this.kycFiles.resolvePublicReadUrl(selfieRelativePath) : Promise.resolve(null),
      aadhaarPhotoRelativePath ? this.kycFiles.resolvePublicReadUrl(aadhaarPhotoRelativePath) : Promise.resolve(null),
      livenessVideoRelativePath
        ? this.kycFiles.resolvePublicReadUrl(livenessVideoRelativePath)
        : Promise.resolve(null),
    ]);
    const bust = (url: string | null) =>
      url && /^https?:\/\//i.test(url) ? appendPhotoCacheBuster(url, photoVersion) : url;
    const storedAadhaar = customerKyc?.aadhaarData ?? null;
    const aadhaarDownloadLogs = await this.listAadhaarDownloadVendorLogs(application.leadId);
    let aadhaarSource = storedAadhaar;
    let aadhaarDetail = buildLosAadhaarDetail(storedAadhaar, customerKyc?.aadhaarKycType);
    if (!aadhaarDetail && aadhaarDownloadLogs.firstParseableVendor) {
      aadhaarSource = aadhaarDownloadLogs.firstParseableVendor;
      aadhaarDetail = buildLosAadhaarDetail(
        aadhaarDownloadLogs.firstParseableVendor,
        customerKyc?.aadhaarKycType,
      );
    }
    const enteredAadhaar = application.details?.aadhaarNumber?.trim() || null;
    if (aadhaarDetail && !aadhaarDetail.maskedAadhaar && enteredAadhaar) {
      aadhaarDetail = { ...aadhaarDetail, maskedAadhaar: maskAadhaarNumber(enteredAadhaar) };
    }
    if (
      aadhaarDetail &&
      !aadhaarDetail.reusedFromPrior &&
      customerKyc?.aadhaarVerifiedAt &&
      customerKyc.aadhaarVerifiedAt.getTime() < application.createdAt.getTime()
    ) {
      aadhaarDetail = { ...aadhaarDetail, reusedFromPrior: true };
    }
    const kycFailed =
      application.applicationStatus.name === APPLICATION_STATUS.KYC_FAILED ||
      application.kyc?.kycStatus === APPLICATION_KYC_STATUS.FAILED;
    const aadhaarIdentityFailure = buildLosAadhaarIdentityFailure({
      formJson: storedAadhaar,
      vendor: aadhaarSource,
      leadFullName: detail?.fullName ?? null,
      leadDateOfBirth: detail?.dateOfBirth ?? null,
      leadGender: detail?.gender?.key ?? detail?.gender?.name ?? null,
      kycFailed,
      aadhaarFetched: Boolean(aadhaarDetail),
    });
    const aadhaarKycMismatch = aadhaarDetail
      ? compareAadhaarKycMismatchFlags({
          leadFullName: detail?.fullName ?? null,
          leadDateOfBirth: detail?.dateOfBirth ?? null,
          leadGender: detail?.gender?.key ?? detail?.gender?.name ?? null,
          vendor:
            aadhaarSource ?? {
              name: aadhaarDetail.fullName,
              dob: aadhaarDetail.dateOfBirth,
              gender: aadhaarDetail.gender,
            },
        })
      : null;

    return {
      uuid: application.uuid,
      applicationNumber: application.applicationNumber,
      priorApplication: priorApplication
        ? {
            uuid: priorApplication.uuid,
            applicationNumber: priorApplication.applicationNumber,
          }
        : null,
      customerUuid: application.customer.uuid,
      leadUuid: lead.uuid,
      leadNumber: lead.leadNumber,
      mobileNumber: application.customer.mobileNumber,
      email: resolveCustomerEmail(application.details?.emailId, detail?.emailId),
      emailVerifiedAt: application.details?.emailVerifiedAt?.toISOString() ?? null,
      statusCode: application.applicationStatus.name,
      statusLabel: displayName(application.applicationStatus.name, application.applicationStatus.displayName),
      /** Ops/vendor note for the current status (e.g. ACCOUNT_NOT_DEBITED on DISBURSAL_FAILED). */
      statusNote: application.applicationStatusNote?.trim() || null,
      ...nbfcPartnerFromCode(application.details?.kfsLender),
      autoApprovedAt: application.autoApprovedAt?.toISOString() ?? null,
      isAutoApproved: application.autoApprovedAt != null,
      nameMatchPendingReview: isBankNameMatchReviewPending({
        statusName: application.applicationStatus.name,
        statusNote: application.applicationStatusNote,
      }),
      aadhaarNameMatchPendingReview: isAadhaarNameMismatchPendingReview(storedAadhaar),
      aadhaarKycMismatch,
      kycStatus: application.kyc?.kycStatus ?? 0,
      kycStatusLabel: applicationKycStatusLabel(application.kyc?.kycStatus ?? 0),
      kycCompletedAt: application.kyc?.kycCompletedAt?.toISOString() ?? null,
      livenessPassed: application.kyc?.livenessPassed ?? false,
      livenessCheckCompleted: application.kyc?.isLiveness ?? false,
      livenessAttempts: application.kyc?.livenessAttempts ?? 0,
      livenessCheckedAt: application.kyc?.livenessCheckedAt?.toISOString() ?? null,
      selfieFaceValidation: parsePersistedSelfieFaceValidation(
        application.kyc?.selfieFaceValidationJson,
        application.kyc?.selfieFaceValidationPassed ?? false,
        application.kyc?.faceMatchCheckedAt ?? null,
      ),
      moneyCashFaceMatch: extractLocalFaceMatchFromVendorJson(application.kyc?.livenessVendorJson),
      livenessSummary: buildLivenessVendorSummary({
        passed: application.kyc?.livenessPassed ?? false,
        checkedAt: application.kyc?.livenessCheckedAt ?? null,
        vendor: application.kyc?.livenessVendorJson,
      }),
      kycPhotos: {
        selfiePath: selfieRelativePath,
        aadhaarPhotoPath: aadhaarPhotoRelativePath,
        livenessVideoPath: livenessVideoRelativePath,
        selfieUrl:
          bust(selfiePublicUrl) ??
          (selfieRelativePath ? `/applications/${application.uuid}/kyc/selfie-photo` : null),
        aadhaarPhotoUrl:
          bust(aadhaarPublicUrl) ??
          (aadhaarPhotoRelativePath ? `/applications/${application.uuid}/kyc/aadhaar-photo` : null),
        livenessVideoUrl:
          bust(livenessVideoPublicUrl) ??
          (livenessVideoRelativePath
            ? `/applications/${application.uuid}/kyc/liveness-video`
            : null),
      },
      canGrantKycLivenessRetry: false,
      pennyDropVerification: {
        attemptsUsed: application.details?.pennyDropAttempts ?? 0,
        attemptsAllowed: pennyDropAttemptsAllowed,
        retryLimitReached: (application.details?.pennyDropAttempts ?? 0) >= pennyDropAttemptsAllowed,
        bankVerified: Boolean(application.details?.bankAccountNumber?.trim()),
      },
      canGrantPennyDropAttempt: canGrantPennyDropAttempt({
        attemptsUsed: application.details?.pennyDropAttempts ?? 0,
        attemptsAllowed: pennyDropAttemptsAllowed,
        bankVerified: Boolean(application.details?.bankAccountNumber?.trim()),
        disbursed: Boolean(application.loanAccount?.disbursedAt),
        applicationStatusCode: application.applicationStatus.name,
        leadStatusCode: lead.leadStatus.name,
      }),
      canRecheckPennyDrop: canRecheckPennyDrop({
        hasAccountToRecheck: Boolean(
          (application.bankAccountDetails[0]?.bankAccountNumber?.trim() &&
            application.bankAccountDetails[0]?.ifscCode?.trim()) ||
            (application.details?.bankAccountNumber?.trim() && application.details?.ifscCode?.trim()),
        ),
        bankVerified: Boolean(application.details?.bankAccountNumber?.trim()),
        nameMatchPendingReview: isBankNameMatchReviewPending({
          statusName: application.applicationStatus.name,
          statusNote: application.applicationStatusNote,
        }),
        latestAttemptMatched: application.bankAccountDetails[0]
          ? application.bankAccountDetails[0].status
          : null,
        disbursed: Boolean(application.loanAccount?.disbursedAt),
        applicationStatusCode: application.applicationStatus.name,
        leadStatusCode: lead.leadStatus.name,
      }),
      bankAccountAttempts: application.bankAccountDetails.map((attempt) => ({
        id: attempt.id.toString(),
        bankAccountNumber: attempt.bankAccountNumber,
        ifscCode: attempt.ifscCode,
        bankName: attempt.bankName,
        accountHolderName: attempt.accountHolderName,
        nameAtBank: attempt.nameAtBank,
        status: attempt.status,
        nameMatchScore: attempt.nameMatchScore,
        vendorName: attempt.vendorName,
        vendorMessage: summarizePennyDropResponse(attempt.pennyDropVendorJson),
        vendorResponse: attempt.pennyDropVendorJson,
        createdAt: attempt.createdAt.toISOString(),
      })),
      canEnableAadhaarReattempt: canEnableAadhaarReattempt({
        aadhaarCaptured: isAcceptedAadhaarCapture(
          storedAadhaar,
          customerKyc?.aadhaarVerifiedAt,
          customerKyc?.aadhaarPhotoPath,
        ),
        otpAttempts: application.kyc?.aadhaarXmlOtpAttempts ?? 0,
        digilockerAttempts: application.kyc?.digilockerAadhaarDownloadAttempts ?? 0,
        digilockerFallbackEligible: application.kyc?.digilockerFallbackEligible ?? false,
        applicationStatusCode: application.applicationStatus.name,
        leadStatusCode: lead.leadStatus.name,
        kycFailed:
          application.applicationStatus.name === APPLICATION_STATUS.KYC_FAILED ||
          application.kyc?.kycStatus === APPLICATION_KYC_STATUS.FAILED,
      }),
      canEnableReKyc: canEnableReKyc({
        kycStatus: application.kyc?.kycStatus ?? 0,
        livenessPassed: application.kyc?.livenessPassed ?? false,
        livenessCheckCompleted: application.kyc?.isLiveness ?? false,
        livenessAttempts: application.kyc?.livenessAttempts ?? 0,
        livenessCheckedAt: application.kyc?.livenessCheckedAt ?? null,
        applicationStatusCode: application.applicationStatus.name,
        leadStatusCode: lead.leadStatus.name,
        hasKycArtifacts: Boolean(selfieRelativePath?.trim() || aadhaarPhotoRelativePath?.trim()),
      }),
      preApprovedLoanAmount: application.preApprovedLoanAmount?.toString() ?? null,
      createdAt: application.createdAt.toISOString(),
      updatedAt: application.updatedAt.toISOString(),
      lead: {
        uuid: lead.uuid,
        statusCode: lead.leadStatus.name,
        statusLabel: displayName(lead.leadStatus.name, lead.leadStatus.displayName),
        updatedAt: lead.updatedAt.toISOString(),
        leadStatusNote: lead.leadStatusNote?.trim() || null,
        bureauFetchedNote: detail?.bureauFetchedNote?.trim() || null,
        bureauFetched: detail?.bureauFetched ?? 0,
        bureauFetchedAt: detail?.bureauFetchedAt?.toISOString() ?? null,
        profileSavedAt: detail?.createdAt.toISOString() ?? null,
        panVerifiedAt: detail?.panVerifiedAt?.toISOString() ?? null,
        rejectionReason: mapLeadRejectionReason(lead.rejectionReason, application.applicationStatus.name),
        sourceName: lead.source?.name ?? null,
        sourceType: lead.source?.type ?? null,
        attributionChannel: lead.attributionChannel,
        ownerSource: attributionOwnerSourceLabel(
          lead.attributionChannel,
          lead.attributionUtm?.utmSource,
          lead.source?.name,
        ),
        latestSource: lead.latestSource,
        latestMedium: lead.latestMedium,
        latestCampaign: lead.latestCampaign,
        latestUtmAt: lead.latestUtmAt?.toISOString() ?? null,
        previousOwnerSource: lead.previousOwnerSource,
        ownerChangedAt: lead.ownerChangedAt?.toISOString() ?? null,
        utm: lead.attributionUtm
          ? {
              source: lead.attributionUtm.utmSource,
              medium: lead.attributionUtm.utmMedium,
              campaign: lead.attributionUtm.utmCampaign,
              term: lead.attributionUtm.utmTerm,
              content: lead.attributionUtm.utmContent,
            }
          : null,
        utms: lead.leadUtms.map((utm) => ({
          capturedAt: utm.createdAt.toISOString(),
          source: utm.utmSource,
          medium: utm.utmMedium,
          campaign: utm.utmCampaign,
          term: utm.utmTerm,
          content: utm.utmContent,
        })),
        panNumber: detail?.panNumber ?? null,
        panVerified: detail?.panVerified ?? 0,
        profile: detail
          ? {
              fullName: formatLosPersonName(detail.fullName),
              dateOfBirth: detail.dateOfBirth ? detail.dateOfBirth.toISOString().slice(0, 10) : null,
              panNumber: detail.panNumber,
              pincode: detail.pincode,
              addressLine1: detail.addressLine1,
              addressLine2: detail.addressLine2,
              emailId: detail.emailId?.trim() || null,
              city: detail.city?.name ?? null,
              state: detail.city?.state?.name ?? null,
              stateCode: detail.city?.state?.code ?? null,
              gender: detail.gender?.name ?? null,
              genderKey: detail.gender?.key ?? null,
              occupation: detail.occupation?.name ?? null,
              occupationKey: detail.occupation?.key ?? null,
              netMonthlyIncome: detail.netMonthlyIncome?.toString() ?? null,
              annualTurnover: detail.annualTurnover?.toString() ?? null,
              annualProfit: detail.annualProfit?.toString() ?? null,
              cibilConsentAt: detail.cibilConsentAt?.toISOString() ?? null,
            }
          : null,
      },
      referencesCount: application.references.length,
      referencesSavedAt:
        application.references.length > 0
          ? new Date(Math.max(...application.references.map((ref) => ref.createdAt.getTime()))).toISOString()
          : null,
      references: application.references.map((ref) => ({
        referenceIndex: ref.referenceIndex,
        fullName: formatLosPersonName(ref.fullName) ?? ref.fullName,
        mobileNumber: ref.mobileNumber,
        relation: ref.relation.name,
      })),
      panNsdl: extractPanNsdlSnapshot({
        requestPayload: lead.vendorApiLogs[0]?.requestPayload,
        responsePayload: lead.vendorApiLogs[0]?.responsePayload,
        cache: application.customer.panNsdlCache,
      }),
      aadhaarDetail,
      aadhaarIdentityFailure,
      aadhaarDownloadLogs: aadhaarDownloadLogs.items,
      aadhaarKycCompleted: isAcceptedAadhaarCapture(
        storedAadhaar,
        customerKyc?.aadhaarVerifiedAt,
        customerKyc?.aadhaarPhotoPath,
      ),
      aadhaarKycCompletedAt: customerKyc?.aadhaarVerifiedAt?.toISOString() ?? null,
      digilockerPan: customerKyc?.panCardNumber
        ? {
            panCardNumber: customerKyc.panCardNumber,
            panCardVerifiedAt: customerKyc.panCardVerifiedAt?.toISOString() ?? null,
          }
        : null,
      details: application.details
        ? mapLosLoanDetailsFromStaging(application.details, {
            preferStoredTenure: application.loanAccount != null,
          })
        : null,
      bureauReport: bureauReportRow
        ? {
            uuid: bureauReportRow.uuid,
            cibilScore: bureauReportRow.cibilScore,
            reportPdfUrl: bureauReportPdfUrl,
            fetchedAt: bureauReportRow.createdAt.toISOString(),
            vendorName: resolveCibilVendorDisplayName({ storedVendorName: bureauReportRow.vendorName }),
            creditAssessmentCategory: bureauReportRow.cibilCreditAssessment?.category ?? null,
            creditAssessmentRecommendation: bureauReportRow.cibilCreditAssessment?.creditRecommendation ?? null,
            fromPriorApplication: bureauReportFromPriorApplication,
          }
        : null,
      agreement: buildLoanAgreementView(application.details),
      disbursement: mapLosDisbursementApiView(application.details, application.loanAccount),
      loanAccount: application.loanAccount
        ? {
            loanNumber:
              'loanNumber' in application.loanAccount &&
              typeof (application.loanAccount as { loanNumber?: string }).loanNumber === 'string'
                ? (application.loanAccount as { loanNumber: string }).loanNumber
                : application.loanAccount.loanAccountNumber,
            loanAccountNumber: application.loanAccount.loanAccountNumber,
            principalAmount: application.loanAccount.principalAmount.toString(),
            netDisbursedAmount: application.loanAccount.netDisbursedAmount.toString(),
            interestRate: application.loanAccount.interestRate.toString(),
            interestAmount: application.loanAccount.interestAmount.toString(),
            totalRepaymentAmount: application.loanAccount.totalRepaymentAmount.toString(),
            disbursedAt: application.loanAccount.disbursedAt.toISOString(),
            loanMaturityDate: application.loanAccount.loanMaturityDate.toISOString().slice(0, 10),
            utr: application.loanAccount.utr,
            bankAccountNumber: application.loanAccount.bankAccountNumber,
            ifscCode: application.loanAccount.ifscCode,
            closedAt: application.loanAccount.closedAt?.toISOString() ?? null,
          }
        : null,
      loanDocuments: {
        keyFactReady: !!application.details?.keyFactPdfRelativePath?.trim(),
        keyFactEsigned: application.details?.keyFactEsigned ?? false,
        keyFactDisbursementReady: !!application.details?.keyFactDisbursementPdfRelativePath?.trim(),
        keyFactDisbursementEsigned: application.details?.keyFactDisbursementEsigned ?? false,
        loanAgreementReady: !!application.details?.loanAgreementPdfRelativePath?.trim(),
        reviewedAt: application.details?.loanDocumentsReviewedAt?.toISOString() ?? null,
        acceptedAt: application.details?.loanDocumentsAcceptedAt?.toISOString() ?? null,
      },
      previousLoans,
    };
  }

  async serveApplicationSelfiePhoto(applicationUuid: string, res: Response): Promise<void> {
    const application = await this.prisma.read.application.findUnique({
      where: { uuid: applicationUuid },
      select: { kyc: { select: { livenessSelfiePath: true } } },
    });
    if (!application) {
      throw new NotFoundException('Application not found');
    }
    const rel = application.kyc?.livenessSelfiePath?.trim();
    if (!rel) {
      throw new NotFoundException('Selfie is not saved yet.');
    }
    await this.streamKycPhoto(rel, res);
  }

  async serveApplicationAadhaarPhoto(applicationUuid: string, res: Response): Promise<void> {
    const application = await this.prisma.read.application.findUnique({
      where: { uuid: applicationUuid },
      select: { createdAt: true, customerId: true, kyc: { select: { kycStatus: true } } },
    });
    if (!application) {
      throw new NotFoundException('Application not found');
    }
    const customerKycRows = await this.prisma.read.customerKyc.findMany({
      where: { customerId: application.customerId },
      orderBy: [{ aadhaarVerifiedAt: 'desc' }, { createdAt: 'desc' }],
      take: 30,
      select: { aadhaarPhotoPath: true, aadhaarVerifiedAt: true, aadhaarData: true },
    });
    let customerKyc = pickCustomerAadhaarForLos(customerKycRows, {
      applicationCreatedAt: application.createdAt,
      applicationKycStatus: application.kyc?.kycStatus,
    });
    if (!customerKyc?.aadhaarPhotoPath?.trim()) {
      const prior = await this.kycCompletion.findLatestSuccessfulCustomerAadhaar({
        customerId: application.customerId,
      });
      if (prior?.aadhaarPhotoPath?.trim()) customerKyc = prior;
    }
    const rel = customerKyc?.aadhaarPhotoPath?.trim();
    if (!rel) {
      throw new NotFoundException('Aadhaar photo is not available yet.');
    }
    await this.streamKycPhoto(rel, res);
  }

  async serveApplicationLivenessVideo(applicationUuid: string, res: Response): Promise<void> {
    const application = await this.prisma.read.application.findUnique({
      where: { uuid: applicationUuid },
      select: {
        uuid: true,
        customer: { select: { uuid: true } },
        kyc: { select: { livenessVideoPath: true, livenessVendorJson: true } },
      },
    });
    if (!application) {
      throw new NotFoundException('Application not found');
    }
    const rel = await resolveLivenessVideoRelativePath({
      columnPath: application.kyc?.livenessVideoPath,
      vendorJson: application.kyc?.livenessVendorJson,
      customerUuid: application.customer.uuid,
      applicationUuid: application.uuid,
      kycFiles: this.kycFiles,
    });
    if (!rel) {
      throw new NotFoundException('Liveness video is not available yet.');
    }
    await this.streamKycVideo(rel, res);
  }

  async serveApplicationLoanDocument(applicationUuid: string, docTypeRaw: string, res: Response): Promise<void> {
    const allowed: LoanDocumentType[] = [
      LOAN_DOCUMENT_TYPE.KEY_FACT,
      LOAN_DOCUMENT_TYPE.KEY_FACT_DISBURSEMENT,
    ];
    if (!allowed.includes(docTypeRaw as LoanDocumentType)) {
      throw new BadRequestException('Unknown loan document type.');
    }
    const docType = docTypeRaw as LoanDocumentType;

    const application = await this.prisma.read.application.findUnique({
      where: { uuid: applicationUuid },
      select: loanDocumentApplicationSelect,
    });
    if (!application) throw new NotFoundException('Application not found.');

    await this.loanDocs.applyLiveRepaymentUntilDisbursed({
      applicationId: application.id,
      disbursed: application.loanAccount != null,
      details: application.details,
    });

    const docCtx = toLoanDocumentContext(application);
    const existing = this.loanDocs.relativePathForType(docType, docCtx);

    // Disbursement KFS is only served from stored file (never auto-regenerate acceptance overwrite).
    if (docType === LOAN_DOCUMENT_TYPE.KEY_FACT_DISBURSEMENT) {
      const rel = existing?.trim() ?? '';
      if (!rel) throw new NotFoundException('Disbursement sanction letter has not been generated yet.');
      if (!(await this.kycFiles.exists(rel))) {
        throw new NotFoundException('Disbursement document file is missing from storage.');
      }
      let buf: Buffer;
      try {
        buf = await this.kycFiles.readBytes(rel);
      } catch (err) {
        if (isStorageObjectMissing(err)) {
          throw new NotFoundException('Disbursement document file is missing from storage.');
        }
        throw err;
      }
      const title = this.loanDocs.documentTitle(docType);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${title}.pdf"`);
      res.setHeader('Cache-Control', 'private, no-store, max-age=0');
      res.send(buf);
      return;
    }

    const canGenerate = Boolean(
      application.details?.selectedLoanAmount && application.details?.expectedRepaymentDays,
    );

    let rel: string;
    if (canGenerate) {
      const merge = this.loanDocs.buildMergeInput({
        customer: application.customer,
        lead: application.lead,
        application: docCtx,
      });
      rel = await this.loanDocs.ensurePdf(
        docType,
        application.customer.uuid,
        application.uuid,
        application.id,
        merge,
        existing,
        false,
        docCtx.loanDocumentsAcceptedAt != null,
      );
    } else {
      rel = existing?.trim() ?? '';
      if (!rel) throw new NotFoundException('This document has not been generated yet.');
      if (!(await this.kycFiles.exists(rel))) {
        throw new NotFoundException('Document file is missing from storage. Complete loan selection and regenerate.');
      }
    }

    let buf: Buffer;
    try {
      buf = await this.kycFiles.readBytes(rel);
    } catch (err) {
      if (isStorageObjectMissing(err)) {
        throw new NotFoundException('Document file is missing from storage. Regenerate it from the application review panel.');
      }
      throw err;
    }

    const title = this.loanDocs.documentTitle(docType);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${title}.pdf"`);
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.send(buf);
  }

  private async listAadhaarDownloadVendorLogs(leadId: bigint): Promise<{
    items: LosAadhaarDownloadLogItem[];
    firstParseableVendor: unknown | null;
  }> {
    const rows = await this.prisma.read.vendorApiLog.findMany({
      where: {
        leadId,
        serviceName: { in: aadhaarKycServiceNames() },
      },
      orderBy: { respondedAt: 'desc' },
      take: 50,
      select: {
        id: true,
        uuid: true,
        providerName: true,
        serviceName: true,
        requestMethod: true,
        requestPath: true,
        httpStatus: true,
        requestedAt: true,
        respondedAt: true,
        responsePayload: true,
      },
    });

    let firstParseableVendor: unknown | null = null;
    const items = rows.map((row) => {
      const vendor = unwrapVendorAuditPayload(row.responsePayload);
      if (!firstParseableVendor && buildLosAadhaarDetail(vendor)) {
        firstParseableVendor = vendor;
      }
      const serviceError = extractVendorServiceError(vendor);
      return {
        id: row.id.toString(),
        uuid: row.uuid,
        providerName: row.providerName,
        serviceName: row.serviceName,
        requestMethod: row.requestMethod,
        requestPath: row.requestPath,
        httpStatus: row.httpStatus,
        requestedAt: row.requestedAt.toISOString(),
        respondedAt: row.respondedAt.toISOString(),
        durationMs: Math.max(0, row.respondedAt.getTime() - row.requestedAt.getTime()),
        outcome: classifyVendorApiLogOutcome(row.httpStatus, vendor),
        errorMessage: serviceError?.message?.trim() || pickTenacioVendorErrorMessage(vendor)?.trim() || null,
      };
    });
    return { items, firstParseableVendor };
  }

  private async streamKycPhoto(relativePath: string, res: Response): Promise<void> {
    const buf = await this.kycFiles.readBytes(relativePath);
    const lower = relativePath.toLowerCase();
    const mime = lower.endsWith('.png') ? 'image/png' : 'image/jpeg';
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.send(buf);
  }

  private async streamKycVideo(relativePath: string, res: Response): Promise<void> {
    const buf = await this.kycFiles.readBytes(relativePath);
    const lower = relativePath.toLowerCase();
    const mime = lower.endsWith('.mp4')
      ? 'video/mp4'
      : lower.endsWith('.webm')
        ? 'video/webm'
        : 'application/octet-stream';
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.send(buf);
  }

  async serveApplicationCibilReportPdf(applicationUuid: string, res: Response): Promise<void> {
    const application = await this.prisma.read.application.findUnique({
      where: { uuid: applicationUuid },
      select: {
        id: true,
        leadId: true,
        customerId: true,
        customer: { select: { uuid: true } },
      },
    });

    if (!application) {
      throw new NotFoundException('Application not found');
    }

    let pdfResult = await this.bureauReportPdf.ensurePdfForLead({
      leadId: application.leadId,
      customerUuid: application.customer.uuid,
      force: true,
    });
    if (!pdfResult?.relativePath) {
      const priorBureau = await this.findLatestCustomerBureauReportWithPayload(application.customerId);
      if (priorBureau) {
        pdfResult = await this.bureauReportPdf.ensurePdfForReport({
          bureauReportId: priorBureau.id,
          customerUuid: application.customer.uuid,
          bureauReportUuid: priorBureau.uuid,
          vendorBody: priorBureau.rawPayload,
          force: true,
        });
      }
    }
    if (!pdfResult?.relativePath) {
      throw new NotFoundException('Bureau report PDF is not available for this application.');
    }

    let buf: Buffer;
    try {
      buf = await this.kycFiles.readBytes(pdfResult.relativePath);
    } catch (err) {
      if (isStorageObjectMissing(err)) {
        throw new NotFoundException('Bureau report PDF file is missing from storage.');
      }
      throw err;
    }

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="cibil-summary-report.pdf"');
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.send(buf);
  }

  async getApplicationCibilReport(applicationUuid: string) {
    const application = await this.prisma.read.application.findUnique({
      where: { uuid: applicationUuid },
      select: {
        id: true,
        leadId: true,
        customerId: true,
        customer: { select: { uuid: true } },
        lead: {
          select: {
            leadDetail: {
              select: {
                bureauReport: {
                  select: {
                    id: true,
                    uuid: true,
                    rawPayload: true,
                    createdAt: true,
                    vendorName: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!application) {
      throw new NotFoundException('Application not found');
    }

    let bureauReportRow = application.lead.leadDetail?.bureauReport ?? null;
    if (!bureauReportRow) {
      bureauReportRow = await this.findLatestCustomerBureauReportWithPayload(application.customerId);
    }

    if (!bureauReportRow) {
      throw new NotFoundException('No bureau report found for this application');
    }

    if (bureauReportRow.rawPayload == null) {
      throw new NotFoundException('Bureau report has no stored JSON payload');
    }

    const pdfResult = await this.bureauReportPdf.ensurePdfForReport({
      bureauReportId: bureauReportRow.id,
      customerUuid: application.customer.uuid,
      bureauReportUuid: bureauReportRow.uuid,
      vendorBody: bureauReportRow.rawPayload,
    });

    const report = await this.bureauReportPdf.buildReportViewData(bureauReportRow.rawPayload);
    const creditAssessment = await this.cibilCreditAssessment.getViewForBureauReportId(
      bureauReportRow.id,
      this.prisma.read,
    );

    return {
      bureauReportUuid: bureauReportRow.uuid,
      fetchedAt: bureauReportRow.createdAt.toISOString(),
      vendorName: resolveCibilVendorDisplayName({
        storedVendorName: bureauReportRow.vendorName,
        vendorBody: bureauReportRow.rawPayload,
      }),
      reportPdfUrl: this.resolveBureauReportPdfUrl(applicationUuid, pdfResult, true),
      rawPayload: bureauReportRow.rawPayload,
      report,
      creditAssessment,
    };
  }

  async generateLoanDocuments(applicationUuid: string) {
    const application = await this.prisma.client.application.findUnique({
      where: { uuid: applicationUuid },
      select: loanDocumentApplicationSelect,
    });

    if (!application) throw new NotFoundException(`Application ${applicationUuid} not found`);
    if (!application.details?.selectedLoanAmount || !application.details?.expectedRepaymentDays) {
      throw new NotFoundException('Loan selection is incomplete — cannot generate documents.');
    }

    await this.loanDocs.applyLiveRepaymentUntilDisbursed({
      applicationId: application.id,
      disbursed: application.loanAccount != null,
      details: application.details,
    });

    // Always compute from application_detail snapshots (PF/GST/ROI/tenure), never live settings.
    const docCtx = toLoanDocumentContext(application);
    const merge = this.loanDocs.buildMergeInput({
      customer: application.customer,
      lead: application.lead,
      application: docCtx,
    });

    const generated: LoanDocumentType[] = [];
    const customerUuid = application.customer.uuid;
    const digitallySignAcceptance = docCtx.loanDocumentsAcceptedAt != null;

    // Never overwrite an existing acceptance KFS object on disk.
    const docType = LOAN_DOCUMENT_TYPE.KEY_FACT;
    const existingKeyFact = this.loanDocs.relativePathForType(docType, docCtx);
    const keyFactExists =
      Boolean(existingKeyFact?.trim()) && (await this.kycFiles.exists(existingKeyFact!.trim()));
    const keepAcceptedAasraPdf = docCtx.details?.kfsLender === 'AASRA' && keyFactExists;

    if (!keyFactExists) {
      await this.loanDocs.ensurePdf(
        docType,
        customerUuid,
        application.uuid,
        application.id,
        merge,
        null,
        false,
        digitallySignAcceptance,
        false,
      );
      generated.push(docType);
    } else if (!digitallySignAcceptance && !keepAcceptedAasraPdf) {
      // Pre-acceptance refresh: write a new uniquely named file; keep the prior object in storage.
      await this.loanDocs.ensurePdf(
        docType,
        customerUuid,
        application.uuid,
        application.id,
        merge,
        existingKeyFact,
        true,
        false,
        true,
      );
      generated.push(docType);
    }

    const isDisbursed =
      Boolean(docCtx.keyFactDisbursementPdfRelativePath?.trim()) ||
      (await this.prisma.client.loanAccount.findUnique({
        where: { applicationId: application.id },
        select: { id: true },
      })) != null;

    // After customer acceptance (or once disbursed), mint a separate revised KFS + commercial
    // terms pack as a NEW file — never replace the acceptance PDF or a prior disbursement PDF object.
    if (digitallySignAcceptance || isDisbursed) {
      const disbType = LOAN_DOCUMENT_TYPE.KEY_FACT_DISBURSEMENT;
      const disbExisting = this.loanDocs.relativePathForType(disbType, docCtx);
      await this.loanDocs.ensurePdf(
        disbType,
        customerUuid,
        application.uuid,
        application.id,
        merge,
        disbExisting,
        true,
        true,
        true,
      );
      generated.push(disbType);
    }

    return { applicationUuid, generated };
  }

  /**
   * Re-enables KYC selfie: resets selfie / liveness / face-match so the customer can retake
   * the face step. DigiLocker Aadhaar is kept when already captured.
   */
  async enableReKyc(applicationUuid: string) {
    const application = await this.prisma.client.application.findUnique({
      where: { uuid: applicationUuid },
      include: {
        kyc: true,
        details: {
          select: {
            selectedLoanAmount: true,
            expectedRepaymentDays: true,
          },
        },
        applicationStatus: { select: { name: true } },
        lead: {
          include: {
            leadStatus: { select: { name: true } },
          },
        },
      },
    });

    if (!application) {
      throw new NotFoundException('Application not found');
    }

    const kyc = application.kyc;
    if (!kyc) {
      throw new BadRequestException('KYC record not found for this application.');
    }

    const customerKycRows = await this.prisma.client.customerKyc.findMany({
      where: { customerId: application.customerId },
      orderBy: { createdAt: 'desc' },
      take: 15,
      select: {
        id: true,
        aadhaarData: true,
        aadhaarPhotoPath: true,
        aadhaarVerifiedAt: true,
      },
    });
    const customerKyc = pickCustomerAadhaarForApplication(customerKycRows, {
      applicationCreatedAt: application.createdAt,
      applicationKycStatus: kyc.kycStatus,
    });

    const digilockerDone = isAcceptedAadhaarCapture(
      customerKyc?.aadhaarData ?? null,
      customerKyc?.aadhaarVerifiedAt,
      customerKyc?.aadhaarPhotoPath,
    );

    const snapshot = {
      kycStatus: kyc.kycStatus,
      livenessPassed: kyc.livenessPassed,
      livenessCheckCompleted: kyc.isLiveness,
      livenessAttempts: kyc.livenessAttempts,
      livenessCheckedAt: kyc.livenessCheckedAt,
      applicationStatusCode: application.applicationStatus.name,
      leadStatusCode: application.lead.leadStatus.name,
      hasKycArtifacts: Boolean(kyc.livenessSelfiePath?.trim() || customerKyc?.aadhaarPhotoPath?.trim()),
    };

    if (!canEnableReKyc(snapshot)) {
      throw new BadRequestException('This application is not eligible to re-enable KYC selfie.');
    }

    const loanSelectionCompleted = Boolean(
      application.details?.selectedLoanAmount != null &&
        application.details?.expectedRepaymentDays != null,
    );

    const [inProgressLeadStatus, convertedLeadStatus, inReviewAppStatus] = await Promise.all([
      this.prisma.client.leadStatus.findFirst({
        where: { name: LEAD_STATUS.IN_PROGRESS, isActive: true },
        select: { id: true },
      }),
      this.prisma.client.leadStatus.findFirst({
        where: { name: LEAD_STATUS.CONVERTED, isActive: true },
        select: { id: true },
      }),
      this.prisma.client.applicationStatus.findFirst({
        where: { name: APPLICATION_STATUS.IN_REVIEW, isActive: true },
        select: { id: true },
      }),
    ]);

    if (!inProgressLeadStatus) {
      throw new BadRequestException('Lead status IN_PROGRESS is not configured.');
    }

    const recoveryLeadStatus =
      loanSelectionCompleted && convertedLeadStatus ? convertedLeadStatus : inProgressLeadStatus;

    const leadWasInternalError = application.lead.leadStatus.name === LEAD_STATUS.INTERNAL_ERROR;
    const leadWasRejected = application.lead.leadStatus.name === LEAD_STATUS.REJECTED;
    const appWasInternalError = application.applicationStatus.name === APPLICATION_STATUS.INTERNAL_ERROR;
    const appWasKycFailed = application.applicationStatus.name === APPLICATION_STATUS.KYC_FAILED;

    await this.prisma.client.$transaction(async (tx) => {
      await tx.applicationKyc.update({
        where: { applicationId: application.id },
        data: {
          kycStatus: APPLICATION_KYC_STATUS.NOT_DONE,
          kycCompletedAt: null,
          ...(digilockerDone ? {} : { digilockerAadhaarDownloadAttempts: 0 }),
          livenessSelfiePath: null,
          isLiveness: false,
          livenessCheckedAt: null,
          livenessDoneAt: null,
          livenessPassed: false,
          livenessVendorJson: Prisma.JsonNull,
          livenessVideoPath: null,
          faceMatchCheckedAt: null,
          selfieFaceValidationJson: Prisma.JsonNull,
          selfieFaceValidationPassed: false,
          livenessAttempts: 0,
        },
      });

      await tx.customer.update({
        where: { id: application.customerId },
        data: { kycVerifiedAt: null },
      });

      if (!digilockerDone && customerKyc) {
        await tx.customerKyc.update({
          where: { id: customerKyc.id },
          data: {
            aadhaarVerifiedAt: null,
            aadhaarData: Prisma.JsonNull,
            aadhaarPhotoPath: null,
          },
        });
      }

      if (leadWasInternalError || leadWasRejected) {
        await tx.lead.update({
          where: { id: application.leadId },
          data: {
            leadStatusId: recoveryLeadStatus.id,
            leadStatusNote: null,
            rejectionReasonId: null,
          },
        });
      }

      if ((appWasInternalError || appWasKycFailed) && inReviewAppStatus) {
        await tx.application.update({
          where: { id: application.id },
          data: {
            applicationStatusId: inReviewAppStatus.id,
            rejectionReasonId: null,
          },
        });
      }
    });

    return {
      success: true as const,
      applicationUuid,
      leadUuid: application.lead.uuid,
      digilockerCleared: !digilockerDone,
      digilockerPreserved: digilockerDone,
      leadRecovered: leadWasInternalError || leadWasRejected,
      applicationRecovered: appWasInternalError || appWasKycFailed,
    };
  }

  /**
   * Resets Aadhaar OTP / DigiLocker attempt counts so the customer can start OTP KYC again.
   * Does not reset selfie / liveness.
   */
  async enableAadhaarReattempt(applicationUuid: string) {
    const application = await this.prisma.client.application.findUnique({
      where: { uuid: applicationUuid },
      include: {
        kyc: true,
        details: {
          select: {
            selectedLoanAmount: true,
            expectedRepaymentDays: true,
          },
        },
        applicationStatus: { select: { name: true } },
        lead: {
          include: {
            leadStatus: { select: { name: true } },
          },
        },
      },
    });

    if (!application) {
      throw new NotFoundException('Application not found');
    }

    const kyc = application.kyc;
    if (!kyc) {
      throw new BadRequestException('KYC record not found for this application.');
    }

    const customerKycRows = await this.prisma.client.customerKyc.findMany({
      where: { customerId: application.customerId },
      orderBy: { createdAt: 'desc' },
      take: 15,
      select: {
        id: true,
        aadhaarData: true,
        aadhaarPhotoPath: true,
        aadhaarVerifiedAt: true,
      },
    });
    const customerKyc = pickCustomerAadhaarForApplication(customerKycRows, {
      applicationCreatedAt: application.createdAt,
      applicationKycStatus: kyc.kycStatus,
    });

    const aadhaarCaptured = isAcceptedAadhaarCapture(
      customerKyc?.aadhaarData ?? null,
      customerKyc?.aadhaarVerifiedAt,
      customerKyc?.aadhaarPhotoPath,
    );
    const kycFailed =
      application.applicationStatus.name === APPLICATION_STATUS.KYC_FAILED ||
      kyc.kycStatus === APPLICATION_KYC_STATUS.FAILED;

    if (
      !canEnableAadhaarReattempt({
        aadhaarCaptured,
        otpAttempts: kyc.aadhaarXmlOtpAttempts,
        digilockerAttempts: kyc.digilockerAadhaarDownloadAttempts,
        digilockerFallbackEligible: kyc.digilockerFallbackEligible,
        applicationStatusCode: application.applicationStatus.name,
        leadStatusCode: application.lead.leadStatus.name,
        kycFailed,
      })
    ) {
      throw new BadRequestException('This application is not eligible to reattempt Aadhaar KYC.');
    }

    const loanSelectionCompleted = Boolean(
      application.details?.selectedLoanAmount != null &&
        application.details?.expectedRepaymentDays != null,
    );

    const [inProgressLeadStatus, convertedLeadStatus, inReviewAppStatus] = await Promise.all([
      this.prisma.client.leadStatus.findFirst({
        where: { name: LEAD_STATUS.IN_PROGRESS, isActive: true },
        select: { id: true },
      }),
      this.prisma.client.leadStatus.findFirst({
        where: { name: LEAD_STATUS.CONVERTED, isActive: true },
        select: { id: true },
      }),
      this.prisma.client.applicationStatus.findFirst({
        where: { name: APPLICATION_STATUS.IN_REVIEW, isActive: true },
        select: { id: true },
      }),
    ]);

    if (!inProgressLeadStatus) {
      throw new BadRequestException('Lead status IN_PROGRESS is not configured.');
    }

    const recoveryLeadStatus =
      loanSelectionCompleted && convertedLeadStatus ? convertedLeadStatus : inProgressLeadStatus;
    const leadWasRejected = application.lead.leadStatus.name === LEAD_STATUS.REJECTED;
    const appWasKycFailed =
      application.applicationStatus.name === APPLICATION_STATUS.KYC_FAILED ||
      (kycFailed && application.applicationStatus.name === APPLICATION_STATUS.REJECTED);

    await this.prisma.client.$transaction(async (tx) => {
      await tx.applicationKyc.update({
        where: { applicationId: application.id },
        data: {
          aadhaarXmlOtpAttempts: 0,
          digilockerAadhaarDownloadAttempts: 0,
          digilockerFallbackEligible: false,
          kycStatus:
            kyc.kycStatus === APPLICATION_KYC_STATUS.FAILED
              ? APPLICATION_KYC_STATUS.NOT_DONE
              : kyc.kycStatus,
        },
      });
      await tx.applicationDetail.updateMany({
        where: { applicationId: application.id },
        data: { aadhaarNumber: null },
      });

      if (customerKyc) {
        await tx.customerKyc.update({
          where: { id: customerKyc.id },
          data: {
            aadhaarVerifiedAt: null,
            aadhaarData: Prisma.JsonNull,
            aadhaarPhotoPath: null,
            aadhaarKycType: null,
          },
        });
      }

      if (leadWasRejected) {
        await tx.lead.update({
          where: { id: application.leadId },
          data: {
            leadStatusId: recoveryLeadStatus.id,
            leadStatusNote: null,
            rejectionReasonId: null,
          },
        });
      }

      if (appWasKycFailed && inReviewAppStatus) {
        await tx.application.update({
          where: { id: application.id },
          data: {
            applicationStatusId: inReviewAppStatus.id,
            rejectionReasonId: null,
          },
        });
      }
    });

    return {
      success: true as const,
      applicationUuid,
      leadUuid: application.lead.uuid,
      leadRecovered: leadWasRejected,
      applicationRecovered: appWasKycFailed,
    };
  }

  /**
   * Credit override: bank name did not auto-match, but the account is accepted.
   * Clears the bank-details hold so the customer can continue. Stays IN_REVIEW
   * (including when the rest of the journey is already complete).
   */
  async approveBankNameMatch(applicationUuid: string): Promise<{
    success: true;
    applicationUuid: string;
    statusCode: string;
  }> {
    const application = await this.prisma.client.application.findUnique({
      where: { uuid: applicationUuid },
      select: {
        id: true,
        uuid: true,
        applicationStatus: { select: { name: true } },
        applicationStatusNote: true,
        details: { select: { bankAccountNumber: true, ifscCode: true, bankName: true } },
        bankAccountDetails: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            id: true,
            bankAccountNumber: true,
            ifscCode: true,
            bankName: true,
          },
        },
      },
    });
    if (!application) {
      throw new NotFoundException('Application not found');
    }
    if (
      !isBankNameMatchReviewPending({
        statusName: application.applicationStatus.name,
        statusNote: application.applicationStatusNote,
      })
    ) {
      throw new ConflictException('This application is not waiting for a bank name review.');
    }

    // Disbursement reads application_detail; attempt history is the source of truth when
    // detail bank fields were cleared (e.g. loan re-selection) after a name-match hold.
    const latestAttempt = application.bankAccountDetails[0];
    const accountNumber =
      application.details?.bankAccountNumber?.trim() ||
      latestAttempt?.bankAccountNumber?.trim() ||
      '';
    const ifscCode =
      application.details?.ifscCode?.trim() || latestAttempt?.ifscCode?.trim() || '';
    const bankName =
      application.details?.bankName?.trim() || latestAttempt?.bankName?.trim() || '';
    if (!accountNumber || !ifscCode) {
      throw new BadRequestException('Bank account details are missing; cannot approve the name match.');
    }
    const detailsNeedBankSync =
      !application.details?.bankAccountNumber?.trim() || !application.details?.ifscCode?.trim();

    const inReview = await this.prisma.client.applicationStatus.findFirst({
      where: { name: APPLICATION_STATUS.IN_REVIEW, isActive: true },
      select: { id: true },
    });
    if (!inReview) {
      throw new NotFoundException('IN_REVIEW application status is not configured.');
    }

    await this.prisma.client.$transaction(async (tx) => {
      await tx.application.update({
        where: { id: application.id },
        data: {
          applicationStatusId: inReview.id,
          applicationStatusNote: null,
        },
      });
      if (detailsNeedBankSync) {
        const synced = await tx.applicationDetail.updateMany({
          where: { applicationId: application.id },
          data: {
            bankAccountNumber: accountNumber,
            ifscCode: ifscCode,
            ...(bankName ? { bankName } : {}),
          },
        });
        if (synced.count === 0) {
          throw new BadRequestException(
            'Application details are missing; cannot approve the name match.',
          );
        }
      }
      if (latestAttempt?.id) {
        await tx.applicationBankAccountDetail.update({
          where: { id: latestAttempt.id },
          data: { status: true },
        });
      }
    });

    return {
      success: true,
      applicationUuid: application.uuid,
      statusCode: APPLICATION_STATUS.IN_REVIEW,
    };
  }

  /**
   * Credit override: Aadhaar name did not match the application name, but KYC is accepted.
   * Clears the DigiLocker name-review hold so the application can be approved after the journey.
   */
  async approveAadhaarNameMatch(applicationUuid: string): Promise<{
    success: true;
    applicationUuid: string;
  }> {
    const application = await this.prisma.client.application.findUnique({
      where: { uuid: applicationUuid },
      select: {
        id: true,
        uuid: true,
        customerId: true,
        applicationStatus: { select: { name: true } },
      },
    });
    if (!application) {
      throw new NotFoundException('Application not found');
    }

    const customerKyc = await this.prisma.client.customerKyc.findFirst({
      where: { customerId: application.customerId },
      orderBy: { createdAt: 'desc' },
      select: { id: true, aadhaarData: true },
    });
    if (!isAadhaarNameMismatchPendingReview(customerKyc?.aadhaarData)) {
      throw new ConflictException('This application is not waiting for an Aadhaar name review.');
    }

    const nextJson = markAadhaarNameMismatchApproved(customerKyc?.aadhaarData);
    if (!nextJson || !customerKyc) {
      throw new BadRequestException('Aadhaar data is missing; cannot approve the name match.');
    }

    await this.prisma.client.customerKyc.update({
      where: { id: customerKyc.id },
      data: { aadhaarData: nextJson as Prisma.InputJsonValue },
    });

    return {
      success: true,
      applicationUuid: application.uuid,
    };
  }

  /**
   * Grants one more penny-drop attempt when the customer has used the configured maximum
   * and is stuck on bank details. Sets attempts used to (allowed - 1) so one try remains.
   * The customer's next submit starts on the next priority vendor after their last attempt.
   */
  async grantPennyDropAttempt(applicationUuid: string): Promise<{
    success: true;
    applicationUuid: string;
    attemptsUsed: number;
    attemptsAllowed: number;
    attemptsRemaining: number;
    /** Next priority vendor the customer journey will start on (null if none / wrap to primary). */
    nextVendorName: string | null;
  }> {
    const [application, attemptsAllowed] = await Promise.all([
      this.prisma.client.application.findUnique({
        where: { uuid: applicationUuid },
        select: {
          id: true,
          uuid: true,
          details: { select: { pennyDropAttempts: true, bankAccountNumber: true, selectedLoanAmount: true } },
          loanAccount: { select: { disbursedAt: true } },
          applicationStatus: { select: { name: true } },
          lead: { select: { id: true, leadStatusNote: true, leadStatus: { select: { name: true } } } },
          bankAccountDetails: {
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { vendorName: true },
          },
        },
      }),
      this.loadPennyDropRetryCount(),
    ]);

    if (!application) {
      throw new NotFoundException('Application not found');
    }
    if (!application.details) {
      throw new BadRequestException('Application details not found.');
    }

    const attemptsUsed = application.details.pennyDropAttempts ?? 0;
    if (
      !canGrantPennyDropAttempt({
        attemptsUsed,
        attemptsAllowed,
        bankVerified: Boolean(application.details.bankAccountNumber?.trim()),
        disbursed: Boolean(application.loanAccount?.disbursedAt),
        applicationStatusCode: application.applicationStatus.name,
        leadStatusCode: application.lead.leadStatus.name,
      })
    ) {
      throw new BadRequestException('This application is not eligible for another bank verification attempt.');
    }

    const lastVendorName = application.bankAccountDetails[0]?.vendorName?.trim() || null;
    const nextVendors = await this.pennyDropVendors.vendorsAfter(lastVendorName);
    const nextVendorName = nextVendors[0]?.vendorName ?? null;

    const nextAttemptsUsed = Math.max(0, attemptsAllowed - 1);
    const leadWasRejected = application.lead.leadStatus.name === LEAD_STATUS.REJECTED;
    const appWasPennyDropFailed =
      application.applicationStatus.name === APPLICATION_STATUS.PENNYDROP_FAILED;
    const loanSelectionCompleted = application.details.selectedLoanAmount != null;

    const [convertedLeadStatus, inProgressLeadStatus, draftAppStatus] = await Promise.all([
      this.prisma.client.leadStatus.findFirst({
        where: { name: LEAD_STATUS.CONVERTED, isActive: true },
        select: { id: true },
      }),
      this.prisma.client.leadStatus.findFirst({
        where: { name: LEAD_STATUS.IN_PROGRESS, isActive: true },
        select: { id: true },
      }),
      this.prisma.client.applicationStatus.findFirst({
        where: { name: APPLICATION_STATUS.DRAFT, isActive: true },
        select: { id: true },
      }),
    ]);

    const recoveryLeadStatus =
      loanSelectionCompleted && convertedLeadStatus ? convertedLeadStatus : inProgressLeadStatus;

    if (leadWasRejected && !recoveryLeadStatus) {
      throw new BadRequestException('Lead status CONVERTED/IN_PROGRESS is not configured.');
    }
    if (appWasPennyDropFailed && !draftAppStatus) {
      throw new BadRequestException('Application status DRAFT is not configured.');
    }

    await this.prisma.client.$transaction(async (tx) => {
      await tx.applicationDetail.update({
        where: { applicationId: application.id },
        data: { pennyDropAttempts: nextAttemptsUsed },
      });
      if (leadWasRejected || application.lead.leadStatusNote?.trim() === BANK_DETAIL_FAILED_NOTE || application.lead.leadStatusNote?.trim() === PENNY_DROP_FAILED_NOTE) {
        await tx.lead.update({
          where: { id: application.lead.id },
          data: {
            ...(recoveryLeadStatus && leadWasRejected ? { leadStatusId: recoveryLeadStatus.id } : {}),
            leadStatusNote: null,
            rejectionReasonId: null,
          },
        });
      }
      if (appWasPennyDropFailed && draftAppStatus) {
        await tx.application.update({
          where: { id: application.id },
          data: {
            applicationStatusId: draftAppStatus.id,
            rejectionReasonId: null,
          },
        });
      }
    });

    return {
      success: true,
      applicationUuid: application.uuid,
      attemptsUsed: nextAttemptsUsed,
      attemptsAllowed,
      attemptsRemaining: Math.max(0, attemptsAllowed - nextAttemptsUsed),
      nextVendorName,
    };
  }

  async markInternalTesting(applicationUuid: string): Promise<{ success: true; applicationUuid: string; leadUuid: string }> {
    const application = await this.prisma.client.application.findUnique({
      where: { uuid: applicationUuid },
      select: {
        uuid: true,
        lead: { select: { id: true, uuid: true, isInternalTesting: true } },
      },
    });
    if (!application) {
      throw new NotFoundException('Application not found');
    }
    if (!application.lead.isInternalTesting) {
      await this.prisma.client.lead.update({
        where: { id: application.lead.id },
        data: { isInternalTesting: true },
      });
    }
    return { success: true, applicationUuid: application.uuid, leadUuid: application.lead.uuid };
  }

  /** Send the promotional resume-application SMS to this application's customer. */
  async sendCustomerMessage(applicationUuid: string): Promise<{
    success: true;
    delivered: boolean;
    messageId: string | null;
  }> {
    const application = await this.prisma.client.application.findUnique({
      where: { uuid: applicationUuid },
      select: {
        lead: { select: { id: true } },
        customer: { select: { mobileNumber: true } },
      },
    });
    if (!application) {
      throw new NotFoundException('Application not found');
    }

    const mobile = application.customer.mobileNumber?.trim();
    if (!mobile) {
      throw new BadRequestException('This application has no customer mobile number.');
    }

    try {
      const result = await this.sms.sendResumeApplicationSms(mobile, application.lead.id);
      return {
        success: true,
        delivered: shouldDeliverSmsViaApi(),
        messageId: result.messageId,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to send the customer SMS.';
      throw new BadRequestException(message);
    }
  }

  private async loadPennyDropRetryCount(): Promise<number> {
    const row = await this.prisma.client.setting.findFirst({
      where: { key: SettingKey.PENNY_DROP_RETRY_COUNT.key, isActive: true },
      select: { value: true },
    });
    const n = row ? Number.parseInt(row.value.trim(), 10) : NaN;
    return Number.isFinite(n) && n > 0
      ? n
      : Number.parseInt(SettingKey.PENNY_DROP_RETRY_COUNT.default, 10);
  }

  /** Public CDN/presigned URL, or LOS-authenticated download path when the bucket is private. */
  private resolveBureauReportPdfUrl(
    applicationUuid: string,
    pdfResult: { relativePath: string; publicUrl: string | null } | null,
    hasBureauReport: boolean,
  ): string | null {
    if (!hasBureauReport) return null;
    if (pdfResult?.publicUrl) return pdfResult.publicUrl;
    return `/applications/${applicationUuid}/cibil-report/pdf`;
  }

  private findPriorApplicationForCustomer(customerId: bigint, excludeApplicationId: bigint) {
    return this.prisma.read.application.findFirst({
      where: { customerId, id: { not: excludeApplicationId } },
      orderBy: { createdAt: 'desc' },
      select: { uuid: true, applicationNumber: true },
    });
  }

  private async listPreviousLoansForCustomer(customerId: bigint, excludeApplicationId: bigint) {
    const loans = await this.prisma.read.loanAccount.findMany({
      where: {
        customerId,
        applicationId: { not: excludeApplicationId },
        application: { lead: { isInternalTesting: false } },
      },
      orderBy: { disbursedAt: 'desc' },
      include: {
        loanStatus: { select: { name: true, displayName: true } },
        application: { select: { uuid: true, applicationNumber: true } },
      },
    });

    return loans.map((loan) => {
      const effectiveStatus = resolveEffectiveLoanStatus({
        statusName: loan.loanStatus.name,
        statusDisplayName: loan.loanStatus.displayName,
        loanMaturityDate: loan.loanMaturityDate,
        closedAt: loan.closedAt,
      });
      const daysPastDue = overdueDaysFromMaturity(
        loan.loanMaturityDate,
        loan.closedAt ?? new Date(),
      );
      const overdueDays = daysPastDue > 0 ? Math.max(daysPastDue, 1) : 0;
      const loanNumber = loan.loanNumber?.trim() || loan.loanAccountNumber;

      return {
        uuid: loan.uuid,
        loanNumber,
        applicationUuid: loan.application.uuid,
        applicationNumber: loan.application.applicationNumber,
        loanAmount: loan.principalAmount.toString(),
        disbursementAmount: loan.netDisbursedAmount.toString(),
        repayAmount: loan.totalRepaymentAmount.toString(),
        disbursedAt: loan.disbursedAt.toISOString(),
        repaymentDate: loan.loanMaturityDate.toISOString().slice(0, 10),
        overdueDays,
        overdue: overdueDays > 0 && loan.closedAt == null,
        loanStatusCode: effectiveStatus.code,
        loanStatusLabel: effectiveStatus.label,
        closedAt: loan.closedAt?.toISOString() ?? null,
      };
    });
  }

  private findLatestCustomerBureauReport(customerId: bigint) {
    return this.prisma.read.bureauReport.findFirst({
      where: { customerId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        uuid: true,
        cibilScore: true,
        createdAt: true,
        vendorName: true,
        cibilCreditAssessment: { select: { category: true, creditRecommendation: true } },
      },
    });
  }

  private findLatestCustomerBureauReportWithPayload(customerId: bigint) {
    return this.prisma.read.bureauReport.findFirst({
      where: { customerId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        uuid: true,
        rawPayload: true,
        createdAt: true,
        vendorName: true,
      },
    });
  }
}

function isStorageObjectMissing(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes('NoSuchKey') || msg.includes('S3 GET failed (404)') || msg.includes('S3 HEAD failed (404)');
}

function buildLoanAgreementView(
  details: {
    loanDocumentsAcceptedAt: Date | null;
    loanDocumentsAcceptedIp: string | null;
  } | null,
) {
  if (!details?.loanDocumentsAcceptedAt) {
    return null;
  }
  return {
    documentName: LOAN_DOCUMENT_ACCEPTANCE_NAME,
    signedAt: details.loanDocumentsAcceptedAt.toISOString(),
    ipAddress: details.loanDocumentsAcceptedIp,
  };
}

function toLoanDocumentContext(
  application: {
    id: bigint;
    uuid: string;
    applicationNumber: string;
    details: {
      emailId: string | null;
      emailVerificationType: string | null;
      loanDocumentsAcceptedAt: Date | null;
      loanDocumentsAcceptedIp: string | null;
      keyFactPdfRelativePath: string | null;
      keyFactDisbursementPdfRelativePath?: string | null;
      loanAgreementPdfRelativePath: string | null;
      kfsLender?: 'AASRA' | 'ZONEX' | null;
      selectedLoanAmount: { toString(): string } | null;
      interestRate: { toString(): string } | null;
      processingFeePercentage: { toString(): string } | null;
      gstPercentage: { toString(): string } | null;
      expectedRepaymentDays: number | null;
      expectedRepaymentDate: Date | null;
      reasonForLoan: { name: string } | null;
    } | null;
  },
) {
  const details = application.details;
  return {
    id: application.id,
    uuid: application.uuid,
    applicationNumber: application.applicationNumber,
    email: details?.emailId ?? null,
    emailVerificationType: details?.emailVerificationType ?? null,
    loanDocumentsAcceptedAt: details?.loanDocumentsAcceptedAt ?? null,
    loanDocumentsAcceptedIp: details?.loanDocumentsAcceptedIp ?? null,
    keyFactPdfRelativePath: details?.keyFactPdfRelativePath ?? null,
    keyFactDisbursementPdfRelativePath: details?.keyFactDisbursementPdfRelativePath ?? null,
    loanAgreementPdfRelativePath: details?.loanAgreementPdfRelativePath ?? null,
    details: details
      ? {
          ...details,
          keyFactDisbursementPdfRelativePath: details.keyFactDisbursementPdfRelativePath ?? null,
        }
      : null,
  };
}
