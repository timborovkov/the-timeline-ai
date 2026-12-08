import { expect } from '@timeline/test-support';
import { vi, freshModuleUrl } from '@timeline/test-support';
import { afterEach, describe, it } from 'bun:test';
import type * as PostHogNodeSdk from 'posthog-node';

import type * as TestModule1 from '#src/analytics/posthog-node.js';
const transport = vi.hoisted(() => ({ fetch: vi.fn() }));

await vi.mock(
  import.meta.resolve('posthog-node'),
  async (importOriginal) => {
    const actual = await importOriginal<typeof PostHogNodeSdk>();
    return {
      ...actual,
      PostHog: class extends actual.PostHog {
        constructor(key: string, options: ConstructorParameters<typeof actual.PostHog>[1]) {
          super(key, {
            ...options,
            captureCompression: 'none',
            fetch: transport.fetch,
          });
        }
      },
    };
  },
  () => import('posthog-node'),
);

afterEach(async () => {
  const analytics = await (import(
    freshModuleUrl(import.meta.resolve('#src/analytics/posthog-node.js'))
  ) as Promise<typeof TestModule1>);
  await analytics.shutdownPostHogNodeClients();
  vi.clearAllMocks();
  vi.resetModules();
});

describe('PostHog Node fixed-stream transport', () => {
  it('sends only approved application data plus mandatory SDK transport metadata', async () => {
    transport.fetch.mockResolvedValue(Response.json({ results: {} }));
    const analytics = await (import(
      freshModuleUrl(import.meta.resolve('#src/analytics/posthog-node.js'))
    ) as Promise<typeof TestModule1>);

    await analytics.capturePostHogPersonlessSurfaceRequest(
      { key: 'ph-test', host: 'https://eu.i.posthog.com' },
      'public',
      'solution_client_project_handoffs',
    );

    expect(transport.fetch).toHaveBeenCalledOnce();
    const [url, request] = transport.fetch.mock.calls[0] as [
      string,
      RequestInit & { body: string },
    ];
    expect(url).toBe('https://eu.i.posthog.com/i/v1/analytics/events');
    expect(transport.fetch.mock.calls.map(([requestUrl]) => String(requestUrl))).not.toEqual(
      expect.arrayContaining([expect.stringContaining('/flags')]),
    );
    expect(request.method).toBe('POST');
    expect(new Headers(request.headers).get('authorization')).toBe('Bearer ph-test');

    const payload = JSON.parse(request.body) as {
      batch: Record<string, unknown>[];
      created_at: string;
    };
    expect(Object.keys(payload).sort()).toEqual(['batch', 'created_at']);
    expect(typeof payload.created_at).toBe('string');
    expect(payload.batch).toHaveLength(1);

    const event = payload.batch[0];
    expect(Object.keys(event ?? {}).sort()).toEqual([
      'distinct_id',
      'event',
      'options',
      'properties',
      'timestamp',
      'uuid',
    ]);
    expect(event).toMatchObject({
      distinct_id: '__timeline_personless__:public:v1',
      event: 'public_surface_requested',
    });
    expect(typeof event?.timestamp).toBe('string');
    expect(typeof event?.uuid).toBe('string');
    expect(event?.options).toEqual({ process_person_profile: false });
    const properties = event?.properties as Record<string, unknown>;
    expect(Object.keys(properties).sort()).toEqual([
      '$geoip_disable',
      '$is_server',
      '$lib',
      '$lib_version',
      'surface',
    ]);
    expect(properties).toMatchObject({
      surface: 'solution_client_project_handoffs',
      $geoip_disable: true,
      $is_server: true,
      $lib: 'posthog-node',
    });
    expect(typeof properties.$lib_version).toBe('string');

    const serialized = JSON.stringify(payload);
    for (const prohibited of [
      'request',
      'pathname',
      'query',
      'referrer',
      'cookie',
      'user_agent',
      'visitor_id',
      'session_id',
      'user_id',
      'team_id',
    ]) {
      expect(serialized).not.toContain(`\"${prohibited}\"`);
    }
  });
});
