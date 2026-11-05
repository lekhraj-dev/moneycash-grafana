import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { APPLICATION_STATUS } from '../constants/application.constants';
import { isBankNameMatchReviewPending } from '../constants/bank.constants';
import { extractCibilReportData } from '../cibil/cibil-report-data.extractor';
import {
  extractAadhaarIdentityFromVendor,
} from '../kyc/aadhaar-lead-identity-match.util';
import {
  isAadhaarNameMismatchPendingReview,
} from '../kyc/aadhaar-vendor-parse.util';
import { extractLocalFaceMatchFromVendorJson } from '../kyc/kyc-face-match-inspection-persist.util';
import {
  extractActiveLivenessBlock,
  readHeadMovementSnapshot,
} from '../kyc/kyc-head-movement.util';
import { parsePersistedSelfieFaceValidation } from '../kyc/kyc-selfie-face-inspection-persist.util';
import { PrismaService } from '../../prisma/prisma.service';
import { SettingsRepository } from '../../modules/auth/infrastructure/repositories/settings.repository';
import {
  AUTO_APPROVE_SKIP_STATUSES,
  buildAutoApproveMetricChecks,
  evaluateAutoApproveConditions,
  toDobYmd,
  type AutoApproveEvaluation,
  type AutoApproveHardBlock,
  type AutoApproveMetricCheck,
} from './auto-approve-evaluator.util';
import { customerJourneyGaps } from './customer-journey-complete.util';

export type AutoApproveApplyResult = AutoApproveEvaluation & {
  statusCode: string;
  autoApprovedAt: string | null;
};

export type AutoApproveMetricsView = {
  applicationUuid: string;
  statusCode: string;
  statusLabel: string;
  wouldAutoApprove: boolean;
  note: string | null;
  passedCount: number;
  failedCount: number;
  checks: AutoApproveMetricCheck[];
};

@Injectable()
export class AutoApproveService {
  private readonly logger = new Logger(AutoApproveService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsRepository,
  ) {}

  /**
   * Read-only auto-approve matrix. Does not change application status.
   * Each check includes the observed value, the requirement, and pass or fail.
   */
  async explainByUuid(applicationUuid: string): Promise<AutoApproveMetricsView> {
    const application = await this.loadApplication({ uuid: applicationUuid });
    if (!application) {
      throw new NotFoundException('Application not found');
    }

    const inspected = await this.inspect(application);
    const statusName = application.applicationStatus.name;
    const statusLabel = application.applicationStatus.displayName?.trim() || statusName;
    const skipped = AUTO_APPROVE_SKIP_STATUSES.has(statusName);

    return {
      applicationUuid: application.uuid,
      statusCode: statusName,
      statusLabel,
      wouldAutoApprove: skipped
        ? statusName === APPLICATION_STATUS.AUTO_APPROVED
        : inspected.evaluation.passed,
      note: skipped ? `Auto-approve does not change applications in ${statusLabel}.` : null,
      passedCount: inspected.checks.filter((check) => check.status === 'passed').length,
      failedCount: inspected.checks.filter((check) => check.status === 'failed').length,
      checks: inspected.checks,
    };
  }

