import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { COLLECTED_REPAYMENT_STATUSES, LOAN_REPAYMENT_STATUS } from '../../../common/constants/loan-repayment.constants';
import { isClosedLoanStatus } from '../../../common/constants/loan.constants';
import { parseEasebuzzAddedOn } from '../../../common/easebuzz/easebuzz-repay-binding.util';
import { EasebuzzWireService } from '../../../common/easebuzz/easebuzz-wire.service';
import {
  amountsMatchInr,
  clearPendingRepayIntent,
  forgetLoanRepayTxnid,
  keepLatestPendingLoanTxnid,
  listLoanRepayTxnids,
  loadPendingRepayIntent,
} from '../../../common/easebuzz/repay-intent.util';
import { SettleEasebuzzRepaymentService } from '../../../common/easebuzz/settle-easebuzz-repayment.service';
import { RazorpayRepaymentService } from '../../../common/razorpay/razorpay-repayment.service';
import { resolveEffectiveLoanStatus } from '../../../common/loan/effective-loan-status.util';
import { istCalendarDateUtc } from '../../../common/loan/loan-calculation.util';
import { RedisService } from '../../../common/redis/redis.service';
import { PrismaService } from '../../../prisma/prisma.service';

const MAX_STATUS_TXNIDS = 8;
const RAZORPAY_RECHECK_AFTER_MS = 30 * 60 * 1000;
const RAZORPAY_SYNC_BATCH = 25;
const RAZORPAY_STALE_CREATED_MS = 3 * 24 * 60 * 60 * 1000;
const RAZORPAY_TERMINAL_TTL_SEC = 30 * 24 * 60 * 60;
const RAZORPAY_BACKFILL_LOCK_KEY = 'razorpay:repay-backfill:lock';
const RAZORPAY_BACKFILL_DONE_KEY = 'razorpay:repay-backfill:done';
const RAZORPAY_BACKFILL_LOCK_SEC = 60 * 60;
const PENDING_STATUSES = new Set([
  'pending',
  'initiated',
  'inprogress',
  'in_progress',
  'queued',
  'created',
  'authorized',
]);
const TERMINAL_UNPAID_STATUSES = new Set([
  'failure',
  'failed',
  'usercancelled',
  'user_cancelled',
  'cancelled',
  'canceled',
  'bounced',
  'dropped',
  'expired',
]);

export type RefreshPaymentScope = 'pending' | 'all';

export type LosRefreshPaymentAttempt = {
  txnid: string;
  status: string | null;
  amount: string | null;
  ok: boolean;
  alreadySettled: boolean;
  message: string | null;
};

export type LosRefreshPaymentResult = {
  outcome: 'already_closed' | 'no_payment_link' | 'updated' | 'pending' | 'not_paid' | 'retrieve_failed';
  message: string;
  loanClosed: boolean;
  closedAt: string | null;
  loanStatusCode: string;
  loanStatusLabel: string;
  unsettledPaymentLink: boolean;
  settled: Array<{ txnid: string; amount: string | null; status: string | null; closedLoan: boolean }>;
  attempts: LosRefreshPaymentAttempt[];
};

type CandidateTxnid = { txnid: string; amount: string | null };

function refreshGatewayLabel(attempts: LosRefreshPaymentAttempt[]): string {
  const razorpay = attempts.some((row) => row.txnid.startsWith('order_'));
  const easebuzz = attempts.some((row) => !row.txnid.startsWith('order_'));
  if (razorpay && easebuzz) return 'the payment gateway';
  if (razorpay) return 'Razorpay';
  return 'Easebuzz';
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function pickPayloadString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return null;
}

function orderIdFromRazorpayLog(
  requestPayload: unknown,
  responsePayload: unknown,
): { txnid: string; amount: string | null; udf1: string | null } | null {
  const request = asRecord(requestPayload);
  const response = asRecord(responsePayload);
  const notes = asRecord(request?.notes) ?? asRecord(response?.notes);
  const orderId = pickPayloadString(response?.id, request?.id);
  if (!orderId?.startsWith('order_')) return null;
  const paise =
    typeof request?.amount === 'number'
      ? request.amount
      : typeof response?.amount === 'number'
        ? response.amount
        : null;
  const amount =
    paise != null && Number.isFinite(paise)
      ? (paise / 100).toFixed(2)
      : pickPayloadString(notes?.amount_inr);
  return {
    txnid: orderId.slice(0, 40),
    amount,
    udf1: pickPayloadString(notes?.loan_uuid),
  };
}

