import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';
const ENV_BACKUP = { ...process.env };

const fakes = vi.hoisted(() => ({
  integrationRows: [] as {
    id: string;
    teamId: string;
    externalAccountId: string | null;
    providerConnectionId: string | null;
  }[],
  selectionRows: [] as { integrationId: string }[],
  enqueueIntegrationSyncJob: vi.fn(),
  enqueueWebhookDeliveryJob: vi.fn(),
  recordWebhookDeliveryTargets: vi.fn(),
  recordedDedupKeys: new Set<string>(),
  requireRedisQueue: vi.fn(),
}));

await vi.mock(
  import.meta.resolve('@/lib/db'),
  () => ({
    db: {
      select: vi.fn((shape?: unknown) => ({
        from: vi.fn(() => ({
          where: vi.fn(() => Promise.resolve(shape ? fakes.selectionRows : fakes.integrationRows)),
        })),
      })),
    },
  }),
  () => import('@/lib/db'),
);

await vi.mock(
  import.meta.resolve('@/lib/queue'),
  () => ({
    requireRedisQueue: fakes.requireRedisQueue,
  }),
  () => import('@/lib/queue'),
);

await vi.mock(
  import.meta.resolve('@timeline/shared/integrations'),
  async () => {
    const actual = await import('@timeline/shared/integrations');
    return {
      ...actual,
      recordWebhookDeliveryTargets: fakes.recordWebhookDeliveryTargets,
      webhookDeliveryRecorded: (_db: unknown, _provider: string, dedupKey: string) =>
        Promise.resolve(fakes.recordedDedupKeys.has(dedupKey)),
    };
  },
  () => import('@timeline/shared/integrations'),
);

await vi.mock(
  import.meta.resolve('@timeline/shared/rate-limit'),
  async () => {
    const actual = await import('@timeline/shared/rate-limit');
    return {
      ...actual,
      checkRateLimit: vi.fn().mockResolvedValue({ ok: true }),
    };
  },
  () => import('@timeline/shared/rate-limit'),
);

const { createHmac } = await import('node:crypto');
const rateLimitModule = await import('@timeline/shared/rate-limit');
const checkRateLimitMock = rateLimitModule.checkRateLimit as unknown as ReturnType<typeof vi.fn>;
const { resetEnvForTests } = await import('@timeline/shared/env');

const { POST } = await import('./route.js');

function signedRequest(
  payload: unknown,
  input: { signature?: boolean; event?: string; delivery?: string } = {},
) {
  const body = JSON.stringify(payload);
  const digest = createHmac('sha256', 'github-webhook-secret').update(body, 'utf8').digest('hex');
  return new Request('https://timeline.test/api/webhooks/github', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-github-delivery': input.delivery ?? 'delivery-1',
      'x-github-event': input.event ?? 'pull_request',
      'x-github-hook-id': 'hook-1',
      'x-hub-signature-256': input.signature === false ? 'sha256=bad' : `sha256=${digest}`,
    },
    body,
  });
}

beforeEach(() => {
  process.env.GITHUB_WEBHOOK_SECRET = 'github-webhook-secret';
  resetEnvForTests();
  fakes.integrationRows = [
    {
      id: 'integration-1',
      teamId: 'team-1',
      externalAccountId: 'github-user-1',
      providerConnectionId: 'connection-1',
    },
  ];
  fakes.selectionRows = [{ integrationId: 'integration-1' }];
  fakes.recordedDedupKeys.clear();
  fakes.recordWebhookDeliveryTargets.mockImplementation(
    (_db: unknown, input: { dedupKey: string }) => {
      fakes.recordedDedupKeys.add(input.dedupKey);
      return Promise.resolve({ deliveryId: 'delivery-row-1', targetIds: ['target-row-1'] });
    },
  );
  fakes.requireRedisQueue.mockResolvedValue({
    enqueueIntegrationSyncJob: fakes.enqueueIntegrationSyncJob,
    enqueueWebhookDeliveryJob: fakes.enqueueWebhookDeliveryJob,
  });
  vi.clearAllMocks();
});

afterEach(() => {
  process.env = { ...ENV_BACKUP };
  resetEnvForTests();
});

