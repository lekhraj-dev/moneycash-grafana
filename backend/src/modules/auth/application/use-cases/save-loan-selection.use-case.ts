import { BadRequestException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Request } from 'express';
import { ApplicationRepository } from '../../infrastructure/repositories/application.repository';
import { CustomerRepository } from '../../infrastructure/repositories/customer.repository';
import { LeadRepository } from '../../infrastructure/repositories/lead.repository';
import { PrismaService } from '../../../../prisma/prisma.service';
import { SettingsRepository } from '../../infrastructure/repositories/settings.repository';
import { PostBureauOfferService } from '../services/post-bureau-offer.service';
import { CheckLoanEligibilityUseCase } from './check-loan-eligibility.use-case';
import type { SaveLoanSelectionDto } from '../dto/save-loan-selection.dto';
import { computeTenureDays, istCalendarDateUtc } from '../../../../common/loan/loan-calculation.util';
import { resolveRepaymentDueDateUtc } from '../../../../common/loan/repayment-due-date.util';

@Injectable()
export class SaveLoanSelectionUseCase {
  constructor(
    private readonly customers: CustomerRepository,
    private readonly leads: LeadRepository,
    private readonly applications: ApplicationRepository,
    private readonly prisma: PrismaService,
    private readonly settings: SettingsRepository,
    private readonly checkLoanEligibility: CheckLoanEligibilityUseCase,
    private readonly postBureauOffer: PostBureauOfferService,
  ) {}

  async execute(req: Request, dto: SaveLoanSelectionDto): Promise<{ success: true }> {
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

    const postBreRejected = await this.postBureauOffer.rejectIfPostBreFailed({
      leadId: lead.id,
      customerId: customer.id,
      leadUuid: lead.uuid,
    });
    if (postBreRejected) {
      throw new ForbiddenException('We are unable to offer a loan based on your current credit profile.');
    }

    const loanSettings = await this.settings.loadLoanCalculationSettings();
    const { preApprovedAmountInr } = await this.checkLoanEligibility.computeForLead(lead.id);
    const maxSelectable = Math.min(loanSettings.maxLoanAmount, preApprovedAmountInr);
    if (dto.loanAmount < loanSettings.minLoanAmount || dto.loanAmount > maxSelectable) {
      throw new BadRequestException(
        `Loan amount must be between ${loanSettings.minLoanAmount} and ${maxSelectable} INR (minimum loan and your pre-approved limit).`,
      );
    }

    const tenureEndDate = await resolveRepaymentDueDateUtc(this.prisma.client);
    // Inclusive IST day count (selection day = day 1), matching disbursement / accrual.
    const tenureDays = computeTenureDays(istCalendarDateUtc(), tenureEndDate);
    if (tenureDays > 62) {
      throw new BadRequestException('Tenure end date must be within the next 2 months.');
    }

    await this.prisma.client.$transaction(async (tx) => {
      const application = await this.applications.ensureDraftApplicationForLead(
        { leadId: lead.id, customerId: customer.id },
        tx,
      );

      const loanPurpose = dto.loanPurpose.trim();
      const reasonForLoan = await tx.reasonForLoan.findFirst({
        where: { name: loanPurpose, isActive: true },
        select: { id: true },
      });
      if (!reasonForLoan) {
        throw new BadRequestException(
          `Loan purpose "${loanPurpose}" is not recognized. Choose a purpose from the list.`,
        );
      }

      const principal = new Prisma.Decimal(dto.loanAmount);
      // Eligibility is computed live. Persist the ceiling so session journey flags
      // (loanSelectionCompleted / preApprovedAmountInr) match a successful selection.
      await tx.application.update({
        where: { id: application.id },
        data: { preApprovedLoanAmount: new Prisma.Decimal(preApprovedAmountInr) },
      });

      const detailsCore = {
        selectedLoanAmount: principal,
        interestRate: new Prisma.Decimal(loanSettings.roiPerDayPercent),
        processingFeePercentage: new Prisma.Decimal(loanSettings.processingFeePercent),
        gstPercentage: new Prisma.Decimal(loanSettings.processingFeeGstPercent),
        expectedRepaymentDays: tenureDays,
        expectedRepaymentDate: tenureEndDate,
        reasonForLoanId: reasonForLoan.id,
        bankAccountNumber: null,
        ifscCode: null,
        bankName: null,
      };

      await tx.applicationDetail.upsert({
        where: { applicationId: application.id },
        create: {
          applicationId: application.id,
          ...detailsCore,
          emailId: null,
          emailVerificationType: null,
          emailVerifiedAt: null,
          loanDocumentsAcceptedAt: null,
          loanDocumentsAcceptedIp: null,
          keyFactPdfRelativePath: null,
          loanAgreementPdfRelativePath: null,
          keyFactEsigned: false,
          keyFactDisbursementPdfRelativePath: null,
          keyFactDisbursementEsigned: false,
          pennyDropAttempts: 0,
          pennyDropVendorJson: Prisma.JsonNull,
        },
        update: {
          ...detailsCore,
          emailId: null,
          emailVerificationType: null,
          emailVerifiedAt: null,
          loanDocumentsAcceptedAt: null,
          loanDocumentsAcceptedIp: null,
          keyFactPdfRelativePath: null,
          loanAgreementPdfRelativePath: null,
          keyFactEsigned: false,
          keyFactDisbursementPdfRelativePath: null,
          keyFactDisbursementEsigned: false,
          pennyDropAttempts: 0,
          pennyDropVendorJson: Prisma.JsonNull,
        },
      });

      await tx.$executeRaw`
        UPDATE application_detail
        SET
          loan_documents_reviewed_at = NULL,
          loan_documents_reviewed_ip = NULL
        WHERE application_id = ${application.id}
      `;

      await tx.applicationReference.deleteMany({
        where: { applicationId: application.id },
      });

      await tx.applicationKyc.upsert({
        where: { applicationId: application.id },
        create: {
          applicationId: application.id,
          kycStatus: 0,
          livenessSelfiePath: null,
          isLiveness: false,
          livenessCheckedAt: null,
          livenessDoneAt: null,
          livenessPassed: false,
          livenessVendorJson: Prisma.JsonNull,
          faceMatchCheckedAt: null,
          selfieFaceValidationJson: Prisma.JsonNull,
          selfieFaceValidationPassed: false,
          digilockerAadhaarDownloadAttempts: 0,
          livenessAttempts: 0,
          kycCompletedAt: null,
        },
        update: {
          kycStatus: 0,
          livenessSelfiePath: null,
          isLiveness: false,
          livenessCheckedAt: null,
          livenessDoneAt: null,
          livenessPassed: false,
          livenessVendorJson: Prisma.JsonNull,
          faceMatchCheckedAt: null,
          selfieFaceValidationJson: Prisma.JsonNull,
          selfieFaceValidationPassed: false,
          digilockerAadhaarDownloadAttempts: 0,
          livenessAttempts: 0,
          kycCompletedAt: null,
        },
      });
    });

    return { success: true };
  }
}
