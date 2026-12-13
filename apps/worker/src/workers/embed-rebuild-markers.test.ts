import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import {
  incompleteRebuilds,
  markRebuildComplete,
  markRebuildIncomplete,
  rebuildCollection,
  trackRebuild,
  type RebuildMarkerStore,
} from '#src/workers/embed-rebuild-markers.js';

const TEAM = '40000000-0000-4000-8000-000000000001';

function memoryStore(): RebuildMarkerStore {
  const sets = new Map<string, Set<string>>();
  const set = (key: string) => sets.get(key) ?? sets.set(key, new Set()).get(key) ?? new Set();
  return {
    sadd: (key, member) => Promise.resolve(set(key).add(member).size),
    srem: (key, member) => Promise.resolve(set(key).delete(member) ? 1 : 0),
    scard: (key) => Promise.resolve(set(key).size),
    srandmember: (key, count) => Promise.resolve([...set(key)].slice(0, count)),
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
      trackRebuild(store, 'events_v2', data, () => Promise.reject(new Error('qdrant down'))),
    ).rejects.toThrow('qdrant down');
    // No terminal-failure hook ran, yet the gate still sees the source.
    await expect(incompleteRebuilds(store, 'events_v2', TEAM)).resolves.toMatchObject({ count: 1 });

    await expect(trackRebuild(store, 'events_v2', data, () => Promise.resolve('ok'))).resolves.toBe(
      'ok',
    );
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

    await trackRebuild(store, 'events_v2', data, (handOff) => {
      handOff();
      return Promise.resolve();
    });
    // The continuation has not run, so the source is still incomplete.
    await expect(incompleteRebuilds(store, 'events_v2', TEAM)).resolves.toMatchObject({ count: 1 });

    await trackRebuild(
      store,
      'events_v2',
      { ...data, embeddingStartChunk: 16, embeddingSourceHash: 'hash' },
      () => Promise.resolve(),
    );
    await expect(incompleteRebuilds(store, 'events_v2', TEAM)).resolves.toMatchObject({ count: 0 });
  });

  it('does not run a rebuild job whose mark cannot be written', async () => {
    const store = { ...memoryStore(), sadd: () => Promise.reject(new Error('redis down')) };
    let ran = false;
    await expect(
      trackRebuild(
        store,
        'events_v2',
        { scope: 'raw_event', teamId: TEAM, rawEventId: 'raw-1', targetCollection: 'events_v2' },
        () => {
          ran = true;
          return Promise.resolve();
        },
      ),
    ).rejects.toThrow('redis down');
    expect(ran).toBe(false);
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
