import { providerSyncPolicy } from '@timeline/shared/integrations/provider-descriptors';
import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { beforeEach, describe, it } from 'bun:test';
const fakes = vi.hoisted(() => ({
  adminListSelections: vi.fn(),
  loadWebhookDeliveryWork: vi.fn(),
  assertActive: vi.fn(),
  markWebhookDeliveryStatus: vi.fn(),
  markWebhookDeliveryTargetProcessing: vi.fn(),
  markWebhookDeliveryTargetProcessed: vi.fn(),
  markWebhookDeliveryTargetIgnored: vi.fn(),
  markWebhookDeliveryTargetFailed: vi.fn(),
  markWebhookDeliveryDeadLettered: vi.fn(),
  adminRecordConnectionAttention: vi.fn(),
  getProvider: vi.fn(),
  isNativeProviderId: vi.fn(),
  providerSyncPolicy: vi.fn(),
  writeIntegrationEvents: vi.fn(),
  enqueueIntegrationSyncJob: vi.fn(),
}));

await vi.mock(
  import.meta.resolve('@timeline/shared'),
  () => ({
    childLogger: () => ({ info: vi.fn(), error: vi.fn() }),
    integrations: {
      adminListSelections: fakes.adminListSelections,
      loadWebhookDeliveryWork: fakes.loadWebhookDeliveryWork,
      markWebhookDeliveryStatus: fakes.markWebhookDeliveryStatus,
      markWebhookDeliveryTargetProcessing: fakes.markWebhookDeliveryTargetProcessing,
      markWebhookDeliveryTargetProcessed: fakes.markWebhookDeliveryTargetProcessed,
      markWebhookDeliveryTargetIgnored: fakes.markWebhookDeliveryTargetIgnored,
      markWebhookDeliveryTargetFailed: fakes.markWebhookDeliveryTargetFailed,
      markWebhookDeliveryDeadLettered: fakes.markWebhookDeliveryDeadLettered,
      adminRecordConnectionAttention: fakes.adminRecordConnectionAttention,
      getProvider: fakes.getProvider,
      isNativeProviderId: fakes.isNativeProviderId,
      providerSyncPolicy: fakes.providerSyncPolicy,
      writeIntegrationEvents: fakes.writeIntegrationEvents,
    },
    queue: {
      QUEUE_NAMES: { webhookDelivery: 'webhook-delivery' },
      getQueueRedisConnection: vi.fn(),
      enqueueIntegrationSyncJob: fakes.enqueueIntegrationSyncJob,
    },
  }),
  () => import('@timeline/shared'),
);

await vi.mock(
  import.meta.resolve('bullmq'),
  async () => ({ ...(await import('bullmq')), Worker: vi.fn() }),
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

const { PlatformAccessError } = await import('@timeline/shared/platform-admin');
const { deadLetterWebhookDeliveryJobIfExhausted, processWebhookDeliveryJob } =
  await import('#src/workers/webhookDelivery.js');

const DELIVERY_ID = '11111111-1111-4111-8111-111111111111';
const TARGET_ID = '22222222-2222-4222-8222-222222222222';
const TEAM_ID = '33333333-3333-4333-8333-333333333333';
const INTEGRATION_ID = '44444444-4444-4444-8444-444444444444';

const delivery = {
  id: DELIVERY_ID,
  provider: 'linear',
  payload: { type: 'Issue', data: { id: 'issue-1', updatedAt: '2026-06-28T00:00:00Z' } },
};

const target = {
  id: TARGET_ID,
  integrationId: INTEGRATION_ID,
  teamId: TEAM_ID,
};

const integration = {
  id: INTEGRATION_ID,
  teamId: TEAM_ID,
  provider: 'linear',
  providerConnectionId: null,
  enabled: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  fakes.adminListSelections.mockResolvedValue([]);
  fakes.assertActive.mockResolvedValue(undefined);
  fakes.markWebhookDeliveryStatus.mockResolvedValue(undefined);
  fakes.markWebhookDeliveryTargetProcessing.mockResolvedValue(undefined);
  fakes.markWebhookDeliveryTargetProcessed.mockResolvedValue(undefined);
  fakes.markWebhookDeliveryTargetIgnored.mockResolvedValue(undefined);
  fakes.markWebhookDeliveryTargetFailed.mockResolvedValue(undefined);
  fakes.markWebhookDeliveryDeadLettered.mockResolvedValue(undefined);
  fakes.adminRecordConnectionAttention.mockResolvedValue(undefined);
  fakes.writeIntegrationEvents.mockResolvedValue(['raw-event-1']);
  fakes.enqueueIntegrationSyncJob.mockResolvedValue(undefined);
  fakes.isNativeProviderId.mockReturnValue(true);
  fakes.getProvider.mockReturnValue({
    handleWebhook: vi.fn().mockResolvedValue([
      {
        dedupKey: 'linear:issue:issue-1:2026-06-28T00:00:00Z',
        provider: 'linear',
      },
    ]),
  });
  fakes.providerSyncPolicy.mockImplementation(
    (provider: Parameters<typeof providerSyncPolicy>[0]) => ({
      supportsTargetedSync: false,
      webhookPayloadIsComplete: providerSyncPolicy(provider).webhookPayloadIsComplete,
    }),
  );
});

