/** KYC, bureau, and payment providers included on the Grafana vendor dashboard. */
const MONITORED_VENDOR_PROVIDER_KEYS = new Set([
  'tenacio',
  'surepass',
  'credostack',
  'digitap',
  'cibil07',
  'mymoneybazaar',
  'mmb',
  'paymeindia',
  'easebuzz',
  'razorpay',
]);

/** Inbound vendor webhooks are audited, but they are not outbound vendor health. */
const INBOUND_VENDOR_AUDIT_SERVICES = new Set([
  'razorpay-webhook',
  'pay-webhook',
  'easycollect-webhook',
]);

const ENV_PROVIDER_KEYS = [
  'TENACIO_PROVIDER',
  'SUREPASS_PROVIDER',
  'CIBIL07_CIBIL_PROVIDER',
  'MMB_CIBIL_PROVIDER',
] as const;

export type VendorApiMetricOutcome = 'success' | 'http_error' | 'timeout' | 'transport_error';

export function normalizeVendorMetricLabel(value: string, fallback: string): string {
  const trimmed = value.trim().slice(0, 120);
  return trimmed || fallback;
}

function providerKey(providerName: string): string {
  return providerName.trim().toLowerCase().replace(/[\s_-]+/g, '');
}

export function isMonitoredVendorProvider(providerName: string): boolean {
  const key = providerKey(providerName);
  if (!key) return false;
  if (MONITORED_VENDOR_PROVIDER_KEYS.has(key)) return true;
  return ENV_PROVIDER_KEYS.some((envName) => {
    const configured = process.env[envName]?.trim();
    return Boolean(configured) && providerKey(configured ?? '') === key;
  });
}

export function isInboundVendorAuditService(serviceName: string): boolean {
  return INBOUND_VENDOR_AUDIT_SERVICES.has(serviceName.trim().toLowerCase());
}

export function classifyVendorApiMetricOutcome(
  httpStatus: number | null,
  error?: Error,
): VendorApiMetricOutcome {
  if (error) {
    const name = error.name.toLowerCase();
    const message = error.message.toLowerCase();
    if (
      name.includes('timeout') ||
      name === 'aborterror' ||
      message.includes('timeout') ||
      message.includes('aborted')
    ) {
      return 'timeout';
    }
    if (httpStatus == null) return 'transport_error';
  }
  if (httpStatus == null) return 'transport_error';
  if (httpStatus >= 200 && httpStatus < 300) return 'success';
  return 'http_error';
}
