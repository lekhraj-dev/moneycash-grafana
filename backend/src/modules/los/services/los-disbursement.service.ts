import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import {
  APPLICATION_STATUS,
} from '../../../common/constants/application.constants';
import { isBankNameMatchReviewPending } from '../../../common/constants/bank.constants';
import { isAadhaarNameMismatchPendingReview } from '../../../common/kyc/aadhaar-vendor-parse.util';
import {
  LOAN_DOCUMENT_PDF_FILES,
  LOAN_DOCUMENT_TYPE,
} from '../../../common/constants/loan-document.constants';
import { LOAN_STATUS } from '../../../common/constants/loan.constants';
import {
  EasebuzzWireService,
  type EasebuzzQuickTransferResult,
} from '../../../common/easebuzz/easebuzz-wire.service';
import {
  buildDisbursementUniqueRequestNumber,
  buildGatewayTransferJsonForPersist,
  classifyEasebuzzDisbursementStatus,
  isEasebuzzDuplicateUniqueRequestNumber,
  mapEasebuzzTransferLog,
  parseEasebuzzQuickTransferInitiate,
  uniqueRequestNumberFromGatewayJson,
  uniqueRequestNumberFromVendorPayload,
  type EasebuzzDisbursementPhase,
} from '../../../common/easebuzz/easebuzz-transfer-log.util';
import { EmailService } from '../../../common/email/email.service';
import { KycCompletionService } from '../../../common/kyc/kyc-completion.service';
import { KycFilesService } from '../../../common/kyc/kyc-files.service';
import { isCustomerJourneyComplete } from '../../../common/loan/customer-journey-complete.util';
import { loadDisbursementPaymentMode } from '../../../common/loan/disbursement-payment-mode.util';
import { resolveLoanAccountNumberAtDisbursement } from '../../../common/loan/loan-account-number.util';
import { computeFeeAmountsFromLoanDetail } from '../../../common/loan/loan-disbursement-view.util';
import {
  buildManualDisbursalTransferJson,
  isManualBankDisbursal,
} from '../../../common/loan/manual-disbursal.util';
import { computeTenureDays, decimalToNumber, istCalendarDateUtc } from '../../../common/loan/loan-calculation.util';
import { resolveRepaymentDueDateUtc } from '../../../common/loan/repayment-due-date.util';
import { RedisService } from '../../../common/redis/redis.service';
import { LoanDocumentApplicationService } from '../../auth/application/services/loan-document-application.service';
import { PrismaService } from '../../../prisma/prisma.service';
import { LOS_PERMISSIONS } from '../auth/los-permissions.catalog';
import { LosPermissionService } from '../auth/los-permission.service';

const DISBURSE_LOCK_TTL_SEC = 180;
const PENDING_URN_TTL_SEC = 24 * 60 * 60;

