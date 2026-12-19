import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import type { externalFetch } from '#src/http/external-fetch.js';
import {
  ensureFreshOAuthTokens,
  isInvalidGrantBody,
  oauthTokensFromBody,
  postOAuthTokenForm,
  type OAuthTokenEndpoint,
  type RefreshableOAuthTokens,
} from '#src/integrations/oauth-tokens.js';
import type { ResourceAccessContext } from '#src/integrations/resource-access.js';
import { ProviderAuthorizationError } from '#src/integrations/types.js';

function endpoint(response: Response, overrides: Partial<OAuthTokenEndpoint> = {}) {
  const fetch = (() => Promise.resolve(response)) as unknown as typeof externalFetch;
  return {
    provider: 'linear',
    fetch,
    url: 'https://example.test/token',
    isAuthorizationFailure: (status: number) => status === 400 || status === 401,
    failureMessage: (status: number) => `failed ${String(status)}`,
    parseSuccess: (text: string) => JSON.parse(text) as Record<string, unknown>,
    ...overrides,
  } satisfies OAuthTokenEndpoint;
}

describe('postOAuthTokenForm', () => {
  it('classifies authorization failures per provider and keeps other failures transient', async () => {
    await expect(
      postOAuthTokenForm(endpoint(new Response('{}', { status: 401 })), {}),
    ).rejects.toBeInstanceOf(ProviderAuthorizationError);
    await expect(
      postOAuthTokenForm(endpoint(new Response('{}', { status: 503 })), {}),
    ).rejects.toThrow('failed 503');
    const invalidGrantOnly = {
      isAuthorizationFailure: (_: number, body: unknown) => isInvalidGrantBody(body),
    };
    await expect(
      postOAuthTokenForm(
        endpoint(new Response('{"error":"other"}', { status: 400 }), invalidGrantOnly),
        {},
      ),
    ).rejects.toThrow('failed 400');
    await expect(
      postOAuthTokenForm(
        endpoint(new Response('{"error":"invalid_grant"}', { status: 400 }), invalidGrantOnly),
        {},
      ),
    ).rejects.toBeInstanceOf(ProviderAuthorizationError);
  });

  it('returns the parsed success body', async () => {
    expect(await postOAuthTokenForm(endpoint(new Response('{"access_token":"a"}')), {})).toEqual({
      access_token: 'a',
    });
  });
});

describe('oauthTokensFromBody', () => {
  it('keeps the previous refresh token, type and scope when a refresh omits them', () => {
    const tokens = oauthTokensFromBody(
      { token: 'next', expires_in: 60 },
      { access_token: 'old', refresh_token: 'r', token_type: 'bearer', scope: 's' },
      { label: 'Test', accessTokenKeys: ['access_token', 'token'] },
    );
    expect(tokens).toMatchObject({
      access_token: 'next',
      refresh_token: 'r',
      token_type: 'bearer',
      scope: 's',
    });
    expect(tokens.expires_at).toBeGreaterThan(Date.now());
    expect(() =>
      oauthTokensFromBody({}, undefined, { label: 'Test', accessTokenKeys: ['access_token'] }),
    ).toThrow('Test token exchange returned no access_token');
  });
});

describe('ensureFreshOAuthTokens', () => {
  const stale: RefreshableOAuthTokens = { access_token: 'old', refresh_token: 'r', expires_at: 1 };
  const fresh: RefreshableOAuthTokens = { access_token: 'new', refresh_token: 'r2', expires_at: 2 };
  const policy = {
    needsRefresh: (tokens: RefreshableOAuthTokens) => tokens.access_token === 'old',
    refresh: () => Promise.resolve(fresh),
  };

  function persistingContext() {
    const persisted: Record<string, unknown>[] = [];
    const ctx: ResourceAccessContext = {
      persistTokens: (tokens) => {
        persisted.push(tokens);
        return Promise.resolve();
      },
    };
    return { ctx, persisted };
  }

  it('returns current tokens without refreshing when they are fresh', async () => {
    expect(
      await ensureFreshOAuthTokens(fresh, undefined, { ...policy, withoutPersistence: 'throw' }),
    ).toBe(fresh);
  });

  it('refuses or refreshes unsaved without a persistence target, per provider policy', async () => {
    await expect(
      ensureFreshOAuthTokens(stale, undefined, {
        ...policy,
        withoutPersistence: 'throw',
        persistenceRequiredMessage: 'needs persistence',
      }),
    ).rejects.toThrow('needs persistence');
    expect(
      await ensureFreshOAuthTokens(stale, undefined, { ...policy, withoutPersistence: 'refresh' }),
    ).toEqual(fresh);
  });

  it('persists changed tokens, and unchanged ones only when asked', async () => {
    const changed = persistingContext();
    await ensureFreshOAuthTokens(stale, changed.ctx, { ...policy, withoutPersistence: 'refresh' });
    expect(changed.persisted).toEqual([{ ...fresh }]);

    const unchanged = persistingContext();
    const same = {
      needsRefresh: () => true,
      refresh: (t: RefreshableOAuthTokens) => Promise.resolve(t),
    };
    await ensureFreshOAuthTokens(stale, unchanged.ctx, { ...same, withoutPersistence: 'refresh' });
    expect(unchanged.persisted).toEqual([]);
    await ensureFreshOAuthTokens(stale, unchanged.ctx, {
      ...same,
      withoutPersistence: 'refresh',
      persistUnchanged: true,
    });
    expect(unchanged.persisted).toEqual([{ ...stale }]);
  });

  it('refreshes against the latest stored tokens under the refresh lock', async () => {
    let refreshed = 0;
    const lockWith = (storedTokens: Record<string, unknown>): ResourceAccessContext => ({
      persistTokens: () => Promise.reject(new Error('lock persists')),
      refreshTokens: (refresh) => refresh(storedTokens),
    });
    const counting = {
      ...policy,
      refresh: () => {
        refreshed += 1;
        return Promise.resolve(fresh);
      },
      withoutPersistence: 'throw' as const,
    };
    // Another process already refreshed: the stored tokens are returned as-is.
    expect(await ensureFreshOAuthTokens(stale, lockWith({ ...fresh }), counting)).toEqual(fresh);
    expect(refreshed).toBe(0);
    expect(await ensureFreshOAuthTokens(stale, lockWith({ ...stale }), counting)).toEqual(fresh);
    expect(refreshed).toBe(1);
  });
});
