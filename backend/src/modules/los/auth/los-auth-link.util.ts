import { createHash, randomBytes } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';

/** Random URL-safe token for emailed links (invitation, password reset). Only the hash is ever stored. */
export function generateLinkToken(): { rawToken: string; tokenHash: string } {
  const rawToken = randomBytes(32).toString('base64url');
  return { rawToken, tokenHash: hashLinkToken(rawToken) };
}

export function hashLinkToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}

/** `LOS_FRONTEND_URL` without trailing slashes, or null when unset. */
export function resolveLosFrontendUrl(config: ConfigService): string | null {
  const raw = config.get<string>('LOS_FRONTEND_URL')?.trim();
  if (!raw) return null;
  return raw.replace(/\/+$/, '');
}

export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!domain || !local) {
    return '***';
  }
  return `${local.slice(0, 2)}***@${domain}`;
}
