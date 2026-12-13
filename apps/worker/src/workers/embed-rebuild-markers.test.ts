import { PGlite } from '@electric-sql/pglite';
import { type Db } from '@timeline/db';
import { integrations, type queue } from '@timeline/shared';
import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { type Job } from 'bullmq';
import { describe, it } from 'bun:test';
import { drizzle } from 'drizzle-orm/pglite';

import { guardWorkerProcessor } from '#src/job-runner.js';
import { rebuildJobStatus } from '#src/scripts/reembed-pages.js';
import { applyDbMigrations } from '#src/test/pglite.js';
import {
  enqueueRebuildJob,
  incompleteRebuilds,
  markRebuildComplete,
  markRebuildIncomplete,
  rebuildCollection,
  trackRebuild,
  type RebuildMarkerStore,
} from '#src/workers/embed-rebuild-markers.js';

const TEAM = '40000000-0000-4000-8000-000000000001';
const neverDeferred = () => Promise.reject(new Error('unexpected deferral'));

function memoryStore(): RebuildMarkerStore {
  const sets = new Map<string, Set<string>>();
  const set = (key: string) => sets.get(key) ?? sets.set(key, new Set()).get(key) ?? new Set();
  return {
    sadd: (key, member) => Promise.resolve(set(key).add(member).size),
    srem: (key, member) => Promise.resolve(set(key).delete(member) ? 1 : 0),
    scard: (key) => Promise.resolve(set(key).size),
    srandmember: (key, count) => Promise.resolve([...set(key)].slice(0, count)),
    sscan: (key) => Promise.resolve(['0', [...set(key)]]),
  };
}

