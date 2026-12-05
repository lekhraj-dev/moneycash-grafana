import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import { KFS_LENDER, ZONEX_LENDER_PROFILE } from '../../../../common/constants/loan-document.constants';
import { EasebuzzWireService } from '../../../../common/easebuzz/easebuzz-wire.service';
import {
  findReusableRazorpayIntent,
  findReusableRepayIntent,
  replaceLoanPendingTxnids,
  savePendingRepayIntent,
} from '../../../../common/easebuzz/repay-intent.util';
import {
  inrToPaise,
  RazorpayCollectionService,
  type RazorpayCheckoutPayload,
} from '../../../../common/razorpay/razorpay-collection.service';
import { RazorpayRepaymentService } from '../../../../common/razorpay/razorpay-repayment.service';
import { LOAN_REPAYMENT_STATUS } from '../../../../common/constants/loan-repayment.constants';
import { closeLoanStatusName, isClosedLoanStatus, LOAN_STATUS } from '../../../../common/constants/loan.constants';
import { LEAD_STATUS } from '../../../../common/constants/lead.constants';
import {
  computeAmountDueNowInr,
  computeTenureDays,
  decimalToNumber,
} from '../../../../common/loan/loan-calculation.util';
import {
  adjustedWaiverGivenPaymentsInr,
  billDueNowAfterWaiverInr,
  waivedAmountFromLoan,
} from '../../../../common/loan/loan-charge-waiver.util';
import {
  isRepaymentPastDue,
  overdueDaysFromMaturity,
} from '../../../../common/loan/bounce-charge.util';
import { BounceChargeTierResolverService } from '../../../../common/loan/bounce-charge-tier.resolver';
import { canDeactivateConvertedLeadForReapply } from '../../../../common/loan/customer-open-loan.util';
import {
  remainingDueInr,
  resolveRequestedPayAmount,
  shouldCloseLoanAfterPayment,
  sumSuccessfulRepaymentsInr,
} from '../../../../common/loan/loan-repayment-outstanding.util';
import { RedisService } from '../../../../common/redis/redis.service';
import { PrismaService } from '../../../../prisma/prisma.service';
import { CustomerRepository } from '../../infrastructure/repositories/customer.repository';
import { LeadRepository } from '../../infrastructure/repositories/lead.repository';
import { SettingsRepository } from '../../infrastructure/repositories/settings.repository';
import { NocLetterService } from '../../../../common/noc/noc-letter.service';

const REPAY_LOCK_TTL_SEC = 90;

/** Easebuzz txnid: loan_number + current timestamp (max 40 chars). */
function buildPayTxnId(loanNumber: string): string {
  const compact = loanNumber.replace(/[^a-zA-Z0-9_|\/-]/g, '').slice(0, 27);
  const ts = String(Date.now());
  return `${compact}${ts}`.slice(0, 40);
}

function truncateError(message: string): string {
  return message.replace(/\s+/g, ' ').trim().slice(0, 500);
}

@Injectable()
export class InitiateCustomerRepaymentUseCase {
  private readonly logger = new Logger(InitiateCustomerRepaymentUseCase.name);

  constructor(
    private readonly customers: CustomerRepository,
    private readonly leads: LeadRepository,
    private readonly prisma: PrismaService,
    private readonly easebuzzWire: EasebuzzWireService,
    private readonly razorpay: RazorpayCollectionService,
    private readonly razorpayRepayment: RazorpayRepaymentService,
    private readonly redis: RedisService,
    private readonly bounceChargeTiers: BounceChargeTierResolverService,
    private readonly settings: SettingsRepository,
    private readonly nocLetter: NocLetterService,
  ) {}

