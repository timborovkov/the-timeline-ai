import type { queue } from '@timeline/shared';

/**
 * Durable record of sources whose latest embed job into a rebuild collection
 * has not succeeded. A job marks its source before it writes and unmarks it on
 * success, so a failure cannot go unrecorded: BullMQ drops failed jobs after a
 * day, and a rebuild can run longer. A lost failure could leave an outdated
 * point under the right id and audience, which no point count sees. The
 * reindex cutover gate reads this set once no rebuild job is still queued.
 */

/** The Redis set commands this record uses. */
export interface RebuildMarkerStore {
  sadd(key: string, member: string): Promise<unknown>;
  srem(key: string, member: string): Promise<unknown>;
  scard(key: string): Promise<number>;
  srandmember(key: string, count: number): Promise<string[]>;
  sscan(
    key: string,
    cursor: string,
    countToken: 'COUNT',
    count: number,
  ): Promise<[cursor: string, members: string[]]>;
}

function rebuildMarkerKey(collection: string, teamId: string): string {
  return `timeline:embed-rebuild-incomplete:${collection}:${teamId}`;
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
function rebuildMarkerMember(data: queue.EmbedJobData): string {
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

export async function markRebuildIncomplete(
  store: RebuildMarkerStore,
  collection: string,
  data: queue.EmbedJobData,
): Promise<void> {
  await store.sadd(rebuildMarkerKey(collection, data.teamId), rebuildMarkerMember(data));
}

export async function markRebuildComplete(
  store: RebuildMarkerStore,
  collection: string,
  data: queue.EmbedJobData,
): Promise<void> {
  await store.srem(rebuildMarkerKey(collection, data.teamId), rebuildMarkerMember(data));
}

/** Incomplete sources for the gate: the count and a few examples to report. */
export async function incompleteRebuilds(
  store: RebuildMarkerStore,
  collection: string,
  teamId: string,
): Promise<{ count: number; examples: string[] }> {
  const key = rebuildMarkerKey(collection, teamId);
  const count = await store.scard(key);
  return { count, examples: count > 0 ? await store.srandmember(key, 5) : [] };
}

/** Every incomplete source, as the job data that identifies it. */
export async function* incompleteRebuildSources(
  store: RebuildMarkerStore,
  collection: string,
  teamId: string,
): AsyncGenerator<queue.EmbedJobData> {
  const key = rebuildMarkerKey(collection, teamId);
  let cursor = '0';
  do {
    const [next, members] = await store.sscan(key, cursor, 'COUNT', 500);
    for (const member of members) {
      yield Object.fromEntries(
        JSON.parse(member) as [string, unknown][],
      ) as unknown as queue.EmbedJobData;
    }
    cursor = next;
  } while (cursor !== '0');
}

/**
 * Runs one rebuild job's work between its markers. The mark is written first;
 * if it cannot be, the job is deferred instead, so it stays queued (which the
 * gate also counts) until a mark exists. A job that hands its source to a
 * follow-up job (a continuation or restart), or that will run again before
 * publishing, leaves the mark for a later run to clear; otherwise clearing could remove a mark the follow-up already set.
 * Clearing is best-effort because a stale mark only holds the gate closed.
 */
export async function trackRebuild<T>(
  store: RebuildMarkerStore,
  collection: string,
  data: queue.EmbedJobData,
  run: (handOff: () => void) => Promise<T>,
  deferUnmarked: () => Promise<T>,
  /** A result that means the job will run again before publishing. */
  isPending: (result: T) => boolean = () => false,
): Promise<T> {
  const marked = await markRebuildIncomplete(store, collection, data).then(
    () => true,
    () => false,
  );
  if (!marked) return deferUnmarked();
  const handOff = { done: false };
  const result = await run(() => {
    handOff.done = true;
  });
  if (!handOff.done && !isPending(result))
    await markRebuildComplete(store, collection, data).catch(() => undefined);
  return result;
}

/**
 * Queues one rebuild job, marking its source first. The source then stays
 * incomplete until a job for it succeeds, whatever stops the worker before its
 * own mark: a workspace guard, a database failure, or a skipped job.
 */
export async function enqueueRebuildJob(
  store: RebuildMarkerStore,
  activeCollection: string | undefined,
  data: queue.EmbedJobData,
  enqueue: (data: queue.EmbedJobData) => Promise<void>,
): Promise<void> {
  const rebuild = rebuildCollection(data, activeCollection);
  if (rebuild) await markRebuildIncomplete(store, rebuild, data);
  await enqueue(data);
}
