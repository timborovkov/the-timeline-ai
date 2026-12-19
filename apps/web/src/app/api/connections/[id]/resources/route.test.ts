import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { beforeEach, describe, it } from 'bun:test';
/**
 * Personal provider connection owners can browse live provider resources and
 * decide which sources are shared with the active team. These route tests cover
 * auth, owner-only access, provider validation, and the API contract used by the
 * source picker UI.
 */

const fakes = vi.hoisted(() => ({
  auth: vi.fn(),
  resolveActiveTeam: vi.fn(),
  getProvider: vi.fn(),
  browseResources: vi.fn(),
  validateResourceSelections: vi.fn(),
  getOwnedProviderConnection: vi.fn(),
  getProviderConnectionTokens: vi.fn(),
  listOwnedTeamResourceShares: vi.fn(),
  shareProviderResources: vi.fn(),
}));

await vi.mock(
  import.meta.resolve('@/lib/auth'),
  () => ({ auth: fakes.auth }),
  () => import('@/lib/auth'),
);
await vi.mock(
  import.meta.resolve('@/lib/active-team'),
  () => ({ resolveActiveTeam: fakes.resolveActiveTeam }),
  () => import('@/lib/active-team'),
);
await vi.mock(
  import.meta.resolve('@/lib/db'),
  () => ({ db: {} }),
  () => import('@/lib/db'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/integrations'),
  () => ({
    getProvider: fakes.getProvider,
    adminProviderConnectionCredentialContext: () => ({
      persistTokens: vi.fn(),
      refreshTokens: vi.fn(),
    }),
  }),
  () => import('@timeline/shared/integrations'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/team-scope'),
  () => ({
    withTeam: () => ({
      integrations: {
        getOwnedProviderConnection: fakes.getOwnedProviderConnection,
        getProviderConnectionTokens: fakes.getProviderConnectionTokens,
        listOwnedTeamResourceShares: fakes.listOwnedTeamResourceShares,
        shareProviderResources: fakes.shareProviderResources,
      },
    }),
  }),
  () => import('@timeline/shared/team-scope'),
);

const { GET, PUT } = await import('./route.js');

const USER_ID = '22222222-2222-4222-8222-222222222222';
const TEAM_ID = '11111111-1111-4111-8111-111111111111';
const CONNECTION_ID = '55555555-5555-4555-8555-555555555555';

const connection = {
  id: CONNECTION_ID,
  ownerUserId: USER_ID,
  provider: 'github',
  displayName: 'taylor/github',
  externalAccountId: '42',
  scopes: ['repo'],
  authSecretCiphertext: 'encrypted-token',
  authSecretIv: 'secret-iv',
  authSecretTag: 'secret-tag',
  lastError: null,
  lastConnectedAt: new Date('2026-06-01T00:00:00.000Z'),
  createdAt: new Date('2026-06-01T00:00:00.000Z'),
  updatedAt: new Date('2026-06-01T00:00:00.000Z'),
};

function params() {
  return { params: Promise.resolve({ id: CONNECTION_ID }) };
}

function request(body: unknown): Request {
  return new Request(`https://timeline.test/api/connections/${CONNECTION_ID}/resources`, {
    method: 'PUT',
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  fakes.auth.mockResolvedValue({ user: { id: USER_ID } });
  fakes.resolveActiveTeam.mockResolvedValue({ active: { teamId: TEAM_ID, role: 'member' } });
  fakes.getOwnedProviderConnection.mockResolvedValue(connection);
  fakes.getProviderConnectionTokens.mockResolvedValue({ accessToken: 'token' });
  fakes.getProvider.mockReturnValue({
    browseResources: fakes.browseResources,
    validateResourceSelections: fakes.validateResourceSelections,
  });
  fakes.validateResourceSelections.mockResolvedValue([
    { kind: 'github.org', externalId: 'openai', label: 'OpenAI' },
    { kind: 'github.repo', externalId: 'openai/codex', label: 'openai/codex' },
  ]);
  fakes.browseResources.mockResolvedValue([
    { kind: 'github.org', externalId: 'openai', label: 'OpenAI' },
    { kind: 'github.repo', externalId: 'openai/codex', label: 'openai/codex' },
  ]);
  fakes.listOwnedTeamResourceShares.mockResolvedValue([
    {
      connection,
      share: {
        id: '66666666-6666-4666-8666-666666666666',
        providerConnectionId: CONNECTION_ID,
        resourceKind: 'github.repo',
        externalId: 'openai/codex',
        externalLabel: 'openai/codex',
        revokedAt: null,
      },
    },
    {
      connection: { ...connection, id: '77777777-7777-4777-8777-777777777777' },
      share: {
        id: '88888888-8888-4888-8888-888888888888',
        providerConnectionId: '77777777-7777-4777-8777-777777777777',
        resourceKind: 'github.repo',
        externalId: 'other/repo',
        externalLabel: 'other/repo',
        revokedAt: null,
      },
    },
  ]);
  fakes.shareProviderResources.mockResolvedValue(undefined);
});

describe('/api/connections/[id]/resources', () => {
  it('guards authentication and owner-only connection access', async () => {
    fakes.auth.mockResolvedValueOnce(null);
    const unauthenticated = await GET(new Request('https://timeline.test'), params());
    expect(unauthenticated.status).toBe(401);

    fakes.getOwnedProviderConnection.mockResolvedValueOnce(null);
    const missing = await GET(new Request('https://timeline.test'), params());
    expect(missing.status).toBe(404);
  });

  it('lists live resources and only shares for the owned connection', async () => {
    const response = await GET(new Request('https://timeline.test'), params());

    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      connection: Record<string, unknown>;
      resources: unknown[];
      shares: unknown[];
    };
    expect(payload.connection).toMatchObject({
      id: CONNECTION_ID,
      ownerUserId: USER_ID,
      provider: 'github',
      displayName: 'taylor/github',
      externalAccountId: '42',
      scopes: ['repo'],
    });
    expect(payload.connection).not.toHaveProperty('authSecretCiphertext');
    expect(payload.connection).not.toHaveProperty('authSecretIv');
    expect(payload.connection).not.toHaveProperty('authSecretTag');
    expect(payload.resources).toEqual([
      { kind: 'github.org', externalId: 'openai', label: 'OpenAI' },
      { kind: 'github.repo', externalId: 'openai/codex', label: 'openai/codex' },
    ]);
    expect(payload.shares).toHaveLength(1);
    expect(payload.shares[0]).toMatchObject({
      resourceKind: 'github.repo',
      externalId: 'openai/codex',
    });
    const [integrationArg, tokensArg, ctxArg] = fakes.browseResources.mock.calls[0] as [
      unknown,
      unknown,
      { persistTokens?: unknown },
    ];
    expect(integrationArg).toEqual({ id: CONNECTION_ID, externalAccountId: '42' });
    expect(tokensArg).toEqual({ accessToken: 'token' });
    expect(typeof ctxArg.persistTokens).toBe('function');
  });

  it('forwards Drive picker parentId and query to browseResources', async () => {
    const response = await GET(
      new Request('https://timeline.test/api/connections/x/resources?parentId=folder-1&query=sow'),
      params(),
    );
    expect(response.status).toBe(200);
    const ctxArg = fakes.browseResources.mock.calls[0]?.[2] as {
      parentId?: string;
      query?: string;
    };
    expect(ctxArg).toMatchObject({ parentId: 'folder-1', query: 'sow' });
  });

  it('returns a JSON error when provider resource listing fails', async () => {
    fakes.browseResources.mockRejectedValueOnce(
      new Error('Monday GraphQL errors: Unauthorized field or type'),
    );

    const response = await GET(new Request('https://timeline.test'), params());

    expect(response.status).toBe(502);
    const payload = (await response.json()) as { error: string; reference: string };
    expect(payload.error).toBe('list_resources_failed');
    expect(payload.reference).toMatch(/^[0-9a-f]{8}$/);
    expect(JSON.stringify(payload)).not.toContain('Unauthorized');
  });

  it('keeps local share loading failures separate from provider failures', async () => {
    fakes.listOwnedTeamResourceShares.mockRejectedValueOnce(new Error('database unavailable'));

    const response = await GET(new Request('https://timeline.test'), params());

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ error: 'list_resource_shares_failed' });
  });

  it('validates selected resources before sharing them', async () => {
    const rejected = await PUT(
      request({
        resources: [{ kind: 'github.repo', externalId: 'missing/repo', label: 'Missing' }],
      }),
      params(),
    );
    expect(rejected.status).toBe(400);
    await expect(rejected.json()).resolves.toMatchObject({ error: 'resource_not_in_scope' });
    expect(fakes.shareProviderResources).not.toHaveBeenCalled();

    const accepted = await PUT(
      request({
        resources: [{ kind: 'github.org', externalId: 'openai', label: 'OpenAI' }],
      }),
      params(),
    );
    expect(accepted.status).toBe(200);
    await expect(accepted.json()).resolves.toEqual({ ok: true });
    expect(fakes.shareProviderResources).toHaveBeenCalledWith(CONNECTION_ID, [
      { kind: 'github.org', externalId: 'openai', label: 'OpenAI' },
    ]);
    expect(fakes.browseResources).not.toHaveBeenCalled();
    expect(fakes.validateResourceSelections).toHaveBeenLastCalledWith(
      { id: CONNECTION_ID, externalAccountId: '42' },
      { accessToken: 'token' },
      [{ kind: 'github.org', externalId: 'openai', label: 'OpenAI' }],
      {
        persistTokens: expect.any(Function) as unknown,
        refreshTokens: expect.any(Function) as unknown,
      },
    );
  });

  it('preserves active owned shares that no longer appear in the live provider list', async () => {
    fakes.validateResourceSelections.mockResolvedValueOnce([
      { kind: 'github.org', externalId: 'openai', label: 'OpenAI' },
    ]);
    fakes.listOwnedTeamResourceShares.mockResolvedValueOnce([
      {
        connection,
        share: {
          id: '66666666-6666-4666-8666-666666666666',
          providerConnectionId: CONNECTION_ID,
          resourceKind: 'github.repo',
          externalId: 'openai/legacy',
          externalLabel: 'openai/legacy',
          revokedAt: null,
        },
      },
    ]);

    const accepted = await PUT(
      request({
        resources: [{ kind: 'github.repo', externalId: 'openai/legacy', label: 'openai/legacy' }],
      }),
      params(),
    );

    expect(accepted.status).toBe(200);
    await expect(accepted.json()).resolves.toEqual({ ok: true });
    expect(fakes.shareProviderResources).toHaveBeenCalledWith(CONNECTION_ID, [
      { kind: 'github.repo', externalId: 'openai/legacy', label: 'openai/legacy' },
    ]);
  });

  it('does not preserve stale monday helper boards that are absent from live resources', async () => {
    const mondayConnection = {
      ...connection,
      provider: 'monday',
      displayName: 'Monday.com — acme',
    };
    fakes.getOwnedProviderConnection.mockResolvedValueOnce(mondayConnection);
    fakes.validateResourceSelections.mockResolvedValueOnce([
      { kind: 'monday.board', externalId: 'board-1', label: 'Pipeline' },
    ]);
    fakes.listOwnedTeamResourceShares.mockResolvedValueOnce([
      {
        connection: mondayConnection,
        share: {
          id: '66666666-6666-4666-8666-666666666666',
          providerConnectionId: CONNECTION_ID,
          resourceKind: 'monday.board',
          externalId: 'subitems-board-1',
          externalLabel: 'Subitems of Pipeline',
          revokedAt: null,
        },
      },
    ]);

    const rejected = await PUT(
      request({
        resources: [
          {
            kind: 'monday.board',
            externalId: 'subitems-board-1',
            label: 'Subitems of Pipeline',
          },
        ],
      }),
      params(),
    );

    expect(rejected.status).toBe(400);
    await expect(rejected.json()).resolves.toMatchObject({ error: 'resource_not_in_scope' });
    expect(fakes.shareProviderResources).not.toHaveBeenCalled();
  });

  it('preserves monday WorkDoc shares that are absent from an incomplete live resource list', async () => {
    const mondayConnection = {
      ...connection,
      provider: 'monday',
      displayName: 'Monday.com — acme',
    };
    fakes.getOwnedProviderConnection.mockResolvedValueOnce(mondayConnection);
    fakes.validateResourceSelections.mockResolvedValueOnce([
      { kind: 'monday.board', externalId: 'board-1', label: 'Pipeline' },
    ]);
    fakes.listOwnedTeamResourceShares.mockResolvedValueOnce([
      {
        connection: mondayConnection,
        share: {
          id: '66666666-6666-4666-8666-666666666666',
          providerConnectionId: CONNECTION_ID,
          resourceKind: 'monday.doc',
          externalId: 'doc-1',
          externalLabel: 'Launch notes',
          revokedAt: null,
        },
      },
    ]);

    const accepted = await PUT(
      request({
        resources: [{ kind: 'monday.doc', externalId: 'doc-1', label: 'Launch notes' }],
      }),
      params(),
    );

    expect(accepted.status).toBe(200);
    await expect(accepted.json()).resolves.toEqual({ ok: true });
    expect(fakes.shareProviderResources).toHaveBeenCalledWith(CONNECTION_ID, [
      { kind: 'monday.doc', externalId: 'doc-1', label: 'Launch notes' },
    ]);
  });
});

it('requires explicit Granola team-sharing consent and history choice', async () => {
  fakes.getOwnedProviderConnection.mockResolvedValue({ ...connection, provider: 'granola' });
  fakes.validateResourceSelections.mockResolvedValue([
    { kind: 'granola.folder', externalId: 'fol_example' },
  ]);
  const resources = [{ kind: 'granola.folder', externalId: 'fol_example' }];
  const rejected = await PUT(request({ resources }), params());
  expect(rejected.status).toBe(400);
  expect(fakes.shareProviderResources).not.toHaveBeenCalled();
  const accepted = await PUT(
    request({ resources, granolaConsent: true, captureHistory: 'new_only' }),
    params(),
  );
  expect(accepted.status).toBe(200);
  expect(fakes.shareProviderResources).toHaveBeenCalledWith(CONNECTION_ID, resources, 'new_only');
});
