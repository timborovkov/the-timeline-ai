import { expect, vi } from '@timeline/test-support';
import { beforeEach, it } from 'bun:test';

const fakes = vi.hoisted(() => ({
  auth: vi.fn(),
  active: vi.fn(),
  enabled: true,
  membership: vi.fn(),
  limit: vi.fn(),
  owned: vi.fn(),
  save: vi.fn(),
  change: vi.fn(),
  folders: vi.fn(),
  request: vi.fn(),
}));
await vi.mock(
  import.meta.resolve('@/lib/auth'),
  () => ({ auth: fakes.auth }),
  () => import('@/lib/auth'),
);
await vi.mock(
  import.meta.resolve('@/lib/active-team'),
  () => ({ resolveActiveTeam: fakes.active }),
  () => import('@/lib/active-team'),
);
await vi.mock(
  import.meta.resolve('@/lib/db'),
  () => ({ db: {} }),
  () => import('@/lib/db'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/env'),
  async () => ({
    ...(await import('@timeline/shared/env')),
    getEnv: () => ({ GRANOLA_ENABLED: fakes.enabled }),
  }),
  () => import('@timeline/shared/env'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/rate-limit'),
  async () => ({ ...(await import('@timeline/shared/rate-limit')), checkRateLimit: fakes.limit }),
  () => import('@timeline/shared/rate-limit'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/team-scope'),
  () => ({
    withTeam: () => ({
      requireMembership: fakes.membership,
      integrations: {
        getOwnedProviderConnection: fakes.owned,
        upsertProviderConnection: fakes.save,
        changeGranolaConnection: fakes.change,
      },
    }),
  }),
  () => import('@timeline/shared/team-scope'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/integrations'),
  async () => ({
    ...(await import('@timeline/shared/integrations')),
    listGranolaFolders: fakes.folders,
    granolaRequest: fakes.request,
  }),
  () => import('@timeline/shared/integrations'),
);
const { POST } = await import('./route');
const ID = '33333333-3333-4333-8333-333333333333';
const credentials = { apiKey: 'synthetic-private-key', keyType: 'personal', scopes: ['personal'] };
const request = (extra: Record<string, unknown> = {}) =>
  new Request('https://timeline.test/api/integrations/granola/connect', {
    method: 'POST',
    headers: { origin: 'https://timeline.test' },
    body: JSON.stringify({ credentials, ...extra }),
  });
beforeEach(() => {
  vi.clearAllMocks();
  fakes.enabled = true;
  fakes.auth.mockResolvedValue({ user: { id: 'user' } });
  fakes.active.mockResolvedValue({ active: { teamId: 'team' } });
  fakes.membership.mockResolvedValue(undefined);
  fakes.limit.mockResolvedValue({ ok: true });
  fakes.owned.mockResolvedValue(null);
  fakes.save.mockResolvedValue({ id: ID });
  fakes.folders.mockResolvedValue([]);
  fakes.request.mockResolvedValue({ notes: [] });
});
it('requires sign-in, rollout enablement, and membership before touching the provider', async () => {
  fakes.auth.mockResolvedValueOnce(null);
  expect((await POST(request())).status).toBe(401);
  fakes.enabled = false;
  expect((await POST(request())).status).toBe(404);
  fakes.enabled = true;
  fakes.membership.mockRejectedValueOnce(new Error('forbidden'));
  expect((await POST(request())).status).toBe(403);
  expect(fakes.folders).not.toHaveBeenCalled();
});
it('validates the key without returning its value', async () => {
  const response = await POST(request());
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    connectionId: ID,
    cleanupPending: false,
    requiresActivation: false,
  });
  fakes.folders.mockRejectedValueOnce(new Error('synthetic-private-key provider detail'));
  const invalid = await POST(request());
  expect(invalid.status).toBe(400);
  expect(await invalid.text()).not.toContain('synthetic-private-key');
});
it('rejects replacing an unowned connection and reports cleanup obligations for an owned one', async () => {
  expect((await POST(request({ connectionId: ID }))).status).toBe(404);
  expect(fakes.change).not.toHaveBeenCalled();
  fakes.owned.mockResolvedValue({ id: ID, provider: 'granola', externalAccountId: 'opaque' });
  fakes.change.mockResolvedValue({ connection: { id: ID }, cleanupPending: true });
  const response = await POST(request({ connectionId: ID }));
  expect(await response.json()).toEqual({
    connectionId: ID,
    cleanupPending: true,
    requiresActivation: true,
  });
});
it('rejects cross-origin and throttled requests before provider validation', async () => {
  const cross = request();
  cross.headers.set('origin', 'https://elsewhere.test');
  expect((await POST(cross)).status).toBe(403);
  fakes.limit.mockResolvedValue({ ok: false });
  expect((await POST(request())).status).toBe(429);
  expect(fakes.folders).not.toHaveBeenCalled();
});
