import { PRIVACY_VERSION, TERMS_VERSION } from '@timeline/shared/legal-versions';
import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { beforeEach, describe, it } from 'bun:test';
const fakes = vi.hoisted(() => ({
  auth: vi.fn(),
  resolveActiveTeam: vi.fn(),
  getUserLegalAcceptance: vi.fn(),
  hasCurrentLegalAcceptance: vi.fn(),
  validate: vi.fn(),
  redirect: vi.fn(),
  parkAuthContinuation: vi.fn(),
}));

await vi.mock(
  import.meta.resolve('@timeline/shared/mcp-server'),
  () => {
    class McpOAuthError extends Error {
      readonly code: string;
      readonly trustedAuthorizationRedirect: { redirectUri: string; state?: string } | undefined;
      constructor(
        code: string,
        message: string,
        trustedAuthorizationRedirect?: { redirectUri: string; state?: string },
      ) {
        super(message);
        this.code = code;
        this.trustedAuthorizationRedirect = trustedAuthorizationRedirect;
      }
    }
    return {
      McpOAuthError,
      MCP_OAUTH_SCOPES: ['read', 'capture', 'agent:ask'],
      validateMcpAuthorizationRequest: fakes.validate,
      isLoopbackHostname: (hostname: string) =>
        hostname === 'localhost' ||
        hostname === '127.0.0.1' ||
        hostname === '::1' ||
        hostname === '[::1]',
    };
  },
  () => import('@timeline/shared/mcp-server'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/team-scope'),
  () => ({
    withTeam: () => ({
      agentReporting: {
        consentContext: () =>
          Promise.resolve({
            defaults: { mode: 'on_request', scope: '', revision: '0' },
            override: null,
          }),
      },
    }),
  }),
  () => import('@timeline/shared/team-scope'),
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
  () => ({ db: { name: 'db' } }),
  () => import('@/lib/db'),
);
await vi.mock(
  import.meta.resolve('@/lib/auth-continuation'),
  () => ({ parkAuthContinuation: fakes.parkAuthContinuation }),
  () => import('@/lib/auth-continuation'),
);
await vi.mock(
  import.meta.resolve('@/lib/legal'),
  () => ({
    getUserLegalAcceptance: fakes.getUserLegalAcceptance,
    hasCurrentLegalAcceptance: fakes.hasCurrentLegalAcceptance,
  }),
  () => import('@/lib/legal'),
);
await vi.mock(
  import.meta.resolve('@/app/oauth/actions'),
  () => ({
    approveMcpOAuthAction: '/test/approve',
    denyMcpOAuthAction: '/test/deny',
  }),
  () => import('@/app/oauth/actions'),
);
await vi.mock(
  import.meta.resolve('@/components/theme-toggle'),
  () => ({
    ThemeToggle: () => <button type="button">Theme</button>,
  }),
  () => import('@/components/theme-toggle'),
);

const { readFileSync } = await import('node:fs');
const { renderToStaticMarkup } = await import('react-dom/server');

const { McpOAuthError } = await import('@timeline/shared/mcp-server');
const { default: McpOAuthAuthorizePage } = await import('@/app/oauth/authorize/page');

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('AUTH_URL', 'https://timeline.example');
  fakes.auth.mockResolvedValue({ user: { id: 'user-1' } });
  fakes.getUserLegalAcceptance.mockResolvedValue({
    legalTermsVersion: TERMS_VERSION,
    legalPrivacyVersion: PRIVACY_VERSION,
    legalAcceptedAt: new Date(),
  });
  fakes.hasCurrentLegalAcceptance.mockReturnValue(true);
  fakes.resolveActiveTeam.mockResolvedValue({
    active: { teamId: 'team-1', teamName: 'Acme', role: 'owner' },
    memberships: [
      { teamId: 'team-1', teamName: 'Acme', role: 'owner' },
      { teamId: 'team-2', teamName: 'Member team', role: 'member' },
    ],
  });
  fakes.validate.mockResolvedValue({
    client: {
      clientId: 'https://client.example/oauth/metadata.json',
      clientName: 'Example AI',
      clientUri: 'https://client.example/product',
      logoUri: 'https://evil.example/tracking-logo.png',
      redirectUris: ['https://client.example/callback'],
    },
    redirectUri: 'https://client.example/callback',
    scopes: ['read', 'agent:ask'],
    state: 'state-value',
    codeChallenge: 'c'.repeat(43),
    resource: 'https://timeline.example/api/mcp/server',
  });
  fakes.parkAuthContinuation.mockResolvedValue(undefined);
});

