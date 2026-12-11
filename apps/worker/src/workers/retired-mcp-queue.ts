import { queue } from '@timeline/shared';
import { Worker } from 'bullmq';

// Acknowledge ticks from older deployments without opening a database or remote connection.
export function startRetiredMcpQueueDrain() {
  return new Worker(queue.QUEUE_NAMES.mcpHealth, () => Promise.resolve(), {
    connection: queue.getQueueRedisConnection(),
  });
}