function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) return '***';
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}***@${domain}`;
}

function maskAccount(account: string): string {
  const digits = account.replace(/\D/g, '');
  if (digits.length <= 4) return '****';
  return `${'*'.repeat(Math.max(0, digits.length - 4))}${digits.slice(-4)}`;
}

function disbursalStatusNote(vendorStatus: string | null, message: string | null): string | null {
  const detail = (message || vendorStatus || '').trim();
  if (!detail) return null;
  return `Easebuzz: ${detail}`.slice(0, 256);
}

function disbursalFailureMessage(gatewayTransferJson: unknown, vendorStatus: string | null): string | null {
  const logged = mapEasebuzzTransferLog(gatewayTransferJson);
  return logged?.failureReason ?? (vendorStatus ? `Easebuzz status: ${vendorStatus}` : null);
}

export type DisbursalStatusCheckOutcome =
  | 'disbursed'
  | 'failed'
  | 'in_process'
  | 'status_unavailable'
  | 'already_disbursed'
  | 'no_transfer';

/**
 * URNs are `{applicationNumber}{timestamp}` (legacy: `MCASH{applicationNumber}`); vendor-log
 * lookups are per lead, so reject other applications' payouts.
 */
function urnBelongsToApplication(urn: string, applicationNumber: string): boolean {
  const compact = applicationNumber.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (!compact) return false;
  const upper = urn.toUpperCase();
  return upper.startsWith(compact) || upper.startsWith(`MCASH${compact}`);
}

@Injectable()
export class LosDisbursementService {
  private readonly logger = new Logger(LosDisbursementService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly loanDocs: LoanDocumentApplicationService,
    private readonly kycFiles: KycFilesService,
    private readonly kycCompletion: KycCompletionService,
    private readonly emailService: EmailService,
    private readonly easebuzzWire: EasebuzzWireService,
    private readonly redis: RedisService,
    private readonly losPermissions: LosPermissionService,
  ) {}

  async approveApplication(
    applicationUuid: string,
    opts?: { roleId?: number },
  ) {
    const application = await this.loadApplicationForDecision(applicationUuid);

    const statusName = application.applicationStatus.name;
    if (statusName === APPLICATION_STATUS.APPROVED) {
      return {
        success: true as const,
        applicationUuid,
        statusCode: APPLICATION_STATUS.APPROVED,
        alreadyApproved: true,
      };
    }
    if (
      statusName === APPLICATION_STATUS.DISBURSED ||
      statusName === APPLICATION_STATUS.DISBURSAL_INPROCESS ||
      statusName === APPLICATION_STATUS.DISBURSAL_FAILED
    ) {
      throw new ConflictException(
        statusName === APPLICATION_STATUS.DISBURSAL_INPROCESS
          ? 'Disbursal is already in process for this application.'
          : statusName === APPLICATION_STATUS.DISBURSAL_FAILED
            ? 'Disbursal failed for this application. Retry disbursement instead of approving again.'
            : 'This application is already disbursed.',
      );
    }
    const nameReviewPending = isBankNameMatchReviewPending({
      statusName,
      statusNote: application.applicationStatusNote,
    });
    const customerKyc = await this.prisma.client.customerKyc.findFirst({
      where: { customerId: application.customerId },
      orderBy: { createdAt: 'desc' },
      select: { aadhaarData: true },
    });
    const aadhaarNameReviewPending = isAadhaarNameMismatchPendingReview(customerKyc?.aadhaarData);
    if (
      statusName === APPLICATION_STATUS.REJECTED ||
      statusName === APPLICATION_STATUS.CANCELLED ||
      statusName === APPLICATION_STATUS.KYC_FAILED ||
      statusName === APPLICATION_STATUS.PENNYDROP_FAILED ||
      nameReviewPending ||
      aadhaarNameReviewPending
    ) {
      throw new ConflictException(
        aadhaarNameReviewPending
          ? 'Aadhaar name match is still pending credit review. Approve the name match first.'
          : nameReviewPending
            ? 'Bank name match is still pending credit review. Approve the name match first.'
            : `Cannot approve an application in ${statusName} status.`,
      );
    }

    if (opts?.roleId != null) {
      const { keys } = await this.losPermissions.getRolePermissions(opts.roleId);
      const granted = new Set(keys);
      if (statusName === APPLICATION_STATUS.AUTO_APPROVED) {
        if (!granted.has(LOS_PERMISSIONS.APPLICATIONS_APPROVE_AUTO_APPROVED)) {
          throw new ForbiddenException(
            'You do not have permission to approve auto-approved applications.',
          );
        }
      } else if (!granted.has(LOS_PERMISSIONS.APPLICATIONS_DECIDE)) {
        throw new ForbiddenException('You do not have permission to perform this action.');
      }
    }

    // DigiLocker re-download / early liveness return can leave face step done but kyc_status=0.
    const healedKyc = await this.kycCompletion.ensureCompletedWhenFaceStepDone({
      applicationId: application.id,
      customerId: application.customerId,
    });
    if (healedKyc.healed) {
      application.kyc = {
        kycStatus: healedKyc.kycStatus,
        kycCompletedAt: healedKyc.kycCompletedAt,
      };
    }

    if (!(await this.isJourneyComplete(application))) {
      throw new BadRequestException(
        'Customer journey is incomplete. Approve is available only after profile, credit, loan, email, sanction letter, KYC, bank, and references are done.',
      );
    }

    const approvedStatus = await this.prisma.client.applicationStatus.findFirst({
      where: { name: APPLICATION_STATUS.APPROVED, isActive: true },
      select: { id: true },
    });
    if (!approvedStatus) {
      throw new NotFoundException('APPROVED application status is not configured.');
    }

    await this.prisma.client.application.update({
      where: { id: application.id },
      data: {
        applicationStatusId: approvedStatus.id,
        applicationStatusNote: null,
      },
    });

    return {
      success: true as const,
      applicationUuid,
      statusCode: APPLICATION_STATUS.APPROVED,
      alreadyApproved: false,
    };
  }

  async disburseApplication(applicationUuid: string) {
    const lockKey = `los:disburse:${applicationUuid}`;
    const lockToken = randomUUID();
    const acquired = await this.redis.client.set(
      lockKey,
      lockToken,
      'EX',
      DISBURSE_LOCK_TTL_SEC,
      'NX',
    );
    if (acquired !== 'OK') {
      throw new ConflictException(
        'Disbursement is already in progress for this application. Please wait and try again.',
      );
    }

    try {
      return await this.disburseApplicationLocked(applicationUuid);
    } finally {
      await this.releaseDisburseLock(lockKey, lockToken);
    }
  }

  private async disburseApplicationLocked(applicationUuid: string) {
    const application = await this.loadApplicationForDecision(applicationUuid);

    if (application.loanAccount) {
      throw new ConflictException('A loan account already exists for this application.');
    }

    const statusName = application.applicationStatus.name;
    if (statusName === APPLICATION_STATUS.DISBURSED) {
      throw new ConflictException('This application is already disbursed.');
    }
    if (statusName === APPLICATION_STATUS.DISBURSAL_INPROCESS) {
      throw new ConflictException(
        'Disbursal is already in process. Check the bank status instead of sending another payout.',
      );
    }
    if (
      statusName !== APPLICATION_STATUS.APPROVED &&
      statusName !== APPLICATION_STATUS.DISBURSAL_FAILED
    ) {
      throw new BadRequestException(
        'Application must be APPROVED before disbursement. Approve the application first.',
      );
    }

    const details = application.details;
    if (!details?.selectedLoanAmount || !details.expectedRepaymentDays || !details.expectedRepaymentDate) {
      throw new BadRequestException('Loan selection is incomplete — cannot disburse.');
    }
    if (!details.bankAccountNumber?.trim() || !details.ifscCode?.trim()) {
      throw new BadRequestException('Bank account details are required before disbursement.');
    }

    const beneficiaryName = application.lead.leadDetail?.fullName?.trim();
    if (!beneficiaryName) {
      throw new BadRequestException('Borrower full name is required before disbursement.');
    }

    const email = details.emailId?.trim();
    if (!email) {
      throw new BadRequestException('Verified borrower email is required before disbursement.');
    }

    const phoneDigits = application.customer.mobileNumber.replace(/\D/g, '');
    if (phoneDigits.length < 10) {
      throw new BadRequestException('Borrower mobile number is invalid for disbursement.');
    }

    // Freeze tenure/interest from disbursement day → the live repay date (not the
    // selection-day snapshot). The due date can still move until this moment.
    const disbursedAt = new Date();
    const liveRepayDate = await resolveRepaymentDueDateUtc(this.prisma.client, disbursedAt);
    const liveTenureDays = computeTenureDays(istCalendarDateUtc(disbursedAt), liveRepayDate);
    const detailsForFees = {
      ...details,
      expectedRepaymentDate: liveRepayDate,
      expectedRepaymentDays: liveTenureDays,
    };
    const fees = computeFeeAmountsFromLoanDetail(detailsForFees, disbursedAt);
    const principal = decimalToNumber(details.selectedLoanAmount);
    const interestRate = decimalToNumber(details.interestRate);
    if (
      principal == null ||
      interestRate == null ||
      fees.disburseAmount == null ||
      fees.interestAmount == null
    ) {
      throw new BadRequestException('Unable to compute disbursement amounts from loan details.');
    }

    const netAmount = fees.disburseAmount;
    const loanNumber = resolveLoanAccountNumberAtDisbursement(application.applicationNumber);
    const skipTransfer = this.easebuzzWire.isTransferSkipped();

    let paymentGateway: 'easebuzz' | 'skipped' = 'skipped';
    let uniqueRequestNumber = '';
    let transferUtr: string | null = null;
    let vendorStatus: string | null = null;
    let gatewayTransferJson: unknown = null;

    if (skipTransfer) {
      this.logger.warn(
        `[disburse] EASEBUZZ_WIRE_SKIP_TRANSFER enabled — creating loan without Easebuzz for ${applicationUuid}`,
      );
    } else {
      this.easebuzzWire.assertConfiguredOrThrow();
      const transfer = await this.initiateSingleDisbursementPayment({
        applicationUuid,
        applicationNumber: application.applicationNumber,
        leadId: application.leadId,
        customerId: application.customerId,
        loanNumber,
        beneficiaryName,
        accountNumber: details.bankAccountNumber.trim(),
        ifscCode: details.ifscCode.trim(),
        amountInr: netAmount,
        email,
        phone: phoneDigits.slice(-10),
      });

      paymentGateway = 'easebuzz';
      uniqueRequestNumber = transfer.uniqueRequestNumber;
      transferUtr = transfer.transferId?.slice(0, 50) ?? uniqueRequestNumber.slice(0, 50);
      vendorStatus = transfer.vendorStatus;
      gatewayTransferJson = buildGatewayTransferJsonForPersist(transfer.rawBody);
    }

    const phase: EasebuzzDisbursementPhase =
      paymentGateway === 'skipped' ? 'success' : classifyEasebuzzDisbursementStatus(vendorStatus);

    if (phase !== 'success') {
      const statusCode =
        phase === 'failed' ? APPLICATION_STATUS.DISBURSAL_FAILED : APPLICATION_STATUS.DISBURSAL_INPROCESS;
      const failureMessage =
        phase === 'failed'
          ? disbursalFailureMessage(gatewayTransferJson, vendorStatus)
          : null;
      await this.markDisbursalPhase({
        applicationId: application.id,
        statusName: statusCode,
        note: disbursalStatusNote(vendorStatus, failureMessage),
        uniqueRequestNumber: uniqueRequestNumber || null,
      });
      if (phase === 'failed') {
        await this.clearPendingUrn(applicationUuid);
      }
      return {
        success: true as const,
        applicationUuid,
        statusCode,
        message: failureMessage,
        loan: null,
        paymentGateway,
        transfer: paymentGateway === 'easebuzz'
          ? {
              uniqueRequestNumber,
              utr: transferUtr,
              vendorStatus,
            }
          : null,
      };
    }

    const disbursedStatus = await this.prisma.client.applicationStatus.findFirst({
      where: { name: APPLICATION_STATUS.DISBURSED, isActive: true },
      select: { id: true },
    });
    const activeLoanStatus = await this.prisma.client.loanStatus.findFirst({
      where: { name: LOAN_STATUS.ACTIVE, isActive: true },
      select: { id: true },
    });
    if (!disbursedStatus) {
      throw new NotFoundException('DISBURSED application status is not configured.');
    }
    if (!activeLoanStatus) {
      throw new NotFoundException('ACTIVE loan status is not configured.');
    }

    const totalRepayment = principal + fees.interestAmount;
    const loanUuid = randomUUID();
    const utrForDb = transferUtr;

    let loanAccount: {
      uuid: string;
      loanNumber: string;
      loanAccountNumber: string;
      principalAmount: string;
      netDisbursedAmount: string;
      disbursedAt: Date;
    };

    try {
      loanAccount = await this.prisma.client.$transaction(
        async (tx) => {
          // Row lock: prevent concurrent loan_account insert for the same application.
          const locked = await tx.$queryRaw<Array<{ id: bigint; status_name: string }>>`
            SELECT a.id, s.name AS status_name
            FROM application a
            INNER JOIN application_status s ON s.id = a.application_status_id
            WHERE a.id = ${application.id}
            FOR UPDATE
          `;
          const row = locked[0];
          if (!row) {
            throw new NotFoundException('Application not found.');
          }
          if (
            row.status_name !== APPLICATION_STATUS.APPROVED &&
            row.status_name !== APPLICATION_STATUS.DISBURSAL_FAILED &&
            row.status_name !== APPLICATION_STATUS.DISBURSAL_INPROCESS
          ) {
            throw new ConflictException(
              `Application status changed to ${row.status_name}; disbursement aborted.`,
            );
          }

          const existingLoan = await tx.loanAccount.findUnique({
            where: { applicationId: application.id },
            select: { id: true },
          });
          if (existingLoan) {
            throw new ConflictException('A loan account already exists for this application.');
          }

          await tx.$executeRaw`
            INSERT INTO loan_account (
              uuid,
              application_id,
              customer_id,
              loan_number,
              loan_account_number,
              principal_amount,
              net_disbursed_amount,
              interest_rate,
              interest_amount,
              total_repayment_amount,
              disbursed_at,
              loan_maturity_date,
              utr,
              gateway_transfer_json,
              bank_account_number,
              ifsc_code,
              loan_status_id,
              closed_at,
              created_at,
              updated_at
            ) VALUES (
              ${loanUuid},
              ${application.id},
              ${application.customerId},
              ${loanNumber},
              ${loanNumber},
              ${principal.toFixed(2)},
              ${netAmount.toFixed(2)},
              ${interestRate.toFixed(2)},
              ${fees.interestAmount!.toFixed(2)},
              ${totalRepayment.toFixed(2)},
              ${disbursedAt},
              ${liveRepayDate},
              ${utrForDb},
              ${gatewayTransferJson == null ? null : JSON.stringify(gatewayTransferJson)},
              ${details.bankAccountNumber},
              ${details.ifscCode},
              ${activeLoanStatus.id},
              ${null},
              ${disbursedAt},
              ${disbursedAt}
            )
          `;

          await tx.application.update({
            where: { id: application.id },
            data: {
              applicationStatusId: disbursedStatus.id,
              applicationStatusNote: null,
            },
          });

          // Persist the disbursement-day tenure and the live repay date so LOS / docs
          // match the frozen loan_account.loan_maturity_date.
          await tx.applicationDetail.update({
            where: { applicationId: application.id },
            data: {
              expectedRepaymentDays: liveTenureDays,
              expectedRepaymentDate: liveRepayDate,
            },
          });

          return {
            uuid: loanUuid,
            loanNumber,
            loanAccountNumber: loanNumber,
            principalAmount: principal.toFixed(2),
            netDisbursedAmount: netAmount.toFixed(2),
            disbursedAt,
          };
        },
        { timeout: 20_000 },
      );
    } catch (error) {
      if (paymentGateway === 'easebuzz') {
        this.logger.error(
          `[disburse] CRITICAL: Easebuzz transfer succeeded but loan_account persistence failed ` +
            `app=${applicationUuid} unique=${uniqueRequestNumber} utr=${utrForDb ?? 'n/a'} ` +
            `vendorStatus=${vendorStatus ?? 'n/a'}. Manual reconciliation required.`,
          error instanceof Error ? error.stack : error,
        );
      }
      throw error;
    }

    if (application.details) {
      application.details.expectedRepaymentDate = liveRepayDate;
      application.details.expectedRepaymentDays = liveTenureDays;
    }
    void this.emailFinalSanctionLetter(application);
    if (uniqueRequestNumber) {
      await this.clearPendingUrn(applicationUuid);
    }

    return {
      success: true as const,
      applicationUuid,
      statusCode: APPLICATION_STATUS.DISBURSED,
      message: null,
      loan: {
        uuid: loanAccount.uuid,
        loanNumber: loanAccount.loanNumber,
        loanAccountNumber: loanAccount.loanAccountNumber,
        principalAmount: loanAccount.principalAmount,
        netDisbursedAmount: loanAccount.netDisbursedAmount,
        disbursedAt: loanAccount.disbursedAt.toISOString(),
      },
      paymentGateway,
      transfer: paymentGateway === 'easebuzz'
        ? {
            uniqueRequestNumber,
            utr: utrForDb,
            vendorStatus,
          }
        : null,
    };
  }

  /**
   * At most one Easebuzz payout per application: reuse an in-flight / existing
   * URN, and only mint applicationNumber+timestamp when no live payment exists.
   */
  private async initiateSingleDisbursementPayment(input: {
    applicationUuid: string;
    applicationNumber: string;
    leadId: bigint;
    customerId: bigint;
    loanNumber: string;
    beneficiaryName: string;
    accountNumber: string;
    ifscCode: string;
    amountInr: number;
    email: string;
    phone: string;
  }): Promise<EasebuzzQuickTransferResult> {
    const existingUrn = await this.findExistingPaymentUrn({
      applicationUuid: input.applicationUuid,
      applicationNumber: input.applicationNumber,
      leadId: input.leadId,
    });

    if (existingUrn) {
      this.logger.log(
        `[disburse] Reusing existing payment URN app=${input.applicationUuid} unique=${existingUrn}`,
      );
      const adopted = await this.easebuzzWire.adoptExistingQuickTransfer(existingUrn, input.leadId);
      if (adopted.status === 'accepted') {
        await this.rememberPendingUrn(input.applicationUuid, existingUrn);
        return adopted.transfer;
      }
      if (adopted.status !== 'failed') {
        throw new ConflictException(
          'Disbursement payment is already in progress for this application. Please wait and try again.',
        );
      }
      this.logger.warn(
        `[disburse] Previous payment unique=${existingUrn} is not reusable; starting a new transfer.`,
      );
      await this.clearPendingUrn(input.applicationUuid);
    }

    const paymentMode = await loadDisbursementPaymentMode(this.prisma.client);
    const uniqueRequestNumber = buildDisbursementUniqueRequestNumber(input.applicationNumber);
    await this.rememberPendingUrn(input.applicationUuid, uniqueRequestNumber);
    this.logger.log(
      `[disburse] Easebuzz transfer app=${input.applicationUuid} unique=${uniqueRequestNumber} ` +
        `amount=${input.amountInr.toFixed(2)} account=${maskAccount(input.accountNumber)} ` +
        `mode=${paymentMode ?? 'env default'}`,
    );

    try {
      return await this.easebuzzWire.initiateQuickTransfer({
        beneficiaryName: input.beneficiaryName,
        accountNumber: input.accountNumber,
        ifscCode: input.ifscCode,
        uniqueRequestNumber,
        amountInr: input.amountInr,
        email: input.email,
        phone: input.phone,
        narration: 'loan disbursed',
        leadId: input.leadId,
        paymentMode,
        udf1: input.applicationNumber.slice(0, 50),
        udf2: input.applicationUuid.slice(0, 50),
        udf3: String(input.customerId),
        udf4: input.loanNumber.slice(0, 50),
        udf5: 'LOS_DISBURSE',
      });
    } catch (error) {
      if (error instanceof UnprocessableEntityException) {
        await this.clearPendingUrn(input.applicationUuid);
      }
      throw error;
    }
  }

  private pendingUrnKey(applicationUuid: string): string {
    return `los:disburse:urn:${applicationUuid}`;
  }

  private async rememberPendingUrn(applicationUuid: string, uniqueRequestNumber: string): Promise<void> {
    try {
      await this.redis.client.set(
        this.pendingUrnKey(applicationUuid),
        uniqueRequestNumber,
        'EX',
        PENDING_URN_TTL_SEC,
      );
    } catch (error) {
      this.logger.warn(
        `[disburse] Failed to persist pending URN ${uniqueRequestNumber}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private async clearPendingUrn(applicationUuid: string): Promise<void> {
    try {
      await this.redis.client.del(this.pendingUrnKey(applicationUuid));
    } catch (error) {
      this.logger.warn(
        `[disburse] Failed to clear pending URN for ${applicationUuid}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private async findExistingPaymentUrn(params: {
    applicationUuid: string;
    applicationNumber: string;
    leadId: bigint;
  }): Promise<string | null> {
    try {
      const fromRedis = (await this.redis.client.get(this.pendingUrnKey(params.applicationUuid)))?.trim();
      if (fromRedis) return fromRedis;
    } catch (error) {
      this.logger.warn(
        `[disburse] Failed to read pending URN for ${params.applicationUuid}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    const logs = await this.prisma.client.vendorApiLog.findMany({
      where: {
        leadId: params.leadId,
        providerName: 'Easebuzz',
        serviceName: 'quick-transfer-initiate',
      },
      orderBy: { requestedAt: 'desc' },
      take: 12,
      select: { requestPayload: true, responsePayload: true },
    });

    for (const log of logs) {
      const urn = uniqueRequestNumberFromVendorPayload(log.requestPayload);
      if (!urn) continue;
      const parsed = parseEasebuzzQuickTransferInitiate(log.responsePayload);
      if (parsed.accepted || isEasebuzzDuplicateUniqueRequestNumber(parsed.message)) {
        return urn;
      }
    }

    return null;
  }

  private async releaseDisburseLock(lockKey: string, lockToken: string): Promise<void> {
    try {
      const script = `
        if redis.call("get", KEYS[1]) == ARGV[1] then
          return redis.call("del", KEYS[1])
        end
        return 0
      `;
      await this.redis.client.eval(script, 1, lockKey, lockToken);
    } catch (error) {
      this.logger.warn(
        `[disburse] Failed to release lock ${lockKey}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private async isJourneyComplete(
    application: Awaited<ReturnType<LosDisbursementService['loadApplicationForDecision']>>,
  ): Promise<boolean> {
    const detail = application.lead.leadDetail;
    let hasBureauReport = Boolean(detail?.bureauReportId);
    if (!hasBureauReport) {
      const prior = await this.prisma.client.bureauReport.findFirst({
        where: { customerId: application.customerId },
        select: { id: true },
      });
      hasBureauReport = Boolean(prior);
    }
    return isCustomerJourneyComplete({
      fullName: detail?.fullName,
      panVerified: detail?.panVerified,
      bureauFetched: detail?.bureauFetched,
      hasBureauReport,
      selectedLoanAmount: application.details?.selectedLoanAmount,
      emailVerifiedAt: application.details?.emailVerifiedAt,
      loanDocumentsAcceptedAt: application.details?.loanDocumentsAcceptedAt,
      kycStatus: application.kyc?.kycStatus,
      kycCompletedAt: application.kyc?.kycCompletedAt,
      bankAccountNumber: application.details?.bankAccountNumber,
      referencesCount: application._count.references,
    });
  }

  private async loadApplicationForDecision(applicationUuid: string) {
    const application = await this.prisma.client.application.findUnique({
      where: { uuid: applicationUuid },
      select: {
        id: true,
        uuid: true,
        applicationNumber: true,
        customerId: true,
        leadId: true,
        applicationStatus: { select: { name: true } },
        applicationStatusNote: true,
        loanAccount: { select: { id: true } },
        details: {
          select: {
            emailId: true,
            emailVerificationType: true,
            emailVerifiedAt: true,
            selectedLoanAmount: true,
            interestRate: true,
            processingFeePercentage: true,
            gstPercentage: true,
            expectedRepaymentDays: true,
            expectedRepaymentDate: true,
            bankAccountNumber: true,
            ifscCode: true,
            bankName: true,
            disbursementUniqueRequestNumber: true,
            loanDocumentsAcceptedAt: true,
            loanDocumentsAcceptedIp: true,
            keyFactPdfRelativePath: true,
            keyFactDisbursementPdfRelativePath: true,
            loanAgreementPdfRelativePath: true,
            kfsLender: true,
            reasonForLoan: { select: { name: true } },
          },
        },
        kyc: {
          select: {
            kycStatus: true,
            kycCompletedAt: true,
          },
        },
        _count: { select: { references: true } },
        customer: { select: { uuid: true, mobileNumber: true } },
        lead: {
          select: {
            leadDetail: {
              select: {
                fullName: true,
                panVerified: true,
                bureauFetched: true,
                bureauReportId: true,
                panNumber: true,
                addressLine1: true,
                addressLine2: true,
                pincode: true,
                city: { select: { name: true } },
              },
            },
          },
        },
      },
    });

    if (!application) {
      throw new NotFoundException('Application not found.');
    }
    return application;
  }

  /**
   * Poll Easebuzz for the application's payout, whatever its status. Without a loan:
   * Success creates the loan and sends the final sanction letter, in-flight becomes
   * DISBURSAL_INPROCESS, and terminal bank statuses become DISBURSAL_FAILED. With a
   * loan, see {@link checkDisbursedLoanTransfer}.
   */
  async checkDisbursementStatus(applicationUuid: string) {
    const lockKey = `los:disburse:${applicationUuid}`;
    const lockToken = randomUUID();
    const acquired = await this.redis.client.set(
      lockKey,
      lockToken,
      'EX',
      DISBURSE_LOCK_TTL_SEC,
      'NX',
    );
    if (acquired !== 'OK') {
      throw new ConflictException(
        'Disbursement status check is already in progress for this application. Please wait and try again.',
      );
    }

    try {
      return await this.checkDisbursementStatusLocked(applicationUuid);
    } finally {
      await this.releaseDisburseLock(lockKey, lockToken);
    }
  }

  /** Poll every application currently waiting on the bank. */
  async pollInProcessDisbursals(): Promise<{ checked: number; disbursed: number; failed: number }> {
    const rows = await this.prisma.client.application.findMany({
      where: {
        applicationStatus: { name: APPLICATION_STATUS.DISBURSAL_INPROCESS, isActive: true },
        loanAccount: null,
      },
      select: { uuid: true },
      orderBy: { updatedAt: 'asc' },
      take: 40,
    });

    let disbursed = 0;
    let failed = 0;
    for (const row of rows) {
      try {
        const result = await this.checkDisbursementStatus(row.uuid);
        if (result.statusCode === APPLICATION_STATUS.DISBURSED) disbursed += 1;
        if (result.statusCode === APPLICATION_STATUS.DISBURSAL_FAILED) failed += 1;
      } catch (error) {
        this.logger.warn(
          `[disburse-status] ${row.uuid}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    if (rows.length > 0) {
      this.logger.log(
        `[disburse-status] checked=${rows.length} disbursed=${disbursed} failed=${failed}`,
      );
    }
    return { checked: rows.length, disbursed, failed };
  }

  /**
   * Records a payout already made outside Easebuzz (IDFC BLKPAY): creates the loan account dated
   * `disbursedAt` and marks the application DISBURSED — no money is sent. With `dryRun`, only runs
   * the checks and reports what would happen.
   */
  async markManuallyDisbursed(input: {
    applicationUuid: string;
    disbursedAt: Date;
    paidAmountInr: number | null;
    bankAccountNumber: string | null;
    ifscCode: string | null;
    beneficiaryName: string | null;
    debitAccountNumber: string | null;
    bankTransferStatus: string;
    utr: string;
    fileName: string | null;
    uploadedByEmail: string;
    dryRun: boolean;
  }): Promise<{ outcome: 'ready' | 'disbursed' | 'already_disbursed'; netAmountInr: number | null; loanNumber: string | null }> {
    if (input.dryRun) {
      return this.markManuallyDisbursedLocked(input);
    }
    const lockKey = `los:disburse:${input.applicationUuid}`;
    const lockToken = randomUUID();
    const acquired = await this.redis.client.set(lockKey, lockToken, 'EX', DISBURSE_LOCK_TTL_SEC, 'NX');
    if (acquired !== 'OK') {
      throw new ConflictException('Another disbursement action is running for this application. Try again shortly.');
    }
    try {
      return await this.markManuallyDisbursedLocked(input);
    } finally {
      await this.releaseDisburseLock(lockKey, lockToken);
    }
  }

  private async markManuallyDisbursedLocked(
    input: Parameters<LosDisbursementService['markManuallyDisbursed']>[0],
  ): Promise<{ outcome: 'ready' | 'disbursed' | 'already_disbursed'; netAmountInr: number | null; loanNumber: string | null }> {
    const application = await this.loadApplicationForDecision(input.applicationUuid);
    const statusName = application.applicationStatus.name;

    if (application.loanAccount) {
      if (statusName === APPLICATION_STATUS.DISBURSED) {
        return { outcome: 'already_disbursed', netAmountInr: null, loanNumber: null };
      }
      throw new ConflictException(
        `A loan account already exists but the application is ${statusName}; review it before marking disbursed.`,
      );
    }
    if (statusName === APPLICATION_STATUS.DISBURSAL_INPROCESS) {
      throw new ConflictException(
        'An Easebuzz payout is still in process. Run "Check disbursal status" first so the customer is not paid twice.',
      );
    }
    if (statusName !== APPLICATION_STATUS.APPROVED && statusName !== APPLICATION_STATUS.DISBURSAL_FAILED) {
      throw new BadRequestException(`Application is ${statusName}; only Approved or Disbursal failed can be marked disbursed.`);
    }

    const details = application.details;
    if (!details?.selectedLoanAmount || !details.expectedRepaymentDate) {
      throw new BadRequestException('Loan selection is incomplete.');
    }
    const storedAccount = details.bankAccountNumber?.replace(/\s/g, '').toUpperCase() ?? '';
    const storedIfsc = details.ifscCode?.trim().toUpperCase() ?? '';
    if (!storedAccount || !storedIfsc) {
      throw new BadRequestException('Bank account details are missing on the application.');
    }
    const fileAccount = input.bankAccountNumber?.replace(/\s/g, '').toUpperCase() ?? '';
    if (!fileAccount) {
      throw new BadRequestException('Beneficiary Account Number is missing in the file.');
    }
    // Excel drops leading zeros when the account column is numeric.
    if (fileAccount.replace(/^0+/, '') !== storedAccount.replace(/^0+/, '')) {
      throw new BadRequestException(
        `Account number in the file (…${fileAccount.slice(-4)}) does not match the application (…${storedAccount.slice(-4)}).`,
      );
    }
    const fileIfsc = input.ifscCode?.trim().toUpperCase() ?? '';
    if (!fileIfsc) {
      throw new BadRequestException('IFSC is missing in the file.');
    }
    if (fileIfsc !== storedIfsc) {
      throw new BadRequestException(`IFSC in the file (${fileIfsc}) does not match the application (${storedIfsc}).`);
    }
    const utr = input.utr.trim().slice(0, 50);
    if (!utr) {
      throw new BadRequestException('UTR Number is missing in the file.');
    }

    const disbursedAt = input.disbursedAt;
    const repayDate = await resolveRepaymentDueDateUtc(this.prisma.client, disbursedAt);
    const tenureDays = computeTenureDays(istCalendarDateUtc(disbursedAt), repayDate);
    const fees = computeFeeAmountsFromLoanDetail(
      { ...details, expectedRepaymentDate: repayDate, expectedRepaymentDays: tenureDays },
      disbursedAt,
    );
    const principal = decimalToNumber(details.selectedLoanAmount);
    const interestRate = decimalToNumber(details.interestRate);
    if (
      principal == null ||
      interestRate == null ||
      fees.disburseAmount == null ||
      fees.interestAmount == null ||
      !(tenureDays > 0)
    ) {
      throw new BadRequestException('Unable to compute loan amounts for this disbursed date.');
    }
    if (input.paidAmountInr != null && Math.abs(input.paidAmountInr - fees.disburseAmount) > 1) {
      throw new BadRequestException(
        `Amount in the file (₹${input.paidAmountInr}) does not match the net disbursal amount (₹${fees.disburseAmount.toFixed(2)}).`,
      );
    }
    const netAmount = input.paidAmountInr ?? fees.disburseAmount;
    const loanNumber = resolveLoanAccountNumberAtDisbursement(application.applicationNumber);

    if (input.dryRun) {
      return { outcome: 'ready', netAmountInr: netAmount, loanNumber: null };
    }

    const disbursedStatus = await this.prisma.client.applicationStatus.findFirst({
      where: { name: APPLICATION_STATUS.DISBURSED, isActive: true },
      select: { id: true },
    });
    const activeLoanStatus = await this.prisma.client.loanStatus.findFirst({
      where: { name: LOAN_STATUS.ACTIVE, isActive: true },
      select: { id: true },
    });
    if (!disbursedStatus) {
      throw new NotFoundException('DISBURSED application status is not configured.');
    }
    if (!activeLoanStatus) {
      throw new NotFoundException('ACTIVE loan status is not configured.');
    }

    const now = new Date();
    const gatewayTransferJson = buildManualDisbursalTransferJson({
      amountInr: netAmount,
      transferDate: disbursedAt,
      beneficiaryAccountNumber: storedAccount,
      beneficiaryAccountIfsc: storedIfsc,
      beneficiaryAccountName: input.beneficiaryName,
      sourceAccountNumber: input.debitAccountNumber,
      bankTransferStatus: input.bankTransferStatus,
      utr,
      fileName: input.fileName,
      uploadedByEmail: input.uploadedByEmail,
      uploadedAt: now,
    });
    const totalRepayment = principal + fees.interestAmount;
    const loanUuid = randomUUID();

    await this.prisma.client.$transaction(
      async (tx) => {
        const locked = await tx.$queryRaw<Array<{ id: bigint; status_name: string }>>`
          SELECT a.id, s.name AS status_name
          FROM application a
          INNER JOIN application_status s ON s.id = a.application_status_id
          WHERE a.id = ${application.id}
          FOR UPDATE
        `;
        const row = locked[0];
        if (!row) throw new NotFoundException('Application not found.');
        if (
          row.status_name !== APPLICATION_STATUS.APPROVED &&
          row.status_name !== APPLICATION_STATUS.DISBURSAL_FAILED
        ) {
          throw new ConflictException(`Application status changed to ${row.status_name}; not marked disbursed.`);
        }
        const existingLoan = await tx.loanAccount.findUnique({
          where: { applicationId: application.id },
          select: { id: true },
        });
        if (existingLoan) {
          throw new ConflictException('A loan account already exists for this application.');
        }

        await tx.$executeRaw`
          INSERT INTO loan_account (
            uuid,
            application_id,
            customer_id,
            loan_number,
            loan_account_number,
            principal_amount,
            net_disbursed_amount,
            interest_rate,
            interest_amount,
            total_repayment_amount,
            disbursed_at,
            loan_maturity_date,
            utr,
            gateway_transfer_json,
            bank_account_number,
            ifsc_code,
            loan_status_id,
            closed_at,
            created_at,
            updated_at
          ) VALUES (
            ${loanUuid},
            ${application.id},
            ${application.customerId},
            ${loanNumber},
            ${loanNumber},
            ${principal.toFixed(2)},
            ${netAmount.toFixed(2)},
            ${interestRate.toFixed(2)},
            ${fees.interestAmount!.toFixed(2)},
            ${totalRepayment.toFixed(2)},
            ${disbursedAt},
            ${repayDate},
            ${utr},
            ${JSON.stringify(gatewayTransferJson)},
            ${details.bankAccountNumber},
            ${details.ifscCode},
            ${activeLoanStatus.id},
            ${null},
            ${now},
            ${now}
          )
        `;

        await tx.application.update({
          where: { id: application.id },
          data: {
            applicationStatusId: disbursedStatus.id,
            applicationStatusNote: `Disbursed manually (bank file upload) by ${input.uploadedByEmail}`.slice(0, 256),
          },
        });
        await tx.applicationDetail.update({
          where: { applicationId: application.id },
          data: {
            expectedRepaymentDays: tenureDays,
            expectedRepaymentDate: repayDate,
          },
        });
      },
      { timeout: 20_000 },
    );

    this.logger.log(
      `[manual-disburse] app=${input.applicationUuid} loan=${loanNumber} net=${netAmount.toFixed(2)} ` +
        `disbursedAt=${disbursedAt.toISOString()} by=${input.uploadedByEmail}`,
    );
    await this.clearPendingUrn(input.applicationUuid);
    application.details!.expectedRepaymentDate = repayDate;
    application.details!.expectedRepaymentDays = tenureDays;
    void this.emailFinalSanctionLetter(application);

    return { outcome: 'disbursed', netAmountInr: netAmount, loanNumber };
  }

  private async checkDisbursementStatusLocked(applicationUuid: string) {
    const application = await this.loadApplicationForDecision(applicationUuid);
    const statusName = application.applicationStatus.name;

    if (statusName === APPLICATION_STATUS.DISBURSED || application.loanAccount) {
      return this.checkDisbursedLoanTransfer(application);
    }

    const resolvedUrn = await this.resolveInProcessUrn(application);
    const uniqueRequestNumber =
      resolvedUrn &&
      (statusName === APPLICATION_STATUS.DISBURSAL_INPROCESS ||
        urnBelongsToApplication(resolvedUrn, application.applicationNumber))
        ? resolvedUrn
        : null;
    if (!uniqueRequestNumber) {
      if (statusName === APPLICATION_STATUS.DISBURSAL_INPROCESS) {
        throw new UnprocessableEntityException(
          'No Easebuzz request number is stored for this disbursal. Cannot check status.',
        );
      }
      return {
        success: true as const,
        applicationUuid,
        statusCode: statusName,
        outcome: 'no_transfer' as DisbursalStatusCheckOutcome,
        message: 'No Easebuzz disbursal transfer found for this application.',
        loan: null,
        paymentGateway: 'easebuzz' as const,
        transfer: null,
      };
    }

    const retrieved = await this.easebuzzWire.retrieveTransferStatus(uniqueRequestNumber, {
      leadId: application.leadId,
    });
    const vendorStatus = retrieved.status;
    const phase = classifyEasebuzzDisbursementStatus(vendorStatus);
    const gatewayTransferJson = buildGatewayTransferJsonForPersist(retrieved.rawBody);
    const transferUtr = retrieved.utr?.slice(0, 50) ?? null;
    const transfer = { uniqueRequestNumber, utr: transferUtr, vendorStatus };

    if (!retrieved.httpOk || phase === 'unknown' || phase === 'in_process') {
      const note = disbursalStatusNote(vendorStatus, retrieved.message);
      const bankInProcess = retrieved.httpOk && phase === 'in_process';
      let statusCode: string = statusName;
      if (bankInProcess && statusName !== APPLICATION_STATUS.DISBURSAL_INPROCESS) {
        await this.markDisbursalPhase({
          applicationId: application.id,
          statusName: APPLICATION_STATUS.DISBURSAL_INPROCESS,
          note,
          uniqueRequestNumber,
        });
        await this.rememberPendingUrn(applicationUuid, uniqueRequestNumber);
        statusCode = APPLICATION_STATUS.DISBURSAL_INPROCESS;
      } else if (note && statusName === APPLICATION_STATUS.DISBURSAL_INPROCESS) {
        await this.prisma.client.application.update({
          where: { id: application.id },
          data: { applicationStatusNote: note },
        });
      }
      return {
        success: true as const,
        applicationUuid,
        statusCode,
        outcome: (bankInProcess ? 'in_process' : 'status_unavailable') as DisbursalStatusCheckOutcome,
        message: retrieved.httpOk
          ? `Bank status is still ${vendorStatus ?? 'in process'}.`
          : retrieved.message ?? 'Could not retrieve disbursal status from Easebuzz.',
        loan: null,
        paymentGateway: 'easebuzz' as const,
        transfer,
      };
    }

    if (phase === 'failed') {
      const failureMessage =
        disbursalFailureMessage(gatewayTransferJson, vendorStatus) ?? retrieved.failureReason;
      await this.markDisbursalPhase({
        applicationId: application.id,
        statusName: APPLICATION_STATUS.DISBURSAL_FAILED,
        note: disbursalStatusNote(vendorStatus, failureMessage),
        uniqueRequestNumber,
      });
      await this.clearPendingUrn(applicationUuid);
      return {
        success: true as const,
        applicationUuid,
        statusCode: APPLICATION_STATUS.DISBURSAL_FAILED,
        outcome: 'failed' as DisbursalStatusCheckOutcome,
        message: failureMessage ?? 'Easebuzz reported the transfer as failed.',
        loan: null,
        paymentGateway: 'easebuzz' as const,
        transfer,
      };
    }

    const details = application.details;
    if (!details?.selectedLoanAmount || !details.expectedRepaymentDays || !details.expectedRepaymentDate) {
      throw new BadRequestException('Loan selection is incomplete — cannot complete disbursement.');
    }
    if (!details.bankAccountNumber?.trim() || !details.ifscCode?.trim()) {
      throw new BadRequestException('Bank account details are required before disbursement.');
    }

    const disbursedAt = new Date();
    const liveRepayDate = await resolveRepaymentDueDateUtc(this.prisma.client, disbursedAt);
    const liveTenureDays = computeTenureDays(istCalendarDateUtc(disbursedAt), liveRepayDate);
    const fees = computeFeeAmountsFromLoanDetail(
      {
        ...details,
        expectedRepaymentDate: liveRepayDate,
        expectedRepaymentDays: liveTenureDays,
      },
      disbursedAt,
    );
    const principal = decimalToNumber(details.selectedLoanAmount);
    const interestRate = decimalToNumber(details.interestRate);
    if (principal == null || interestRate == null || fees.interestAmount == null || fees.disburseAmount == null) {
      throw new BadRequestException('Unable to compute disbursement amounts from loan details.');
    }
    const vendorAmount = mapEasebuzzTransferLog(gatewayTransferJson)?.amount;
    const netFromVendor = vendorAmount != null ? Number(vendorAmount) : NaN;
    const netAmount = Number.isFinite(netFromVendor) && netFromVendor > 0 ? netFromVendor : fees.disburseAmount;
    const loanNumber = resolveLoanAccountNumberAtDisbursement(application.applicationNumber);

    const disbursedStatus = await this.prisma.client.applicationStatus.findFirst({
      where: { name: APPLICATION_STATUS.DISBURSED, isActive: true },
      select: { id: true },
    });
    const activeLoanStatus = await this.prisma.client.loanStatus.findFirst({
      where: { name: LOAN_STATUS.ACTIVE, isActive: true },
      select: { id: true },
    });
    if (!disbursedStatus) {
      throw new NotFoundException('DISBURSED application status is not configured.');
    }
    if (!activeLoanStatus) {
      throw new NotFoundException('ACTIVE loan status is not configured.');
    }

    const totalRepayment = principal + fees.interestAmount;
    const loanUuid = randomUUID();
    let loanAccount: {
      uuid: string;
      loanNumber: string;
      loanAccountNumber: string;
      principalAmount: string;
      netDisbursedAmount: string;
      disbursedAt: Date;
    };

    try {
      loanAccount = await this.prisma.client.$transaction(
        async (tx) => {
          const locked = await tx.$queryRaw<Array<{ id: bigint; status_name: string }>>`
            SELECT a.id, s.name AS status_name
            FROM application a
            INNER JOIN application_status s ON s.id = a.application_status_id
            WHERE a.id = ${application.id}
            FOR UPDATE
          `;
          const row = locked[0];
          if (!row) throw new NotFoundException('Application not found.');
          if (row.status_name === APPLICATION_STATUS.DISBURSED) {
            throw new ConflictException(
              `Application status changed to ${row.status_name}; disbursement aborted.`,
            );
          }
          const existingLoan = await tx.loanAccount.findUnique({
            where: { applicationId: application.id },
            select: { id: true },
          });
          if (existingLoan) {
            throw new ConflictException('A loan account already exists for this application.');
          }

          await tx.$executeRaw`
            INSERT INTO loan_account (
              uuid,
              application_id,
              customer_id,
              loan_number,
              loan_account_number,
              principal_amount,
              net_disbursed_amount,
              interest_rate,
              interest_amount,
              total_repayment_amount,
              disbursed_at,
              loan_maturity_date,
              utr,
              gateway_transfer_json,
              bank_account_number,
              ifsc_code,
              loan_status_id,
              closed_at,
              created_at,
              updated_at
            ) VALUES (
              ${loanUuid},
              ${application.id},
              ${application.customerId},
              ${loanNumber},
              ${loanNumber},
              ${principal.toFixed(2)},
              ${netAmount.toFixed(2)},
              ${interestRate.toFixed(2)},
              ${fees.interestAmount!.toFixed(2)},
              ${totalRepayment.toFixed(2)},
              ${disbursedAt},
              ${liveRepayDate},
              ${transferUtr},
              ${gatewayTransferJson == null ? null : JSON.stringify(gatewayTransferJson)},
              ${details.bankAccountNumber},
              ${details.ifscCode},
              ${activeLoanStatus.id},
              ${null},
              ${disbursedAt},
              ${disbursedAt}
            )
          `;

          await tx.application.update({
            where: { id: application.id },
            data: {
              applicationStatusId: disbursedStatus.id,
              applicationStatusNote: null,
            },
          });
          await tx.applicationDetail.update({
            where: { applicationId: application.id },
            data: {
              expectedRepaymentDays: liveTenureDays,
              expectedRepaymentDate: liveRepayDate,
            },
          });

          return {
            uuid: loanUuid,
            loanNumber,
            loanAccountNumber: loanNumber,
            principalAmount: principal.toFixed(2),
            netDisbursedAmount: netAmount.toFixed(2),
            disbursedAt,
          };
        },
        { timeout: 20_000 },
      );
    } catch (error) {
      this.logger.error(
        `[disburse-status] CRITICAL: Easebuzz reports success but loan_account persistence failed ` +
          `app=${applicationUuid} unique=${uniqueRequestNumber} utr=${transferUtr ?? 'n/a'}. Manual reconciliation required.`,
        error instanceof Error ? error.stack : error,
      );
      throw error;
    }

    if (application.details) {
      application.details.expectedRepaymentDate = liveRepayDate;
      application.details.expectedRepaymentDays = liveTenureDays;
    }
    void this.emailFinalSanctionLetter(application);
    await this.clearPendingUrn(applicationUuid);

    return {
      success: true as const,
      applicationUuid,
      statusCode: APPLICATION_STATUS.DISBURSED,
      outcome: 'disbursed' as DisbursalStatusCheckOutcome,
      message: null,
      loan: {
        uuid: loanAccount.uuid,
        loanNumber: loanAccount.loanNumber,
        loanAccountNumber: loanAccount.loanAccountNumber,
        principalAmount: loanAccount.principalAmount,
        netDisbursedAmount: loanAccount.netDisbursedAmount,
        disbursedAt: loanAccount.disbursedAt.toISOString(),
      },
      paymentGateway: 'easebuzz' as const,
      transfer,
    };
  }

  /**
   * Re-read the Easebuzz payout behind an existing loan account and refresh its UTR +
   * transfer JSON. A terminal failure sets the application to DISBURSAL_FAILED (the loan
   * account is kept, which also blocks another payout); Success restores DISBURSED.
   */
  private async checkDisbursedLoanTransfer(
    application: Awaited<ReturnType<LosDisbursementService['loadApplicationForDecision']>>,
  ) {
    const applicationUuid = application.uuid;
    const statusName = application.applicationStatus.name;
    const loan = await this.prisma.client.loanAccount.findUnique({
      where: { applicationId: application.id },
      select: { id: true, utr: true, gatewayTransferJson: true },
    });

    // Paid by bank file upload: any stored Easebuzz URN is the earlier failed attempt.
    if (loan && isManualBankDisbursal(loan.gatewayTransferJson)) {
      return {
        success: true as const,
        applicationUuid,
        statusCode: statusName,
        outcome: 'already_disbursed' as DisbursalStatusCheckOutcome,
        message: 'Disbursed manually via bank file upload; no Easebuzz transfer to check.',
        loan: null,
        paymentGateway: 'easebuzz' as const,
        transfer: null,
      };
    }

    const fromGateway =
      loan?.gatewayTransferJson != null
        ? uniqueRequestNumberFromGatewayJson(loan.gatewayTransferJson, application.applicationNumber)
        : null;
    const resolved = fromGateway ?? (await this.resolveInProcessUrn(application));
    const uniqueRequestNumber =
      resolved && urnBelongsToApplication(resolved, application.applicationNumber) ? resolved : null;

    const base = {
      success: true as const,
      applicationUuid,
      statusCode: statusName,
      outcome: 'already_disbursed' as DisbursalStatusCheckOutcome,
      loan: null,
      paymentGateway: 'easebuzz' as const,
    };

    if (!uniqueRequestNumber) {
      return {
        ...base,
        message: 'Already disbursed; no Easebuzz transfer is stored for this loan.',
        transfer: null,
      };
    }

    const retrieved = await this.easebuzzWire.retrieveTransferStatus(uniqueRequestNumber, {
      leadId: application.leadId,
    });
    const vendorStatus = retrieved.status;
    const phase = classifyEasebuzzDisbursementStatus(vendorStatus);
    const transferUtr = retrieved.utr?.slice(0, 50) ?? null;
    const transfer = { uniqueRequestNumber, utr: transferUtr, vendorStatus };

    if (!retrieved.httpOk) {
      return {
        ...base,
        message: retrieved.message ?? 'Could not retrieve disbursal status from Easebuzz.',
        transfer,
      };
    }

    const gatewayTransferJson = buildGatewayTransferJsonForPersist(retrieved.rawBody);
    if ((phase === 'success' || phase === 'failed') && loan) {
      await this.prisma.client.loanAccount.update({
        where: { id: loan.id },
        data: {
          ...(transferUtr ? { utr: transferUtr } : {}),
          ...(gatewayTransferJson != null
            ? { gatewayTransferJson: gatewayTransferJson as Prisma.InputJsonValue }
            : {}),
        },
      });
    }

    if (phase === 'failed') {
      const failureMessage =
        disbursalFailureMessage(gatewayTransferJson, vendorStatus) ?? retrieved.failureReason;
      this.logger.warn(
        `[disburse-status] Loan exists for app=${applicationUuid} unique=${uniqueRequestNumber} but Easebuzz ` +
          `reports ${vendorStatus ?? 'n/a'}; application set to DISBURSAL_FAILED. Loan account needs manual cleanup.`,
      );
      if (statusName !== APPLICATION_STATUS.DISBURSAL_FAILED) {
        await this.markDisbursalPhase({
          applicationId: application.id,
          statusName: APPLICATION_STATUS.DISBURSAL_FAILED,
          note: disbursalStatusNote(vendorStatus, failureMessage),
          uniqueRequestNumber,
        });
      }
      await this.clearPendingUrn(applicationUuid);
      return {
        ...base,
        statusCode: APPLICATION_STATUS.DISBURSAL_FAILED,
        outcome: 'failed' as DisbursalStatusCheckOutcome,
        message: `Easebuzz reports ${vendorStatus} for a disbursed loan. Application set to disbursal failed; the loan account needs manual cleanup.`,
        transfer,
      };
    }

    if (phase === 'success' && statusName !== APPLICATION_STATUS.DISBURSED) {
      await this.markDisbursalPhase({
        applicationId: application.id,
        statusName: APPLICATION_STATUS.DISBURSED,
        note: null,
        uniqueRequestNumber,
      });
      return {
        ...base,
        statusCode: APPLICATION_STATUS.DISBURSED,
        outcome: 'disbursed' as DisbursalStatusCheckOutcome,
        message: 'Easebuzz reports Success. Application set back to disbursed.',
        transfer,
      };
    }

    return {
      ...base,
      message: `Easebuzz status is ${vendorStatus ?? 'unknown'}.`,
      transfer,
    };
  }

  private async resolveInProcessUrn(
    application: Awaited<ReturnType<LosDisbursementService['loadApplicationForDecision']>>,
  ): Promise<string | null> {
    const stored = application.details?.disbursementUniqueRequestNumber?.trim();
    if (stored) return stored;
    return this.findExistingPaymentUrn({
      applicationUuid: application.uuid,
      applicationNumber: application.applicationNumber,
      leadId: application.leadId,
    });
  }

  private async markDisbursalPhase(input: {
    applicationId: bigint;
    statusName:
      | typeof APPLICATION_STATUS.DISBURSAL_INPROCESS
      | typeof APPLICATION_STATUS.DISBURSAL_FAILED
      | typeof APPLICATION_STATUS.DISBURSED;
    note: string | null;
    uniqueRequestNumber: string | null;
  }): Promise<void> {
    const status = await this.prisma.client.applicationStatus.findFirst({
      where: { name: input.statusName, isActive: true },
      select: { id: true },
    });
    if (!status) {
      throw new NotFoundException(`${input.statusName} application status is not configured.`);
    }

    await this.prisma.client.$transaction([
      this.prisma.client.application.update({
        where: { id: input.applicationId },
        data: {
          applicationStatusId: status.id,
          applicationStatusNote: input.note,
        },
      }),
      ...(input.uniqueRequestNumber
        ? [
            this.prisma.client.applicationDetail.update({
              where: { applicationId: input.applicationId },
              data: { disbursementUniqueRequestNumber: input.uniqueRequestNumber.slice(0, 40) },
            }),
          ]
        : []),
    ]);
  }

  private async emailFinalSanctionLetter(
    application: Awaited<ReturnType<LosDisbursementService['loadApplicationForDecision']>>,
  ): Promise<void> {
    const email = application.details?.emailId?.trim();
    if (!email) {
      this.logger.warn(
        `[disburse] No email on application ${application.uuid}; skipping final sanction letter.`,
      );
      return;
    }

    try {
      const merge = this.loanDocs.buildMergeInput({
        customer: application.customer,
        lead: application.lead,
        application: {
          uuid: application.uuid,
          applicationNumber: application.applicationNumber,
          loanDocumentsAcceptedIp: application.details?.loanDocumentsAcceptedIp,
          loanDocumentsAcceptedAt: application.details?.loanDocumentsAcceptedAt,
          details: application.details,
        },
      });

      const existing = this.loanDocs.relativePathForType(LOAN_DOCUMENT_TYPE.KEY_FACT_DISBURSEMENT, {
        keyFactPdfRelativePath: application.details?.keyFactPdfRelativePath ?? null,
        keyFactDisbursementPdfRelativePath:
          application.details?.keyFactDisbursementPdfRelativePath ?? null,
        loanAgreementPdfRelativePath: application.details?.loanAgreementPdfRelativePath ?? null,
      });

      // Revised sanction letter + commercial terms at disbursement — keep acceptance PDF untouched; never overwrite prior disbursement PDF.
      const rel = await this.loanDocs.ensurePdf(
        LOAN_DOCUMENT_TYPE.KEY_FACT_DISBURSEMENT,
        application.customer.uuid,
        application.uuid,
        application.id,
        merge,
        existing,
        true,
        true,
        true,
      );

      if (!this.emailService.isConfigured()) {
        this.logger.warn(
          `[disburse] SMTP not configured; skipping final sanction letter to ${maskEmail(email)}.`,
        );
        return;
      }

      const content = await this.kycFiles.readBytes(rel);

      await this.emailService.sendFinalSanctionLetterEmail(
        email,
        [{ filename: LOAN_DOCUMENT_PDF_FILES[LOAN_DOCUMENT_TYPE.KEY_FACT_DISBURSEMENT], content }],
        { leadId: application.leadId },
      );
      this.logger.log(
        `Final (revised) sanction letter emailed to ${maskEmail(email)} for application ${application.uuid}.`,
      );
    } catch (error) {
      this.logger.error(
        `Failed to email final sanction letter for application ${application.uuid}`,
        error instanceof Error ? error.stack : error,
      );
    }
  }
}
