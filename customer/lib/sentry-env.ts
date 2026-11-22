/** Shared Sentry env helpers for customer Next.js runtimes. */

import type { DataCollection } from '@sentry/core';

export function sentryDsn(): string | undefined {
  const dsn = (process.env.NEXT_PUBLIC_SENTRY_DSN ?? process.env.SENTRY_DSN ?? '').trim();
  return dsn || undefined;
}

export function sentryEnvironment(): string {
  return (
    process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT?.trim() ||
    process.env.SENTRY_ENVIRONMENT?.trim() ||
    process.env.NODE_ENV?.trim() ||
    'development'
  );
}

export function sentryTracesSampleRate(): number {
  const raw = (
    process.env.NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE ??
    process.env.SENTRY_TRACES_SAMPLE_RATE ??
    ''
  ).trim();
  if (raw) {
    const n = Number.parseFloat(raw);
    if (Number.isFinite(n) && n >= 0 && n <= 1) return n;
  }
  return sentryEnvironment() === 'production' ? 0.1 : 1;
}

/**
 * Sentry v11 collects more by default. Keep the restrictive v10 posture that
 * `sendDefaultPii: false` previously implied (financial app).
 */
export function sentryDataCollection(): DataCollection {
  const headerDeny = ['forwarded', '-ip', 'remote-', 'via', '-user'];
  return {
    userInfo: false,
    cookies: false,
    httpHeaders: {
      request: { deny: headerDeny },
      response: { deny: headerDeny },
    },
    httpBodies: [],
    urlQueryParams: { deny: headerDeny },
    genAI: { inputs: false, outputs: false },
    databaseQueryData: false,
    graphQL: { document: false, variables: false },
  };
}