  /**
   * Evaluate post-eSign auto-approve gates and set AUTO_APPROVED or ensure IN_REVIEW.
   * Idempotent when already AUTO_APPROVED / APPROVED / disbursed / rejected.
   */
  async evaluateAndApply(applicationId: bigint): Promise<AutoApproveApplyResult | null> {
    const application = await this.loadApplication({ id: applicationId });

    if (!application) {
      this.logger.warn(`Auto-approve skipped: application ${applicationId} not found`);
      return null;
    }

    const statusName = application.applicationStatus.name;
    if (AUTO_APPROVE_SKIP_STATUSES.has(statusName)) {
      return {
        passed: statusName === APPLICATION_STATUS.AUTO_APPROVED,
        failures: statusName === APPLICATION_STATUS.AUTO_APPROVED ? [] : ['status_not_eligible'],
        statusCode: statusName,
        autoApprovedAt: application.autoApprovedAt?.toISOString() ?? null,
      };
    }

    const { evaluation } = await this.inspect(application);

    if (evaluation.passed) {
      const autoStatus = await this.prisma.client.applicationStatus.findFirst({
        where: { name: APPLICATION_STATUS.AUTO_APPROVED, isActive: true },
        select: { id: true },
      });
      if (!autoStatus) {
        this.logger.error('AUTO_APPROVED application status is not configured');
        await this.ensureInReview(application.id, statusName);
        return {
          passed: false,
          failures: ['status_not_eligible'],
          statusCode: statusName,
          autoApprovedAt: null,
        };
      }

      const now = new Date();
      await this.prisma.client.application.update({
        where: { id: application.id },
        data: {
          applicationStatusId: autoStatus.id,
          applicationStatusNote: null,
          autoApprovedAt: application.autoApprovedAt ?? now,
        },
      });

      this.logger.log(
        `Application ${application.uuid} set to AUTO_APPROVED after eSign auto-approve gates passed`,
      );

      return {
        ...evaluation,
        statusCode: APPLICATION_STATUS.AUTO_APPROVED,
        autoApprovedAt: (application.autoApprovedAt ?? now).toISOString(),
      };
    }

    const reviewStatus = await this.ensureInReview(application.id, statusName);
    this.logger.log(
      `Application ${application.uuid} remains ${reviewStatus} after auto-approve fail: ${evaluation.failures.join(',')}`,
    );

    return {
      ...evaluation,
      statusCode: reviewStatus,
      autoApprovedAt: null,
    };
  }

