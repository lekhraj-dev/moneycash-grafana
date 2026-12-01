import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { EmailVerificationType, type Prisma } from '@prisma/client';
import type { VerifyOtpDto } from '../dto/verify-otp.dto';
import type { VerifyOtpResult } from '../contracts/verify-otp-result.contract';
import type { CustomerSessionPayload } from '../contracts/customer-session-payload.contract';
import {
  canDeactivateConvertedLeadForReapply,
  customerHasOpenLoan,
  findLeadIdWithOpenLoanForCustomer,
} from '../../../../common/loan/customer-open-loan.util';
import { LEAD_STATUS } from '../../../../common/constants/lead.constants';
import { canReapplyAfterRejection } from '../../../../common/lead/lead-reapply-policy.util';
import { applyLoginAttribution, normalizeUtmTouch } from '../../../../common/lead/lead-attribution.util';
import { withLeadNumberConflictRetry } from '../../../../common/loan/lead-number-conflict.util';
import { OTP_TYPE } from '../../../../common/constants/otp.constants';
import { CustomerSessionService } from '../../infrastructure/session/customer-session.service';
import { safeEqualOtp } from '../../infrastructure/crypto/otp-compare.util';
import { CustomerRepository } from '../../infrastructure/repositories/customer.repository';
import { LeadRepository } from '../../infrastructure/repositories/lead.repository';
import { LeadStatusRepository } from '../../infrastructure/repositories/lead-status.repository';
import { OtpRequestRepository } from '../../infrastructure/repositories/otp-request.repository';
import { OtpTypeRepository } from '../../infrastructure/repositories/otp-type.repository';
import { SettingsRepository } from '../../infrastructure/repositories/settings.repository';
import { PrismaService } from '../../../../prisma/prisma.service';
import { ApplicationRepository } from '../../infrastructure/repositories/application.repository';

export type VerifyOtpSessionMeta = {
  ip?: string;
  userAgent?: string;
};

@Injectable()
export class VerifyOtpUseCase {
  private readonly logger = new Logger(VerifyOtpUseCase.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly otpTypes: OtpTypeRepository,
    private readonly otpRequests: OtpRequestRepository,
    private readonly customers: CustomerRepository,
    private readonly leads: LeadRepository,
    private readonly applications: ApplicationRepository,
    private readonly leadStatuses: LeadStatusRepository,
    private readonly settingsRepository: SettingsRepository,
    private readonly customerSessions: CustomerSessionService
  ) {}

  async execute(
    dto: VerifyOtpDto,
    customerSession?: CustomerSessionPayload,
    meta?: VerifyOtpSessionMeta
  ): Promise<VerifyOtpResult> {
    if (dto.type === OTP_TYPE.MOBILE) {
      return this.verifyMobile(dto, meta);
    }
    return this.verifyEmail(dto, customerSession);
  }

