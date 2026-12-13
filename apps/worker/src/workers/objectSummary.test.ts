import { expect, vi } from '@timeline/test-support';
import { beforeEach, describe, it } from 'bun:test';
const fakes = vi.hoisted(() => ({
  generateAndStoreObjectSummary: vi.fn(),
  withTeam: vi.fn(),
  runWorkerBilling: vi.fn(
    async (
      _db: unknown,
      _teamId: string,
      _operationClass: string,
      fn: () => Promise<unknown>,
      _options?: { operationId?: string },
    ) => fn(),
  ),
  Worker: vi.fn((..._args: unknown[]) => ({ on: vi.fn() })),
}));

await vi.mock(
  import.meta.resolve('@timeline/shared'),
  () => ({
    queue: {
      QUEUE_NAMES: { objectSummary: 'object-summary' },
      getQueueRedisConnection: vi.fn(),
    },
  }),
  () => import('@timeline/shared'),
);

await vi.mock(
  import.meta.resolve('@timeline/shared/objects'),
  async () => ({
    ...(await import('@timeline/shared/objects')),
    generateAndStoreObjectSummary: fakes.generateAndStoreObjectSummary,
  }),
  () => import('@timeline/shared/objects'),
);

await vi.mock(
  import.meta.resolve('@timeline/shared/team-scope'),
  () => ({
    withTeam: fakes.withTeam,
  }),
  () => import('@timeline/shared/team-scope'),
);

await vi.mock(
  import.meta.resolve('bullmq'),
  async () => ({
    ...(await import('bullmq')),
    Worker: fakes.Worker,
  }),
  () => import('bullmq'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/queue'),
  async () => ({ ...(await import('@timeline/shared/queue')), getQueueRedisConnection: vi.fn() }),
  () => import('@timeline/shared/queue'),
);
await vi.mock(
  import.meta.resolve('#src/monitoring.js'),
  async () => ({
    ...(await import('#src/monitoring.js')),
    captureWorkerJobFailure: vi.fn(),
  }),
  () => import('#src/monitoring.js'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/platform-admin/runtime'),
  async () => ({
    ...(await import('@timeline/shared/platform-admin/runtime')),
    runGuardedJob: (_data: unknown, fn: () => Promise<unknown>) => fn(),
  }),
  () => import('@timeline/shared/platform-admin/runtime'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/billing'),
  async () => ({
    ...(await import('@timeline/shared/billing')),
    runWorkerBilling: fakes.runWorkerBilling,
  }),
  () => import('@timeline/shared/billing'),
);

const { objectSummaryBillingJobId, processObjectSummaryJob, startObjectSummaryWorker } =
  await import('#src/workers/objectSummary.js');

describe('object summary worker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fakes.withTeam.mockReturnValue({ teamId: 'team-1' });
  });

  it('generates summaries with an internal team scope', async () => {
    fakes.generateAndStoreObjectSummary.mockResolvedValue({ status: 'ready' });

    await expect(
      processObjectSummaryJob(
        { db: {} as never },
        { teamId: 'team-1', objectId: 'object-1', trigger: 'manual' },
      ),
    ).resolves.toEqual({ status: 'ready' });

    expect(fakes.withTeam).toHaveBeenCalledWith(
      {},
      'team-1',
      '00000000-0000-0000-0000-000000000000',
      { skipMembershipCheck: true },
    );
    expect(fakes.generateAndStoreObjectSummary).toHaveBeenCalledWith(
      {},
      { teamId: 'team-1' },
      'object-1',
      { trigger: 'manual' },
    );
  });

  it('returns persisted failed generations without retrying deterministic failures', async () => {
    fakes.generateAndStoreObjectSummary.mockResolvedValue({
      status: 'failed',
      reason: 'invalid_source_ref',
      retryable: false,
    });

    await expect(
      processObjectSummaryJob({ db: {} as never }, { teamId: 'team-1', objectId: 'object-1' }),
    ).resolves.toEqual({ status: 'failed', reason: 'invalid_source_ref', retryable: false });
  });

  it('bills each object-summary generation separately and reuses that id on retry', async () => {
    const stableId = 'object-summary|team-1|object-1';
    const firstGeneration = 1_700_000_000_000;
    const refreshGeneration = 1_700_000_111_000;
    expect(objectSummaryBillingJobId({ id: stableId, timestamp: firstGeneration })).toBe(
      `${stableId}:${String(firstGeneration)}`,
    );
    expect(objectSummaryBillingJobId({ id: stableId, timestamp: firstGeneration })).toBe(
      objectSummaryBillingJobId({ id: stableId, timestamp: firstGeneration }),
    );
    expect(objectSummaryBillingJobId({ id: stableId, timestamp: refreshGeneration })).toBe(
      `${stableId}:${String(refreshGeneration)}`,
    );

    fakes.generateAndStoreObjectSummary.mockResolvedValue({ status: 'ready' });
    startObjectSummaryWorker({ db: {} as never });
    const processor = fakes.Worker.mock.calls[0]?.[1] as
      | ((
          job: {
            id: string;
            timestamp: number;
            attemptsMade: number;
            data: { teamId: string; objectId: string };
            moveToDelayed: (timestamp: number, token?: string) => Promise<void>;
          },
          token?: string,
        ) => Promise<unknown>)
      | undefined;
    if (!processor) throw new Error('object summary worker did not register a processor');
    const moveToDelayed = vi.fn(() => Promise.resolve());
    await processor(
      {
        id: stableId,
        timestamp: firstGeneration,
        attemptsMade: 1,
        data: { teamId: 'team-1', objectId: 'object-1' },
        moveToDelayed,
      },
      'retry-token',
    );
    await processor(
      {
        id: stableId,
        timestamp: refreshGeneration,
        attemptsMade: 0,
        data: { teamId: 'team-1', objectId: 'object-1' },
        moveToDelayed,
      },
      'refresh-token',
    );

    const billedIds = fakes.runWorkerBilling.mock.calls.map((call) => call[4]?.operationId);
    expect(billedIds).toEqual([
      `summary:${stableId}:${String(firstGeneration)}`,
      `summary:${stableId}:${String(refreshGeneration)}`,
    ]);
  });

  it('propagates billing admission so a busy costly-worker slot can delay the job', async () => {
    const { BillingAdmissionError } = await import('@timeline/shared/billing');
    const admission = new BillingAdmissionError('costly_worker_busy');
    fakes.generateAndStoreObjectSummary.mockRejectedValue(admission);

    await expect(
      processObjectSummaryJob({ db: {} as never }, { teamId: 'team-1', objectId: 'object-1' }),
    ).rejects.toBe(admission);
  });

  it('throws retryable failed generations so BullMQ can retry transient failures', async () => {
    fakes.generateAndStoreObjectSummary.mockResolvedValue({
      status: 'failed',
      reason: 'provider unavailable',
      retryable: true,
    });

    await expect(
      processObjectSummaryJob({ db: {} as never }, { teamId: 'team-1', objectId: 'object-1' }),
    ).rejects.toThrow('provider unavailable');
  });
});
