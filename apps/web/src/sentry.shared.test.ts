import type { ErrorEvent } from '@sentry/nextjs';
import {
  sanitizeRequestUrl,
  scrubSentryRequestEvent,
  scrubSentrySpan,
} from '@timeline/shared/monitoring/sentry-scrub';
import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import {
  parseSentrySampleRate,
  scrubSentryEvent,
  sentryInitOptions,
  sentrySampleRate,
  shouldDropBrowserExtensionEvent,
  shouldDropMalformedMultipartFormDataEvent,
} from '@/sentry.shared';
describe('Sentry web config helpers', () => {
  it('defaults invalid sample rates to zero', () => {
    process.env.SENTRY_TRACES_SAMPLE_RATE = 'nope';
    expect(sentrySampleRate('SENTRY_TRACES_SAMPLE_RATE')).toBe(0);
    process.env.SENTRY_TRACES_SAMPLE_RATE = '2';
    expect(sentrySampleRate('SENTRY_TRACES_SAMPLE_RATE')).toBe(0);
    process.env.SENTRY_TRACES_SAMPLE_RATE = '0.25';
    expect(sentrySampleRate('SENTRY_TRACES_SAMPLE_RATE')).toBe(0.25);
    expect(parseSentrySampleRate(undefined)).toBe(0);
    expect(parseSentrySampleRate('0.5')).toBe(0.5);
  });

  it('removes request headers from error and transaction events', () => {
    const event = scrubSentryEvent({
      request: {
        url: 'https://app.timeline.test/api/integrations/github/callback?code=secret&state=secret#frag',
        cookies: { session: 'secret' },
        headers: {
          authorization: 'Bearer token',
          Authorization: 'Bearer other-token',
          cookie: 'session=secret',
          Cookie: 'session=other-secret',
          'x-auth-token': 'token',
          'X-Auth-Token': 'other-token',
          'x-request-id': 'req-1',
          referer: 'https://app.timeline.test/private?token=secret',
          'x-forwarded-for': '203.0.113.10',
        },
      },
    } as unknown as ErrorEvent);

    expect(event).not.toBeNull();
    expect(event?.request?.url).toBe('https://app.timeline.test/api/integrations/github/callback');
    expect(event?.request?.cookies).toBeUndefined();
    expect(event?.request?.headers).toBeUndefined();

    const transaction = scrubSentryRequestEvent({
      request: {
        url: 'https://app.timeline.test/app/search?q=private',
        headers: { referer: 'private', 'x-forwarded-for': '203.0.113.10' },
      },
    });
    expect(transaction.request.url).toBe('https://app.timeline.test/app/search');
    expect(transaction.request.headers).toBeUndefined();

    const span = scrubSentrySpan({
      name: 'GET /app/search?q=private',
      attributes: {
        'http.url': 'https://app.timeline.test/app/search?q=private',
        'http.request.header.referer': 'https://app.timeline.test/private?token=secret',
      },
    });
    expect(span.name).toBe('GET /app/search');
    expect(span.attributes).toEqual({
      'http.url': 'https://app.timeline.test/app/search',
    });
  });

  it('strips query strings and redacts invite tokens from request URLs', () => {
    expect(
      sanitizeRequestUrl(
        'https://app.timeline.test/accept-invite/sensitive-token?callbackUrl=/app#fragment',
      ),
    ).toBe('https://app.timeline.test/accept-invite/[redacted]');
    expect(sanitizeRequestUrl('/accept-invite/sensitive-token?invite=secret')).toBe(
      '/accept-invite/[redacted]',
    );
  });

  it('drops MetaMask browser extension errors injected into app pages', () => {
    const event = {
      exception: {
        values: [
          {
            type: 'Error',
            value: 'MetaMask extension not found',
            stacktrace: {
              frames: [{ filename: 'app:///scripts/inpage.js', lineno: 4, in_app: true }],
            },
          },
          {
            type: 'i',
            value: 'Failed to connect to MetaMask',
            stacktrace: {
              frames: [{ filename: 'app:///scripts/inpage.js', lineno: 7, in_app: true }],
            },
          },
        ],
      },
    } as unknown as ErrorEvent;

    expect(shouldDropBrowserExtensionEvent(event)).toBe(true);
    expect(scrubSentryEvent(event)).toBeNull();
  });

  it('keeps matching app errors when the stack is not from a browser extension', () => {
    const event = {
      exception: {
        values: [
          {
            type: 'Error',
            value: 'Failed to connect to MetaMask',
            stacktrace: {
              frames: [{ filename: '/app/chat/page.js', lineno: 12, in_app: true }],
            },
          },
        ],
      },
    } as unknown as ErrorEvent;

    expect(shouldDropBrowserExtensionEvent(event)).toBe(false);
    expect(scrubSentryEvent(event)).toBe(event);
  });

  it('drops browser-injected antifingerprint promise rejections', () => {
    const event = {
      exception: {
        values: [
          {
            type: 'UnhandledRejection',
            value:
              'Non-Error promise rejection captured with value: Object Not Found Matching Id:1, MethodName:update, ParamCount:4',
          },
        ],
      },
    } as unknown as ErrorEvent;

    expect(shouldDropBrowserExtensionEvent(event)).toBe(true);
    expect(scrubSentryEvent(event)).toBeNull();
  });

  it('keeps application errors that contain the antifingerprint bridge message', () => {
    const event = {
      exception: {
        values: [
          {
            type: 'Error',
            value: 'Object Not Found Matching Id:1, MethodName:update, ParamCount:4',
            stacktrace: {
              frames: [{ filename: '/app/settings/page.js', lineno: 18, in_app: true }],
            },
          },
        ],
      },
    } as unknown as ErrorEvent;

    expect(shouldDropBrowserExtensionEvent(event)).toBe(false);
    expect(scrubSentryEvent(event)).toBe(event);
  });

  it('drops malformed multipart FormData parse errors on not-found', () => {
    const event = {
      transaction: 'POST /_not-found/page',
      exception: {
        values: [{ type: 'TypeError', value: 'Failed to parse body as FormData.' }],
      },
    } as unknown as ErrorEvent;

    expect(shouldDropMalformedMultipartFormDataEvent(event)).toBe(true);
    expect(scrubSentryEvent(event)).toBeNull();
  });

  it('keeps FormData parse errors on real routes even with a boundary cause', () => {
    const event = {
      transaction: 'POST /app',
      exception: {
        values: [{ type: 'TypeError', value: 'Failed to parse body as FormData.' }],
      },
    } as unknown as ErrorEvent;
    const originalException = Object.assign(new TypeError('Failed to parse body as FormData.'), {
      cause: new TypeError('no boundary found in multipart body'),
    });

    const { beforeSend } = sentryInitOptions({
      dsn: 'https://key@sentry.test/1',
      tracesSampleRate: 0,
    });

    expect(shouldDropMalformedMultipartFormDataEvent(event)).toBe(false);
    expect(beforeSend?.(event, { originalException })).toBe(event);
  });

  it('redacts Telegram bot tokens from breadcrumbs before send', () => {
    const event = scrubSentryEvent({
      breadcrumbs: [
        {
          data: {
            url: 'https://api.telegram.org/bot123456:AAExampleTokenValue_for-tests/setWebhook',
          },
        },
      ],
    } as unknown as ErrorEvent);

    expect(event?.breadcrumbs?.[0]?.data?.url).toBe(
      'https://api.telegram.org/bot[redacted]/setWebhook',
    );
  });
});

it('removes reset tokens from recovery URLs in monitoring events', () => {
  const event = scrubSentryEvent({
    type: undefined,
    request: { url: 'https://timeline.test/reset-password?token=secret-recovery-token' },
  });
  expect(JSON.stringify(event)).not.toContain('secret-recovery-token');
});
