import * as Sentry from '@sentry/nextjs';

import { parseSentrySampleRate, sentryInitOptions } from '@/sentry.shared';

const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;

if (dsn) {
  Sentry.init(
    sentryInitOptions({
      dsn,
      // Next inlines NEXT_PUBLIC_* only for literal property reads, so the browser cannot use sentrySampleRate(name).
      tracesSampleRate: parseSentrySampleRate(process.env.NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE),
      tunnel: '/sentry-tunnel',
    }),
  );
}

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
