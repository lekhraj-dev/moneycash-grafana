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
