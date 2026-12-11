import { AsyncLocalStorage } from 'node:async_hooks';

import { getEnv } from '#src/env.js';
import { externalFetch } from '#src/http/external-fetch.js';
import {
  observeRequestCapacity,
  pauseRequests,
  requestBudgetIdentity,
  retryAtFromHeaders,
} from '#src/http/request-budget.js';
import { reserveProviderRequest } from '#src/integrations/request-budget.js';
import { ProviderRateLimitError, type NativeProviderId } from '#src/integrations/types.js';
import { childLogger } from '#src/logger.js';

export interface ProviderRequestContext {
  provider: NativeProviderId;
  externalAccountId?: string;
  appKey?: string;
  purpose: 'setup' | 'backfill' | 'webhook' | 'recovery' | 'resync' | 'chat' | 'health';
}

const context = new AsyncLocalStorage<ProviderRequestContext>();
const log = childLogger('integrations:requests');

export function currentProviderRequestContext(): ProviderRequestContext | undefined {
  return context.getStore();
}

export function withProviderRequestContext<T>(value: ProviderRequestContext, run: () => T): T {
  return context.run(value, run);
}

/**
 * How a provider reports and spends rate limits. Each provider declares its own
 * policy next to its client; the default reads `x-ratelimit-remaining/reset`.
 */
interface CapacityHeaders {
  remaining: string;
  reset: string;
  /** `false` pauses at exhaustion without tracking the value as spendable capacity. */
  observe?: boolean;
}

export interface ProviderRateLimitPolicy {
  /** Remaining/reset header pairs reported on every response. */
  capacityHeaders?: readonly CapacityHeaders[];
  /** Capacity left in reserve: the budget pauses once remaining reaches it. */
  reservedCapacity?: number;
  /** Callers classify limited responses themselves; the budget still pauses. */
  returnLimitedResponses?: boolean;
  /** Detects a rate limit reported inside a successful response body. */
  limitedSuccessBody?: (body: string) => boolean;
  /** API operation for per-operation budgets; undefined marks non-API requests such as downloads. */
  operation?: (url: URL) => string | undefined;
  /** Operations limited to one request per minute per identity. */
  pacedOperations?: ReadonlySet<string>;
}

const DEFAULT_CAPACITY_HEADERS: readonly CapacityHeaders[] = [
  { remaining: 'x-ratelimit-remaining', reset: 'x-ratelimit-reset' },
];

export const RATE_LIMIT_BODY =
  /rate.?limit|ratelimited|quota.?exceeded|RESOURCE_EXHAUSTED|COMPLEXITY_BUDGET_EXHAUSTED/i;

export function providerResponseLimit(
  provider: NativeProviderId,
  response: Response,
  body: string,
  policy: ProviderRateLimitPolicy = {},
): ProviderRateLimitError | null {
  if (
    response.status !== 429 &&
    !(response.status === 403 && RATE_LIMIT_BODY.test(body)) &&
    !(response.ok && policy.limitedSuccessBody?.(body))
  )
    return null;
  const retryAt = retryAtFromHeaders(response.headers);
  const account = context.getStore()?.externalAccountId;
  return new ProviderRateLimitError({
    provider,
    retryAt,
    retryAfterSeconds: Math.max(1, Math.ceil((retryAt.getTime() - Date.now()) / 1000)),
    scope: 'requests',
    reason: 'provider_quota_exhausted',
    ...(account ? { externalAccountId: account } : {}),
  });
}

/** Provider-specific wrappers preserve the existing SSRF/timeout transport. */
export function providerFetch(
  provider: NativeProviderId,
  policy: ProviderRateLimitPolicy = {},
): typeof externalFetch {
  const reserve = policy.reservedCapacity ?? 0;
  const once: typeof externalFetch = async (url, init, options) => {
    const started = Date.now();
    let status: number | undefined;
    let remaining: string | null = null;
    const current: ProviderRequestContext = context.getStore() ?? { provider, purpose: 'setup' };
    const identity =
      current.externalAccountId ?? new Headers(init?.headers).get('authorization') ?? 'setup-app';
    const method = policy.operation?.(new URL(url));
    const paced = method !== undefined && policy.pacedOperations?.has(method) === true;
    const enabled =
      Boolean(getEnv().REDIS_URL) &&
      getEnv().INTEGRATION_REQUEST_GOVERNOR_PROVIDERS.split(',').includes(provider);
    const key = identity
      ? requestBudgetIdentity(
          provider,
          `${current.appKey ?? provider}:${identity}:${method ?? 'api'}`,
        )
      : undefined;
    const release =
      enabled && key
        ? await reserveProviderRequest(provider, key, paced ? 60_000 : 0, current.externalAccountId)
        : undefined;
    try {
      const response = await externalFetch(url, init, options);
      status = response.status;
      remaining = response.headers.get('x-ratelimit-remaining');
      // Inspect only errors and Linear GraphQL, never duplicate downloaded file bodies.
      if (
        status === 429 ||
        status === 403 ||
        (policy.limitedSuccessBody && (!policy.operation || method !== undefined))
      ) {
        const error = providerResponseLimit(
          provider,
          response,
          await response.clone().text(),
          policy,
        );
        if (error) {
          if (enabled && key) await pauseRequests(key, error.retryAt);
          if (!policy.returnLimitedResponses) throw error;
        }
      }
      if (enabled && key) {
        for (const header of policy.capacityHeaders ?? DEFAULT_CAPACITY_HEADERS) {
          const value = response.headers.get(header.remaining);
          const reset = response.headers.get(header.reset);
          if (value !== null && reset && header.observe !== false) {
            const resetMs = Number(reset) > 1e12 ? Number(reset) : Number(reset) * 1000;
            await observeRequestCapacity(key, Number(value) - reserve, new Date(resetMs));
          }
          if (value === null || !Number.isFinite(Number(value)) || Number(value) > reserve)
            continue;
          const headers = new Headers(response.headers);
          if (reset)
            headers.set(
              'x-ratelimit-reset',
              String(Number(reset) > 1e12 ? Number(reset) / 1000 : Number(reset)),
            );
          await pauseRequests(key, retryAtFromHeaders(headers));
        }
      }
      return response;
    } finally {
      await release?.().catch(() => {
        log.warn({ provider }, 'request lease release failed');
      });
      log.info(
        {
          provider,
          purpose: context.getStore()?.purpose ?? 'setup',
          status,
          remaining:
            remaining !== null && Number.isFinite(Number(remaining)) ? Number(remaining) : null,
          accountKey: key,
          operation: method ?? init?.method ?? 'GET',
          durationMs: Date.now() - started,
        },
        'provider request',
      );
    }
  };
  return async (url, init, options) => {
    const read = ['GET', 'HEAD'].includes(init?.method?.toUpperCase() ?? 'GET');
    const retries = read ? Math.max(0, options?.retries ?? 0) : 0;
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await once(url, init, { ...options, retries: 0 });
        if (attempt < retries && [502, 503, 504].includes(response.status)) continue;
        return response;
      } catch (error) {
        if (
          attempt >= retries ||
          !(error instanceof Error) ||
          !('code' in error) ||
          (error.code !== 'timeout' && error.code !== 'network_failure')
        )
          throw error;
      }
    }
  };
}

export function providerRecoveryEnabled(provider: NativeProviderId): boolean {
  return getEnv().INTEGRATION_RECOVERY_PROVIDERS.split(',').includes(provider);
}

export function withProviderAccount<T>(account: string | undefined, run: () => T): T {
  const current = context.getStore();
  return current && account ? context.run({ ...current, externalAccountId: account }, run) : run();
}
