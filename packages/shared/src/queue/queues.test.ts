import { expect } from '@timeline/test-support';
import { vi, freshModuleUrl } from '@timeline/test-support';
import { beforeEach, describe, it } from 'bun:test';

import {
  planDriveSync,
  driveSyncIntentKind,
  driveTargetCompletesFeedRecovery,
} from '#src/integrations/google-drive-scheduling.js';
import type * as TestModule1 from '#src/queue/index.js';

/**
 * Queue contract tests. The product relies on job payloads and retry policy
 * staying stable across web routes, workers, and recovery scripts; BullMQ and
 * Redis are mocked so these assertions cover our wrapper boundary only.
 */

const fakes = vi.hoisted(() => ({
  queues: [] as FakeQueue[],
  redisInstances: [] as unknown[],
}));

interface AddCall {
  name: string;
  data: unknown;
  opts?: unknown;
}

interface SchedulerCall {
  id: string;
  repeatOpts: unknown;
  template?: unknown;
}

class FakeJob {
  private queue: FakeQueue;
  id: string;
  constructor(queue: FakeQueue, id: string) {
    this.queue = queue;
    this.id = id;
  }

  timestamp = Date.now();
  get delay() {
    return this.queue.jobDelays.get(this.id) ?? 0;
  }
  changeDelay = vi.fn((delay: number) => {
    this.queue.jobDelays.set(this.id, delay);
    return Promise.resolve();
  });
  getState = vi.fn(() => {
    if (this.queue.stateReadFailures.has(this.id)) {
      return Promise.reject(new Error('state read failed'));
    }
    return Promise.resolve(this.queue.jobStates.get(this.id) ?? 'waiting');
  });
  retry = vi.fn((_state: string, _options: unknown) => {
    this.queue.retriedJobs.push(this.id);
    this.queue.jobStates.set(this.id, 'waiting');
    return Promise.resolve();
  });
  remove = vi.fn(() => {
    if (this.queue.removeFailures.has(this.id)) {
      return Promise.reject(new Error('remove failed'));
    }
    this.queue.jobs.delete(this.id);
    this.queue.jobStates.delete(this.id);
    return Promise.resolve();
  });
}

class FakeQueue {
  name: string;
  options: Record<string, unknown>;
  jobs = new Set<string>();
  retriedJobs: string[] = [];
  jobStates = new Map<string, string>();
  jobDelays = new Map<string, number>();
  stateReadFailures = new Set<string>();
  removeFailures = new Set<string>();
  failAfterAcceptOnce = false;
  add = vi.fn<
    (name: string, data: unknown, opts?: { delay?: number; jobId?: string }) => Promise<void>
  >((name, data, opts) => {
    this.addCalls.push({ name, data, opts });
    if (opts?.jobId) {
      this.jobs.add(opts.jobId);
      this.jobStates.set(opts.jobId, opts.delay ? 'delayed' : 'waiting');
      this.jobDelays.set(opts.jobId, opts.delay ?? 0);
    }
    if (this.failAfterAcceptOnce) {
      this.failAfterAcceptOnce = false;
      return Promise.reject(new Error('Redis connection dropped after accept'));
    }
    return Promise.resolve();
  });
  addBulk = vi.fn(async (jobs: AddCall[]) => {
    for (const job of jobs) await this.add(job.name, job.data);
  });
  upsertJobScheduler = vi.fn((id: string, repeatOpts: unknown, template?: unknown) => {
    this.schedulerCalls.push({ id, repeatOpts, template });
    return Promise.resolve();
  });
  removeJobScheduler = vi.fn(() => Promise.resolve(true));
  removeRepeatable = vi.fn(() => Promise.resolve(true));
  getJob = vi.fn((jobId: string) =>
    Promise.resolve(this.jobs.has(jobId) ? new FakeJob(this, jobId) : null),
  );
  addCalls: AddCall[] = [];
  schedulerCalls: SchedulerCall[] = [];
  close = vi.fn(() => Promise.resolve());

  constructor(name: string, options: Record<string, unknown>) {
    this.name = name;
    this.options = options;
    fakes.queues.push(this);
  }
}

await vi.mock(
  import.meta.resolve('bullmq'),
  () => ({ Queue: FakeQueue }),
  () => import('bullmq'),
);
await vi.mock(
  import.meta.resolve('ioredis'),
  () => ({
    default: class FakeRedis {
      url: string;
      options: Record<string, unknown>;
      constructor(url: string, options: Record<string, unknown>) {
        this.url = url;
        this.options = options;
        fakes.redisInstances.push(this);
      }
      on = vi.fn(() => this);
      quit = vi.fn(() => Promise.resolve());
    },
  }),
  () => import('ioredis'),
);

async function importQueues() {
  process.env.AUTH_SECRET = 'test-secret-at-least-sixteen-characters';
  process.env.DATABASE_URL = 'postgres://test:test@localhost:5432/test';
  process.env.REDIS_URL = 'redis://localhost:6379';
  return import(freshModuleUrl(import.meta.resolve('./index.js'))) as Promise<typeof TestModule1>;
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  fakes.queues = [];
  fakes.redisInstances = [];
});

