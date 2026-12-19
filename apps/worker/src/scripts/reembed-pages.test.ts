import { PGlite } from '@electric-sql/pglite';
import { type Db, documentChunks, documents, documentVersions, entities } from '@timeline/db';
import type { EventVisibility } from '@timeline/db/contracts/workspace-access';
import { expect, vi } from '@timeline/test-support';
import { describe, it } from 'bun:test';
import { drizzle } from 'drizzle-orm/pglite';

import {
  assertRebuildDrained,
  audienceSourceDrift,
  enqueueById,
  enqueueByUpdatedAt,
  listReembedCalendarEventsPage,
  unfinishedTargetCollectionJobs,
  listReembedDocChunksPage,
  listReembedEntitiesPage,
  listReembedFactsPage,
  listReembedMeetingChunksPage,
  listReembedRawEventsPage,
  PAGE_SIZE,
  pruneWithdrawnChunkSources,
  rawEventAudienceCoverage,
  rebuildJobStatus,
  reconcileWithdrawnRebuildMarkers,
  type RebuildSourceKind,
  sourceIdsByAudience,
  withRebuildPassLock,
} from '#src/scripts/reembed-pages.js';
import { applyDbMigrations } from '#src/test/pglite.js';
import {
  enqueueRebuildJob,
  type RebuildMarkerStore,
  trackRebuild,
} from '#src/workers/embed-rebuild-markers.js';

