import { getEnv } from '#src/env.js';
import { childLogger } from '#src/logger.js';
import { getRedisConnection } from '#src/redis/connection.js';

const log = childLogger('cache');

export const APP_CACHE_VERSION =
  process.env.RAILWAY_GIT_COMMIT_SHA ?? process.env.VERCEL_GIT_COMMIT_SHA ?? 'dev';

export function cacheKey(parts: (string | number | boolean | null | undefined)[]): string {
  return [
    'timeline',
    APP_CACHE_VERSION,
    ...parts.map((part) => encodeURIComponent(String(part ?? 'null'))),
  ].join(':');
}

export async function cachedJson<T>(
  key: string,
  ttlSeconds: number,
  load: () => Promise<T>,
): Promise<T> {
  const env = getEnv();
  if (!env.REDIS_URL) return load();
  let redis: ReturnType<typeof getRedisConnection> | null = null;
  try {
    redis = getRedisConnection();
    const hit = await redis.get(key);
    if (hit) {
      try {
        return JSON.parse(hit) as T;
      } catch (err) {
        log.warn({ err: (err as Error).message, key }, 'cache_parse_failed');
      }
    }
  } catch (err) {
    log.warn({ err: (err as Error).message, key }, 'cache_read_failed');
  }

  const value = await load();

  if (redis) {
    try {
      await redis.set(key, JSON.stringify(value), 'EX', ttlSeconds);
    } catch (err) {
      log.warn({ err: (err as Error).message, key }, 'cache_write_failed');
    }
  }
  return value;
}

export async function deleteCacheKey(key: string): Promise<void> {
  const env = getEnv();
  if (!env.REDIS_URL) return;
  try {
    const redis = getRedisConnection();
    await redis.del(key);
  } catch (err) {
    log.warn({ err: (err as Error).message, key }, 'cache_delete_failed');
  }
}

/**
 * Current value of a generation counter that cache keys can embed, so one
 * bump invalidates every key built from it (for example every viewer's copy
 * of a team-wide read). `null` means Redis is unavailable: callers must then
 * bypass the cache rather than serve an entry they cannot invalidate.
 */
export async function readCacheGeneration(key: string): Promise<string | null> {
  const env = getEnv();
  if (!env.REDIS_URL) return null;
  try {
    const redis = getRedisConnection();
    return (await redis.get(key)) ?? '0';
  } catch (err) {
    log.warn({ err: (err as Error).message, key }, 'cache_generation_read_failed');
    return null;
  }
}

export async function bumpCacheGeneration(key: string): Promise<void> {
  const env = getEnv();
  if (!env.REDIS_URL) return;
  try {
    const redis = getRedisConnection();
    await redis.incr(key);
  } catch (err) {
    log.warn({ err: (err as Error).message, key }, 'cache_generation_bump_failed');
  }
}
