import { sentryDataCollection, sentryDsn, sentryEnvironment, sentryTracesSampleRate } from './lib/sentry-env';

const dsn = sentryDsn();

void import('@sentry/nextjs')
  .then((Sentry) => {
    Sentry.init({
      dsn,
      enabled: Boolean(dsn),
      environment: sentryEnvironment(),
      tracesSampleRate: sentryTracesSampleRate(),
      dataCollection: sentryDataCollection(),
    });
  })
  .catch(() => {
    // Package not installed yet.
  });