function txnidFromPayInitiatePayload(
  payload: unknown,
): { txnid: string; amount: string | null; udf1: string | null } | null {
  const row = asRecord(payload);
  if (!row) return null;
  const txnid = pickPayloadString(row.txnid, row.txnId, row.merchant_txn)?.slice(0, 40) ?? null;
  if (!txnid) return null;
  return {
    txnid,
    amount: pickPayloadString(row.amount),
    udf1: pickPayloadString(row.udf1),
  };
}

/**
 * Finds initiated Easebuzz Pay Now txnids that are not yet SUCCESS, retrieves
 * Transaction V2.1 status, and settles the loan when the vendor reports paid.
 */
@Injectable()
export class LosLoanRepaymentSyncService {
  private readonly logger = new Logger(LosLoanRepaymentSyncService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly easebuzzWire: EasebuzzWireService,
    private readonly settleRepayment: SettleEasebuzzRepaymentService,
    private readonly razorpayRepayment: RazorpayRepaymentService,
  ) {}

  async unsettledFlagsByLoanId(
    loans: Array<{
      id: bigint;
      uuid: string;
      loanNumber: string;
      closedAt: Date | null;
      application: { lead: { id: bigint } };
    }>,
  ): Promise<Map<string, boolean>> {
    const open = loans.filter((loan) => loan.closedAt == null);
    const byId = new Map<string, boolean>();
    if (open.length === 0) return byId;

    const leadIds = [...new Set(open.map((loan) => loan.application.lead.id))];
    const logs = await this.prisma.read.vendorApiLog.findMany({
      where: {
        leadId: { in: leadIds },
        serviceName: { in: ['pay-initiate-link', 'easycollect-create', 'razorpay-create-order'] },
      },
      select: { leadId: true, serviceName: true, requestPayload: true, responsePayload: true },
    });

    const loanIds = open.map((loan) => loan.id);
    const successRows = await this.prisma.read.loanRepayment.findMany({
      where: {
        loanAccountId: { in: loanIds },
        OR: [
          { status: { in: COLLECTED_REPAYMENT_STATUSES }, vendorRef: { not: null } },
          { status: LOAN_REPAYMENT_STATUS.FAILED, vendorRef: { startsWith: 'pay_' } },
        ],
      },
      select: { loanAccountId: true, vendorRef: true, merchantTxnid: true },
    });

    const successByLoan = new Map<string, Set<string>>();
    for (const row of successRows) {
      const key = row.loanAccountId.toString();
      const set = successByLoan.get(key) ?? new Set<string>();
      if (row.vendorRef) set.add(row.vendorRef.trim());
      if (row.merchantTxnid) set.add(row.merchantTxnid.trim());
      successByLoan.set(key, set);
    }

    const logsByLead = new Map<string, Array<{ txnid: string; udf1: string | null }>>();
    for (const log of logs) {
      if (log.leadId == null) continue;
      const parsed =
        log.serviceName === 'razorpay-create-order'
          ? orderIdFromRazorpayLog(log.requestPayload, log.responsePayload)
          : txnidFromPayInitiatePayload(log.requestPayload);
      if (!parsed) continue;
      const key = log.leadId.toString();
      const list = logsByLead.get(key) ?? [];
      list.push({ txnid: parsed.txnid, udf1: parsed.udf1 });
      logsByLead.set(key, list);
    }

    for (const loan of open) {
      const compact = loan.loanNumber.replace(/[^a-zA-Z0-9_|\/-]/g, '');
      const success = successByLoan.get(loan.id.toString()) ?? new Set<string>();
      const initiated = logsByLead.get(loan.application.lead.id.toString()) ?? [];
      const pending = initiated.some((item) => {
        if (success.has(item.txnid)) return false;
        if (item.txnid.startsWith('order_')) {
          return !item.udf1 || item.udf1 === loan.uuid;
        }
        if (item.udf1 && item.udf1 !== loan.uuid && item.udf1.toUpperCase() !== compact.toUpperCase()) {
          return false;
        }
        if (compact && !item.txnid.startsWith(compact)) return false;
        return true;
      });
      byId.set(loan.id.toString(), pending);
    }

    await Promise.all(
      open.map(async (loan) => {
        const key = loan.id.toString();
        if (byId.get(key)) return;
        const redisIds = await listLoanRepayTxnids(this.redis, loan.uuid);
        if (redisIds.length === 0) return;
        const success = successByLoan.get(key) ?? new Set<string>();
        const compact = loan.loanNumber.replace(/[^a-zA-Z0-9_|\/-]/g, '');
        const pending = redisIds.some((txnid) => {
          if (success.has(txnid)) return false;
          if (txnid.startsWith('order_')) return true;
          return !compact || txnid.startsWith(compact);
        });
        if (pending) byId.set(key, true);
      }),
    );

    return byId;
  }

