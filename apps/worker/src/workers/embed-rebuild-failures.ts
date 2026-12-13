import type { queue } from '@timeline/shared';

/**
 * Durable record of sources whose latest embed job into a rebuild collection
 * failed for good. BullMQ drops failed jobs after a day, but a rebuild can run
 * longer; a lost failure could leave an outdated point under the right id and
 * audience, which no point count sees. The reindex cutover gate reads this
 * set. A later success for the same source removes it.
 */

/** The Redis set commands this record uses. */
export interface RebuildFailureStore {
  sadd(key: string, member: string): Promise<unknown>;
  srem(key: string, member: string): Promise<unknown>;
  scard(key: string): Promise<number>;
  srandmember(key: string, count: number): Promise<string[]>;
}

function rebuildFailureKey(collection: string, teamId: string): string {
  return `timeline:embed-rebuild-failed:${collection}:${teamId}`;
}

// Continuation and restart bookkeeping changes between jobs for one source;
// what identifies the source is everything else.
const PROGRESS_FIELDS = new Set([
  'targetCollection',
  'embeddingStartChunk',
  'embeddingSourceHash',
  'embeddingChunkingVersion',
  'embeddingAudience',
  'embeddingModel',
]);

/** Stable member for the source a job embeds, independent of its progress. */
function rebuildFailureMember(data: queue.EmbedJobData): string {
  const identity = Object.entries(data)
    .filter(([key, value]) => !PROGRESS_FIELDS.has(key) && value !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(identity);
}

/** Rebuild collection a job writes, or null when it writes the active one. */
export function rebuildCollection(
  data: queue.EmbedJobData,
  activeCollection: string | undefined,
): string | null {
  const target = 'targetCollection' in data ? data.targetCollection : undefined;
  return target && target !== activeCollection ? target : null;
}

export async function recordRebuildFailure(
  store: RebuildFailureStore,
  collection: string,
  data: queue.EmbedJobData,
): Promise<void> {
  await store.sadd(rebuildFailureKey(collection, data.teamId), rebuildFailureMember(data));
}

export async function clearRebuildFailure(
  store: RebuildFailureStore,
  collection: string,
  data: queue.EmbedJobData,
): Promise<void> {
  await store.srem(rebuildFailureKey(collection, data.teamId), rebuildFailureMember(data));
}

/** Failed sources for the gate: the count and a few examples to report. */
export async function rebuildFailures(
  store: RebuildFailureStore,
  collection: string,
  teamId: string,
): Promise<{ count: number; examples: string[] }> {
  const key = rebuildFailureKey(collection, teamId);
  const count = await store.scard(key);
  return { count, examples: count > 0 ? await store.srandmember(key, 5) : [] };
}
