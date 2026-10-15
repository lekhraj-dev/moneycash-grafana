import { ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Request } from 'express';
import { PrismaService } from '../../../../prisma/prisma.service';
import { applyAverageUnsecuredCap } from '../../../../common/cibil/credit-limit-average-cap';
import { computeOpenUnsecuredExposureBreakdown } from '../../../../common/cibil/cibil-tradeline.parser';
import { CreditLimitTierResolverService } from '../../../../common/cibil/credit-limit-tier-resolver.service';
import { LEAD_STATUS } from '../../../../common/constants/lead.constants';
import { APPLICATION_STATUS } from '../../../../common/constants/application.constants';
import { isCibilNewToCreditScore } from '../../../../common/vendor/tenacio-bureau-payload.mapper';
import { CustomerRepository } from '../../infrastructure/repositories/customer.repository';
import { BureauReportRepository } from '../../infrastructure/repositories/bureau-report.repository';
import { LeadRepository } from '../../infrastructure/repositories/lead.repository';
import { SettingsRepository } from '../../infrastructure/repositories/settings.repository';

const LOAN_OFFER_UNAVAILABLE_MESSAGE =
  'We are unable to offer a loan based on your current credit profile.';

/** Assigned limit was capped below the product minimum. Customer message stays generic. */
export class AvgUnsecuredLoanBelowMinError extends ForbiddenException {
  constructor(
    readonly averageInr: number,
    readonly minLoanAmountInr: number,
  ) {
    super(LOAN_OFFER_UNAVAILABLE_MESSAGE);
    this.name = 'AvgUnsecuredLoanBelowMinError';
  }
}

export type LoanEligibilityResult = {
  /** Pre-approved offer ceiling in whole INR (from bureau tier). */
  preApprovedAmountInr: number;
  /** Bounds from `MIN_LOAN_AMOUNT` / `MAX_LOAN_AMOUNT` settings (same as `GET /loans/settings`). */
  minLoanAmountInr: number;
  maxLoanAmountInr: number;
};

