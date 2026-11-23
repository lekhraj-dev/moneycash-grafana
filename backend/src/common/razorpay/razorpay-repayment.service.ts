import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { Payments } from 'razorpay/dist/types/payments';
import {
  amountsMatchInr,
  clearPendingRepayIntent,
  forgetLoanRepayTxnid,
  loadPendingRepayIntent,
  type PendingRepayIntent,
} from '../easebuzz/repay-intent.util';
import {
  SettleEasebuzzRepaymentService,
  type SettleEasebuzzLoanRef,
} from '../easebuzz/settle-easebuzz-repayment.service';
import { RedisService } from '../redis/redis.service';
import { PrismaService } from '../../prisma/prisma.service';
import { RazorpayCollectionService, razorpayNotes } from './razorpay-collection.service';
import { paymentModeFromRazorpayMethod } from './razorpay-signature.util';

export type RazorpaySettleOutcome = {
  outcome: 'settled' | 'already_settled' | 'pending' | 'not_paid' | 'mismatch' | 'ignored' | 'failed';
  loanClosed: boolean;
  amountInr: string | null;
  repaymentUuid: string | null;
  status: string | null;
  message: string | null;
  paymentId: string | null;
};

function amountPaiseOf(amount: number | string | undefined): number | null {
  if (typeof amount === 'number' && Number.isFinite(amount)) return Math.round(amount);
  if (typeof amount === 'string' && amount.trim()) {
    const parsed = Number.parseInt(amount, 10);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function paiseToInr(paise: number): string {
  return (paise / 100).toFixed(2);
}

function bankRefOf(payment: Payments.RazorpayPayment): string {
  const data = payment.acquirer_data;
  return (data?.rrn || data?.upi_transaction_id || data?.bank_transaction_id || data?.auth_code || payment.id)
    .trim()
    .slice(0, 50);
}

function paidAtOf(payment: Payments.RazorpayPayment): Date {
  const seconds = payment.created_at;
  if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0) {
    return new Date(seconds * 1000);
  }
  return new Date();
}

@Injectable()
export class RazorpayRepaymentService {
  private readonly logger = new Logger(RazorpayRepaymentService.name);

  constructor(
    private readonly razorpay: RazorpayCollectionService,
    private readonly settleRepayment: SettleEasebuzzRepaymentService,
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  /**
   * Browser handler: signature must match, the order must be this customer's open intent,
   * and the fetched payment must be captured for the same amount.
   */
  async confirmCheckout(input: {
    orderId: string;
    paymentId: string;
    signature: string;
    applicationUuid: string;
  }): Promise<RazorpaySettleOutcome> {
    const orderId = input.orderId.trim();
    const paymentId = input.paymentId.trim();
    const signature = input.signature.trim();
    if (!orderId || !paymentId || !signature) {
      throw new BadRequestException('Payment verification is missing order, payment, or signature.');
    }
    if (!this.razorpay.checkoutSignatureMatches(orderId, paymentId, signature)) {
      throw new BadRequestException('Payment signature does not match.');
    }

    const fetched = await this.razorpay.fetchPayment(paymentId);
    if (fetched.order_id !== orderId) {
      throw new BadRequestException('Payment does not belong to this order.');
    }
    const intent = await loadPendingRepayIntent(this.redis, orderId);
    if (!intent || intent.applicationUuid !== input.applicationUuid.trim()) {
      throw new BadRequestException('Payment session was not found for this loan.');
    }
    const payment = await this.ensureCaptured(fetched);
    if (payment.status === 'failed') {
      const recorded = await this.recordGatewayFailure(payment, {
        intent,
        expectedLoanUuid: intent.loanAccountUuid,
      });
      return this.unpaid(payment, recorded);
    }
    if (payment.status !== 'captured') {
      return this.unpaid(payment);
    }
    return this.settleCaptured(payment, { intent, expectedLoanUuid: intent.loanAccountUuid });
  }

  /** Server notify (`payment.captured`, `payment.authorized`, `payment.failed`). */
  async settleWebhookPayment(payment: Payments.RazorpayPayment): Promise<RazorpaySettleOutcome> {
    if (payment.status === 'failed') {
      const recorded = await this.recordGatewayFailure(payment, { allowNotesFallback: true });
      return this.unpaid(payment, recorded);
    }
    const captured = await this.ensureCaptured(payment);
    if (captured.status === 'failed') {
      const recorded = await this.recordGatewayFailure(captured, { allowNotesFallback: true });
      return this.unpaid(captured, recorded);
    }
    if (captured.status !== 'captured') return this.unpaid(captured);
    const intent = captured.order_id ? await loadPendingRepayIntent(this.redis, captured.order_id) : null;
    return this.settleCaptured(captured, { intent, allowNotesFallback: true });
  }

  /** Refresh / LOS sync: look up payments for an order and settle a captured one. */
  async reconcileOrder(orderId: string, expectedLoanUuid: string): Promise<RazorpaySettleOutcome> {
    let payments: Payments.RazorpayPayment[];
    try {
      payments = await this.razorpay.fetchOrderPayments(orderId);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not retrieve Razorpay payment.';
      return {
        outcome: 'failed',
        loanClosed: false,
        amountInr: null,
        repaymentUuid: null,
        status: null,
        message,
        paymentId: null,
      };
    }

    if (payments.length === 0) {
      return {
        outcome: 'pending',
        loanClosed: false,
        amountInr: null,
        repaymentUuid: null,
        status: 'created',
        message: 'Razorpay order has no payment yet.',
        paymentId: null,
      };
    }

    const ordered = [...payments].sort((a, b) => (a.created_at ?? 0) - (b.created_at ?? 0));
    const intent = await loadPendingRepayIntent(this.redis, orderId);
    const settled: RazorpaySettleOutcome[] = [];
    let stillPending: Payments.RazorpayPayment | null = null;
    let recordedFailure = false;

    for (const row of ordered) {
      if (row.status !== 'captured' && row.status !== 'authorized') continue;
      const payment = await this.ensureCaptured(row);
      if (payment.status !== 'captured') {
        if (payment.status === 'failed') {
          recordedFailure =
            (await this.recordGatewayFailure(payment, {
              intent,
              expectedLoanUuid,
              allowNotesFallback: true,
            })) || recordedFailure;
        } else {
          stillPending = payment;
        }
        continue;
      }
      const result = await this.settleCaptured(payment, {
        intent,
        expectedLoanUuid,
        allowNotesFallback: true,
      });
      settled.push(result);
      if (result.loanClosed) return result;
    }

    const posted = [...settled].reverse().find(
      (row) => row.outcome === 'settled' || row.outcome === 'already_settled',
    );
    if (posted) return posted;

    for (const row of ordered) {
      if (row.status !== 'failed') continue;
      recordedFailure =
        (await this.recordGatewayFailure(row, { intent, expectedLoanUuid, allowNotesFallback: true })) ||
        recordedFailure;
    }

    if (stillPending) return this.unpaid(stillPending);
    const mismatched = [...settled].reverse().find(
      (row) => row.outcome === 'mismatch' || row.outcome === 'ignored',
    );
    if (mismatched) return mismatched;
    const failed = [...ordered].reverse().find((row) => row.status === 'failed');
    if (failed) return this.unpaid(failed, recordedFailure);
    return this.unpaid(ordered[ordered.length - 1] ?? null);
  }

  private unpaid(payment: Payments.RazorpayPayment | null, recordedFailure = false): RazorpaySettleOutcome {
    const status = payment?.status ?? null;
    const pending = status === 'created' || status === 'authorized';
    const failed = status === 'failed';
    return {
      outcome: pending ? 'pending' : 'not_paid',
      loanClosed: false,
      amountInr: null,
      repaymentUuid: null,
      status,
      message: pending
        ? 'Payment is still pending at Razorpay.'
        : failed
          ? recordedFailure
            ? 'Payment failed at Razorpay and was recorded on the loan.'
            : 'Razorpay reports this payment as failed.'
          : 'Razorpay does not report a captured payment.',
      paymentId: payment?.id ?? null,
    };
  }

  /** Write a FAILED loan_repayment for a Razorpay `failed` payment, dated when Razorpay created it. */
  private async recordGatewayFailure(
    payment: Payments.RazorpayPayment,
    options: {
      intent?: PendingRepayIntent | null;
      expectedLoanUuid?: string;
      allowNotesFallback?: boolean;
    },
  ): Promise<boolean> {
    if (payment.status !== 'failed') return false;
    const orderId = payment.order_id?.trim() || '';
    const intent =
      options.intent ?? (orderId ? await loadPendingRepayIntent(this.redis, orderId) : null);
    const notes = razorpayNotes(payment.notes);
    let loanUuid = intent?.loanAccountUuid || (options.allowNotesFallback ? notes.loan_uuid : '') || '';
    if (!loanUuid) loanUuid = options.expectedLoanUuid ?? '';
    if (!loanUuid) return false;
    if (options.expectedLoanUuid && options.expectedLoanUuid !== loanUuid) return false;

    const loan = await this.loadLoan(loanUuid);
    if (!loan) return false;
    const amountPaise = amountPaiseOf(payment.amount);
    const amountInr =
      amountPaise != null
        ? paiseToInr(amountPaise)
        : intent?.amountInr || notes.amount_inr || '0.00';
    const description = [payment.error_description, payment.error_reason]
      .map((part) => (typeof part === 'string' ? part.trim() : ''))
      .filter(Boolean)
      .join(' — ');
    const wrote = await this.settleRepayment.recordFailedPayment({
      loanAccountId: loan.id,
      loanAccountUuid: loan.uuid,
      txnid: orderId || payment.id,
      vendorRef: payment.id,
      amountInr,
      failureMessage: description || 'Payment failed at Razorpay.',
      paidAt: paidAtOf(payment),
      paymentMode: paymentModeFromRazorpayMethod(payment.method),
    });
    if (orderId) {
      await clearPendingRepayIntent(this.redis, orderId);
      await forgetLoanRepayTxnid(this.redis, loan.uuid, orderId);
    }
    return wrote;
  }

  private async ensureCaptured(payment: Payments.RazorpayPayment): Promise<Payments.RazorpayPayment> {
    if (payment.status !== 'authorized') return payment;
    const amountPaise = amountPaiseOf(payment.amount);
    if (amountPaise == null || amountPaise < 100) return payment;
    try {
      return await this.razorpay.capturePayment(payment.id, amountPaise, payment.currency || 'INR');
    } catch (error) {
      this.logger.warn(
        `[razorpay] Capture failed payment=${payment.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return payment;
    }
  }

  private async settleCaptured(
    payment: Payments.RazorpayPayment,
    options: {
      intent: PendingRepayIntent | null;
      expectedLoanUuid?: string;
      allowNotesFallback?: boolean;
    },
  ): Promise<RazorpaySettleOutcome> {
    const orderId = payment.order_id?.trim() || '';
    const amountPaise = amountPaiseOf(payment.amount);
    if (!orderId || amountPaise == null || amountPaise < 100) {
      return {
        outcome: 'ignored',
        loanClosed: false,
        amountInr: null,
        repaymentUuid: null,
        status: payment.status,
        message: 'Razorpay payment is missing an order or amount.',
        paymentId: payment.id,
      };
    }

    const amountInr = paiseToInr(amountPaise);
    const notes = razorpayNotes(payment.notes);
    const intent = options.intent;
    if (intent && !amountsMatchInr(amountInr, intent.amountInr)) {
      this.logger.warn(
        `[razorpay] Amount mismatch order=${orderId} payment=${amountInr} intent=${intent.amountInr}`,
      );
      return {
        outcome: 'mismatch',
        loanClosed: false,
        amountInr,
        repaymentUuid: null,
        status: payment.status,
        message: 'Payment amount does not match the initiated order.',
        paymentId: payment.id,
      };
    }

    let loanUuid = intent?.loanAccountUuid ?? '';
    if (!loanUuid && options.allowNotesFallback) {
      const notedAmount = notes.amount_inr;
      if (!notes.loan_uuid || !notedAmount || !amountsMatchInr(amountInr, notedAmount)) {
        return {
          outcome: 'ignored',
          loanClosed: false,
          amountInr,
          repaymentUuid: null,
          status: payment.status,
          message: 'No repayment intent for this Razorpay order.',
          paymentId: payment.id,
        };
      }
      loanUuid = notes.loan_uuid;
    }
    if (!loanUuid) {
      throw new BadRequestException('Payment session was not found for this loan.');
    }
    if (options.expectedLoanUuid && options.expectedLoanUuid !== loanUuid) {
      return {
        outcome: 'mismatch',
        loanClosed: false,
        amountInr,
        repaymentUuid: null,
        status: payment.status,
        message: 'Payment belongs to a different loan.',
        paymentId: payment.id,
      };
    }

    if (await this.settleRepayment.findSuccessByVendorRef(payment.id)) {
      const existing = await this.prisma.client.loanAccount.findUnique({
        where: { uuid: loanUuid },
        select: { closedAt: true },
      });
      return {
        outcome: 'already_settled',
        loanClosed: existing?.closedAt != null,
        amountInr,
        repaymentUuid: null,
        status: payment.status,
        message: 'Already recorded',
        paymentId: payment.id,
      };
    }

    const loan = await this.loadLoan(loanUuid);
    if (!loan) throw new NotFoundException('Loan account not found.');

    const paidAt = paidAtOf(payment);
    const result = await this.settleRepayment.settleSuccessfulPayment({
      loan,
      txnid: orderId,
      vendorRef: payment.id,
      amountInr,
      bankRef: bankRefOf(payment),
      paidAt,
      gatewayTxnAt: paidAt,
      paymentMode: paymentModeFromRazorpayMethod(payment.method),
    });

    this.logger.log(
      `[razorpay] Settled order=${orderId} payment=${payment.id} amount=${amountInr} ` +
        `${result.closedLoan ? 'closed' : result.repaymentStatus}`,
    );

    return {
      outcome: result.alreadySettled ? 'already_settled' : 'settled',
      loanClosed: result.closedLoan,
      amountInr,
      repaymentUuid: result.repaymentUuid,
      status: payment.status,
      message: null,
      paymentId: payment.id,
    };
  }

  private async loadLoan(loanUuid: string): Promise<SettleEasebuzzLoanRef | null> {
    const loan = await this.prisma.client.loanAccount.findUnique({
      where: { uuid: loanUuid },
      select: {
        id: true,
        uuid: true,
        loanNumber: true,
        principalAmount: true,
        interestRate: true,
        disbursedAt: true,
        loanMaturityDate: true,
        application: { select: { uuid: true, leadId: true } },
      },
    });
    if (!loan?.application) return null;
    return loan;
  }
}