  async hasUnsettledPaymentLink(input: {
    loanId: bigint;
    loanUuid: string;
    loanNumber: string;
    leadId: bigint;
    closedAt: Date | null;
  }): Promise<boolean> {
    if (input.closedAt != null) return false;
    const candidates = await this.collectCandidateTxnids(input, 'pending');
    return candidates.length > 0;
  }

  async refreshPayment(
    loanUuid: string,
    options?: { scope?: RefreshPaymentScope },
  ): Promise<LosRefreshPaymentResult> {
    const scope: RefreshPaymentScope = options?.scope ?? 'all';
    if (scope === 'pending') {
      await keepLatestPendingLoanTxnid(this.redis, loanUuid);
    }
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
        closedAt: true,
        loanStatus: { select: { name: true, displayName: true } },
        application: { select: { uuid: true, leadId: true } },
      },
    });
    if (!loan) {
      throw new NotFoundException('Loan not found.');
    }

    const statusOf = (closedAt: Date | null, name: string, displayName: string | null) =>
      resolveEffectiveLoanStatus({
        statusName: name,
        statusDisplayName: displayName,
        loanMaturityDate: loan.loanMaturityDate,
        closedAt,
      });

    if (loan.closedAt != null || isClosedLoanStatus(loan.loanStatus.name)) {
      const status = statusOf(loan.closedAt, loan.loanStatus.name, loan.loanStatus.displayName);
      return {
        outcome: 'already_closed',
        message: 'This loan is already paid in full.',
        loanClosed: true,
        closedAt: loan.closedAt?.toISOString() ?? null,
        loanStatusCode: status.code,
        loanStatusLabel: status.label,
        unsettledPaymentLink: false,
        settled: [],
        attempts: [],
      };
    }

    const candidates = await this.collectCandidateTxnids(
      {
        loanId: loan.id,
        loanUuid: loan.uuid,
        loanNumber: loan.loanNumber,
        leadId: loan.application.leadId,
      },
      scope,
    );

    if (candidates.length === 0) {
      const status = statusOf(null, loan.loanStatus.name, loan.loanStatus.displayName);
      return {
        outcome: 'no_payment_link',
        message: 'No payment link is waiting to be refreshed for this loan.',
        loanClosed: false,
        closedAt: null,
        loanStatusCode: status.code,
        loanStatusLabel: status.label,
        unsettledPaymentLink: false,
        settled: [],
        attempts: [],
      };
    }

    const attempts: LosRefreshPaymentAttempt[] = [];
    const settled: LosRefreshPaymentResult['settled'] = [];
    let retrieveFailed = false;
    let loanClosed = false;

    const retrieveLimit = scope === 'pending' ? 1 : MAX_STATUS_TXNIDS;
    for (const candidate of candidates.slice(0, retrieveLimit)) {
      if (candidate.txnid.startsWith('order_')) {
        let reconciled;
        try {
          reconciled = await this.razorpayRepayment.reconcileOrder(candidate.txnid, loan.uuid);
        } catch (error) {
          const message = error instanceof Error ? error.message : 'settle_failed';
          this.logger.error(
            `[los-refresh-payment] Razorpay settle failed loan=${loan.loanNumber} order=${candidate.txnid}: ${message}`,
          );
          attempts.push({
            txnid: candidate.txnid,
            status: null,
            amount: candidate.amount,
            ok: false,
            alreadySettled: false,
            message,
          });
          retrieveFailed = true;
          continue;
        }
        attempts.push({
          txnid: candidate.txnid,
          status: reconciled.status,
          amount: reconciled.amountInr ?? candidate.amount,
          ok: reconciled.outcome === 'settled' || reconciled.outcome === 'already_settled',
          alreadySettled: reconciled.outcome === 'already_settled',
          message: reconciled.message,
        });
        if (reconciled.outcome === 'settled' || reconciled.outcome === 'already_settled') {
          if (reconciled.outcome === 'settled') {
            settled.push({
              txnid: candidate.txnid,
              amount: reconciled.amountInr,
              status: reconciled.status,
              closedLoan: reconciled.loanClosed,
            });
          }
          await this.dropPendingTxnid(loan.uuid, candidate.txnid);
          if (reconciled.loanClosed) {
            loanClosed = true;
            break;
          }
          continue;
        }
        if (reconciled.outcome === 'not_paid' || reconciled.outcome === 'mismatch') {
          await this.dropPendingTxnid(loan.uuid, candidate.txnid);
        } else if (reconciled.outcome === 'failed') {
          retrieveFailed = true;
        }
        continue;
      }

      if (await this.settleRepayment.findSuccessByVendorRef(candidate.txnid)) {
        attempts.push({
          txnid: candidate.txnid,
          status: 'success',
          amount: candidate.amount,
          ok: true,
          alreadySettled: true,
          message: 'Already recorded',
        });
        await this.dropPendingTxnid(loan.uuid, candidate.txnid);
        continue;
      }

      const txn = await this.easebuzzWire.retrievePayTransaction(candidate.txnid, {
        forceLive: true,
      });
      attempts.push({
        txnid: candidate.txnid,
        status: txn.status,
        amount: txn.amount ?? candidate.amount,
        ok: txn.ok,
        alreadySettled: false,
        message: txn.message,
      });

      if (!txn.ok) {
        if (this.shouldDropUnpaid(txn.status, txn.message)) {
          await this.dropPendingTxnid(loan.uuid, candidate.txnid);
        } else if (!txn.status) {
          retrieveFailed = true;
        }
        continue;
      }

      const intent = await loadPendingRepayIntent(this.redis, candidate.txnid);
      const amountInr = (txn.amount || intent?.amountInr || candidate.amount || '').trim();
      if (!amountInr || !(Number.parseFloat(amountInr) > 0)) {
        attempts[attempts.length - 1].message = 'Missing payment amount';
        continue;
      }
      if (intent && !amountsMatchInr(amountInr, intent.amountInr)) {
        this.logger.warn(
          `[los-refresh-payment] Amount mismatch loan=${loan.loanNumber} txnid=${candidate.txnid} ` +
            `txn=${amountInr} intent=${intent.amountInr}`,
        );
        attempts[attempts.length - 1].message = 'Amount mismatch vs initiated payment';
        continue;
      }

      const bankRef = (txn.bankRef || txn.easepayid || candidate.txnid).trim().slice(0, 50);
      try {
        const result = await this.settleRepayment.settleSuccessfulPayment({
          loan,
          txnid: candidate.txnid,
          vendorRef: txn.easepayid || candidate.txnid,
          amountInr,
          bankRef,
          gatewayTxnAt: parseEasebuzzAddedOn(txn.addedOn),
        });
        settled.push({
          txnid: candidate.txnid,
          amount: amountInr,
          status: txn.status,
          closedLoan: result.closedLoan,
        });
        if (result.closedLoan) {
          loanClosed = true;
          break;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'settle_failed';
        this.logger.error(
          `[los-refresh-payment] Settle failed loan=${loan.loanNumber} txnid=${candidate.txnid}: ${message}`,
        );
        attempts[attempts.length - 1].message = message;
        retrieveFailed = true;
      }
    }

    const refreshed = await this.prisma.client.loanAccount.findUnique({
      where: { id: loan.id },
      select: {
        closedAt: true,
        loanStatus: { select: { name: true, displayName: true } },
      },
    });
    const refreshedStatus = statusOf(
      refreshed?.closedAt ?? null,
      refreshed?.loanStatus.name ?? loan.loanStatus.name,
      refreshed?.loanStatus.displayName ?? loan.loanStatus.displayName,
    );
    loanClosed = loanClosed || refreshed?.closedAt != null;

    const remaining = loanClosed
      ? []
      : await this.collectCandidateTxnids(
          {
            loanId: loan.id,
            loanUuid: loan.uuid,
            loanNumber: loan.loanNumber,
            leadId: loan.application.leadId,
          },
          scope,
        );

    if (settled.length > 0) {
      return {
        outcome: 'updated',
        message: loanClosed
          ? `Payment confirmed. Loan ${loan.loanNumber} is now paid in full.`
          : `Payment confirmed for ${settled.map((row) => `₹${row.amount}`).join(', ')}. Loan is still open.`,
        loanClosed,
        closedAt: refreshed?.closedAt?.toISOString() ?? null,
        loanStatusCode: refreshedStatus.code,
        loanStatusLabel: refreshedStatus.label,
        unsettledPaymentLink: remaining.length > 0,
        settled,
        attempts,
      };
    }

    const gateway = refreshGatewayLabel(attempts);
    const anyPending = attempts.some((row) => PENDING_STATUSES.has((row.status ?? '').toLowerCase()));
    if (anyPending) {
      return {
        outcome: 'pending',
        message: `Payment was initiated. ${gateway} still reports the payment as pending.`,
        loanClosed: false,
        closedAt: null,
        loanStatusCode: refreshedStatus.code,
        loanStatusLabel: refreshedStatus.label,
        unsettledPaymentLink: true,
        settled,
        attempts,
      };
    }

    const anyFailed = attempts.some((row) => (row.status ?? '').toLowerCase() === 'failed');
    if (anyFailed && !anyPending) {
      return {
        outcome: 'not_paid',
        message: `Payment failed at ${gateway} and was recorded on the loan.`,
        loanClosed: false,
        closedAt: null,
        loanStatusCode: refreshedStatus.code,
        loanStatusLabel: refreshedStatus.label,
        unsettledPaymentLink: remaining.length > 0,
        settled,
        attempts,
      };
    }

    if (retrieveFailed && attempts.every((row) => !row.ok && !row.alreadySettled)) {
      return {
        outcome: 'retrieve_failed',
        message: `Could not retrieve payment status from ${gateway}. Try again shortly.`,
        loanClosed: false,
        closedAt: null,
        loanStatusCode: refreshedStatus.code,
        loanStatusLabel: refreshedStatus.label,
        unsettledPaymentLink: true,
        settled,
        attempts,
      };
    }

    return {
      outcome: 'not_paid',
      message: `Payment was initiated, but ${gateway} does not report a successful payment.`,
      loanClosed: false,
      closedAt: null,
      loanStatusCode: refreshedStatus.code,
      loanStatusLabel: refreshedStatus.label,
      unsettledPaymentLink: remaining.length > 0,
      settled,
      attempts,
    };
  }

  private shouldDropUnpaid(status: string | null, message: string | null): boolean {
    const s = (status ?? '').toLowerCase();
    if (PENDING_STATUSES.has(s)) return false;
    const msg = (message ?? '').toLowerCase();
    if (
      msg.includes('retrieve failed') ||
      msg.includes('empty transaction') ||
      msg.includes('txnid mismatch')
    ) {
      return false;
    }
    if (TERMINAL_UNPAID_STATUSES.has(s)) return true;
    if (msg.includes('not found') || msg.includes('no transaction') || msg.includes('invalid txn')) {
      return true;
    }
    // Unpaid initiate (Easebuzz 200, not success) — stop polling; webhook/surl still settle.
    return Boolean(s) || Boolean(msg);
  }

  private async dropPendingTxnid(loanUuid: string, txnid: string): Promise<void> {
    await clearPendingRepayIntent(this.redis, txnid);
    await forgetLoanRepayTxnid(this.redis, loanUuid, txnid);
  }

  private async collectCandidateTxnids(
    input: {
      loanId: bigint;
      loanUuid: string;
      loanNumber: string;
      leadId: bigint;
    },
    scope: RefreshPaymentScope = 'all',
  ): Promise<CandidateTxnid[]> {
    const compact = input.loanNumber.replace(/[^a-zA-Z0-9_|\/-]/g, '');
    const seen = new Map<string, string | null>();

    const add = (txnid: string | null | undefined, amount: string | null, udf1?: string | null) => {
      const id = txnid?.trim().slice(0, 40);
      if (!id) return;
      if (id.startsWith('order_')) {
        if (udf1 && udf1 !== input.loanUuid) return;
      } else {
        if (udf1 && udf1 !== input.loanUuid && udf1.toUpperCase() !== input.loanNumber.toUpperCase()) return;
        if (compact && !id.startsWith(compact)) return;
      }
      if (!seen.has(id) || (!seen.get(id) && amount)) seen.set(id, amount);
    };

    if (scope === 'pending') {
      for (const txnid of await listLoanRepayTxnids(this.redis, input.loanUuid)) {
        add(txnid, null);
      }
    } else {
      const logs = await this.prisma.read.vendorApiLog.findMany({
        where: {
          leadId: input.leadId,
          serviceName: { in: ['pay-initiate-link', 'easycollect-create', 'razorpay-create-order'] },
        },
        orderBy: { requestedAt: 'asc' },
        take: 40,
        select: { serviceName: true, requestPayload: true, responsePayload: true },
      });
      for (const log of logs) {
        const parsed =
          log.serviceName === 'razorpay-create-order'
            ? orderIdFromRazorpayLog(log.requestPayload, log.responsePayload)
            : txnidFromPayInitiatePayload(log.requestPayload);
        if (parsed) add(parsed.txnid, parsed.amount, parsed.udf1);
      }

      for (const txnid of await listLoanRepayTxnids(this.redis, input.loanUuid)) {
        add(txnid, null);
      }
    }

    // EasyCollect from the Easebuzz dashboard uses merchant_txn = loan / application number.
    add(input.loanNumber, null);

    const repaymentRefs = await this.prisma.read.$queryRaw<
      Array<{ vendor_ref: string | null; merchant_txnid: string | null; amount: unknown; status: string }>
    >`
      SELECT vendor_ref, merchant_txnid, amount, status
      FROM loan_repayment
      WHERE loan_account_id = ${input.loanId}
        AND (vendor_ref IS NOT NULL OR merchant_txnid IS NOT NULL)
      ORDER BY created_at ASC
    `;
    const successRefs = new Set<string>();
    for (const row of repaymentRefs) {
      const refs = [row.vendor_ref, row.merchant_txnid].map((value) => value?.trim()).filter(Boolean) as string[];
      const collected =
        row.status === LOAN_REPAYMENT_STATUS.SUCCESS || row.status === LOAN_REPAYMENT_STATUS.PARTIAL;
      const gatewayFailure =
        row.status === LOAN_REPAYMENT_STATUS.FAILED && refs.some((ref) => ref.startsWith('pay_'));
      if (collected || gatewayFailure) {
        for (const ref of refs) {
          successRefs.add(ref);
          seen.delete(ref);
        }
      }
    }

    return [...seen.entries()]
      .filter(([txnid]) => !successRefs.has(txnid))
      .map(([txnid, amount]) => ({ txnid, amount }))
      .reverse();
  }

  /**
   * One-time catch-up: every open loan with a Razorpay order that is not yet SUCCESS/PARTIAL.
   * Captured payments update the loan on the payment date. Runs once per environment; `force` repeats it.
   */
  async backfillOpenRazorpayLoans(options?: { force?: boolean }): Promise<{
    checked: number;
    settled: number;
    failed: number;
    pending: number;
    errors: number;
  }> {
    const empty = { checked: 0, settled: 0, failed: 0, pending: 0, errors: 0 };
    try {
      if (!options?.force && (await this.redis.client.get(RAZORPAY_BACKFILL_DONE_KEY))) {
        this.logger.log('[razorpay-backfill] Already applied.');
        return empty;
      }
      const lock = await this.redis.client.set(
        RAZORPAY_BACKFILL_LOCK_KEY,
        '1',
        'EX',
        RAZORPAY_BACKFILL_LOCK_SEC,
        'NX',
      );
      if (lock !== 'OK') {
        this.logger.warn('[razorpay-backfill] Already running.');
        return empty;
      }
    } catch (error) {
      this.logger.error(
        `[razorpay-backfill] Could not start: ${error instanceof Error ? error.message : String(error)}`,
      );
      return empty;
    }

    const totals = { ...empty };
    let afterLogId = 0n;
    try {
      for (let page = 0; page < 500; page += 1) {
        const batch = await this.syncStaleRazorpayOrders({ full: true, afterLogId });
        totals.checked += batch.checked;
        totals.settled += batch.settled;
        totals.failed += batch.failed;
        totals.pending += batch.pending;
        totals.errors += batch.errors;
        if (!batch.nextLogId || batch.nextLogId === afterLogId) break;
        afterLogId = batch.nextLogId;
      }
      if (totals.errors === 0) {
        await this.redis.client.set(RAZORPAY_BACKFILL_DONE_KEY, new Date().toISOString());
      }
      this.logger.log(
        `[razorpay-backfill] checked=${totals.checked} settled=${totals.settled} ` +
          `failed=${totals.failed} pending=${totals.pending} errors=${totals.errors}`,
      );
      return totals;
    } finally {
      try {
        await this.redis.client.del(RAZORPAY_BACKFILL_LOCK_KEY);
      } catch {
        // Lock expires on its own.
      }
    }
  }

  /**
   * Pull Razorpay for orders that are still open.
   * `created` / `authorized` are left alone until they are 30 minutes old, then fetched.
   * A `captured` payment is posted on the Razorpay payment date. A `failed` payment is posted as FAILED.
   */
  async syncStaleRazorpayOrders(options?: { full?: boolean; afterLogId?: bigint }): Promise<{
    checked: number;
    settled: number;
    failed: number;
    pending: number;
    errors: number;
    nextLogId: bigint | null;
  }> {
    const empty = { checked: 0, settled: 0, failed: 0, pending: 0, errors: 0, nextLogId: null };
    const full = options?.full === true;
    if (!full) {
      try {
        if (await this.redis.client.get(RAZORPAY_BACKFILL_LOCK_KEY)) return empty;
      } catch {
        // Continue with the scheduled pass.
      }
    }

    const now = Date.now();
    const cutoff = new Date(now - RAZORPAY_RECHECK_AFTER_MS);
    const recentSince = new Date(now - RAZORPAY_STALE_CREATED_MS);
    const todayIst = istCalendarDateUtc(new Date(now));
    const afterLogId = options?.afterLogId ?? 0n;
    const mode = full ? 'full' : 'recent';
    const rows = await this.prisma.client.$queryRaw<
      Array<{ log_id: bigint | number | string; order_id: string | null; loan_uuid: string | null; requested_at: Date }>
    >`
      SELECT
        v.id AS log_id,
        JSON_UNQUOTE(JSON_EXTRACT(v.response_payload, '$.id')) AS order_id,
        la.uuid AS loan_uuid,
        v.requested_at AS requested_at
      FROM vendor_api_log v
      INNER JOIN application app ON app.lead_id = v.lead_id
      INNER JOIN loan_account la ON la.application_id = app.id
      INNER JOIN loan_status ls ON ls.id = la.loan_status_id
      WHERE v.service_name = 'razorpay-create-order'
        AND v.http_status = 200
        AND la.closed_at IS NULL
        AND ls.name IN ('ACTIVE', 'OVERDUE')
        AND LEFT(JSON_UNQUOTE(JSON_EXTRACT(v.response_payload, '$.id')), 6) = 'order_'
        AND JSON_UNQUOTE(JSON_EXTRACT(v.request_payload, '$.notes.loan_uuid')) = la.uuid
        AND (${mode} = 'full' OR v.requested_at <= ${cutoff})
        AND (
          ${mode} = 'full'
          OR v.requested_at >= ${recentSince}
          OR ls.name = 'OVERDUE'
          OR la.loan_maturity_date < ${todayIst}
        )
        AND (${mode} <> 'full' OR v.id > ${afterLogId})
        AND NOT EXISTS (
          SELECT 1 FROM loan_repayment r
          WHERE r.loan_account_id = la.id
            AND r.status IN ('SUCCESS', 'PARTIAL')
            AND (
              r.merchant_txnid = JSON_UNQUOTE(JSON_EXTRACT(v.response_payload, '$.id'))
              OR r.vendor_ref = JSON_UNQUOTE(JSON_EXTRACT(v.response_payload, '$.id'))
            )
        )
      ORDER BY v.id ASC
      LIMIT 200
    `;

    const seen = new Set<string>();
    const batch: Array<{ orderId: string; loanUuid: string; requestedAt: Date }> = [];
    let nextLogId: bigint | null = null;
    for (const row of rows) {
      const logId = typeof row.log_id === 'bigint' ? row.log_id : BigInt(row.log_id);
      nextLogId = logId;
      const orderId = row.order_id?.trim() ?? '';
      const loanUuid = row.loan_uuid?.trim() ?? '';
      if (!orderId.startsWith('order_') || !loanUuid || seen.has(orderId)) continue;
      seen.add(orderId);
      if (!full) {
        try {
          const marked = await this.redis.client.get(`razorpay:repay-terminal:${orderId}`);
          if (marked) continue;
        } catch {
          // Redis is only a repeat-fetch guard.
        }
      }
      batch.push({ orderId, loanUuid, requestedAt: new Date(row.requested_at) });
      if (batch.length >= RAZORPAY_SYNC_BATCH) break;
    }

    let settled = 0;
    let failed = 0;
    let pending = 0;
    let errors = 0;
    for (const item of batch) {
      const terminalKey = `razorpay:repay-terminal:${item.orderId}`;
      let result;
      try {
        result = await this.razorpayRepayment.reconcileOrder(item.orderId, item.loanUuid);
      } catch (error) {
        errors += 1;
        this.logger.warn(
          `[razorpay-sync] ${item.orderId}: ${error instanceof Error ? error.message : String(error)}`,
        );
        continue;
      }

      if (result.outcome === 'settled' || result.outcome === 'already_settled') {
        settled += 1;
        await this.markRazorpayTerminal(terminalKey, result.outcome);
        this.logger.log(
          `[razorpay-sync] ${result.outcome} order=${item.orderId} loan=${item.loanUuid} ` +
            `closed=${result.loanClosed} status=${result.status ?? ''}`,
        );
      } else if (result.status === 'failed') {
        failed += 1;
        await this.markRazorpayTerminal(terminalKey, 'failed');
      } else if (result.outcome === 'pending') {
        pending += 1;
        const staleCreated =
          result.status !== 'authorized' &&
          item.requestedAt.getTime() < now - RAZORPAY_STALE_CREATED_MS;
        if (staleCreated) await this.markRazorpayTerminal(terminalKey, 'stale_created');
      } else if (result.outcome === 'not_paid' || result.outcome === 'ignored' || result.outcome === 'mismatch') {
        await this.markRazorpayTerminal(terminalKey, result.outcome);
      }
    }

    if (batch.length > 0) {
      this.logger.log(
        `[razorpay-sync] checked=${batch.length} settled=${settled} failed=${failed} pending=${pending} errors=${errors}`,
      );
    }
    return { checked: batch.length, settled, failed, pending, errors, nextLogId };
  }

  private async markRazorpayTerminal(key: string, value: string): Promise<void> {
    try {
      await this.redis.client.set(key, value, 'EX', RAZORPAY_TERMINAL_TTL_SEC);
    } catch {
      // Next run will ask Razorpay again.
    }
  }
}
