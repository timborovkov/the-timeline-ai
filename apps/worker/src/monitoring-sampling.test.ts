import { gunzipSync } from 'node:zlib';

import * as Sentry from '@sentry/node';
import { reportModelCall } from '@timeline/shared/monitoring/model-call';
import { expect } from '@timeline/test-support';
import { afterAll, beforeAll, describe, it } from 'bun:test';

import { flushWorkerSentry, initWorkerSentry, traceWorkerJob } from '#src/monitoring.js';

// The real SDK reports to a local ingest server, because trace grouping and
// sampling happen inside it.

interface SentSpan {
  name: string;
  trace_id: string;
  attributes: Record<string, { value: unknown }>;
}

const ENV_BACKUP = { ...process.env };
const sent: SentSpan[] = [];
let server: ReturnType<typeof Bun.serve>;

function collect(body: Buffer): void {
  const text = (body[0] === 0x1f ? gunzipSync(body) : body).toString();
  for (const line of text.split('\n')) {
    if (!line) continue;
    const row = JSON.parse(line) as { items?: SentSpan[] };
    if (Array.isArray(row.items)) sent.push(...row.items.filter((item) => item.trace_id));
  }
}

function ofKind(op: string): SentSpan[] {
  return sent.filter((span) => span.attributes['sentry.op']?.value === op);
}

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      collect(Buffer.from(await request.arrayBuffer()));
      return Response.json({});
    },
  });
  process.env.SENTRY_DSN = `http://key@127.0.0.1:${String(server.port)}/1`;
  process.env.SENTRY_TRACES_SAMPLE_RATE = '0.1';
  initWorkerSentry();
});

afterAll(async () => {
  await Sentry.close();
  await server.stop(true);
  process.env = { ...ENV_BACKUP };
});

describe('worker trace sampling', () => {
  it('samples each job on its own, records every model call and drops queue polling', async () => {
    const jobs = 400;
    for (let index = 0; index < jobs; index += 1) {
      Sentry.startInactiveSpan({
        name: 'bzpopmin',
        op: 'db.query',
        attributes: { 'db.system.name': 'redis' },
      }).end();
      await traceWorkerJob('embed', () => {
        reportModelCall({
          stage: 'embedding',
          model: 'test/model',
          eventSource: undefined,
          startedAt: 1_000,
          endedAt: 2_000,
          ok: true,
          tokens: undefined,
          costUsd: 0.001,
        });
        return Promise.resolve();
      });
      // The SDK drops envelopes past its send buffer, which a burst this fast would fill.
      if (index % 50 === 49) await flushWorkerSentry();
    }

    const jobSpans = ofKind('queue.process');
    expect(ofKind('timeline.model_call')).toHaveLength(jobs);
    expect(ofKind('db.query')).toHaveLength(0);
    // One shared draw would send all 400 or none of them.
    expect(jobSpans.length).toBeGreaterThan(0);
    expect(jobSpans.length).toBeLessThan(jobs / 2);
    expect(new Set(jobSpans.map((span) => span.trace_id)).size).toBe(jobSpans.length);
  });
});