describe('embed rebuild markers', () => {
  it('keeps a source incomplete until a later job for it succeeds, whatever its progress', async () => {
    const store = memoryStore();
    const first = {
      scope: 'calendar_event' as const,
      teamId: TEAM,
      calendarEventId: 'cal-1',
      targetCollection: 'events_v2',
    };
    // A continuation of the same source failed for good.
    await markRebuildIncomplete(store, 'events_v2', {
      ...first,
      embeddingStartChunk: 32,
      embeddingSourceHash: 'hash',
      embeddingModel: 'model',
    });
    await markRebuildIncomplete(store, 'events_v2', {
      ...first,
      calendarEventId: 'cal-2',
    });

    await expect(incompleteRebuilds(store, 'events_v2', TEAM)).resolves.toMatchObject({ count: 2 });
    await expect(incompleteRebuilds(store, 'events_v3', TEAM)).resolves.toEqual({
      count: 0,
      examples: [],
    });
    await expect(incompleteRebuilds(store, 'events_v2', 'other-team')).resolves.toMatchObject({
      count: 0,
    });

    // The rerun's restart job for cal-1 succeeds.
    await markRebuildComplete(store, 'events_v2', first);
    const left = await incompleteRebuilds(store, 'events_v2', TEAM);
    expect(left.count).toBe(1);
    expect(left.examples[0]).toContain('cal-2');
  });

  it('leaves a source incomplete when its job fails and clears it when the job succeeds', async () => {
    const store = memoryStore();
    const data = {
      scope: 'calendar_event' as const,
      teamId: TEAM,
      calendarEventId: 'cal-1',
      targetCollection: 'events_v2',
    };

    await expect(
      trackRebuild(
        store,
        'events_v2',
        data,
        () => Promise.reject(new Error('qdrant down')),
        neverDeferred,
      ),
    ).rejects.toThrow('qdrant down');
    // No terminal-failure hook ran, yet the gate still sees the source.
    await expect(incompleteRebuilds(store, 'events_v2', TEAM)).resolves.toMatchObject({ count: 1 });

    await expect(
      trackRebuild(store, 'events_v2', data, () => Promise.resolve('ok'), neverDeferred),
    ).resolves.toBe('ok');
    await expect(incompleteRebuilds(store, 'events_v2', TEAM)).resolves.toMatchObject({ count: 0 });
  });

  it('leaves the mark for the follow-up job when a batch hands its source on', async () => {
    const store = memoryStore();
    const data = {
      scope: 'calendar_event' as const,
      teamId: TEAM,
      calendarEventId: 'cal-1',
      targetCollection: 'events_v2',
    };

    await trackRebuild(
      store,
      'events_v2',
      data,
      (handOff) => {
        handOff();
        return Promise.resolve();
      },
      neverDeferred,
    );
    // The continuation has not run, so the source is still incomplete.
    await expect(incompleteRebuilds(store, 'events_v2', TEAM)).resolves.toMatchObject({ count: 1 });

    await trackRebuild(
      store,
      'events_v2',
      { ...data, embeddingStartChunk: 16, embeddingSourceHash: 'hash' },
      () => Promise.resolve(),
      neverDeferred,
    );
    await expect(incompleteRebuilds(store, 'events_v2', TEAM)).resolves.toMatchObject({ count: 0 });
  });

  it('keeps the mark while a rate-limited rebuild job waits to run again', async () => {
    const store = memoryStore();
    const data = {
      scope: 'raw_event' as const,
      teamId: TEAM,
      rawEventId: 'raw-1',
      targetCollection: 'events_v2',
    };
    const delayed = { delayed: true, retryAfterMs: 1000 };
    await trackRebuild(
      store,
      'events_v2',
      data,
      () => Promise.resolve(delayed),
      neverDeferred,
      (result) => result === delayed,
    );
    // If the retry is later skipped before it can mark, the gate still sees it.
    await expect(incompleteRebuilds(store, 'events_v2', TEAM)).resolves.toMatchObject({ count: 1 });
  });

  it('keeps the gate closed when a rate-limited rebuild job is later skipped by the workspace guard', async () => {
    const pg = new PGlite();
    try {
      await applyDbMigrations(pg);
      await pg.exec(`INSERT INTO teams (id, slug, name) VALUES ('${TEAM}', 'rebuild', 'Rebuild')`);
      const db = drizzle(pg) as unknown as Db;
      const store = memoryStore();
      const data = {
        scope: 'raw_event' as const,
        teamId: TEAM,
        rawEventId: 'raw-1',
        targetCollection: 'events_v2',
      };
      // The worker's rebuild path behind the job runner's workspace guard.
      const embed = vi.fn(() => Promise.resolve({ delayed: true as const, retryAfterMs: 1000 }));
      const worker = guardWorkerProcessor(db, (job: Job<typeof data>) =>
        trackRebuild(
          store,
          'events_v2',
          job.data,
          () => embed(),
          neverDeferred,
          integrations.isDelayedIngestResult,
        ),
      );
      const job = { data } as Job<typeof data>;
      const drained = { getJobs: () => Promise.resolve([]) };

      // The integration rate limiter delays the first attempt.
      await expect(worker(job)).resolves.toMatchObject({ delayed: true });
      // The workspace is then disabled; its retry ends before the processor.
      await pg.exec(`UPDATE teams SET disabled_at = now() WHERE id = '${TEAM}'`);
      await expect(worker(job)).resolves.toEqual({ skipped: true, reason: 'workspace_inactive' });
      expect(embed).toHaveBeenCalledTimes(1);

      // The queue has drained and nothing republished the source.
      await expect(rebuildJobStatus(drained, store, TEAM, 'events_v2')).resolves.toMatchObject({
        unfinished: 0,
        incomplete: 1,
        passes: false,
      });
    } finally {
      await pg.close();
    }
  });

  it('keeps the gate closed when a rebuild job cannot write its mark', async () => {
    const store = memoryStore();
    const redisUp = { value: false };
    const unreliable: RebuildMarkerStore = {
      ...store,
      sadd: (key, member) =>
        redisUp.value ? store.sadd(key, member) : Promise.reject(new Error('redis down')),
    };
    const data = {
      scope: 'calendar_event' as const,
      teamId: TEAM,
      calendarEventId: 'cal-1',
      targetCollection: 'events_v2',
    };
    // The queue as the gate reads it; an earlier rebuild already left a point
    // for cal-1 in events_v2, so only these two signals can hold the gate.
    let state: 'active' | 'delayed' | 'failed' = 'active';
    const queue = {
      getJobs: (types: string[]) => Promise.resolve(types.includes(state) ? [{ data }] : []),
    };
    const gateOpen = async () => (await rebuildJobStatus(queue, store, TEAM, 'events_v2')).passes;
    const failingRun = () => Promise.reject(new Error('embedding provider down'));
    const defer = () => {
      state = 'delayed';
      return Promise.resolve('deferred');
    };

    // Redis rejects the mark: the job is deferred, not failed, and does no work.
    await expect(trackRebuild(unreliable, 'events_v2', data, failingRun, defer)).resolves.toBe(
      'deferred',
    );
    expect(state).toBe('delayed');
    expect(await gateOpen()).toBe(false);

    // Redis recovers; the retry marks, then fails for good and leaves the queue.
    redisUp.value = true;
    state = 'active';
    await expect(trackRebuild(unreliable, 'events_v2', data, failingRun, defer)).rejects.toThrow(
      'embedding provider down',
    );
    state = 'failed';
    expect(await gateOpen()).toBe(false);
  });

  it('keeps the gate closed for a queued rebuild job that never runs', async () => {
    const store = memoryStore();
    const queued: queue.EmbedJobData[] = [];
    const data = {
      scope: 'calendar_event' as const,
      teamId: TEAM,
      calendarEventId: 'cal-1',
      targetCollection: 'events_v2',
    };
    await enqueueRebuildJob(store, 'events', data, (job) => {
      queued.push(job);
      return Promise.resolve();
    });
    expect(queued).toEqual([data]);

    // The workspace guard skips the job before the embed processor runs, and
    // BullMQ records a success. An earlier rebuild's point for cal-1 still
    // satisfies the gate's source-ID and audience checks, so this check is
    // the one that must hold it closed.
    const drained = { getJobs: () => Promise.resolve([]) };
    await expect(rebuildJobStatus(drained, store, TEAM, 'events_v2')).resolves.toMatchObject({
      unfinished: 0,
      incomplete: 1,
      passes: false,
    });

    // A later job for the source succeeds and the gate opens.
    await trackRebuild(store, 'events_v2', data, () => Promise.resolve(), neverDeferred);
    await expect(rebuildJobStatus(drained, store, TEAM, 'events_v2')).resolves.toMatchObject({
      passes: true,
    });
  });

  it('does not queue a rebuild job whose source cannot be marked', async () => {
    const store = { ...memoryStore(), sadd: () => Promise.reject(new Error('redis down')) };
    const enqueue = vi.fn(() => Promise.resolve());
    await expect(
      enqueueRebuildJob(
        store,
        'events',
        { scope: 'raw_event', teamId: TEAM, rawEventId: 'raw-1', targetCollection: 'events_v2' },
        enqueue,
      ),
    ).rejects.toThrow('redis down');
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('does not mark jobs that write the active collection', async () => {
    const store = memoryStore();
    await enqueueRebuildJob(
      store,
      'events',
      { scope: 'raw_event', teamId: TEAM, rawEventId: 'raw-1', targetCollection: 'events' },
      () => Promise.resolve(),
    );
    await expect(incompleteRebuilds(store, 'events', TEAM)).resolves.toMatchObject({ count: 0 });
  });

  it('treats only a non-active target as a rebuild collection', () => {
    const data = { scope: 'raw_event' as const, teamId: TEAM, rawEventId: 'raw-1' };
    expect(rebuildCollection(data, 'events')).toBeNull();
    expect(rebuildCollection({ ...data, targetCollection: 'events' }, 'events')).toBeNull();
    expect(rebuildCollection({ ...data, targetCollection: 'events_v2' }, 'events')).toBe(
      'events_v2',
    );
  });
});
