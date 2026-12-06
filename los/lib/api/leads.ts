import { authorizedLosRequest, cachedAuthorizedLosGet, clientApiUrl, downloadAuthenticatedWorkbook, fetchWithTimeout, invalidateClientReadCache, messageFromBody, parseJsonResponse } from './_shared';

export type LosLead = {
  uuid: string;
  leadNumber: string;
  customerUuid: string;
  fullName: string | null;
  panNumber: string | null;
  mobileNumber: string;
  email: string | null;
  occupation: string | null;
  city: string | null;
  cibilScore: number | null;
  customerType: string;
  customerTypeLabel: string;
  /** Sanction-letter lender on the latest application, when one exists. */
  kfsLender: 'AASRA' | 'ZONEX' | null;
  nbfcName: string | null;
  panVerified: number;
  panVerifiedLabel: string;
  rejectionReason: { code: string; label: string } | null;
  leadStatusNote: string | null;
  statusCode: string;
  statusLabel: string;
  sourceName: string | null;
  sourceType: string | null;
  attributionChannel: 'MARKETING' | 'ORGANIC' | 'REPEAT';
  ownerSource: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  latestSource: string | null;
  latestMedium: string | null;
  latestCampaign: string | null;
  latestUtmAt: string | null;
  previousOwnerSource: string | null;
  ownerChangedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type LosApplication = {
  uuid: string;
  /** Public alphanumeric reference (exactly 12 chars, e.g. APP2026K7M2Q); reused as loan account number at disbursement. */
  applicationNumber: string;
  customerUuid: string;
  leadUuid: string | null;
  leadNumber: string | null;
  mobileNumber: string;
  email: string | null;
  fullName: string | null;
  cibilScore: number | null;
  /** Rule-based CIBIL credit-assessment category (A best .. H worst); null if not yet computed. */
  cibilCreditAssessmentCategory: string | null;
  /** 'NEW' (no prior repaid loan) or 'RECURRING' (has a fully repaid loan under a different lead). */
  customerType: string;
  customerTypeLabel: string;
  /** Sanction-letter lender (`application_detail.kfs_lender`). */
  kfsLender: 'AASRA' | 'ZONEX' | null;
  nbfcName: string | null;
  eligibleLoanAmount: string | null;
  selectedLoanAmount: string | null;
  repayDate: string | null;
  repaymentAmount: string | null;
  emi: string | null;
  processingFeePercent: string | null;
  processingFeeAmount: string | null;
  bankDetails: string | null;
  statusCode: string;
  statusLabel: string;
  /** ISO timestamp when the case first entered AUTO_APPROVED; kept after APPROVED/DISBURSED. */
  autoApprovedAt?: string | null;
  isAutoApproved?: boolean;
  nameMatchPendingReview?: boolean;
  aadhaarNameMatchPendingReview?: boolean;
  leadStatusCode: string;
  leadStatusLabel: string;
  leadRejectionReason: { code: string; label: string } | null;
  leadStatusNote: string | null;
  kycStatus: number;
  kycStatusLabel: string;
  kycCompleted: boolean;
  kycCompletedAt: string | null;
  emailVerifiedAt: string | null;
  loanDocumentsReviewedAt: string | null;
  loanDocumentsAcceptedAt: string | null;
  livenessPassed: boolean;
  /** True when DigiLocker Aadhaar was captured, even if later KYC (selfie / liveness) failed. */
  aadhaarKycCompleted?: boolean;
  selfieCaptured?: boolean;
  referencesCount: number;
  bankAccountNumber: string | null;
  disbursedAt: string | null;
  panVerified: number;
  bureauFetched: number;
  createdAt: string;
  updatedAt: string;
  /** Journey stage computed once on the server for this list row. */
  stage?: string;
};

export type LosApplicationListResult = {
  items: LosApplication[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  piles: { needs: number; documents: number | null; ready: number };
};

export type LosApplicationPileCounts = {
  needs: number;
  documents: number;
  ready: number;
};

export type ApplicationListQuery = {
  page?: number;
  pageSize?: number;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  pile?: 'needs' | 'documents' | 'ready';
  [filter: string]: string | number | undefined;
};

export type LosLeadDetails = {
  uuid: string;
  leadNumber: string;
  customerUuid: string;
  mobileNumber: string;
  email: string | null;
  statusCode: string;
  statusLabel: string;
  panVerified: number;
  panVerifiedLabel: string;
  /** PAN NSDL `nameMatch` from the latest PAN vendor_api_log for this lead. */
  panNameMatch: boolean | null;
  bureauFetched: number;
  bureauFetchedLabel: string;
  /** LOS / ops note on the lead row (`lead.lead_status_note`). */
  leadStatusNote: string | null;
  /** Vendor/bureau diagnostic text (`lead_detail.bureau_fetched_note`). */
  bureauFetchedNote: string | null;
  /** Master rejection reason when `rejection_reason_id` is set. */
  rejectionReason: { code: string; label: string } | null;
  sourceName: string | null;
  sourceType: string | null;
  /** Latest application's sanction-letter lender. */
  kfsLender: 'AASRA' | 'ZONEX' | null;
  nbfcName: string | null;
  attributionChannel: 'MARKETING' | 'ORGANIC' | 'REPEAT';
  ownerSource: string | null;
  latestSource: string | null;
  latestMedium: string | null;
  latestCampaign: string | null;
  latestUtmAt: string | null;
  previousOwnerSource: string | null;
  ownerChangedAt: string | null;
  utm: {
    source: string | null;
    medium: string | null;
    campaign: string | null;
    term: string | null;
    content: string | null;
  } | null;
  createdAt: string;
  updatedAt: string;
  profile: {
    fullName: string | null;
    dateOfBirth: string | null;
    panNumber: string | null;
    pincode: string | null;
    addressLine1: string | null;
    addressLine2: string | null;
    emailId: string | null;
    city: string | null;
    state: string | null;
    stateCode: string | null;
    gender: string | null;
    genderKey: string | null;
    occupation: string | null;
    occupationKey: string | null;
    netMonthlyIncome: string | null;
    annualTurnover: string | null;
    annualProfit: string | null;
    cibilConsentAt: string | null;
  } | null;
  bureauReport: {
    id: string;
    uuid: string;
    cibilScore: number | null;
    fetchedAt: string;
    /** Integration that pulled this CIBIL report (`Tenacio`, `Surepass`, `CIBIL07`). */
    vendorName: string | null;
  } | null;
  applications: Array<{
    uuid: string;
    applicationNumber: string;
    statusCode: string;
    statusLabel: string;
    loanAmount: string | null;
    loanTenure: number | null;
    kfsLender: 'AASRA' | 'ZONEX' | null;
    nbfcName: string | null;
    createdAt: string;
    updatedAt: string;
  }>;
};

export type LosSelfieFaceValidation = {
  passed: boolean;
  checkedAt: string | null;
  bestComputedConfidence: number | null;
  topDetectionScore: number | null;
  reason: string | null;
  laplacianVariance: number | null;
  minLaplacianVarianceRequired: number;
  blurPassed: boolean | null;
  meanFaceLuminance: number | null;
  darkPixelRatio: number | null;
  minMeanFaceLuminanceRequired: number;
  maxDarkPixelRatioAllowed: number;
  lightingPassed: boolean | null;
  eyesOpenPassed: boolean | null;
  eyeAspectRatio: number | null;
  faceNotMaskedPassed: boolean | null;
  aiModifiedPassed: boolean | null;
  confidenceBreakdown: {
    detection: number;
    faceSize: number;
    landmarkAlignment: number;
    featureSpacing: number;
    computed: number;
  } | null;
};

export type LosLivenessSummary = {
  passed: boolean;
  checkedAt: string | null;
  /** @deprecated Tenacio passive liveness — customer journey uses MoneyCash active liveness. */
  vendorScore: number | null;
  /** @deprecated Tenacio passive liveness — customer journey uses MoneyCash active liveness. */
  isLive: boolean | null;
  /** @deprecated Tenacio passive liveness — customer journey uses MoneyCash active liveness. */
  vendorStatus: string | null;
  mode: 'smooth' | 'challenge' | null;
  activeLivenessPassed: boolean | null;
  activeLivenessReason: string | null;
  /** 0–1 head-movement strength scored from frames sampled during the liveness recording. */
  headMovementScore: number | null;
  headMovementMinScoreRequired: number | null;
  headMovementDirections: string[] | null;
  headTurnLeftDetected: boolean | null;
  headTurnRightDetected: boolean | null;
  headTiltUpDetected: boolean | null;
  headTiltDownDetected: boolean | null;
  blinkDetected: boolean | null;
  smileDetected: boolean | null;
  expressionAntiSpoofPassed: boolean | null;
  expressionAntiSpoofReason: string | null;
  framesWithFace: number | null;
  framesAnalyzed: number | null;
  /** False when the clip's face does not match the stored selfie. Null on older clips. */
  identityMatchPassed?: boolean | null;
  identityBestFrontalDistance?: number | null;
  identityFramesCompared?: number | null;
  identityFramesMatched?: number | null;
};

/** MoneyCash on-server face match (Aadhaar photo vs selfie). */
export type LosMoneyCashFaceMatch = {
  passed: boolean;
  checkedAt: string | null;
  matchScore: number | null;
  distance: number | null;
  maxDistanceThreshold: number;
  reason: string | null;
  reference: {
    faceDetected: boolean;
    detectionScore: number | null;
    imageWidth: number;
    imageHeight: number;
    childLikeness?: number | null;
    ageBand?: string | null;
    estimatedAge?: number | null;
    gender?: 'male' | 'female' | null;
  } | null;
  probe: {
    faceDetected: boolean;
    detectionScore: number | null;
    imageWidth: number;
    imageHeight: number;
    childLikeness?: number | null;
    ageBand?: string | null;
    estimatedAge?: number | null;
    gender?: 'male' | 'female' | null;
  } | null;
  checks?: {
    descriptor?: { passed?: boolean; strength?: string };
    geometry?: { passed?: boolean; applied?: boolean; reason?: string };
    ageEstimate?: { passed?: boolean; applied?: boolean; reason?: string };
  } | null;
};

export type LosPreviousLoan = {
  uuid: string;
  loanNumber: string;
  applicationUuid: string;
  applicationNumber: string;
  loanAmount: string;
  disbursementAmount: string;
  repayAmount: string;
  disbursedAt: string;
  repaymentDate: string;
  overdueDays: number;
  overdue: boolean;
  loanStatusCode: string;
  loanStatusLabel: string;
  closedAt: string | null;
};

export type LosApplicationDetails = {
  uuid: string;
  applicationNumber: string;
  /** Previous application for this customer (re-apply). Open in a new tab from the header. */
  priorApplication?: {
    uuid: string;
    applicationNumber: string;
  } | null;
  /** Earlier disbursed loans for this customer (excludes the current application). */
  previousLoans?: LosPreviousLoan[];
  customerUuid: string;
  leadUuid: string;
  leadNumber: string;
  mobileNumber: string;
  email: string | null;
  emailVerifiedAt: string | null;
  statusCode: string;
  statusLabel: string;
  /** Ops/vendor note for the current status (e.g. ACCOUNT_NOT_DEBITED on DISBURSAL_FAILED). */
  statusNote?: string | null;
  /** Sanction-letter lender (`application_detail.kfs_lender`). */
  kfsLender: 'AASRA' | 'ZONEX' | null;
  nbfcName: string | null;
  /** ISO timestamp when the case first entered AUTO_APPROVED; kept after APPROVED/DISBURSED. */
  autoApprovedAt?: string | null;
  isAutoApproved?: boolean;
  nameMatchPendingReview?: boolean;
  aadhaarNameMatchPendingReview?: boolean;
  /** Live profile vs DigiLocker Aadhaar comparison. Read-only; does not reject the lead. */
  aadhaarKycMismatch?: {
    name: boolean;
    dob: boolean;
    gender: boolean;
    messages: string[];
  } | null;
  kycStatus: number;
  kycStatusLabel: string;
  kycCompletedAt: string | null;
  /** True when DigiLocker Aadhaar was captured, even if later KYC (selfie / liveness) failed. */
  aadhaarKycCompleted?: boolean;
  aadhaarKycCompletedAt?: string | null;
  livenessPassed: boolean;
  livenessCheckCompleted: boolean;
  livenessAttempts: number;
  livenessCheckedAt: string | null;
  selfieFaceValidation: LosSelfieFaceValidation | null;
  moneyCashFaceMatch: LosMoneyCashFaceMatch | null;
  livenessSummary: LosLivenessSummary | null;
  kycPhotos: {
    /** Storage object key, e.g. `customer/{uuid}/photos/selfie/{app}.jpg`. */
    selfiePath: string | null;
    aadhaarPhotoPath: string | null;
    /** Storage object key for the active-liveness screen recording. */
    livenessVideoPath: string | null;
    /** Full HTTPS CDN/presigned URL when public storage is configured; otherwise LOS stream path. */
    selfieUrl: string | null;
    aadhaarPhotoUrl: string | null;
    livenessVideoUrl: string | null;
  };
  /** True when LOS ops may grant one more customer KYC liveness attempt. */
  canGrantKycLivenessRetry: boolean;
  /** Penny-drop bank verification attempts for the current application. */
  pennyDropVerification?: {
    attemptsUsed: number;
    attemptsAllowed: number;
    retryLimitReached: boolean;
    bankVerified: boolean;
  } | null;
  /** True when LOS ops may grant one more penny-drop (bank verification) attempt. */
  canGrantPennyDropAttempt?: boolean;
  /** True when LOS ops may re-run penny drop on the last submitted account. */
  canRecheckPennyDrop?: boolean;
  /** Every penny-drop try from `application_bank_account_detail` (pass and fail). */
  bankAccountAttempts?: Array<{
    id: string;
    bankAccountNumber: string;
    ifscCode: string;
    bankName: string | null;
    accountHolderName: string | null;
    nameAtBank: string | null;
    status: boolean;
    nameMatchScore?: number | null;
    /** Penny-drop vendor that produced this attempt (null for old rows with no matching log). */
    vendorName?: string | null;
    /** One-line summary of the vendor response, e.g. `Verified` or `422 · Account not found`. */
    vendorMessage?: string | null;
    /** Stored penny-drop vendor response JSON. */
    vendorResponse?: unknown;
    createdAt: string;
  }>;
  /** True when LOS ops may re-enable KYC selfie (DigiLocker Aadhaar is kept if already captured). */
  canEnableReKyc?: boolean;
  /** True when LOS ops may reset Aadhaar OTP / DigiLocker attempts so the customer starts OTP again. */
  canEnableAadhaarReattempt?: boolean;
  preApprovedLoanAmount: string | null;
  createdAt: string;
  updatedAt: string;
  lead: {
    uuid: string;
    statusCode: string;
    statusLabel: string;
    updatedAt?: string;
    leadStatusNote: string | null;
    bureauFetchedNote: string | null;
    bureauFetched: number;
    bureauFetchedAt?: string | null;
    /** When the customer first saved the profile step (`lead_detail.created_at`). */
    profileSavedAt?: string | null;
    panVerifiedAt?: string | null;
    rejectionReason: { code: string; label: string } | null;
    sourceName: string | null;
    sourceType: string | null;
    attributionChannel: 'MARKETING' | 'ORGANIC' | 'REPEAT';
    ownerSource: string | null;
    latestSource: string | null;
    latestMedium: string | null;
    latestCampaign: string | null;
    latestUtmAt: string | null;
    previousOwnerSource: string | null;
    ownerChangedAt: string | null;
    utm: {
      source: string | null;
      medium: string | null;
      campaign: string | null;
      term: string | null;
      content: string | null;
    } | null;
    utms: Array<{
      capturedAt: string;
      source: string | null;
      medium: string | null;
      campaign: string | null;
      term: string | null;
      content: string | null;
    }>;
    panNumber: string | null;
    panVerified: number;
    profile: LosLeadDetails['profile'];
  };
  /** Latest PAN NSDL check for this lead, else the customer PAN NSDL cache. */
  panNsdl?: {
    fullName: string | null;
    panNumber: string | null;
    nameMatch: boolean | null;
    dobMatch: boolean | null;
    panStatus: string | null;
  } | null;
  referencesCount: number;
  referencesSavedAt?: string | null;
  references: Array<{
    referenceIndex: number;
    fullName: string;
    mobileNumber: string;
    relation: string;
  }>;
  aadhaarDetail: {
    fullName: string | null;
    dateOfBirth: string | null;
    gender: string | null;
    address: string | null;
    maskedAadhaar: string | null;
    aadhaarKycType?: 1 | 2 | null;
    aadhaarKycProcess?: 'DIGILOCKER' | 'OTP' | null;
    aadhaarKycProcessLabel?: 'DigiLocker' | 'OTP based';
    reusedFromPrior?: boolean;
  } | null;
  /** Present when DigiLocker returned Aadhaar but KYC failed on DOB / gender (or a stored mismatch). */
  aadhaarIdentityFailure?: {
    reason: string;
    message: string;
    applicationName: string | null;
    applicationDob: string | null;
    applicationGender?: string | null;
    aadhaarName: string | null;
    aadhaarDob: string | null;
    aadhaarGender?: string | null;
  } | null;
  /** `vendor_api_log` rows for Aadhaar KYC (DigiLocker init/download + XML OTP generate/download). */
  aadhaarDownloadLogs?: Array<{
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
  }>;
  /** DigiLocker PAN from Surepass (`customer_kyc.pan_card_number`). */
  digilockerPan: {
    panCardNumber: string;
    panCardVerifiedAt: string | null;
  } | null;
  details: {
    reasonForLoan: string | null;
    loanAmount: string | null;
    loanTenure: number | null;
    interestRate: string | null;
    interestAmount: string | null;
    processingFee: string | null;
    processingFeeAmount: string | null;
    gstPercent: string | null;
    gstAmount: string | null;
    disbursedAmount: string | null;
    repaymentAmount: string | null;
    loanMaturityDate: string | null;
  } | null;
  bureauReport: {
    uuid: string;
    cibilScore: number | null;
    reportPdfUrl: string | null;
    fetchedAt: string;
    /** Integration that pulled this CIBIL report (`Tenacio`, `Surepass`, `CIBIL07`). */
    vendorName: string | null;
    /** Rule-based CIBIL credit-assessment category (A best .. H worst); null if not yet computed. */
    creditAssessmentCategory: string | null;
    creditAssessmentRecommendation: 'Approved' | 'Rejected' | null;
    /** True when this report was pulled on a previous application and reused for display. */
    fromPriorApplication?: boolean;
  } | null;
  agreement: {
    documentName: string | null;
    signedAt: string | null;
    ipAddress: string | null;
  } | null;
  disbursement: {
    loanAmount: string | null;
    processingFeeAmount: string | null;
    gstAmount: string | null;
    disburseAmount: string | null;
    expectedRepaymentDays: number | null;
    expectedRepaymentDate: string | null;
    actualRepaymentDate: string | null;
    actualRepaymentDays: number | null;
    repaymentAmount: string | null;
    lateFee: string | null;
    accountNumber: string | null;
    ifscCode: string | null;
    bankName: string | null;
    disbursedAt: string | null;
    /** @deprecated use loanAmount */
    amount: string | null;
  } | null;
  loanAccount: {
    /** Same as application_number; falls back to loanAccountNumber if older API. */
    loanNumber?: string;
    loanAccountNumber: string;
    principalAmount: string;
    netDisbursedAmount: string;
    interestRate: string;
    interestAmount: string;
    totalRepaymentAmount: string;
    disbursedAt: string;
    loanMaturityDate: string;
    utr: string | null;
    bankAccountNumber: string | null;
    ifscCode: string | null;
    closedAt: string | null;
  } | null;
  loanDocuments: {
    keyFactReady: boolean;
    keyFactEsigned: boolean;
    keyFactDisbursementReady: boolean;
    keyFactDisbursementEsigned: boolean;
    loanAgreementReady: boolean;
    /** Customer agreed on /loan-documents (no OTP). */
    reviewedAt: string | null;
    /** Mobile OTP after references. */
    acceptedAt: string | null;
  };
};

export type LosLeadListResult = {
  leads: LosLead[];
  /** Rows matching the current column filters. */
  total: number;
  page: number;
  pageSize: number;
  /** Open leads in the queue, ignoring column filters. */
  queueTotal: number;
  createdToday: number;
  panVerified: number;
  highCibil: number;
};

export type LeadListQuery = {
  page?: number;
  pageSize?: number;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  [filter: string]: string | number | undefined;
};

export async function getNewLeads(token: string, query: LeadListQuery = {}): Promise<LosLeadListResult> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value == null || value === '') continue;
    params.set(key, String(value));
  }
  const qs = params.toString();
  return authorizedLosRequest<LosLeadListResult>(
    token,
    `/leads/new${qs ? `?${qs}` : ''}`,
    { method: 'GET', cache: 'no-store' },
    'Failed to fetch new leads',
  );
}

