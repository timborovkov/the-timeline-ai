import { createHash, randomUUID } from 'node:crypto';

import { getEnv } from '#src/env.js';
import { childLogger } from '#src/logger.js';
import { getRedisConnection } from '#src/redis/connection.js';

const log = childLogger('integrations:requests');

const RESERVE = `
local now = tonumber(ARGV[1])
local pause = tonumber(redis.call('GET', KEYS[1]) or '0')
if pause > now then return pause end
local next = tonumber(redis.call('GET', KEYS[4]) or '0')
if next > now then return next end
redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', now)
if redis.call('ZCARD', KEYS[2]) >= 4 then return now + 1000 end
local capacity = tonumber(redis.call('GET', KEYS[5]) or '-1')
if capacity == 0 then return tonumber(redis.call('GET', KEYS[6]) or now + 60000) end
if capacity > 0 then redis.call('DECR', KEYS[5]) end
redis.call('ZADD', KEYS[2], now + 120000, ARGV[2])
redis.call('PEXPIRE', KEYS[2], 120000)
if tonumber(ARGV[3]) > 0 then redis.call('SET', KEYS[4], now + tonumber(ARGV[3]), 'PX', ARGV[3]) end
redis.call('INCR', KEYS[3])
redis.call('EXPIRE', KEYS[3], 172800)
return 0
`;
const PAUSE = `
local previous = tonumber(redis.call('GET', KEYS[1]) or '0')
if tonumber(ARGV[1]) > previous then
  redis.call('SET', KEYS[1], ARGV[1], 'PXAT', ARGV[1])
end
return 1
`;

/** Thrown when the shared budget for a key is paused or saturated; `retryAt` is the earliest retry. */
export class RequestBudgetPausedError extends Error {
  readonly retryAt: Date;
  constructor(scope: string, retryAt: Date) {
    super(`${scope} request budget paused`);
    this.name = 'RequestBudgetPausedError';
    this.retryAt = retryAt;
  }
}

/** Budget keys hash the identity, which is often an access token. */
export function requestBudgetIdentity(scope: string, identity: string): string {
  return `provider-request:${scope}:${createHash('sha256').update(identity).digest('hex')}`;
}

/**
 * Reserves one in-flight slot for `key` across processes. Returns the release
 * callback, or throws `RequestBudgetPausedError` while the key is paused, out of
 * observed capacity, saturated, or inside its pacing interval.
 */
export async function reserveRequest(
  scope: string,
  key: string,
  intervalMs = 0,
): Promise<() => Promise<void>> {
  const token = randomUUID();
  const now = Date.now();
  const retry = Number(
    await getRedisConnection().eval(
      RESERVE,
      6,
      `${key}:pause`,
      `${key}:active`,
      `${key}:usage:${new Date(now).toISOString().slice(0, 10)}`,
      `${key}:next`,
      `${key}:remaining`,
      `${key}:reset`,
      now,
      token,
      intervalMs,
    ),
  );
  if (retry > now) throw new RequestBudgetPausedError(scope, new Date(retry));
  return async () => {
    await getRedisConnection().zrem(`${key}:active`, token);
  };
}

export async function pauseRequests(key: string, retryAt: Date): Promise<void> {
  await getRedisConnection().eval(PAUSE, 1, `${key}:pause`, retryAt.getTime());
}

/** Conservative observations: out-of-order responses can only reduce a live allowance. */
export async function observeRequestCapacity(
  key: string,
  remaining: number,
  resetAt: Date,
): Promise<void> {
  if (
    !Number.isFinite(remaining) ||
    !Number.isFinite(resetAt.getTime()) ||
    resetAt.getTime() <= Date.now()
  )
    return;
  await getRedisConnection().eval(
    `
local reset = tonumber(redis.call('GET', KEYS[2]) or '0')
local observed = math.max(0, tonumber(ARGV[1]) - redis.call('ZCARD', KEYS[3]))
local previous = tonumber(redis.call('GET', KEYS[1]) or '-1')
if reset > 0 and previous >= 0 then observed = math.min(previous, observed) end
local untilTime = math.max(reset, tonumber(ARGV[2]))
redis.call('SET', KEYS[1], observed, 'PXAT', untilTime)
redis.call('SET', KEYS[2], untilTime, 'PXAT', untilTime)
return 1
`,
    3,
    `${key}:remaining`,
    `${key}:reset`,
    `${key}:active`,
    Math.floor(remaining),
    resetAt.getTime(),
  );
}

/**
 * Runs one request under a shared budget when Redis is configured. An error
 * carrying `retryAt` pauses the budget until then.
 */
export async function withRequestBudget<T>(
  input: { scope: string; identity: string; operation: string },
  run: () => Promise<T>,
): Promise<T> {
  const key = requestBudgetIdentity(input.scope, input.identity);
  const enabled = Boolean(getEnv().REDIS_URL);
  const release = enabled ? await reserveRequest(input.scope, key) : undefined;
  const started = Date.now();
  let outcome = 'ok';
  try {
    return await run();
  } catch (error) {
    outcome = 'failed';
    if (enabled && error instanceof Error && 'retryAt' in error && error.retryAt instanceof Date)
      await pauseRequests(key, error.retryAt);
    throw error;
  } finally {
    await release?.().catch(() => {
      log.warn({ provider: input.scope }, 'request lease release failed');
    });
    log.info(
      {
        provider: input.scope,
        operation: input.operation,
        accountKey: key,
        outcome,
        durationMs: Date.now() - started,
      },
      'provider request',
    );
  }
}

/**
 * Earliest retry time from `Retry-After` (seconds or HTTP date) or the reset
 * headers providers use. Never retries early; with no hint, waits a minute.
 */
export function retryAtFromHeaders(headers: Headers, now = Date.now()): Date {
  const value = headers.get('retry-after');
  const seconds = value === null ? NaN : Number(value);
  const date = value === null ? NaN : Date.parse(value);
  const reset = Math.max(
    0,
    ...[
      'x-ratelimit-reset',
      'x-ratelimit-requests-reset',
      'x-ratelimit-complexity-reset',
      'x-sentry-rate-limit-reset',
    ].map((name) => {
      const value = Number(headers.get(name));
      return Number.isFinite(value) ? (value > 1e12 ? value : value * 1000) : 0;
    }),
  );
  const retryAfter =
    Number.isFinite(seconds) && seconds >= 0
      ? now + seconds * 1000
      : Number.isFinite(date)
        ? date
        : 0;
  return new Date(
    Math.max(now + 1000, retryAfter, reset, retryAfter || reset > now ? 0 : now + 60_000),
  );
}
