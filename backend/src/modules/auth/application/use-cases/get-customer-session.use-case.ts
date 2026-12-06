import { Injectable, Logger } from '@nestjs/common';
import type { Request } from 'express';
import {
  customerHasOpenLoan,
  canDeactivateConvertedLeadForReapply,
  findLeadIdWithOpenLoanForCustomer,
} from '../../../../common/loan/customer-open-loan.util';
import { LEAD_INR_AMOUNT_MAX_DIGITS, LEAD_STATUS } from '../../../../common/constants/lead.constants';
import { getRejectedUntilIso } from '../../../../common/lead/lead-reapply-policy.util';
import { APPLICATION_KYC_STATUS, APPLICATION_STATUS } from '../../../../common/constants/application.constants';
import { BUREAU_FETCHED } from '../../../../common/constants/bureau-fetch.constants';
import { isBankNameMatchReviewPending } from '../../../../common/constants/bank.constants';
import { isAadhaarNameMismatchPendingReview } from '../../../../common/kyc/aadhaar-vendor-parse.util';
import { sessionAadhaarAllowsSkip } from '../../../../common/kyc/customer-aadhaar-for-application.util';
import { KycCompletionService } from '../../../../common/kyc/kyc-completion.service';
import { KycLivenessVideoIdentityService } from '../../../../common/kyc/kyc-liveness-video-identity.service';
import {
  formatLeadDetailForPortal,
  isLeadEmailVerifiedForPortal,
  isPanVerifiedFromDb,
  mergePortalProfileWithPriorPrefill,
} from '../../../../common/mappers/customer-portal-profile.mapper';
import { PAN_VERIFIED } from '../../../../common/constants/pan-verification.constants';
import type { CustomerSessionResult } from '../contracts/customer-session-result.contract';
import { PostBureauOfferService } from '../services/post-bureau-offer.service';
import { CustomerRepository } from '../../infrastructure/repositories/customer.repository';
import { LeadRepository } from '../../infrastructure/repositories/lead.repository';
import { SettingsRepository } from '../../infrastructure/repositories/settings.repository';
import {
  DIGILOCKER_AADHAAR_DOWNLOAD_MAX_ATTEMPTS,
  KYC_LIVENESS_MAX_ATTEMPTS,
} from '../../../../common/constants/kyc.constants';
import { VendorInternalErrorService } from '../../../../common/vendor/vendor-internal-error.service';
import { resolveLiveTenureDays } from '../../../../common/loan/loan-calculation.util';
import { syncExpectedRepaymentDateUntilDisbursed } from '../../../../common/loan/repayment-due-date.util';
import {
  extractActiveLivenessBlock,
  readHeadMovementSnapshot,
} from '../../../../common/kyc/kyc-head-movement.util';
import { isKycHeadMovementRequired } from '../../../../common/kyc/kyc-liveness-env.util';
import { fetchLatestApplicationKycSnapshot } from '../../../../prisma/application-kyc-snapshot.query';
import { PrismaService } from '../../../../prisma/prisma.service';

function countUploadedKycDocuments(aadhaarData: unknown): number {
  if (!aadhaarData || typeof aadhaarData !== 'object' || Array.isArray(aadhaarData)) {
    return 0;
  }
  const docs = (aadhaarData as { uploadedDocuments?: unknown }).uploadedDocuments;
  return Array.isArray(docs) ? docs.length : 0;
}

@Injectable()
export class GetCustomerSessionUseCase {
  constructor(
    private readonly customers: CustomerRepository,
    private readonly leads: LeadRepository,
    private readonly prisma: PrismaService,
    private readonly settings: SettingsRepository,
    private readonly postBureauOffer: PostBureauOfferService,
    private readonly vendorInternalError: VendorInternalErrorService,
    private readonly kycCompletion: KycCompletionService,
    private readonly livenessVideoIdentity: KycLivenessVideoIdentityService,
  ) {}