  async execute(
    req: Request,
    applicationUuid: string,
    requestedAmountInr?: number,
  ): Promise<{
    success: true;
    applicationUuid: string;
    loanAccountUuid: string;
    loanNumber: string;
    amountInr: string;
    bounceFeeInr: string;
    repaymentUuid: string | null;
    loanStatus: string;
    redirectPath: string;
    paymentUrl: string | null;
    vendor: 'easebuzz' | 'razorpay' | 'skipped';
    razorpay: RazorpayCheckoutPayload | null;
    loanClosed?: boolean;
  }> {
    const session = req.customerSession;
    if (!session) {
      throw new UnauthorizedException('Sign in with mobile OTP before continuing.');
    }

    const customer = await this.customers.findByUuid(undefined, session.sub);
    if (!customer) {
      throw new UnauthorizedException('Customer not found.');
    }

    const lockKey = `customer:repay-lock:${applicationUuid}:${customer.uuid}`;
    const lockToken = randomUUID();
    const acquired = await this.redis.client.set(lockKey, lockToken, 'EX', REPAY_LOCK_TTL_SEC, 'NX');
    if (acquired !== 'OK') {
      throw new ConflictException('Repayment is already in progress. Please wait a moment.');
    }

    try {
      return await this.initiateLocked(customer.id, applicationUuid, requestedAmountInr);
    } finally {
      await this.releaseLock(lockKey, lockToken);
    }
  }