/**
 * Authenticated workbook download for the leads dump. Caller must pass the table's active column
 * filters (same keys as the Leads table's columns) — the backend rejects an empty set.
 */
export async function downloadLeadsExport(
  token: string,
  filters: Partial<Record<string, string>>,
): Promise<void> {
  return downloadAuthenticatedWorkbook({
    token,
    path: '/leads/export',
    filters,
    timeoutMessage: 'Download timed out while building the leads workbook. Please try again.',
    fallbackErrorMessage: 'Failed to download leads',
    fallbackFilename: 'Leads.xlsx',
  });
}

function applicationListSearch(query: ApplicationListQuery): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value == null || value === '') continue;
    params.set(key, String(value));
  }
  return params.toString();
}

export async function getApplications(
  token: string,
  query: ApplicationListQuery = {},
): Promise<LosApplicationListResult> {
  const qs = applicationListSearch(query);
  return authorizedLosRequest<LosApplicationListResult>(
    token,
    `/applications${qs ? `?${qs}` : ''}`,
    { method: 'GET', cache: 'no-store' },
    'Failed to fetch applications',
  );
}

/** Documents badge. The list response omits it when that count is still running. */
export async function getApplicationPileCounts(
  token: string,
  query: ApplicationListQuery = {},
): Promise<LosApplicationPileCounts> {
  const qs = applicationListSearch(query);
  return authorizedLosRequest<LosApplicationPileCounts>(
    token,
    `/applications/piles${qs ? `?${qs}` : ''}`,
    { method: 'GET', cache: 'no-store' },
    'Failed to fetch application queue counts',
  );
}