describe('queue wrappers', () => {
  it('bounds Slack ingress retries and retains receipts for provider redelivery', async () => {
    const queues = await importQueues();
    const queue = queues.getSlackInboundQueue() as unknown as FakeQueue;
    expect(queue.options.defaultJobOptions).toEqual({
      attempts: 5,
      backoff: { type: 'exponential', delay: 5000 },
      removeOnComplete: { age: 24 * 3600 },
      removeOnFail: { age: 24 * 3600 },
    });
    await queues.closeTimelineQueue(queues.QUEUE_NAMES.slackInbound);
    expect(queue.close).toHaveBeenCalledOnce();
  });
  it.each(['waiting', 'active', 'delayed', 'completed'])(
    'keeps %s email audio jobs instead of creating replacements',
    async (state) => {
      const queues = await importQueues();
      const data = { rawEventId: 'event-1', teamId: 'team-1', audioKey: 'audio' };
      await queues.enqueueTranscribeJob(data, { deduplicate: true });
      const queue = queues.getTranscribeQueue() as unknown as FakeQueue;
      queue.jobStates.set('email-audio-team-1-event-1', state);
      await queues.enqueueTranscribeJob(data, { deduplicate: true });
      expect(queue.addCalls).toHaveLength(1);
      expect(queue.retriedJobs).toEqual([]);
    },
  );
  it('deduplicates email audio across lost acknowledgements and retries only failed jobs', async () => {
    const queues = await importQueues();
    const data = { rawEventId: 'event-1', teamId: 'team-1', audioKey: 'audio' };
    const queue = queues.getTranscribeQueue() as unknown as FakeQueue;
    queue.failAfterAcceptOnce = true;
    await expect(queues.enqueueTranscribeJob(data, { deduplicate: true })).rejects.toThrow(
      'Redis connection',
    );
    const jobId = 'email-audio-team-1-event-1';
    await queues.enqueueTranscribeJob(data, { deduplicate: true });
    expect(queue.addCalls).toHaveLength(1);
    expect(queue.retriedJobs).toEqual([]);
    queue.jobStates.set(jobId, 'failed');
    await queues.enqueueTranscribeJob(data, { deduplicate: true });
    expect(queue.retriedJobs).toEqual([jobId]);
    expect(queue.addCalls).toHaveLength(1);
    queue.jobs.delete(jobId);
    await queues.enqueueTranscribeJob(data, { deduplicate: true });
    expect(queue.addCalls).toHaveLength(2);
    expect(queue.addCalls[1]?.opts).toEqual({ jobId });
  });

  it('deduplicates inbound email IDs with bounded retries and operator retention', async () => {
    const queues = await importQueues();
    const emailId = '11111111-1111-4111-8111-111111111111';
    await queues.enqueueEmailInboundJob({ emailId });
    await queues.enqueueEmailInboundJob({ emailId });
    const queue = fakes.queues[0];
    expect(queue?.name).toBe('email-inbound');
    expect(queue?.options).toMatchObject({
      defaultJobOptions: {
        attempts: 8,
        backoff: { type: 'exponential', delay: 30_000 },
        removeOnComplete: { age: 86400 },
        removeOnFail: { age: 604800 },
      },
    });
    expect(queue?.jobs.size).toBe(1);
    expect(queue?.addCalls[0]).toEqual({
      name: 'receive',
      data: { emailId },
      opts: { jobId: `resend-${emailId}` },
    });
    await queues.closeTimelineQueue(queues.QUEUE_NAMES.emailInbound);
    expect(queue?.close).toHaveBeenCalledOnce();
  });

  it('deduplicates website scan jobs per selection and keeps page text out of Redis', async () => {
    const queues = await importQueues();
    const data = {
      teamId: '11111111-1111-4111-8111-111111111111',
      userId: '22222222-2222-4222-8222-222222222222',
      scanId: '33333333-3333-4333-8333-333333333333',
    };
    await queues.enqueueWebsiteScanJob(data);
    await queues.enqueueWebsiteScanJob(data);
    const queue = fakes.queues.find((item) => item.name === 'website-scan');
    expect(queue?.options).toMatchObject({
      defaultJobOptions: {
        attempts: 4,
        backoff: { type: 'website-retry', delay: 5_000 },
        removeOnComplete: { age: 86400 },
        removeOnFail: { age: 604800 },
      },
    });
    expect(queue?.jobs.size).toBe(1);
    expect(queue?.addCalls[0]).toEqual({
      name: 'scan',
      data,
      opts: { jobId: `website-scan-${data.teamId}-${data.scanId}`, removeOnComplete: true },
    });
    await queues.closeTimelineQueue(queues.QUEUE_NAMES.websiteScan);
    expect(queue?.close).toHaveBeenCalledOnce();
  });

  it('revives a retained stalled website job and replaces a pre-rollout completed receipt', async () => {
    const queues = await importQueues();
    const data = { teamId: 'team', userId: 'user', scanId: 'scan' };
    await queues.enqueueWebsiteScanJob(data);
    const queue = fakes.queues.find((item) => item.name === 'website-scan');
    if (!queue) throw new Error('Missing website queue');
    const id = 'website-scan-team-scan';
    queue.jobStates.set(id, 'failed');
    await queues.enqueueWebsiteScanJob(data);
    expect(queue.retriedJobs).toEqual([]);
    expect(queue.addCalls).toHaveLength(2);
    queue.jobStates.set(id, 'completed');
    await queues.enqueueWebsiteScanJob(data);
    expect(queue.addCalls).toHaveLength(3);
    expect(queue.jobStates.get(id)).toBe('waiting');
  });

  it('constructs core queues with stable names and retry/backoff defaults', async () => {
    const queues = await importQueues();

    await queues.enqueueExtractJob({
      rawEventId: '11111111-1111-4111-8111-111111111111',
      teamId: '22222222-2222-4222-8222-222222222222',
    });
    await queues.enqueueSuggestionJob({
      rawEventId: '11111111-1111-4111-8111-111111111111',
      teamId: '22222222-2222-4222-8222-222222222222',
    });
    await queues.enqueueDocumentExtractJob({
      documentVersionId: '33333333-3333-4333-8333-333333333333',
      teamId: '22222222-2222-4222-8222-222222222222',
    });

    expect(fakes.queues.map((queue) => queue.name)).toEqual([
      'extract',
      'suggestions',
      'document-extract',
    ]);
    expect(fakes.queues[0]?.options).toMatchObject({
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 2000 },
        removeOnComplete: { age: 3600, count: 1000 },
        removeOnFail: { age: 86400 },
      },
    });
    expect(fakes.queues[1]?.options).toMatchObject({
      defaultJobOptions: { attempts: 3, backoff: { type: 'exponential', delay: 3000 } },
    });
    expect(fakes.queues[2]?.options).toMatchObject({
      defaultJobOptions: { attempts: 3, backoff: { type: 'exponential', delay: 5000 } },
    });
    expect(fakes.queues[0]?.addCalls[0]).toMatchObject({ name: 'extract' });
    expect(fakes.queues[1]?.addCalls[0]).toMatchObject({ name: 'suggestions' });
    expect(fakes.queues[2]?.addCalls[0]).toMatchObject({ name: 'document-extract' });
  }, 20_000);

  it('dedupes Drive transient extract jobs by extract id', async () => {
    const queues = await importQueues();
    const data = {
      kind: 'drive_transient' as const,
      teamId: '22222222-2222-4222-8222-222222222222',
      integrationId: '11111111-1111-4111-8111-111111111111',
      fileId: 'file-1',
      extractId: 'extract-1',
      objectKey: 'drive-transient/source',
      resultObjectKey: 'drive-transient/result.json',
      contentType: 'application/pdf',
      filename: 'Notes.pdf',
    };

    await queues.enqueueDocumentExtractJob(data);
    await queues.enqueueDocumentExtractJob(data);

    expect(fakes.queues[0]?.name).toBe('document-extract');
    expect(fakes.queues[0]?.addCalls).toHaveLength(1);
    expect(fakes.queues[0]?.addCalls[0]).toMatchObject({
      name: 'document-extract',
      opts: {
        jobId:
          'document-extract|drive-transient|11111111-1111-4111-8111-111111111111|file-1|extract-1',
      },
    });
  });

  it('replaces a retained completed Drive transient extract so a dropped handoff can resume', async () => {
    const queues = await importQueues();
    const data = {
      kind: 'drive_transient' as const,
      teamId: '22222222-2222-4222-8222-222222222222',
      integrationId: '11111111-1111-4111-8111-111111111111',
      fileId: 'file-1',
      extractId: 'extract-1',
      objectKey: 'drive-transient/source',
      resultObjectKey: 'drive-transient/result.json',
      contentType: 'application/pdf',
      filename: 'Notes.pdf',
    };
    const jobId =
      'document-extract|drive-transient|11111111-1111-4111-8111-111111111111|file-1|extract-1';

    await queues.enqueueDocumentExtractJob(data);
    const extractQueue = fakes.queues[0];
    extractQueue?.jobStates.set(jobId, 'completed');
    await queues.enqueueDocumentExtractJob(data);

    expect(extractQueue?.addCalls).toHaveLength(2);
    expect(extractQueue?.addCalls[1]).toMatchObject({
      name: 'document-extract',
      opts: { jobId },
    });
  });

  it('keeps worker-idempotent queues free of jobId dedupe but uses explicit ids where required', async () => {
    const queues = await importQueues();

    await queues.enqueueTranscribeJob({
      rawEventId: '11111111-1111-4111-8111-111111111111',
      teamId: '22222222-2222-4222-8222-222222222222',
      audioKey: 'audio/key.webm',
    });
    await queues.enqueueEmbedJob({
      rawEventId: '11111111-1111-4111-8111-111111111111',
      teamId: '22222222-2222-4222-8222-222222222222',
    });
    await queues.enqueueTeamExportJob({
      teamExportId: '44444444-4444-4444-8444-444444444444',
      teamId: '22222222-2222-4222-8222-222222222222',
      requestedByUserId: '55555555-5555-4555-8555-555555555555',
    });

    expect(fakes.queues[0]?.addCalls[0]?.opts).toBeUndefined();
    expect(fakes.queues[1]?.addCalls[0]?.opts).toBeUndefined();
    expect(fakes.queues[1]?.options).toMatchObject({
      defaultJobOptions: {
        attempts: 6,
        backoff: { type: 'exponential', delay: 10_000 },
      },
    });
    expect(fakes.queues[2]?.addCalls[0]).toMatchObject({
      name: 'team-export',
      opts: { jobId: '44444444-4444-4444-8444-444444444444' },
    });
  });

  it('dedupes webhook delivery processing by delivery id', async () => {
    const queues = await importQueues();

    await queues.enqueueWebhookDeliveryJob({
      deliveryId: '11111111-1111-4111-8111-111111111111',
    });

    expect(fakes.queues[0]?.name).toBe('webhook-delivery');
    expect(fakes.queues[0]?.options).toMatchObject({
      defaultJobOptions: {
        attempts: 5,
        backoff: { type: 'exponential', delay: 2000 },
        removeOnComplete: { age: 3600, count: 1000 },
        removeOnFail: { age: 86400 },
      },
    });
    expect(fakes.queues[0]?.addCalls[0]).toMatchObject({
      name: 'webhook-delivery',
      data: { deliveryId: '11111111-1111-4111-8111-111111111111' },
      opts: { jobId: 'webhook-delivery|11111111-1111-4111-8111-111111111111' },
    });
  });

  it('uses the durable conversation turn UUID as the retryable agent job id', async () => {
    const queues = await importQueues();
    const turnId = '11111111-1111-4111-8111-111111111111';
    const data = {
      turnId,
      teamId: '22222222-2222-4222-8222-222222222222',
      userId: '33333333-3333-4333-8333-333333333333',
    };

    const first = await queues.enqueueConversationAgentJob(data);
    const duplicate = await queues.enqueueConversationAgentJob(data);

    expect(fakes.queues[0]?.name).toBe('conversation-agent');
    expect(fakes.queues[0]?.options).toMatchObject({
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 2000 },
        removeOnComplete: { age: 3600, count: 1000 },
        removeOnFail: { age: 86400 },
      },
    });
    expect(fakes.queues[0]?.addCalls).toEqual([
      {
        name: 'conversation-agent',
        data,
        opts: { jobId: turnId },
      },
    ]);
    expect(first).toEqual({ enqueued: true, jobId: turnId });
    expect(duplicate).toEqual({ enqueued: false, jobId: turnId });

    await queues.closeTimelineQueue(queues.QUEUE_NAMES.conversationAgent);
    expect(fakes.queues[0]?.close).toHaveBeenCalledOnce();
  });

  it('replaces a retained failed conversation-agent job on provider redelivery', async () => {
    const queues = await importQueues();
    const turnId = '11111111-1111-4111-8111-111111111111';
    const data = {
      turnId,
      teamId: '22222222-2222-4222-8222-222222222222',
      userId: '33333333-3333-4333-8333-333333333333',
    };
    await queues.enqueueConversationAgentJob(data);
    const conversationQueue = fakes.queues[0];
    conversationQueue?.jobStates.set(turnId, 'failed');

    await expect(queues.enqueueConversationAgentJob(data)).resolves.toEqual({
      enqueued: true,
      jobId: turnId,
    });
    expect(conversationQueue?.addCalls).toHaveLength(2);
  });

  it('replaces a delayed Drive file job so trailing debounce can extend', async () => {
    const queues = await importQueues();
    const targeted = {
      kind: 'targeted' as const,
      integrationId: '11111111-1111-4111-8111-111111111111',
      teamId: '22222222-2222-4222-8222-222222222222',
      triggeredBy: 'webhook' as const,
      resourceType: 'drive.file',
      externalId: 'file-1',
      reason: 'drive_watch',
    };

    await queues.enqueueIntegrationSyncJob(targeted, { delayMs: 15 * 60_000 });
    await queues.enqueueIntegrationSyncJob(targeted, {
      delayMs: 10 * 60_000,
      replaceDelayed: true,
    });

    expect(fakes.queues[0]?.addCalls).toEqual([
      {
        name: 'integration-sync',
        data: targeted,
        opts: {
          jobId: 'integration-targeted|11111111-1111-4111-8111-111111111111|drive.file|file-1|all',
          delay: 15 * 60_000,
        },
      },
      {
        name: 'integration-sync',
        data: targeted,
        opts: {
          jobId: 'integration-targeted|11111111-1111-4111-8111-111111111111|drive.file|file-1|all',
          delay: 10 * 60_000,
        },
      },
    ]);
  });

  it('gives a lock-blocked Drive file continuation its own job id instead of the debounce id', async () => {
    const queues = await importQueues();
    const originating = {
      kind: 'targeted' as const,
      integrationId: '11111111-1111-4111-8111-111111111111',
      teamId: '22222222-2222-4222-8222-222222222222',
      triggeredBy: 'webhook' as const,
      resourceType: 'drive.file',
      externalId: 'file-1',
      reason: 'drive_watch',
    };
    const continuation = {
      ...originating,
      reason: 'provider_pagination_continuation' as const,
      continuationAttempt: 1,
      continuationHandoffId: '33333333-3333-4333-8333-333333333333',
    };
    const collidingWatchRetry = {
      ...originating,
      continuationAttempt: 1,
      continuationHandoffId: '44444444-4444-4444-8444-444444444444',
    };
    const originatingJobId =
      'integration-targeted|11111111-1111-4111-8111-111111111111|drive.file|file-1|all';

    await queues.enqueueIntegrationSyncJob(originating, { delayMs: 15 * 60_000 });
    const integrationQueue = fakes.queues[0];
    integrationQueue?.jobStates.set(originatingJobId, 'delayed');

    await queues.enqueueIntegrationSyncJob(continuation, { delayMs: 5_000 });
    await queues.enqueueIntegrationSyncJob(collidingWatchRetry, { delayMs: 5_000 });

    expect(integrationQueue?.addCalls).toEqual([
      {
        name: 'integration-sync',
        data: originating,
        opts: { jobId: originatingJobId, delay: 15 * 60_000 },
      },
      {
        name: 'integration-sync',
        data: continuation,
        opts: {
          jobId: 'integration-pagination-continuation|33333333-3333-4333-8333-333333333333',
          delay: 5_000,
        },
      },
      {
        name: 'integration-sync',
        data: collidingWatchRetry,
        opts: {
          jobId: 'integration-pagination-continuation|44444444-4444-4444-8444-444444444444',
          delay: 5_000,
        },
      },
    ]);
  });

  it('keeps capture, feed recovery, and extract-resume intents distinct on the wire', () => {
    const identity = {
      integrationId: 'integration-1',
      teamId: 'team-1',
      ignored: 'private-runtime-detail',
    };
    const capture = planDriveSync(identity, {
      kind: 'file_capture',
      fileId: 'file-1',
      reason: 'drive_watch',
      delayMs: 900_000,
    });
    const resume = planDriveSync(identity, {
      kind: 'extract_resume',
      fileId: 'file-1',
      extractId: 'extract-1',
      triggeredBy: 'drive_extract',
    });
    const feed = planDriveSync(identity, { kind: 'changes_feed' });
    expect(capture.options).toEqual({ delayMs: 900_000, replaceDelayed: true });
    expect(resume.options.replaceDelayed).toBeUndefined();
    expect(resume.task).toEqual({
      integrationId: 'integration-1',
      teamId: 'team-1',
      triggeredBy: 'drive_extract',
      resourceType: 'drive.file',
      externalId: 'file-1',
      reason: 'drive_transient_extract',
      surface: 'extract:extract-1',
    });
    expect(driveTargetCompletesFeedRecovery(capture.task)).toBe(false);
    expect(driveTargetCompletesFeedRecovery(resume.task)).toBe(false);
    expect(driveTargetCompletesFeedRecovery(feed.task)).toBe(true);
    expect(driveSyncIntentKind({ resourceType: 'drive.file', reason: 'legacy-watch' })).toBe(
      'file_capture',
    );
    expect(driveSyncIntentKind({ resourceType: 'github.repo' })).toBeNull();
  });

  it('gives Drive extract resumes an independent identity from the originating drive.file job', async () => {
    const queues = await importQueues();
    const originating = {
      kind: 'targeted' as const,
      integrationId: '11111111-1111-4111-8111-111111111111',
      teamId: '22222222-2222-4222-8222-222222222222',
      triggeredBy: 'webhook',
      resourceType: 'drive.file',
      externalId: 'file-1',
      reason: 'drive_watch',
    };
    const extractId = 'extract-1';
    const resume = {
      kind: 'targeted' as const,
      integrationId: originating.integrationId,
      teamId: originating.teamId,
      triggeredBy: 'drive_extract',
      resourceType: 'drive.file',
      externalId: 'file-1',
      reason: 'drive_transient_extract',
      surface: `extract:${extractId}`,
    };
    const originatingJobId =
      'integration-targeted|11111111-1111-4111-8111-111111111111|drive.file|file-1|all';
    const resumeJobId =
      'integration-drive-extract-resume|11111111-1111-4111-8111-111111111111|file-1|extract%3Aextract-1';

    await queues.enqueueIntegrationSyncJob(originating, { delayMs: 15 * 60_000 });
    const integrationQueue = fakes.queues[0];
    integrationQueue?.jobStates.set(originatingJobId, 'active');

    await queues.enqueueIntegrationSyncJob(resume);
    await queues.enqueueIntegrationSyncJob(resume);

    expect(integrationQueue?.addCalls).toEqual([
      {
        name: 'integration-sync',
        data: originating,
        opts: { jobId: originatingJobId, delay: 15 * 60_000 },
      },
      {
        name: 'integration-sync',
        data: resume,
        opts: { jobId: resumeJobId },
      },
    ]);
  });

  it('keeps lock-retry Drive extract resumes chainable via the continuation handoff id', async () => {
    const queues = await importQueues();
    const extractId = 'extract-1';
    const firstHandoff = {
      kind: 'targeted' as const,
      integrationId: '11111111-1111-4111-8111-111111111111',
      teamId: '22222222-2222-4222-8222-222222222222',
      triggeredBy: 'drive_extract',
      resourceType: 'drive.file',
      externalId: 'file-1',
      reason: 'drive_transient_extract',
      surface: `extract:${extractId}`,
      continuationHandoffId: '33333333-3333-4333-8333-333333333333',
    };
    const successor = {
      ...firstHandoff,
      continuationHandoffId: '44444444-4444-4444-8444-444444444444',
    };

    await queues.enqueueIntegrationSyncJob(firstHandoff);
    fakes.queues[0]?.jobStates.set(
      'integration-drive-extract-resume|11111111-1111-4111-8111-111111111111|file-1|33333333-3333-4333-8333-333333333333',
      'active',
    );
    await queues.enqueueIntegrationSyncJob(successor);

    expect(fakes.queues[0]?.addCalls).toEqual([
      {
        name: 'integration-sync',
        data: firstHandoff,
        opts: {
          jobId:
            'integration-drive-extract-resume|11111111-1111-4111-8111-111111111111|file-1|33333333-3333-4333-8333-333333333333',
        },
      },
      {
        name: 'integration-sync',
        data: successor,
        opts: {
          jobId:
            'integration-drive-extract-resume|11111111-1111-4111-8111-111111111111|file-1|44444444-4444-4444-8444-444444444444',
        },
      },
    ]);
  });

  it('coalesces targeted integration sync bursts by resource while leaving broad syncs undeduped', async () => {
    const queues = await importQueues();
    const targeted = {
      kind: 'targeted' as const,
      integrationId: '11111111-1111-4111-8111-111111111111',
      teamId: '22222222-2222-4222-8222-222222222222',
      triggeredBy: 'webhook',
      resourceType: 'github.repo',
      externalId: 'acme/app',
      reason: 'github_repo_webhook',
    };

    await queues.enqueueIntegrationSyncJob(targeted);
    await queues.enqueueIntegrationSyncJob({ ...targeted, reason: 'duplicate_delivery' });
    await queues.enqueueIntegrationSyncJob({
      kind: 'incremental',
      integrationId: '11111111-1111-4111-8111-111111111111',
      teamId: '22222222-2222-4222-8222-222222222222',
      triggeredBy: 'tick',
    });
    await queues.enqueueIntegrationSyncJob({
      kind: 'incremental',
      integrationId: '11111111-1111-4111-8111-111111111111',
      teamId: '22222222-2222-4222-8222-222222222222',
      triggeredBy: 'tick',
    });

    expect(fakes.queues[0]?.name).toBe('integration-sync');
    expect(fakes.queues[0]?.addCalls).toHaveLength(3);
    expect(fakes.queues[0]?.addCalls[0]).toMatchObject({
      name: 'integration-sync',
      data: targeted,
      opts: {
        jobId:
          'integration-targeted|11111111-1111-4111-8111-111111111111|github.repo|acme%2Fapp|all',
      },
    });
    expect(fakes.queues[0]?.addCalls[1]).toMatchObject({
      name: 'integration-sync',
    });
    expect(fakes.queues[0]?.addCalls[1]?.data).toMatchObject({ kind: 'incremental' });
    expect(fakes.queues[0]?.addCalls[1]?.opts).toBeUndefined();
    expect(fakes.queues[0]?.addCalls[2]).toMatchObject({
      name: 'integration-sync',
    });
    expect(fakes.queues[0]?.addCalls[2]?.data).toMatchObject({ kind: 'incremental' });
    expect(fakes.queues[0]?.addCalls[2]?.opts).toBeUndefined();
  });

  it('queues one follow-up for changes reported while a sync runs', async () => {
    const queues = await importQueues();
    for (const work of [
      { kind: 'targeted', resourceType: 'github.repo', externalId: 'acme/app' },
      { kind: 'incremental' },
      { kind: 'backfill' },
    ] as const) {
      const data = {
        ...work,
        integrationId: '11111111-1111-4111-8111-111111111111',
        teamId: '22222222-2222-4222-8222-222222222222',
        triggeredBy: 'webhook',
      };
      const jobIds = () =>
        (fakes.queues[0]?.addCalls ?? [])
          .filter((call) => (call.data as { kind: string }).kind === work.kind)
          .map((call) => (call.opts as { jobId: string }).jobId);

      await queues.enqueueIntegrationSyncJob(data);
      await queues.enqueueIntegrationSyncJob(data);
      expect(jobIds()).toHaveLength(1);

      fakes.queues[0]?.jobStates.set(jobIds()[0] ?? '', 'active');
      await queues.enqueueIntegrationSyncJob(data);
      await queues.enqueueIntegrationSyncJob(data);
      expect(new Set(jobIds()).size).toBe(2);
      expect(jobIds()).toHaveLength(2);
    }
  });

  it('keeps provider pagination continuations chainable for the same resource', async () => {
    const queues = await importQueues();
    const continuation = {
      kind: 'targeted' as const,
      integrationId: '11111111-1111-4111-8111-111111111111',
      teamId: '22222222-2222-4222-8222-222222222222',
      triggeredBy: 'reconcile',
      resourceType: 'monday.board',
      externalId: 'board-1',
      reason: 'provider_pagination_continuation',
    };

    await queues.enqueueIntegrationSyncJob(continuation);
    await queues.enqueueIntegrationSyncJob(continuation);
    await queues.enqueueIntegrationSyncJob(continuation, { delayMs: 5_000 });

    expect(fakes.queues[0]?.addCalls).toHaveLength(3);
    expect(fakes.queues[0]?.addCalls[0]?.opts).toBeUndefined();
    expect(fakes.queues[0]?.addCalls[1]?.opts).toBeUndefined();
    expect(fakes.queues[0]?.addCalls[2]?.opts).toEqual({ delay: 5_000 });
  });

  it('treats a replay of an ambiguously accepted durable continuation handoff as idempotent', async () => {
    const queues = await importQueues();
    const continuation = {
      kind: 'targeted' as const,
      integrationId: '11111111-1111-4111-8111-111111111111',
      teamId: '22222222-2222-4222-8222-222222222222',
      triggeredBy: 'reconcile',
      resourceType: 'github.repo',
      externalId: 'acme/app',
      surface: 'issue_comments',
      reason: 'provider_pagination_continuation',
      continuationHandoffId: '33333333-3333-4333-8333-333333333333',
    };
    queues.getIntegrationSyncQueue();
    const integrationQueue = fakes.queues[0];
    if (!integrationQueue) throw new Error('integration sync queue missing');
    integrationQueue.failAfterAcceptOnce = true;

    await expect(queues.enqueueIntegrationSyncJob(continuation as never)).rejects.toThrow(
      'Redis connection dropped after accept',
    );
    await queues.enqueueIntegrationSyncJob(continuation);

    expect(integrationQueue.addCalls).toEqual([
      {
        name: 'integration-sync',
        data: continuation,
        opts: {
          jobId: 'integration-pagination-continuation|33333333-3333-4333-8333-333333333333',
        },
      },
    ]);
  });

  it('keeps Monday handoff delivery idempotent while allowing a successor', async () => {
    const queues = await importQueues();
    const firstHandoff = {
      kind: 'targeted' as const,
      integrationId: '11111111-1111-4111-8111-111111111111',
      teamId: '22222222-2222-4222-8222-222222222222',
      triggeredBy: 'reconcile',
      resourceType: 'monday.item',
      externalId: 'board-1:item-1:update-1',
      reason: 'provider_pagination_continuation',
      continuationHandoffId: '33333333-3333-4333-8333-333333333333',
    };
    const successor = {
      ...firstHandoff,
      continuationHandoffId: '44444444-4444-4444-8444-444444444444',
    };

    await queues.enqueueIntegrationSyncJob(firstHandoff);
    await queues.enqueueIntegrationSyncJob(firstHandoff);
    await queues.enqueueIntegrationSyncJob(successor);

    expect(fakes.queues[0]?.addCalls).toEqual([
      {
        name: 'integration-sync',
        data: firstHandoff,
        opts: {
          jobId: 'integration-pagination-continuation|33333333-3333-4333-8333-333333333333',
        },
      },
      {
        name: 'integration-sync',
        data: successor,
        opts: {
          jobId: 'integration-pagination-continuation|44444444-4444-4444-8444-444444444444',
        },
      },
    ]);
  });

  it('delays a targeted pagination continuation when a provider supplies a retry time', async () => {
    const queues = await importQueues();
    const continuation = {
      kind: 'targeted' as const,
      integrationId: '11111111-1111-4111-8111-111111111111',
      teamId: '22222222-2222-4222-8222-222222222222',
      triggeredBy: 'reconcile',
      resourceType: 'github.repo',
      externalId: 'acme/app',
      reason: 'provider_pagination_continuation',
    };

    await queues.enqueueIntegrationSyncJob(continuation, { delayMs: 60_000 });

    expect(fakes.queues[0]?.addCalls).toEqual([
      {
        name: 'integration-sync',
        data: continuation,
        opts: { delay: 60_000 },
      },
    ]);
  });

  it('keeps GitHub conversation continuations separate by surface', async () => {
    const queues = await importQueues();
    const base = {
      kind: 'targeted' as const,
      integrationId: '11111111-1111-4111-8111-111111111111',
      teamId: '22222222-2222-4222-8222-222222222222',
      triggeredBy: 'reconcile',
      resourceType: 'github.repo',
      externalId: 'acme/app',
      reason: 'provider_pagination_continuation',
    };

    await queues.enqueueIntegrationSyncJob({ ...base, surface: 'issue_comments' });
    await queues.enqueueIntegrationSyncJob({ ...base, surface: 'pr_review_comments' });

    expect(fakes.queues[0]?.addCalls).toEqual([
      { name: 'integration-sync', data: { ...base, surface: 'issue_comments' }, opts: undefined },
      {
        name: 'integration-sync',
        data: { ...base, surface: 'pr_review_comments' },
        opts: undefined,
      },
    ]);
  });

  it('coalesces provider-policy reconciliation while a matching job is pending', async () => {
    const queues = await importQueues();
    const reconcile = {
      kind: 'incremental' as const,
      integrationId: '11111111-1111-4111-8111-111111111111',
      teamId: '22222222-2222-4222-8222-222222222222',
      triggeredBy: 'reconcile',
    };

    await queues.enqueueIntegrationSyncJob(reconcile);
    await queues.enqueueIntegrationSyncJob(reconcile);

    expect(fakes.queues[0]?.addCalls).toHaveLength(1);
    expect(fakes.queues[0]?.addCalls[0]).toMatchObject({
      name: 'integration-sync',
      data: reconcile,
      opts: {
        jobId: 'integration-reconcile|11111111-1111-4111-8111-111111111111',
      },
    });
  });

  it('allows later provider-policy reconciliation after a retained completed job is removed', async () => {
    const queues = await importQueues();
    const reconcile = {
      kind: 'incremental' as const,
      integrationId: '11111111-1111-4111-8111-111111111111',
      teamId: '22222222-2222-4222-8222-222222222222',
      triggeredBy: 'reconcile',
    };

    await queues.enqueueIntegrationSyncJob(reconcile);
    const jobId = (
      fakes.queues[0]?.addCalls[0]?.opts as {
        jobId: string;
      }
    ).jobId;
    fakes.queues[0]?.jobStates.set(jobId, 'completed');
    await queues.enqueueIntegrationSyncJob(reconcile);

    expect(fakes.queues[0]?.addCalls).toHaveLength(2);
    expect(fakes.queues[0]?.addCalls[1]).toMatchObject({
      opts: { jobId },
    });
  });

  it('allows a later targeted integration sync after a retained completed job is removed', async () => {
    const queues = await importQueues();
    const targeted = {
      kind: 'targeted' as const,
      integrationId: '11111111-1111-4111-8111-111111111111',
      teamId: '22222222-2222-4222-8222-222222222222',
      triggeredBy: 'webhook',
      resourceType: 'monday.board',
      externalId: '123456789',
      surface: 'items',
    };

    await queues.enqueueIntegrationSyncJob(targeted);
    const jobId = (
      fakes.queues[0]?.addCalls[0]?.opts as {
        jobId: string;
      }
    ).jobId;
    fakes.queues[0]?.jobStates.set(jobId, 'completed');
    await queues.enqueueIntegrationSyncJob({ ...targeted, triggeredBy: 'reconcile' });

    expect(fakes.queues[0]?.addCalls).toHaveLength(2);
    expect(fakes.queues[0]?.addCalls[1]).toMatchObject({
      opts: { jobId },
    });
    expect(fakes.queues[0]?.addCalls[1]?.data).toMatchObject({ triggeredBy: 'reconcile' });
  });

  it('dedupes delayed conversation review suggestion jobs by review id and suffix', async () => {
    const queues = await importQueues();

    const first = await queues.enqueueSuggestionJob(
      {
        scope: 'conversation_review',
        conversationReviewId: '66666666-6666-4666-8666-666666666666',
        teamId: '22222222-2222-4222-8222-222222222222',
      },
      { delayMs: 600_000, jobIdSuffix: '2026-05-27T10:10:00.000Z' },
    );
    const duplicate = await queues.enqueueSuggestionJob(
      {
        scope: 'conversation_review',
        conversationReviewId: '66666666-6666-4666-8666-666666666666',
        teamId: '22222222-2222-4222-8222-222222222222',
      },
      { delayMs: 600_000, jobIdSuffix: '2026-05-27T10:10:00.000Z' },
    );

    expect(fakes.queues[0]?.addCalls[0]).toMatchObject({
      name: 'suggestions',
      opts: {
        delay: 600_000,
        jobId:
          'conversation-review|66666666-6666-4666-8666-666666666666|2026-05-27T10%3A10%3A00.000Z',
      },
    });
    const jobId = fakes.queues[0]?.addCalls[0]?.opts as { jobId?: string };
    expect(jobId.jobId).not.toContain(':');
    expect(fakes.queues[0]?.addCalls).toHaveLength(1);
    expect(first).toMatchObject({ enqueued: true });
    expect(duplicate).toMatchObject({ enqueued: false });
  });

  it('coalesces GitHub task proposal jobs by work-item id', async () => {
    const queues = await importQueues();
    const data = {
      scope: 'github_task_proposal' as const,
      teamId: '22222222-2222-4222-8222-222222222222',
      integrationId: '33333333-3333-4333-8333-333333333333',
      externalObjectId: 'example-org/cedar-ai#88',
    };
    const first = await queues.enqueueSuggestionJob(data, { delayMs: 8_000 });
    const duplicate = await queues.enqueueSuggestionJob(data, { delayMs: 8_000 });
    expect(fakes.queues[0]?.addCalls).toHaveLength(1);
    expect(fakes.queues[0]?.addCalls[0]).toMatchObject({
      opts: {
        delay: 8_000,
        jobId:
          'github-task-proposal|22222222-2222-4222-8222-222222222222|example-org%2Fcedar-ai%2388',
      },
    });
    expect(first).toMatchObject({ enqueued: true });
    expect(duplicate).toMatchObject({ enqueued: false });
  });

  it('dedupes manual object cleanup suggestion scans by team and trigger', async () => {
    const queues = await importQueues();
    const data = {
      scope: 'object_cleanup' as const,
      teamId: '22222222-2222-4222-8222-222222222222',
      triggeredBy: 'manual',
    };

    const first = await queues.enqueueSuggestionJob(data, { jobIdSuffix: 'manual' });
    const duplicate = await queues.enqueueSuggestionJob(data, { jobIdSuffix: 'manual' });

    expect(fakes.queues[0]?.addCalls[0]).toMatchObject({
      name: 'suggestions',
      opts: {
        jobId: 'object-cleanup|22222222-2222-4222-8222-222222222222|team|manual|manual',
      },
    });
    expect(fakes.queues[0]?.addCalls).toHaveLength(1);
    expect(first).toMatchObject({ enqueued: true });
    expect(duplicate).toMatchObject({ enqueued: false });
  });

  it('replaces retained completed or failed suggestion jobs with the same recovery id', async () => {
    const queues = await importQueues();
    const data = {
      scope: 'conversation_review' as const,
      conversationReviewId: '66666666-6666-4666-8666-666666666666',
      teamId: '22222222-2222-4222-8222-222222222222',
    };

    const first = await queues.enqueueSuggestionJob(data, { jobIdSuffix: 'recovery' });
    const firstJobId = first.jobId;
    if (!firstJobId) throw new Error('expected stable job id');
    fakes.queues[0]?.jobStates.set(firstJobId, 'completed');
    const completedRerun = await queues.enqueueSuggestionJob(data, { jobIdSuffix: 'recovery' });
    fakes.queues[0]?.jobStates.set(firstJobId, 'failed');
    const failedRerun = await queues.enqueueSuggestionJob(data, { jobIdSuffix: 'recovery' });

    expect(first).toMatchObject({ enqueued: true, jobId: firstJobId });
    expect(completedRerun).toMatchObject({ enqueued: true, jobId: firstJobId });
    expect(failedRerun).toMatchObject({ enqueued: true, jobId: firstJobId });
    expect(fakes.queues[0]?.addCalls).toHaveLength(3);
  });

  it('removes a delayed conversation review suggestion job by suffix', async () => {
    const queues = await importQueues();
    const data = {
      scope: 'conversation_review' as const,
      conversationReviewId: '66666666-6666-4666-8666-666666666666',
      teamId: '22222222-2222-4222-8222-222222222222',
    };

    const queued = await queues.enqueueSuggestionJob(data, {
      delayMs: 600_000,
      jobIdSuffix: '2026-05-27T10:10:00.000Z',
    });
    const removed = await queues.removeSuggestionJob(data, {
      jobIdSuffix: '2026-05-27T10:10:00.000Z',
    });
    const rerun = await queues.enqueueSuggestionJob(data, {
      delayMs: 600_000,
      jobIdSuffix: '2026-05-27T10:10:00.000Z',
    });

    expect(removed).toEqual({ removed: true, jobId: queued.jobId });
    expect(rerun).toMatchObject({ enqueued: true, jobId: queued.jobId });
    expect(fakes.queues[0]?.addCalls).toHaveLength(2);
  });

  it('dedupes delayed conversation review jobs queued with legacy colon ids', async () => {
    const queues = await importQueues();
    const data = {
      scope: 'conversation_review' as const,
      conversationReviewId: '66666666-6666-4666-8666-666666666666',
      teamId: '22222222-2222-4222-8222-222222222222',
    };
    const legacyJobId =
      'conversation-review:66666666-6666-4666-8666-666666666666:2026-05-27T10:10:00.000Z';
    const suggestionQueue = queues.getSuggestionQueue() as unknown as FakeQueue;
    suggestionQueue.jobs.add(legacyJobId);
    suggestionQueue.jobStates.set(legacyJobId, 'delayed');

    const duplicate = await queues.enqueueSuggestionJob(data, {
      delayMs: 600_000,
      jobIdSuffix: '2026-05-27T10:10:00.000Z',
    });

    expect(duplicate).toEqual({ enqueued: false, jobId: legacyJobId });
    expect(suggestionQueue.addCalls).toHaveLength(0);
  });

  it('removes delayed conversation review jobs queued with legacy colon ids', async () => {
    const queues = await importQueues();
    const data = {
      scope: 'conversation_review' as const,
      conversationReviewId: '66666666-6666-4666-8666-666666666666',
      teamId: '22222222-2222-4222-8222-222222222222',
    };
    const legacyJobId =
      'conversation-review:66666666-6666-4666-8666-666666666666:2026-05-27T10:10:00.000Z';
    const suggestionQueue = queues.getSuggestionQueue() as unknown as FakeQueue;
    suggestionQueue.jobs.add(legacyJobId);
    suggestionQueue.jobStates.set(legacyJobId, 'delayed');

    const removed = await queues.removeSuggestionJob(data, {
      jobIdSuffix: '2026-05-27T10:10:00.000Z',
    });
    const rerun = await queues.enqueueSuggestionJob(data, {
      delayMs: 600_000,
      jobIdSuffix: '2026-05-27T10:10:00.000Z',
    });

    expect(removed).toEqual({ removed: true, jobId: legacyJobId });
    expect(rerun).toMatchObject({
      enqueued: true,
      jobId:
        'conversation-review|66666666-6666-4666-8666-666666666666|2026-05-27T10%3A10%3A00.000Z',
    });
    expect(suggestionQueue.addCalls).toHaveLength(1);
  });

  it('dedupes raw suggestion jobs only when a suffix is provided', async () => {
    const queues = await importQueues();

    await queues.enqueueSuggestionJob({
      rawEventId: '11111111-1111-4111-8111-111111111111',
      teamId: '22222222-2222-4222-8222-222222222222',
    });
    await queues.enqueueSuggestionJob(
      {
        rawEventId: '11111111-1111-4111-8111-111111111111',
        teamId: '22222222-2222-4222-8222-222222222222',
      },
      { jobIdSuffix: 'recovery:30:all' },
    );

    expect(fakes.queues[0]?.addCalls[0]).toMatchObject({
      name: 'suggestions',
      opts: {},
    });
    expect(fakes.queues[0]?.addCalls[1]).toMatchObject({
      name: 'suggestions',
      opts: {
        jobId: 'raw-event|11111111-1111-4111-8111-111111111111|recovery%3A30%3Aall',
      },
    });
    const jobId = fakes.queues[0]?.addCalls[1]?.opts as { jobId?: string };
    expect(jobId.jobId).not.toContain(':');
  });

  it('queues reconciliation audit and backfill jobs with stable encoded ids', async () => {
    const queues = await importQueues();

    await queues.enqueueReconciliationJob({
      kind: 'evidence_audit',
      teamId: '22222222-2222-4222-8222-222222222222',
      source: 'email',
      limit: 500,
      triggeredBy: 'manual',
    });
    await queues.enqueueReconciliationJob({
      kind: 'evidence_backfill',
      teamId: '22222222-2222-4222-8222-222222222222',
      source: 'email',
      limit: 500,
      pageSize: 100,
      dryRun: true,
      missingOnly: true,
      triggeredBy: 'manual',
    });
    await queues.enqueueReconciliationJob({
      kind: 'scope_reconcile',
      teamId: '22222222-2222-4222-8222-222222222222',
      scope: 'object',
      targetId: '33333333-3333-4333-8333-333333333333',
      triggeredBy: 'manual',
      reason: 'admin_dashboard',
    });

    expect(fakes.queues[0]?.name).toBe('reconciliation');
    expect(fakes.queues[0]?.options).toMatchObject({
      defaultJobOptions: {
        attempts: 2,
        backoff: { type: 'exponential', delay: 10_000 },
      },
    });
    expect(fakes.queues[0]?.addCalls).toEqual([
      expect.objectContaining({
        name: 'reconciliation',
        opts: {
          jobId:
            'evidence_audit|22222222-2222-4222-8222-222222222222|email|500|default-page|audit|audit|manual',
        },
      }),
      expect.objectContaining({
        name: 'reconciliation',
        opts: {
          jobId:
            'evidence_backfill|22222222-2222-4222-8222-222222222222|email|500|100|true|true|manual',
        },
      }),
      expect.objectContaining({
        name: 'reconciliation',
        opts: {
          jobId:
            'scope_reconcile|22222222-2222-4222-8222-222222222222|object|33333333-3333-4333-8333-333333333333|manual|admin_dashboard|default-planner-replay|missing|all-sources|unbounded-start|unbounded-end',
        },
      }),
    ]);
  });

  it('coalesces reconciliation jobs while a matching job is pending', async () => {
    const queues = await importQueues();
    const audit = {
      kind: 'evidence_audit' as const,
      teamId: '22222222-2222-4222-8222-222222222222',
      source: 'email' as const,
      limit: 500,
      triggeredBy: 'manual',
    };

    await queues.enqueueReconciliationJob(audit);
    await queues.enqueueReconciliationJob(audit);

    expect(fakes.queues[0]?.addCalls).toHaveLength(1);
    expect(fakes.queues[0]?.addCalls[0]).toMatchObject({
      name: 'reconciliation',
      data: audit,
    });
  });

  it('allows later reconciliation after a retained completed job is removed', async () => {
    const queues = await importQueues();
    const audit = {
      kind: 'evidence_audit' as const,
      teamId: '22222222-2222-4222-8222-222222222222',
      source: 'email' as const,
      limit: 500,
      triggeredBy: 'manual',
    };

    await queues.enqueueReconciliationJob(audit);
    const jobId = (
      fakes.queues[0]?.addCalls[0]?.opts as {
        jobId: string;
      }
    ).jobId;
    fakes.queues[0]?.jobStates.set(jobId, 'completed');
    await queues.enqueueReconciliationJob(audit);

    expect(fakes.queues[0]?.addCalls).toHaveLength(2);
    expect(fakes.queues[0]?.addCalls[1]).toMatchObject({
      name: 'reconciliation',
      data: audit,
      opts: { jobId },
    });
  });

  it('dedupes object summary jobs by team and object id', async () => {
    const queues = await importQueues();
    const data = {
      teamId: '22222222-2222-4222-8222-222222222222',
      objectId: '77777777-7777-4777-8777-777777777777',
      trigger: 'auto' as const,
    };

    const first = await queues.enqueueObjectSummaryJob(data, { delayMs: 120_000 });
    const duplicate = await queues.enqueueObjectSummaryJob(data, { delayMs: 120_000 });

    expect(fakes.queues[0]?.name).toBe('object-summary');
    expect(fakes.queues[0]?.addCalls[0]).toMatchObject({
      name: 'object-summary',
      data,
      opts: {
        delay: 120_000,
        jobId:
          'object-summary|22222222-2222-4222-8222-222222222222|77777777-7777-4777-8777-777777777777',
      },
    });
    expect(first).toMatchObject({ enqueued: true });
    expect(duplicate).toMatchObject({ enqueued: false, jobId: first.jobId });
  });

  it('brings a delayed object summary refresh forward, but never pushes it back', async () => {
    const queues = await importQueues();
    const data = {
      teamId: '22222222-2222-4222-8222-222222222222',
      objectId: '77777777-7777-4777-8777-777777777777',
      trigger: 'auto' as const,
    };

    const { jobId } = await queues.enqueueObjectSummaryJob(data, { delayMs: 600_000 });
    await queues.enqueueObjectSummaryJob(data, { delayMs: 120_000 });
    expect(fakes.queues[0]?.jobDelays.get(jobId)).toBe(120_000);

    await queues.enqueueObjectSummaryJob(data, { delayMs: 600_000 });
    expect(fakes.queues[0]?.jobDelays.get(jobId)).toBe(120_000);
    expect(fakes.queues[0]?.addCalls).toHaveLength(1);
  });

  it('brings a delayed follow-up summary refresh forward while a run is active', async () => {
    const queues = await importQueues();
    const data = {
      teamId: '22222222-2222-4222-8222-222222222222',
      objectId: '77777777-7777-4777-8777-777777777777',
      trigger: 'auto' as const,
    };

    const running = await queues.enqueueObjectSummaryJob(data);
    fakes.queues[0]?.jobStates.set(running.jobId, 'active');
    const followup = await queues.enqueueObjectSummaryJob(data, { delayMs: 600_000 });
    await queues.enqueueObjectSummaryJob(data, { delayMs: 120_000 });

    expect(fakes.queues[0]?.jobDelays.get(followup.jobId)).toBe(120_000);
  });

  it('enqueues new task category jobs', async () => {
    const queues = await importQueues();
    const data = {
      teamId: '22222222-2222-4222-8222-222222222222',
      taskId: '77777777-7777-4777-8777-777777777777',
      inputHash: 'packet-hash-v1',
      trigger: 'create' as const,
    };

    await expect(queues.enqueueTaskCategoryJob(data)).resolves.toMatchObject({ enqueued: true });
    expect(fakes.queues[0]?.addCalls).toHaveLength(1);
  });

  it('dedupes task category jobs by packet hash and replaces retained terminal jobs', async () => {
    const queues = await importQueues();
    const data = {
      teamId: '22222222-2222-4222-8222-222222222222',
      taskId: '77777777-7777-4777-8777-777777777777',
      inputHash: 'packet-hash-v1',
      trigger: 'create' as const,
    };

    const first = await queues.enqueueTaskCategoryJob(data);
    const duplicate = await queues.enqueueTaskCategoryJob(data);
    expect(first).toMatchObject({ enqueued: true });
    expect(duplicate).toMatchObject({ enqueued: false, jobId: first.jobId });
    expect(fakes.queues[0]?.addCalls[0]).toMatchObject({
      name: 'task-category',
      data,
      opts: {
        jobId:
          'task-category|22222222-2222-4222-8222-222222222222|77777777-7777-4777-8777-777777777777|packet-hash-v1',
      },
    });

    fakes.queues[0]?.jobStates.set(first.jobId, 'failed');
    const retry = await queues.enqueueTaskCategoryJob({ ...data, trigger: 'retry' });
    expect(retry).toMatchObject({ enqueued: true, jobId: first.jobId });
    expect(fakes.queues[0]?.addCalls).toHaveLength(2);
  });

  it('fails a task category retry when terminal job removal fails', async () => {
    const queues = await importQueues();
    const data = {
      teamId: '22222222-2222-4222-8222-222222222222',
      taskId: '77777777-7777-4777-8777-777777777777',
      inputHash: 'packet-hash-v1',
      trigger: 'retry' as const,
    };

    const first = await queues.enqueueTaskCategoryJob(data);
    const fakeQueue = fakes.queues[0];
    fakeQueue?.jobStates.set(first.jobId, 'failed');
    fakeQueue?.removeFailures.add(first.jobId);

    await expect(queues.enqueueTaskCategoryJob(data)).rejects.toThrow('remove failed');
    expect(fakeQueue?.addCalls).toHaveLength(1);
  });

  it('fails a task category retry when retained job state is unreadable or unknown', async () => {
    const queues = await importQueues();
    const data = {
      teamId: '22222222-2222-4222-8222-222222222222',
      taskId: '77777777-7777-4777-8777-777777777777',
      inputHash: 'packet-hash-v1',
      trigger: 'retry' as const,
    };

    const first = await queues.enqueueTaskCategoryJob(data);
    const fakeQueue = fakes.queues[0];
    fakeQueue?.stateReadFailures.add(first.jobId);
    await expect(queues.enqueueTaskCategoryJob(data)).rejects.toThrow('state read failed');

    fakeQueue?.stateReadFailures.delete(first.jobId);
    fakeQueue?.jobStates.set(first.jobId, 'unknown');
    await expect(queues.enqueueTaskCategoryJob(data)).rejects.toThrow('unknown');
    expect(fakeQueue?.addCalls).toHaveLength(1);
  });

  it('lets manual object summary jobs replace delayed automatic refreshes', async () => {
    const queues = await importQueues();
    const autoData = {
      teamId: '22222222-2222-4222-8222-222222222222',
      objectId: '77777777-7777-4777-8777-777777777777',
      trigger: 'auto' as const,
    };
    const manualData = { ...autoData, trigger: 'manual' as const };

    const delayed = await queues.enqueueObjectSummaryJob(autoData, { delayMs: 120_000 });
    const manual = await queues.enqueueObjectSummaryJob(manualData);

    expect(delayed).toMatchObject({ enqueued: true });
    expect(manual).toMatchObject({ enqueued: true, jobId: delayed.jobId });
    expect(fakes.queues[0]?.addCalls).toHaveLength(2);
    expect(fakes.queues[0]?.addCalls[1]).toMatchObject({
      name: 'object-summary',
      data: manualData,
      opts: { jobId: delayed.jobId },
    });
    expect(fakes.queues[0]?.addCalls[1]?.opts).not.toMatchObject({ delay: 120_000 });
  });

  it('queues one follow-up object summary refresh when an object summary job is active', async () => {
    const queues = await importQueues();
    const data = {
      teamId: '22222222-2222-4222-8222-222222222222',
      objectId: '77777777-7777-4777-8777-777777777777',
      trigger: 'auto' as const,
    };

    const first = await queues.enqueueObjectSummaryJob(data);
    if (!first.jobId) throw new Error('expected stable object summary job id');
    fakes.queues[0]?.jobStates.set(first.jobId, 'active');
    const followup = await queues.enqueueObjectSummaryJob(data, { delayMs: 120_000 });
    const duplicateFollowup = await queues.enqueueObjectSummaryJob(data, { delayMs: 120_000 });

    expect(first).toMatchObject({ enqueued: true });
    expect(followup).toMatchObject({
      enqueued: true,
      jobId:
        'object-summary|22222222-2222-4222-8222-222222222222|77777777-7777-4777-8777-777777777777|followup',
    });
    expect(duplicateFollowup).toMatchObject({ enqueued: false, jobId: followup.jobId });
    expect(fakes.queues[0]?.addCalls).toHaveLength(2);
    expect(fakes.queues[0]?.addCalls[1]).toMatchObject({
      name: 'object-summary',
      data,
      opts: { delay: 120_000, jobId: followup.jobId },
    });
  });

  it('queues a manual follow-up object summary refresh when a generation is active', async () => {
    const queues = await importQueues();
    const activeData = {
      teamId: '22222222-2222-4222-8222-222222222222',
      objectId: '77777777-7777-4777-8777-777777777777',
      trigger: 'auto' as const,
    };
    const manualData = { ...activeData, trigger: 'manual' as const };

    const active = await queues.enqueueObjectSummaryJob(activeData);
    if (!active.jobId) throw new Error('expected stable object summary job id');
    fakes.queues[0]?.jobStates.set(active.jobId, 'active');
    const followup = await queues.enqueueObjectSummaryJob(manualData);

    expect(followup).toMatchObject({
      enqueued: true,
      jobId:
        'object-summary|22222222-2222-4222-8222-222222222222|77777777-7777-4777-8777-777777777777|followup',
    });
    expect(fakes.queues[0]?.addCalls).toHaveLength(2);
    expect(fakes.queues[0]?.addCalls[1]).toMatchObject({
      name: 'object-summary',
      data: manualData,
      opts: { jobId: followup.jobId },
    });
  });

  it('dedupes timeline moment presentation jobs by cache provenance', async () => {
    const queues = await importQueues();
    const data = {
      teamId: '22222222-2222-4222-8222-222222222222',
      userId: '55555555-5555-4555-8555-555555555555',
      rawEventIds: ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'],
      cacheKey: {
        teamId: '22222222-2222-4222-8222-222222222222',
        momentKey: 'moment:telegram:chat-a:2026-06-27:18:00',
        visibilityScopeHash: 'visibility-hash',
        visibleSourceEventIdsHash: 'ids-hash',
        visibleSourceContentHash: 'content-hash',
        impactHydrationHash: 'impact-hash',
        artifactClusterHash: 'artifact-hash',
        promptVersion: 'timeline_moment_presentation.v1',
        model: 'test/model',
      },
    };

    const first = await queues.enqueueTimelineMomentPresentationJob(data, { delayMs: 30_000 });
    const duplicate = await queues.enqueueTimelineMomentPresentationJob(data, { delayMs: 30_000 });

    expect(fakes.queues[0]?.name).toBe('timeline-moment-presentation');
    expect(fakes.queues[0]?.addCalls[0]).toMatchObject({
      name: 'timeline-moment-presentation',
      data,
      opts: {
        delay: 30_000,
        jobId:
          'timeline-moment-presentation|22222222-2222-4222-8222-222222222222|moment%3Atelegram%3Achat-a%3A2026-06-27%3A18%3A00|ids-hash|content-hash|visibility-hash|timeline_moment_presentation.v1|test%2Fmodel',
      },
    });
    expect(first).toMatchObject({ enqueued: true });
    expect(duplicate).toMatchObject({ enqueued: false, jobId: first.jobId });

    await queues.closeTimelineQueue(queues.QUEUE_NAMES.timelineMomentPresentation);
    expect(fakes.queues[0]?.close).toHaveBeenCalledTimes(1);
  });

  it('reports a timeline moment headline as not queued when the stale job cannot be removed', async () => {
    const queues = await importQueues();
    const data = {
      teamId: '22222222-2222-4222-8222-222222222222',
      momentId: '88888888-8888-4888-8888-888888888888',
    };
    const first = await queues.enqueueTimelineMomentHeadlineJob(data, { delayMs: 60_000 });
    expect(first.enqueued).toBe(true);
    const fakeQueue = fakes.queues[0];
    fakeQueue?.removeFailures.add(first.jobId);

    await expect(queues.enqueueTimelineMomentHeadlineJob(data, { delayMs: 0 })).resolves.toEqual({
      enqueued: false,
      jobId: first.jobId,
    });
    expect(fakeQueue?.addCalls).toHaveLength(1);

    fakeQueue?.removeFailures.delete(first.jobId);
    await expect(
      queues.enqueueTimelineMomentHeadlineJob(data, { delayMs: 0 }),
    ).resolves.toMatchObject({ enqueued: true });
    expect(fakeQueue?.addCalls.at(-1)?.opts).toMatchObject({ jobId: first.jobId, delay: 0 });
  });

  it('enqueues an immediate meeting scheduler tick for recovery work', async () => {
    const queues = await importQueues();

    await queues.enqueueMeetingSchedulerTick();

    expect(fakes.queues[0]?.name).toBe('meeting-scheduler');
    expect(fakes.queues[0]?.addCalls[0]).toMatchObject({
      name: 'meeting-scheduler-tick',
      data: { triggeredAt: expect.any(String) as string },
    });
  });

  it('registers job schedulers with stable ids and closes singleton queues', async () => {
    const queues = await importQueues();

    await queues.scheduleOverdueScan();
    await queues.scheduleCalendarRecurrenceMaterialization();
    await queues.scheduleJanitorSweep();
    await queues.retireMcpHealthSchedule();
    expect(fakes.queues[3]?.removeJobScheduler).toHaveBeenCalledWith('mcp-health-tick-5min');
    expect(fakes.queues[3]?.schedulerCalls).toEqual([]);
    await queues.scheduleDailyDigest();

    expect(fakes.queues[0]?.schedulerCalls[0]).toMatchObject({
      id: 'overdue-scan-hourly',
      repeatOpts: { pattern: '0 * * * *' },
      template: { name: 'scan', data: {} },
    });
    expect(fakes.queues[1]?.schedulerCalls[0]).toMatchObject({
      id: 'calendar-recurrence-hourly',
      repeatOpts: { pattern: '0 * * * *' },
      template: { name: 'materialize', data: {} },
    });
    expect(fakes.queues[2]?.schedulerCalls[0]).toMatchObject({
      id: 'janitor-tick',
      repeatOpts: { pattern: '*/5 * * * *' },
      template: { name: 'sweep', data: {} },
    });
    expect(fakes.queues[4]?.schedulerCalls[0]).toMatchObject({
      id: 'daily-digest-1200-utc',
      repeatOpts: { pattern: '0 12 * * *' },
      template: { name: 'tick', data: { kind: 'tick', reason: 'scheduled' } },
    });
    expect(fakes.queues[4]?.addCalls[0]).toMatchObject({
      name: 'tick',
      data: { kind: 'tick', reason: 'catchup' },
    });
    expect(fakes.queues[4]?.addCalls[0]?.data).not.toHaveProperty('windowStart');
    expect(fakes.queues[4]?.addCalls[0]?.data).not.toHaveProperty('windowEnd');
    const catchupJobId = fakes.queues[4]?.addCalls[0]?.opts as { jobId?: string };
    expect(catchupJobId.jobId).toMatch(/^daily-digest-catchup\|/);
    expect(catchupJobId.jobId).not.toContain(':');

    await queues.closeTimelineQueue(queues.QUEUE_NAMES.overdueScan);
    await queues.closeTimelineQueue(queues.QUEUE_NAMES.calendarRecurrence);
    await queues.closeTimelineQueue(queues.QUEUE_NAMES.janitor);
    await queues.closeTimelineQueue(queues.QUEUE_NAMES.mcpHealth);
    await queues.closeTimelineQueue(queues.QUEUE_NAMES.dailyDigest);
    expect(fakes.queues.every((queue) => queue.close.mock.calls.length === 1)).toBe(true);

    await queues.scheduleOverdueScan();
    expect(fakes.queues.filter((queue) => queue.name === 'overdue-scan')).toHaveLength(2);
  });

  it('uses BullMQ-safe ids for daily digest recipient and send jobs', async () => {
    const queues = await importQueues();

    await queues.enqueueDailyDigestRecipientJob({
      kind: 'recipient',
      teamId: '22222222-2222-4222-8222-222222222222',
      userId: '55555555-5555-4555-8555-555555555555',
      email: 'taylor@example.test',
      windowStart: '2026-06-15T12:00:00.000Z',
      windowEnd: '2026-06-16T12:00:00.000Z',
    });
    await queues.enqueueDailyDigestSendJob({
      kind: 'send',
      digestId: '33333333-3333-4333-8333-333333333333',
      email: 'taylor@example.test',
    });
    await queues.enqueueDailyDigestWorkspaceSendJob({
      kind: 'workspace-send',
      teamId: '22222222-2222-4222-8222-222222222222',
      windowStart: '2026-06-15T12:00:00.000Z',
      windowEnd: '2026-06-16T12:00:00.000Z',
    });

    expect(fakes.queues[0]?.addCalls[0]).toMatchObject({
      name: 'recipient',
      opts: {
        jobId:
          'daily-digest|22222222-2222-4222-8222-222222222222|55555555-5555-4555-8555-555555555555|2026-06-15T12%3A00%3A00.000Z|2026-06-16T12%3A00%3A00.000Z',
      },
    });
    expect(fakes.queues[0]?.addCalls[1]).toMatchObject({
      name: 'send',
      opts: { jobId: 'daily-digest-send|33333333-3333-4333-8333-333333333333' },
    });
    expect(fakes.queues[0]?.addCalls[2]).toMatchObject({
      name: 'workspace-send',
      opts: {
        jobId:
          'daily-digest-workspace|22222222-2222-4222-8222-222222222222|2026-06-15T12%3A00%3A00.000Z|2026-06-16T12%3A00%3A00.000Z',
      },
    });
    for (const call of fakes.queues[0]?.addCalls ?? []) {
      const opts = call.opts as { jobId?: string } | undefined;
      expect(opts?.jobId).not.toContain(':');
    }
  });

  it('requires Redis configuration before constructing queues', async () => {
    process.env.AUTH_SECRET = 'test-secret-at-least-sixteen-characters';
    process.env.DATABASE_URL = 'postgres://test:test@localhost:5432/test';
    delete process.env.REDIS_URL;
    const queues = await (import(freshModuleUrl(import.meta.resolve('./index.js'))) as Promise<
      typeof TestModule1
    >);

    expect(() => queues.getExtractQueue()).toThrow('REDIS_URL is required');
  });
});
