import { BillingAdmissionError } from '@timeline/shared/billing';
import { expect, vi } from '@timeline/test-support';
import { UnrecoverableError } from 'bullmq';
import { beforeEach, it } from 'bun:test';

const failRequest = vi.fn(() => Promise.resolve());
const billing = vi.fn(() => Promise.resolve());
let processor: () => Promise<void>;

await vi.mock(
  import.meta.resolve('@timeline/shared'),
  () => ({
    childLogger: () => ({ warn: vi.fn(), error: vi.fn() }),
    queue: {
      QUEUE_NAMES: { boardQualification: 'board-qualification' },
      getQueueRedisConnection: () => ({ set: () => Promise.resolve('OK') }),
    },
  }),
  () => import('@timeline/shared'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/team-scope'),
  () => ({
    withTeam: () => ({
      boardQualification: { failRequest, processRequest: () => Promise.resolve() },
    }),
  }),
  () => import('@timeline/shared/team-scope'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/platform-admin/runtime'),
  () => ({
    runGuardedJob: async (_request: unknown, run: () => Promise<void>) => run(),
  }),
  () => import('@timeline/shared/platform-admin/runtime'),
);
await vi.mock(
  import.meta.resolve('#src/job-runner.js'),
  () => ({
    withWorkerAiBilling: billing,
    startQueueWorker: (definition: { process: () => Promise<void> }) => {
      processor = definition.process;
    },
  }),
  () => import('#src/job-runner.js'),
);
await vi.mock(
  import.meta.resolve('#src/workers/boardQualification-discovery.js'),
  () => ({
    discoverBoardQualificationRequests: () =>
      Promise.resolve([{ id: 'request', teamId: 'team', userId: 'user', version: 3 }]),
  }),
  () => import('#src/workers/boardQualification-discovery.js'),
);
const { startBoardQualificationWorker } = await import('#src/workers/boardQualification.js');

beforeEach(() => {
  vi.clearAllMocks();
  startBoardQualificationWorker({ db: {} as never });
});

it.each([
  new BillingAdmissionError('spend_cap_reached'),
  new UnrecoverableError('spend cap reached'),
])('propagates billing rejection without recording a model failure (%s)', async (error) => {
  billing.mockRejectedValueOnce(error);
  await expect(processor()).rejects.toBe(error);
  expect(failRequest).not.toHaveBeenCalled();
});

it('skips the tick quietly when billing reports costly_worker_busy', async () => {
  billing.mockRejectedValueOnce(new BillingAdmissionError('costly_worker_busy'));
  await processor();
  expect(failRequest).not.toHaveBeenCalled();
});

it('keeps ordinary qualification failures retryable on their request version', async () => {
  billing.mockRejectedValueOnce(new Error('model failure'));
  await processor();
  expect(failRequest).toHaveBeenCalledWith('request', 3);
});

it('leaves a request waiting while its workspace has AI usage paused', async () => {
  startBoardQualificationWorker({
    db: {} as never,
    usage: {
      isPaused: () => Promise.resolve(true),
      pausedTeamIds: () => ['team'],
      markPaused: () => undefined,
    },
  });
  await processor();
  expect(billing).not.toHaveBeenCalled();
  expect(failRequest).not.toHaveBeenCalled();
});
