import { closeRedisConnection, getRedisConnection } from '#src/redis/connection.js';

/** BullMQ's connection: unbounded retries so blocking commands survive reconnects. */
export function getQueueRedisConnection() {
  return getRedisConnection('queue');
}

export function closeQueueRedisConnection(): Promise<void> {
  return closeRedisConnection('queue');
}