const teamId = '11111111-1111-4111-8111-111111111111';
const otherTeamId = '22222222-2222-4222-8222-222222222222';
const userId = '33333333-3333-4333-8333-333333333333';
const viewerId = '44444444-4444-4444-8444-444444444444';
const rowId = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`;

// Object and entity embedding must traverse the same active team rows without losing timestamp ties.
describe('reembed candidate pages', () => {
  it('pages tied timestamps and excludes merged and foreign-team entities', async () => {
    const pg = new PGlite();
    try {
      await applyDbMigrations(pg);
      await pg.exec(`INSERT INTO teams (id, slug, name) VALUES
        ('${teamId}', 'reembed', 'Reembed'), ('${otherTeamId}', 'other-reembed', 'Other')`);
      const db = drizzle(pg) as unknown as Db;
      const updatedAt = new Date('2026-07-01T00:00:00Z');
      await db.insert(entities).values(
        Array.from({ length: PAGE_SIZE + 1 }, (_, n) => ({
          id: rowId(n),
          teamId,
          type: 'other' as const,
          canonicalName: `Entity ${n}`,
          updatedAt,
        })),
      );
      await db.insert(entities).values([
        {
          id: rowId(PAGE_SIZE + 1),
          teamId,
          type: 'other',
          canonicalName: 'Merged',
          mergedIntoId: rowId(0),
          updatedAt,
        },
        {
          id: rowId(PAGE_SIZE + 2),
          teamId: otherTeamId,
          type: 'other',
          canonicalName: 'Other team',
          updatedAt,
        },
      ]);
      const first = await listReembedEntitiesPage(db, teamId, null);
      expect(first).toHaveLength(PAGE_SIZE);
      const lastFirst = first.at(-1);
      if (!lastFirst) throw new Error('expected first page cursor');
      const second = await listReembedEntitiesPage(db, teamId, lastFirst);
      expect(second.map((row) => row.id)).toEqual([rowId(PAGE_SIZE)]);
      const lastSecond = second[0];
      if (!lastSecond) throw new Error('expected second page cursor');
      expect(await listReembedEntitiesPage(db, teamId, lastSecond)).toEqual([]);
    } finally {
      await pg.close();
    }
  });

  it('honors the remaining global budget and dry-run without enqueuing', async () => {
    const enqueued: string[] = [];
    const rows = Array.from({ length: PAGE_SIZE }, (_, n) => ({
      id: rowId(n),
      updatedAt: new Date('2026-07-01T00:00:00Z'),
    }));
    const input = {
      budget: 2,
      dryRun: true,
      fetchPage: () => Promise.resolve(rows),
      enqueueRow: (id: string) => {
        enqueued.push(id);
        return Promise.resolve();
      },
    };
    expect(await enqueueByUpdatedAt(input)).toMatchObject({ scanned: 2, enqueued: 2 });
    expect(enqueued).toEqual([]);
    expect(await enqueueByUpdatedAt({ ...input, dryRun: false })).toMatchObject({
      scanned: 2,
      enqueued: 2,
    });
    expect(enqueued).toEqual([rowId(0), rowId(1)]);
    expect(
      await enqueueByUpdatedAt({
        ...input,
        budget: 0,
        fetchPage: () => Promise.reject(new Error('budget exhausted')),
      }),
    ).toMatchObject({ scanned: 0, enqueued: 0 });
  });

  it('selects every indexed audience and source, including events skipped by the old visibility rule', async () => {
    const pg = new PGlite();
    try {
      await applyDbMigrations(pg);
      await pg.exec(`INSERT INTO teams (id, slug, name) VALUES
        ('${teamId}', 'reembed', 'Reembed'), ('${otherTeamId}', 'other-reembed', 'Other')`);
      await pg.exec(`INSERT INTO users (id, email) VALUES
        ('${userId}', 'author@test.local'), ('${viewerId}', 'viewer@test.local')`);
      const legacySkip = JSON.stringify({
        embedding_skipped_at: '2026-06-01T00:00:00Z',
        embedding_skipped_reason: 'visibility=private',
      });
      const insertEvent = (
        id: string,
        team: string,
        visibility: string,
        metadata: string,
        content: string | null = 'note',
      ) =>
        pg.query(
          `INSERT INTO raw_events (id, team_id, author_user_id, source, content_text, visibility,
             visibility_owner_user_id, visibility_user_ids, source_metadata, occurred_at)
           VALUES ($1, $2, $3, 'web', $4, $5, $3, $6, $7::jsonb, '2026-06-01T00:00:00Z')`,
          [
            id,
            team,
            userId,
            content,
            visibility,
            visibility === 'specific_users' ? [userId, viewerId] : null,
            metadata,
          ],
        );
      await insertEvent(rowId(1), teamId, 'team', JSON.stringify({ embedded_at: '2026-06-02' }));
      await insertEvent(rowId(2), teamId, 'private', legacySkip);
      await insertEvent(
        rowId(3),
        teamId,
        'specific_users',
        JSON.stringify({
          ...JSON.parse(legacySkip),
          embedding_skipped_reason: 'visibility=specific_users',
        }),
      );
      await insertEvent(rowId(4), teamId, 'private', '{}');
      await insertEvent(rowId(5), teamId, 'private', '{}', null);
      // A private audio capture waiting for its transcript has nothing to embed.
      await insertEvent(rowId(8), teamId, 'private', '{}', '  ');
      // A Notion comment of only a newline is just as blank to the renderer.
      await insertEvent(rowId(9), teamId, 'team', '{}', '\n\t\u00a0');
      await insertEvent(
        rowId(6),
        teamId,
        'team',
        JSON.stringify({ billing_enrichment_deferred: 'true' }),
      );
      await insertEvent(rowId(7), otherTeamId, 'private', legacySkip);
      // Calendar raw events are found through calendar_event points and system
      // events through object points; their writers never queue an event embed.
      for (const [n, source] of [
        [10, 'calendar'],
        [11, 'system'],
      ] as const) {
        await pg.query(
          `INSERT INTO raw_events (id, team_id, author_user_id, source, content_text, visibility,
             source_metadata, occurred_at)
           VALUES ($1, $2, $3, $4, 'mirrored text', 'team', '{}'::jsonb, '2026-06-01T00:00:00Z')`,
          [rowId(n), teamId, userId, source],
        );
      }
      for (const n of [2, 3]) {
        await pg.query(
          `INSERT INTO facts (id, team_id, raw_event_id, statement, confidence, model_version)
           VALUES ($1, $2, $3, 'fact', 0.9, 'test')`,
          [rowId(100 + n), teamId, rowId(n)],
        );
      }
      const db = drizzle(pg) as unknown as Db;

      const events = await listReembedRawEventsPage(db, teamId, null);
      expect(events.map((row) => [row.id, row.visibility])).toEqual([
        [rowId(1), 'team'],
        [rowId(2), 'private'],
        [rowId(3), 'specific_users'],
        [rowId(4), 'private'],
      ]);
      const factRows = await listReembedFactsPage(db, teamId, null);
      expect(factRows.map((row) => [row.id, row.visibility])).toEqual([
        [rowId(102), 'private'],
        [rowId(103), 'specific_users'],
      ]);
      expect(await rawEventAudienceCoverage(db, teamId)).toEqual([
        { audience: 'private', eligible: 2, embedded: 0, legacySkipped: 1, failed: 0 },
        { audience: 'team', eligible: 1, embedded: 1, legacySkipped: 0, failed: 0 },
        { audience: 'specific_users', eligible: 1, embedded: 0, legacySkipped: 1, failed: 0 },
      ]);
    } finally {
      await pg.close();
    }
  });
  it('selects every indexed calendar, document and meeting source for a rebuilt collection', async () => {
    const pg = new PGlite();
    try {
      await applyDbMigrations(pg);
      await pg.exec(`INSERT INTO teams (id, slug, name) VALUES
        ('${teamId}', 'reembed', 'Reembed'), ('${otherTeamId}', 'other-reembed', 'Other')`);
      await pg.exec(`INSERT INTO users (id, email) VALUES ('${userId}', 'author@test.local')`);
      await pg.exec(`
        INSERT INTO calendar_events (id, team_id, created_by_user_id, title, start_at, end_at, visibility, deleted_at)
        VALUES
          ('${rowId(10)}', '${teamId}', '${userId}', 'Standup', '2026-06-01T09:00:00Z', '2026-06-01T09:15:00Z', 'team', NULL),
          ('${rowId(11)}', '${teamId}', '${userId}', 'One to one', '2026-06-01T10:00:00Z', '2026-06-01T10:30:00Z', 'private', NULL),
          ('${rowId(12)}', '${teamId}', '${userId}', 'Cancelled', '2026-06-01T11:00:00Z', '2026-06-01T11:30:00Z', 'private', now()),
          ('${rowId(13)}', '${otherTeamId}', '${userId}', 'Elsewhere', '2026-06-01T12:00:00Z', '2026-06-01T12:30:00Z', 'private', NULL);
      `);
      const db = drizzle(pg) as unknown as Db;

      const calendar = await listReembedCalendarEventsPage(db, teamId, null);
      // A deleted event is walked so its job can withdraw points from the
      // target collection, but it belongs to no audience.
      expect(calendar.map((row) => [row.id, row.visibility]).sort()).toEqual([
        [rowId(10), 'team'],
        [rowId(11), 'private'],
        [rowId(12), null],
      ]);
      expect(await listReembedDocChunksPage(db, teamId, null)).toEqual([]);
      expect(await listReembedMeetingChunksPage(db, teamId, null)).toEqual([]);

      // Pages key on the id, so rows sharing one timestamp are each walked once.
      expect(await listReembedCalendarEventsPage(db, teamId, rowId(11))).toEqual([
        { id: rowId(12), visibility: null },
      ]);

      expect(await sourceIdsByAudience(db, teamId, 'calendar_event')).toEqual({
        team: [rowId(10)],
        private: [rowId(11)],
        specific_users: [],
      });

      const enqueued: string[] = [];
      const phase = await enqueueById({
        budget: 1,
        dryRun: false,
        fetchPage: (cursor) => Promise.resolve(cursor ? [] : calendar),
        enqueueRow: (id) => {
          enqueued.push(id);
          return Promise.resolve();
        },
      });
      // The budget counts only rows actually enqueued, audience included.
      expect(phase.enqueued).toBe(1);
      expect(enqueued).toHaveLength(1);
      expect(Object.values(phase.byAudience).reduce((a, b) => a + b, 0)).toBe(1);
    } finally {
      await pg.close();
    }
  });

  it('prunes rebuilt-collection chunk points whose source is gone, and only those', async () => {
    const pg = new PGlite();
    try {
      await applyDbMigrations(pg);
      await pg.exec(
        `INSERT INTO teams (id, slug, name) VALUES ('${teamId}', 'reembed', 'Reembed')`,
      );
      const db = drizzle(pg) as unknown as Db;
      const chunkFor = async (name: string, deletedAt: Date | null) => {
        const [document] = await db
          .insert(documents)
          .values({ teamId, fileKind: 'captured', name, visibility: 'private', deletedAt })
          .returning();
        if (!document) throw new Error('Missing document fixture');
        const [version] = await db
          .insert(documentVersions)
          .values({ teamId, documentId: document.id, version: 1, objectKey: `docs/${name}` })
          .returning();
        if (!version) throw new Error('Missing version fixture');
        const [chunk] = await db
          .insert(documentChunks)
          .values({
            teamId,
            documentId: document.id,
            documentVersionId: version.id,
            chunkIndex: 0,
            text: `${name} body`,
            tokenCount: 2,
          })
          .returning();
        if (!chunk) throw new Error('Missing chunk fixture');
        return chunk.id;
      };
      const live = await chunkFor('Live.md', null);
      const softDeleted = await chunkFor('Deleted.md', new Date('2026-06-01T00:00:00Z'));
      // A chunk replaced by re-extraction leaves no row at all.
      const hardDeleted = rowId(900);
      const indexed = new Set([live, softDeleted, hardDeleted]);
      const client = {
        listDistinctSourceIds: () => Promise.resolve([...indexed]),
        deletePointsForSource: (input: { sourceId: string; scope: string; model: string }) => {
          expect(input).toMatchObject({ scope: 'doc_chunk', model: 'embed-model' });
          indexed.delete(input.sourceId);
          return Promise.resolve();
        },
      };

      const pruned = await pruneWithdrawnChunkSources({
        db,
        client,
        teamId,
        kind: 'doc_chunk',
        model: 'embed-model',
      });

      expect(pruned).toBe(2);
      expect([...indexed]).toEqual([live]);
      expect(await sourceIdsByAudience(db, teamId, 'doc_chunk')).toEqual({
        team: [],
        private: [live],
        specific_users: [],
      });
    } finally {
      await pg.close();
    }
  });

  it('clears the marks of chunks gone after their jobs failed, and only those', async () => {
    const pg = new PGlite();
    try {
      await applyDbMigrations(pg);
      await pg.exec(
        `INSERT INTO teams (id, slug, name) VALUES ('${teamId}', 'reembed', 'Reembed')`,
      );
      const db = drizzle(pg) as unknown as Db;
      const [document] = await db
        .insert(documents)
        .values({ teamId, fileKind: 'captured', name: 'Live.md', visibility: 'private' })
        .returning();
      if (!document) throw new Error('Missing document fixture');
      const [version] = await db
        .insert(documentVersions)
        .values({ teamId, documentId: document.id, version: 1, objectKey: 'docs/live' })
        .returning();
      if (!version) throw new Error('Missing version fixture');
      const [chunk] = await db
        .insert(documentChunks)
        .values({
          teamId,
          documentId: document.id,
          documentVersionId: version.id,
          chunkIndex: 0,
          text: 'Live body',
          tokenCount: 2,
        })
        .returning();
      if (!chunk) throw new Error('Missing chunk fixture');
      const sets = new Map<string, Set<string>>();
      const set = (key: string) => sets.get(key) ?? sets.set(key, new Set()).get(key) ?? new Set();
      const store: RebuildMarkerStore = {
        sadd: (key, member) => Promise.resolve(set(key).add(member).size),
        srem: (key, member) => Promise.resolve(set(key).delete(member) ? 1 : 0),
        scard: (key) => Promise.resolve(set(key).size),
        srandmember: (key, count) => Promise.resolve([...set(key)].slice(0, count)),
        sscan: (key) => Promise.resolve(['0', [...set(key)]]),
      };
      const target = { targetCollection: 'events_v2' };
      const liveJob = { scope: 'doc_chunk' as const, teamId, documentChunkId: chunk.id, ...target };
      // Re-extraction replaced this chunk and its meeting's chunk while their
      // jobs failed every attempt, so no later pass names them again. The
      // meeting chunk never had a point.
      const goneDocJob = {
        scope: 'doc_chunk' as const,
        teamId,
        documentChunkId: rowId(910),
        ...target,
      };
      const goneMeetingJob = {
        scope: 'meeting_chunk' as const,
        teamId,
        meetingChunkId: rowId(911),
        ...target,
      };
      const indexed = new Set([chunk.id, rowId(910)]);
      for (const job of [liveJob, goneDocJob, goneMeetingJob]) {
        await enqueueRebuildJob(store, 'events', job, () => Promise.resolve());
        await trackRebuild(
          store,
          'events_v2',
          job,
          () => Promise.reject(new Error('qdrant unavailable')),
          () => Promise.reject(new Error('unexpected deferral')),
        ).catch(() => undefined);
      }
      const drained = { getJobs: () => Promise.resolve([]) };
      const deleted: string[] = [];
      // Qdrant acknowledges a delete before applying it; only a confirmed
      // delete is known to have removed the points.
      const qdrantLagging = { value: true };
      const client = {
        deletePointsForSource: (input: {
          scope: string;
          sourceId: string;
          verifyDeleted?: boolean;
        }) => {
          if (!input.verifyDeleted) return Promise.resolve();
          if (qdrantLagging.value && indexed.has(input.sourceId)) {
            return Promise.reject(new Error('points still present'));
          }
          deleted.push(`${input.scope}:${input.sourceId}`);
          indexed.delete(input.sourceId);
          return Promise.resolve();
        },
      };
      const reconcile = (kinds: RebuildSourceKind[]) =>
        reconcileWithdrawnRebuildMarkers({
          db,
          store,
          client,
          teamId,
          collection: 'events_v2',
          model: 'embed-model',
          kinds,
        });

      // A run that skips documents leaves their marks, and their lagging
      // points, alone.
      expect(await reconcile(['meeting_chunk'])).toBe(1);
      expect(deleted).toEqual([`meeting_chunk:${rowId(911)}`]);

      // While the point still stands, the doc chunk keeps its mark.
      await expect(reconcile(['doc_chunk', 'meeting_chunk'])).rejects.toThrow(
        'points still present',
      );
      expect(indexed.has(rowId(910))).toBe(true);
      const pending = await rebuildJobStatus(drained, store, teamId, 'events_v2');
      expect(pending.examples.some((member) => member.includes(rowId(910)))).toBe(true);

      qdrantLagging.value = false;
      const cleared = await reconcile(['doc_chunk', 'meeting_chunk']);

      expect(cleared).toBe(1);
      expect(deleted.sort()).toEqual([`doc_chunk:${rowId(910)}`, `meeting_chunk:${rowId(911)}`]);
      expect([...indexed]).toEqual([chunk.id]);
      // The live chunk can still be rebuilt, so its failure still holds the gate.
      expect(await rebuildJobStatus(drained, store, teamId, 'events_v2')).toMatchObject({
        incomplete: 1,
        passes: false,
      });
      await trackRebuild(
        store,
        'events_v2',
        liveJob,
        () => Promise.resolve(),
        () => Promise.reject(new Error('unexpected deferral')),
      );
      expect((await rebuildJobStatus(drained, store, teamId, 'events_v2')).passes).toBe(true);
    } finally {
      await pg.close();
    }
  });

  it('clears the marks of facts and events a pass no longer selects after their jobs failed', async () => {
    const pg = new PGlite();
    try {
      await applyDbMigrations(pg);
      const liveEvent = rowId(920);
      const deferredEvent = rowId(921);
      const liveFact = rowId(922);
      await pg.exec(`
        INSERT INTO teams (id, slug, name) VALUES ('${teamId}', 'reembed', 'Reembed');
        INSERT INTO raw_events (id, team_id, source, content_text, occurred_at, visibility, source_metadata)
        VALUES
          ('${liveEvent}', '${teamId}', 'web', 'Live note', '2026-06-01T09:00:00Z', 'team', '{}'::jsonb),
          ('${deferredEvent}', '${teamId}', 'web', 'Over quota', '2026-06-01T10:00:00Z', 'private', '{"billing_enrichment_deferred":"true"}'::jsonb);
        INSERT INTO facts (id, team_id, raw_event_id, statement, confidence, model_version)
        VALUES ('${liveFact}', '${teamId}', '${liveEvent}', 'Live fact', 0.9, 'test');
      `);
      const db = drizzle(pg) as unknown as Db;
      const sets = new Map<string, Set<string>>();
      const set = (key: string) => sets.get(key) ?? sets.set(key, new Set()).get(key) ?? new Set();
      const store: RebuildMarkerStore = {
        sadd: (key, member) => Promise.resolve(set(key).add(member).size),
        srem: (key, member) => Promise.resolve(set(key).delete(member) ? 1 : 0),
        scard: (key) => Promise.resolve(set(key).size),
        srandmember: (key, count) => Promise.resolve([...set(key)].slice(0, count)),
        sscan: (key) => Promise.resolve(['0', [...set(key)]]),
      };
      const target = { targetCollection: 'events_v2' };
      const event = (rawEventId: string) => ({ scope: 'raw_event' as const, teamId, rawEventId });
      const fact = (factId: string) => ({
        scope: 'fact' as const,
        teamId,
        rawEventId: liveEvent,
        factId,
      });
      // These jobs failed every attempt; then one event was deferred for
      // billing and one fact was replaced by re-extraction.
      const jobs = [event(liveEvent), event(deferredEvent), fact(liveFact), fact(rowId(923))];
      for (const job of jobs) {
        await enqueueRebuildJob(store, 'events', { ...job, ...target }, () => Promise.resolve());
        await trackRebuild(
          store,
          'events_v2',
          { ...job, ...target },
          () => Promise.reject(new Error('qdrant unavailable')),
          () => Promise.reject(new Error('unexpected deferral')),
        ).catch(() => undefined);
      }
      const deleted: string[] = [];
      const reconcile = (kinds: RebuildSourceKind[]) =>
        reconcileWithdrawnRebuildMarkers({
          db,
          store,
          client: {
            deletePointsForSource: (input) => {
              expect(input.verifyDeleted).toBe(true);
              deleted.push(`${input.scope}:${input.sourceId}`);
              return Promise.resolve();
            },
          },
          teamId,
          collection: 'events_v2',
          model: 'embed-model',
          kinds,
        });

      // A run that skips facts leaves their marks alone.
      expect(await reconcile(['raw_event'])).toBe(1);
      expect(deleted).toEqual([`event:${deferredEvent}`]);

      expect(await reconcile(['raw_event', 'fact'])).toBe(1);
      expect(deleted).toEqual([`event:${deferredEvent}`, `fact:${rowId(923)}`]);
      // The live event and fact can still be rebuilt, so they still hold the gate.
      const drained = { getJobs: () => Promise.resolve([]) };
      expect(await rebuildJobStatus(drained, store, teamId, 'events_v2')).toMatchObject({
        incomplete: 2,
        passes: false,
      });
    } finally {
      await pg.close();
    }
  });

  it('keeps the cutover gate closed while an outdated point stands in for a skipped rebuild job', async () => {
    const pg = new PGlite();
    try {
      await applyDbMigrations(pg);
      await pg.exec(
        `INSERT INTO teams (id, slug, name) VALUES ('${teamId}', 'reembed', 'Reembed')`,
      );
      await pg.exec(`INSERT INTO users (id, email) VALUES ('${userId}', 'author@test.local')`);
      await pg.exec(`
        INSERT INTO calendar_events (id, team_id, created_by_user_id, title, start_at, end_at, visibility)
        VALUES ('${rowId(20)}', '${teamId}', '${userId}', 'One to one', '2026-06-01T10:00:00Z', '2026-06-01T10:30:00Z', 'private');
      `);
      const db = drizzle(pg) as unknown as Db;
      // An earlier rebuild left a point for the event with its current id and
      // audience; its text and recipients may be out of date.
      const collection = {
        listDistinctSourceIds: (
          _team: string,
          opts: { sourceKind: string; visibility: EventVisibility },
        ) =>
          Promise.resolve(
            opts.sourceKind === 'calendar_event' && opts.visibility === 'private'
              ? [rowId(20)]
              : [],
          ),
      };
      const sets = new Map<string, Set<string>>();
      const set = (key: string) => sets.get(key) ?? sets.set(key, new Set()).get(key) ?? new Set();
      const store: RebuildMarkerStore = {
        sadd: (key, member) => Promise.resolve(set(key).add(member).size),
        srem: (key, member) => Promise.resolve(set(key).delete(member) ? 1 : 0),
        scard: (key) => Promise.resolve(set(key).size),
        srandmember: (key, count) => Promise.resolve([...set(key)].slice(0, count)),
        sscan: (key) => Promise.resolve(['0', [...set(key)]]),
      };
      const job = {
        scope: 'calendar_event' as const,
        teamId,
        calendarEventId: rowId(20),
        targetCollection: 'events_v2',
      };
      await enqueueRebuildJob(store, 'events', job, () => Promise.resolve());
      const drained = { getJobs: () => Promise.resolve([]) };
      const gatePasses = async () =>
        (await audienceSourceDrift(db, collection, teamId)).every((d) => !d.failed) &&
        (await rebuildJobStatus(drained, store, teamId, 'events_v2')).passes;

      // The workspace guard skips the queued job, so nothing republishes the
      // event. The ids and audiences still match; the mark holds the gate.
      expect((await audienceSourceDrift(db, collection, teamId)).every((d) => !d.failed)).toBe(
        true,
      );
      expect(await gatePasses()).toBe(false);

      await trackRebuild(
        store,
        'events_v2',
        job,
        () => Promise.resolve(),
        () => Promise.reject(new Error('unexpected deferral')),
      );
      expect(await gatePasses()).toBe(true);
    } finally {
      await pg.close();
    }
  });

  it('fails the gate for a deleted chunk left in a rebuilt collection', async () => {
    const pg = new PGlite();
    try {
      await applyDbMigrations(pg);
      await pg.exec(
        `INSERT INTO teams (id, slug, name) VALUES ('${teamId}', 'reembed', 'Reembed')`,
      );
      const db = drizzle(pg) as unknown as Db;
      const deletedChunk = rowId(901);
      const drift = await audienceSourceDrift(
        db,
        {
          listDistinctSourceIds: (_team, opts) =>
            Promise.resolve(
              opts.sourceKind === 'doc_chunk' && opts.visibility === 'private'
                ? [deletedChunk]
                : [],
            ),
        },
        teamId,
      );
      expect(drift.filter((d) => d.failed)).toEqual([
        {
          kind: 'doc_chunk',
          audience: 'private',
          rows: 0,
          sources: 1,
          missing: 0,
          surplus: 1,
          failed: true,
        },
      ]);
    } finally {
      await pg.close();
    }
  });

  it('admits one rebuild pass per team and collection at a time', async () => {
    // Redis as the lease sees it: SET NX and owner-checked renew and release.
    const keys = new Map<string, string>();
    const store = {
      set: (key: string, value: string) =>
        Promise.resolve(keys.has(key) ? null : (keys.set(key, value), 'OK')),
      eval: (script: string, _n: number, key: string | number, token: string | number) => {
        if (keys.get(String(key)) !== token) return Promise.resolve(0);
        if (script.includes("'del'")) keys.delete(String(key));
        return Promise.resolve(1);
      },
    };
    const timing = { ttlMs: 1000, renewMs: 5 };
    const release: { value: () => void } = { value: () => undefined };
    const first = withRebuildPassLock(
      store,
      teamId,
      'events_v2',
      () =>
        new Promise<string>((resolve) => {
          release.value = () => {
            resolve('first');
          };
        }),
      timing,
    );

    await expect(
      withRebuildPassLock(store, teamId, 'events_v2', () => Promise.resolve('second'), timing),
    ).rejects.toThrow('another rebuild pass');
    // Another team or collection is unaffected.
    expect(
      await withRebuildPassLock(
        store,
        otherTeamId,
        'events_v2',
        () => Promise.resolve('x'),
        timing,
      ),
    ).toBe('x');

    release.value();
    expect(await first).toBe('first');
    expect(
      await withRebuildPassLock(store, teamId, 'events_v2', () => Promise.resolve('next'), timing),
    ).toBe('next');

    // A pass whose lease expired and was taken stops at its next check.
    await expect(
      withRebuildPassLock(
        store,
        teamId,
        'events_v2',
        async (assertHeld) => {
          keys.set(`timeline:embed-rebuild-pass:events_v2:${teamId}`, 'another-run');
          await new Promise((resolve) => setTimeout(resolve, 30));
          assertHeld();
          return 'kept going';
        },
        timing,
      ),
    ).rejects.toThrow('lease for events_v2 was lost');
    expect(keys.get(`timeline:embed-rebuild-pass:events_v2:${teamId}`)).toBe('another-run');
  });

  it('does not start a rebuild pass whose lease reply arrived after it expired', async () => {
    const run = vi.fn(() => Promise.resolve('ran'));
    // Redis accepted the lease, but its reply took longer than the lease lives.
    const slowStore = {
      set: () =>
        new Promise((resolve) => {
          setTimeout(() => {
            resolve('OK');
          }, 40);
        }),
      eval: () => Promise.resolve(1),
    };

    await expect(
      withRebuildPassLock(slowStore, teamId, 'events_v2', run, { ttlMs: 20, renewMs: 1000 }),
    ).rejects.toThrow('lease for events_v2 was lost');
    expect(run).not.toHaveBeenCalled();
  });

  it('refuses a rebuild pass while an earlier pass still has jobs for the collection', async () => {
    const job = { data: { teamId, targetCollection: 'events_v2', scope: 'calendar_event' } };
    const busy = { getJobs: () => Promise.resolve([job]) };
    await expect(assertRebuildDrained(busy, teamId, 'events_v2')).rejects.toThrow(
      '1 rebuild jobs for this team and events_v2 are still queued or running',
    );
    // Another team's or collection's jobs do not hold this pass back.
    await expect(assertRebuildDrained(busy, otherTeamId, 'events_v2')).resolves.toBeUndefined();
    await expect(assertRebuildDrained(busy, teamId, 'events_v3')).resolves.toBeUndefined();
  });

  it('counts unfinished rebuild jobs for one team and collection only', async () => {
    const team = '30000000-0000-4000-8000-000000000001';
    const job = (teamId: string, targetCollection?: string) => ({
      data: { scope: 'calendar_event', teamId, calendarEventId: 'cal', targetCollection },
    });
    const byState: Record<string, ReturnType<typeof job>[]> = {
      waiting: [job(team, 'events_v2'), job(team)],
      active: [job(team, 'events_v2')],
      delayed: [job('other-team', 'events_v2')],
    };
    const queue = {
      getJobs: (types: string[], start: number) =>
        Promise.resolve(start > 0 ? [] : types.flatMap((type) => byState[type] ?? [])),
    };

    await expect(unfinishedTargetCollectionJobs(queue, team, 'events_v2')).resolves.toBe(2);
    await expect(unfinishedTargetCollectionJobs(queue, team, 'events_v4')).resolves.toBe(0);
  });
});
