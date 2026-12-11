import * as Sentry from '@sentry/nextjs';
import { stampSentryRuntimeContext } from '@timeline/shared/monitoring/sentry-runtime';

import { sentryInitOptions, sentrySampleRate } from '@/sentry.shared';

const dsn = process.env.SENTRY_DSN ?? process.env.NEXT_PUBLIC_SENTRY_DSN;

if (dsn) {
  Sentry.init(
    sentryInitOptions({
      dsn,
      environment: process.env.SENTRY_ENVIRONMENT ?? process.env.NODE_ENV,
      tracesSampleRate: sentrySampleRate('SENTRY_TRACES_SAMPLE_RATE'),
      annotate: stampSentryRuntimeContext,
    }),
  );
}
