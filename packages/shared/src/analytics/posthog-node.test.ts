import { expect } from '@timeline/test-support';
import { vi, freshModuleUrl } from '@timeline/test-support';
import { afterEach, describe, it } from 'bun:test';

import type * as TestModule1 from '#src/analytics/posthog-node.js';
import { resetEnvForTests } from '#src/env.js';

const shutdown = vi.fn();
const captureImmediate = vi.fn().mockResolvedValue(undefined);
const ctor = vi.fn();

await vi.mock(
  import.meta.resolve('posthog-node'),
  () => ({
    PostHog: vi.fn().mockImplementation(function PostHog(key: string, options: unknown) {
      ctor(key, options);
      return { captureImmediate, shutdown };
    }),
  }),
  () => import('posthog-node'),
);

describe('PostHog Node analytics helper', () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
  });

  it('no-ops without a project key', async () => {
    const analytics = await (import(
      freshModuleUrl(import.meta.resolve('#src/analytics/posthog-node.js'))
    ) as Promise<typeof TestModule1>);

    await analytics.capturePostHogProductEvent(
      {
        key: undefined,
        host: 'https://eu.i.posthog.com',
        pseudonymizationKey: 'a'.repeat(32),
      },
      { kind: 'user', userId: 'user-1', teamId: 'team-1' },
      'team_created',
      { source: 'signup' },
    );

    expect(ctor).not.toHaveBeenCalled();
    expect(captureImmediate).not.toHaveBeenCalled();
  });

  it('fails closed without the pseudonymization key', async () => {
    const analytics = await (import(
      freshModuleUrl(import.meta.resolve('#src/analytics/posthog-node.js'))
    ) as Promise<typeof TestModule1>);

    await analytics.capturePostHogProductEvent(
      { key: 'ph-test', host: 'https://eu.i.posthog.com' },
      { kind: 'user', userId: 'user-1', teamId: 'team-1' },
      'team_created',
      { source: 'signup' },
    );

    expect(ctor).not.toHaveBeenCalled();
    expect(captureImmediate).not.toHaveBeenCalled();
  });

  it('fails closed with a short pseudonymization key', async () => {
    const analytics = await (import(
      freshModuleUrl(import.meta.resolve('#src/analytics/posthog-node.js'))
    ) as Promise<typeof TestModule1>);

    await analytics.capturePostHogProductEvent(
      {
        key: 'ph-test',
        host: 'https://eu.i.posthog.com',
        pseudonymizationKey: 'short',
      },
      { kind: 'user', userId: 'user-1', teamId: 'team-1' },
      'team_created',
      { source: 'signup' },
    );

    expect(ctor).not.toHaveBeenCalled();
    expect(captureImmediate).not.toHaveBeenCalled();
  });

  it('captures runtime-validated product events with only pseudonymous actor keys', async () => {
    const analytics = await (import(
      freshModuleUrl(import.meta.resolve('#src/analytics/posthog-node.js'))
    ) as Promise<typeof TestModule1>);
    const pseudonymizationKey = 'a'.repeat(32);
    const userKey = analytics.pseudonymizeAnalyticsId(pseudonymizationKey, 'user', 'user-1');
    const teamKey = analytics.pseudonymizeAnalyticsId(pseudonymizationKey, 'team', 'team-1');

    await analytics.capturePostHogProductEvent(
      {
        key: 'ph-test',
        host: 'https://eu.i.posthog.com',
        pseudonymizationKey,
      },
      { kind: 'user', userId: 'user-1', teamId: 'team-1' },
      'capture_created',
      { captureType: 'text', visibility: 'team' },
    );

    expect(ctor).toHaveBeenCalledWith('ph-test', {
      flushAt: 1,
      flushInterval: 0,
      host: 'https://eu.i.posthog.com',
      disableGeoip: true,
      personProfiles: 'never',
    });
    expect(captureImmediate).toHaveBeenCalledWith({
      distinctId: userKey,
      event: 'capture_created',
      disableGeoip: true,
      options: { process_person_profile: false },
      properties: {
        captureType: 'text',
        visibility: 'team',
        team_key: teamKey,
      },
    });
    expect(captureImmediate.mock.calls[0]?.[0]).not.toHaveProperty('sendFeatureFlags');
    expect(captureImmediate.mock.calls[0]?.[0]).not.toHaveProperty('flags');
    expect(JSON.stringify(captureImmediate.mock.calls)).not.toContain('user-1');
    expect(JSON.stringify(captureImmediate.mock.calls)).not.toContain('team-1');
    expect(shutdown).not.toHaveBeenCalled();
    await analytics.shutdownPostHogNodeClients();
    expect(shutdown).toHaveBeenCalledOnce();
  });

  it('rejects extra properties before the provider receives anything', async () => {
    const analytics = await (import(
      freshModuleUrl(import.meta.resolve('#src/analytics/posthog-node.js'))
    ) as Promise<typeof TestModule1>);

    await expect(
      analytics.capturePostHogProductEvent(
        {
          key: 'ph-test',
          host: 'https://eu.i.posthog.com',
          pseudonymizationKey: 'a'.repeat(32),
        },
        { kind: 'team', teamId: 'team-1' },
        'capture_created',
        {
          captureType: 'text',
          visibility: 'team',
          rawEventId: 'event-1',
        } as never,
      ),
    ).rejects.toThrow();
    expect(ctor).not.toHaveBeenCalled();
    expect(captureImmediate).not.toHaveBeenCalled();
  });

  it('passes only the approved application-owned fixed-stream input to the SDK', async () => {
    const analytics = await (import(
      freshModuleUrl(import.meta.resolve('#src/analytics/posthog-node.js'))
    ) as Promise<typeof TestModule1>);

    await analytics.capturePostHogPersonlessSurfaceRequest(
      { key: 'ph-test', host: 'https://eu.i.posthog.com' },
      'public',
      'help_capture',
    );
    await analytics.capturePostHogPersonlessSurfaceRequest(
      { key: 'ph-test', host: 'https://eu.i.posthog.com' },
      'app',
      'board_detail',
    );

    expect(captureImmediate).toHaveBeenNthCalledWith(1, {
      distinctId: '__timeline_personless__:public:v1',
      event: 'public_surface_requested',
      disableGeoip: true,
      options: { process_person_profile: false },
      properties: { surface: 'help_capture' },
    });
    expect(captureImmediate).toHaveBeenNthCalledWith(2, {
      distinctId: '__timeline_personless__:app:v1',
      event: 'app_surface_requested',
      disableGeoip: true,
      options: { process_person_profile: false },
      properties: { surface: 'board_detail' },
    });
    expect(captureImmediate.mock.calls[0]?.[0]).not.toHaveProperty('sendFeatureFlags');
    expect(captureImmediate.mock.calls[0]?.[0]).not.toHaveProperty('flags');
    expect(captureImmediate.mock.calls[1]?.[0]).not.toHaveProperty('sendFeatureFlags');
    expect(captureImmediate.mock.calls[1]?.[0]).not.toHaveProperty('flags');
    expect(ctor).toHaveBeenCalledOnce();
    await analytics.shutdownPostHogNodeClients();
  });

  it('fails closed for unknown surface values', async () => {
    const analytics = await (import(
      freshModuleUrl(import.meta.resolve('#src/analytics/posthog-node.js'))
    ) as Promise<typeof TestModule1>);

    await expect(
      analytics.capturePostHogPersonlessSurfaceRequest(
        { key: 'ph-test', host: 'https://eu.i.posthog.com' },
        'public',
        '/help/private-token' as never,
      ),
    ).rejects.toThrow();
    expect(ctor).not.toHaveBeenCalled();
  });

  it('fails closed for an unreviewed PostHog ingestion host', async () => {
    const analytics = await (import(
      freshModuleUrl(import.meta.resolve('#src/analytics/posthog-node.js'))
    ) as Promise<typeof TestModule1>);

    await analytics.capturePostHogPersonlessSurfaceRequest(
      { key: 'ph-test', host: 'https://us.i.posthog.com' },
      'public',
      'home',
    );
    expect(ctor).not.toHaveBeenCalled();
    expect(captureImmediate).not.toHaveBeenCalled();
  });

  it('creates a separate cached client when host or key changes', async () => {
    const analytics = await (import(
      freshModuleUrl(import.meta.resolve('#src/analytics/posthog-node.js'))
    ) as Promise<typeof TestModule1>);
    const actor = { kind: 'team' as const, teamId: 'team-1' };

    await analytics.capturePostHogProductEvent(
      {
        key: 'ph-test-a',
        host: 'https://eu.i.posthog.com',
        pseudonymizationKey: 'a'.repeat(32),
      },
      actor,
      'team_created',
      { source: 'manual' },
    );
    await analytics.capturePostHogProductEvent(
      {
        key: 'ph-test-b',
        host: 'https://eu.i.posthog.com',
        pseudonymizationKey: 'a'.repeat(32),
      },
      actor,
      'team_created',
      { source: 'manual' },
    );

    expect(ctor).toHaveBeenCalledTimes(2);
    await analytics.shutdownPostHogNodeClients();
    expect(shutdown).toHaveBeenCalledTimes(2);
  });
});

