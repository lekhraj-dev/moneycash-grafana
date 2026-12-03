/** 6-digit Indian pincode */
export const PINCODE_REGEX = /^\d{6}$/;

/** Minimum annual turnover for self-employed applicants (INR). */
export const MIN_ANNUAL_TURNOVER = 120_000;

/** Minimum annual profit for self-employed applicants (INR). */
export const MIN_ANNUAL_PROFIT = 10_000;

const ADDRESS_ALLOWED_PATTERN = /^[\p{L}\p{N} .,#\-/]+$/u;

/**
 * Contact email format (local + resolvable-looking domain labels).
 * Aligned with backend `email.util` EMAIL_RE used on lead-details save.
 */
export const EMAIL_REGEX =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

/** Shown when email format or domain fails journey validation. */
export const EMAIL_CORRECT_MESSAGE = 'Please enter a correct email id';

/** Common disposable / throwaway inbox domains (mirrored from backend email.util). */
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

/** PAN card format: 5 letters, 4 digits, 1 letter — uppercase */
export const PAN_REGEX = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

/** Letters (any script), spaces, and periods only; no digits or other symbols. */
export const PERSON_NAME_REGEX = /^[\p{L}]+(?:[ .][\p{L}]+)*$/u;

export const PERSON_NAME_VALIDATION_MESSAGE =
  'Name may only contain letters, spaces, and periods.';

export function sanitizePersonNameInput(value: string): string {
  return value.replace(/[^\p{L} .]/gu, '').toUpperCase();
}

export function isValidPersonName(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length >= 2 && PERSON_NAME_REGEX.test(trimmed);
}

function normalizePersonNameForMatch(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** True when two names are the same person (case, punctuation, and token order ignored). */
export function personNamesMatch(left: string, right: string): boolean {
  const a = normalizePersonNameForMatch(left);
  const b = normalizePersonNameForMatch(right);
  if (!a || !b) return false;
  if (a === b) return true;
  const sorted = (value: string) =>
    value
      .split(' ')
      .filter(Boolean)
      .sort()
      .join(' ');
  return sorted(a) === sorted(b);
}

function isDisposableEmailDomain(domain: string): boolean {
  if (DISPOSABLE_EMAIL_DOMAINS.has(domain)) return true;
  for (const root of DISPOSABLE_EMAIL_DOMAINS) {
    if (domain.endsWith(`.${root}`)) return true;
  }
  return false;
}

export function isValidEmail(value: string): boolean {
  const email = value.trim().toLowerCase();
  if (!email || email.length > 150) return false;
  if (!EMAIL_REGEX.test(email)) return false;
  const at = email.lastIndexOf('@');
  const domain = at > 0 ? email.slice(at + 1) : '';
  // Domain must have at least one dot and a 2+ char TLD (blocks `user@gmail`, `a@b.c`).
  const labels = domain.split('.');
  if (labels.length < 2) return false;
  const tld = labels[labels.length - 1] ?? '';
  if (tld.length < 2 || labels.some((label) => label.length === 0)) return false;
  if (isDisposableEmailDomain(domain)) return false;
  return true;
}

export function isValidPincode(value: string): boolean {
  return PINCODE_REGEX.test(value);
}

export function isValidPan(value: string): boolean {
  return PAN_REGEX.test(value.toUpperCase());
}

export function isValidAddressLine1(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length < 5) return false;
  if (!ADDRESS_ALLOWED_PATTERN.test(trimmed)) return false;
  return /\d/.test(trimmed) || trimmed.length >= 10;
}

export const ADDRESS_LINE1_VALIDATION_MESSAGE =
  'Enter a complete address (at least 10 characters or include a house/flat number).';