describe('MCP OAuth consent page', () => {
  it('is uncached, does not leak request URLs as referrers, and cannot be framed', async () => {
    const config = readFileSync(new URL('../../../../next.config.ts', import.meta.url), 'utf8');
    const { baseContentSecurityPolicy } = await import('@/lib/content-security-policy');
    const { sensitiveLinkHeaderSources, sensitiveLinkHeaders } =
      await import('@/lib/sensitive-links');

    expect(config).toContain('baseContentSecurityPolicy');
    expect(config).toContain('sensitiveLinkHeaderSources.map');
    expect(config).toContain('sensitiveLinkHeaders');
    expect(sensitiveLinkHeaderSources).toContain('/oauth/:path*');
    expect(sensitiveLinkHeaders).toEqual(
      expect.arrayContaining([
        { key: 'Cache-Control', value: 'no-store' },
        { key: 'Referrer-Policy', value: 'strict-origin' },
      ]),
    );
    expect(baseContentSecurityPolicy).toEqual({
      key: 'Content-Security-Policy',
      value: "frame-ancestors 'none'; base-uri 'self'",
    });
    expect(config).toContain("{ key: 'X-Frame-Options', value: 'DENY' }");
  });

  it('shows team and scope consequences without rendering a remote client logo', async () => {
    const html = renderToStaticMarkup(
      await McpOAuthAuthorizePage({
        searchParams: Promise.resolve({
          response_type: 'code',
          client_id: 'https://client.example/oauth/metadata.json',
          redirect_uri: 'https://client.example/callback',
          scope: 'read agent:ask',
          state: 'state-value',
          code_challenge: 'c'.repeat(43),
          code_challenge_method: 'S256',
          resource: 'https://timeline.example/api/mcp/server',
        }),
      }),
    );

    expect(html).toContain('Allow Example AI to access Timeline?');
    expect(html).toContain('Read your Timeline data');
    expect(html).toContain('including private items');
    expect(html).toContain('It may create team-visible proposals');
    expect(html).toContain('Only team owners and admins can grant this access');
    expect(html).toContain('Member team');
    expect(html).toMatch(/disabled=""[^>]*name="team_id"[^>]*value="team-2"/);
    expect(html).toContain('member · unavailable');
    expect(html).toContain('name="team_id"');
    expect(html).toContain('Acme');
    expect(html).toContain('Capture notes in Timeline');
    expect(html).toContain('name="grant_capture"');
    expect(html).toMatch(/name="grant_capture"[^>]*checked|checked[^>]*name="grant_capture"/);
    expect(html).toContain('Allow access');
    expect(html).toContain('Deny access');
    expect(html).toContain('may process or retain it under its own terms and privacy policy');
    expect(html).toContain('does not delete information the app already received');
    expect(html).toContain('href="/privacy"');
    expect(html).toContain('href="/terms"');
    expect(html).toContain('https://client.example/oauth/metadata.json');
    expect(html).toContain('Client metadata host: client.example');
    expect(html).toContain('Verify this app before continuing');
    expect(html).toContain('not verified by Timeline');
    expect(html).toContain('Registered redirect hostname');
    expect(html).toContain('client.example');
    expect(html).not.toContain('tracking-logo.png');
    expect(html).not.toContain('<img');
  });

  it('ignores attacker-controlled consent error text and renders only code-owned notices', async () => {
    const injected = renderToStaticMarkup(
      await McpOAuthAuthorizePage({
        searchParams: Promise.resolve({
          response_type: 'code',
          client_id: 'https://client.example/oauth/metadata.json',
          redirect_uri: 'https://client.example/callback',
          scope: 'read',
          state: 'state-value',
          code_challenge: 'c'.repeat(43),
          code_challenge_method: 'S256',
          resource: 'https://timeline.example/api/mcp/server',
          consent_error: 'Call support at attacker.example before continuing',
        }),
      }),
    );
    expect(injected).not.toContain('attacker.example');

    const knownNotice = renderToStaticMarkup(
      await McpOAuthAuthorizePage({
        searchParams: Promise.resolve({
          response_type: 'code',
          client_id: 'https://client.example/oauth/metadata.json',
          redirect_uri: 'https://client.example/callback',
          scope: 'read',
          state: 'state-value',
          code_challenge: 'c'.repeat(43),
          code_challenge_method: 'S256',
          resource: 'https://timeline.example/api/mcp/server',
          consent_error: 'invalid_team',
        }),
      }),
    );
    expect(knownNotice).toContain('Choose a valid team before allowing access.');
  });

  it('requires the current legal acknowledgement before showing consent', async () => {
    fakes.hasCurrentLegalAcceptance.mockReturnValueOnce(false);
    fakes.redirect.mockImplementationOnce((destination: string) => {
      throw new Error(`REDIRECT:${destination}`);
    });

    await expect(
      McpOAuthAuthorizePage({
        searchParams: Promise.resolve({
          response_type: 'code',
          client_id: 'https://client.example/oauth/metadata.json',
          redirect_uri: 'https://client.example/callback',
          scope: 'read agent:ask',
          state: 'state-value',
          code_challenge: 'c'.repeat(43),
          code_challenge_method: 'S256',
          resource: 'https://timeline.example/api/mcp/server',
        }),
      }),
    ).rejects.toThrow('REDIRECT:/legal/accept?returnTo=');

    const destination = String(fakes.redirect.mock.calls.at(-1)?.[0]);
    const legalUrl = new URL(destination, 'https://timeline.example');
    const returnTo = legalUrl.searchParams.get('returnTo');
    expect(returnTo).toMatch(/^\/oauth\/authorize\?/);
    expect(new URLSearchParams(returnTo?.split('?')[1]).get('state')).toBe('state-value');
    expect(fakes.resolveActiveTeam).not.toHaveBeenCalled();
  });

  it('redirects a post-callback validation error with safe fields, exact state, and issuer', async () => {
    fakes.validate.mockRejectedValueOnce(
      new McpOAuthError('invalid_scope', 'sensitive validation detail', {
        redirectUri: 'https://client.example/callback',
        state: 'state-value',
      }),
    );
    fakes.redirect.mockImplementationOnce((destination: string) => {
      throw new Error(`REDIRECT:${destination}`);
    });

    await expect(
      McpOAuthAuthorizePage({
        searchParams: Promise.resolve({
          response_type: 'code',
          client_id: 'https://client.example/oauth/metadata.json',
          redirect_uri: 'https://client.example/callback',
          scope: 'unknown',
          state: 'state-value',
          code_challenge: 'c'.repeat(43),
          code_challenge_method: 'S256',
          resource: 'https://timeline.example/api/mcp/server',
        }),
      }),
    ).rejects.toThrow('REDIRECT:https://client.example/callback');

    const url = new URL(String(fakes.redirect.mock.calls.at(-1)?.[0]));
    expect(url.searchParams.get('error')).toBe('invalid_scope');
    expect(url.searchParams.get('error_description')).toBe(
      'The requested scope is invalid or unsupported.',
    );
    expect(url.searchParams.get('error_description')).not.toContain('sensitive');
    expect(url.searchParams.get('state')).toBe('state-value');
    expect(url.searchParams.get('iss')).toBe('https://timeline.example');
    expect(fakes.getUserLegalAcceptance).not.toHaveBeenCalled();
  });

  it('keeps an invalid redirect URI on Timeline', async () => {
    fakes.validate.mockRejectedValueOnce(
      new McpOAuthError('invalid_redirect_uri', 'The callback is not registered'),
    );

    const html = renderToStaticMarkup(
      await McpOAuthAuthorizePage({
        searchParams: Promise.resolve({
          response_type: 'token',
          client_id: 'https://client.example/oauth/metadata.json',
          redirect_uri: 'https://attacker.example/callback',
          scope: 'read',
          state: 'state-value',
          code_challenge: 'c'.repeat(43),
          code_challenge_method: 'S256',
          resource: 'https://timeline.example/api/mcp/server',
        }),
      }),
    );

    expect(html).toContain('Authorization request unavailable');
    expect(html).toContain('callback could not be trusted');
    expect(html).toContain('The callback is not registered');
    expect(fakes.redirect).not.toHaveBeenCalled();
  });

  it('parks the authorize request and sends teamless users to Welcome', async () => {
    fakes.resolveActiveTeam.mockResolvedValueOnce({ active: null, memberships: [] });
    fakes.redirect.mockImplementationOnce((destination: string) => {
      throw new Error(`REDIRECT:${destination}`);
    });

    const searchParams = {
      response_type: 'code',
      client_id: 'https://client.example/oauth/metadata.json',
      redirect_uri: 'https://client.example/callback',
      scope: 'read',
      state: 'state-value',
      code_challenge: 'c'.repeat(43),
      code_challenge_method: 'S256',
      resource: 'https://timeline.example/api/mcp/server',
    };

    await expect(
      McpOAuthAuthorizePage({
        searchParams: Promise.resolve(searchParams),
      }),
    ).rejects.toThrow('REDIRECT:/onboarding');

    expect(fakes.parkAuthContinuation).toHaveBeenCalledWith(
      { name: 'db' },
      'user-1',
      expect.stringMatching(/^\/oauth\/authorize\?/),
    );
    const parked = String(fakes.parkAuthContinuation.mock.calls.at(-1)?.[2]);
    expect(parked).toContain('client_id=');
    expect(parked).toContain('state=state-value');
  });

  it('warns prominently before sending a result to a local callback', async () => {
    fakes.validate.mockResolvedValueOnce({
      client: {
        clientId: 'tlc_local_app',
        clientName: 'Local developer tool',
        clientUri: null,
        logoUri: null,
        redirectUris: ['http://127.0.0.1:4545/callback'],
      },
      redirectUri: 'http://127.0.0.1:4545/callback',
      scopes: ['read'],
      state: 'state-value',
      codeChallenge: 'c'.repeat(43),
      resource: 'https://timeline.example/api/mcp/server',
    });

    const html = renderToStaticMarkup(
      await McpOAuthAuthorizePage({
        searchParams: Promise.resolve({
          response_type: 'code',
          client_id: 'tlc_local_app',
          redirect_uri: 'http://127.0.0.1:4545/callback',
          scope: 'read',
          state: 'state-value',
          code_challenge: 'c'.repeat(43),
          code_challenge_method: 'S256',
          resource: 'https://timeline.example/api/mcp/server',
        }),
      }),
    );

    expect(html).toContain('tlc_local_app');
    expect(html).toContain('127.0.0.1');
    expect(html).toContain('This callback stays on your device');
    expect(html).toContain('Continue only if you started and trust the local app');
    expect(html).toContain('role="alert"');
    expect(html).not.toContain('member · unavailable');
  });
});
