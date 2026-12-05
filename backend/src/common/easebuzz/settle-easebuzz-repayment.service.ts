import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { LOAN_REPAYMENT_STATUS } from '../constants/loan-repayment.constants';
import { closeLoanStatusName, isClosedLoanStatus, LOAN_STATUS } from '../constants/loan.constants';
import { LEAD_STATUS } from '../constants/lead.constants';
import { BounceChargeTierResolverService } from '../loan/bounce-charge-tier.resolver';
import { isRepaymentPastDue, overdueDaysFromMaturity } from '../loan/bounce-charge.util';
import { canDeactivateConvertedLeadForReapply } from '../loan/customer-open-loan.util';
import {
  computeAmountDueNowInr,
  computeTenureDays,
  decimalToNumber,
  type DecimalLike,
} from '../loan/loan-calculation.util';
import {
  adjustedWaiverGivenPaymentsInr,
  billDueNowAfterWaiverInr,
  waivedAmountFromLoan,
} from '../loan/loan-charge-waiver.util';
import {
  remainingDueInr,
  roundInr2,
  shouldCloseLoanAfterPayment,
  sumSuccessfulRepaymentsInr,
} from '../loan/loan-repayment-outstanding.util';
import { loadRepayCoolingPeriodDays } from '../loan/repay-cooling-period.util';
import { NocLetterService } from '../noc/noc-letter.service';
import { RedisService } from '../redis/redis.service';
import { PrismaService } from '../../prisma/prisma.service';
import { coerceRepaymentPaymentMode } from '../razorpay/razorpay-signature.util';
import {
  clearPendingRepayIntent,
  forgetLoanRepayTxnid,
} from './repay-intent.util';

const SETTLE_LOCK_TTL_SEC = 120;

export type SettleEasebuzzLoanRef = {
  id: bigint;
  uuid: string;
  loanNumber: string;
  principalAmount: DecimalLike;
  interestRate: DecimalLike;
  disbursedAt: Date;
  loanMaturityDate: Date;
  application: { uuid: string; leadId: bigint };
};

export type SettleEasebuzzPaymentResult = {
  alreadySettled: boolean;
  closedLoan: boolean;
  remainingAfterInr: number;
  repaymentStatus: 'SUCCESS' | 'PARTIAL';
  repaymentUuid: string | null;
};

@Injectable()
export class SettleEasebuzzRepaymentService {
  private readonly logger = new Logger(SettleEasebuzzRepaymentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly bounceChargeTiers: BounceChargeTierResolverService,
    private readonly nocLetter: NocLetterService,
  ) {}

  async findSuccessByVendorRef(txnid: string): Promise<boolean> {
    const rows = await this.prisma.client.$queryRaw<Array<{ id: bigint }>>`
      SELECT id FROM loan_repayment
      WHERE vendor_ref = ${txnid.slice(0, 50)}
        AND status IN (${LOAN_REPAYMENT_STATUS.SUCCESS}, ${LOAN_REPAYMENT_STATUS.PARTIAL})
      LIMIT 1
    `;
    return Boolean(rows[0]);
  }

