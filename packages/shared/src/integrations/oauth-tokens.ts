import type { externalFetch } from '#src/http/external-fetch.js';
import { numberValue, stringValue } from '#src/integrations/payload-values.js';
import type { ResourceAccessContext } from '#src/integrations/resource-access.js';
import { ProviderAuthorizationError, type NativeProviderId } from '#src/integrations/types.js';

type StoredTokens = Record<string, unknown>;

export interface OAuthTokenEndpoint {
  provider: NativeProviderId;
  fetch: typeof externalFetch;
  url: string;
  /**
   * Providers disagree on which failed statuses mean the grant is unusable
   * (revoked or expired) rather than a transient token-endpoint failure.
   */
  isAuthorizationFailure: (status: number, body: unknown) => boolean;
  failureMessage: (status: number) => string;
  /** Parses a successful response body; throws when the provider returned something unusable. */
  parseSuccess: (text: string) => Record<string, unknown>;
}

function lenientJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/** POSTs a form-encoded OAuth grant and classifies failures as authorization or transient errors. */
export async function postOAuthTokenForm(
  endpoint: OAuthTokenEndpoint,
  body: Record<string, string>,
): Promise<Record<string, unknown>> {
  const res = await endpoint.fetch(endpoint.url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
  });
  const text = await res.text();
  if (!res.ok) {
    if (endpoint.isAuthorizationFailure(res.status, lenientJson(text)))
      throw new ProviderAuthorizationError(endpoint.provider);
    throw new Error(endpoint.failureMessage(res.status));
  }
  return endpoint.parseSuccess(text);
}

export function isInvalidGrantBody(body: unknown): boolean {
  return (
    typeof body === 'object' && body !== null && 'error' in body && body.error === 'invalid_grant'
  );
}

export interface RefreshableOAuthTokens {
  access_token: string;
  refresh_token?: string;
  token_type?: string;
  scope?: string;
  expires_at?: number;
}

/**
 * Reads a standard OAuth token response, keeping previous refresh token, type and
 * scope when a refresh response omits them.
 */
export function oauthTokensFromBody(
  body: Record<string, unknown>,
  previous: RefreshableOAuthTokens | undefined,
  input: { label: string; accessTokenKeys: readonly string[] },
): RefreshableOAuthTokens {
  let access: string | null = null;
  for (const key of input.accessTokenKeys) access ??= stringValue(body[key]);
  if (!access) throw new Error(`${input.label} token exchange returned no access_token`);
  const refreshToken =
    stringValue(body.refresh_token) ?? stringValue(body.refreshToken) ?? previous?.refresh_token;
  const tokenType = stringValue(body.token_type) ?? previous?.token_type;
  const scope = stringValue(body.scope) ?? previous?.scope;
  const expiresIn = numberValue(body.expires_in);
  const expiresAt = expiresIn ? Date.now() + expiresIn * 1000 : null;
  return {
    access_token: access,
    ...(refreshToken ? { refresh_token: refreshToken } : {}),
    ...(tokenType ? { token_type: tokenType } : {}),
    ...(scope ? { scope } : {}),
    ...(expiresAt ? { expires_at: expiresAt } : {}),
  };
}

export interface TokenRefreshPolicy<T> {
  needsRefresh: (tokens: T) => boolean;
  refresh: (tokens: T) => Promise<T>;
  /** Reads the latest stored tokens inside the cross-process refresh lock. */
  readStored?: (stored: StoredTokens) => T;
  /**
   * Without a persistence target a rotated refresh token would be lost, so
   * providers that rotate on every refresh refuse instead of refreshing.
   */
  withoutPersistence: 'refresh' | 'throw';
  persistenceRequiredMessage?: string;
  /** Persist even when the refreshed tokens equal the stored ones. */
  persistUnchanged?: boolean;
}

interface AccessTokens {
  access_token: string;
  refresh_token?: string | null | undefined;
  expires_at?: number | undefined;
}

function changed(a: AccessTokens, b: AccessTokens): boolean {
  return (
    a.access_token !== b.access_token ||
    a.refresh_token !== b.refresh_token ||
    a.expires_at !== b.expires_at
  );
}

/**
 * Refreshes near-expiry tokens. With a refresh lock the refresh runs against the
 * latest stored tokens and the lock persists the result; otherwise the refreshed
 * tokens are persisted directly when a persistence target exists.
 */
export async function ensureFreshOAuthTokens<T extends AccessTokens>(
  tokens: T,
  ctx: ResourceAccessContext | undefined,
  policy: TokenRefreshPolicy<T>,
): Promise<T> {
  if (!policy.needsRefresh(tokens)) return tokens;
  if (!ctx && policy.withoutPersistence === 'throw')
    throw new Error(policy.persistenceRequiredMessage ?? 'Token refresh requires persistence');
  if (ctx?.refreshTokens) {
    const read = policy.readStored ?? ((stored: StoredTokens) => stored as unknown as T);
    const stored = await ctx.refreshTokens(async (current) => {
      const latest = read(current);
      return policy.needsRefresh(latest)
        ? ((await policy.refresh(latest)) as unknown as StoredTokens)
        : current;
    });
    return read(stored);
  }
  const refreshed = await policy.refresh(tokens);
  if (ctx && (policy.persistUnchanged || changed(refreshed, tokens)))
    await ctx.persistTokens({ ...(refreshed as unknown as StoredTokens) });
  return refreshed;
}
