import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { beforeEach, describe, it } from 'bun:test';
const fakes = vi.hoisted(() => ({
  whereArgs: [] as unknown[],
  queryResults: [] as unknown[][],
  requireRedisQueue: vi.fn(),
  update: vi.fn(),
}));

function queryResult(rows: unknown[]) {
  return {
    limit: vi.fn(() => Promise.resolve(rows)),
    then(resolve: (value: unknown[]) => unknown, reject?: (reason: unknown) => unknown) {
      return Promise.resolve(rows).then(resolve, reject);
    },
  };
}

await vi.mock(
  import.meta.resolve('@timeline/db'),
  () => ({
    facts: { rawEventId: 'fact_raw_event_id' },
    rawEvents: {
      id: 'id',
      teamId: 'team_id',
      contentAudioUrl: 'content_audio_url',
      contentText: 'content_text',
      createdAt: 'created_at',
      source: 'source',
      sourceMetadata: 'source_metadata',
      visibility: 'visibility',
    },
  }),
  () => import('@timeline/db'),
);
await vi.mock(
  import.meta.resolve('drizzle-orm'),
  () => ({
    and: (...args: unknown[]) => ({ op: 'and', args }),
    eq: (...args: unknown[]) => ({ op: 'eq', args }),
    isNotNull: (arg: unknown) => ({ op: 'isNotNull', arg }),
    isNull: (arg: unknown) => ({ op: 'isNull', arg }),
    lt: (...args: unknown[]) => ({ op: 'lt', args }),
    notExists: (arg: unknown) => ({ op: 'notExists', arg }),
    notInArray: (...args: unknown[]) => ({ op: 'notInArray', args }),
    sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({
      op: 'sql',
      strings: Array.from(strings),
      values,
    }),
  }),
  () => import('drizzle-orm'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/logger'),
  () => ({
    childLogger: () => ({ error: vi.fn(), info: vi.fn(), warn: vi.fn() }),
  }),
  () => import('@timeline/shared/logger'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/billing'),
  () => ({
    createCostBearingPauseReader: () => ({
      isPaused: () => Promise.resolve(false),
      pausedTeamIds: () => [],
      markPaused: () => undefined,
    }),
  }),
  () => import('@timeline/shared/billing'),
);
await vi.mock(
  import.meta.resolve('@/lib/queue'),
  () => ({ requireRedisQueue: fakes.requireRedisQueue }),
  () => import('@/lib/queue'),
);
await vi.mock(
  import.meta.resolve('@/lib/db'),
  () => ({
    db: {
      update: () => {
        fakes.update();
        return { set: () => ({ where: () => Promise.resolve() }) };
      },
      select: () => ({
        from: () => ({
          where: (arg: unknown) => {
            fakes.whereArgs.push(arg);
            return queryResult(fakes.queryResults.shift() ?? []);
          },
        }),
      }),
    },
  }),
  () => import('@/lib/db'),
);

const { reconcileOrphanedJobs } = await import('./reconcile-jobs.js');

beforeEach(() => {
  vi.clearAllMocks();
  fakes.whereArgs = [];
  fakes.queryResults = [[{ count: 0 }], [], [], []];
  fakes.requireRedisQueue.mockResolvedValue({
    getTranscribeQueue: () => ({ getJobs: vi.fn(() => Promise.resolve([])) }),
    getExtractQueue: () => ({ getJobs: vi.fn(() => Promise.resolve([])) }),
    getEmbedQueue: () => ({ getJobs: vi.fn(() => Promise.resolve([])) }),
  });
});

describe('reconcileOrphanedJobs', () => {
  it('does not select privacy-skipped raw events for extract or embed recovery', async () => {
    await reconcileOrphanedJobs({ now: new Date('2026-06-03T12:00:00.000Z') });

    const serializedWheres = JSON.stringify(fakes.whereArgs);
    expect(serializedWheres).toContain('extraction_skipped_at');
    expect(serializedWheres).toContain('embedding_skipped_at');
    expect(serializedWheres).toContain('visibility');
  });

  it('leaves billing-deferred rows to the billing flush', async () => {
    await reconcileOrphanedJobs({ now: new Date('2026-06-03T12:00:00.000Z') });

    const serialized = fakes.whereArgs.map((where) => JSON.stringify(where));
    const deadLetter = serialized.find((where) => where.includes('reconcile_giveup_transcribe'));
    const transcribe = serialized.find((where) => where.includes('content_audio_url'));
    const extract = serialized.find((where) => where.includes('extraction_skipped_at'));
    const embed = serialized.find((where) => where.includes('embedding_skipped_at'));
    expect(deadLetter).not.toContain('billing_enrichment_deferred');
    expect(transcribe).toContain('billing_enrichment_deferred');
    expect(transcribe).toContain('transcription_deferred');
    expect(extract).toContain('billing_enrichment_deferred');
    expect(extract).not.toContain('transcription_deferred');
    expect(embed).toContain('billing_enrichment_deferred');
    expect(embed).not.toContain('transcription_deferred');
  });

  it('leaves an orphan alone while its workspace has AI usage paused, with its attempts intact', async () => {
    const enqueueExtractJob = vi.fn(() => Promise.resolve());
    const update = vi.fn();
    fakes.queryResults = [
      [{ count: 0 }],
      [],
      // The extract query's "no facts yet" subquery reads before the query itself.
      [],
      [
        { id: 'event-paused', teamId: 'team-paused' },
        { id: 'event-active', teamId: 'team-active' },
      ],
      [],
    ];
    fakes.requireRedisQueue.mockResolvedValue({
      getTranscribeQueue: () => ({ getJobs: vi.fn(() => Promise.resolve([])) }),
      getExtractQueue: () => ({ getJobs: vi.fn(() => Promise.resolve([])) }),
      getEmbedQueue: () => ({ getJobs: vi.fn(() => Promise.resolve([])) }),
      enqueueExtractJob,
    });
    fakes.update = update;
    const paused = new Set<string>();

    const result = await reconcileOrphanedJobs({
      now: new Date('2026-06-03T12:00:00.000Z'),
      usage: {
        isPaused: (teamId) => {
          if (teamId === 'team-paused') paused.add(teamId);
          return Promise.resolve(teamId === 'team-paused');
        },
        pausedTeamIds: () => [...paused],
        markPaused: (teamId) => paused.add(teamId),
      },
    });

    expect(result.extractReenqueued).toBe(1);
    expect(enqueueExtractJob.mock.calls).toEqual([
      [{ rawEventId: 'event-active', teamId: 'team-active' }],
    ]);
    // Only the re-enqueued row has an attempt counted against its cap.
    expect(update).toHaveBeenCalledTimes(1);
    // The paused workspace is left out of the batches read after it was found,
    // so its rows cannot fill them ahead of other workspaces.
    const embedBatch = fakes.whereArgs.map((where) => JSON.stringify(where)).at(-1);
    expect(embedBatch).toContain('notInArray');
    expect(embedBatch).toContain('team-paused');
  });

  it('stops a stage after a failed enqueue, counting only rows it handed off', async () => {
    const rows = ['e1', 'e2', 'e3', 'e4', 'e5', 'e6', 'e7', 'e8'].map((id, i) => ({
      id,
      teamId: i % 2 === 0 ? 'team-a' : 'team-b',
    }));
    const enqueueExtractJob = vi.fn((job: { rawEventId: string }) =>
      job.rawEventId === 'e1' ? Promise.reject(new Error('redis down')) : Promise.resolve(),
    );
    const enqueueEmbedJob = vi.fn(() => Promise.resolve());
    const update = vi.fn();
    fakes.update = update;
    fakes.queryResults = [[{ count: 0 }], [], [], rows, [{ id: 'e9', teamId: 'team-a' }]];
    fakes.requireRedisQueue.mockResolvedValue({
      getTranscribeQueue: () => ({ getJobs: vi.fn(() => Promise.resolve([])) }),
      getExtractQueue: () => ({ getJobs: vi.fn(() => Promise.resolve([])) }),
      getEmbedQueue: () => ({ getJobs: vi.fn(() => Promise.resolve([])) }),
      enqueueExtractJob,
      enqueueEmbedJob,
    });
    const isPaused = vi.fn((_teamId: string) => Promise.resolve(false));

    const result = await reconcileOrphanedJobs({
      now: new Date('2026-06-03T12:00:00.000Z'),
      usage: { isPaused, pausedTeamIds: () => [], markPaused: () => undefined },
    });

    expect(result.errors).toEqual(['extract: redis down']);
    // Rows not yet started when the enqueue failed are left for the next run.
    expect(enqueueExtractJob.mock.calls.length).toBeLessThan(rows.length);
    expect(result.extractReenqueued).toBe(enqueueExtractJob.mock.calls.length - 1);
    // A failed stage does not stop the next one.
    expect(result.embedReenqueued).toBe(1);
    // Every counted row, and only those, had an attempt recorded.
    expect(update).toHaveBeenCalledTimes(result.extractReenqueued + result.embedReenqueued);
    // Billing state is read once per workspace in a batch, not once per row.
    expect(isPaused.mock.calls.filter(([teamId]) => teamId === 'team-a')).toHaveLength(2);
  });
});