/**
 * Authenticated workbook download for the applications dump. Caller must pass the table's active
 * column filters (same keys as the Applications table's columns) — the backend rejects an empty set.
 */
export async function downloadApplicationsExport(
  token: string,
  filters: Partial<Record<string, string>>,
): Promise<void> {
  return downloadAuthenticatedWorkbook({
    token,
    path: '/applications/export',
    filters,
    timeoutMessage: 'Download timed out while building the applications workbook. Please try again.',
    fallbackErrorMessage: 'Failed to download applications',
    fallbackFilename: 'Applications.xlsx',
  });
}

export async function getLeadDetails(token: string, leadUuid: string): Promise<LosLeadDetails> {
  return cachedAuthorizedLosGet<LosLeadDetails>(
    token,
    `/leads/${encodeURIComponent(leadUuid)}`,
    'Failed to fetch lead details',
  );
}

export async function getApplicationDetails(token: string, applicationUuid: string): Promise<LosApplicationDetails> {
  return cachedAuthorizedLosGet<LosApplicationDetails>(
    token,
    `/applications/${encodeURIComponent(applicationUuid)}`,
    'Failed to fetch application details',
  );
}

/** Absolute CDN/presigned URL, or LOS API path with `access_token` for `<img src>`. */
export function resolveLosKycPhotoSrc(
  url: string | null | undefined,
  token: string,
  photoVersion?: string | number | null,
): string | null {
  const raw = url?.trim();
  if (!raw) return null;
  if (/^https?:\/\//i.test(raw)) return raw;
  const base = clientApiUrl().replace(/\/+$/, '');
  const path = raw.startsWith('/') ? raw : `/${raw}`;
  const params = new URLSearchParams();
  params.set('access_token', token);
  if (photoVersion != null && String(photoVersion).trim()) {
    params.set('v', String(photoVersion));
  }
  return `${base}${path}?${params.toString()}`;
}

export async function fetchLosAuthenticatedBlob(token: string, path: string, fallbackMessage: string): Promise<Blob> {
  const response = await fetchWithTimeout(`${clientApiUrl()}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
  });

  if (!response.ok) {
    const body = await parseJsonResponse(response);
    throw new Error(messageFromBody(body) ?? fallbackMessage);
  }

  return response.blob();
}

type FetchBureauResponse = {
  success: boolean;
  configured: boolean;
  message?: string | null;
  transportError?: string | null;
};

export async function createApplicationCibilReport(
  token: string,
  payload: { leadUuid: string; mobileNumber: string; fullName: string; panNumber: string },
): Promise<void> {
  const vendorApiBase = clientApiUrl().replace(/\/los$/, '');
  const response = await fetchWithTimeout(`${vendorApiBase}/vendor/tenacio/bureau`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      leadUuid: payload.leadUuid,
      input: {
        mobileNumber: payload.mobileNumber,
        name: payload.fullName,
        panNumber: payload.panNumber,
        consent: true,
      },
    }),
    cache: 'no-store',
  });

  const body = (await parseJsonResponse(response)) as FetchBureauResponse | null;
  if (!response.ok) {
    throw new Error(messageFromBody(body) ?? 'Failed to create CIBIL report.');
  }
  if (!body?.success) {
    throw new Error(body?.message ?? body?.transportError ?? 'CIBIL report creation failed.');
  }
  invalidateClientReadCache();
}

export async function fetchApplicationLoanDocumentBlob(
  token: string,
  applicationUuid: string,
  docType: 'key-fact' | 'key-fact-disbursement',
): Promise<Blob> {
  return fetchLosAuthenticatedBlob(
    token,
    `/applications/${encodeURIComponent(applicationUuid)}/loan-documents/${encodeURIComponent(docType)}`,
    'Failed to fetch loan document PDF.',
  );
}

export async function fetchLoanNocPdfBlob(token: string, loanUuid: string): Promise<Blob> {
  return fetchLosAuthenticatedBlob(
    token,
    `/loans/${encodeURIComponent(loanUuid)}/noc`,
    'Failed to fetch NOC letter PDF.',
  );
}

export async function generateApplicationLoanDocuments(
  token: string,
  applicationUuid: string,
): Promise<{ applicationUuid: string; generated: string[] }> {
  return authorizedLosRequest(
    token,
    `/applications/${encodeURIComponent(applicationUuid)}/loan-documents/generate`,
    { method: 'POST' },
    'Failed to generate loan documents.',
  );
}
