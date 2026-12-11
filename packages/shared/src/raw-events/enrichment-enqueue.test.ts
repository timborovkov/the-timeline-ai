import type { Db } from '@timeline/db';
import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { isBillingEnrichmentDeferred } from '#src/raw-events/billing-deferral.js';
import { enqueueRawEventEnrichment, type RawEventRef } from '#src/raw-events/enrichment-enqueue.js';

function recordingDb() {
  const patches: unknown[] = [];
  const db = {
    update: () => ({
      set: (values: unknown) => {
        patches.push(values);
        return { where: () => Promise.resolve() };
      },
    }),
  } as unknown as Db;
  return { db, patches };
}

const ref: RawEventRef = { rawEventId: 'raw-1', teamId: 'team-1' };

describe('enqueueRawEventEnrichment', () => {
  it('enqueues every configured stage and skips unconfigured ones', async () => {
    const { db, patches } = recordingDb();
    const calls: string[] = [];
    const outcomes = await enqueueRawEventEnrichment(
      {
        db,
        extract: {
          enqueueExtract: () => {
            calls.push('extract');
            return Promise.resolve();
          },
        },
        embed: {
          enqueueEmbed: () => {
            calls.push('embed');
            return Promise.resolve();
          },
        },
      },
      ref,
    );
    expect(outcomes).toEqual({
      extraction: 'enqueued',
      embedding: 'enqueued',
      suggestions: 'not_configured',
    });
    expect(calls.sort()).toEqual(['embed', 'extract']);
    expect(patches).toHaveLength(0);
  });

  it('stamps a failed stage without blocking the others', async () => {
    const { db, patches } = recordingDb();
    const outcomes = await enqueueRawEventEnrichment(
      {
        db,
        extract: {
          enqueueExtract: () => Promise.reject(new Error('redis down')),
        },
        embed: { enqueueEmbed: () => Promise.resolve() },
        suggestions: { enqueueSuggestion: () => Promise.resolve() },
      },
      ref,
      { suggestions: false },
    );
    expect(outcomes).toEqual({
      extraction: 'failed',
      embedding: 'enqueued',
      suggestions: 'not_configured',
    });
    expect(patches).toHaveLength(1);
  });
});

describe('isBillingEnrichmentDeferred', () => {
  it('accepts boolean and string flags only', () => {
    expect(isBillingEnrichmentDeferred({ billing_enrichment_deferred: true })).toBe(true);
    expect(isBillingEnrichmentDeferred({ billing_enrichment_deferred: 'true' })).toBe(true);
    expect(isBillingEnrichmentDeferred({ billing_enrichment_deferred: false })).toBe(false);
    expect(isBillingEnrichmentDeferred(null)).toBe(false);
    expect(isBillingEnrichmentDeferred([])).toBe(false);
  });
});
