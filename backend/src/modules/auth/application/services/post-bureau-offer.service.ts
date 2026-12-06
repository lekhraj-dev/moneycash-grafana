import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Request } from 'express';
import { PostBreCheckService } from '../../../../common/bre/post-bre-check.service';
import {
  APPLICATION_STATUS,
  isPostBreRejectionEnforceable,
} from '../../../../common/constants/application.constants';
import { LEAD_STATUS } from '../../../../common/constants/lead.constants';
import { REJECTION_REASON } from '../../../../common/constants/rejection-reason.constants';
import { CibilCreditAssessmentService } from '../../../../common/cibil/cibil-credit-assessment.service';
import { SmsService } from '../../../../common/sms/sms.service';
import { PrismaService } from '../../../../prisma/prisma.service';
import { ApplicationRepository } from '../../infrastructure/repositories/application.repository';
import {
  AvgUnsecuredLoanBelowMinError,
  CheckLoanEligibilityUseCase,
} from '../use-cases/check-loan-eligibility.use-case';

export type PostBureauOfferResult =
  | { ok: true }
  | {
      ok: false;
      rejectReason: string;
      rejectionReasonCode: string;
      cibilScore: number | null;
    };

@Injectable()
export class PostBureauOfferService {
  private readonly logger = new Logger(PostBureauOfferService.name);

  constructor(
    private readonly postBreCheck: PostBreCheckService,
    private readonly cibilCreditAssessment: CibilCreditAssessmentService,
    private readonly checkLoanEligibility: CheckLoanEligibilityUseCase,
    private readonly applications: ApplicationRepository,
    private readonly prisma: PrismaService,
    private readonly sms: SmsService,
  ) {}

  /**
   * After bureau data is available: run the CIBIL credit assessment (category, payment
   * probability, hard-underwriting decision), then post-BRE, then persist a draft
   * application with pre-approved ceiling from bureau credit-limit tier (same as
   * `/loans/eligibility`).
   *
   * The CIBIL credit assessment is informational only for now — it persists its result
   * to `cibil_credit_assessment` but does not gate the pipeline; post-BRE remains the
   * sole pass/reject decision.
   */
  async runAfterSuccessfulBureauFetch(params: {
    leadId: bigint;
    customerId: bigint;
    leadUuid: string;
  }): Promise<PostBureauOfferResult> {
    try {
      await this.cibilCreditAssessment.runForLead(params.leadId);
    } catch (err) {
      this.logger.error(
        `CIBIL credit assessment failed (leadId=${params.leadId.toString()}); continuing to post-BRE.`,
        err instanceof Error ? err.stack : err,
      );
    }

    const postBre = await this.postBreCheck.run({
      leadId: params.leadId,
      customerId: params.customerId,
    });

    if (!postBre.passed) {
      this.logger.debug(
        `Post-BRE did not pass (leadId=${params.leadId.toString()}): ${postBre.rejectReason ?? 'no reason'}`,
      );
      await this.rejectLeadAndApplication({
        leadId: params.leadId,
        customerId: params.customerId,
        note: postBre.rejectReason ?? 'Post-BRE check failed',
        rejectionReasonCode: postBre.rejectionReasonCode,
        cibilScore: postBre.cibilScore,
        ineligibleReason: postBre.rejectReason,
      });
      if (!postBre.rejectionReasonCode) {
        this.logger.error(
          `Post-BRE failed without rejectionReasonCode (leadId=${params.leadId.toString()})`,
        );
      }
      return {
        ok: false,
        rejectReason: postBre.rejectReason ?? 'Post-BRE check failed',
        rejectionReasonCode: postBre.rejectionReasonCode ?? 'CIBIL_SCORE_LOW',
        cibilScore: postBre.cibilScore,
      };
    }

    let preApprovedAmountInr: number;
    try {
      ({ preApprovedAmountInr } = await this.checkLoanEligibility.computeForLead(params.leadId));
    } catch (err) {
      if (!(err instanceof AvgUnsecuredLoanBelowMinError)) throw err;
      const note = `Average unsecured exposure ${err.averageInr} INR is below minimum loan amount ${err.minLoanAmountInr} INR.`;
      await this.rejectLeadAndApplication({
        leadId: params.leadId,
        customerId: params.customerId,
        note,
        rejectionReasonCode: REJECTION_REASON.AVG_UNSECURED_LOAN_BELOW_MIN,
        cibilScore: postBre.cibilScore,
        ineligibleReason: note,
      });
      return {
        ok: false,
        rejectReason: note,
        rejectionReasonCode: REJECTION_REASON.AVG_UNSECURED_LOAN_BELOW_MIN,
        cibilScore: postBre.cibilScore,
      };
    }
    const approved = new Prisma.Decimal(preApprovedAmountInr);

    const [convertedLeadStatus, application] = await Promise.all([
      this.prisma.client.leadStatus.findFirst({
        where: { name: LEAD_STATUS.CONVERTED, isActive: true },
        select: { id: true },
      }),
      this.applications.ensureDraftApplicationForLead({
        leadId: params.leadId,
        customerId: params.customerId,
      }),
    ]);
    if (!convertedLeadStatus) {
      this.logger.warn('LeadStatus CONVERTED not found — application will be created but lead stays unchanged.');
    }

    // Reads stay outside the interactive transaction. A draft lookup inside it was
    // still running when the 5s commit deadline passed.
    await this.prisma.client.$transaction([
      this.prisma.client.application.update({
        where: { id: application.id },
        data: { preApprovedLoanAmount: approved },
      }),
      ...(convertedLeadStatus
        ? [
            this.prisma.client.lead.update({
              where: { id: params.leadId },
              data: { leadStatusId: convertedLeadStatus.id },
            }),
          ]
        : []),
    ]);

    this.logger.log(
      `Post-BRE passed (leadId=${params.leadId.toString()}): draft application ensured, lead set to CONVERTED.`,
    );

    return { ok: true };
  }

