export type RazorpayNotificationDetails = {
  event: string;
  paymentId: string;
  orderId: string;
  status: string | null;
  amount: string | null;
  currency: string | null;
  method: string | null;
  description: string | null;
  vpa: string | null;
  rrn: string | null;
  fee: string | null;
  tax: string | null;
  email: string | null;
  contact: string | null;
  loanUuid: string;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown, max: number): string {
  if (typeof value === 'string') return value.trim().slice(0, max);
  if (typeof value === 'number' && Number.isFinite(value)) return String(value).slice(0, max);
  if (typeof value === 'boolean') return String(value).slice(0, max);
  return '';
}

function optional(value: unknown, max: number): string | null {
  const trimmed = text(value, max);
  return trimmed || null;
}

function paymentEntity(body: unknown): Record<string, unknown> | null {
  const payload = asRecord(asRecord(body)?.payload);
  return asRecord(asRecord(payload?.payment)?.entity);
}

function loanUuidFromNotes(payment: Record<string, unknown> | null): string {
  const notes = payment?.notes;
  if (!notes || typeof notes !== 'object' || Array.isArray(notes)) return '';
  return text((notes as Record<string, unknown>).loan_uuid, 36);
}

/** Columns we can query without opening the raw webhook JSON. */
export function razorpayNotificationDetails(body: unknown): RazorpayNotificationDetails {
  const root = asRecord(body);
  const payment = paymentEntity(body);
  const upi = asRecord(payment?.upi);
  const acquirer = asRecord(payment?.acquirer_data);
  return {
    event: text(root?.event, 40),
    paymentId: text(payment?.id, 64),
    orderId: text(payment?.order_id, 64),
    status: optional(payment?.status, 40),
    amount: optional(payment?.amount, 20),
    currency: optional(payment?.currency, 8),
    method: optional(payment?.method, 20),
    description: optional(payment?.description, 255),
    vpa: optional(payment?.vpa, 255) ?? optional(upi?.vpa, 255),
    rrn: optional(acquirer?.rrn, 64) ?? optional(acquirer?.upi_transaction_id, 64),
    fee: optional(payment?.fee, 20),
    tax: optional(payment?.tax, 20),
    email: optional(payment?.email, 255),
    contact: optional(payment?.contact, 32),
    loanUuid: loanUuidFromNotes(payment),
  };
}