  private async initiateLocked(
    customerId: bigint,
    applicationUuid: string,
    requestedAmountInr?: number,
  ) {
    const application = await this.prisma.client.application.findFirst({
      where: { uuid: applicationUuid, customerId },
      select: {
        id: true,
        uuid: true,
        leadId: true,
        details: { select: { emailId: true, kfsLender: true } },
        lead: { select: { leadDetail: { select: { fullName: true } } } },
        customer: { select: { mobileNumber: true } },
        loanAccount: {
          select: {
            id: true,
            uuid: true,
            loanNumber: true,
            principalAmount: true,
            interestRate: true,
            disbursedAt: true,
            loanMaturityDate: true,
            closedAt: true,
            waivedAmount: true,
            loanStatus: { select: { name: true } },
          },
        },
      },
    });

    if (!application) {
      throw new NotFoundException('Application not found.');
    }

    const loan = application.loanAccount;
    if (!loan) {
      throw new BadRequestException('No disbursed loan found for this application.');
    }
    if (loan.closedAt != null || isClosedLoanStatus(loan.loanStatus.name)) {
      throw new ConflictException('This loan is already closed.');
    }
    if (
      loan.loanStatus.name !== LOAN_STATUS.ACTIVE &&
      loan.loanStatus.name !== LOAN_STATUS.OVERDUE
    ) {
      throw new BadRequestException(`Loan status ${loan.loanStatus.name} cannot be repaid online.`);
    }

    const principal = decimalToNumber(loan.principalAmount);
    const dailyRate = decimalToNumber(loan.interestRate);
    if (principal == null || dailyRate == null) {
      throw new BadRequestException('Unable to compute repayment amount for this loan.');
    }

    const coolingPeriodDays = await this.settings.loadRepayCoolingPeriodDays();
    // Late repayment (after maturity / OVERDUE): full tenure interest + overdue-days
    // interest + penal (rate % of principal, clamped between PENAL_MIN_INR and PENAL_MAX_INR).
    // A loan flagged OVERDUE bills at least one overdue day.
    const pastDue =
      loan.loanStatus.name === LOAN_STATUS.OVERDUE || isRepaymentPastDue(loan.loanMaturityDate);
    const overdueDays = pastDue
      ? Math.max(overdueDaysFromMaturity(loan.loanMaturityDate), 1)
      : 0;
    const due = computeAmountDueNowInr(principal, dailyRate, loan.disbursedAt, {
      coolingPeriodDays,
      tenureDays: computeTenureDays(loan.disbursedAt, loan.loanMaturityDate),
      overdueDays,
    });
    if (!(due.amountDue > 0)) {
      throw new BadRequestException('Nothing due on this loan right now.');
    }
    const bounceFeeInr = await this.bounceChargeTiers.resolveChargeForAmount(
      principal,
      overdueDays,
    );
    const storedWaiverInr = waivedAmountFromLoan(loan.waivedAmount);
    const bill = billDueNowAfterWaiverInr({
      amountDueBeforePenal: due.amountDue,
      penalInr: bounceFeeInr,
      overdueInterestInr: due.overdueInterestAmount,
      waivedAmountInr: storedWaiverInr,
    });
    const billDueNow = bill.billDueNow;
    const fullPayableInr = bill.fullPayableInr;
    const totalPaid = await sumSuccessfulRepaymentsInr(this.prisma.client, loan.id);
    const remaining = remainingDueInr(billDueNow, totalPaid);
    const maxRemaining = remainingDueInr(fullPayableInr, totalPaid);
    const minPayAmountInr = await this.settings.loadMinPayAmountInr();
    const resolved = resolveRequestedPayAmount({
      requestedAmountInr,
      remainingInr: remaining,
      maxRemainingInr: maxRemaining,
      minPayAmountInr,
    });
    if ('error' in resolved) {
      throw new BadRequestException(resolved.error);
    }

    const totalDue = resolved.amountInr;
    const isFullPayoff = resolved.isFullPayoff;

    const amountInr = totalDue.toFixed(2);
    const bounceFeeInrStr = bounceFeeInr.toFixed(2);
    const paidAt = new Date();
    const kfsLender = application.details?.kfsLender ?? KFS_LENDER.ZONEX;
    if (kfsLender === KFS_LENDER.ZONEX) {
      return this.initiateRazorpay({
        application,
        loan,
        amountInr,
        totalDue,
        bounceFeeInrStr,
        isFullPayoff,
        paidAt,
      });
    }

    if (!this.easebuzzWire.isPayInitiateSkipped()) {
      const reusable = await findReusableRepayIntent(this.redis, loan.uuid, amountInr);
      if (reusable?.intent.paymentUrl) {
        await replaceLoanPendingTxnids(this.redis, loan.uuid, reusable.txnid);
        this.logger.log(
          `[repay] Reusing open Pay Now loan=${loan.loanNumber} txnid=${reusable.txnid} amount=${amountInr}`,
        );
        return {
          success: true as const,
          applicationUuid: application.uuid,
          loanAccountUuid: loan.uuid,
          loanNumber: loan.loanNumber,
          amountInr,
          bounceFeeInr: bounceFeeInrStr,
          repaymentUuid: null,
          loanStatus: loan.loanStatus.name,
          redirectPath: '/my-account',
          paymentUrl: reusable.intent.paymentUrl,
          vendor: 'easebuzz' as const,
          razorpay: null,
        };
      }
    }

    const txnid = buildPayTxnId(loan.loanNumber);

    let vendor: 'easebuzz' | 'skipped' = 'skipped';
    let vendorRef: string | null = txnid;
    let paymentUrl: string | null = null;

    if (this.easebuzzWire.isPayInitiateSkipped()) {
      this.logger.warn(
        `[repay] EASEBUZZ_PAY_SKIP — ${isFullPayoff ? 'settling' : 'partial'} loan=${loan.loanNumber} amount=${amountInr} ` +
          `remaining=${remaining.toFixed(2)} penal=${bounceFeeInrStr} (${overdueDays}d overdue) without vendor call`,
      );
    } else {
      const payeeName = application.lead.leadDetail?.fullName?.trim();
      const payeeEmail = application.details?.emailId?.trim();
      const payeePhone = application.customer.mobileNumber.replace(/\D/g, '');
      if (!payeeName || !payeeEmail || payeePhone.length < 10) {
        throw new BadRequestException(
          'Borrower name, email, and mobile are required before repayment.',
        );
      }

      try {
        // Amount = principal + interest (+ penal charge when past due), always 2 decimal places.
        // txnid = loan_number + current timestamp (unique per attempt).
        const created = await this.easebuzzWire.initiatePaymentLink({
          txnid,
          amountInr: totalDue,
          productinfo: `${isFullPayoff ? 'Loan repay' : 'Partial repay'} ${loan.loanNumber}`.slice(0, 45),
          firstname: payeeName,
          email: payeeEmail,
          phone: payeePhone.slice(-10),
          surl: '',
          furl: '',
          leadId: application.leadId,
          udf1: loan.uuid,
          udf2: application.uuid,
          udf3: loan.loanNumber,
          udf4: amountInr,
          udf5: bounceFeeInrStr,
        });
        vendor = 'easebuzz';
        vendorRef = created.txnid.slice(0, 50);
        paymentUrl = created.paymentUrl;
        await savePendingRepayIntent(this.redis, created.txnid, {
          loanAccountId: loan.id.toString(),
          loanAccountUuid: loan.uuid,
          applicationUuid: application.uuid,
          loanNumber: loan.loanNumber,
          amountInr,
          bounceFeeInr: bounceFeeInrStr,
          createdAt: new Date().toISOString(),
          paymentUrl: created.paymentUrl,
        });
        await replaceLoanPendingTxnids(this.redis, loan.uuid, created.txnid);
      } catch (error) {
        const message =
          error instanceof Error
            ? truncateError(error.message)
            : 'Repayment payment failed at Easebuzz.';
        await this.recordFailedAttempt({
          loanAccountId: loan.id,
          amountInr,
          uniqueCode: txnid,
          failureMessage: message,
          paidAt,
        });
        this.logger.error(
          `[repay] Failed loan=${loan.loanNumber} amount=${amountInr}: ${message}`,
        );
        throw new BadGatewayException(
          'Payment was unsuccessful. Please try again or contact support. The failure has been recorded on your loan.',
        );
      }

      // Hosted Easebuzz payment URL — customer must complete payment; do not close the loan yet.
      if (paymentUrl) {
        this.logger.log(
          `[repay] Pay initiateLink created loan=${loan.loanNumber} txnid=${txnid} amount=${amountInr} ` +
            `${isFullPayoff ? 'full' : 'partial'} — awaiting customer payment`,
        );
        return {
          success: true as const,
          applicationUuid: application.uuid,
          loanAccountUuid: loan.uuid,
          loanNumber: loan.loanNumber,
          amountInr,
          bounceFeeInr: bounceFeeInrStr,
          repaymentUuid: null,
          loanStatus: loan.loanStatus.name,
          redirectPath: '/my-account',
          paymentUrl,
          vendor,
          razorpay: null,
        };
      }
    }

    const paidAfter = totalPaid + totalDue;
    const adjustedWaiverInr = adjustedWaiverGivenPaymentsInr(
      fullPayableInr,
      bill.negotiableInr,
      paidAfter,
      storedWaiverInr,
    );
    const billAfterAdjust = fullPayableInr - adjustedWaiverInr;
    const remainingAfter = remainingDueInr(billAfterAdjust, paidAfter);
    const closesLoan = shouldCloseLoanAfterPayment(remainingAfter);

    const closeStatusName = closeLoanStatusName(adjustedWaiverInr);
    const closedStatus = closesLoan
      ? (await this.prisma.client.loanStatus.findFirst({
          where: { name: closeStatusName, isActive: true },
          select: { id: true },
        })) ??
        (closeStatusName === LOAN_STATUS.SETTLED
          ? await this.prisma.client.loanStatus.findFirst({
              where: { name: LOAN_STATUS.CLOSED, isActive: true },
              select: { id: true },
            })
          : null)
      : null;
    if (closesLoan && !closedStatus) {
      throw new NotFoundException(`${closeStatusName} loan status is not configured.`);
    }

    const repaymentUuid = randomUUID();

    await this.prisma.client.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: bigint; closed_at: Date | null }>>`
        SELECT id, closed_at
        FROM loan_account
        WHERE id = ${loan.id}
        FOR UPDATE
      `;
      if (!locked[0]) {
        throw new NotFoundException('Loan account not found.');
      }
      if (locked[0].closed_at != null) {
        throw new ConflictException('This loan is already closed.');
      }