describe('webhook delivery worker', () => {
  it.each([
    { selections: [] },
    { selections: [{ kind: 'sentry.project', externalId: 'acme/other' }] },
  ])('rejects queued Sentry evidence after deselection', async ({ selections }) => {
    fakes.adminListSelections.mockResolvedValue(selections);
    fakes.loadWebhookDeliveryWork.mockResolvedValueOnce({
      delivery: {
        ...delivery,
        provider: 'sentry',
        resourceKind: 'sentry.project',
        externalResourceId: 'acme/web',
      },
      targets: [{ target, integration: { ...integration, provider: 'sentry' } }],
    });
    const result = await processWebhookDeliveryJob(
      { db: {} as never, assertActive: fakes.assertActive },
      { deliveryId: DELIVERY_ID },
    );
    expect(result.ignored).toBe(1);
    expect(fakes.writeIntegrationEvents).not.toHaveBeenCalled();
    expect(fakes.enqueueIntegrationSyncJob).not.toHaveBeenCalled();
  });

  it.each(['sentry.org', 'sentry.project'])('processes selected Sentry scope %s', async (kind) => {
    fakes.adminListSelections.mockResolvedValue([
      { kind: kind, externalId: kind === 'sentry.org' ? 'acme' : 'acme/web' },
    ]);
    fakes.loadWebhookDeliveryWork.mockResolvedValueOnce({
      delivery: {
        ...delivery,
        provider: 'sentry',
        resourceKind: 'sentry.project',
        externalResourceId: 'acme/web',
      },
      targets: [{ target, integration: { ...integration, provider: 'sentry' } }],
    });
    const result = await processWebhookDeliveryJob(
      { db: {} as never, assertActive: fakes.assertActive },
      { deliveryId: DELIVERY_ID },
    );
    expect(result.processed).toBe(1);
    expect(fakes.writeIntegrationEvents).toHaveBeenCalled();
  });

  it('normalizes direct Linear deliveries without enqueuing a redundant catch-up', async () => {
    fakes.loadWebhookDeliveryWork.mockResolvedValueOnce({
      delivery,
      targets: [{ target, integration }],
    });

    await expect(
      processWebhookDeliveryJob(
        { db: {} as never, assertActive: fakes.assertActive },
        { deliveryId: DELIVERY_ID },
      ),
    ).resolves.toEqual({
      deliveryId: DELIVERY_ID,
      processed: 1,
      ignored: 0,
      failed: 0,
    });

    expect(fakes.markWebhookDeliveryStatus).toHaveBeenNthCalledWith(
      1,
      {},
      DELIVERY_ID,
      'processing',
    );
    expect(fakes.markWebhookDeliveryTargetProcessing).toHaveBeenCalledWith({}, TARGET_ID);
    expect(fakes.writeIntegrationEvents).toHaveBeenCalledWith({
      db: {},
      integration,
      events: [
        {
          dedupKey: 'linear:issue:issue-1:2026-06-28T00:00:00Z',
          provider: 'linear',
        },
      ],
    });
    expect(fakes.enqueueIntegrationSyncJob).not.toHaveBeenCalled();
    expect(fakes.markWebhookDeliveryTargetProcessed).toHaveBeenCalledWith({}, TARGET_ID, {
      eventDedupKeys: ['linear:issue:issue-1:2026-06-28T00:00:00Z'],
    });
    expect(fakes.markWebhookDeliveryStatus).toHaveBeenLastCalledWith({}, DELIVERY_ID, 'processed');
  });

  it('enqueues provider-supplied targeted sync tasks instead of a full catch-up', async () => {
    const handleWebhook = vi.fn().mockResolvedValue({
      events: [
        {
          dedupKey: 'github:commit:sha-1',
          provider: 'github',
        },
      ],
      syncTasks: [
        {
          integrationId: INTEGRATION_ID,
          teamId: TEAM_ID,
          triggeredBy: 'webhook',
          resourceType: 'github.repo',
          externalId: 'acme/app',
          reason: 'github_repo_webhook',
        },
      ],
    });
    fakes.loadWebhookDeliveryWork.mockResolvedValueOnce({
      delivery: {
        ...delivery,
        provider: 'github',
        payload: { repository: { full_name: 'acme/app' } },
      },
      targets: [{ target, integration: { ...integration, provider: 'github' } }],
    });
    fakes.getProvider.mockReturnValueOnce({
      handleWebhook,
    });
    fakes.providerSyncPolicy.mockReturnValueOnce({
      supportsTargetedSync: true,
    });

    await expect(
      processWebhookDeliveryJob(
        { db: {} as never, assertActive: fakes.assertActive },
        { deliveryId: DELIVERY_ID },
      ),
    ).resolves.toMatchObject({
      processed: 1,
      ignored: 0,
      failed: 0,
    });

    expect(fakes.enqueueIntegrationSyncJob).toHaveBeenCalledWith({
      kind: 'targeted',
      integrationId: INTEGRATION_ID,
      teamId: TEAM_ID,
      triggeredBy: 'webhook',
      resourceType: 'github.repo',
      externalId: 'acme/app',
      reason: 'github_repo_webhook',
    });
    expect(handleWebhook).toHaveBeenCalledWith({
      integration: { ...integration, provider: 'github' },
      payload: { repository: { full_name: 'acme/app' } },
    });
  });

  it('falls back to broad catch-up when a provider returns targeted tasks without targeted support', async () => {
    fakes.loadWebhookDeliveryWork.mockResolvedValueOnce({
      delivery: {
        ...delivery,
        provider: 'linear',
        payload: { type: 'Issue', data: { id: 'issue-1' } },
      },
      targets: [{ target, integration }],
    });
    fakes.getProvider.mockReturnValueOnce({
      handleWebhook: vi.fn().mockResolvedValue({
        events: [],
        syncTasks: [
          {
            integrationId: INTEGRATION_ID,
            teamId: TEAM_ID,
            triggeredBy: 'webhook',
            resourceType: 'linear.issue',
            externalId: 'issue-1',
            reason: 'linear_issue_webhook',
          },
        ],
      }),
    });
    fakes.providerSyncPolicy.mockReturnValueOnce({
      supportsTargetedSync: false,
    });

    await expect(
      processWebhookDeliveryJob(
        { db: {} as never, assertActive: fakes.assertActive },
        { deliveryId: DELIVERY_ID },
      ),
    ).resolves.toMatchObject({
      processed: 1,
      ignored: 0,
      failed: 0,
    });

    expect(fakes.enqueueIntegrationSyncJob).toHaveBeenCalledWith({
      kind: 'incremental',
      integrationId: INTEGRATION_ID,
      teamId: TEAM_ID,
      triggeredBy: 'webhook',
    });
  });

  it('marks deliveries with no pending targets as ignored', async () => {
    fakes.loadWebhookDeliveryWork.mockResolvedValueOnce({
      delivery,
      targets: [],
    });

    await expect(
      processWebhookDeliveryJob(
        { db: {} as never, assertActive: fakes.assertActive },
        { deliveryId: DELIVERY_ID },
      ),
    ).resolves.toEqual({
      deliveryId: DELIVERY_ID,
      processed: 0,
      ignored: 0,
      failed: 0,
    });

    expect(fakes.markWebhookDeliveryStatus).toHaveBeenLastCalledWith({}, DELIVERY_ID, 'ignored');
    expect(fakes.getProvider).not.toHaveBeenCalled();
  });

  it('leaves terminal deliveries unchanged when a duplicate webhook redelivery has no pending targets', async () => {
    fakes.loadWebhookDeliveryWork.mockResolvedValueOnce({
      delivery: { ...delivery, status: 'processed' },
      targets: [],
    });

    await expect(
      processWebhookDeliveryJob(
        { db: {} as never, assertActive: fakes.assertActive },
        { deliveryId: DELIVERY_ID },
      ),
    ).resolves.toEqual({
      deliveryId: DELIVERY_ID,
      processed: 0,
      ignored: 0,
      failed: 0,
      skipped: true,
    });

    expect(fakes.markWebhookDeliveryStatus).not.toHaveBeenCalled();
    expect(fakes.getProvider).not.toHaveBeenCalled();
  });

  it('ignores non-native provider deliveries before provider dispatch', async () => {
    fakes.loadWebhookDeliveryWork.mockResolvedValueOnce({
      delivery: { ...delivery, provider: 'mcp' },
      targets: [{ target, integration: { ...integration, provider: 'mcp' } }],
    });
    fakes.isNativeProviderId.mockReturnValueOnce(false);

    await expect(
      processWebhookDeliveryJob(
        { db: {} as never, assertActive: fakes.assertActive },
        { deliveryId: DELIVERY_ID },
      ),
    ).resolves.toEqual({
      deliveryId: DELIVERY_ID,
      processed: 0,
      ignored: 0,
      failed: 0,
    });

    expect(fakes.markWebhookDeliveryStatus).toHaveBeenLastCalledWith(
      {},
      DELIVERY_ID,
      'ignored',
      'provider_not_native',
    );
    expect(fakes.getProvider).not.toHaveBeenCalled();
  });

  it('ignores disabled integrations without calling the provider', async () => {
    fakes.loadWebhookDeliveryWork.mockResolvedValueOnce({
      delivery,
      targets: [{ target, integration: { ...integration, enabled: false } }],
    });

    await expect(
      processWebhookDeliveryJob(
        { db: {} as never, assertActive: fakes.assertActive },
        { deliveryId: DELIVERY_ID },
      ),
    ).resolves.toMatchObject({
      processed: 0,
      ignored: 1,
      failed: 0,
    });

    expect(fakes.markWebhookDeliveryTargetIgnored).toHaveBeenCalledWith(
      {},
      TARGET_ID,
      'integration_disabled',
    );
    expect(fakes.writeIntegrationEvents).not.toHaveBeenCalled();
    expect(fakes.enqueueIntegrationSyncJob).not.toHaveBeenCalled();
  });

  it('processes Drive push deliveries as targeted drive.changes jobs without catch-up sync', async () => {
    fakes.loadWebhookDeliveryWork.mockResolvedValueOnce({
      delivery: {
        ...delivery,
        provider: 'google_drive',
        payload: { headers: { resourceState: 'change' } },
      },
      targets: [
        {
          target,
          integration: { ...integration, provider: 'google_drive' },
        },
      ],
    });
    fakes.getProvider.mockReturnValueOnce({
      handleWebhook: vi.fn().mockResolvedValue({
        events: [],
        syncTaskDisposition: 'handled',
        syncTasks: [
          {
            integrationId: INTEGRATION_ID,
            teamId: TEAM_ID,
            triggeredBy: 'webhook',
            resourceType: 'drive.changes',
            externalId: INTEGRATION_ID,
            reason: 'drive_watch',
          },
        ],
      }),
    });
    fakes.providerSyncPolicy.mockReturnValueOnce({
      supportsTargetedSync: true,
    });

    await expect(
      processWebhookDeliveryJob(
        { db: {} as never, assertActive: fakes.assertActive },
        { deliveryId: DELIVERY_ID },
      ),
    ).resolves.toEqual({
      deliveryId: DELIVERY_ID,
      processed: 1,
      ignored: 0,
      failed: 0,
    });

    expect(fakes.writeIntegrationEvents).not.toHaveBeenCalled();
    expect(fakes.enqueueIntegrationSyncJob).toHaveBeenCalledWith({
      kind: 'targeted',
      integrationId: INTEGRATION_ID,
      teamId: TEAM_ID,
      triggeredBy: 'webhook',
      resourceType: 'drive.changes',
      externalId: INTEGRATION_ID,
      reason: 'drive_watch',
    });
    expect(fakes.markWebhookDeliveryTargetProcessed).toHaveBeenCalledWith({}, TARGET_ID, {
      eventDedupKeys: [],
    });
    expect(fakes.markWebhookDeliveryStatus).toHaveBeenLastCalledWith({}, DELIVERY_ID, 'processed');
  });

  it('writes a handled Monday delete tombstone without enqueueing catch-up sync', async () => {
    const mondayIntegration = { ...integration, provider: 'monday' };
    const deleteEvent = {
      dedupKey: 'monday:webhook:deleted-update-trigger',
      provider: 'monday',
      eventType: 'update.deleted',
      sourceTombstone: {
        kind: 'monday_conversation',
        updateId: 'update-1',
        reason: 'monday_update_deleted_at_source',
      },
    };
    fakes.loadWebhookDeliveryWork.mockResolvedValueOnce({
      delivery: {
        ...delivery,
        provider: 'monday',
        payload: { event: { type: 'delete_update', updateId: 'update-1' } },
      },
      targets: [{ target, integration: mondayIntegration }],
    });
    fakes.getProvider.mockReturnValueOnce({
      handleWebhook: vi.fn().mockResolvedValue({
        events: [deleteEvent],
        syncTasks: [],
        syncTaskDisposition: 'handled',
      }),
    });
    fakes.providerSyncPolicy.mockReturnValueOnce({ supportsTargetedSync: true });

    await expect(
      processWebhookDeliveryJob(
        { db: {} as never, assertActive: fakes.assertActive },
        { deliveryId: DELIVERY_ID },
      ),
    ).resolves.toMatchObject({ processed: 1, ignored: 0, failed: 0 });

    expect(fakes.writeIntegrationEvents).toHaveBeenCalledWith({
      db: {},
      integration: mondayIntegration,
      events: [deleteEvent],
    });
    expect(fakes.enqueueIntegrationSyncJob).not.toHaveBeenCalled();
    expect(fakes.markWebhookDeliveryTargetProcessed).toHaveBeenCalledWith({}, TARGET_ID, {
      eventDedupKeys: ['monday:webhook:deleted-update-trigger'],
    });
  });

  it('marks failed targets and throws so BullMQ retries the delivery', async () => {
    fakes.loadWebhookDeliveryWork.mockResolvedValueOnce({
      delivery,
      targets: [{ target, integration }],
    });
    fakes.getProvider.mockReturnValueOnce({
      handleWebhook: vi.fn().mockRejectedValue(new Error('provider parse failed')),
    });

    await expect(
      processWebhookDeliveryJob(
        { db: {} as never, assertActive: fakes.assertActive },
        { deliveryId: DELIVERY_ID },
      ),
    ).rejects.toThrow('webhook_delivery_failed');

    expect(fakes.markWebhookDeliveryTargetFailed).toHaveBeenCalledWith(
      {},
      TARGET_ID,
      'provider parse failed',
    );
    expect(fakes.markWebhookDeliveryStatus).toHaveBeenLastCalledWith(
      {},
      DELIVERY_ID,
      'failed',
      expect.stringContaining('provider parse failed'),
    );
  });

  it('dead-letters terminal jobs and surfaces webhook degradation attention', async () => {
    fakes.loadWebhookDeliveryWork.mockResolvedValueOnce({
      delivery: { ...delivery, status: 'failed' },
      targets: [{ target, integration }],
    });

    await deadLetterWebhookDeliveryJobIfExhausted(
      { db: {} as never, assertActive: fakes.assertActive },
      { data: { deliveryId: DELIVERY_ID }, attemptsMade: 5, opts: { attempts: 5 } } as never,
      new Error('provider parse failed'),
    );

    expect(fakes.markWebhookDeliveryDeadLettered).toHaveBeenCalledWith(
      {},
      DELIVERY_ID,
      'provider parse failed',
    );
    expect(fakes.adminRecordConnectionAttention).toHaveBeenCalledWith({}, TEAM_ID, {
      integrationId: INTEGRATION_ID,
      providerConnectionId: null,
      category: 'webhook_degraded',
      summary:
        'linear webhook delivery could not be processed after repeated retries. Reconciliation remains active while webhook delivery is repaired.',
    });
  });

  it('does not dead-letter before BullMQ attempts are exhausted', async () => {
    await deadLetterWebhookDeliveryJobIfExhausted(
      { db: {} as never, assertActive: fakes.assertActive },
      {
        data: { deliveryId: DELIVERY_ID },
        attemptsMade: 2,
        opts: { attempts: 5 },
      } as never,
      new Error('provider parse failed'),
    );

    expect(fakes.loadWebhookDeliveryWork).not.toHaveBeenCalled();
    expect(fakes.markWebhookDeliveryDeadLettered).not.toHaveBeenCalled();
    expect(fakes.adminRecordConnectionAttention).not.toHaveBeenCalled();
  });
});

