import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, createSign } from 'node:crypto';

import { z } from 'zod';

import { verifyHmacSha256Hex } from '#src/crypto/hmac.js';
import { getEnv } from '#src/env.js';
import { formatErrorCause } from '#src/http/error-cause.js';
import { ExternalHttpError } from '#src/http/external-fetch.js';
import {
  DEFAULT_GITHUB_HISTORY_DAYS,
  GITHUB_HISTORY_RESOURCE,
  githubHistoryCursorSchema,
} from '#src/integrations/github-history.js';
import { numberValue, recordValue, stringValue } from '#src/integrations/payload-values.js';
import {
  providerFetch,
  providerResponseLimit,
  withProviderAccount,
} from '#src/integrations/request.js';
import {
  defineResourceAccess,
  type ResourceAccessContext,
} from '#src/integrations/resource-access.js';
import { exactTargetSelections } from '#src/integrations/selection-policy.js';
import { resolveSignalClassForEvent } from '#src/integrations/signal-class.js';
import {
  attachSyncContinuation,
  attachSyncContinuations,
  type IntegrationEvent,
  type OAuthIntegrationProvider,
  type OAuthCallbackInput,
  type OAuthCallbackOutput,
  type OAuthStartInput,
  ProviderRateLimitError,
  ProviderAuthorizationError,
  type ProviderResource,
  type SyncContext,
  type SyncContinuation,
  type SyncPartialFailure,
  type SyncSelection,
} from '#src/integrations/types.js';
import { childLogger } from '#src/logger.js';

const fetch = providerFetch('github', {
  // Leave headroom for interactive installation calls; sync classifies limited responses itself.
  reservedCapacity: 250,
  returnLimitedResponses: true,
});

// Phase 11 — GitHub provider.
//
// User OAuth discovers GitHub App installations; repository capture requires
// the matching installation token.
//
// Sync surface per selected repo:
//   - Pull requests (open + closed, with merged_at)
//   - PR review summaries + inline review comments
//   - Issues (filtered to exclude PR rows)
//   - Issue / pull-request conversation comments
//   - Releases
//   - Recent commits on the default branch
//   - Workflow runs (CI state)
//
// Idempotency for issue/PR is by lifecycle buckets, not `updated_at`, so
// title/body edits and timestamp churn reuse the raw_event. Webhook
// transitions that can repeat (reopened/closed/…) append updated_at;
// `opened` stays lifecycle-only so the follow-up poll does not double-ingest.
// Releases key by lifecycle + content digest; workflow runs by conclusion +
// run_attempt. Commits key by SHA; reviews by submitted_at; comments stay
// content-hashed.

const log = childLogger('integrations:github');

const githubLogStore = new AsyncLocalStorage<{
  integrationId?: string | undefined;
  installationId?: string | undefined;
}>();

function githubLogKind(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  if (/rate limit|github_rate_limited|provider_rate_limited/i.test(text)) return 'rate_limited';
  if (
    /\b(?:401|403|404)\b/.test(text) ||
    /bad credentials|not found|resource not accessible/i.test(text)
  ) {
    return 'access_revoked';
  }
  if (err instanceof ExternalHttpError) return err.code;
  return 'fetch_error';
}

function warnGithubFetch(
  event: string,
  fields: { err: unknown; repo?: string; state?: string; surface?: string; pr?: number },
): void {
  const ctx = githubLogStore.getStore();
  const kind = githubLogKind(fields.err);
  const integrationId = ctx?.integrationId ?? 'none';
  const installationId = ctx?.installationId ?? 'none';
  const repo = fields.repo ?? 'none';
  log.warn(
    {
      err: fields.err,
      repo: fields.repo,
      integrationId: ctx?.integrationId,
      installationId: ctx?.installationId,
      githubErrorKind: kind,
      ...(fields.state ? { state: fields.state } : {}),
      ...(fields.surface ? { surface: fields.surface } : {}),
      ...(fields.pr !== undefined ? { pr: fields.pr } : {}),
    },
    `${event}: ${kind} integration=${integrationId} installation=${installationId} repo=${repo} ${formatErrorCause(fields.err)}`,
  );
}

const AUTH_URL = 'https://github.com/login/oauth/authorize';
const TOKEN_URL = 'https://github.com/login/oauth/access_token';
const API_BASE = 'https://api.github.com';

const SCOPES = ['repo', 'read:org'];
export const GITHUB_RATE_LIMIT_CODE = 'github_rate_limited';
const E2E_GITHUB_OAUTH_CODE = 'e2e-github-oauth-success';
const GITHUB_QUOTA_RESERVE = 250;
const GITHUB_ORG_REPO_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

type GithubRateLimitKind = 'primary' | 'secondary' | 'unknown';

export class GithubRateLimitError extends ProviderRateLimitError {
  override readonly code = GITHUB_RATE_LIMIT_CODE;
  override readonly provider = 'github';
  readonly rateLimitKind: GithubRateLimitKind;
  readonly path: string;

  constructor(input: {
    path: string;
    retryAt: Date;
    retryAfterSeconds: number;
    rateLimitKind: GithubRateLimitKind;
    externalAccountId?: string;
  }) {
    super({
      provider: 'github',
      retryAt: input.retryAt,
      retryAfterSeconds: input.retryAfterSeconds,
      scope: input.rateLimitKind,
      reason: GITHUB_RATE_LIMIT_CODE,
      message: `github_rate_limited: GitHub API rate limit reached; retry after ${input.retryAt.toISOString()}`,
      ...(input.externalAccountId ? { externalAccountId: input.externalAccountId } : {}),
    });
    this.name = 'GithubRateLimitError';
    this.path = input.path;
    this.rateLimitKind = input.rateLimitKind;
  }
}

interface GithubTokens {
  access_token: string;
  refresh_token?: string;
  refresh_token_expires_at?: number;
  scope?: string;
  token_type?: string;
  expires_at?: number;
  github_app_installations?: GithubInstallationSummary[];
  github_app_installation_tokens?: Record<string, GithubInstallationAccessToken>;
  github_installation_id?: string;
  github_installation_access_token?: string;
}

interface GithubRequestBudget {
  remaining?: number;
  resetAt?: Date;
  limitedPath?: string;
  externalAccountId?: string;
}

interface GithubConditionalValidator {
  etag?: string;
  lastModified?: string;
}

interface GithubConversationContinuation {
  /** Exact `since` value for the in-progress ascending comment scan. */
  since: string;
  /** Next page in a bounded drain or replay pass. */
  page: number;
  /**
   * A multi-page traversal is provisional because GitHub's offset pages can
   * move. Once it reaches the end, replay from page one before promoting its
   * timestamp boundary. Cursors written by the previous implementation omit
   * this and are treated as a replay from page one.
   */
  phase?: 'drain' | 'replay';
  /** Latest GitHub timestamp observed while completing this provisional scan. */
  max_updated_at?: string;
  /** Rolling fingerprint of the preceding complete traversal to verify. */
  expected_fingerprint?: string;
  /** Partial rolling fingerprint for the currently resumable traversal. */
  scan_fingerprint?: string;
  /** Number of immediate-changing replay boundaries handled in this checkpoint. */
  replay_attempts?: number;
  /** The persisted backoff deadline for the next replay attempt. */
  replay_retry_at?: string;
  /** Number of consecutive transient fetch failures for this checkpoint. */
  recovery_attempts?: number;
  /** The persisted backoff deadline for the next transient recovery attempt. */
  recovery_retry_at?: string;
}

type GithubConditionalResult<T> =
  | { status: 'ok'; data: T; validator?: GithubConditionalValidator }
  | { status: 'not_modified'; validator?: GithubConditionalValidator };

interface GithubInstallationSummary {
  id: string;
  account_login?: string;
  account_type?: string;
}

interface GithubInstallationAccessToken {
  token: string;
  expires_at: number;
}

interface GithubOrgRepoCursor {
  repos?: string[];
  added_at?: Record<string, string>;
  fetched_at?: string;
}

/**
 * Refresh a GitHub App user-to-server access token. GitHub Apps with the
 * "expire user authorization tokens" option issue 8-hour access tokens
 * + 6-month refresh tokens; the legacy OAuth-app path issues long-lived
 * tokens without a refresh leg. Returns the input unchanged when no
 * refresh_token is stored (legacy install or the option is disabled).
 */
async function ensureGithubAccessToken(
  tokens: GithubTokens,
  ctx?: ResourceAccessContext,
): Promise<GithubTokens> {
  const env = getEnv();
  if (!env.GITHUB_APP_CLIENT_ID || !env.GITHUB_APP_CLIENT_SECRET) return tokens;
  const now = Date.now();
  // 60s skew on access-token expiry — concurrent in-flight calls don't
  // hit a 401 race on GitHub's side.
  if (tokens.expires_at && tokens.expires_at > now + 60_000) return tokens;
  if (ctx?.refreshTokens)
    return (await ctx.refreshTokens(async (current) => ({
      ...(await ensureGithubAccessToken(current as unknown as GithubTokens)),
    }))) as unknown as GithubTokens;
  if (!tokens.refresh_token) return tokens;
  // Refresh-token has its own 6-month TTL; surfacing this lets the
  // caller catch it explicitly and surface needs_reauth.
  if (tokens.refresh_token_expires_at && tokens.refresh_token_expires_at <= now) {
    throw new Error('github_refresh_token_expired — reconnect required');
  }
  const body = await postJson(TOKEN_URL, {
    client_id: env.GITHUB_APP_CLIENT_ID,
    client_secret: env.GITHUB_APP_CLIENT_SECRET,
    grant_type: 'refresh_token',
    refresh_token: tokens.refresh_token,
  });
  const access = typeof body.access_token === 'string' ? body.access_token : '';
  if (!access) throw new Error('GitHub refresh returned no access token');
  const expiresIn = Number(body.expires_in ?? 0);
  const refreshExpiresIn = Number(body.refresh_token_expires_in ?? 0);
  return {
    ...tokens,
    access_token: access,
    ...(expiresIn ? { expires_at: now + expiresIn * 1000 } : {}),
    ...(typeof body.refresh_token === 'string' ? { refresh_token: body.refresh_token } : {}),
    ...(refreshExpiresIn ? { refresh_token_expires_at: now + refreshExpiresIn * 1000 } : {}),
    ...(typeof body.scope === 'string' ? { scope: body.scope } : {}),
  };
}

async function postJson(
  url: string,
  body: Record<string, string>,
): Promise<Record<string, unknown>> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  if (!res.ok) {
    const quota = providerResponseLimit('github', res, text);
    if (quota) throw quota;
    if (res.status === 401) throw new ProviderAuthorizationError('github');
    throw new Error(`GitHub OAuth failed: HTTP ${String(res.status)}`);
  }
  if (recordValue(parsed)?.error) throw new ProviderAuthorizationError('github');
  return parsed as Record<string, unknown>;
}

type GithubAuthMode = 'api' | 'user';

function githubAuthorizationToken(tokens: GithubTokens, authMode: GithubAuthMode): string {
  if (authMode === 'user') return tokens.access_token;
  return tokens.github_installation_access_token ?? tokens.access_token;
}

function deterministicGithubOAuthCallback(input: OAuthCallbackInput): OAuthCallbackOutput | null {
  if (process.env.NODE_ENV === 'production') return null;
  if (process.env.E2E_DETERMINISTIC_GITHUB_OAUTH !== '1') return null;
  if (input.code !== E2E_GITHUB_OAUTH_CODE) return null;
  return {
    externalAccountId: 'e2e-github-user-42',
    displayName: 'GitHub - Timeline E2E',
    scopes: SCOPES,
    tokens: {
      access_token: 'e2e-github-access-token',
      token_type: 'Bearer',
      scope: SCOPES.join(' '),
    },
  };
}

function persistableGithubTokens(tokens: GithubTokens): GithubTokens {
  // Installation access tokens are one-hour bearer credentials used only for
  // the in-flight repo sync. Persist the cache, but not the active bearer copy.
  const persistable = { ...tokens };
  delete persistable.github_installation_access_token;
  delete persistable.github_installation_id;
  return persistable;
}

function githubTokensChangedForPersistence(before: GithubTokens, after: GithubTokens): boolean {
  return (
    JSON.stringify(persistableGithubTokens(before)) !==
    JSON.stringify(persistableGithubTokens(after))
  );
}

function base64UrlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function githubAppPrivateKey(): string | null {
  const env = getEnv();
  if (!env.GITHUB_APP_ID || !env.GITHUB_APP_PRIVATE_KEY) return null;
  return env.GITHUB_APP_PRIVATE_KEY.replaceAll('\\n', '\n');
}

function createGithubAppJwt(): string | null {
  const env = getEnv();
  const privateKey = githubAppPrivateKey();
  if (!env.GITHUB_APP_ID || !privateKey) return null;
  const nowSeconds = Math.floor(Date.now() / 1000);
  const signingInput = `${base64UrlJson({ alg: 'RS256', typ: 'JWT' })}.${base64UrlJson({
    iss: env.GITHUB_APP_ID,
    iat: nowSeconds - 60,
    exp: nowSeconds + 9 * 60,
  })}`;
  const signer = createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = signer.sign(privateKey).toString('base64url');
  return `${signingInput}.${signature}`;
}