it('uses reviewed configuration for lifecycle events and never blocks billing on delivery failure', async () => {
  const previous = { ...process.env };
  try {
    process.env.POSTHOG_PROJECT_KEY = 'ph-test';
    process.env.POSTHOG_HOST = 'https://eu.i.posthog.com';
    process.env.ANALYTICS_PSEUDONYMIZATION_KEY = 'a'.repeat(32);
    resetEnvForTests();
    const analytics = await (import(
      freshModuleUrl(import.meta.resolve('#src/analytics/posthog-node.js'))
    ) as Promise<typeof TestModule1>);
    await analytics.captureConfiguredProductEvent(
      { kind: 'team', teamId: 'team-1' },
      'billing_plan_activated',
      { plan: 'team' },
    );
    expect(captureImmediate).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'billing_plan_activated',
        distinctId: analytics.pseudonymizeAnalyticsId('a'.repeat(32), 'team', 'team-1'),
        properties: expect.objectContaining({ plan: 'team' }) as unknown,
      }),
    );
    captureImmediate.mockRejectedValueOnce(new Error('provider unavailable'));
    await expect(
      analytics.captureConfiguredProductEvent(
        { kind: 'team', teamId: 'team-1' },
        'paid_usage_recorded',
        { meter: 'ai' },
      ),
    ).resolves.toBeUndefined();
    await analytics.shutdownPostHogNodeClients();
  } finally {
    process.env = previous;
    resetEnvForTests();
    vi.clearAllMocks();
  }
});
