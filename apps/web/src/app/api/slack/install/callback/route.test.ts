import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';
const ENV_BACKUP = { ...process.env };

const fakes = vi.hoisted(() => ({
  auth: vi.fn(),
  redirect: vi.fn(),
  requireMembership: vi.fn(),
  auditRecord: vi.fn(),
  getFirstRun: vi.fn(),
  safeMarkOnboardingStep: vi.fn(),
  verifySlackOAuthState: vi.fn(),
  oauthV2Access: vi.fn(),
  upsertSlackWorkspaceFromOAuth: vi.fn(),
  trackProductEventBestEffort: vi.fn(),
}));

await vi.mock(
  import.meta.resolve('@/lib/auth'),
  () => ({ auth: fakes.auth }),
  () => import('@/lib/auth'),
);
await vi.mock(
  import.meta.resolve('@/lib/db'),
  () => ({ db: {} }),
  () => import('@/lib/db'),
);
await vi.mock(
  import.meta.resolve('@/lib/onboarding'),
  () => ({ safeMarkOnboardingStep: fakes.safeMarkOnboardingStep }),
  () => import('@/lib/onboarding'),
);
await vi.mock(
  import.meta.resolve('@/lib/analytics'),
  () => ({ trackProductEventBestEffort: fakes.trackProductEventBestEffort }),
  () => import('@/lib/analytics'),
);
await vi.mock(
  import.meta.resolve('next/navigation'),
  async () => ({
    ...(await import('next/navigation')),
    redirect: fakes.redirect,
  }),
  () => import('next/navigation'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/team-scope'),
  () => ({
    withTeam: () => ({
      requireMembership: fakes.requireMembership,
      audit: { record: fakes.auditRecord },
      onboarding: { getFirstRun: fakes.getFirstRun },
    }),
  }),
  () => import('@timeline/shared/team-scope'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/slack'),
  async () => {
    const actual = await import('@timeline/shared/slack');
    return {
      ...actual,
      SlackApi: class {
        oauthV2Access = fakes.oauthV2Access;
      },
      verifySlackOAuthState: fakes.verifySlackOAuthState,
      upsertSlackWorkspaceFromOAuth: fakes.upsertSlackWorkspaceFromOAuth,
    };
  },
  () => import('@timeline/shared/slack'),
);

const { resetEnvForTests } = await import('@timeline/shared/env');

const { GET } = await import('./route.js');

it('shows actionable rotation recovery without persisting a failed install', async () => {
  fakes.oauthV2Access.mockRejectedValueOnce(new Error('slack_token_rotation_unsupported'));
  await expect(GET(request({ code: 'code', state: 'state' }))).rejects.toThrow(
    'NEXT_REDIRECT:/app/connections/sources?error=slack_token_rotation_unsupported',
  );
  expect(fakes.upsertSlackWorkspaceFromOAuth).not.toHaveBeenCalled();
});

interface WorkspaceUpsertInput {
  db: unknown;
  oauth: { access_token?: string };
  installedByUserId: string;
  teamId: string;
}

function request(params: Record<string, string | undefined> = {}) {
  const url = new URL('https://timeline.test/api/slack/install/callback');
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(key, value);
  }
  return new Request(url);
}

beforeEach(() => {
  process.env.AUTH_SECRET = 'test-auth-secret-1234567890';
  process.env.AUTH_URL = 'https://timeline.test';
  process.env.DATABASE_URL = 'postgres://user:pass@localhost:5432/timeline';
  process.env.SLACK_CLIENT_ID = 'slack-client-id';
  process.env.SLACK_CLIENT_SECRET = 'slack-client-secret';
  resetEnvForTests();
  fakes.auth.mockResolvedValue({ user: { id: 'user-1' } });
  fakes.requireMembership.mockResolvedValue('admin');
  fakes.verifySlackOAuthState.mockReturnValue({
    kind: 'install',
    teamId: 'team-1',
    userId: 'user-1',
    nonce: 'nonce',
    createdAt: Date.now(),
  });
  fakes.oauthV2Access.mockResolvedValue({
    ok: true,
    access_token: 'xoxb-token',
    token_type: 'bot',
    scope: 'commands,chat:write',
    team: { id: 'T_SLACK', name: 'Acme' },
    authed_user: { id: 'U_SLACK', access_token: 'xoxp-token', scope: 'identity.basic' },
  });
  fakes.upsertSlackWorkspaceFromOAuth.mockResolvedValue('workspace-1');
  fakes.safeMarkOnboardingStep.mockResolvedValue(true);
  fakes.getFirstRun.mockResolvedValue(null);
  fakes.redirect.mockImplementation((target: string) => {
    throw new Error(`NEXT_REDIRECT:${target}`);
  });
  vi.clearAllMocks();
});

afterEach(() => {
  process.env = { ...ENV_BACKUP };
  resetEnvForTests();
});

describe('GET /api/slack/install/callback', () => {
  it('rejects missing OAuth parameters and invalid install state', async () => {
    await expect(GET(request({ code: 'code-1' }))).rejects.toThrow(
      'NEXT_REDIRECT:/app/team/slack?error=missing_oauth',
    );

    fakes.verifySlackOAuthState.mockReturnValueOnce({
      kind: 'user_link',
      teamId: 'team-1',
      userId: 'user-1',
      nonce: 'nonce',
      createdAt: Date.now(),
    });

    await expect(GET(request({ code: 'code-1', state: 'bad-state' }))).rejects.toThrow(
      'NEXT_REDIRECT:/app/team/slack?error=invalid_state',
    );
  });

  it('exchanges the install code, stores the workspace, audits, and marks onboarding', async () => {
    await expect(GET(request({ code: 'code-1', state: 'valid-state' }))).rejects.toThrow(
      'NEXT_REDIRECT:/app/team/slack?installed=1',
    );

    expect(fakes.requireMembership).toHaveBeenCalledWith('admin');
    expect(fakes.oauthV2Access).toHaveBeenCalledWith({
      clientId: 'slack-client-id',
      clientSecret: 'slack-client-secret',
      code: 'code-1',
      redirectUri: 'https://timeline.test/api/slack/install/callback',
    });
    const [[workspaceUpsertInput]] = fakes.upsertSlackWorkspaceFromOAuth.mock.calls as [
      [WorkspaceUpsertInput],
    ];
    expect(workspaceUpsertInput).toMatchObject({
      db: {},
      installedByUserId: 'user-1',
      teamId: 'team-1',
    });
    expect(workspaceUpsertInput.oauth.access_token).toBe('xoxb-token');
    expect(fakes.auditRecord).toHaveBeenCalledWith({
      action: 'slack.connect',
      targetType: 'slack_workspace',
      targetId: 'workspace-1',
      metadata: { slack_team_id: 'T_SLACK', slack_team_name: 'Acme' },
    });
    expect(fakes.safeMarkOnboardingStep).toHaveBeenCalledWith(
      expect.objectContaining({ audit: { record: fakes.auditRecord } }),
      'slack',
    );
    expect(fakes.trackProductEventBestEffort).toHaveBeenCalledWith(
      { kind: 'user', userId: 'user-1', teamId: 'team-1' },
      'agent_deployed_on_channel',
      { channel: 'slack' },
    );
  });

  it('returns first-run Slack starters to onboarding after install', async () => {
    fakes.getFirstRun.mockResolvedValueOnce({
      starterPath: 'slack',
      phase: 'processing',
    });
    await expect(GET(request({ code: 'code-1', state: 'valid-state' }))).rejects.toThrow(
      'NEXT_REDIRECT:/onboarding',
    );
  });
});
