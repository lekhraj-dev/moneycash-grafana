function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

const INVALID_INPUT_CODES = new Set(['INVALID_IFSC', 'INVALID_ACCOUNT_NUMBER', 'INVALID_BENEFICIARY_NAME']);

/**
 * Credostack penny-drop returns `{ status: boolean, serviceStatusCode, data, error }`.
 * moneyCash callers read a `{ status, serviceStatusCode, serviceError }` envelope, so reshape it:
 *  - success → `{ status: "success", serviceStatusCode: 200, data }`
 *  - failure → `{ status: "error", serviceStatusCode, serviceError: { message } }`
 *
 * `INVALID_*` input errors become 400 "Invalid Input" (terminal). Bank-side
 * `VERIFICATION_FAILED` becomes 422 so the customer can retry. Unrecognised bodies pass through.
 */
export function credostackPennyDropToVendorEnvelope(httpStatus: number | null, body: unknown): unknown {
  if (!isRecord(body)) return body;

  if (body.status === true) {
    return {
      status: 'success',
      serviceStatusCode: 200,
      ...(typeof body.requestId === 'string' ? { requestId: body.requestId } : {}),
      data: body.data ?? null,
    };
  }

  // Credostack's own business envelope (`status: false`), or the generic
  // `{ success: false, error }` envelope its exception filter uses for 400/401/403/5xx.
  // `error` may be missing or a plain string; the body is still a failure either way.
  const isBusinessEnvelope = body.status === false;
  const isFilterEnvelope = body.success === false;
  if (!isBusinessEnvelope && !isFilterEnvelope) return body;

  const error: Record<string, unknown> = isRecord(body.error)
    ? body.error
    : typeof body.error === 'string'
      ? { message: body.error }
      : {};

  const code = typeof error.code === 'string' ? error.code : null;
  const detail = typeof error.message === 'string' ? error.message.trim() : '';

  let serviceStatusCode: number;
  let message: string;
  // Only customer-correctable codes and bank-side verification failures carry a message that is
  // safe to show; everything else (auth, validation bugs, 5xx) gets a generic message and the raw
  // upstream text is kept in `upstreamMessage`, which the customer-facing message never reads.
  let customerSafe = true;
  if (code && INVALID_INPUT_CODES.has(code)) {
    serviceStatusCode = 400;
    message = detail ? `Invalid Input: ${detail}` : 'Invalid Input';
  } else if (code === 'VERIFICATION_FAILED') {
    serviceStatusCode = 422;
    message = detail || 'Account could not be verified';
  } else {
    customerSafe = false;
    const upstream = typeof body.serviceStatusCode === 'number' ? body.serviceStatusCode : null;
    serviceStatusCode = upstream ?? httpStatus ?? 502;
    // A generic 400 (bad header, our own validation bug) is not proof the customer's input is
    // wrong, so keep it off the terminal "Invalid Input" path and let the customer retry.
    if (isFilterEnvelope && serviceStatusCode === 400) serviceStatusCode = 502;
    message = 'Bank verification failed';
  }

  return {
    status: 'error',
    serviceStatusCode,
    ...(typeof body.requestId === 'string' ? { requestId: body.requestId } : {}),
    serviceError: {
      message,
      ...(!customerSafe && detail ? { upstreamMessage: detail } : {}),
      ...(code ? { code } : {}),
      ...(typeof error.reasonCode === 'string' ? { reasonCode: error.reasonCode } : {}),
      ...(typeof error.retryable === 'boolean' ? { retryable: error.retryable } : {}),
    },
    ...(isRecord(body.data) ? { data: body.data } : {}),
  };
}

/** Credostack only accepts `A-Za-z0-9 &.,'()/-` (2–100 chars) in the name; drop anything else. */
export function sanitizeCredostackPennyDropName(name: string): string | undefined {
  const cleaned = name
    .replace(/[^A-Za-z0-9 &.,'()/-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100)
    .trim();
  return cleaned.length >= 2 ? cleaned : undefined;
}

/** True when the (reshaped) penny-drop envelope reports success. */
export function isPennyDropBusinessSuccess(vendor: unknown): boolean {
  return isRecord(vendor) && vendor.status === 'success';
}