  /**
   * Offer screen and loan selection. A failed post-BRE rejects the lead and
   * application, then blocks the offer so the customer cannot continue the form.
   */
  async rejectIfPostBreFailedForSession(req: Request): Promise<void> {
    const session = req.customerSession;
    if (!session) return;

    const customer = await this.prisma.client.customer.findUnique({
      where: { uuid: session.sub },
      select: { id: true },
    });
    if (!customer) return;

    const lead = await this.prisma.client.lead.findFirst({
      where: { customerId: customer.id, isActive: true },
      orderBy: { createdAt: 'desc' },
      select: { id: true, uuid: true },
    });
    if (!lead) return;

    const rejected = await this.rejectIfPostBreFailed({
      leadId: lead.id,
      customerId: customer.id,
      leadUuid: lead.uuid,
    });
    if (rejected) {
      throw new ForbiddenException('We are unable to offer a loan based on your current credit profile.');
    }
  }

  /**
   * Re-applies the current post-BRE decision to an in-journey lead.
   * A pass leaves the lead and application unchanged. A fail rejects both.
   *
   * `reuseRecentPass` lets hot read paths (`GET /auth/me`) skip re-parsing the bureau
   * payload when the same inputs passed recently. Decision points (loan selection,
   * offer screen) leave it off and always run the full check.
   */
  async rejectIfPostBreFailed(params: {
    leadId: bigint;
    customerId: bigint;
    leadUuid: string;
    reuseRecentPass?: boolean;
  }): Promise<boolean> {
    const application = await this.prisma.client.application.findFirst({
      where: { leadId: params.leadId, customerId: params.customerId },
      orderBy: { createdAt: 'desc' },
      relationLoadStrategy: 'join',
      select: {
        applicationStatus: { select: { name: true } },
        loanAccount: { select: { id: true } },
        lead: { select: { leadStatus: { select: { name: true } } } },
      },
    });

    const leadStatusName = application?.lead.leadStatus.name;
    if (
      leadStatusName != null &&
      !isPostBreRejectionEnforceable({
        applicationStatusName: application?.applicationStatus.name ?? null,
        hasLoanAccount: application?.loanAccount != null,
        leadStatusName,
      })
    ) {
      return false;
    }

    const checkInput = { leadId: params.leadId, customerId: params.customerId };
    const postBre = params.reuseRecentPass
      ? await this.postBreCheck.runWithPassCache(checkInput)
      : await this.postBreCheck.run(checkInput);
    if (postBre.passed) return false;

    this.logger.debug(
      `Post-BRE failed on re-check (leadUuid=${params.leadUuid}): ${postBre.rejectReason ?? 'no reason'}`,
    );
    await this.rejectLeadAndApplication({
      leadId: params.leadId,
      customerId: params.customerId,
      note: postBre.rejectReason ?? 'Post-BRE check failed',
      rejectionReasonCode: postBre.rejectionReasonCode,
      cibilScore: postBre.cibilScore,
      ineligibleReason: postBre.rejectReason,
    });
    return true;
  }

  private async rejectLeadAndApplication(params: {
    leadId: bigint;
    customerId: bigint;
    note: string;
    rejectionReasonCode: string | null;
    cibilScore: number | null;
    ineligibleReason: string | null;
  }): Promise<void> {
    const [rejectedLeadStatus, rejectedAppStatus, rejectionReason] = await Promise.all([
      this.prisma.client.leadStatus.findFirst({
        where: { name: LEAD_STATUS.REJECTED, isActive: true },
        select: { id: true },
      }),
      this.prisma.client.applicationStatus.findFirst({
        where: { name: APPLICATION_STATUS.REJECTED, isActive: true },
        select: { id: true },
      }),
      params.rejectionReasonCode
        ? this.prisma.client.rejectionReason.findFirst({
            where: { name: params.rejectionReasonCode, isActive: true },
            select: { id: true },
          })
        : Promise.resolve(null),
    ]);

    if (!rejectedLeadStatus) {
      this.logger.warn('LeadStatus REJECTED not found — skipping post-BRE lead rejection.');
      return;
    }

    const application = await this.applications.ensureDraftApplicationForLead({
      leadId: params.leadId,
      customerId: params.customerId,
    });
    const note = params.ineligibleReason?.slice(0, 256) ?? params.note.slice(0, 256);
    if (!rejectedAppStatus) {
      this.logger.warn('ApplicationStatus REJECTED not found — lead rejected without application status.');
    }

    await this.prisma.client.$transaction([
      this.prisma.client.lead.update({
        where: { id: params.leadId },
        data: {
          leadStatusId: rejectedLeadStatus.id,
          leadStatusNote: params.note.slice(0, 256),
          ...(rejectionReason ? { rejectionReasonId: rejectionReason.id } : {}),
        },
      }),
      ...(rejectedAppStatus
        ? [
            this.prisma.client.application.update({
              where: { id: application.id },
              data: {
                applicationStatusId: rejectedAppStatus.id,
                preApprovedLoanAmount: null,
                applicationStatusNote: note,
                ...(rejectionReason ? { rejectionReasonId: rejectionReason.id } : {}),
              },
            }),
          ]
        : []),
    ]);

    const customer = await this.prisma.client.customer.findUnique({
      where: { id: params.customerId },
      select: { mobileNumber: true },
    });
    const mobile = customer?.mobileNumber?.trim();
    if (mobile) {
      void this.sms.sendRejectionSms(mobile, params.leadId).catch((err) => {
        this.logger.error('Failed to send rejection SMS', err instanceof Error ? err.stack : err);
      });
    }
  }
}
