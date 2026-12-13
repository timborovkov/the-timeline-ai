import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import {
  clearRebuildFailure,
  rebuildCollection,
  rebuildFailures,
  recordRebuildFailure,
  type RebuildFailureStore,
} from '#src/workers/embed-rebuild-failures.js';

const TEAM = '40000000-0000-4000-8000-000000000001';

function memoryStore(): RebuildFailureStore {
  const sets = new Map<string, Set<string>>();
  const set = (key: string) => sets.get(key) ?? sets.set(key, new Set()).get(key) ?? new Set();
  return {
    sadd: (key, member) => Promise.resolve(set(key).add(member).size),
    srem: (key, member) => Promise.resolve(set(key).delete(member) ? 1 : 0),
    scard: (key) => Promise.resolve(set(key).size),
    srandmember: (key, count) => Promise.resolve([...set(key)].slice(0, count)),
  };
}

describe('embed rebuild failures', () => {
  it('keeps a source failed until a later job for it succeeds, whatever its progress', async () => {
    const store = memoryStore();
    const first = {
      scope: 'calendar_event' as const,
      teamId: TEAM,
      calendarEventId: 'cal-1',
      targetCollection: 'events_v2',
    };
    // A continuation of the same source failed for good.
    await recordRebuildFailure(store, 'events_v2', {
      ...first,
      embeddingStartChunk: 32,
      embeddingSourceHash: 'hash',
      embeddingModel: 'model',
    });
    await recordRebuildFailure(store, 'events_v2', {
      ...first,
      calendarEventId: 'cal-2',
    });

    await expect(rebuildFailures(store, 'events_v2', TEAM)).resolves.toMatchObject({ count: 2 });
    await expect(rebuildFailures(store, 'events_v3', TEAM)).resolves.toEqual({
      count: 0,
      examples: [],
    });
    await expect(rebuildFailures(store, 'events_v2', 'other-team')).resolves.toMatchObject({
      count: 0,
    });

    // The rerun's restart job for cal-1 succeeds.
    await clearRebuildFailure(store, 'events_v2', first);
    const left = await rebuildFailures(store, 'events_v2', TEAM);
    expect(left.count).toBe(1);
    expect(left.examples[0]).toContain('cal-2');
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
