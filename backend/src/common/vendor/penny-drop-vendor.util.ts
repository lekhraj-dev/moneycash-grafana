import { extractVendorServiceError } from './vendor-api-error.util';

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function collectPennyDropVendorMessage(vendor: unknown): string {
  const err = extractVendorServiceError(vendor);
  // A Set: `serviceError.message` is reported by both extractVendorServiceError and the direct read.
  const parts = new Set<string>();
  const add = (m: unknown) => {
    if (typeof m === 'string' && m.trim()) parts.add(m.trim());
  };
  add(err?.message);

  if (isRecord(vendor)) {
    const serviceError = isRecord(vendor.serviceError) ? vendor.serviceError : null;
    add(serviceError?.message);
    add(vendor.message);
  }

  return [...parts].join(' ');
}

export function pennyDropVendorFailMessage(vendor: unknown): string | undefined {
  const msg = collectPennyDropVendorMessage(vendor);
  return msg.length > 0 ? msg : undefined;
}

/** One-line LOS summary of a stored penny-drop vendor response, e.g. `422 · Account not found`. */
export function summarizePennyDropResponse(vendor: unknown): string | null {
  if (!isRecord(vendor)) return null;
  const status = typeof vendor.status === 'string' ? vendor.status.trim().toLowerCase() : null;
  if (status === 'success' || vendor.success === true) return 'Verified';

  const rawCode = vendor.serviceStatusCode;
  const code = typeof rawCode === 'number' || typeof rawCode === 'string' ? String(rawCode).trim() : '';
  const message = pennyDropVendorFailMessage(vendor);
  if (code && message) return `${code} · ${message}`;
  return message ?? (code ? `Failed (${code})` : 'Failed');
}
