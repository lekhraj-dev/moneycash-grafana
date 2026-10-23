const PAN_CARD_NAME_MAX = 100;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function formatPanCardName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.toUpperCase().slice(0, PAN_CARD_NAME_MAX);
}

/**
 * PAN card name from an NSDL payload: registered name on the response, then the
 * name submitted on the request, then `fallback` (the name the customer entered).
 * Same field order the lead report used when it parsed `vendor_api_log` JSON.
 */
export function extractPanCardName(input: {
  responsePayload?: unknown;
  requestPayload?: unknown;
  fallback?: string | null;
}): string | null {
  const response = asRecord(input.responsePayload);
  const responseData = asRecord(response?.data);
  const request = asRecord(input.requestPayload);
  const requestInput = asRecord(request?.input);
  const candidates = [
    responseData?.fullName,
    responseData?.name,
    responseData?.registeredName,
    responseData?.panName,
    response?.fullName,
    response?.name,
    requestInput?.name,
    requestInput?.fullName,
    request?.name,
    input.fallback,
  ];
  for (const value of candidates) {
    const name = formatPanCardName(value);
    if (name) return name;
  }
  return null;
}