  private async verifyMobile(
    dto: VerifyOtpDto, 
    meta?: VerifyOtpSessionMeta
  ): Promise<VerifyOtpResult> {
    const settings = await this.settingsRepository.loadAuthOtpSettings();
    const otpType = await this.otpTypes.findActiveByName(undefined, OTP_TYPE.MOBILE);
    if (!otpType) {
      throw new InternalServerErrorException('OTP is not configured. Run database seeds.');
    }

    const request = await this.otpRequests.findPendingByUuidAndType(undefined, dto.requestId, otpType.id);
    if (!request) {
      throw new BadRequestException('Invalid or expired OTP request.');
    }
    this.assertOtpWindow(request, settings);

    const given = dto.otpCode.trim().padStart(settings.otpLength, '0');
    if (!safeEqualOtp(request.otpCode, given)) {
      await this.registerFailedAttempt(request, settings);
    }

    const verifiedAt = new Date();

    const leadPolicy = await this.settingsRepository.loadCustomerLeadPolicySettings();
    const reapplyDays = leadPolicy.reapplyAfterRejectedDays;
    const blacklistThreshold = leadPolicy.blacklistRejectionThreshold;
    const blacklistDurationDays = leadPolicy.blacklistDurationDays;
    const attributionWindow = await this.settingsRepository.loadUtmAttributionSettings();

    // Retry the whole interactive transaction on lead_id collisions — in-tx create
    // retries cannot continue after Prisma marks the transaction failed.
    const { customer, lead } = await withLeadNumberConflictRetry(() =>
      this.prisma.client.$transaction(async (tx: Prisma.TransactionClient) => {
        await this.otpRequests.markVerified(tx, request.id, verifiedAt);
        const cust = await this.customers.upsertByMobile(tx, request.value);
        const newStatus = await this.leadStatuses.findActiveByName(tx, LEAD_STATUS.NEW);
        if (!newStatus) {
          throw new InternalServerErrorException('Lead status NEW is missing. Run database seeds.');
        }
        let recentLead = await this.leads.findActiveSummaryByCustomerId(cust.id, tx);

        if (recentLead) {
          const statusName = recentLead.leadStatus.name;
          if (statusName === LEAD_STATUS.REJECTED || statusName === LEAD_STATUS.BLACKLISTED) {
            if (canReapplyAfterRejection(recentLead, leadPolicy)) {
              await this.leads.deactivate(recentLead.id, tx);
              recentLead = null;
            }
          } else if (await this.shouldDeactivateForNewApplication(recentLead, tx)) {
            await this.leads.deactivate(recentLead.id, tx);
            recentLead = null;
          }
        }

        if (!recentLead) {
          // Login (and apply) with an open loan: restore the CONVERTED lead — never block OTP
          // with "already have an active loan" and never create a parallel NEW lead.
          const openLoanLeadId = await findLeadIdWithOpenLoanForCustomer(tx, cust.id);
          if (openLoanLeadId) {
            await this.leads.reactivate(openLoanLeadId, tx);
            recentLead = await this.leads.findActiveSummaryByCustomerId(cust.id, tx);
          }
        }

        if (!recentLead) {
          if (await customerHasOpenLoan(tx, cust.id)) {
            throw new BadRequestException(
              'You already have an active loan. You can apply again after your current loan is closed.',
            );
          }
          recentLead = await this.leads.createForCustomer(
            {
              customerId: cust.id,
              leadStatusId: newStatus.id,
            },
            tx
          );
        }

        const autoRejectResult = await this.checkAutoRejectOrBlacklist(
          cust.id, recentLead, tx,
          { reapplyDays, blacklistThreshold, blacklistDurationDays },
        );
        if (autoRejectResult) {
          recentLead = autoRejectResult;
        }

        if (!recentLead) {
          throw new InternalServerErrorException('Failed to resolve lead for customer.');
        }

        await applyLoginAttribution(tx, {
          customerId: cust.id,
          leadId: recentLead.id,
          touch: normalizeUtmTouch(request),
          now: verifiedAt,
          window: attributionWindow,
        });

        return { customer: cust, lead: recentLead };
      })
    );

    if (!lead) {
      throw new InternalServerErrorException('Failed to resolve lead for customer.');
    }

    const created = await this.customerSessions.createSession({
      customerUuid: customer.uuid,
      mobileNumber: customer.mobileNumber,
      ip: meta?.ip,
      userAgent: meta?.userAgent,
    });

    return {
      success: true,
      requestId: request.uuid,
      verified: true,
      verifiedAt: verifiedAt.toISOString(),
      customerId: customer.uuid,
      mobileNumber: customer.mobileNumber,
      leadId: lead.uuid,
      leadStatus: lead.leadStatus.name,
      sessionCookie: {
        name: created.cookieName,
        sessionId: created.sessionId,
        maxAgeMs: created.maxAgeMs,
      },
    };
  }

  private async verifyEmail(dto: VerifyOtpDto, customerSession?: CustomerSessionPayload): Promise<VerifyOtpResult> {
    if (!customerSession) {
      throw new UnauthorizedException('Session required to verify email OTP.');
    }

    const settings = await this.settingsRepository.loadAuthOtpSettings();
    const otpType = await this.otpTypes.findActiveByName(undefined, OTP_TYPE.EMAIL);
    if (!otpType) {
      throw new InternalServerErrorException('Email OTP is not configured. Run database seeds.');
    }

    const customer = await this.customers.findByUuid(undefined, customerSession.sub);
    if (!customer) {
      throw new UnauthorizedException('Session is no longer valid.');
    }

    const request = await this.otpRequests.findPendingByUuidAndType(undefined, dto.requestId, otpType.id);
    if (!request) {
      throw new BadRequestException('Invalid or expired OTP request.');
    }
    this.assertOtpWindow(request, settings);

    const given = dto.otpCode.trim().padStart(settings.otpLength, '0');
    if (!safeEqualOtp(request.otpCode, given)) {
      await this.registerFailedAttempt(request, settings);
    }

    const verifiedAt = new Date();

    await this.prisma.client.$transaction(async (tx: Prisma.TransactionClient) => {
      await this.otpRequests.markVerified(tx, request.id, verifiedAt);
      const lead = await this.leads.findActiveSummaryByCustomerId(customer.id, tx);
      if (!lead) {
        throw new BadRequestException('No active lead for this account. Complete mobile verification first.');
      }
      await this.applications.updateEmailWithVerification(
        {
          leadId: lead.id,
          customerId: customer.id,
          email: request.value,
          verificationType: EmailVerificationType.OTP,
        },
        tx,
      );
      await this.leads.applyInProgressAfterEmailVerified(lead, tx);
    });

    return {
      success: true,
      requestId: request.uuid,
      verified: true,
      verifiedAt: verifiedAt.toISOString(),
    };
  }