@Injectable()
export class CheckLoanEligibilityUseCase {
  constructor(
    private readonly customers: CustomerRepository,
    private readonly leads: LeadRepository,
    private readonly settings: SettingsRepository,
    private readonly bureauReports: BureauReportRepository,
    private readonly creditLimitTiers: CreditLimitTierResolverService,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Pre-approved ceiling from the latest bureau pull: total unsecured tradeline exposure
   * (open + closed) → `credit_limit_tier.max_bullet_loan`, clamped to product min/max loan settings.
   * When `CAP_AT_AVG_UNSECURED_LOAN` is active and the ceiling is above the average
   * unsecured exposure, the offer is that average rounded down to the nearest 500.
   * An average, or rounded amount, below the product minimum rejects the offer.
   */
  async computeForLead(leadId: bigint): Promise<LoanEligibilityResult> {
    await this.assertLeadEligibleForOffer(leadId);

    const bounds = await this.loadLoanBounds();
    const rawPayload = await this.bureauReports.findLatestRawPayloadForLead(leadId);
    if (rawPayload == null) {
      throw new ForbiddenException(LOAN_OFFER_UNAVAILABLE_MESSAGE);
    }

    const exposure = computeOpenUnsecuredExposureBreakdown(rawPayload);
    const tier = await this.creditLimitTiers.resolveMaxBulletLoan(exposure.totalUnsecuredExposureInr);
    if (!tier) {
      throw new ForbiddenException(LOAN_OFFER_UNAVAILABLE_MESSAGE);
    }

    const assignedInr = this.clampToBounds(tier.maxBulletLoan, bounds);
    // #region agent log
    fetch('http://127.0.0.1:7466/ingest/138be94e-acae-485f-874b-e3471013cfc1',{method:'POST',headers:{'Content-Type':'application/json','X-Debug-Session-Id':'5ed938'},body:JSON.stringify({sessionId:'5ed938',hypothesisId:'B',location:'check-loan-eligibility.use-case.ts:computeForLead',message:'tier before cap',data:{tierId:tier.tierId,maxBulletLoan:tier.maxBulletLoan,totalUnsecuredExposureInr:exposure.totalUnsecuredExposureInr,lineCount:exposure.lines.length,assignedInr,minInr:bounds.minInr,maxInr:bounds.maxInr},timestamp:Date.now()})}).catch(()=>{});
    // #endregion
    const cap = applyAverageUnsecuredCap({
      enabled: await this.settings.isCapAtAvgUnsecuredLoanEnabled(),
      assignedInr,
      lines: exposure.lines,
      minLoanAmountInr: bounds.minInr,
    });
    if (cap.kind === 'no_offer') {
      throw new AvgUnsecuredLoanBelowMinError(cap.averageInr, cap.minLoanAmountInr);
    }

    return {
      preApprovedAmountInr: cap.amountInr,
      minLoanAmountInr: bounds.minInr,
      maxLoanAmountInr: bounds.maxInr,
    };
  }

  /**
   * Resolves the signed-in customer’s active lead and derives the pre-approved ceiling.
   */
  async executeForCustomerSession(req: Request): Promise<LoanEligibilityResult> {
    const session = req.customerSession;
    if (!session) {
      throw new UnauthorizedException('Sign in with mobile OTP before continuing.');
    }

    const customer = await this.customers.findByUuid(undefined, session.sub);
    if (!customer) {
      throw new UnauthorizedException('Customer not found.');
    }

    const lead = await this.leads.findActiveSummaryForCustomer(customer.id);
    if (!lead) {
      throw new NotFoundException('No active lead found.');
    }

    const result = await this.computeForLead(lead.id);
    await this.persistPreApprovedAmount(lead.id, result.preApprovedAmountInr);
    return result;
  }

  /** Keep the stored offer aligned with the live cap so the portal does not keep showing an older ceiling. */
  private async persistPreApprovedAmount(leadId: bigint, amountInr: number): Promise<void> {
    const application = await this.prisma.client.application.findFirst({
      where: { leadId },
      orderBy: { createdAt: 'desc' },
      select: { id: true, preApprovedLoanAmount: true },
    });
    if (!application) return;
    const stored =
      application.preApprovedLoanAmount != null ? Math.floor(Number(application.preApprovedLoanAmount)) : null;
    if (stored === amountInr) return;
    await this.prisma.client.application.update({
      where: { id: application.id },
      data: { preApprovedLoanAmount: new Prisma.Decimal(amountInr) },
    });
  }

  private async loadLoanBounds(): Promise<{ minInr: number; maxInr: number }> {
    const { minLoanAmount, maxLoanAmount } = await this.settings.loadLoanCalculationSettings();
    const minInr = Math.max(1, Math.floor(minLoanAmount));
    const maxInr = Math.max(minInr, Math.floor(maxLoanAmount));
    return { minInr, maxInr };
  }

  private clampToBounds(amountInr: number, bounds: { minInr: number; maxInr: number }): number {
    const n = Math.floor(amountInr);
    return Math.min(bounds.maxInr, Math.max(bounds.minInr, n));
  }

  /** Blocks pre-approved amounts for rejected leads, failed post-BRE, and new-to-credit bureau scores. */
  private async assertLeadEligibleForOffer(leadId: bigint): Promise<void> {
    const row = (await this.leads.findUniqueLead({
      where: { id: leadId },
      select: {
        leadStatus: { select: { name: true } },
        applications: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            applicationStatus: { select: { name: true } },
          },
        },
      },
    })) as {
      leadStatus: { name: string } | null;
      applications: Array<{ applicationStatus: { name: string } }>;
    } | null;

    if (!row) {
      throw new ForbiddenException(LOAN_OFFER_UNAVAILABLE_MESSAGE);
    }

    const statusName = row.leadStatus?.name;
    if (statusName === LEAD_STATUS.REJECTED || statusName === LEAD_STATUS.BLACKLISTED) {
      throw new ForbiddenException(LOAN_OFFER_UNAVAILABLE_MESSAGE);
    }

    const latestApplication = row.applications[0];
    if (latestApplication?.applicationStatus.name === APPLICATION_STATUS.REJECTED) {
      throw new ForbiddenException(LOAN_OFFER_UNAVAILABLE_MESSAGE);
    }

    const cibilScore = await this.bureauReports.findLatestBureauScoreForLead(leadId);
    if (isCibilNewToCreditScore(cibilScore)) {
      throw new ForbiddenException(LOAN_OFFER_UNAVAILABLE_MESSAGE);
    }
  }
}
