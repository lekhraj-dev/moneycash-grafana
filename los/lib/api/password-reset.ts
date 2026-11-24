import { clientApiUrl, fetchWithTimeout, messageFromBody, parseJsonResponse } from './_shared';

export type LosPasswordResetPreview = {
  /** Masked, e.g. `ab***@moneycash.in`. */
  email: string;
  expiresAt: string;
};

const EXPIRED_MESSAGE = 'Password reset link is invalid or has expired.';

export async function requestPasswordReset(data: { email: string }): Promise<{ message: string }> {
  const response = await fetchWithTimeout(`${clientApiUrl()}/auth/password/forgot`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  const body = await parseJsonResponse(response);
  if (!response.ok) throw new Error(messageFromBody(body) ?? 'Could not send the reset link. Please try again.');
  return body as { message: string };
}

export async function getPasswordResetPreview(token: string): Promise<LosPasswordResetPreview> {
  const response = await fetchWithTimeout(`${clientApiUrl()}/auth/password/reset/${encodeURIComponent(token)}`, {
    cache: 'no-store',
  });
  const body = await parseJsonResponse(response);
  if (!response.ok) throw new Error(messageFromBody(body) ?? EXPIRED_MESSAGE);
  return body as unknown as LosPasswordResetPreview;
}

export async function resetPassword(token: string, data: { password: string }): Promise<{ message: string }> {
  const response = await fetchWithTimeout(`${clientApiUrl()}/auth/password/reset/${encodeURIComponent(token)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  const body = await parseJsonResponse(response);
  if (!response.ok) throw new Error(messageFromBody(body) ?? EXPIRED_MESSAGE);
  return body as { message: string };
}
