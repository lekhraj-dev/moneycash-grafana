export const TURNSTILE_SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/** Local API only. A deployed server must leave `TURNSTILE_LOCALHOST_BYPASS` unset. */
export function isTurnstileLocalhostBypass(flag: string | undefined): boolean {
  const value = flag?.trim().toLowerCase();
  return value === '1' || value === 'true' || value === 'yes';
}

/** Skip loopback and private addresses. The LOS API often sees the Next proxy, not the browser. */
export function turnstileRemoteIp(ip: string | undefined): string | undefined {
  if (!ip) return undefined;
  const value = ip.trim().toLowerCase();
  if (!value || value === '::1' || value === 'unknown') return undefined;
  if (value.startsWith('127.') || value.startsWith('0.') || value.startsWith('10.') || value.startsWith('192.168.')) {
    return undefined;
  }
  if (value.startsWith('169.254.') || value.startsWith('fe80:') || value.startsWith('fc') || value.startsWith('fd')) {
    return undefined;
  }
  const mapped = /^172\.(\d{1,3})\./.exec(value);
  if (mapped) {
    const second = Number(mapped[1]);
    if (second >= 16 && second <= 31) return undefined;
  }
  return ip.trim();
}

export type TurnstileVerifyResult =
  | { ok: true }
  | { ok: false; reason: 'not-configured' | 'unavailable' | 'rejected'; errorCodes: string[] };

type SiteverifyResponse = {
  success?: boolean;
  'error-codes'?: string[];
};

/**
 * Confirm a Turnstile token with Cloudflare before the caller checks credentials.
 * Tokens are single-use: a rejected or successful call consumes the token.
 */
export async function verifyTurnstileToken(options: {
  secret: string | undefined;
  token: string;
  remoteIp?: string;
  fetchImpl?: typeof fetch;
}): Promise<TurnstileVerifyResult> {
  const secret = options.secret?.trim();
  if (!secret) {
    return { ok: false, reason: 'not-configured', errorCodes: [] };
  }

  const body = new URLSearchParams({
    secret,
    response: options.token,
  });
  const remoteIp = turnstileRemoteIp(options.remoteIp);
  if (remoteIp) {
    body.set('remoteip', remoteIp);
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  let payload: SiteverifyResponse;
  try {
    const response = await fetchImpl(TURNSTILE_SITEVERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(8000),
    });
    payload = (await response.json()) as SiteverifyResponse;
  } catch {
    return { ok: false, reason: 'unavailable', errorCodes: [] };
  }

  if (payload.success === true) {
    return { ok: true };
  }

  const errorCodes = Array.isArray(payload['error-codes'])
    ? payload['error-codes'].filter((code): code is string => typeof code === 'string')
    : [];
  if (errorCodes.includes('internal-error')) {
    return { ok: false, reason: 'unavailable', errorCodes };
  }
  return { ok: false, reason: 'rejected', errorCodes };
}
