import { Resolver } from 'node:dns/promises';

const EMAIL_RE =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

/** Shown when email format or domain fails lead-intake validation. */
export const EMAIL_CORRECT_MESSAGE = 'Please enter a correct email id';

const DOMAIN_LOOKUP_TIMEOUT_MS = 2_500;

/**
 * MX hosts used by domain-parking / unused-domain mail sinks.
 * `dasd.com` → `mail.pickelhost.com` is the case that slipped through MX-exists checks.
 */
const PARKING_MX_RE =
  /pickelhost|sedoparking|parkingcrew|cashparking|domainparking|parklogic|\.bodis\.|hugedomains|parkingpage|uniregistry|trellian|buydomains|above\.com|afternic|\.dan\.com|sedsns|parking\./i;

/** Common disposable / throwaway inbox domains (lowercase). */
const DISPOSABLE_EMAIL_DOMAINS = new Set([
  'mailinator.com',
  'guerrillamail.com',
  'guerrillamail.net',
  'sharklasers.com',
  'grr.la',
  'yopmail.com',
  'tempmail.com',
  'temp-mail.org',
  'throwaway.email',
  '10minutemail.com',
  'trashmail.com',
  'discard.email',
  'mailnesia.com',
  'maildrop.cc',
  'getnada.com',
  'emailondeck.com',
]);

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
  return email.length <= 100 && EMAIL_RE.test(email);
}

/** Contact email on `lead_detail.email_id` (no OTP). Matches VARCHAR(150). */
export function isValidContactEmail(email: string): boolean {
  return email.length > 0 && email.length <= 150 && EMAIL_RE.test(email);
}

/** Domain part of a normalized email, or null when the address has no usable `@domain`. */
export function extractEmailDomain(email: string): string | null {
  const at = email.lastIndexOf('@');
  if (at <= 0 || at >= email.length - 1) return null;
  const domain = email.slice(at + 1).trim().toLowerCase();
  return domain.length > 0 ? domain : null;
}

export function isDisposableEmailDomain(domain: string): boolean {
  const host = domain.trim().toLowerCase();
  if (!host) return false;
  if (DISPOSABLE_EMAIL_DOMAINS.has(host)) return true;
  // Match subdomains of known disposable roots (e.g. `foo.mailinator.com`).
  for (const root of DISPOSABLE_EMAIL_DOMAINS) {
    if (host.endsWith(`.${root}`)) return true;
  }
  return false;
}

/** True when every MX exchange is null/parking (domain does not accept real mail). */
export function isParkingOrNullMx(exchanges: string[]): boolean {
  const hosts = exchanges.map((ex) => ex.trim().toLowerCase()).filter(Boolean);
  if (hosts.length === 0) return true;
  return hosts.every((ex) => ex === '.' || PARKING_MX_RE.test(ex));
}

/**
 * True when the domain publishes usable MX records that are not parking sinks.
 *
 * - No MX / null MX / parking-only MX → false (e.g. `sdsd.co`, `dasd.com`)
 * - DNS timeout / unexpected resolver failure → false (fail-closed for lead intake)
 */
export async function isEmailDomainResolvable(
  domain: string,
  timeoutMs = DOMAIN_LOOKUP_TIMEOUT_MS,
): Promise<boolean> {
  const host = domain.trim().toLowerCase();
  if (!host || isDisposableEmailDomain(host)) return false;

  const resolver = new Resolver();

  const lookup = async (): Promise<boolean> => {
    let mx: Array<{ exchange: string; priority: number }>;
    try {
      mx = await resolver.resolveMx(host);
    } catch {
      return false;
    }
    if (!mx.length) return false;
    if (isParkingOrNullMx(mx.map((row) => row.exchange))) return false;
    return true;
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      lookup(),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
      }),
    ]);
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!domain || !local) {
    return '***';
  }
  const visible = local.slice(0, 2);
  return `${visible}***@${domain}`;
}
