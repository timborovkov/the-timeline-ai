import { BillingAdmissionError } from '@timeline/shared/billing';
import { expect, vi } from '@timeline/test-support';
import { beforeEach, describe, it } from 'bun:test';

/** Business intent: a busy-worker billing rejection defers classification instead of failing it. */

type Processor = (
  job: { data: unknown; attemptsMade: number; opts: { attempts: number } },
  context: { defer: (delayMs: number) => Promise<never> },
) => Promise<unknown>;

const fakes = vi.hoisted(() => ({
  classify: vi.fn(),
  fail: vi.fn(),
  definition: { process: undefined as Processor | undefined },
}));

await vi.mock(
  import.meta.resolve('@timeline/shared'),
  () => ({
    llm: { TIMELINE_MODELS: { taskCategorization: { id: 'test-model' } } },
    queue: {
      QUEUE_NAMES: { taskCategory: 'task-category' },
      getQueueRedisConnection: () => ({ incr: () => Promise.resolve(1), expire: vi.fn() }),
      enqueueTaskCategoryJob: vi.fn(),
    },
  }),
  () => import('@timeline/shared'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/task-categories'),
  () => ({ classifyTaskCategory: fakes.classify }),
  () => import('@timeline/shared/task-categories'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/team-scope'),
  () => ({
    withTeam: () => ({
      objects: {
        getTaskCategoryClassificationInput: () =>
          Promise.resolve({
            packet: { title: 'Build API' },
            requestedInputHash: 'hash-1',
            inputHash: 'hash-1',
          }),
        failTaskCategoryClassification: fakes.fail,
      },
    }),
  }),
  () => import('@timeline/shared/team-scope'),
);
await vi.mock(
  import.meta.resolve('#src/job-runner.js'),
  () => ({
    startQueueWorker: (definition: { process: Processor }) => {
      fakes.definition.process = definition.process;
      return {};
    },
  }),
  () => import('#src/job-runner.js'),
);

const { resetEnvForTests } = await import('@timeline/shared/env');
const { startTaskCategoryWorker } = await import('#src/workers/taskCategory.js');

const LAST_ATTEMPT = {
  data: { teamId: 'team-1', taskId: 'task-1', inputHash: 'hash-1', trigger: 'create' },
  attemptsMade: 2,
  opts: { attempts: 3 },
};

describe('task category worker on its last attempt', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.TASK_CATEGORY_DISABLED;
    delete process.env.TASK_CATEGORY_CLASSIFICATION_ENABLED;
    delete process.env.TASK_CATEGORY_WORKER_ENABLED;
    resetEnvForTests();
    startTaskCategoryWorker({ db: {} as never });
  });

  it('leaves the classification pending when billing reports a busy worker', async () => {
    const busy = new BillingAdmissionError('costly_worker_busy');
    fakes.classify.mockRejectedValue(busy);

    await expect(fakes.definition.process?.(LAST_ATTEMPT, { defer: vi.fn() })).rejects.toBe(busy);
    expect(fakes.fail).not.toHaveBeenCalled();
  });

  it('marks the classification failed when billing refuses the work outright', async () => {
    fakes.classify.mockRejectedValue(new BillingAdmissionError('usage_limit_reached'));

    await expect(fakes.definition.process?.(LAST_ATTEMPT, { defer: vi.fn() })).rejects.toThrow();
    expect(fakes.fail).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: 'task-1', inputHash: 'hash-1' }),
    );
  });

  it('marks the classification failed when the model itself fails', async () => {
    fakes.classify.mockRejectedValue(new Error('model unavailable'));

    await expect(fakes.definition.process?.(LAST_ATTEMPT, { defer: vi.fn() })).rejects.toThrow(
      'model unavailable',
    );
    expect(fakes.fail).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: 'task-1', inputHash: 'hash-1' }),
    );
  });
});