describe('POST /api/webhooks/github', () => {
  it('rejects bad signatures before routing', async () => {
    const response = await POST(
      signedRequest({ repository: { full_name: 'acme/app' } }, { signature: false }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ reason: 'bad_signature' });
    expect(fakes.recordWebhookDeliveryTargets).not.toHaveBeenCalled();
    expect(fakes.enqueueWebhookDeliveryJob).not.toHaveBeenCalled();
  });

  it('persists a selected repository delivery and enqueues webhook processing', async () => {
    const payload = {
      action: 'opened',
      repository: { full_name: 'acme/app' },
      pull_request: {
        id: 7,
        number: 7,
        title: 'Add webhook ingestion',
        html_url: 'https://github.com/acme/app/pull/7',
        state: 'open',
        updated_at: '2026-06-25T10:00:00Z',
        user: { login: 'alice' },
        base: { ref: 'main' },
        head: { ref: 'webhooks' },
      },
    };

    const response = await POST(signedRequest(payload));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ ok: true });
    expect(fakes.recordWebhookDeliveryTargets).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        provider: 'github',
        externalDeliveryId: 'delivery-1',
        externalAccountId: 'acme',
        resourceKind: 'github.repo',
        externalResourceId: 'acme/app',
        eventType: 'pull_request',
        action: 'opened',
        dedupKey: 'github:delivery:delivery-1',
        targets: [
          {
            teamId: 'team-1',
            integrationId: 'integration-1',
            providerConnectionId: 'connection-1',
          },
        ],
      }),
    );
    expect(fakes.enqueueIntegrationSyncJob).not.toHaveBeenCalled();
    expect(fakes.enqueueWebhookDeliveryJob).toHaveBeenCalledWith({ deliveryId: 'delivery-row-1' });
  });

  it('records unmatched signed deliveries without cross-team fan-out', async () => {
    fakes.selectionRows = [];
    fakes.integrationRows = [];

    const response = await POST(
      signedRequest({ action: 'created', repository: { full_name: 'acme/new-repo' } }),
    );

    expect(response.status).toBe(200);
    expect(fakes.recordWebhookDeliveryTargets).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        externalResourceId: 'acme/new-repo',
        targets: [],
      }),
    );
    expect(fakes.enqueueWebhookDeliveryJob).toHaveBeenCalledWith({ deliveryId: 'delivery-row-1' });
  });

  it('asks for redelivery of a persisted delivery when the queue is unavailable', async () => {
    fakes.requireRedisQueue.mockRejectedValue(new Error('REDIS_URL is required'));

    const response = await POST(
      signedRequest({ action: 'opened', repository: { full_name: 'acme/app' } }),
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ ok: false, reason: 'enqueue_failed' });
    expect(fakes.recordWebhookDeliveryTargets).toHaveBeenCalled();
    expect(fakes.enqueueWebhookDeliveryJob).not.toHaveBeenCalled();
  });

  describe('rate limiting', () => {
    const repoCapacity = rateLimitModule.RATE_LIMITS.integrationWebhook.capacity;

    // Token buckets without refill, so a test can drain one deterministically.
    beforeEach(() => {
      const spent = new Map<string, number>();
      checkRateLimitMock.mockImplementation(
        (input: { key: string; capacity: number; cost?: number }) => {
          const used = (spent.get(input.key) ?? 0) + (input.cost ?? 1);
          if (used > input.capacity) {
            return Promise.resolve({ ok: false, retryAfterMs: 2_500, remaining: 0 });
          }
          spent.set(input.key, used);
          return Promise.resolve({ ok: true, remaining: input.capacity - used });
        },
      );
    });

    function fromGithubIp(request: Request, ip: string): Request {
      request.headers.set('x-forwarded-for', ip);
      return request;
    }

    it('returns 429 with Retry-After once a repository spends its signed delivery quota', async () => {
      for (let index = 0; index < repoCapacity; index++) {
        const accepted = await POST(
          fromGithubIp(
            signedRequest(
              { action: 'opened', repository: { full_name: 'acme/app' } },
              { delivery: `delivery-${index}` },
            ),
            '192.30.252.1',
          ),
        );
        expect(accepted.status).toBe(200);
      }
      vi.clearAllMocks();

      const limited = await POST(
        fromGithubIp(
          signedRequest(
            { action: 'opened', repository: { full_name: 'acme/app' } },
            { delivery: 'delivery-new' },
          ),
          '192.30.252.2',
        ),
      );

      expect(limited.status).toBe(429);
      expect(limited.headers.get('retry-after')).toBe('3');
      await expect(limited.json()).resolves.toMatchObject({ reason: 'rate_limited' });
      expect(fakes.recordWebhookDeliveryTargets).not.toHaveBeenCalled();

      const otherRepo = await POST(
        fromGithubIp(
          signedRequest({ action: 'opened', repository: { full_name: 'acme/other' } }),
          '192.30.252.2',
        ),
      );
      expect(otherRepo.status).toBe(200);
    });

    it('still accepts redeliveries of recorded deliveries once the repository quota is spent', async () => {
      const deliver = (delivery: string) =>
        POST(
          fromGithubIp(
            signedRequest(
              { action: 'opened', repository: { full_name: 'acme/app' } },
              { delivery },
            ),
            '192.30.252.1',
          ),
        );
      expect((await deliver('delivery-first')).status).toBe(200);
      // GitHub redelivers the same delivery repeatedly; none spends new quota.
      for (let index = 0; index < repoCapacity * 2; index++) {
        expect((await deliver('delivery-first')).status).toBe(200);
      }
      for (let index = 1; index < repoCapacity; index++) {
        expect((await deliver(`delivery-${index}`)).status).toBe(200);
      }
      vi.clearAllMocks();

      expect((await deliver('delivery-first')).status).toBe(200);
      expect(fakes.enqueueWebhookDeliveryJob).toHaveBeenCalledWith({
        deliveryId: 'delivery-row-1',
      });
      expect((await deliver('delivery-unseen')).status).toBe(429);
    });

    it('lets one GitHub IP deliver for many repositories beyond a single repository quota', async () => {
      for (let index = 0; index <= repoCapacity; index++) {
        const response = await POST(
          fromGithubIp(
            signedRequest({ action: 'opened', repository: { full_name: `acme/repo-${index}` } }),
            '192.30.252.1',
          ),
        );
        expect(response.status).toBe(200);
      }
    });

    it('returns 429 before persisting once the shared per-IP cap is spent', async () => {
      const sharedCap = repoCapacity * 20;
      for (let index = 0; index < sharedCap; index++) {
        const forged = fromGithubIp(
          signedRequest({ action: 'opened' }, { signature: false }),
          '203.0.113.7',
        );
        expect((await POST(forged)).status).toBe(200);
      }

      const limited = await POST(
        fromGithubIp(
          signedRequest({ action: 'opened', repository: { full_name: 'acme/app' } }),
          '203.0.113.7',
        ),
      );

      expect(limited.status).toBe(429);
      expect(fakes.recordWebhookDeliveryTargets).not.toHaveBeenCalled();
    });

    it('does not let unsigned requests naming a repository spend its quota', async () => {
      for (let index = 0; index < repoCapacity + 5; index++) {
        const forged = fromGithubIp(
          signedRequest(
            { action: 'opened', repository: { full_name: 'acme/app' } },
            { signature: false },
          ),
          '203.0.113.9',
        );
        forged.headers.set('x-github-hook-installation-target-id', '123456');
        forged.headers.set('x-github-hook-installation-target-type', 'repository');
        expect((await POST(forged)).status).toBe(200);
      }

      const genuineRequest = fromGithubIp(
        signedRequest({ action: 'opened', repository: { full_name: 'acme/app' } }),
        '192.30.252.1',
      );
      genuineRequest.headers.set('x-github-hook-installation-target-id', '123456');
      genuineRequest.headers.set('x-github-hook-installation-target-type', 'repository');
      const genuine = await POST(genuineRequest);

      expect(genuine.status).toBe(200);
      expect(fakes.recordWebhookDeliveryTargets).toHaveBeenCalledTimes(1);
    });
  });

  it('asks GitHub to retry when delivery persistence fails', async () => {
    fakes.recordWebhookDeliveryTargets.mockRejectedValue(new Error('database down'));

    const response = await POST(
      signedRequest({ action: 'opened', repository: { full_name: 'acme/app' } }),
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ reason: 'delivery_persist_failed' });
    expect(fakes.requireRedisQueue).not.toHaveBeenCalled();
    expect(fakes.enqueueWebhookDeliveryJob).not.toHaveBeenCalled();
  });
});

describe('payload size limit', () => {
  it('rejects an oversized body before authentication or parsing', async () => {
    const response = await POST(
      new Request('http://test/webhook', {
        method: 'POST',
        headers: { 'content-length': String(1024 * 1024 + 1) },
        body: '{}',
      }),
    );
    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toMatchObject({ reason: 'payload_too_large' });
  });
});
