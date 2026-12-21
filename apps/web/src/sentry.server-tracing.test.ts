import { createRequire } from 'node:module';

import * as Sentry from '@sentry/nextjs';
import { expect } from '@timeline/test-support';
import { afterAll, describe, it } from 'bun:test';

import { sentryInitOptions } from '@/sentry.shared';

interface OtelSpan {
  end(): void;
}

interface NextOtelApi {
  SpanKind: { SERVER: number };
  context: { active(): unknown };
  trace: {
    getSpan(ctx: unknown): OtelSpan | undefined;
    getTracer(
      name: string,
      version: string,
    ): {
      startActiveSpan<T>(name: string, fn: (span: OtelSpan) => T): T;
      startActiveSpan<T>(
        name: string,
        options: { kind?: number; attributes?: Record<string, string> },
        fn: (span: OtelSpan) => T,
      ): T;
    };
  };
}

// The untyped OpenTelemetry API copy Next.js itself traces with. It reads
// whatever registry the Sentry SDK installs on the process.
const { context, SpanKind, trace } = createRequire(import.meta.url)(
  'next/dist/compiled/@opentelemetry/api',
) as NextOtelApi;

interface SentSpan {
  name: string;
  span_id: string;
  parent_span_id?: string;
  is_segment?: boolean;
  attributes?: Record<string, unknown>;
}

const sent: SentSpan[] = [];
const options = sentryInitOptions({
  dsn: 'https://public@sentry.invalid/1',
  tracesSampleRate: 1,
});
const scrubSpan = options.beforeSendSpan;

Sentry.init({
  ...options,
  beforeSendSpan(span) {
    const scrubbed = scrubSpan ? scrubSpan(span) : span;
    sent.push(scrubbed);
    return scrubbed;
  },
  transport: () => ({
    send: () => Promise.resolve({}),
    flush: () => Promise.resolve(true),
  }),
});

afterAll(async () => {
  await Sentry.close(0);
});

/** Mirrors the span shape Next.js emits for one App Router page request. */
async function simulateNextPageRequest(target: string, route: string): Promise<void> {
  const tracer = trace.getTracer('next.js', '0.0.1');
  await tracer.startActiveSpan(
    'GET',
    {
      kind: SpanKind.SERVER,
      attributes: {
        'next.span_type': 'BaseServer.handleRequest',
        'http.method': 'GET',
        'http.target': target,
      },
    },
    async (root) => {
      await tracer.startActiveSpan(
        `render route (app) ${route}`,
        { attributes: { 'next.span_type': 'AppRender.getBodyResult', 'next.route': route } },
        async (render) => {
          await new Promise((resolve) => setTimeout(resolve, 5));
          render.end();
        },
      );
      root.end();
    },
  );
}

describe('Sentry server tracing on the Next.js server', () => {
  it('keeps OpenTelemetry context so request spans nest under the request', async () => {
    const tracer = trace.getTracer('next.js', '0.0.1');
    await tracer.startActiveSpan('outer', async (outer) => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      expect(trace.getSpan(context.active())).toBe(outer);
      outer.end();
    });
  });

  it('names the server transaction by the parameterised route, never the raw URL', async () => {
    await simulateNextPageRequest(
      '/app/objects/0b5d3c4e-1111-4222-8333-444455556666?token=secret',
      '/app/objects/[id]',
    );
    await Sentry.flush(2000);

    const segment = sent.find(
      (span) =>
        span.is_segment && span.attributes?.['next.span_type'] === 'BaseServer.handleRequest',
    );
    expect(segment?.name).toBe('GET /app/objects/[id]');
    expect(segment?.attributes?.['sentry.op']).toBe('http.server');
    expect(segment?.attributes?.['http.route']).toBe('/app/objects/[id]');
    expect(JSON.stringify(segment)).not.toContain('secret');

    const render = sent.find((span) => span.name === 'render route (app) /app/objects/[id]');
    expect(render?.is_segment).not.toBe(true);
    expect(render?.parent_span_id).toBe(segment?.span_id);
  });
});