it.each([false, true])(
  'continues shared delivery when disabling races target processing: %s',
  async (race) => {
    const activeTarget = {
      ...target,
      id: 'active-target',
      teamId: 'active-team',
      integrationId: 'active-integration',
    };
    const activeIntegration = {
      ...integration,
      id: activeTarget.integrationId,
      teamId: activeTarget.teamId,
    };
    fakes.loadWebhookDeliveryWork.mockResolvedValue({
      delivery,
      targets: [
        { target, integration },
        { target: activeTarget, integration: activeIntegration },
      ],
    });
    if (race) {
      fakes.assertActive.mockResolvedValueOnce(undefined);
      fakes.markWebhookDeliveryTargetProcessing.mockRejectedValueOnce(
        Object.assign(new Error('Workspace is disabled'), { code: '42501' }),
      );
    }
    fakes.assertActive.mockRejectedValueOnce(new PlatformAccessError('Workspace is suspended'));
    await expect(
      processWebhookDeliveryJob(
        { db: {} as never, assertActive: fakes.assertActive },
        { deliveryId: DELIVERY_ID },
      ),
    ).resolves.toMatchObject({ processed: 1, ignored: 1, failed: 0 });
    expect(fakes.markWebhookDeliveryTargetFailed).not.toHaveBeenCalled();
    expect(fakes.markWebhookDeliveryTargetProcessed).toHaveBeenCalledTimes(1);
    expect(fakes.markWebhookDeliveryTargetProcessed).toHaveBeenCalledWith(
      expect.anything(),
      activeTarget.id,
      expect.anything(),
    );
    expect(fakes.writeIntegrationEvents).toHaveBeenCalledTimes(1);
    expect(fakes.writeIntegrationEvents).toHaveBeenCalledWith(
      expect.objectContaining({ integration: activeIntegration }),
    );
  },
);
