import { createHmac, timingSafeEqual } from 'node:crypto';

function timingSafeEqualUtf8(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  try {
    return timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
  } catch {
    return false;
  }
}

/** Checkout signature: HMAC-SHA256 of `order_id|payment_id` with the key secret. */
export function razorpayCheckoutSignature(orderId: string, paymentId: string, keySecret: string): string {
  return createHmac('sha256', keySecret).update(`${orderId}|${paymentId}`).digest('hex');
}

/** Webhook signature: HMAC-SHA256 of the raw request body with the webhook secret. */
export function razorpayWebhookSignature(rawBody: Buffer | string, webhookSecret: string): string {
  return createHmac('sha256', webhookSecret).update(rawBody).digest('hex');
}

export function razorpaySignatureMatches(provided: string, expected: string): boolean {
  return timingSafeEqualUtf8(provided.trim(), expected.trim());
}

const REPAYMENT_PAYMENT_MODES = new Set([
  'UPI',
  'NEFT',
  'IMPS',
  'CASH',
  'CARD',
  'NETBANKING',
  'WALLET',
]);

export type RepaymentPaymentMode = 'UPI' | 'NEFT' | 'IMPS' | 'CASH' | 'CARD' | 'NETBANKING' | 'WALLET';

/** Map a Razorpay `payment.method` onto `loan_repayment.payment_mode`. Unknown methods stay UPI. */
export function paymentModeFromRazorpayMethod(method: string | null | undefined): RepaymentPaymentMode {
  switch ((method ?? '').trim().toLowerCase()) {
    case 'card':
    case 'emi':
      return 'CARD';
    case 'netbanking':
      return 'NETBANKING';
    case 'wallet':
      return 'WALLET';
    case 'upi':
      return 'UPI';
    case 'bank_transfer':
    case 'banktransfer':
      return 'NEFT';
    default:
      return 'UPI';
  }
}

export function coerceRepaymentPaymentMode(value: string | null | undefined): RepaymentPaymentMode {
  const mode = (value ?? '').trim().toUpperCase();
  return REPAYMENT_PAYMENT_MODES.has(mode) ? (mode as RepaymentPaymentMode) : 'UPI';
}