  async execute(req: Request): Promise<CustomerSessionResult> {
    const logger = new Logger(GetCustomerSessionUseCase.name);
    const session = req.customerSession;
    if (!session) {
      return { authenticated: false };
    }

    const customer = await this.customers.findByUuid(undefined, session.sub);
    if (!customer) {
      return { authenticated: false };
    }

    const noLeadResult = {
      authenticated: true as const,
      customerId: customer.uuid,
      mobileNumber: customer.mobileNumber,
      lead: null,
      profile: null,
      journey: {
        detailsCompleted: false,
        loanSelectionCompleted: false,
        loanDocumentsCompleted: false,
        loanDocumentsAccepted: false,
        kycCompleted: false,
        referencesCompleted: false,
        bankDetailsCompleted: false,
        bankNameReviewPending: false,
        bankVerificationFailed: false,
        aadhaarNameReviewPending: false,
        applicationStatus: null,
        isAutoApproved: false,
        applicationApproved: false,
        disbursed: false,
      },
      preApprovedAmountInr: null,
      loanSelection: null,
      leadReferences: [],
      kycFaceProgress: null,
      bankVerificationProgress: null,
      hasOpenLoan: false,
      profilePrefillFromPriorApplication: false,
      inrAmountMaxDigits: LEAD_INR_AMOUNT_MAX_DIGITS,
    };

    const hasOpenLoan = await customerHasOpenLoan(this.prisma.client, customer.id);
    noLeadResult.hasOpenLoan = hasOpenLoan;

    let leadRow = await this.leads.findActiveByCustomerId(customer.id);

    // Disbursement must not drop the lead — restore CONVERTED lead if it was wrongly deactivated.
    if (!leadRow && hasOpenLoan) {
      const openLoanLeadId = await findLeadIdWithOpenLoanForCustomer(this.prisma.client, customer.id);
      if (openLoanLeadId) {
        await this.leads.reactivate(openLoanLeadId);
        leadRow = await this.leads.findActiveByCustomerId(customer.id);
      }
    }

    if (!leadRow) {
      return noLeadResult;
    }

    let statusName = leadRow.leadStatus.name;

    if (statusName === LEAD_STATUS.INTERNAL_ERROR) {
      const providerName = (process.env.TENACIO_PROVIDER ?? 'Tenacio').trim();
      const recovered =
        (await this.vendorInternalError.recoverLeadIfVendorFailuresCleared(
          leadRow.id,
          providerName,
        )) || (await this.vendorInternalError.recoverLeadIfAadhaarCaptured(leadRow.id));
      if (recovered) {
        const refreshedLead = await this.leads.findActiveByCustomerId(customer.id);
        if (refreshedLead) {
          leadRow = refreshedLead;
          statusName = leadRow.leadStatus.name;
        }
      }
    }

    // Spurious new lead while an open loan exists — drop it and restore the disbursed lead.
    if (
      hasOpenLoan &&
      statusName !== LEAD_STATUS.CONVERTED &&
      statusName !== LEAD_STATUS.REJECTED &&
      statusName !== LEAD_STATUS.BLACKLISTED
    ) {
      await this.leads.deactivate(leadRow.id);
      const openLoanLeadId = await findLeadIdWithOpenLoanForCustomer(this.prisma.client, customer.id);
      if (openLoanLeadId) {
        await this.leads.reactivate(openLoanLeadId);
        leadRow = await this.leads.findActiveByCustomerId(customer.id);
        if (!leadRow) {
          return noLeadResult;
        }
        statusName = leadRow.leadStatus.name;
      } else {
        return noLeadResult;
      }
    }

    // Never deactivate the CONVERTED lead on session load while a loan is still open.
    // Once the loan is CLOSED / WRITTEN_OFF, free the customer to start a fresh application
    // (same rule as mobile OTP reapply) — otherwise journey-complete keeps routing to /thank-you.
    if (!hasOpenLoan && statusName === LEAD_STATUS.CONVERTED) {
      const mayReapply = await canDeactivateConvertedLeadForReapply(this.prisma.client, leadRow.id);
      if (mayReapply) {
        await this.leads.deactivate(leadRow.id);
        return noLeadResult;
      }
    }

    if (
      !hasOpenLoan &&
      statusName !== LEAD_STATUS.REJECTED &&
      statusName !== LEAD_STATUS.BLACKLISTED &&
      (leadRow.leadDetail?.bureauFetched ?? 0) === BUREAU_FETCHED.SUCCESS
    ) {
      const synced = await this.syncOfferEligibilityForLead(leadRow, customer.id);
      if (synced && synced.id === leadRow.id) {
        leadRow = synced;
        statusName = leadRow.leadStatus.name;
      }
    }

    // REJECTED or BLACKLISTED → compute rejectedUntil based on the applicable cooldown.
    let rejectedUntil: string | null = null;
    if (statusName === LEAD_STATUS.REJECTED || statusName === LEAD_STATUS.BLACKLISTED) {
      const leadPolicy = await this.settings.loadCustomerLeadPolicySettings();
      rejectedUntil = getRejectedUntilIso(leadRow, leadPolicy);

      if (!rejectedUntil) {
        await this.leads.deactivate(leadRow.id);
        return noLeadResult;
      }
    }

    const leadIdentity = {
      leadFullName: leadRow.leadDetail?.fullName ?? null,
      leadDateOfBirth: leadRow.leadDetail?.dateOfBirth ?? null,
      leadGender: leadRow.leadDetail?.gender?.key ?? leadRow.leadDetail?.gender?.name ?? null,
    };
    let application = await fetchLatestApplicationKycSnapshot(this.prisma.client, {
      leadId: leadRow.id,
      customerId: customer.id,
    });
    if (
      application &&
      !sessionAadhaarAllowsSkip({
        formJson: application.digilockerAadhaarFormJson ?? null,
        ...leadIdentity,
      })
    ) {
      const linked = await this.kycCompletion.linkReusableAadhaarToApplication({
        applicationId: application.id,
        customerId: customer.id,
        mobileNumber: customer.mobileNumber,
        ...leadIdentity,
      });
      if (linked.linked || linked.complete) {
        application =
          (await fetchLatestApplicationKycSnapshot(this.prisma.client, {
            leadId: leadRow.id,
            customerId: customer.id,
          })) ?? application;
      }
    }
    if (application && (await this.livenessVideoIdentity.recheckPassedClipIfNeeded(application.id))) {
      application =
        (await fetchLatestApplicationKycSnapshot(this.prisma.client, {
          leadId: leadRow.id,
          customerId: customer.id,
        })) ?? application;
    }

    const emailVerified = isLeadEmailVerifiedForPortal(
      statusName,
      application?.email ?? null,
      application?.emailVerificationType ?? null,
    );

    const currentProfile = formatLeadDetailForPortal(leadRow.leadDetail);
    const needsPriorProfilePrefill = !(
      currentProfile?.fullName?.trim() &&
      currentProfile?.dob?.trim() &&
      currentProfile?.gender &&
      currentProfile?.occupation &&
      currentProfile?.addressLine1?.trim() &&
      currentProfile?.currentCity?.trim() &&
      currentProfile?.pincode?.trim() &&
      currentProfile?.emailId?.trim() &&
      currentProfile?.panNumber?.trim()
    );

    const [applicationExtras, leadReferenceRows, priorLeadDetail] = await Promise.all([
      application
        ? this.prisma.client.application.findUnique({
            where: { id: application.id },
            select: {
              updatedAt: true,
              preApprovedLoanAmount: true,
              applicationStatusNote: true,
              autoApprovedAt: true,
              applicationStatus: { select: { name: true } },
              details: {
                select: {
                  pennyDropAttempts: true,
                  selectedLoanAmount: true,
                  reasonForLoanId: true,
                  expectedRepaymentDays: true,
                  expectedRepaymentDate: true,
                  bankAccountNumber: true,
                  ifscCode: true,
                  bankName: true,
                },
              },
              loanAccount: {
                select: {
                  disbursedAt: true,
                  loanMaturityDate: true,
                  loanAccountNumber: true,
                },
              },
            },
          })
        : Promise.resolve(null),
      application
        ? this.prisma.client.applicationReference.findMany({
            where: {
              applicationId: application.id,
              fullName: { not: '' },
              mobileNumber: { not: '' },
            },
            orderBy: { referenceIndex: 'asc' },
            select: {
              referenceIndex: true,
              fullName: true,
              mobileNumber: true,
              relationId: true,
            },
          })
        : Promise.resolve([]),
      needsPriorProfilePrefill
        ? this.leads.findLatestPriorLeadDetailForCustomer(customer.id, leadRow.id)
        : Promise.resolve(null),
    ]);

    const profile = mergePortalProfileWithPriorPrefill(
      currentProfile,
      formatLeadDetailForPortal(priorLeadDetail),
    );

    const appDetails = applicationExtras?.details ?? null;
    const loanAccount = applicationExtras?.loanAccount ?? null;

    let expectedRepaymentDate = appDetails?.expectedRepaymentDate ?? null;
    let expectedRepaymentDays = appDetails?.expectedRepaymentDays ?? null;
    let loanDocumentsReviewedAt = application?.loanDocumentsReviewedAt ?? null;
    if (application && expectedRepaymentDate && !loanAccount) {
      const docsAccepted = Boolean(application.loanDocumentsAcceptedAt);
      const synced = await syncExpectedRepaymentDateUntilDisbursed(this.prisma.client, {
        applicationId: application.id,
        storedDate: expectedRepaymentDate,
        storedDays: expectedRepaymentDays,
        disbursed: false,
        invalidateUnsignedDocuments: !docsAccepted,
      });
      expectedRepaymentDate = synced.expectedRepaymentDate;
      expectedRepaymentDays = synced.expectedRepaymentDays;
    }

    const profileFieldsComplete = Boolean(
      currentProfile?.fullName?.trim() &&
        currentProfile?.dob?.trim() &&
        currentProfile?.gender &&
        currentProfile?.occupation &&
        currentProfile?.addressLine1?.trim() &&
        currentProfile?.currentCity?.trim() &&
        currentProfile?.pincode?.trim() &&
        currentProfile?.creditConsentAccepted,
    );
    const panChecksComplete =
      isPanVerifiedFromDb(leadRow.leadDetail?.panVerified) ||
      leadRow.leadDetail?.panVerified === PAN_VERIFIED.API_DISABLED;
    const bureauFetchEnabled = await this.settings.isBureauFetchEnabled();
    const bureauChecksComplete =
      !bureauFetchEnabled ||
      (leadRow.leadDetail?.bureauFetched ?? 0) === BUREAU_FETCHED.SUCCESS;
    const detailsCompleted = profileFieldsComplete && panChecksComplete && bureauChecksComplete;

    // A saved amount, tenure, and purpose means selection finished. The stored
    // pre-approved ceiling can be absent when the offer was computed live.
    const loanSelectionCompleted = Boolean(
      appDetails?.selectedLoanAmount != null &&
        appDetails?.expectedRepaymentDays != null &&
        appDetails?.reasonForLoanId != null,
    );

    const loanDocumentsCompleted = Boolean(loanDocumentsReviewedAt);
    const loanDocumentsAccepted = Boolean(application?.loanDocumentsAcceptedAt);

    const kycDocsCount = countUploadedKycDocuments(application?.digilockerAadhaarFormJson);
    const digilockerCaptured = sessionAadhaarAllowsSkip({
      formJson: application?.digilockerAadhaarFormJson ?? null,
      leadFullName: leadRow.leadDetail?.fullName ?? currentProfile?.fullName ?? null,
      leadDateOfBirth: leadRow.leadDetail?.dateOfBirth ?? null,
      leadGender:
        leadRow.leadDetail?.gender?.key ??
        leadRow.leadDetail?.gender?.name ??
        currentProfile?.gender ??
        null,
    });
    const aadhaarNameReviewPending = isAadhaarNameMismatchPendingReview(
      application?.digilockerAadhaarFormJson ?? null,
    );
    const hasSavedSelfie = Boolean(application?.selfieRelativePath?.trim());
    const headMovement = readHeadMovementSnapshot(
      extractActiveLivenessBlock(application?.livenessVendorJson),
    );
    const livenessPassed = application?.livenessPassed === true;
    const livenessCheckCompleted = application?.livenessCheckCompleted === true;
    const livenessAttempts = application?.livenessAttempts ?? 0;
    const headMovementRequired = isKycHeadMovementRequired();
    /** When gated on, the face step stays open until a head-movement clip scores a pass. */
    const headMovementSatisfied = !headMovementRequired || headMovement.passed;
    /** DigiLocker + selfie + local Aadhaar face match (`livenessPassed`). Tenacio skip ≠ complete. */
    const faceStepCompleteForJourney = Boolean(
      application && digilockerCaptured && hasSavedSelfie && livenessPassed && headMovementSatisfied,
    );

    /**
     * DigiLocker alone must not finish the KYC journey (bank details stay blocked).
     * Older DigiLocker flows wrote `kyc_status = COMPLETED` — clear that stale flag when
     * DigiLocker data is present but the face step is not complete.
     */
    let applicationKycStatus = application?.kycStatus ?? APPLICATION_KYC_STATUS.NOT_DONE;
    if (
      application &&
      digilockerCaptured &&
      !faceStepCompleteForJourney &&
      Number(applicationKycStatus) === Number(APPLICATION_KYC_STATUS.COMPLETED)
    ) {
      await this.prisma.client.applicationKyc.update({
        where: { applicationId: application.id },
        data: {
          kycStatus: APPLICATION_KYC_STATUS.NOT_DONE,
          kycCompletedAt: null,
        },
      });
      applicationKycStatus = APPLICATION_KYC_STATUS.NOT_DONE;
    } else if (
      application &&
      faceStepCompleteForJourney &&
      Number(applicationKycStatus) !== Number(APPLICATION_KYC_STATUS.COMPLETED)
    ) {
      const healed = await this.kycCompletion.ensureCompletedWhenFaceStepDone({
        applicationId: application.id,
        customerId: customer.id,
      });
      if (healed.healed) {
        applicationKycStatus = healed.kycStatus;
      }
    }

    const kycCompleted = Boolean(
      faceStepCompleteForJourney ||
        (Number(applicationKycStatus) === Number(APPLICATION_KYC_STATUS.COMPLETED) &&
          digilockerCaptured &&
          hasSavedSelfie &&
          livenessPassed &&
          headMovementSatisfied) ||
        (kycDocsCount >= 3 && livenessPassed && headMovementSatisfied && digilockerCaptured),
    );

    const leadReferences = leadReferenceRows.map((row) => ({
      referenceIndex: row.referenceIndex,
      fullName: row.fullName,
      mobileNumber: row.mobileNumber,
      relationId: row.relationId,
    }));
    const referencesCompleted = leadReferences.length >= 2;

    const applicationStatusName = applicationExtras?.applicationStatus.name ?? null;
    const isAutoApproved = Boolean(applicationExtras?.autoApprovedAt) ||
      applicationStatusName === APPLICATION_STATUS.AUTO_APPROVED;
    const applicationApproved =
      applicationStatusName === APPLICATION_STATUS.APPROVED ||
      applicationStatusName === APPLICATION_STATUS.DISBURSAL_INPROCESS ||
      applicationStatusName === APPLICATION_STATUS.DISBURSAL_FAILED ||
      applicationStatusName === APPLICATION_STATUS.DISBURSED ||
      Boolean(loanAccount);
    const disbursed =
      applicationStatusName === APPLICATION_STATUS.DISBURSED || Boolean(loanAccount);
    const bankNameReviewPending = isBankNameMatchReviewPending({
      statusName: applicationStatusName,
      statusNote: applicationExtras?.applicationStatusNote,
    });
    const bankDetailsCompleted = Boolean(
      appDetails?.bankAccountNumber?.trim() && appDetails?.ifscCode?.trim(),
    );
    const pennyDropRetryCount = await this.settings.loadPennyDropRetryCount();
    const pennyDropAttempts = applicationExtras?.details?.pennyDropAttempts ?? 0;
    const bankVerificationFailed =
      bankNameReviewPending ||
      applicationStatusName === APPLICATION_STATUS.PENNYDROP_FAILED ||
      (!bankDetailsCompleted &&
        pennyDropRetryCount > 0 &&
        pennyDropAttempts >= pennyDropRetryCount);

    const loanSelection =
      appDetails &&
      (appDetails.selectedLoanAmount != null ||
        expectedRepaymentDays != null ||
        expectedRepaymentDate != null)
        ? {
            amountInr:
              appDetails.selectedLoanAmount != null ? appDetails.selectedLoanAmount.toString() : null,
            // Before disbursement, show tenure as-of today → repay date (not selection-day freeze).
            tenureDays: loanAccount
              ? (expectedRepaymentDays ?? null)
              : resolveLiveTenureDays(
                  expectedRepaymentDate,
                  new Date(),
                  expectedRepaymentDays,
                ),
            maturityDate: loanAccount?.loanMaturityDate
              ? loanAccount.loanMaturityDate.toISOString().slice(0, 10)
              : expectedRepaymentDate
                ? expectedRepaymentDate.toISOString().slice(0, 10)
                : null,
          }
        : null;

    const applicationKycFlags =
      application != null
        ? await this.prisma.client.applicationKyc.findUnique({
            where: { applicationId: application.id },
            select: {
              digilockerAadhaarDownloadAttempts: true,
              digilockerFallbackEligible: true,
            },
          })
        : null;
    const digilockerAadhaarDownloadAttempts =
      applicationKycFlags?.digilockerAadhaarDownloadAttempts ?? 0;
    const digilockerFallbackAvailable = Boolean(
      applicationKycFlags?.digilockerFallbackEligible &&
        !digilockerCaptured &&
        statusName !== LEAD_STATUS.REJECTED &&
        statusName !== LEAD_STATUS.BLACKLISTED,
    );

    const kycFaceProgress =
      application != null
        ? {
            applicationKycStatus: applicationKycStatus,
            digilockerAadhaarCaptured: digilockerCaptured,
            selfieCaptured: hasSavedSelfie,
            livenessPassed,
            livenessCheckCompleted,
            /** Always require the face pipeline (local Aadhaar↔selfie match); Tenacio may still be skipped. */
            livenessRequired: true,
            digilockerAadhaarForm: application.digilockerAadhaarFormJson ?? null,
            digilockerAadhaarPhotoUrl: application.aadhaarPhotoRelativePath?.trim()
              ? '/auth/kyc/digilocker-aadhaar-photo'
              : null,
            kycSelfiePhotoUrl: hasSavedSelfie ? '/auth/kyc/selfie-photo' : null,
            selfieUpdatedAt:
              hasSavedSelfie && applicationExtras?.updatedAt
                ? applicationExtras.updatedAt.toISOString()
                : null,
            digilockerAadhaarDownloadAttempts,
            digilockerAadhaarDownloadMaxAttempts: DIGILOCKER_AADHAAR_DOWNLOAD_MAX_ATTEMPTS,
            digilockerFallbackAvailable,
            livenessAttempts,
            livenessMaxAttempts: KYC_LIVENESS_MAX_ATTEMPTS,
            headMovementRequired,
            headMovementCaptured: headMovement.captured,
            headMovementPassed: headMovement.passed,
            headMovementScore: headMovement.score,
          }
        : null;

    const bankVerificationProgress =
      application && kycCompleted && (!bankDetailsCompleted || bankVerificationFailed)
        ? {
            attemptsUsed: pennyDropAttempts,
            attemptsAllowed: pennyDropRetryCount,
            retryLimitReached: pennyDropAttempts >= pennyDropRetryCount,
          }
        : null;

    const preApprovedRaw = applicationExtras?.preApprovedLoanAmount;
    const preApprovedAmountInr =
      preApprovedRaw != null && Number.isFinite(Number(preApprovedRaw))
        ? Math.floor(Number(preApprovedRaw))
        : null;

    return {
      authenticated: true,
      customerId: customer.uuid,
      mobileNumber: customer.mobileNumber,
      lead: {
        uuid: leadRow.uuid,
        status: statusName,
        email: application?.email ?? null,
        emailVerified,
        rejectedUntil,
      },
      profile,
      journey: {
        detailsCompleted,
        loanSelectionCompleted,
        loanDocumentsCompleted,
        loanDocumentsAccepted,
        kycCompleted,
        referencesCompleted,
        bankDetailsCompleted,
        bankNameReviewPending,
        bankVerificationFailed,
        aadhaarNameReviewPending,
        applicationStatus: applicationStatusName,
        isAutoApproved,
        applicationApproved,
        disbursed,
      },
      preApprovedAmountInr:
        preApprovedAmountInr != null && preApprovedAmountInr > 0 ? preApprovedAmountInr : null,
      loanSelection,
      leadReferences,
      kycFaceProgress,
      bankVerificationProgress,
      hasOpenLoan,
      profilePrefillFromPriorApplication: Boolean(priorLeadDetail),
      inrAmountMaxDigits: LEAD_INR_AMOUNT_MAX_DIGITS,
    };
  }

  /**
   * A bureau pull can succeed and still fail post-BRE. If that rejection was missed,
   * apply it now so the portal session and journey routing stay consistent.
   */
  private async syncOfferEligibilityForLead(
    leadRow: NonNullable<Awaited<ReturnType<LeadRepository['findActiveByCustomerId']>>>,
    customerId: bigint,
  ) {
    const logger = new Logger(GetCustomerSessionUseCase.name);
    try {
      const rejected = await this.postBureauOffer.rejectIfPostBreFailed({
        leadId: leadRow.id,
        customerId,
        leadUuid: leadRow.uuid,
        reuseRecentPass: true,
      });
      if (!rejected) return leadRow;
      return (await this.leads.findActiveByCustomerId(customerId)) ?? leadRow;
    } catch (err) {
      logger.error(
        `Post-BRE re-check failed (leadId=${leadRow.id.toString()}): ${err instanceof Error ? err.stack : String(err)}`,
      );
      return leadRow;
    }
  }
}