  /**
   * Record a confirmed Easebuzz payment and close the loan when remaining is zero.
   * Idempotent on vendor_ref. Same lock + FOR UPDATE path as the surl/furl callback.
   */
  async settleSuccessfulPayment(input: {
    loan: SettleEasebuzzLoanRef;
    txnid: string;
    /** Unique Easebuzz payment id (`easepayid` when present). Defaults to txnid. */
    vendorRef?: string;
    amountInr: string;
    bankRef: string;
    paidAt?: Date;
    /** Gateway-reported transaction time (`addedon`). */
    gatewayTxnAt?: Date | null;
    /** Stored on `loan_repayment.payment_mode`. Defaults to UPI (Easebuzz Pay Now). */
    paymentMode?: string | null;
  }): Promise<SettleEasebuzzPaymentResult> {
    const txnid = input.txnid.trim().slice(0, 50);
    const vendorRef = (input.vendorRef?.trim() || txnid).slice(0, 50);
    const amountInr = input.amountInr.trim();
    const paymentMode = coerceRepaymentPaymentMode(input.paymentMode);
    const paidThis = Number.parseFloat(amountInr);
    if (!txnid || !vendorRef || !Number.isFinite(paidThis) || paidThis <= 0) {
      throw new Error('invalid_settle_amount');
    }

    if (await this.findSuccessByVendorRef(vendorRef)) {
      await this.clearIntent(input.loan.uuid, txnid);
      // Already settled — still try NOC if the loan is closed and letter was never sent.
      this.nocLetter.scheduleIssueIfNeeded(input.loan.id);
      return {
        alreadySettled: true,
        closedLoan: false,
        remainingAfterInr: 0,
        repaymentStatus: LOAN_REPAYMENT_STATUS.SUCCESS,
        repaymentUuid: null,
      };
    }

    const principal = decimalToNumber(input.loan.principalAmount);
    const dailyRate = decimalToNumber(input.loan.interestRate);
    const coolingPeriodDays = await loadRepayCoolingPeriodDays(this.prisma.client);

    const loanStatus = await this.prisma.client.loanAccount.findUnique({
      where: { id: input.loan.id },
      select: { loanStatus: { select: { name: true } }, closedAt: true, waivedAmount: true },
    });
    if (loanStatus?.closedAt != null || isClosedLoanStatus(loanStatus?.loanStatus.name)) {
      await this.clearIntent(input.loan.uuid, txnid);
      this.nocLetter.scheduleIssueIfNeeded(input.loan.id);
      return {
        alreadySettled: true,
        closedLoan: true,
        remainingAfterInr: 0,
        repaymentStatus: LOAN_REPAYMENT_STATUS.SUCCESS,
        repaymentUuid: null,
      };
    }

    const pastDue =
      loanStatus?.loanStatus.name === LOAN_STATUS.OVERDUE ||
      isRepaymentPastDue(input.loan.loanMaturityDate);
    const overdueDays = pastDue
      ? Math.max(overdueDaysFromMaturity(input.loan.loanMaturityDate), 1)
      : 0;
    const due =
      principal != null && dailyRate != null
        ? computeAmountDueNowInr(principal, dailyRate, input.loan.disbursedAt, {
            coolingPeriodDays,
            tenureDays: computeTenureDays(input.loan.disbursedAt, input.loan.loanMaturityDate),
            overdueDays,
          })
        : null;
    const bounceFeeInr =
      principal != null
        ? await this.bounceChargeTiers.resolveChargeForAmount(principal, overdueDays)
        : 0;
    const storedWaiverInr = waivedAmountFromLoan(loanStatus?.waivedAmount);
    const bill =
      due != null
        ? billDueNowAfterWaiverInr({
            amountDueBeforePenal: due.amountDue,
            penalInr: bounceFeeInr,
            overdueInterestInr: due.overdueInterestAmount,
            waivedAmountInr: storedWaiverInr,
          })
        : null;
    const fullPayableInr = bill?.fullPayableInr ?? paidThis;
    const negotiableInr = bill?.negotiableInr ?? 0;
    // Hard cap: never settle more than full payable − already paid (gateway may overshoot).
    // Close status is resolved inside the transaction after waiver is adjusted to payments.

    const lockKey = `customer:repay-settle:${vendorRef}`;
    const lockToken = randomUUID();
    const acquired = await this.redis.client.set(
      lockKey,
      lockToken,
      'EX',
      SETTLE_LOCK_TTL_SEC,
      'NX',
    );
    if (acquired !== 'OK') {
      await new Promise((r) => setTimeout(r, 800));
      if (await this.findSuccessByVendorRef(vendorRef)) {
        await this.clearIntent(input.loan.uuid, txnid);
        return {
          alreadySettled: true,
          closedLoan: false,
          remainingAfterInr: 0,
          repaymentStatus: LOAN_REPAYMENT_STATUS.SUCCESS,
          repaymentUuid: null,
        };
      }
      throw new Error('settle_in_progress');
    }

    const repaymentUuid = randomUUID();
    const paidAt = input.paidAt ?? new Date();
    let closedLoan = false;
    let remainingAfterInr = 0;
    let repaymentStatus: 'SUCCESS' | 'PARTIAL' = LOAN_REPAYMENT_STATUS.SUCCESS;

    try {
      if (await this.findSuccessByVendorRef(vendorRef)) {
        await this.clearIntent(input.loan.uuid, txnid);
        return {
          alreadySettled: true,
          closedLoan: false,
          remainingAfterInr: 0,
          repaymentStatus: LOAN_REPAYMENT_STATUS.SUCCESS,
          repaymentUuid: null,
        };
      }

      await this.prisma.client.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<Array<{ id: bigint; closed_at: Date | null }>>`
          SELECT id, closed_at
          FROM loan_account
          WHERE id = ${input.loan.id}
          FOR UPDATE
        `;
        if (!locked[0]) {
          throw new Error('loan_missing');
        }
        if (locked[0].closed_at != null) {
          closedLoan = true;
          remainingAfterInr = 0;
          repaymentStatus = LOAN_REPAYMENT_STATUS.SUCCESS;
          return;
        }

        const existing = await tx.$queryRaw<Array<{ id: bigint }>>`
          SELECT id FROM loan_repayment
          WHERE vendor_ref = ${vendorRef}
            AND status IN (${LOAN_REPAYMENT_STATUS.SUCCESS}, ${LOAN_REPAYMENT_STATUS.PARTIAL})
          LIMIT 1
        `;
        if (existing[0]) {
          return;
        }

        const paidBefore = await sumSuccessfulRepaymentsInr(tx, input.loan.id);
        const maxAcceptable = Math.max(0, roundInr2(fullPayableInr - paidBefore));
        let settleAmount = paidThis;
        if (settleAmount > maxAcceptable + 0.009) {
          this.logger.warn(
            `[repay-settle] clamping amount loan=${input.loan.loanNumber} paid=${settleAmount} max=${maxAcceptable}`,
          );
          settleAmount = maxAcceptable;
        }
        if (!(settleAmount > 0)) {
          throw new Error('invalid_settle_amount');
        }
        const settleAmountInr = settleAmount.toFixed(2);
        const paidAfter = roundInr2(paidBefore + settleAmount);
        const adjustedWaiverInr = adjustedWaiverGivenPaymentsInr(
          fullPayableInr,
          negotiableInr,
          paidAfter,
          storedWaiverInr,
        );
        const billAfterAdjust = roundInr2(fullPayableInr - adjustedWaiverInr);
        remainingAfterInr = remainingDueInr(billAfterAdjust, paidAfter);
        const closesLoan = shouldCloseLoanAfterPayment(remainingAfterInr);
        repaymentStatus = closesLoan
          ? LOAN_REPAYMENT_STATUS.SUCCESS
          : LOAN_REPAYMENT_STATUS.PARTIAL;

        const closeStatusName = closeLoanStatusName(adjustedWaiverInr);
        const closedStatus =
          closesLoan
            ? (await tx.loanStatus.findFirst({
                where: { name: closeStatusName, isActive: true },
                select: { id: true },
              })) ??
              (closeStatusName === LOAN_STATUS.SETTLED
                ? await tx.loanStatus.findFirst({
                    where: { name: LOAN_STATUS.CLOSED, isActive: true },
                    select: { id: true },
                  })
                : null)
            : null;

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
            gateway_txn_at,
            paid_at,
            created_at
          ) VALUES (
            ${repaymentUuid},
            ${input.loan.id},
            ${settleAmountInr},
            ${paymentMode},
            ${repaymentStatus},
            ${input.bankRef.trim().slice(0, 50)},
            ${null},
            ${vendorRef},
            ${txnid},
            ${input.gatewayTxnAt ?? null},
            ${paidAt},
            ${new Date()}
          )
        `;

        await tx.loanAccount.update({
          where: { id: input.loan.id },
          data: {
            waivedAmount: adjustedWaiverInr.toFixed(2),
            ...(adjustedWaiverInr > 0.009
              ? {}
              : { waivedByUserId: null, waivedAt: null }),
          },
        });

        if (closesLoan && !closedStatus) {
          this.logger.error('[repay-settle] CLOSED loan status missing');
          throw new Error('status_missing');
        }

        if (closesLoan && closedStatus) {
          const bookedInterest = due?.interestAmount;
          const bookedRepayable =
            principal != null && bookedInterest != null
              ? Math.round((principal + bookedInterest) * 100) / 100
              : null;
          await tx.loanAccount.update({
            where: { id: input.loan.id },
            data: {
              loanStatusId: closedStatus.id,
              closedAt: paidAt,
              waivedAmount: adjustedWaiverInr.toFixed(2),
              ...(bookedInterest != null ? { interestAmount: bookedInterest.toFixed(2) } : {}),
              ...(bookedRepayable != null
                ? { totalRepaymentAmount: bookedRepayable.toFixed(2) }
                : {}),
            },
          });
        }

        if (closesLoan) {
          closedLoan = true;
          remainingAfterInr = 0;

          const lead = await tx.lead.findUnique({
            where: { id: input.loan.application.leadId },
            select: { id: true, leadStatus: { select: { name: true } } },
          });
          if (lead?.leadStatus.name === LEAD_STATUS.CONVERTED) {
            const mayReapply = await canDeactivateConvertedLeadForReapply(tx, lead.id);
            if (mayReapply) {
              await tx.lead.update({
                where: { id: lead.id },
                data: { isActive: false },
              });
            }
          }
        }
      });
    } finally {
      await this.releaseLock(lockKey, lockToken);
    }

    await this.clearIntent(input.loan.uuid, txnid);
    if (closedLoan) {
      this.nocLetter.scheduleIssueIfNeeded(input.loan.id);
    }
    this.logger.log(
      `[repay-settle] ${repaymentStatus} loan=${input.loan.loanNumber} txnid=${txnid} ` +
        `vendorRef=${vendorRef} repayment=${repaymentUuid} closed=${closedLoan} remaining=${remainingAfterInr}`,
    );
    return {
      alreadySettled: false,
      closedLoan,
      remainingAfterInr,
      repaymentStatus,
      repaymentUuid,
    };
  }

  /**
   * Persist a Razorpay `failed` payment so LOS shows the attempt. Idempotent on `vendor_ref`.
   * Does not change the loan status. `paidAt` is the gateway payment time.
   */
  async recordFailedPayment(input: {
    loanAccountId: bigint;
    loanAccountUuid: string;
    txnid: string;
    vendorRef: string;
    amountInr: string;
    failureMessage: string;
    paidAt: Date;
    paymentMode?: string | null;
  }): Promise<boolean> {
    const txnid = input.txnid.trim().slice(0, 50);
    const vendorRef = input.vendorRef.trim().slice(0, 50);
    if (!txnid || !vendorRef) return false;
    if (await this.findSuccessByVendorRef(vendorRef)) return false;

    const existing = await this.prisma.client.$queryRaw<Array<{ id: bigint }>>`
      SELECT id FROM loan_repayment
      WHERE vendor_ref = ${vendorRef}
      LIMIT 1
    `;
    if (existing[0]) return false;

    const parsed = Number.parseFloat(input.amountInr);
    const amountInr = Number.isFinite(parsed) && parsed > 0 ? parsed.toFixed(2) : '0.00';
    const paymentMode = coerceRepaymentPaymentMode(input.paymentMode);
    const failureMessage = input.failureMessage.trim().slice(0, 500) || 'Payment failed at Razorpay.';
    const paidAt = input.paidAt;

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
        gateway_txn_at,
        paid_at,
        created_at
      ) VALUES (
        ${randomUUID()},
        ${input.loanAccountId},
        ${amountInr},
        ${paymentMode},
        ${LOAN_REPAYMENT_STATUS.FAILED},
        ${null},
        ${failureMessage},
        ${vendorRef},
        ${txnid},
        ${paidAt},
        ${paidAt},
        ${new Date()}
      )
    `;
    await this.clearIntent(input.loanAccountUuid, txnid);
    this.logger.log(
      `[repay-settle] FAILED loanAccount=${input.loanAccountId} txnid=${txnid} vendorRef=${vendorRef}`,
    );
    return true;
  }

  private async clearIntent(loanAccountUuid: string, txnid: string): Promise<void> {
    await clearPendingRepayIntent(this.redis, txnid);
    await forgetLoanRepayTxnid(this.redis, loanAccountUuid, txnid);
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
        `[repay-settle] Failed to release lock ${lockKey}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