export async function githubAppInstallationUrl(): Promise<string> {
  const jwt = createGithubAppJwt();
  if (!jwt) throw new Error('GitHub App credentials unavailable');
  const response = await fetch(`${API_BASE}/app`, {
    headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${jwt}` },
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error('GitHub App lookup failed');
  const { slug } = (await response.json()) as { slug?: string };
  if (typeof slug !== 'string' || !/^[a-z0-9-]+$/i.test(slug))
    throw new Error('Invalid GitHub App slug');
  return `https://github.com/apps/${slug}/installations/new`;
}

class GithubInstallationMissingError extends Error {
  constructor() {
    super(
      'github_installation_missing: install the GitHub App for the selected repository and retry sync',
    );
  }
}

async function createGithubInstallationAccessToken(
  installationId: string,
): Promise<GithubInstallationAccessToken> {
  const jwt = createGithubAppJwt();
  if (!jwt) throw new Error('GITHUB_APP_ID / GITHUB_APP_PRIVATE_KEY not configured');
  const res = await fetch(`${API_BASE}/app/installations/${installationId}/access_tokens`, {
    method: 'POST',
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${jwt}`,
      'content-type': 'application/json',
      'x-github-api-version': '2022-11-28',
    },
    body: '{}',
  });
  const text = await res.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  if (!res.ok) {
    const quota = providerResponseLimit('github', res, text);
    if (quota) throw quota;
    if (res.status === 404) throw new GithubInstallationMissingError();
    throw new Error(
      `GitHub POST /app/installations/${installationId}/access_tokens failed with status ${String(res.status)}`,
    );
  }
  const record = recordValue(parsed);
  const token = stringValue(record?.token);
  const expiresAt = stringValue(record?.expires_at);
  const expiresAtMs = expiresAt ? Date.parse(expiresAt) : Number.NaN;
  if (!token || Number.isNaN(expiresAtMs)) {
    throw new Error('GitHub installation token response was missing token or expires_at');
  }
  return { token, expires_at: expiresAtMs };
}

function normalizeGithubInstallations(body: unknown): GithubInstallationSummary[] {
  const record = recordValue(body);
  const installations = Array.isArray(record?.installations) ? record.installations : [];
  const normalized: GithubInstallationSummary[] = [];
  for (const installation of installations) {
    const installationRecord = recordValue(installation);
    const idValue = installationRecord?.id;
    const account = recordValue(installationRecord?.account);
    const id =
      typeof idValue === 'number' && Number.isFinite(idValue)
        ? String(idValue)
        : stringValue(idValue);
    if (!id) continue;
    const login = stringValue(account?.login);
    const accountType = stringValue(account?.type);
    normalized.push({
      id,
      ...(login ? { account_login: login } : {}),
      ...(accountType ? { account_type: accountType } : {}),
    });
  }
  return normalized;
}

function isGithubAppInstallationListForbidden(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return (
    /GitHub GET \/user\/installations\b/.test(err.message) &&
    (/\bstatus 401\b/.test(err.message) ||
      /\bstatus 403\b/.test(err.message) ||
      /must authenticate with an access token authorized to a GitHub App/i.test(err.message))
  );
}

function checkGithubPage(seen: Set<string>, identifiers: (string | number)[]) {
  const signature = JSON.stringify(identifiers);
  if (seen.has(signature)) throw new Error('Repeated GitHub resource page');
  seen.add(signature);
}

async function loadGithubAppInstallations(
  tokens: GithubTokens,
): Promise<GithubInstallationSummary[]> {
  const installations: GithubInstallationSummary[] = [];
  try {
    const seenPages = new Set<string>();
    for (let page = 1; ; page++) {
      const body = await ghGet<unknown>(
        tokens,
        `/user/installations?per_page=100&page=${page}`,
        undefined,
        'user',
      );
      const batch = normalizeGithubInstallations(body);
      checkGithubPage(
        seenPages,
        batch.map((item) => item.id),
      );
      installations.push(...batch);
      if (batch.length < 100) return installations;
    }
  } catch (err) {
    if (isGithubRateLimitError(err)) throw err;
    if (isGithubAppInstallationListForbidden(err)) {
      // Legacy OAuth-app user tokens and other non-App credentials cannot list
      // installations. Skip discovery so sync can mark needs-reconnect instead
      // of failing the job on a 403 from GET /user/installations.
      warnGithubFetch('GitHub App installation listing is not authorized for this token', { err });
      return installations;
    }
    throw err;
  }
}

function installationIdForRepo(tokens: GithubTokens, repo: string): string | null {
  const owner = repo.split('/')[0]?.toLowerCase();
  const installations = tokens.github_app_installations ?? [];
  if (owner) {
    const match = installations.find(
      (installation) => installation.account_login?.toLowerCase() === owner,
    );
    if (match) return match.id;
  }
  return null;
}

async function ensureGithubInstallationAccessToken(
  tokens: GithubTokens,
  repo: string,
): Promise<GithubTokens> {
  // Repository capture must always use App installation permissions. A user
  // token is for discovery/identity, never a fallback capture credential.
  if (!installationIdForRepo(tokens, repo)) {
    tokens = { ...tokens, github_app_installations: await loadGithubAppInstallations(tokens) };
  }
  let installationId = installationIdForRepo(tokens, repo);
  if (!installationId) throw new GithubInstallationMissingError();
  const cached = tokens.github_app_installation_tokens?.[installationId];
  if (cached && cached.expires_at > Date.now() + 60_000) {
    return {
      ...tokens,
      github_installation_id: installationId,
      github_installation_access_token: cached.token,
    };
  }
  let created: GithubInstallationAccessToken;
  try {
    created = await createGithubInstallationAccessToken(installationId);
  } catch (error) {
    if (!(error instanceof GithubInstallationMissingError)) throw error;
    // Reinstalling an app gives the same repository owner a new installation ID.
    tokens = { ...tokens, github_app_installations: await loadGithubAppInstallations(tokens) };
    const replacementId = installationIdForRepo(tokens, repo);
    if (!replacementId || replacementId === installationId) throw error;
    installationId = replacementId;
    created = await createGithubInstallationAccessToken(installationId);
  }
  return {
    ...tokens,
    github_installation_id: installationId,
    github_installation_access_token: created.token,
    github_app_installation_tokens: {
      ...(tokens.github_app_installation_tokens ?? {}),
      [installationId]: created,
    },
  };
}

async function persistUpdatedGithubTokens(
  ctx: ResourceAccessContext,
  before: GithubTokens,
  after: GithubTokens,
): Promise<GithubTokens> {
  if (!githubTokensChangedForPersistence(before, after)) return after;
  const persistable = persistableGithubTokens(after);
  if (ctx.refreshTokens) {
    return (await ctx.refreshTokens((current) => {
      if (
        current.access_token !== after.access_token ||
        current.refresh_token !== after.refresh_token
      )
        return Promise.resolve(current);
      return Promise.resolve({
        ...current,
        ...(persistable.github_app_installations
          ? { github_app_installations: persistable.github_app_installations }
          : {}),
        github_app_installation_tokens: {
          ...(current.github_app_installation_tokens as GithubTokens['github_app_installation_tokens']),
          ...persistable.github_app_installation_tokens,
        },
      });
    })) as unknown as GithubTokens;
  }
  await ctx.persistTokens(persistable as unknown as Record<string, unknown>);
  return persistable;
}

async function ghGet<T>(
  tokens: GithubTokens,
  path: string,
  budget?: GithubRequestBudget,
  authMode: GithubAuthMode = 'api',
): Promise<T> {
  throwIfQuotaReserveReached(budget, path);
  const { res, text } = await ghFetch(tokens, path, authMode);
  handleGithubResponseStatus(tokens, path, res, text, budget);
  return JSON.parse(text) as T;
}

async function ghGetConditional<T>(
  tokens: GithubTokens,
  path: string,
  validator: GithubConditionalValidator | undefined,
  budget?: GithubRequestBudget,
  authMode: GithubAuthMode = 'api',
): Promise<GithubConditionalResult<T>> {
  throwIfQuotaReserveReached(budget, path);
  const { res, text } = await ghFetch(tokens, path, authMode, validator);
  updateQuotaBudget(budget, path, res, tokens);
  const responseValidator = githubConditionalValidatorFromResponse(res, validator);
  if (res.status === 304) {
    return {
      status: 'not_modified',
      ...(responseValidator ? { validator: responseValidator } : {}),
    };
  }
  if (!res.ok) {
    const rateLimit = githubRateLimitError(path, res, text, tokens);
    if (rateLimit) throw rateLimit;
    throw new Error(githubErrorMessage(path, res.status, text));
  }
  return {
    status: 'ok',
    data: JSON.parse(text) as T,
    ...(responseValidator ? { validator: responseValidator } : {}),
  };
}

async function ghFetch(
  tokens: GithubTokens,
  path: string,
  authMode: GithubAuthMode,
  validator?: GithubConditionalValidator,
): Promise<{ res: Response; text: string }> {
  const headers: Record<string, string> = {
    accept: 'application/vnd.github+json',
    authorization: `Bearer ${githubAuthorizationToken(tokens, authMode)}`,
    'x-github-api-version': '2022-11-28',
  };
  if (validator?.etag) headers['if-none-match'] = validator.etag;
  if (validator?.lastModified) headers['if-modified-since'] = validator.lastModified;
  const res = await withProviderAccount(
    tokens.github_installation_id ? `installation:${tokens.github_installation_id}` : undefined,
    () => fetch(`${API_BASE}${path}`, { headers }),
  );
  const text = res.status === 304 ? '' : await res.text();
  return { res, text };
}

function handleGithubResponseStatus(
  tokens: GithubTokens,
  path: string,
  res: Response,
  text: string,
  budget?: GithubRequestBudget,
): void {
  updateQuotaBudget(budget, path, res, tokens);
  if (!res.ok) {
    const rateLimit = githubRateLimitError(path, res, text, tokens);
    if (rateLimit) throw rateLimit;
    if (res.status === 401 && /^\/user\/(?:orgs|repos)(?:\?|$)/u.test(path)) {
      throw new ProviderAuthorizationError('github');
    }
    throw new Error(githubErrorMessage(path, res.status, text));
  }
}

function githubConditionalValidatorFromResponse(
  res: Response,
  fallback?: GithubConditionalValidator,
): GithubConditionalValidator | undefined {
  const etag = res.headers.get('etag') ?? fallback?.etag;
  const lastModified = res.headers.get('last-modified') ?? fallback?.lastModified;
  if (!etag && !lastModified) return undefined;
  return {
    ...(etag ? { etag } : {}),
    ...(lastModified ? { lastModified } : {}),
  };
}

function updateQuotaBudget(
  budget: GithubRequestBudget | undefined,
  path: string,
  res: Response,
  tokens: GithubTokens,
): void {
  if (!budget) return;
  const remaining = parseNonNegativeInt(res.headers.get('x-ratelimit-remaining'));
  const resetEpoch = parsePositiveInt(res.headers.get('x-ratelimit-reset'));
  if (remaining === null || resetEpoch === null) return;
  budget.remaining = remaining;
  budget.resetAt = new Date(resetEpoch * 1000);
  const externalAccountId = githubBudgetExternalAccountId(tokens);
  if (externalAccountId) {
    budget.externalAccountId = externalAccountId;
  } else {
    delete budget.externalAccountId;
  }
  if (remaining <= GITHUB_QUOTA_RESERVE && budget.resetAt.getTime() > Date.now()) {
    budget.limitedPath = path;
  }
}

function githubBudgetExternalAccountId(tokens: GithubTokens): string | undefined {
  return tokens.github_installation_id
    ? `installation:${tokens.github_installation_id}`
    : undefined;
}

function throwIfQuotaReserveReached(budget: GithubRequestBudget | undefined, path: string): void {
  if (
    !budget?.resetAt ||
    budget.remaining === undefined ||
    budget.remaining > GITHUB_QUOTA_RESERVE ||
    budget.resetAt.getTime() <= Date.now()
  ) {
    return;
  }
  throw new GithubRateLimitError({
    path: budget.limitedPath ?? path,
    retryAt: budget.resetAt,
    retryAfterSeconds: Math.max(1, Math.ceil((budget.resetAt.getTime() - Date.now()) / 1000)),
    rateLimitKind: 'primary',
    ...(budget.externalAccountId ? { externalAccountId: budget.externalAccountId } : {}),
  });
}

function githubRateLimitError(
  path: string,
  res: Response,
  body: string,
  tokens: GithubTokens,
): GithubRateLimitError | null {
  if (res.status !== 403 && res.status !== 429) return null;
  const retryAfter = parsePositiveInt(res.headers.get('retry-after'));
  const remaining = res.headers.get('x-ratelimit-remaining');
  const resetEpoch = parsePositiveInt(res.headers.get('x-ratelimit-reset'));
  const secondary = /secondary rate limit|abuse detection|too many requests/i.test(body);
  const primary = remaining === '0';
  if (!retryAfter && !primary && !secondary && res.status !== 429) return null;

  const now = Date.now();
  const resetMs = resetEpoch ? resetEpoch * 1000 : null;
  const retryAtMs =
    retryAfter !== null
      ? now + retryAfter * 1000
      : resetMs && resetMs > now
        ? resetMs
        : now + 60_000;
  const externalAccountId = githubBudgetExternalAccountId(tokens);
  return new GithubRateLimitError({
    path,
    retryAt: new Date(retryAtMs),
    retryAfterSeconds: Math.max(1, Math.ceil((retryAtMs - now) / 1000)),
    rateLimitKind: primary ? 'primary' : secondary ? 'secondary' : 'unknown',
    ...(externalAccountId ? { externalAccountId } : {}),
  });
}

function parsePositiveInt(value: string | null): number | null {
  if (!value) return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function parseNonNegativeInt(value: string | null): number | null {
  if (!value) return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function isGithubRateLimitError(err: unknown): err is ProviderRateLimitError {
  return (
    err instanceof ProviderRateLimitError ||
    (typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      (err as { code?: unknown }).code === GITHUB_RATE_LIMIT_CODE)
  );
}

function githubErrorMessage(path: string, status: number, body: string): string {
  if ((status === 401 || status === 403) && /^\/repos\/[^/]+\/[^/]+\/pulls(?:\?|$)/u.test(path)) {
    return `GitHub Pull requests read permission required; update the GitHub App repository permissions and reconnect (GET ${path} ${String(status)})`;
  }
  // Preserve the empty-repository signal without carrying arbitrary provider text.
  const detail =
    status === 409 && /"message"\s*:\s*"Git Repository is empty\.?"/iu.test(body)
      ? '{"message":"Git Repository is empty"}'
      : 'request failed';
  return `GitHub GET ${path} failed with status ${String(status)}: ${detail}`;
}

function isGithubEmptyRepositoryError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return (
    /^GitHub GET \/repos\/[^/]+\/[^/]+\/commits(?:\?| )/u.test(err.message) &&
    err.message.includes('failed with status 409:') &&
    /"message"\s*:\s*"Git Repository is empty\.?"/iu.test(err.message)
  );
}

function summarizeGithubFailure(message: string): string {
  if (message.includes('Pull requests read permission required')) {
    return 'Pull requests read permission required; update GitHub App repository permissions and reconnect';
  }
  const githubGet =
    /^GitHub GET (?<path>\S+) failed with status (?<status>\d{3}): (?<body>.*)$/u.exec(message);
  const pathGroup = githubGet?.groups?.path;
  const statusGroup = githubGet?.groups?.status;
  const bodyGroup = githubGet?.groups?.body;
  if (pathGroup && statusGroup && bodyGroup !== undefined) {
    const path = pathGroup.split('?')[0] ?? pathGroup;
    return `GitHub GET ${path} ${statusGroup}: ${bodyGroup}`.slice(0, 160);
  }
  return message.slice(0, 80);
}

interface GhRepo {
  id: number;
  full_name: string;
  name: string;
  owner: { login: string };
  private: boolean;
  default_branch: string;
}

interface GhOrg {
  login: string;
  id: number;
}

interface GhPullRequest {
  id: number;
  number: number;
  title: string;
  body: string | null;
  html_url: string;
  state: 'open' | 'closed';
  merged_at: string | null;
  updated_at: string;
  user: { login: string } | null;
  assignees?: GhAssignee[];
  labels?: GhLabel[];
  milestone?: GhMilestone | null;
  base: { ref: string };
  head: { ref: string };
}

interface GhAssignee {
  id: number;
  login: string;
}

interface GhLabel {
  id: number | null;
  name: string;
}

interface GhMilestone {
  id: number;
  number: number;
  title: string;
  state: string;
}

interface GhIssue {
  state_reason?: string | null;
  id: number;
  number: number;
  title: string;
  body: string | null;
  html_url: string;
  state: 'open' | 'closed';
  updated_at: string;
  user: { login: string } | null;
  assignees?: GhAssignee[];
  labels?: GhLabel[];
  milestone?: GhMilestone | null;
  pull_request?: { html_url: string };
}

interface GhReview {
  id: number;
  body: string | null;
  state: string;
  submitted_at?: string | null;
  user: { login: string } | null;
  html_url: string;
  pull_request_url?: string | null;
}

type GithubConversationParentType = 'issue' | 'pull_request';
type GithubCommentAction = 'created' | 'updated' | 'deleted';

interface GhIssueComment {
  id: number;
  body: string | null;
  html_url: string;
  issue_url: string;
  created_at: string;
  updated_at: string;
  user: { login: string } | null;
  parent_type?: GithubConversationParentType;
  parent_number?: number;
  parent_url?: string;
}

interface GhReviewComment {
  id: number;
  body: string | null;
  html_url: string;
  pull_request_url: string;
  created_at: string;
  updated_at: string;
  user: { login: string } | null;
  path?: string | null;
  line?: number | null;
  pull_request_number?: number;
}

interface GhRelease {
  id: number;
  tag_name: string;
  name: string | null;
  body: string | null;
  html_url: string;
  draft: boolean;
  prerelease: boolean;
  published_at: string | null;
  created_at: string;
  updated_at?: string | null;
  author: { login: string } | null;
}

interface GhCommit {
  sha: string;
  html_url: string;
  commit: {
    author: { name?: string; email?: string; date?: string } | null;
    committer: { name?: string; email?: string; date?: string } | null;
    message: string;
  };
  author: { login: string } | null;
}

interface GhWorkflowRun {
  id: number;
  name: string | null;
  head_branch: string | null;
  head_sha: string;
  status: string | null;
  conclusion: string | null;
  workflow_id: number;
  html_url: string;
  run_number: number;
  /** GitHub Actions attempt counter; increments on rerun. */
  run_attempt: number;
  event: string;
  created_at: string;
  updated_at: string;
  actor: { login: string } | null;
  /** PRs whose head triggered the run; empty for pushes to the default branch and schedules. */
  pull_requests?: { number: number }[] | undefined;
}

interface RepoCursor {
  history_floor?: string;
  history_selected_at?: string;
  history_request?: string;
  /** Legacy ISO timestamp used before per-surface cursors existed. */
  since?: string;
  /** ISO timestamp; used for PR + PR review polling. */
  prs_since?: string;
  /** ISO timestamp; used for issue polling. */
  issues_since?: string;
  /** ISO timestamp; used for issue and pull-request conversation comments. */
  issue_comments_since?: string;
  /** In-progress ascending issue-comment scan, retained across capped or failed syncs. */
  issue_comments_continuation?: GithubConversationContinuation;
  /** ISO timestamp; used for inline pull-request review comments. */
  pr_review_comments_since?: string;
  /** In-progress ascending review-comment scan, retained across capped or failed syncs. */
  pr_review_comments_continuation?: GithubConversationContinuation;
  /** ISO timestamp; used for release polling. */
  releases_since?: string;
  /** ISO timestamp; used for workflow run polling. */
  workflow_runs_since?: string;
  /** Last commit sha we processed; used for commit feed. */
  last_sha?: string;
  /** Previous high-water sha we still need to find while draining a large commit burst. */
  commit_gap_target_sha?: string;
  initial_commit_scan?: { head: string; nextPage: number };
  /** New high-water sha to promote once the commit gap has been drained. */
  commit_gap_high_water_sha?: string;
  /** GitHub `until` boundary used to continue draining a large commit burst. */
  commit_gap_until?: string;
  /** Legacy release cursor; retained for old rows. */
  last_release_id?: number;
  /** Last time this surface was polled, used to slow down lower-value surfaces. */
  last_polled_at?: string;
  /** Conditional GET validators by stable request key. */
  github_conditional?: Record<string, GithubConditionalValidator>;
  /**
   * Last observed issue lifecycle per GitHub issue id. Used so polling can mint
   * transition discriminators (e.g. closed→open) without a webhook action.
   */
  issue_lifecycles?: Record<string, 'open' | 'closed' | 'cancelled'>;
  /**
   * Last observed pull-request lifecycle per GitHub PR id. Same role as
   * `issue_lifecycles` for open/closed/merged polling transitions.
   */
  pr_lifecycles?: Record<string, 'open' | 'merged' | 'closed'>;
}

const MAX_SYNC_PAGES = 20;
const GITHUB_CONVERSATION_FINGERPRINT_SEED = 'github-conversation-scan-v1';
const MAX_GITHUB_CONVERSATION_REPLAY_ATTEMPTS = 3;
const MAX_GITHUB_CONVERSATION_RECOVERY_ATTEMPTS = 3;
const GITHUB_CONVERSATION_RETRY_INITIAL_DELAY_MS = 5_000;
const GITHUB_CONVERSATION_RETRY_MAX_DELAY_MS = 60_000;
const GITHUB_RELEASE_SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000;
const GITHUB_WORKFLOW_RUN_SYNC_INTERVAL_MS = 2 * 60 * 60 * 1000;
// GitHub comment `since` is strictly after a seconds-precision timestamp. Keep
// the previous second in every poll so a row that becomes visible late at the
// high-water second is not skipped. Event-writer dedup makes the replay safe.
const GITHUB_CONVERSATION_CURSOR_LOOKBACK_MS = 1000;
type GithubRepoSurface =
  | 'prs'
  | 'issues'
  | 'issue_comments'
  | 'pr_review_comments'
  | 'releases'
  | 'commits'
  | 'workflow_runs';

interface GithubSurfaceFailure {
  repo: string;
  surface: GithubRepoSurface;
  area: string;
  error: string;
}

function maxIso(current: string | undefined, candidate: string): string {
  return !current || Date.parse(candidate) > Date.parse(current) ? candidate : current;
}

function appendGithubConversationFingerprint(
  previous: string | undefined,
  rows: readonly string[],
): string {
  // Persisting a rolling digest keeps a complete multi-job replay bounded while
  // still detecting a row inserted, removed, or revised before a resumed page.
  return createHash('sha256')
    .update(previous ?? GITHUB_CONVERSATION_FINGERPRINT_SEED)
    .update('\n')
    .update(JSON.stringify(rows))
    .digest('hex');
}

function githubConversationRetryAt(attempt: number): Date {
  const delayMs = Math.min(
    GITHUB_CONVERSATION_RETRY_INITIAL_DELAY_MS * 2 ** Math.max(0, attempt - 1),
    GITHUB_CONVERSATION_RETRY_MAX_DELAY_MS,
  );
  return new Date(Date.now() + delayMs);
}

function githubConversationAttempt(value: unknown): number {
  return Number.isSafeInteger(value) && typeof value === 'number' && value >= 0 ? value : 0;
}

function conversationCursorLookback(since: string): string {
  const parsed = Date.parse(since);
  if (Number.isNaN(parsed)) return since;
  return new Date(parsed - GITHUB_CONVERSATION_CURSOR_LOOKBACK_MS)
    .toISOString()
    .replace('.000Z', 'Z');
}

function commitTimestamp(commit: GhCommit): string {
  return commit.commit.committer?.date ?? commit.commit.author?.date ?? new Date(0).toISOString();
}

function commitGapUntil(commit: GhCommit): string {
  const timestamp = commitTimestamp(commit);
  const parsed = new Date(timestamp);
  if (Number.isNaN(parsed.getTime())) return timestamp;
  return new Date(parsed.getTime() + 1000).toISOString();
}

function clearCommitGap(cursor: RepoCursor): void {
  Object.assign(cursor, {
    commit_gap_target_sha: undefined,
    commit_gap_high_water_sha: undefined,
    commit_gap_until: undefined,
  });
}

function repoSurfaceResourceType(repo: string, surface: GithubRepoSurface): string {
  return `github.repo:${repo}:${surface}`;
}

function surfaceCursor(
  surface: GithubRepoSurface,
  existingCursor: RepoCursor,
  legacyCursor: RepoCursor,
): RepoCursor {
  const legacy: RepoCursor = {};
  if (surface === 'prs') {
    const since = legacyCursor.prs_since ?? legacyCursor.since;
    if (since) {
      legacy.prs_since = since;
      legacy.since = since;
    }
  } else if (surface === 'issues') {
    const since = legacyCursor.issues_since ?? legacyCursor.since;
    if (since) {
      legacy.issues_since = since;
      legacy.since = since;
    }
  } else if (surface === 'releases') {
    if (legacyCursor.releases_since) legacy.releases_since = legacyCursor.releases_since;
    if (legacyCursor.last_release_id !== undefined)
      legacy.last_release_id = legacyCursor.last_release_id;
  } else if (surface === 'commits') {
    if (legacyCursor.last_sha) legacy.last_sha = legacyCursor.last_sha;
    if (legacyCursor.commit_gap_target_sha) {
      legacy.commit_gap_target_sha = legacyCursor.commit_gap_target_sha;
    }
    if (legacyCursor.commit_gap_high_water_sha) {
      legacy.commit_gap_high_water_sha = legacyCursor.commit_gap_high_water_sha;
    }
    if (legacyCursor.commit_gap_until) legacy.commit_gap_until = legacyCursor.commit_gap_until;
  } else if (surface === 'workflow_runs') {
    const since = legacyCursor.workflow_runs_since ?? legacyCursor.since;
    if (since) {
      legacy.workflow_runs_since = since;
      legacy.since = since;
    }
  }
  return { ...legacy, ...existingCursor };
}

function markPolled(cursor: RepoCursor): RepoCursor {
  return { ...cursor, last_polled_at: new Date().toISOString() };
}

function githubConditionalRequestKey(surface: GithubRepoSurface, part = 'first'): string {
  return `${surface}:${part}`;
}

function githubConditionalPathKey(surface: GithubRepoSurface, path: string): string {
  return `${surface}:${path}`;
}

function githubConditionalValidator(
  cursor: RepoCursor,
  key: string,
): GithubConditionalValidator | undefined {
  return cursor.github_conditional?.[key];
}

function rememberGithubConditionalValidator(
  cursor: RepoCursor,
  key: string,
  validator: GithubConditionalValidator | undefined,
): void {
  if (!validator) return;
  cursor.github_conditional = {
    ...(cursor.github_conditional ?? {}),
    [key]: validator,
  };
}

function surfaceDue(cursor: RepoCursor, intervalMs: number): boolean {
  if (!cursor.last_polled_at) return true;
  const lastPolledAt = new Date(cursor.last_polled_at);
  return Number.isNaN(lastPolledAt.getTime()) || Date.now() - lastPolledAt.getTime() >= intervalMs;
}

interface GithubSyncContext extends SyncContext {
  history: {
    initialFloor: string;
    requestedFloor: string | undefined;
    selectedAt: string | undefined;
  };
}

function githubSyncContext(
  ctx: SyncContext,
  setting: z.infer<typeof githubHistoryCursorSchema> | undefined,
  selectedAt: string | undefined,
  selections: SyncSelection[],
): GithubSyncContext {
  const days = setting?.days ?? DEFAULT_GITHUB_HISTORY_DAYS;
  const initialFloor =
    days === 0 && setting
      ? maxIso(selectedAt, setting.since)
      : new Date(Date.now() - days * 86_400_000).toISOString();
  return {
    ...ctx,
    history: {
      initialFloor,
      requestedFloor: setting?.since,
      // A synthetic targeted selection may use this job's discovery time. Only a
      // persisted grant can establish that an earlier selection was actually replaced.
      selectedAt: selections.some((selection) => selection.selectedAt) ? selectedAt : undefined,
    },
  };
}

async function loadRepoSurfaceCursor(
  ctx: GithubSyncContext,
  repo: string,
  surface: GithubRepoSurface,
  legacyCursor: RepoCursor,
): Promise<RepoCursor & { history_floor: string }> {
  const existing = (await ctx.loadCursor(repoSurfaceResourceType(repo, surface))) as RepoCursor;
  const cursor = surfaceCursor(surface, existing, legacyCursor);
  const { initialFloor, requestedFloor, selectedAt } = ctx.history;
  const previousSelection = cursor.history_selected_at ?? cursor.last_polled_at;
  const reselected =
    selectedAt && previousSelection && Date.parse(selectedAt) > Date.parse(previousSelection);
  const requestChanged =
    requestedFloor && requestedFloor !== cursor.history_request && Object.keys(cursor).length > 0;
  const markers = {
    ...(requestedFloor && { history_request: requestedFloor }),
    ...(selectedAt && { history_selected_at: selectedAt }),
  };
  // Changed grants or history requests invalidate page continuations and ETags.
  // Persist the new floor with progress so retries use the same request bounds.
  if (reselected) return { ...markers, history_floor: initialFloor };
  if (requestChanged) return { ...markers, history_floor: requestedFloor };
  return { ...cursor, ...markers, history_floor: cursor.history_floor ?? initialFloor };
}

async function saveRepoSurfaceCursor(
  ctx: SyncContext,
  repo: string,
  surface: GithubRepoSurface,
  cursor: RepoCursor,
  status?: { lastStatus?: string; lastError?: string | null },
): Promise<void> {
  await ctx.saveCursor(repoSurfaceResourceType(repo, surface), markPolled(cursor), status);
}

async function saveRepoSurfaceFailure(
  ctx: SyncContext,
  repo: string,
  surface: GithubRepoSurface,
  cursor: RepoCursor,
  error: string,
): Promise<void> {
  const retryCursor = { ...cursor };
  delete retryCursor.last_polled_at;
  await ctx.saveCursor(repoSurfaceResourceType(repo, surface), retryCursor, {
    lastStatus: 'error',
    lastError: error.slice(0, 500),
  });
}

function buildAuthorizeUrl(input: OAuthStartInput): string {
  const env = getEnv();
  if (!env.GITHUB_APP_CLIENT_ID) throw new Error('GITHUB_APP_CLIENT_ID not configured');
  const url = new URL(AUTH_URL);
  url.searchParams.set('client_id', env.GITHUB_APP_CLIENT_ID);
  url.searchParams.set('redirect_uri', input.redirectUri);
  url.searchParams.set('scope', SCOPES.join(' '));
  url.searchParams.set('state', input.state);
  url.searchParams.set('allow_signup', 'true');
  return url.toString();
}

function repoDisplayName(repo: string): string {
  return repo.split('/').pop() ?? repo;
}

function githubWorkItemContext(item: Pick<GhPullRequest, 'assignees' | 'labels' | 'milestone'>) {
  const assignees = Array.isArray(item.assignees) ? item.assignees : [];
  const labels = Array.isArray(item.labels) ? item.labels : [];
  return {
    assignees: assignees.map((assignee) => ({
      id: String(assignee.id),
      login: assignee.login,
    })),
    labels: labels.map((label) => ({
      ...(label.id === null ? {} : { id: String(label.id) }),
      name: label.name,
    })),
    milestone: item.milestone
      ? {
          id: String(item.milestone.id),
          number: item.milestone.number,
          title: item.milestone.title,
          state: item.milestone.state,
        }
      : null,
  };
}

function githubWorkItemContentText(
  prefix: string,
  body: string | null,
  item: Pick<GhPullRequest, 'assignees' | 'labels' | 'milestone'>,
): string {
  const context = githubWorkItemContext(item);
  const contextLines = [
    context.assignees.length > 0
      ? `Assignees: ${context.assignees.map((assignee) => `@${assignee.login}`).join(', ')}`
      : null,
    context.labels.length > 0
      ? `Labels: ${context.labels.map((label) => label.name).join(', ')}`
      : null,
    context.milestone ? `Milestone: ${context.milestone.title} (${context.milestone.state})` : null,
  ].filter((line): line is string => line !== null);
  return [prefix, ...contextLines, body]
    .filter((line): line is string => line !== null)
    .join('\n\n');
}

function githubIssueLifecycle(
  state: string,
  reason?: string | null,
): 'open' | 'closed' | 'cancelled' {
  if (state === 'closed' && reason === 'not_planned') return 'cancelled';
  return state === 'closed' ? 'closed' : 'open';
}

function githubPullRequestLifecycle(
  pr: Pick<GhPullRequest, 'state' | 'merged_at'>,
): 'open' | 'merged' | 'closed' {
  if (pr.merged_at) return 'merged';
  return pr.state === 'closed' ? 'closed' : 'open';
}

function githubReleaseLifecycle(
  release: Pick<GhRelease, 'draft' | 'prerelease'>,
): 'draft' | 'prerelease' | 'published' {
  if (release.draft) return 'draft';
  if (release.prerelease) return 'prerelease';
  return 'published';
}

/** Webhook actions that change issue/PR lifecycle identity (not title/body churn). */
const GITHUB_ISSUE_TRANSITION_ACTIONS = new Set([
  'opened',
  'reopened',
  'closed',
  'deleted',
  'transferred',
]);
const GITHUB_PR_TRANSITION_ACTIONS = new Set([
  'opened',
  'reopened',
  'closed',
  'ready_for_review',
  'converted_to_draft',
]);

function githubIssueDedupKey(
  issue: Pick<GhIssue, 'id' | 'state' | 'state_reason' | 'updated_at'>,
  action?: string | null,
): string {
  const lifecycle = githubIssueLifecycle(issue.state, issue.state_reason);
  // `opened` stays lifecycle-only so webhook + first poll share one raw_event.
  // Later transitions (especially closed→reopened) append updated_at.
  if (action && action !== 'opened' && GITHUB_ISSUE_TRANSITION_ACTIONS.has(action)) {
    return `github:issue:${String(issue.id)}:${lifecycle}:${issue.updated_at}`;
  }
  return `github:issue:${String(issue.id)}:${lifecycle}`;
}

function githubPullRequestDedupKey(
  pr: Pick<GhPullRequest, 'id' | 'state' | 'merged_at' | 'updated_at'>,
  action?: string | null,
): string {
  const lifecycle = githubPullRequestLifecycle(pr);
  if (action && action !== 'opened' && GITHUB_PR_TRANSITION_ACTIONS.has(action)) {
    return `github:pr:${String(pr.id)}:${lifecycle}:${pr.updated_at}`;
  }
  return `github:pr:${String(pr.id)}:${lifecycle}`;
}

function githubReleaseContentDigest(
  release: Pick<GhRelease, 'name' | 'body' | 'tag_name'>,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        tag_name: release.tag_name,
        name: release.name ?? null,
        body: release.body ?? null,
      }),
    )
    .digest('hex')
    .slice(0, 16);
}

const GITHUB_LIFECYCLE_CURSOR_CAP = 5_000;

function pruneLifecycleMap<T extends string>(
  map: Record<string, T> | undefined,
  keepIds: ReadonlySet<string>,
): Record<string, T> | undefined {
  if (!map) return undefined;
  const entries = Object.entries(map);
  if (entries.length <= GITHUB_LIFECYCLE_CURSOR_CAP) return map;
  const next: Record<string, T> = {};
  for (const id of keepIds) {
    const value = map[id];
    if (value) next[id] = value;
  }
  // Always retain a recent suffix so polling can still detect close/reopen
  // transitions after a cap prune, even when the current page keeps many ids.
  for (const [id, value] of entries.slice(-Math.floor(GITHUB_LIFECYCLE_CURSOR_CAP / 2))) {
    next[id] = value;
  }
  return next;
}

/** Infer a webhook-equivalent transition action from polling lifecycle history. */
function githubSyncIssueTransitionAction(
  previous: 'open' | 'closed' | 'cancelled' | undefined,
  current: 'open' | 'closed' | 'cancelled',
): string | null {
  if (!previous || previous === current) return null;
  if (current !== 'open') return 'closed';
  return 'reopened';
}

function githubSyncPullRequestTransitionAction(
  previous: 'open' | 'merged' | 'closed' | undefined,
  current: 'open' | 'merged' | 'closed',
): string | null {
  if (!previous || previous === current) return null;
  if (current === 'open') return 'reopened';
  return 'closed';
}

function githubEnvelope(event: IntegrationEvent): IntegrationEvent {
  return { ...event, signalClass: resolveSignalClassForEvent(event) };
}

function prToEvent(repo: string, pr: GhPullRequest, action?: string | null): IntegrationEvent {
  const eventType = pr.merged_at ? 'pr.merged' : pr.state === 'closed' ? 'pr.closed' : 'pr.updated';
  const status: 'open' | 'done' | 'cancelled' = pr.merged_at
    ? 'done'
    : pr.state === 'closed'
      ? 'cancelled'
      : 'open';
  const externalId = `${repo}#${String(pr.number)}`;
  return githubEnvelope({
    dedupKey: githubPullRequestDedupKey(pr, action),
    provider: 'github',
    externalObjectId: externalId,
    externalEventId: pr.updated_at,
    eventType,
    occurredAt: new Date(pr.merged_at ?? pr.updated_at),
    actor: pr.user ? { externalId: pr.user.login, name: pr.user.login } : null,
    contentText: githubWorkItemContentText(
      `GitHub PR ${repo}#${String(pr.number)} — ${pr.title}`,
      pr.body,
      pr,
    ),
    extra: {
      github: {
        type: 'pull_request',
        id: String(pr.id),
        title: pr.title,
        repo,
        number: pr.number,
        url: pr.html_url,
        state: pr.state,
        merged_at: pr.merged_at,
        base: pr.base.ref,
        head: pr.head.ref,
        ...githubWorkItemContext(pr),
      },
    },
    objectMap: {
      type: 'task',
      canonicalName: `${repo}#${String(pr.number)}: ${pr.title}`,
      displayTitle: `${repoDisplayName(repo)}: ${pr.title}`,
      externalId,
      status,
      url: pr.html_url,
      aliases: [`PR-${repo}-${String(pr.number)}`],
    },
  });
}

function issueToEvent(
  repo: string,
  issue: GhIssue,
  action?: string | null,
): IntegrationEvent | null {
  if (issue.pull_request) return null;
  const externalId = `${repo}#issue:${String(issue.number)}`;
  return githubEnvelope({
    dedupKey: githubIssueDedupKey(issue, action),
    provider: 'github',
    externalObjectId: externalId,
    externalEventId: issue.updated_at,
    eventType:
      action === 'reopened'
        ? 'issue.reopened'
        : issue.state === 'closed'
          ? 'issue.closed'
          : 'issue.updated',
    occurredAt: new Date(issue.updated_at),
    actor: issue.user ? { externalId: issue.user.login, name: issue.user.login } : null,
    contentText: githubWorkItemContentText(
      `GitHub Issue ${repo}#${String(issue.number)} — ${issue.title}`,
      issue.body,
      issue,
    ),
    extra: {
      github: {
        type: 'issue',
        id: String(issue.id),
        title: issue.title,
        state_reason: issue.state_reason ?? null,
        repo,
        number: issue.number,
        url: issue.html_url,
        state: issue.state,
        ...githubWorkItemContext(issue),
      },
    },
    objectMap: {
      type: 'task',
      canonicalName: `${repo}#${String(issue.number)}: ${issue.title}`,
      displayTitle: `${repoDisplayName(repo)}: ${issue.title}`,
      externalId,
      status:
        issue.state === 'open'
          ? 'open'
          : issue.state_reason === 'not_planned'
            ? 'cancelled'
            : 'done',
      url: issue.html_url,
      aliases: [`ISSUE-${repo}-${String(issue.number)}`],
    },
  });
}

interface GithubConversationParent {
  type: GithubConversationParentType;
  number: number;
  external_id: string;
  url: string;
}

function githubConversationParent(
  repo: string,
  type: GithubConversationParentType,
  number: number,
): GithubConversationParent {
  const path = type === 'pull_request' ? 'pull' : 'issues';
  return {
    type,
    number,
    external_id:
      type === 'pull_request' ? `${repo}#${String(number)}` : `${repo}#issue:${String(number)}`,
    url: `https://github.com/${repo}/${path}/${String(number)}`,
  };
}

function githubConversationParentFromUrl(
  repo: string,
  url: string | null | undefined,
): GithubConversationParent | null {
  if (!url) return null;
  try {
    const match = /\/(issues|pull)\/(\d+)(?:\/|$)/u.exec(new URL(url).pathname);
    if (!match?.[1] || !match[2]) return null;
    const number = Number(match[2]);
    if (!Number.isSafeInteger(number) || number <= 0) return null;
    return githubConversationParent(repo, match[1] === 'pull' ? 'pull_request' : 'issue', number);
  } catch {
    return null;
  }
}

function githubIssueCommentParent(
  repo: string,
  comment: GhIssueComment,
): GithubConversationParent | null {
  if (comment.parent_number && comment.parent_type) {
    return githubConversationParent(repo, comment.parent_type, comment.parent_number);
  }
  return (
    githubConversationParentFromUrl(repo, comment.html_url) ??
    githubConversationParentFromUrl(repo, comment.parent_url) ??
    githubConversationParentFromUrl(repo, comment.issue_url)
  );
}

function githubReviewCommentParent(
  repo: string,
  comment: GhReviewComment,
): GithubConversationParent | null {
  if (comment.pull_request_number) {
    return githubConversationParent(repo, 'pull_request', comment.pull_request_number);
  }
  return (
    githubConversationParentFromUrl(repo, comment.html_url) ??
    githubConversationParentFromUrl(repo, comment.pull_request_url)
  );
}

interface GithubCommentRevisionState {
  body: string | null;
  author: string | null;
  path: string | null;
  line: number | null;
  deleted: boolean;
}

function githubCommentRevisionDiscriminator(input: {
  createdAt: string;
  updatedAt: string;
  state: GithubCommentRevisionState;
}): string {
  // GitHub exposes only second-precision edit timestamps. A revision identity
  // must therefore describe the normalized material state, rather than the
  // delivery action: a REST snapshot of a create-then-edit second has no way
  // to reproduce the webhook's action history. Tombstones remain distinct
  // material states without coupling ordinary create/edit snapshots to action.
  return createHash('sha256')
    .update(
      JSON.stringify({
        created_at: input.createdAt,
        updated_at: input.updatedAt,
        body: input.state.body,
        author: input.state.author,
        path: input.state.path,
        line: input.state.line,
        deleted: input.state.deleted,
      }),
    )
    .digest('hex');
}

function githubCommentDedupKey(input: {
  kind: 'issue_comment' | 'review_comment';
  id: number;
  createdAt: string;
  updatedAt: string;
  action: GithubCommentAction | null;
  state: GithubCommentRevisionState;
}): string {
  const base = `github:${input.kind}:${String(input.id)}:${input.updatedAt}`;
  return `${base}:state:${githubCommentRevisionDiscriminator({
    createdAt: input.createdAt,
    updatedAt: input.updatedAt,
    state: { ...input.state, deleted: input.action === 'deleted' },
  })}`;
}

function githubConversationContentText(input: {
  kind: string;
  repo: string;
  parent: GithubConversationParent;
  author: { login: string } | null;
  url: string;
  body: string | null;
  timestamps: { label: string; value: string | null | undefined }[];
  context?: string | null;
}): string {
  const parentKind = input.parent.type === 'pull_request' ? 'PR' : 'Issue';
  return [
    `GitHub ${input.kind} on ${parentKind} ${input.repo}#${String(input.parent.number)}`,
    `Author: ${input.author ? `@${input.author.login}` : 'unavailable'}`,
    `Parent URL: ${input.parent.url}`,
    `URL: ${input.url}`,
    ...input.timestamps.flatMap(({ label, value }) => (value ? [`${label}: ${value}`] : [])),
    input.context ? `Context: ${input.context}` : null,
    `Body: ${input.body ?? '[body unavailable]'}`,
  ]
    .filter((line): line is string => line !== null)
    .join('\n');
}

function reviewToEvent(repo: string, prNumber: number, review: GhReview): IntegrationEvent | null {
  const ts = review.submitted_at;
  if (!ts) return null;
  const parent = githubConversationParent(repo, 'pull_request', prNumber);
  const body = review.body ?? null;
  const url = review.html_url;
  return {
    dedupKey: `github:review:${String(review.id)}:${ts}`,
    provider: 'github',
    externalObjectId: `${repo}#${String(prNumber)}:review:${String(review.id)}`,
    externalEventId: ts,
    eventType: `pr.review.${review.state.toLowerCase()}`,
    occurredAt: new Date(ts),
    actor: review.user ? { externalId: review.user.login, name: review.user.login } : null,
    contentText: githubConversationContentText({
      kind: `review (${review.state})`,
      repo,
      parent,
      author: review.user,
      url,
      body,
      timestamps: [{ label: 'Submitted', value: ts }],
    }),
    extra: {
      github: {
        type: 'review',
        repo,
        pr_number: prNumber,
        body,
        author: review.user ? { login: review.user.login } : null,
        url,
        submitted_at: ts,
        pull_request_url: review.pull_request_url ?? null,
        parent,
        state: review.state,
      },
    },
  };
}

function issueCommentToEvent(
  repo: string,
  comment: GhIssueComment,
  action: GithubCommentAction | null = null,
): IntegrationEvent | null {
  const parent = githubIssueCommentParent(repo, comment);
  if (!parent) return null;
  const eventAction = action ?? 'updated';
  const body = comment.body ?? null;
  const url = comment.html_url || parent.url;
  return {
    dedupKey: githubCommentDedupKey({
      kind: 'issue_comment',
      id: comment.id,
      createdAt: comment.created_at,
      updatedAt: comment.updated_at,
      action,
      state: {
        body,
        author: comment.user?.login ?? null,
        path: null,
        line: null,
        deleted: false,
      },
    }),
    provider: 'github',
    externalObjectId: `${parent.external_id}:comment:${String(comment.id)}`,
    externalEventId: comment.updated_at,
    eventType: `issue_comment.${eventAction}`,
    occurredAt: new Date(comment.updated_at),
    actor: comment.user ? { externalId: comment.user.login, name: comment.user.login } : null,
    contentText: githubConversationContentText({
      kind: 'comment',
      repo,
      parent,
      author: comment.user,
      url,
      body,
      timestamps: [
        { label: 'Created', value: comment.created_at },
        { label: 'Updated', value: comment.updated_at },
      ],
    }),
    extra: {
      github: {
        type: 'issue_comment',
        repo,
        body,
        author: comment.user ? { login: comment.user.login } : null,
        url,
        issue_url: comment.issue_url,
        created_at: comment.created_at,
        updated_at: comment.updated_at,
        parent,
      },
    },
  };
}

function reviewCommentToEvent(
  repo: string,
  comment: GhReviewComment,
  action: GithubCommentAction | null = null,
): IntegrationEvent | null {
  const parent = githubReviewCommentParent(repo, comment);
  if (!parent) return null;
  const eventAction = action ?? 'updated';
  const body = comment.body ?? null;
  const url = comment.html_url || parent.url;
  const context = [
    comment.path ? `File: ${comment.path}` : null,
    comment.line !== null && comment.line !== undefined ? `Line: ${String(comment.line)}` : null,
  ]
    .filter((value): value is string => value !== null)
    .join(', ');
  return {
    dedupKey: githubCommentDedupKey({
      kind: 'review_comment',
      id: comment.id,
      createdAt: comment.created_at,
      updatedAt: comment.updated_at,
      action,
      state: {
        body,
        author: comment.user?.login ?? null,
        path: comment.path ?? null,
        line: comment.line ?? null,
        deleted: false,
      },
    }),
    provider: 'github',
    externalObjectId: `${parent.external_id}:review_comment:${String(comment.id)}`,
    externalEventId: comment.updated_at,
    eventType: `pr.review_comment.${eventAction}`,
    occurredAt: new Date(comment.updated_at),
    actor: comment.user ? { externalId: comment.user.login, name: comment.user.login } : null,
    contentText: githubConversationContentText({
      kind: 'inline review comment',
      repo,
      parent,
      author: comment.user,
      url,
      body,
      timestamps: [
        { label: 'Created', value: comment.created_at },
        { label: 'Updated', value: comment.updated_at },
      ],
      context,
    }),
    extra: {
      github: {
        type: 'review_comment',
        repo,
        body,
        author: comment.user ? { login: comment.user.login } : null,
        url,
        pull_request_url: comment.pull_request_url,
        created_at: comment.created_at,
        updated_at: comment.updated_at,
        path: comment.path ?? null,
        line: comment.line ?? null,
        parent,
      },
    },
  };
}

function releaseToEvent(repo: string, release: GhRelease): IntegrationEvent {
  const ts = release.updated_at ?? release.published_at ?? release.created_at;
  const lifecycle = githubReleaseLifecycle(release);
  const contentDigest = githubReleaseContentDigest(release);
  const externalId = `${repo}#release:${release.tag_name}`;
  return {
    dedupKey: `github:release:${String(release.id)}:${lifecycle}:${contentDigest}`,
    provider: 'github',
    externalObjectId: externalId,
    externalEventId: ts,
    eventType: release.draft
      ? 'release.draft'
      : release.prerelease
        ? 'release.prerelease'
        : 'release.published',
    occurredAt: new Date(ts),
    actor: release.author ? { externalId: release.author.login, name: release.author.login } : null,
    contentText: `GitHub Release ${repo} ${release.tag_name}${release.name ? ` — ${release.name}` : ''}${release.body ? `\n\n${release.body}` : ''}`,
    extra: {
      github: {
        type: 'release',
        repo,
        tag: release.tag_name,
        url: release.html_url,
        draft: release.draft,
        prerelease: release.prerelease,
      },
    },
    objectMap: {
      type: 'other',
      canonicalName: `${repo} ${release.tag_name}`,
      externalId,
      status: release.draft ? 'open' : 'done',
      url: release.html_url,
    },
  };
}

function commitToEvent(repo: string, commit: GhCommit): IntegrationEvent {
  const ts =
    commit.commit.committer?.date ?? commit.commit.author?.date ?? new Date().toISOString();
  return {
    dedupKey: `github:commit:${commit.sha}`,
    provider: 'github',
    externalObjectId: `${repo}#commit:${commit.sha}`,
    externalEventId: ts,
    eventType: 'commit.pushed',
    occurredAt: new Date(ts),
    actor: commit.author
      ? { externalId: commit.author.login, name: commit.author.login }
      : commit.commit.author
        ? {
            ...(commit.commit.author.name ? { name: commit.commit.author.name } : {}),
            ...(commit.commit.author.email ? { email: commit.commit.author.email } : {}),
          }
        : null,
    contentText: `GitHub commit ${repo}@${commit.sha.slice(0, 7)} — ${commit.commit.message}`,
    extra: {
      github: { type: 'commit', repo, sha: commit.sha, url: commit.html_url },
    },
  };
}

/**
 * Only a finished run is evidence: queued and in-progress deliveries would turn
 * one run into several stored, billed and embedded events.
 */
export function isCompletedWorkflowRun(run: Pick<GhWorkflowRun, 'status' | 'conclusion'>): boolean {
  return run.status === 'completed' || run.conclusion !== null;
}

function workflowRunPullRequestNumbers(run: GhWorkflowRun): number[] {
  return [
    ...new Set(
      (run.pull_requests ?? [])
        .map((pr) => pr.number)
        .filter((value) => Number.isInteger(value) && value > 0),
    ),
  ].sort((a, b) => a - b);
}

function workflowRunToEvent(repo: string, run: GhWorkflowRun): IntegrationEvent {
  const lifecycle = run.conclusion ?? run.status ?? 'updated';
  const attempt = Number.isFinite(run.run_attempt) && run.run_attempt > 0 ? run.run_attempt : 1;
  const workflowName = run.name ?? String(run.workflow_id);
  return githubEnvelope({
    dedupKey: `github:workflow_run:${String(run.id)}:${lifecycle}:${String(attempt)}`,
    provider: 'github',
    externalObjectId: `${repo}#workflow_run:${String(run.id)}`,
    externalEventId: run.updated_at,
    eventType: run.conclusion
      ? `workflow_run.${run.conclusion}`
      : `workflow_run.${run.status ?? 'updated'}`,
    occurredAt: new Date(run.updated_at),
    actor: run.actor ? { externalId: run.actor.login, name: run.actor.login } : null,
    contentText: `GitHub workflow "${workflowName}" #${String(run.run_number)} attempt ${String(attempt)} on ${repo} ${run.conclusion ?? run.status ?? 'updated'}`,
    extra: {
      github: {
        type: 'workflow_run',
        repo,
        url: run.html_url,
        status: run.status,
        conclusion: run.conclusion,
        workflow_name: workflowName,
        run_number: run.run_number,
        run_attempt: attempt,
        head_branch: run.head_branch,
        head_sha: run.head_sha,
        event: run.event,
        pull_requests: workflowRunPullRequestNumbers(run),
      },
    },
  });
}

function boolValue(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

function userValue(value: unknown): { login: string } | null {
  const record = recordValue(value);
  const login = stringValue(record?.login);
  return login ? { login } : null;
}

function assigneesFromWebhook(value: unknown): GhAssignee[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((assignee) => {
    const record = recordValue(assignee);
    const id = numberValue(record?.id);
    const login = stringValue(record?.login);
    return id === null || !login ? [] : [{ id, login }];
  });
}

function labelsFromWebhook(value: unknown): GhLabel[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((label) => {
    if (typeof label === 'string') return label.trim() ? [{ id: null, name: label }] : [];
    const record = recordValue(label);
    const name = stringValue(record?.name);
    return name ? [{ id: numberValue(record?.id), name }] : [];
  });
}

function milestoneFromWebhook(value: unknown): GhMilestone | null {
  const record = recordValue(value);
  const id = numberValue(record?.id);
  const number = numberValue(record?.number);
  const title = stringValue(record?.title);
  const state = stringValue(record?.state);
  return id === null || number === null || !title || !state ? null : { id, number, title, state };
}

function repoFromWebhookPayload(payload: Record<string, unknown>): string | null {
  return stringValue(recordValue(payload.repository)?.full_name);
}

function ghPrFromWebhook(record: Record<string, unknown>): GhPullRequest | null {
  const number = numberValue(record.number);
  const id = numberValue(record.id);
  const title = stringValue(record.title);
  const htmlUrl = stringValue(record.html_url);
  const updatedAt = stringValue(record.updated_at);
  const state = stringValue(record.state);
  if (!number || !id || !title || !htmlUrl || !updatedAt) return null;
  const base = recordValue(record.base);
  const head = recordValue(record.head);
  const mergedAt =
    stringValue(record.merged_at) ??
    (boolValue(record.merged) ? (stringValue(record.closed_at) ?? updatedAt) : null);
  return {
    id,
    number,
    title,
    body: stringValue(record.body),
    html_url: htmlUrl,
    state: state === 'closed' ? 'closed' : 'open',
    merged_at: mergedAt,
    updated_at: updatedAt,
    user: userValue(record.user),
    assignees: assigneesFromWebhook(record.assignees),
    labels: labelsFromWebhook(record.labels),
    milestone: milestoneFromWebhook(record.milestone),
    base: { ref: stringValue(base?.ref) ?? '' },
    head: { ref: stringValue(head?.ref) ?? '' },
  };
}

function ghIssueFromWebhook(record: Record<string, unknown>): GhIssue | null {
  const number = numberValue(record.number);
  const id = numberValue(record.id);
  const title = stringValue(record.title);
  const htmlUrl = stringValue(record.html_url);
  const updatedAt = stringValue(record.updated_at);
  const state = stringValue(record.state);
  if (!number || !id || !title || !htmlUrl || !updatedAt) return null;
  return {
    id,
    number,
    title,
    body: stringValue(record.body),
    html_url: htmlUrl,
    state: state === 'closed' ? 'closed' : 'open',
    updated_at: updatedAt,
    user: userValue(record.user),
    assignees: assigneesFromWebhook(record.assignees),
    labels: labelsFromWebhook(record.labels),
    milestone: milestoneFromWebhook(record.milestone),
    state_reason: stringValue(record.state_reason),
    ...(record.pull_request ? { pull_request: { html_url: htmlUrl } } : {}),
  };
}

function ghReviewFromWebhook(record: Record<string, unknown>): GhReview | null {
  const id = numberValue(record.id);
  const state = stringValue(record.state);
  const htmlUrl = stringValue(record.html_url);
  if (!id || !state || !htmlUrl) return null;
  return {
    id,
    body: stringValue(record.body),
    state,
    submitted_at: stringValue(record.submitted_at),
    user: userValue(record.user),
    html_url: htmlUrl,
    pull_request_url: stringValue(record.pull_request_url),
  };
}

function ghIssueCommentFromWebhook(
  record: Record<string, unknown>,
  issue: GhIssue,
): GhIssueComment | null {
  const id = numberValue(record.id);
  const createdAt = stringValue(record.created_at);
  const updatedAt = stringValue(record.updated_at) ?? createdAt ?? issue.updated_at;
  if (!id || !updatedAt) return null;
  return {
    id,
    body: stringValue(record.body),
    html_url: stringValue(record.html_url) ?? issue.html_url,
    issue_url: stringValue(record.issue_url) ?? issue.html_url,
    created_at: createdAt ?? updatedAt,
    updated_at: updatedAt,
    user: userValue(record.user),
    parent_type: issue.pull_request ? 'pull_request' : 'issue',
    parent_number: issue.number,
    parent_url: issue.html_url,
  };
}

function ghReviewCommentFromWebhook(
  record: Record<string, unknown>,
  pr: GhPullRequest,
): GhReviewComment | null {
  const id = numberValue(record.id);
  const createdAt = stringValue(record.created_at);
  const updatedAt = stringValue(record.updated_at) ?? createdAt ?? pr.updated_at;
  if (!id || !updatedAt) return null;
  return {
    id,
    body: stringValue(record.body),
    html_url: stringValue(record.html_url) ?? pr.html_url,
    pull_request_url: stringValue(record.pull_request_url) ?? pr.html_url,
    created_at: createdAt ?? updatedAt,
    updated_at: updatedAt,
    user: userValue(record.user),
    path: stringValue(record.path),
    line: numberValue(record.line),
    pull_request_number: pr.number,
  };
}

function webhookCommentAction(value: unknown): GithubCommentAction {
  const action = stringValue(value);
  return action === 'created' || action === 'deleted' ? action : 'updated';
}

function ghReleaseFromWebhook(record: Record<string, unknown>): GhRelease | null {
  const id = numberValue(record.id);
  const tagName = stringValue(record.tag_name);
  const htmlUrl = stringValue(record.html_url);
  const createdAt = stringValue(record.created_at);
  if (!id || !tagName || !htmlUrl || !createdAt) return null;
  return {
    id,
    tag_name: tagName,
    name: stringValue(record.name),
    body: stringValue(record.body),
    html_url: htmlUrl,
    draft: boolValue(record.draft) ?? false,
    prerelease: boolValue(record.prerelease) ?? false,
    published_at: stringValue(record.published_at),
    created_at: createdAt,
    updated_at: stringValue(record.updated_at),
    author: userValue(record.author),
  };
}

function ghWorkflowRunFromWebhook(record: Record<string, unknown>): GhWorkflowRun | null {
  const id = numberValue(record.id);
  const workflowId = numberValue(record.workflow_id);
  const runNumber = numberValue(record.run_number);
  const htmlUrl = stringValue(record.html_url);
  const updatedAt = stringValue(record.updated_at);
  const headSha = stringValue(record.head_sha);
  if (!id || !workflowId || !runNumber || !htmlUrl || !updatedAt || !headSha) return null;
  const runAttempt = numberValue(record.run_attempt);
  return {
    id,
    name: stringValue(record.name),
    head_branch: stringValue(record.head_branch),
    head_sha: headSha,
    status: stringValue(record.status),
    conclusion: stringValue(record.conclusion),
    workflow_id: workflowId,
    html_url: htmlUrl,
    run_number: runNumber,
    run_attempt: runAttempt && runAttempt > 0 ? runAttempt : 1,
    event: stringValue(record.event) ?? 'unknown',
    created_at: stringValue(record.created_at) ?? updatedAt,
    updated_at: updatedAt,
    actor: userValue(record.actor),
    pull_requests: Array.isArray(record.pull_requests)
      ? record.pull_requests.flatMap((pr) => {
          const number = numberValue(recordValue(pr)?.number);
          return number ? [{ number }] : [];
        })
      : [],
  };
}

function ghCommitIdentityFromWebhook(
  record: Record<string, unknown> | null,
  timestamp: string | null,
): { name?: string; email?: string; date?: string } | null {
  if (!record) return null;
  const name = stringValue(record.name);
  const email = stringValue(record.email);
  return {
    ...(name ? { name } : {}),
    ...(email ? { email } : {}),
    ...(timestamp ? { date: timestamp } : {}),
  };
}

function ghCommitFromWebhook(record: Record<string, unknown>): GhCommit | null {
  const sha = stringValue(record.id) ?? stringValue(record.sha);
  const message = stringValue(record.message);
  const htmlUrl = stringValue(record.url) ?? stringValue(record.html_url);
  const timestamp = stringValue(record.timestamp);
  if (!sha || !message || !htmlUrl) return null;
  const author = recordValue(record.author);
  const committer = recordValue(record.committer);
  return {
    sha,
    html_url: htmlUrl,
    commit: {
      author: ghCommitIdentityFromWebhook(author, timestamp),
      committer: ghCommitIdentityFromWebhook(committer, timestamp),
      message,
    },
    author: userValue(record.author),
  };
}

function githubWebhookEvents(payload: unknown): IntegrationEvent[] {
  const record = recordValue(payload);
  if (!record) return [];
  const repo = repoFromWebhookPayload(record);
  if (!repo) return [];
  const events: IntegrationEvent[] = [];
  const pr = recordValue(record.pull_request);
  const issue = recordValue(record.issue);
  const review = recordValue(record.review);
  const comment = recordValue(record.comment);
  const release = recordValue(record.release);
  const workflowRun = recordValue(record.workflow_run);
  const webhookAction = stringValue(record.action);
  if (pr) {
    const event = ghPrFromWebhook(pr);
    // Edits and reviews carry the full PR snapshot, including any historical merge.
    // Only its close delivery represents a new merge. Polling reconciles missed closes.
    if (event && (!event.merged_at || webhookAction === 'closed')) {
      events.push(prToEvent(repo, event, webhookAction));
    }
  }
  if (issue) {
    const event = ghIssueFromWebhook(issue);
    const normalized = event ? issueToEvent(repo, event, webhookAction) : null;
    if (normalized) events.push(normalized);
    const issueComment = event && comment ? ghIssueCommentFromWebhook(comment, event) : null;
    const commentEvent = issueComment
      ? issueCommentToEvent(repo, issueComment, webhookCommentAction(record.action))
      : null;
    if (commentEvent) events.push(commentEvent);
  }
  if (review && pr) {
    const prNumber = numberValue(pr.number);
    const event = ghReviewFromWebhook(review);
    if (prNumber && event) {
      const normalized = reviewToEvent(repo, prNumber, event);
      if (normalized) events.push(normalized);
    }
  }
  if (pr && comment && !issue) {
    const parent = ghPrFromWebhook(pr);
    const reviewComment = parent ? ghReviewCommentFromWebhook(comment, parent) : null;
    const commentEvent = reviewComment
      ? reviewCommentToEvent(repo, reviewComment, webhookCommentAction(record.action))
      : null;
    if (commentEvent) events.push(commentEvent);
  }
  if (release) {
    const event = ghReleaseFromWebhook(release);
    if (event) events.push(releaseToEvent(repo, event));
  }
  if (workflowRun) {
    const event = ghWorkflowRunFromWebhook(workflowRun);
    if (event && isCompletedWorkflowRun(event)) events.push(workflowRunToEvent(repo, event));
  }
  const commits = Array.isArray(record.commits) ? record.commits : [];
  for (const commit of commits) {
    const commitRecord = recordValue(commit);
    const event = commitRecord ? ghCommitFromWebhook(commitRecord) : null;
    if (event) events.push(commitToEvent(repo, event));
  }
  return events;
}

interface GithubConversationSurfaceSyncResult {
  surface: GithubConversationSurface;
  failures: GithubSurfaceFailure[];
  needsContinuation: boolean;
  retryAt?: Date;
}

async function syncRepo(
  tokens: GithubTokens,
  repo: string,
  ctx: GithubSyncContext,
  options: {
    mode: 'backfill' | 'incremental';
    legacyCursor?: RepoCursor;
    surface?: GithubRepoSurface;
  },
  budget?: GithubRequestBudget,
): Promise<{ failures: GithubSurfaceFailure[]; continuations: SyncContinuation[] }> {
  const legacyCursor = options.legacyCursor ?? {};
  const failures: GithubSurfaceFailure[] = [];
  const conversations: GithubConversationSurfaceSyncResult[] = [];
  const conversationContinuations = () =>
    conversations.flatMap((conversation) =>
      conversation.needsContinuation
        ? [
            {
              resourceType: 'github.repo',
              externalId: repo,
              surface: conversation.surface,
              ...(conversation.retryAt ? { retryAt: conversation.retryAt } : {}),
            },
          ]
        : [],
    );
  try {
    if (options.surface === 'prs') {
      failures.push(...(await syncPullRequestsSurface(tokens, repo, ctx, legacyCursor, budget)));
    } else if (options.surface === 'issues') {
      failures.push(...(await syncIssuesSurface(tokens, repo, ctx, legacyCursor, budget)));
    } else if (options.surface === 'releases') {
      failures.push(
        ...(await syncReleasesSurface(tokens, repo, ctx, legacyCursor, options.mode, budget)),
      );
    } else if (options.surface === 'workflow_runs') {
      failures.push(
        ...(await syncWorkflowRunsSurface(tokens, repo, ctx, legacyCursor, options.mode, budget)),
      );
    } else if (options.surface === 'commits') {
      failures.push(...(await syncCommitsSurface(tokens, repo, ctx, legacyCursor, budget)));
    } else if (options.surface === 'issue_comments') {
      conversations.push(await syncIssueCommentsSurface(tokens, repo, ctx, legacyCursor, budget));
    } else if (options.surface === 'pr_review_comments') {
      conversations.push(await syncReviewCommentsSurface(tokens, repo, ctx, legacyCursor, budget));
    } else {
      failures.push(...(await syncPullRequestsSurface(tokens, repo, ctx, legacyCursor, budget)));
      failures.push(...(await syncIssuesSurface(tokens, repo, ctx, legacyCursor, budget)));
      conversations.push(await syncIssueCommentsSurface(tokens, repo, ctx, legacyCursor, budget));
      conversations.push(await syncReviewCommentsSurface(tokens, repo, ctx, legacyCursor, budget));
      failures.push(
        ...(await syncReleasesSurface(tokens, repo, ctx, legacyCursor, options.mode, budget)),
      );
      failures.push(...(await syncCommitsSurface(tokens, repo, ctx, legacyCursor, budget)));
      failures.push(
        ...(await syncWorkflowRunsSurface(tokens, repo, ctx, legacyCursor, options.mode, budget)),
      );
    }
  } catch (err) {
    const continuations = conversationContinuations();
    if (err instanceof Error && continuations.length > 0) {
      throw attachSyncContinuations(err, continuations);
    }
    throw err;
  }
  failures.push(...conversations.flatMap((conversation) => conversation.failures));
  const continuations = conversationContinuations();
  return {
    failures,
    continuations,
  };
}

async function syncPullRequestsSurface(
  tokens: GithubTokens,
  repo: string,
  ctx: GithubSyncContext,
  legacyCursor: RepoCursor,
  budget?: GithubRequestBudget,
): Promise<GithubSurfaceFailure[]> {
  const cursor = await loadRepoSurfaceCursor(ctx, repo, 'prs', legacyCursor);
  const next: RepoCursor = { ...cursor };
  const legacySince = cursor.since ?? cursor.history_floor;
  const prsSince = maxIso(cursor.prs_since ?? legacySince, cursor.history_floor);
  const failures: GithubSurfaceFailure[] = [];
  for (const state of ['open', 'closed'] as const) {
    try {
      const seenPages = new Set<string>();
      for (let page = 1; ; page++) {
        const path = `/repos/${repo}/pulls?state=${state}&sort=updated&direction=desc&per_page=100&page=${String(page)}`;
        const conditionalKey = githubConditionalPathKey('prs', path);
        const conditional =
          page === 1
            ? await ghGetConditional<GhPullRequest[]>(
                tokens,
                path,
                githubConditionalValidator(cursor, conditionalKey),
                budget,
              )
            : null;
        if (conditional?.status === 'not_modified') {
          rememberGithubConditionalValidator(next, conditionalKey, conditional.validator);
          break;
        }
        if (conditional?.status === 'ok') {
          rememberGithubConditionalValidator(next, conditionalKey, conditional.validator);
        }
        const prs =
          conditional?.status === 'ok'
            ? conditional.data
            : await ghGet<GhPullRequest[]>(tokens, path, budget);
        if (prs.length === 0) break;
        checkGithubPage(
          seenPages,
          prs.map((item) => item.id),
        );
        const updated = prs.filter((p) => Date.parse(p.updated_at) > Date.parse(prsSince));
        const filtered = updated.filter(
          (pr) => !pr.merged_at || Date.parse(pr.merged_at) >= Date.parse(cursor.history_floor),
        );
        if (filtered.length > 0) {
          const lifecycles = { ...(next.pr_lifecycles ?? {}) };
          await ctx.writeEvents(
            filtered.map((pr) => {
              const lifecycle = githubPullRequestLifecycle(pr);
              const previous = lifecycles[String(pr.id)];
              const action = githubSyncPullRequestTransitionAction(previous, lifecycle);
              lifecycles[String(pr.id)] = lifecycle;
              return prToEvent(repo, pr, action);
            }),
          );
          const prunedPrLifecycles = pruneLifecycleMap(
            lifecycles,
            new Set(filtered.map((pr) => String(pr.id))),
          );
          if (prunedPrLifecycles) next.pr_lifecycles = prunedPrLifecycles;
          else delete next.pr_lifecycles;
        }
        // A recent review can belong to a PR whose merge predates the window.
        for (const pr of updated) {
          try {
            const seenPages = new Set<string>();
            for (let reviewPage = 1; ; reviewPage++) {
              const reviews = await ghGet<GhReview[]>(
                tokens,
                `/repos/${repo}/pulls/${String(pr.number)}/reviews?per_page=100&page=${String(reviewPage)}`,
                budget,
              );
              if (reviews.length === 0) break;
              checkGithubPage(
                seenPages,
                reviews.map((item) => item.id),
              );
              const reviewEvents = reviews
                .filter(
                  (review) =>
                    review.submitted_at &&
                    Date.parse(review.submitted_at) >= Date.parse(cursor.history_floor),
                )
                .map((r) => reviewToEvent(repo, pr.number, r))
                .filter((e): e is IntegrationEvent => e !== null);
              if (reviewEvents.length > 0) await ctx.writeEvents(reviewEvents);
              if (reviews.length < 100) break;
            }
          } catch (err) {
            if (isGithubRateLimitError(err)) throw err;
            warnGithubFetch('fetching reviews failed', { err, repo, pr: pr.number });
            failures.push({
              repo,
              surface: 'prs',
              area: `reviews:${String(pr.number)}`,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
        for (const pr of updated) {
          next.prs_since = maxIso(next.prs_since, pr.updated_at);
          next.since = maxIso(next.since, pr.updated_at);
        }
        if (updated.length < prs.length || prs.length < 100) break;
      }
    } catch (err) {
      if (isGithubRateLimitError(err)) throw err;
      warnGithubFetch('github PR fetch failed', { err, repo, state });
      failures.push({
        repo,
        surface: 'prs',
        area: `prs:${state}`,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  if (failures.length === 0) {
    await saveRepoSurfaceCursor(ctx, repo, 'prs', next);
  } else {
    await saveRepoSurfaceFailure(ctx, repo, 'prs', cursor, summarizeSurfaceFailures(failures));
  }
  return failures;
}

async function syncIssuesSurface(
  tokens: GithubTokens,
  repo: string,
  ctx: GithubSyncContext,
  legacyCursor: RepoCursor,
  budget?: GithubRequestBudget,
): Promise<GithubSurfaceFailure[]> {
  const cursor = await loadRepoSurfaceCursor(ctx, repo, 'issues', legacyCursor);
  const next: RepoCursor = { ...cursor };
  const legacySince = cursor.since ?? cursor.history_floor;
  const issuesSince = maxIso(cursor.issues_since ?? legacySince, cursor.history_floor);
  const failures: GithubSurfaceFailure[] = [];
  try {
    const seenPages = new Set<string>();
    for (let page = 1; ; page++) {
      const path = `/repos/${repo}/issues?state=all&since=${encodeURIComponent(issuesSince)}&sort=updated&direction=desc&per_page=100&page=${String(page)}`;
      const conditionalKey = githubConditionalPathKey('issues', path);
      const conditional =
        page === 1
          ? await ghGetConditional<GhIssue[]>(
              tokens,
              path,
              githubConditionalValidator(cursor, conditionalKey),
              budget,
            )
          : null;
      if (conditional?.status === 'not_modified') {
        rememberGithubConditionalValidator(next, conditionalKey, conditional.validator);
        break;
      }
      if (conditional?.status === 'ok') {
        rememberGithubConditionalValidator(next, conditionalKey, conditional.validator);
      }
      const issues =
        conditional?.status === 'ok'
          ? conditional.data
          : await ghGet<GhIssue[]>(tokens, path, budget);
      if (issues.length === 0) break;
      checkGithubPage(
        seenPages,
        issues.map((item) => item.id),
      );
      const lifecycles = { ...(next.issue_lifecycles ?? {}) };
      const issueEvents = issues
        .map((i) => {
          if (i.pull_request || Date.parse(i.updated_at) < Date.parse(cursor.history_floor))
            return null;
          const lifecycle = githubIssueLifecycle(i.state, i.state_reason);
          const previous = lifecycles[String(i.id)];
          const action = githubSyncIssueTransitionAction(previous, lifecycle);
          lifecycles[String(i.id)] = lifecycle;
          return issueToEvent(repo, i, action);
        })
        .filter((e): e is IntegrationEvent => e !== null);
      if (issueEvents.length > 0) {
        await ctx.writeEvents(issueEvents);
      }
      const prunedIssueLifecycles = pruneLifecycleMap(
        lifecycles,
        new Set(issues.filter((i) => !i.pull_request).map((i) => String(i.id))),
      );
      if (prunedIssueLifecycles) next.issue_lifecycles = prunedIssueLifecycles;
      else delete next.issue_lifecycles;
      for (const i of issues) {
        next.issues_since = maxIso(next.issues_since, i.updated_at);
        next.since = maxIso(next.since, i.updated_at);
      }
      if (issues.length < 100) break;
    }
  } catch (err) {
    if (isGithubRateLimitError(err)) throw err;
    warnGithubFetch('github issues fetch failed', { err, repo });
    failures.push({
      repo,
      surface: 'issues',
      area: 'issues',
      error: err instanceof Error ? err.message : String(err),
    });
  }
  if (failures.length === 0) {
    await saveRepoSurfaceCursor(ctx, repo, 'issues', next);
  } else {
    await saveRepoSurfaceFailure(ctx, repo, 'issues', cursor, summarizeSurfaceFailures(failures));
  }
  return failures;
}

type GithubConversationSurface = 'issue_comments' | 'pr_review_comments';
type GithubConversationCursorKey = 'issue_comments_since' | 'pr_review_comments_since';
type GithubConversationContinuationKey =
  'issue_comments_continuation' | 'pr_review_comments_continuation';

const GITHUB_REPO_SURFACES: readonly GithubRepoSurface[] = [
  'prs',
  'issues',
  'issue_comments',
  'pr_review_comments',
  'releases',
  'commits',
  'workflow_runs',
];

function githubRepoSurface(value: string | undefined): GithubRepoSurface | undefined {
  return GITHUB_REPO_SURFACES.find((surface) => surface === value);
}

/**
 * The repo surface a webhook payload's event type changes. GitHub's event name
 * only travels in a header, so infer it from the payload's own resource keys.
 * Unknown shapes return undefined and keep the all-surface catch-up.
 */
function githubWebhookSurface(record: Record<string, unknown>): GithubRepoSurface | undefined {
  if (record.workflow_run || record.workflow_job) return 'workflow_runs';
  if (record.release) return 'releases';
  if (record.pull_request) {
    // pull_request_review_comment carries `comment`; pull_request_review carries
    // `review` and is polled with its PR.
    return record.comment && !record.review ? 'pr_review_comments' : 'prs';
  }
  if (record.issue) return record.comment ? 'issue_comments' : 'issues';
  if (Array.isArray(record.commits)) return 'commits';
  return undefined;
}

function githubConversationContinuation(
  cursor: RepoCursor,
  key: GithubConversationContinuationKey,
): GithubConversationContinuation | null {
  const continuation = cursor[key];
  if (!continuation || typeof continuation.since !== 'string') return null;
  if (!Number.isSafeInteger(continuation.page) || continuation.page < 1) return null;
  // A legacy cursor stored only a page number. Restart it from page one rather
  // than trusting an offset whose earlier rows may have moved since the job
  // stopped; the replay pass below is what makes that migration safe.
  if (continuation.phase !== 'drain' && continuation.phase !== 'replay') {
    return { since: continuation.since, page: 1, phase: 'replay' };
  }
  return continuation;
}

function clearGithubConversationContinuation(
  cursor: RepoCursor,
  key: GithubConversationContinuationKey,
): void {
  if (key === 'issue_comments_continuation') {
    delete cursor.issue_comments_continuation;
    return;
  }
  delete cursor.pr_review_comments_continuation;
}

function githubConversationPersistedRetryAt(
  continuation: GithubConversationContinuation | null,
): Date | undefined {
  if (!continuation) return undefined;
  const retryAts = [continuation.recovery_retry_at, continuation.replay_retry_at]
    .map((value) => (value ? new Date(value) : null))
    .filter((value): value is Date => value !== null && !Number.isNaN(value.getTime()))
    .filter((value) => value > new Date());
  return retryAts.reduce<Date | undefined>(
    (latest, retryAt) => (!latest || retryAt > latest ? retryAt : latest),
    undefined,
  );
}

async function syncTimestampedConversationSurface<T extends { updated_at: string }>(input: {
  repo: string;
  ctx: GithubSyncContext;
  legacyCursor: RepoCursor;
  surface: GithubConversationSurface;
  cursorKey: GithubConversationCursorKey;
  continuationKey: GithubConversationContinuationKey;
  pathForPage: (since: string, page: number) => string;
  loadConditionalPage: (
    path: string,
    validator: GithubConditionalValidator | undefined,
  ) => Promise<GithubConditionalResult<T[]>>;
  loadPage: (path: string) => Promise<T[]>;
  toEvent: (item: T) => IntegrationEvent | null;
}): Promise<GithubConversationSurfaceSyncResult> {
  const {
    ctx,
    continuationKey,
    cursorKey,
    legacyCursor,
    loadConditionalPage,
    loadPage,
    pathForPage,
    repo,
    surface,
    toEvent,
  } = input;
  const cursor = await loadRepoSurfaceCursor(ctx, repo, surface, legacyCursor);
  const next: RepoCursor = { ...cursor };
  const savedContinuation = githubConversationContinuation(cursor, continuationKey);
  const continuation =
    savedContinuation && Date.parse(savedContinuation.since) >= Date.parse(cursor.history_floor)
      ? savedContinuation
      : null;
  const persistedRetryAt = githubConversationPersistedRetryAt(continuation);
  if (persistedRetryAt) {
    return { surface, failures: [], needsContinuation: true, retryAt: persistedRetryAt };
  }
  const highWater = cursor[cursorKey];
  const since =
    continuation?.since ??
    maxIso(highWater ? conversationCursorLookback(highWater) : undefined, cursor.history_floor);
  const startPage = continuation?.page ?? 1;
  const isHighWaterOverlap = Boolean(highWater ?? continuation);
  const failures: GithubSurfaceFailure[] = [];
  let maxUpdatedAt = continuation?.max_updated_at;
  let fingerprint = continuation?.scan_fingerprint;
  let needsContinuation = false;
  let continuationRetryAt: Date | undefined;
  let activePage = startPage;
  const finishScan = () => {
    if (continuation?.phase === 'drain' || (!continuation && activePage > startPage)) {
      // Never promote a timestamp after an offset traversal. A late row can
      // land on an earlier page while the worker is scanning, even when this
      // run reaches the end before the page cap.
      next[continuationKey] = {
        since,
        page: 1,
        phase: 'replay',
        ...(maxUpdatedAt ? { max_updated_at: maxUpdatedAt } : {}),
        ...(fingerprint ? { expected_fingerprint: fingerprint } : {}),
      };
      needsContinuation = true;
      return;
    }
    if (continuation?.phase === 'replay') {
      // A second full pass whose rolling page fingerprint matches the prior
      // pass proves that an offset continuation did not strand a row on an
      // earlier mutable page. A mismatch starts another bounded replay.
      if (!fingerprint || continuation.expected_fingerprint !== fingerprint) {
        const replayAttempts = Math.min(
          MAX_GITHUB_CONVERSATION_REPLAY_ATTEMPTS,
          githubConversationAttempt(continuation.replay_attempts) + 1,
        );
        const retryAt = githubConversationRetryAt(replayAttempts);
        next[continuationKey] = {
          since,
          page: 1,
          phase: 'replay',
          ...(maxUpdatedAt ? { max_updated_at: maxUpdatedAt } : {}),
          ...(fingerprint ? { expected_fingerprint: fingerprint } : {}),
          replay_attempts: replayAttempts,
          replay_retry_at: retryAt.toISOString(),
        };
        if (replayAttempts < MAX_GITHUB_CONVERSATION_REPLAY_ATTEMPTS) {
          needsContinuation = true;
          continuationRetryAt = retryAt;
        }
        return;
      }
    }
    if (maxUpdatedAt) next[cursorKey] = maxIso(next[cursorKey], maxUpdatedAt);
    clearGithubConversationContinuation(next, continuationKey);
  };
  try {
    for (let offset = 0; offset < MAX_SYNC_PAGES; offset++) {
      const page = startPage + offset;
      activePage = page;
      const path = pathForPage(since, page);
      const conditionalKey = githubConditionalPathKey(surface, path);
      // GitHub's `since` is strictly after a seconds-precision timestamp, so
      // an overlap starts one second earlier and is ordered ascending. A dense
      // high-water second can therefore have an unchanged first page while a
      // late row belongs on a later page; enumerate the overlap unconditionally.
      const conditional =
        page === 1 && !isHighWaterOverlap
          ? await loadConditionalPage(path, githubConditionalValidator(cursor, conditionalKey))
          : null;
      if (conditional?.status === 'not_modified') {
        rememberGithubConditionalValidator(next, conditionalKey, conditional.validator);
        break;
      }
      if (conditional?.status === 'ok') {
        rememberGithubConditionalValidator(next, conditionalKey, conditional.validator);
      }
      const items = conditional?.status === 'ok' ? conditional.data : await loadPage(path);
      if (items.length === 0) {
        finishScan();
        break;
      }
      const itemEvents = items.map((item) => ({ item, event: toEvent(item) }));
      fingerprint = appendGithubConversationFingerprint(
        fingerprint,
        itemEvents.map(({ event, item }) => event?.dedupKey ?? JSON.stringify(item)),
      );
      const events = itemEvents
        .filter(({ item }) => Date.parse(item.updated_at) >= Date.parse(cursor.history_floor))
        .map(({ event }) => event)
        .filter((event): event is IntegrationEvent => event !== null);
      if (events.length > 0) await ctx.writeEvents(events);
      for (const item of items) {
        maxUpdatedAt = maxIso(maxUpdatedAt, item.updated_at);
      }
      if (items.length < 100) {
        finishScan();
        break;
      }
      if (offset === MAX_SYNC_PAGES - 1) {
        next[continuationKey] = {
          since,
          page: page + 1,
          phase: continuation?.phase ?? 'drain',
          ...(maxUpdatedAt ? { max_updated_at: maxUpdatedAt } : {}),
          ...(continuation?.expected_fingerprint
            ? { expected_fingerprint: continuation.expected_fingerprint }
            : {}),
          ...(fingerprint ? { scan_fingerprint: fingerprint } : {}),
          ...(continuation?.replay_attempts
            ? { replay_attempts: continuation.replay_attempts }
            : {}),
        };
        needsContinuation = true;
      }
    }
  } catch (err) {
    next[continuationKey] = {
      since,
      page: activePage,
      phase: continuation?.phase ?? 'drain',
      ...(maxUpdatedAt ? { max_updated_at: maxUpdatedAt } : {}),
      ...(continuation?.expected_fingerprint
        ? { expected_fingerprint: continuation.expected_fingerprint }
        : {}),
      ...(fingerprint ? { scan_fingerprint: fingerprint } : {}),
      ...(continuation?.replay_attempts
        ? { replay_attempts: githubConversationAttempt(continuation.replay_attempts) }
        : {}),
    };
    if (isGithubRateLimitError(err)) {
      await saveRepoSurfaceFailure(ctx, repo, surface, next, err.message);
      throw attachSyncContinuation(err, {
        resourceType: 'github.repo',
        externalId: repo,
        surface,
      });
    }
    warnGithubFetch('github conversation comment fetch failed', { err, repo, surface });
    failures.push({
      repo,
      surface,
      area: surface,
      error: err instanceof Error ? err.message : String(err),
    });
    const recoveryAttempts = Math.min(
      MAX_GITHUB_CONVERSATION_RECOVERY_ATTEMPTS,
      githubConversationAttempt(continuation?.recovery_attempts) + 1,
    );
    const retryAt = githubConversationRetryAt(recoveryAttempts);
    next[continuationKey] = {
      ...next[continuationKey],
      recovery_attempts: recoveryAttempts,
      recovery_retry_at: retryAt.toISOString(),
    };
    if (recoveryAttempts < MAX_GITHUB_CONVERSATION_RECOVERY_ATTEMPTS) {
      needsContinuation = true;
      continuationRetryAt = retryAt;
    }
  }
  if (failures.length === 0) {
    await saveRepoSurfaceCursor(ctx, repo, surface, next);
  } else {
    await saveRepoSurfaceFailure(ctx, repo, surface, next, summarizeSurfaceFailures(failures));
  }
  return {
    surface,
    failures,
    needsContinuation,
    ...(continuationRetryAt ? { retryAt: continuationRetryAt } : {}),
  };
}

async function syncIssueCommentsSurface(
  tokens: GithubTokens,
  repo: string,
  ctx: GithubSyncContext,
  legacyCursor: RepoCursor,
  budget?: GithubRequestBudget,
): Promise<GithubConversationSurfaceSyncResult> {
  return syncTimestampedConversationSurface<GhIssueComment>({
    repo,
    ctx,
    legacyCursor,
    surface: 'issue_comments',
    cursorKey: 'issue_comments_since',
    continuationKey: 'issue_comments_continuation',
    pathForPage: (since, page) =>
      `/repos/${repo}/issues/comments?since=${encodeURIComponent(since)}&sort=updated&direction=asc&per_page=100&page=${String(page)}`,
    loadConditionalPage: (path, validator) =>
      ghGetConditional<GhIssueComment[]>(tokens, path, validator, budget),
    loadPage: (path) => ghGet<GhIssueComment[]>(tokens, path, budget),
    toEvent: (comment) => issueCommentToEvent(repo, comment),
  });
}

async function syncReviewCommentsSurface(
  tokens: GithubTokens,
  repo: string,
  ctx: GithubSyncContext,
  legacyCursor: RepoCursor,
  budget?: GithubRequestBudget,
): Promise<GithubConversationSurfaceSyncResult> {
  return syncTimestampedConversationSurface<GhReviewComment>({
    repo,
    ctx,
    legacyCursor,
    surface: 'pr_review_comments',
    cursorKey: 'pr_review_comments_since',
    continuationKey: 'pr_review_comments_continuation',
    pathForPage: (since, page) =>
      `/repos/${repo}/pulls/comments?since=${encodeURIComponent(since)}&sort=updated&direction=asc&per_page=100&page=${String(page)}`,
    loadConditionalPage: (path, validator) =>
      ghGetConditional<GhReviewComment[]>(tokens, path, validator, budget),
    loadPage: (path) => ghGet<GhReviewComment[]>(tokens, path, budget),
    toEvent: (comment) => reviewCommentToEvent(repo, comment),
  });
}

async function syncReleasesSurface(
  tokens: GithubTokens,
  repo: string,
  ctx: GithubSyncContext,
  legacyCursor: RepoCursor,
  mode: 'backfill' | 'incremental',
  budget?: GithubRequestBudget,
): Promise<GithubSurfaceFailure[]> {
  const cursor = await loadRepoSurfaceCursor(ctx, repo, 'releases', legacyCursor);
  if (mode === 'incremental' && !surfaceDue(cursor, GITHUB_RELEASE_SYNC_INTERVAL_MS)) return [];
  const next: RepoCursor = { ...cursor };
  const releasesSince = maxIso(cursor.releases_since, cursor.history_floor);
  const failures: GithubSurfaceFailure[] = [];
  try {
    const hasReleaseSince = Boolean(cursor.releases_since);
    const legacyLastReleaseId = cursor.last_release_id ?? 0;
    const conditionalKey = githubConditionalRequestKey('releases');
    const seenPages = new Set<string>();
    for (let page = 1; ; page++) {
      const path = `/repos/${repo}/releases?per_page=100&page=${String(page)}`;
      const conditional =
        mode === 'incremental' && page === 1
          ? await ghGetConditional<GhRelease[]>(
              tokens,
              path,
              githubConditionalValidator(cursor, conditionalKey),
              budget,
            )
          : null;
      if (conditional?.status === 'not_modified') {
        rememberGithubConditionalValidator(next, conditionalKey, conditional.validator);
        break;
      }
      if (conditional?.status === 'ok') {
        rememberGithubConditionalValidator(next, conditionalKey, conditional.validator);
      }
      const releases =
        conditional?.status === 'ok'
          ? conditional.data
          : await ghGet<GhRelease[]>(tokens, path, budget);
      if (releases.length === 0) break;
      checkGithubPage(
        seenPages,
        releases.map((item) => item.id),
      );
      const newReleases = releases.filter((r) => {
        const releaseTs = r.published_at ?? r.created_at;
        return (
          Date.parse(releaseTs) > Date.parse(releasesSince) &&
          (hasReleaseSince || r.id >= legacyLastReleaseId)
        );
      });
      if (newReleases.length > 0) {
        await ctx.writeEvents(newReleases.map((r) => releaseToEvent(repo, r)));
        next.last_release_id = Math.max(next.last_release_id ?? 0, ...newReleases.map((r) => r.id));
        for (const release of newReleases) {
          next.releases_since = maxIso(
            next.releases_since,
            release.published_at ?? release.created_at,
          );
        }
      }
      if (!hasReleaseSince) {
        for (const release of releases) {
          if (release.id <= legacyLastReleaseId) {
            next.releases_since = maxIso(next.releases_since, release.created_at);
          }
        }
      }
      if (newReleases.length === 0 || releases.length < 100) break;
    }
  } catch (err) {
    if (isGithubRateLimitError(err)) throw err;
    warnGithubFetch('github releases fetch failed', { err, repo });
    failures.push({
      repo,
      surface: 'releases',
      area: 'releases',
      error: err instanceof Error ? err.message : String(err),
    });
  }
  if (failures.length === 0) {
    await saveRepoSurfaceCursor(ctx, repo, 'releases', next);
  } else {
    await saveRepoSurfaceFailure(ctx, repo, 'releases', cursor, summarizeSurfaceFailures(failures));
  }
  return failures;
}

async function syncCommitsSurface(
  tokens: GithubTokens,
  repo: string,
  ctx: GithubSyncContext,
  legacyCursor: RepoCursor,
  budget?: GithubRequestBudget,
): Promise<GithubSurfaceFailure[]> {
  const cursor = await loadRepoSurfaceCursor(ctx, repo, 'commits', legacyCursor);
  const next: RepoCursor = { ...cursor };
  const failures: GithubSurfaceFailure[] = [];
  try {
    const meta = await ghGet<GhRepo>(tokens, `/repos/${repo}`, budget);
    const gapTargetSha = cursor.commit_gap_target_sha;
    const lastSha = gapTargetSha ?? cursor.last_sha;
    let newest: string | undefined = gapTargetSha ? cursor.commit_gap_high_water_sha : undefined;
    let sawLastSha = false;
    let reachedCommitEnd = false;
    let oldestProcessedAt: string | undefined;
    let nextGapUntil: string | undefined;
    const untilParam = cursor.commit_gap_until
      ? `&until=${encodeURIComponent(cursor.commit_gap_until)}`
      : '';
    const sinceParam = `&since=${encodeURIComponent(cursor.history_floor)}`;
    const initial = cursor.initial_commit_scan;
    if (initial) newest = initial.head;
    const firstPage = initial?.nextPage ?? 1;
    const canUseConditionalCommits = !initial && !gapTargetSha && !cursor.commit_gap_until;
    for (let offset = 0; offset < MAX_SYNC_PAGES; offset++) {
      const page = firstPage + offset;
      const ref = lastSha ? meta.default_branch : (newest ?? meta.default_branch);
      const path = `/repos/${repo}/commits?sha=${encodeURIComponent(ref)}&per_page=100&page=${String(page)}${untilParam}${sinceParam}`;
      const conditionalKey = githubConditionalPathKey('commits', path);
      const conditional =
        canUseConditionalCommits && page === 1
          ? await ghGetConditional<GhCommit[]>(
              tokens,
              path,
              githubConditionalValidator(cursor, conditionalKey),
              budget,
            )
          : null;
      if (conditional?.status === 'not_modified') {
        rememberGithubConditionalValidator(next, conditionalKey, conditional.validator);
        break;
      }
      if (conditional?.status === 'ok') {
        rememberGithubConditionalValidator(next, conditionalKey, conditional.validator);
      }
      const commits =
        conditional?.status === 'ok'
          ? conditional.data
          : await ghGet<GhCommit[]>(tokens, path, budget);
      if (commits.length === 0) {
        reachedCommitEnd = true;
        break;
      }
      const fresh: GhCommit[] = [];
      for (const c of commits) {
        newest ??= c.sha;
        oldestProcessedAt = commitTimestamp(c);
        nextGapUntil = commitGapUntil(c);
        if (lastSha && c.sha === lastSha) {
          sawLastSha = true;
          break;
        }
        if (Date.parse(commitTimestamp(c)) >= Date.parse(cursor.history_floor)) fresh.push(c);
      }
      if (fresh.length > 0) {
        await ctx.writeEvents(fresh.map((c) => commitToEvent(repo, c)));
      }
      if (sawLastSha) break;
      if (commits.length < 100) {
        reachedCommitEnd = true;
        break;
      }
      if (offset + 1 === MAX_SYNC_PAGES) {
        if (lastSha) {
          next.commit_gap_target_sha = lastSha;
          if (newest) next.commit_gap_high_water_sha = newest;
          if (nextGapUntil) next.commit_gap_until = nextGapUntil;
          await ctx.recordAudit('github_commit_gap_checkpoint', {
            repo,
            targetSha: lastSha,
            highWaterSha: newest ?? null,
            until: nextGapUntil ?? null,
            oldestProcessedAt: oldestProcessedAt ?? null,
            pages: MAX_SYNC_PAGES,
          });
        } else if (newest) {
          next.initial_commit_scan = { head: newest, nextPage: page + 1 };
          await ctx.recordAudit('github_initial_commit_checkpoint', {
            repo,
            highWaterSha: newest,
            oldestProcessedAt: oldestProcessedAt ?? null,
            pages: MAX_SYNC_PAGES,
          });
        }
      }
    }
    if (lastSha && reachedCommitEnd && !sawLastSha) {
      await ctx.recordAudit('github_commit_cursor_target_missing', {
        repo,
        targetSha: lastSha,
        promotedSha: newest ?? null,
      });
    }
    if (newest && (sawLastSha || reachedCommitEnd)) {
      delete next.initial_commit_scan;
      next.last_sha = newest;
      clearCommitGap(next);
    }
  } catch (err) {
    if (isGithubRateLimitError(err)) throw err;
    if (isGithubEmptyRepositoryError(err)) {
      delete next.initial_commit_scan;
      delete next.last_sha;
      clearCommitGap(next);
    } else {
      warnGithubFetch('github commits fetch failed', { err, repo });
      failures.push({
        repo,
        surface: 'commits',
        area: 'commits',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  if (failures.length === 0) {
    if (next.initial_commit_scan && ctx.saveCursorWithContinuations) {
      await ctx.saveCursorWithContinuations(
        repoSurfaceResourceType(repo, 'commits'),
        markPolled(next),
        [{ resourceType: 'github.repo', externalId: repo, surface: 'commits' }],
      );
    } else {
      await saveRepoSurfaceCursor(ctx, repo, 'commits', next);
    }
  } else {
    await saveRepoSurfaceFailure(ctx, repo, 'commits', cursor, summarizeSurfaceFailures(failures));
  }
  return failures;
}

async function syncWorkflowRunsSurface(
  tokens: GithubTokens,
  repo: string,
  ctx: GithubSyncContext,
  legacyCursor: RepoCursor,
  mode: 'backfill' | 'incremental',
  budget?: GithubRequestBudget,
): Promise<GithubSurfaceFailure[]> {
  const cursor = await loadRepoSurfaceCursor(ctx, repo, 'workflow_runs', legacyCursor);
  if (mode === 'incremental' && !surfaceDue(cursor, GITHUB_WORKFLOW_RUN_SYNC_INTERVAL_MS))
    return [];
  const next: RepoCursor = { ...cursor };
  const legacySince = cursor.since ?? cursor.history_floor;
  const workflowRunsSince = maxIso(cursor.workflow_runs_since ?? legacySince, cursor.history_floor);
  const failures: GithubSurfaceFailure[] = [];
  try {
    const conditionalKey = githubConditionalRequestKey('workflow_runs');
    const seenPages = new Set<string>();
    for (let page = 1; ; page++) {
      const path = `/repos/${repo}/actions/runs?per_page=100&page=${String(page)}`;
      const conditional =
        mode === 'incremental' && page === 1
          ? await ghGetConditional<{ workflow_runs: GhWorkflowRun[] }>(
              tokens,
              path,
              githubConditionalValidator(cursor, conditionalKey),
              budget,
            )
          : null;
      if (conditional?.status === 'not_modified') {
        rememberGithubConditionalValidator(next, conditionalKey, conditional.validator);
        break;
      }
      if (conditional?.status === 'ok') {
        rememberGithubConditionalValidator(next, conditionalKey, conditional.validator);
      }
      const runs =
        conditional?.status === 'ok'
          ? conditional.data
          : await ghGet<{ workflow_runs: GhWorkflowRun[] }>(tokens, path, budget);
      const workflowRuns = runs.workflow_runs;
      if (workflowRuns.length === 0) break;
      checkGithubPage(
        seenPages,
        workflowRuns.map((item) => item.id),
      );
      const filtered = workflowRuns.filter(
        (r) => Date.parse(r.updated_at) > Date.parse(workflowRunsSince),
      );
      if (filtered.length > 0) {
        // The cursor still advances past an unfinished run: completion bumps
        // `updated_at`, so the next poll sees it again.
        const completed = filtered.filter(isCompletedWorkflowRun);
        if (completed.length > 0)
          await ctx.writeEvents(completed.map((r) => workflowRunToEvent(repo, r)));
        for (const r of filtered) {
          next.workflow_runs_since = maxIso(next.workflow_runs_since, r.updated_at);
          next.since = maxIso(next.since, r.updated_at);
        }
      }
      if (filtered.length === 0 || workflowRuns.length < 100) break;
    }
  } catch (err) {
    if (isGithubRateLimitError(err)) throw err;
    warnGithubFetch('github workflow runs fetch failed', { err, repo });
    failures.push({
      repo,
      surface: 'workflow_runs',
      area: 'workflow_runs',
      error: err instanceof Error ? err.message : String(err),
    });
  }
  if (failures.length === 0) {
    await saveRepoSurfaceCursor(ctx, repo, 'workflow_runs', next);
  } else {
    await saveRepoSurfaceFailure(
      ctx,
      repo,
      'workflow_runs',
      cursor,
      summarizeSurfaceFailures(failures),
    );
  }
  return failures;
}

function summarizeSurfaceFailures(failures: GithubSurfaceFailure[]): string {
  return failures
    .map((f) => `${f.area} (${summarizeGithubFailure(f.error)})`)
    .join('; ')
    .slice(0, 400);
}

async function listOrgRepos(
  tokens: GithubTokens,
  org: string,
  budget?: GithubRequestBudget,
): Promise<string[]> {
  const repos: string[] = [];
  const seenRepoPages = new Set<string>();
  for (let page = 1; ; page++) {
    const batch = await ghGet<GhRepo[]>(
      tokens,
      `/orgs/${encodeURIComponent(org)}/repos?type=all&sort=updated&direction=desc&per_page=100&page=${String(page)}`,
      budget,
      'user',
    );
    if (!Array.isArray(batch)) throw new Error('GitHub returned an invalid repository list');
    checkGithubPage(
      seenRepoPages,
      batch.map((item) => item.full_name),
    );
    repos.push(...batch.map((repo) => repo.full_name));
    if (batch.length < 100) return repos;
  }
}

async function expandGithubSelections(
  tokens: GithubTokens,
  selections: SyncSelection[],
  ctx: SyncContext,
  newOnly: boolean,
  budget?: GithubRequestBudget,
): Promise<[string, string | undefined][]> {
  const repos = new Map<string, string | undefined>();
  for (const sel of selections) {
    if (sel.kind !== 'github.repo') continue;
    let selectedAt = sel.selectedAt?.toISOString();
    // A targeted job under an organization grant contains only the repository.
    // An unseen member starts at discovery, just like a full organization scan.
    if (newOnly && !selectedAt) {
      const owner = sel.externalId.split('/')[0];
      const cached = (await ctx.loadCursor(`github.org:${owner}:repos`)) as GithubOrgRepoCursor;
      selectedAt =
        cached.added_at?.[sel.externalId] ??
        (cached.repos && !cached.repos.includes(sel.externalId)
          ? new Date().toISOString()
          : undefined);
    }
    repos.set(sel.externalId, selectedAt);
  }
  for (const sel of selections) {
    if (sel.kind !== 'github.org') continue;
    const resourceType = `github.org:${sel.externalId}:repos`;
    const cached = (await ctx.loadCursor(resourceType)) as GithubOrgRepoCursor;
    const fetchedAt = typeof cached.fetched_at === 'string' ? new Date(cached.fetched_at) : null;
    const cacheFresh =
      Array.isArray(cached.repos) &&
      fetchedAt !== null &&
      !Number.isNaN(fetchedAt.getTime()) &&
      Date.now() - fetchedAt.getTime() < GITHUB_ORG_REPO_CACHE_TTL_MS;
    const orgRepos =
      cacheFresh && cached.repos
        ? cached.repos
        : await listOrgRepos(tokens, sel.externalId, budget);
    const previous = new Set(cached.repos);
    const fetchedNow = new Date().toISOString();
    const addedAt: Record<string, string> = {};
    for (const repo of orgRepos) {
      const discoveredAt =
        cached.added_at?.[repo] ?? (cached.repos && !previous.has(repo) ? fetchedNow : undefined);
      if (discoveredAt) addedAt[repo] = discoveredAt;
      const selectedAt = discoveredAt ?? sel.selectedAt?.toISOString();
      const explicit = repos.get(repo);
      if (!repos.has(repo) || (selectedAt && (!explicit || selectedAt < explicit))) {
        repos.set(repo, selectedAt);
      }
    }
    if (!cacheFresh) {
      await ctx.saveCursor(resourceType, {
        repos: orgRepos,
        fetched_at: fetchedNow,
        added_at: addedAt,
      } satisfies GithubOrgRepoCursor);
    }
  }
  return [...repos].sort(([left], [right]) => left.localeCompare(right));
}

/** `X-Hub-Signature-256`: `sha256=` + hex HMAC-SHA256 of the raw body. */
export function verifyGithubWebhookSignature(
  body: string,
  signature: string | null,
  secret: string,
): boolean {
  if (!signature?.startsWith('sha256=')) return false;
  return verifyHmacSha256Hex(secret, body, signature.slice('sha256='.length));
}

export const githubProvider: OAuthIntegrationProvider = {
  id: 'github',
  syncSelectionPolicy: {
    recovery: 'per_resource',
    resolveTarget(selections, target) {
      const exact = exactTargetSelections(selections, target);
      if (exact.length > 0) return exact;
      if (target.resourceType === 'github.repo') {
        const owner = target.externalId.split('/')[0];
        if (
          owner &&
          selections.some(
            (selection) => selection.kind === 'github.org' && selection.externalId === owner,
          )
        )
          return [{ kind: 'github.repo', externalId: target.externalId }];
      }
      return [];
    },
  },

  // eslint-disable-next-line @typescript-eslint/require-await
  async startOAuth(input) {
    return { authorizeUrl: buildAuthorizeUrl(input) };
  },

  async handleOAuthCallback(input: OAuthCallbackInput) {
    const deterministic = deterministicGithubOAuthCallback(input);
    if (deterministic) return deterministic;

    const env = getEnv();
    if (!env.GITHUB_APP_CLIENT_ID || !env.GITHUB_APP_CLIENT_SECRET) {
      throw new Error('GITHUB_APP_CLIENT_ID / GITHUB_APP_CLIENT_SECRET not configured');
    }
    const body = await postJson(TOKEN_URL, {
      client_id: env.GITHUB_APP_CLIENT_ID,
      client_secret: env.GITHUB_APP_CLIENT_SECRET,
      code: input.code,
      redirect_uri: input.redirectUri,
    });
    const access = typeof body.access_token === 'string' ? body.access_token : '';
    if (!access) throw new Error('GitHub token exchange returned no access_token');
    const now = Date.now();
    const expiresIn = Number(body.expires_in ?? 0);
    const refreshExpiresIn = Number(body.refresh_token_expires_in ?? 0);
    const tokens: GithubTokens = {
      access_token: access,
      token_type: typeof body.token_type === 'string' ? body.token_type : 'Bearer',
      scope: typeof body.scope === 'string' ? body.scope : SCOPES.join(' '),
      // GitHub App "expire user authorization tokens" installs issue
      // refresh_token + refresh_token_expires_in (6 months). Capture
      // both — without them the worker can't refresh after the 8h
      // access token lapses and the only recovery is a reconnect.
      ...(typeof body.refresh_token === 'string' ? { refresh_token: body.refresh_token } : {}),
      ...(expiresIn ? { expires_at: now + expiresIn * 1000 } : {}),
      ...(refreshExpiresIn ? { refresh_token_expires_at: now + refreshExpiresIn * 1000 } : {}),
    };
    // externalAccountId MUST be the GitHub numeric user id so reconnects
    // upsert on the existing integration row instead of creating a new
    // one each time (the `(team_id, provider, external_account_id)` partial
    // unique index dedups on it). A random fallback would silently produce
    // duplicate integrations on every reconnect — fail the OAuth flow
    // instead and let the user retry.
    let login: string;
    let sub: string;
    try {
      const me = await ghGet<{ id: number; login: string }>(tokens, '/user', undefined, 'user');
      login = me.login;
      sub = String(me.id);
    } catch (err) {
      if (isGithubRateLimitError(err)) throw err;
      warnGithubFetch('failed to fetch GitHub /user', { err });
      throw new Error(
        'github_user_lookup_failed: could not resolve the authenticated user id from /user — reconnect and try again',
      );
    }
    try {
      const installations = await loadGithubAppInstallations(tokens);
      if (installations.length > 0) tokens.github_app_installations = installations;
    } catch (err) {
      if (isGithubRateLimitError(err)) throw err;
      warnGithubFetch('failed to fetch GitHub App installations for OAuth user', { err });
    }
    return {
      externalAccountId: sub,
      displayName: `GitHub — ${login}`,
      scopes: SCOPES,
      tokens: tokens as unknown as Record<string, unknown>,
    };
  },

  ...defineResourceAccess({
    async browseResources(_integration, tokens, ctx): Promise<ProviderResource[]> {
      const original = tokens as GithubTokens;
      let ghTokens = await ensureGithubAccessToken(original, ctx);
      if (ctx && !ctx.refreshTokens)
        ghTokens = await persistUpdatedGithubTokens(ctx, original, ghTokens);
      const orgs: GhOrg[] = [];
      const seenOrgPages = new Set<string>();
      for (let page = 1; ; page++) {
        const batch = await ghGet<GhOrg[]>(
          ghTokens,
          `/user/orgs?per_page=100&page=${String(page)}`,
          undefined,
          'user',
        );
        if (!Array.isArray(batch)) throw new Error('GitHub returned an invalid organization list');
        checkGithubPage(
          seenOrgPages,
          batch.map((item) => item.login),
        );
        orgs.push(...batch);
        if (batch.length < 100) break;
      }
      const orgResources = orgs.map((org) => ({
        externalId: org.login,
        label: `${org.login} (all accessible repos)`,
        kind: 'github.org',
      }));
      const all: GhRepo[] = [];
      const seenRepoPages = new Set<string>();
      for (let page = 1; ; page++) {
        const path = `/user/repos?sort=updated&direction=desc&per_page=100&page=${String(page)}`;
        const batch = await ghGet<GhRepo[]>(ghTokens, path, undefined, 'user');
        if (!Array.isArray(batch)) throw new Error('GitHub returned an invalid repository list');
        checkGithubPage(
          seenRepoPages,
          batch.map((item) => item.full_name),
        );
        all.push(...batch);
        if (batch.length < 100) break;
      }
      return [
        ...orgResources,
        ...all.map((r) => ({
          externalId: r.full_name,
          label: r.full_name + (r.private ? ' (private)' : ''),
          kind: 'github.repo',
        })),
      ];
    },
  }),

  async backfill({ integration, tokens, selections, ctx }) {
    const input = tokens as GithubTokens;
    let fresh = await ensureGithubAccessToken(input, ctx);
    fresh = await persistUpdatedGithubTokens(ctx, input, fresh);
    const budget: GithubRequestBudget = {};
    const history = githubHistoryCursorSchema.safeParse(
      await ctx.loadCursor(GITHUB_HISTORY_RESOURCE),
    ).data;
    const repos = await expandGithubSelections(fresh, selections, ctx, history?.days === 0, budget);
    const failures: GithubSurfaceFailure[] = [];
    const continuations: SyncContinuation[] = [];
    const logContext = {
      integrationId: integration.id,
      installationId: fresh.github_installation_id,
    };
    await githubLogStore.run(logContext, async () => {
      for (const [repo, selectedAt] of repos) {
        const syncCtx = githubSyncContext(ctx, history, selectedAt, selections);
        try {
          const repoTokens = await ensureGithubInstallationAccessToken(fresh, repo);
          logContext.installationId =
            repoTokens.github_installation_id ?? logContext.installationId;
          fresh = await persistUpdatedGithubTokens(ctx, fresh, repoTokens);
          const result = await syncRepo(repoTokens, repo, syncCtx, { mode: 'backfill' }, budget);
          failures.push(...result.failures);
          continuations.push(...result.continuations);
        } catch (err) {
          if (err instanceof Error && continuations.length > 0) {
            throw attachSyncContinuations(err, continuations);
          }
          throw err;
        }
      }
    });
    if (failures.length > 0 || continuations.length > 0) {
      if (failures.length > 0) {
        await ctx.recordAudit('github_backfill_partial', summarizeIntegrationFailures(failures));
      }
      return {
        ...(failures.length > 0 ? { partialFailures: toSyncPartialFailures(failures) } : {}),
        ...(continuations.length > 0 ? { continuations } : {}),
      };
    }
  },

  async incrementalSync({ integration, tokens, selections, ctx, target }) {
    const input = tokens as GithubTokens;
    let fresh = await ensureGithubAccessToken(input, ctx);
    fresh = await persistUpdatedGithubTokens(ctx, input, fresh);
    const budget: GithubRequestBudget = {};
    const history = githubHistoryCursorSchema.safeParse(
      await ctx.loadCursor(GITHUB_HISTORY_RESOURCE),
    ).data;
    const repos = await expandGithubSelections(fresh, selections, ctx, history?.days === 0, budget);
    const failures: GithubSurfaceFailure[] = [];
    const continuations: SyncContinuation[] = [];
    const targetSurface =
      target?.resourceType === 'github.repo' ? githubRepoSurface(target.surface) : undefined;
    const logContext = {
      integrationId: integration.id,
      installationId: fresh.github_installation_id,
    };
    await githubLogStore.run(logContext, async () => {
      for (const [repo, selectedAt] of repos) {
        const syncCtx = githubSyncContext(ctx, history, selectedAt, selections);
        try {
          const legacyCursor = (await ctx.loadCursor(`github.repo:${repo}`)) as RepoCursor;
          const repoTokens = await ensureGithubInstallationAccessToken(fresh, repo);
          logContext.installationId =
            repoTokens.github_installation_id ?? logContext.installationId;
          fresh = await persistUpdatedGithubTokens(ctx, fresh, repoTokens);
          const result = await syncRepo(
            repoTokens,
            repo,
            syncCtx,
            {
              mode: 'incremental',
              legacyCursor,
              ...(targetSurface && { surface: targetSurface }),
            },
            budget,
          );
          failures.push(...result.failures);
          continuations.push(...result.continuations);
        } catch (err) {
          if (err instanceof Error && continuations.length > 0) {
            throw attachSyncContinuations(err, continuations);
          }
          throw err;
        }
      }
    });
    if (failures.length > 0 || continuations.length > 0) {
      if (failures.length > 0) {
        await ctx.recordAudit('github_incremental_partial', summarizeIntegrationFailures(failures));
      }
      return {
        ...(failures.length > 0 ? { partialFailures: toSyncPartialFailures(failures) } : {}),
        ...(continuations.length > 0 ? { continuations } : {}),
      };
    }
  },

  // eslint-disable-next-line @typescript-eslint/require-await
  async handleWebhook({ integration, payload }) {
    const events = githubWebhookEvents(payload);
    const record = recordValue(payload);
    const repo = record ? repoFromWebhookPayload(record) : null;
    const surface = record ? githubWebhookSurface(record) : undefined;
    return {
      events,
      syncTasks: repo
        ? [
            {
              integrationId: integration.id,
              teamId: integration.teamId,
              triggeredBy: 'webhook' as const,
              resourceType: 'github.repo',
              externalId: repo,
              ...(surface ? { surface } : {}),
              reason: 'github_repo_webhook',
            },
          ]
        : [],
    };
  },
};

function toSyncPartialFailures(failures: GithubSurfaceFailure[]): SyncPartialFailure[] {
  return failures.map((failure) => ({
    resource: failure.repo,
    surface: failure.surface,
    area: failure.area,
    error: summarizeGithubFailure(failure.error),
  }));
}

function summarizeIntegrationFailures(
  failures: GithubSurfaceFailure[],
): Record<string, string | number> {
  return {
    failure_count: failures.length,
    repo_count: new Set(failures.map((f) => f.repo)).size,
    summary: failures
      .map((f) => `${f.repo}:${f.surface}:${f.area} (${summarizeGithubFailure(f.error)})`)
      .join('; ')
      .slice(0, 400),
  };
}

/** A closing relationship comes from GitHub's graph, never from the PR description. */
export async function githubClosingIssueKeys(
  raw: Record<string, unknown>,
  repo: string,
  number: number,
): Promise<string[]> {
  const parts = repo.split('/');
  if (parts.length !== 2 || !parts.every(Boolean)) throw new Error('Invalid GitHub repository');
  const tokens = await ensureGithubInstallationAccessToken(raw as unknown as GithubTokens, repo);
  const token = tokens.github_installation_access_token;
  if (!token) throw new Error('GitHub installation token is unavailable');
  const keys = new Set<string>();
  const seenCursors = new Set<string>();
  let after: string | null = null;
  do {
    const response = await fetch('https://api.github.com/graphql', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({
        query:
          'query($owner:String!,$name:String!,$number:Int!,$after:String){repository(owner:$owner,name:$name){pullRequest(number:$number){closingIssuesReferences(first:100,after:$after){nodes{databaseId} pageInfo{hasNextPage endCursor}}}}}',
        variables: { owner: parts[0], name: parts[1], number, after },
      }),
    });
    if (!response.ok) throw new Error('GitHub closing issue lookup failed');
    const result = z
      .object({
        errors: z.array(z.unknown()).max(0).optional(),
        data: z.object({
          repository: z.object({
            pullRequest: z.object({
              closingIssuesReferences: z.object({
                nodes: z.array(z.object({ databaseId: z.number().int().positive() })),
                pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
              }),
            }),
          }),
        }),
      })
      .safeParse(await response.json());
    if (!result.success) throw new Error('GitHub closing issue references incomplete');
    const refs = result.data.data.repository.pullRequest.closingIssuesReferences;
    for (const node of refs.nodes) keys.add('issue:' + String(node.databaseId));
    if (!refs.pageInfo.hasNextPage) break;
    after = refs.pageInfo.endCursor;
    if (!after || seenCursors.has(after))
      throw new Error('GitHub closing issue references incomplete');
    seenCursors.add(after);
  } while (after);
  return [...keys];
}
