function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function pickString(obj: Record<string, unknown>, keys: string[]): string | null {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string' && v.trim().length > 0) return v.trim();
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  }
  return null;
}

/**
 * Credostack DigiLocker returns `{ status: boolean, requestId, data, error }`.
 * moneyCash's DigiLocker parsers treat a boolean `status` as success, so reshape to the
 * `{ status: "success" | "error", serviceStatusCode, serviceError }` envelope they read.
 * Unrecognised bodies pass through unchanged.
 */
export function credostackDigilockerToVendorEnvelope(httpStatus: number | null, body: unknown): unknown {
  if (!isRecord(body)) return body;

  if (body.status === true) {
    return {
      status: 'success',
      serviceStatusCode: 200,
      ...(typeof body.requestId === 'string' ? { requestId: body.requestId } : {}),
      data: body.data ?? null,
    };
  }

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
  const message = detail || 'DigiLocker request failed';

  return {
    status: 'error',
    serviceStatusCode: httpStatus ?? 502,
    ...(typeof body.requestId === 'string' ? { requestId: body.requestId } : {}),
    message,
    serviceError: { message, ...(code ? { code } : {}) },
  };
}

/** Login URL and session token (Digitap `transactionId`) from a reshaped `generate-url` response. */
export function mapCredostackDigilockerInitToSessionFields(vendor: unknown): {
  transactionId: string | null;
  url: string | null;
} {
  if (!isRecord(vendor)) return { transactionId: null, url: null };
  const data = isRecord(vendor.data) ? vendor.data : vendor;
  const transactionId = pickString(data, ['transactionId', 'transaction_id']);
  const url = pickString(data, ['url', 'kycUrl']);
  return { transactionId, url: url && /^https?:\/\//i.test(url) ? url : null };
}

/**
 * Flatten Credostack `details` so the shared Aadhaar parsers see the photo at `photo`
 * (they look for that key) and the address as a single `full_address`. Drops the signed
 * XML and pre-signed document links: they are bulky and expire, and are not used downstream.
 */
export function mapCredostackDigilockerDetailsToFormEnvelope(vendor: unknown): unknown {
  if (!isRecord(vendor) || vendor.status !== 'success') return vendor;
  const data = vendor.data;
  if (!isRecord(data)) return vendor;

  const { xmlResponse: _xml, digilockerFiles: _files, ...rest } = data;
  void _xml;
  void _files;

  const image = pickString(rest, ['image']);
  const address = isRecord(rest.address) ? rest.address : null;
  const fullAddress = address
    ? [
        address.house,
        address.street,
        address.landmark,
        address.loc,
        address.po,
        address.vtc,
        address.subdist,
        address.dist,
        address.state,
        address.pc,
        address.country,
      ]
        .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
        .map((p) => p.trim())
        .join(', ')
    : '';

  return {
    ...vendor,
    data: {
      ...rest,
      photo: image,
      ...(fullAddress ? { full_address: fullAddress } : {}),
    },
  };
}