  /**
   * Deactivate a CONVERTED lead only after its loan is CLOSED / WRITTEN_OFF
   * so the customer can start a new application. An ACTIVE/OVERDUE loan blocks reapply.
   */
  private async shouldDeactivateForNewApplication(
    lead: { id: bigint; leadStatus: { name: string } },
    tx: Prisma.TransactionClient,
  ): Promise<boolean> {
    if (lead.leadStatus.name !== LEAD_STATUS.CONVERTED) {
      return false;
    }
    return canDeactivateConvertedLeadForReapply(tx, lead.id);
  }

  /**
   * After creating a fresh NEW lead, inspect the customer's rejection history:
   *  If the last consecutive rejected leads >= threshold → blacklist.
   *  Returns the updated lead row if it was blacklisted, or null if clean.
   */
  private async checkAutoRejectOrBlacklist(
    customerId: bigint,
    lead: { id: bigint; leadStatus: { name: string } },
    tx: Prisma.TransactionClient,
    cfg: { reapplyDays: number; blacklistThreshold: number; blacklistDurationDays: number },
  ) {
    if (lead.leadStatus.name !== LEAD_STATUS.NEW) return null;

    const shouldBlacklist = await this.leads.shouldBlackListCustomer(
      customerId, cfg.blacklistThreshold, tx,
    );
    if (!shouldBlacklist) return null;

    this.logger.warn(
      `Customer ${customerId}: ${cfg.blacklistThreshold} consecutive rejections — blacklisting.`,
    );
    return this.autoRejectLead(
      lead.id,
      LEAD_STATUS.BLACKLISTED,
      `Blacklisted: ${cfg.blacklistThreshold} consecutive rejections`,
      tx,
    );
  }

  private async autoRejectLead(
    leadId: bigint,
    statusName: string,
    note: string,
    tx: Prisma.TransactionClient,
  ) {
    const statusRow = await this.leadStatuses.findActiveByName(tx, statusName);
    if (!statusRow) {
      this.logger.error(`LeadStatus ${statusName} not found — skipping auto-reject.`);
      return null;
    }
    return tx.lead.update({
      where: { id: leadId },
      data: {
        leadStatusId: statusRow.id,
        leadStatusNote: note,
      } as unknown as Prisma.LeadUpdateInput,
      include: {
        leadStatus: { select: { name: true } },
        leadDetail: {
          include: {
            gender: { select: { key: true, name: true } },
            occupation: { select: { key: true, name: true } },
            city: { select: { name: true, state: { select: { code: true } } } },
          },
        },
      },
    });
  }

  private assertOtpWindow(
    request: { expiresAt: Date; attemptCount: number },
    settings: { otpMaxAttempts: number; otpResendCooldownSeconds: number }
  ) {
    if (request.expiresAt.getTime() <= Date.now()) {
      throw new BadRequestException('This OTP has expired. Request a new code.');
    }
    if (request.attemptCount >= settings.otpMaxAttempts) {
      throw new BadRequestException(
        `Too many incorrect attempts. Please wait ${settings.otpResendCooldownSeconds} seconds before requesting a new OTP.`
      );
    }
  }

  /**
   * Record a wrong-OTP attempt. Once `otpMaxAttempts` is reached without a successful
   * verification, further verification is blocked; the matching `send-otp` cooldown then
   * prevents a fresh OTP from being requested for `otpResendCooldownSeconds`.
   */
  private async registerFailedAttempt(
    request: { id: number; attemptCount: number },
    settings: { otpMaxAttempts: number; otpResendCooldownSeconds: number }
  ): Promise<never> {
    const updated = await this.otpRequests.incrementAttempts(undefined, request.id);

    if (updated.attemptCount >= settings.otpMaxAttempts) {
      throw new BadRequestException(
        `Too many incorrect attempts. Please wait ${settings.otpResendCooldownSeconds} seconds before requesting a new OTP.`
      );
    }

    const remainingAttempts = settings.otpMaxAttempts - updated.attemptCount;
    throw new BadRequestException(
      `Incorrect OTP. You have ${remainingAttempts} attempt${remainingAttempts === 1 ? '' : 's'} left.`
    );
  }
}