      await tx.$executeRaw`
        INSERT INTO loan_repayment (
          uuid,
          loan_account_id,
          amount,
          payment_mode,
          status,
          utr,
          failure_message,
          vendor_ref,
          merchant_txnid,
          paid_at,
          created_at
        ) VALUES (
          ${repaymentUuid},
          ${loan.id},
          ${amountInr},
          ${'UPI'},
          ${LOAN_REPAYMENT_STATUS.SUCCESS},
          ${vendorRef},
          ${null},
          ${txnid},
          ${txnid},
          ${paidAt},
          ${paidAt}
        )
      `;

      // Sync waiver downward when customer pays above the post-waiver minimum.
      await tx.loanAccount.update({
        where: { id: loan.id },
        data: {
          waivedAmount: adjustedWaiverInr.toFixed(2),
          ...(adjustedWaiverInr > 0.009
            ? {}
            : { waivedByUserId: null, waivedAt: null }),
        },
      });

      if (closesLoan && closedStatus) {
        const bookedRepayable = Math.round((principal + due.interestAmount) * 100) / 100;
        await tx.loanAccount.update({
          where: { id: loan.id },
          data: {
            loanStatusId: closedStatus.id,
            closedAt: paidAt,
            interestAmount: due.interestAmount.toFixed(2),
            totalRepaymentAmount: bookedRepayable.toFixed(2),
            waivedAmount: adjustedWaiverInr.toFixed(2),
          },
        });

        const lead = await tx.lead.findUnique({
          where: { id: application.leadId },
          select: { id: true, leadStatus: { select: { name: true } } },
        });
        if (lead?.leadStatus.name === LEAD_STATUS.CONVERTED) {
          const mayReapply = await canDeactivateConvertedLeadForReapply(tx, lead.id);
          if (mayReapply) {
            await this.leads.deactivate(lead.id, tx);
          }
        }
      }
    });

    this.logger.log(
      `[repay] Success loan=${loan.loanNumber} amount=${amountInr} vendor=${vendor} ` +
        `repayment=${repaymentUuid} ${closesLoan ? 'closed' : 'partial'}`,
    );

    if (closesLoan) {
      this.nocLetter.scheduleIssueIfNeeded(loan.id);
    }

    return {
      success: true as const,
      applicationUuid: application.uuid,
      loanAccountUuid: loan.uuid,
      loanNumber: loan.loanNumber,
      amountInr,
      bounceFeeInr: bounceFeeInrStr,
      repaymentUuid,
      loanStatus: closesLoan ? closeStatusName : loan.loanStatus.name,
      redirectPath: '/my-account',
      paymentUrl: null,
      vendor,
      razorpay: null,
    };
  }

  private async initiateRazorpay(input: {
    application: {
      uuid: string;
      leadId: bigint;
      details: { emailId: string | null } | null;
      lead: { leadDetail: { fullName: string | null } | null };
      customer: { mobileNumber: string };
    };
    loan: {
      id: bigint;
      uuid: string;
      loanNumber: string;
      loanStatus: { name: string };
    };
    amountInr: string;
    totalDue: number;
    bounceFeeInrStr: string;
    isFullPayoff: boolean;
    paidAt: Date;
  }) {
    const { application, loan, amountInr, bounceFeeInrStr, isFullPayoff, paidAt } = input;
    const payeeName = application.lead.leadDetail?.fullName?.trim() ?? '';
    const payeeEmail = application.details?.emailId?.trim() ?? '';
    const payeePhone = application.customer.mobileNumber.replace(/\D/g, '').slice(-10);
    if (!payeeName || !payeeEmail || payeePhone.length < 10) {
      throw new BadRequestException('Borrower name, email, and mobile are required before repayment.');
    }
    if (!this.razorpay.keyId()) {
      throw new ServiceUnavailableException('Razorpay is not configured.');
    }

    const description = `${isFullPayoff ? 'Loan repay' : 'Partial repay'} ${loan.loanNumber}`.slice(0, 255);
    const prefill = { name: payeeName.slice(0, 255), email: payeeEmail.slice(0, 255), contact: payeePhone };
    const checkoutName = ZONEX_LENDER_PROFILE.brandName;
    const base = {
      success: true as const,
      applicationUuid: application.uuid,
      loanAccountUuid: loan.uuid,
      loanNumber: loan.loanNumber,
      amountInr,
      bounceFeeInr: bounceFeeInrStr,
      redirectPath: '/my-account',
      paymentUrl: null,
      vendor: 'razorpay' as const,
    };

    const reusable = await findReusableRazorpayIntent(this.redis, loan.uuid, amountInr);
    if (reusable) {
      let reconciled: Awaited<ReturnType<RazorpayRepaymentService['reconcileOrder']>> | null = null;
      try {
        reconciled = await this.razorpayRepayment.reconcileOrder(reusable.txnid, loan.uuid);
      } catch (error) {
        this.logger.warn(
          `[repay] Could not refresh Razorpay order ${reusable.txnid}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      if (reconciled?.outcome === 'settled' || reconciled?.outcome === 'already_settled') {
        return {
          ...base,
          repaymentUuid: reconciled.repaymentUuid,
          loanStatus: loan.loanStatus.name,
          loanClosed: reconciled.loanClosed,
          razorpay: null,
        };
      }
      const amountPaise = reusable.intent.amountPaise ?? inrToPaise(input.totalDue);
      this.logger.log(
        `[repay] Reusing Razorpay order loan=${loan.loanNumber} order=${reusable.txnid} amount=${amountInr}`,
      );
      return {
        ...base,
        repaymentUuid: null,
        loanStatus: loan.loanStatus.name,
        razorpay: {
          keyId: this.razorpay.keyId(),
          orderId: reusable.txnid,
          amountPaise,
          currency: 'INR' as const,
          name: checkoutName,
          description: reusable.intent.description || description,
          prefill,
        },
      };
    }

    const amountPaise = inrToPaise(input.totalDue);
    const txnid = buildPayTxnId(loan.loanNumber);
    try {
      const order = await this.razorpay.createOrder({
        amountPaise,
        receipt: txnid,
        leadId: application.leadId,
        notes: {
          loan_uuid: loan.uuid,
          application_uuid: application.uuid,
          loan_number: loan.loanNumber,
          amount_inr: amountInr,
          bounce_fee_inr: bounceFeeInrStr,
          txnid,
        },
      });
      await savePendingRepayIntent(this.redis, order.id, {
        loanAccountId: loan.id.toString(),
        loanAccountUuid: loan.uuid,
        applicationUuid: application.uuid,
        loanNumber: loan.loanNumber,
        amountInr,
        bounceFeeInr: bounceFeeInrStr,
        createdAt: new Date().toISOString(),
        vendor: 'razorpay',
        razorpayOrderId: order.id,
        amountPaise: order.amountPaise,
        description,
      });
      await replaceLoanPendingTxnids(this.redis, loan.uuid, order.id);
      this.logger.log(
        `[repay] Razorpay order created loan=${loan.loanNumber} order=${order.id} amount=${amountInr} ` +
          `${isFullPayoff ? 'full' : 'partial'}`,
      );
      return {
        ...base,
        repaymentUuid: null,
        loanStatus: loan.loanStatus.name,
        razorpay: {
          keyId: this.razorpay.keyId(),
          orderId: order.id,
          amountPaise: order.amountPaise,
          currency: 'INR' as const,
          name: checkoutName,
          description,
          prefill,
        },
      };
    } catch (error) {
      const message = error instanceof Error ? truncateError(error.message) : 'Repayment payment failed at Razorpay.';
      await this.recordFailedAttempt({
        loanAccountId: loan.id,
        amountInr,
        uniqueCode: txnid,
        failureMessage: message,
        paidAt,
      });
      this.logger.error(`[repay] Razorpay order failed loan=${loan.loanNumber} amount=${amountInr}: ${message}`);
      if (error instanceof HttpException) throw error;
      throw new BadGatewayException(
        'Payment was unsuccessful. Please try again or contact support. The failure has been recorded on your loan.',
      );
    }
  }

  private async recordFailedAttempt(input: {
    loanAccountId: bigint;
    amountInr: string;
    uniqueCode: string;
    failureMessage: string;
    paidAt: Date;
  }): Promise<void> {
    try {
      await this.prisma.client.$executeRaw`
        INSERT INTO loan_repayment (
          uuid,
          loan_account_id,
          amount,
          payment_mode,
          status,
          utr,
          failure_message,
          vendor_ref,
          merchant_txnid,
          paid_at,
          created_at
        ) VALUES (
          ${randomUUID()},
          ${input.loanAccountId},
          ${input.amountInr},
          ${'UPI'},
          ${LOAN_REPAYMENT_STATUS.FAILED},
          ${null},
          ${input.failureMessage},
          ${input.uniqueCode},
          ${input.uniqueCode},
          ${input.paidAt},
          ${input.paidAt}
        )
      `;
    } catch (error) {
      this.logger.warn(
        `[repay] Could not persist FAILED repayment attempt: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private async releaseLock(lockKey: string, lockToken: string): Promise<void> {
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
        `[repay] Failed to release lock ${lockKey}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