  private async loadApplication(where: { id: bigint } | { uuid: string }) {
    return this.prisma.client.application.findUnique({
      where,
      select: {
        id: true,
        uuid: true,
        customerId: true,
        leadId: true,
        applicationStatusNote: true,
        autoApprovedAt: true,
        applicationStatus: { select: { id: true, name: true, displayName: true } },
        details: {
          select: {
            selectedLoanAmount: true,
            emailVerifiedAt: true,
            loanDocumentsAcceptedAt: true,
            bankAccountNumber: true,
          },
        },
        kyc: {
          select: {
            kycStatus: true,
            kycCompletedAt: true,
            selfieFaceValidationJson: true,
            selfieFaceValidationPassed: true,
            faceMatchCheckedAt: true,
            livenessVendorJson: true,
          },
        },
        bankAccountDetails: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            nameAtBank: true,
            accountHolderName: true,
          },
        },
        references: {
          where: { fullName: { not: '' }, mobileNumber: { not: '' } },
          select: { id: true },
        },
        lead: {
          select: {
            leadDetail: {
              select: {
                fullName: true,
                panCardName: true,
                dateOfBirth: true,
                panVerified: true,
                bureauFetched: true,
                bureauReportId: true,
                bureauReport: { select: { rawPayload: true } },
              },
            },
          },
        },
        customer: {
          select: {
            panNsdlCache: {
              select: { fullName: true, dateOfBirth: true },
            },
            customerKycs: {
              orderBy: { createdAt: 'desc' },
              take: 1,
              select: { aadhaarData: true },
            },
          },
        },
      },
    });
  }

  private async inspect(application: NonNullable<Awaited<ReturnType<AutoApproveService['loadApplication']>>>) {
    const thresholds = await this.settings.loadAutoApproveSettings();
    const statusName = application.applicationStatus.name;
    const leadDetail = application.lead.leadDetail;
    const aadhaarData = application.customer.customerKycs[0]?.aadhaarData ?? null;
    const bankRow = application.bankAccountDetails[0];
    const journeyInput = {
      fullName: leadDetail?.fullName,
      panVerified: leadDetail?.panVerified,
      bureauFetched: leadDetail?.bureauFetched,
      hasBureauReport: Boolean(leadDetail?.bureauReportId),
      selectedLoanAmount: application.details?.selectedLoanAmount,
      emailVerifiedAt: application.details?.emailVerifiedAt,
      loanDocumentsAcceptedAt: application.details?.loanDocumentsAcceptedAt,
      kycStatus: application.kyc?.kycStatus,
      kycCompletedAt: application.kyc?.kycCompletedAt,
      bankAccountNumber: application.details?.bankAccountNumber,
      referencesCount: application.references.length,
    };
    const journeyGaps = customerJourneyGaps(journeyInput);
    const journeyComplete = journeyGaps.length === 0;
    const bankNameReviewPending = isBankNameMatchReviewPending({
      statusName,
      statusNote: application.applicationStatusNote,
    });
    const aadhaarNameReviewPending = isAadhaarNameMismatchPendingReview(aadhaarData);

    let hardBlock: AutoApproveHardBlock | null = null;
    if (!thresholds.enabled) {
      hardBlock = 'disabled';
    } else if (!journeyComplete) {
      hardBlock = 'journey_incomplete';
    } else if (bankNameReviewPending) {
      hardBlock = 'bank_name_review_pending';
    } else if (aadhaarNameReviewPending) {
      hardBlock = 'aadhaar_name_review_pending';
    }

    const selfie = parsePersistedSelfieFaceValidation(
      application.kyc?.selfieFaceValidationJson,
      application.kyc?.selfieFaceValidationPassed === true,
      application.kyc?.faceMatchCheckedAt ?? null,
    );
    const faceMatch = extractLocalFaceMatchFromVendorJson(application.kyc?.livenessVendorJson);
    const headMovement = readHeadMovementSnapshot(
      extractActiveLivenessBlock(application.kyc?.livenessVendorJson),
    );

    const aadhaarIdentity = extractAadhaarIdentityFromVendor(aadhaarData);
    const cibil = leadDetail?.bureauReport?.rawPayload
      ? extractCibilReportData(leadDetail.bureauReport.rawPayload)
      : null;

    const panName =
      leadDetail?.panCardName?.trim() ||
      application.customer.panNsdlCache?.fullName?.trim() ||
      null;
    const panDobYmd = toDobYmd(application.customer.panNsdlCache?.dateOfBirth ?? null);
    const bankName =
      bankRow?.nameAtBank?.trim() || bankRow?.accountHolderName?.trim() || null;
    const scores = {
      selfieQualityScore: selfie?.bestComputedConfidence ?? null,
      aadhaarFaceMatchScore: faceMatch?.matchScore ?? null,
      activeLivenessScore: headMovement.score,
    };
    const identity = {
      applicationName: leadDetail?.fullName ?? null,
      panName,
      aadhaarName: aadhaarIdentity.fullName,
      cibilName: cibil?.consumerName && cibil.consumerName !== 'Consumer' ? cibil.consumerName : null,
      bankName,
      applicationDobYmd: toDobYmd(leadDetail?.dateOfBirth ?? null),
      panDobYmd,
      aadhaarDobYmd: toDobYmd(aadhaarIdentity.dateOfBirth),
      cibilDobYmd: toDobYmd(cibil?.dateOfBirth ?? null),
    };

    return {
      evaluation: evaluateAutoApproveConditions({
        thresholds,
        hardBlock,
        scores,
        identity,
      }),
      checks: buildAutoApproveMetricChecks({
        thresholds,
        journeyComplete,
        journeyGaps,
        bankNameReviewPending,
        aadhaarNameReviewPending,
        scores,
        identity,
      }),
    };
  }

  private async ensureInReview(applicationId: bigint, currentStatus: string): Promise<string> {
    if (
      currentStatus === APPLICATION_STATUS.IN_REVIEW ||
      currentStatus === APPLICATION_STATUS.UNDER_REVIEW
    ) {
      return currentStatus;
    }

    const inReview = await this.prisma.client.applicationStatus.findFirst({
      where: { name: APPLICATION_STATUS.IN_REVIEW, isActive: true },
      select: { id: true },
    });
    if (!inReview) {
      this.logger.error('IN_REVIEW application status is not configured');
      return currentStatus;
    }

    await this.prisma.client.application.update({
      where: { id: applicationId },
      data: { applicationStatusId: inReview.id },
    });
    return APPLICATION_STATUS.IN_REVIEW;
  }
}
