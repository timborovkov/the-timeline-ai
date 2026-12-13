import { PGlite } from '@electric-sql/pglite';
import { type Db, entities } from '@timeline/db';
import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';
import { drizzle } from 'drizzle-orm/pglite';

import {
  audienceSourceRowCounts,
  enqueueById,
  enqueueByUpdatedAt,
  calendarEventIdsByAudience,
  listReembedCalendarEventsPage,
  targetCollectionJobs,
  listReembedDocChunksPage,
  listReembedEntitiesPage,
  listReembedFactsPage,
  listReembedMeetingChunksPage,
  listReembedRawEventsPage,
  PAGE_SIZE,
  rawEventAudienceCoverage,
} from '#src/scripts/reembed-pages.js';
import { applyDbMigrations } from '#src/test/pglite.js';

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

  it('selects every indexed audience, including events skipped by the old visibility rule', async () => {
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
      await insertEvent(
        rowId(6),
        teamId,
        'team',
        JSON.stringify({ billing_enrichment_deferred: 'true' }),
      );
      await insertEvent(rowId(7), otherTeamId, 'private', legacySkip);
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

      const counts = await audienceSourceRowCounts(db, teamId);
      expect(counts.calendar_event).toEqual({ team: 1, private: 1, specific_users: 0 });
      expect(await calendarEventIdsByAudience(db, teamId)).toEqual({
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

  it('counts unfinished and failed rebuild jobs for one team and collection only', async () => {
    const team = '30000000-0000-4000-8000-000000000001';
    const job = (teamId: string, targetCollection?: string) => ({
      data: { scope: 'calendar_event', teamId, calendarEventId: 'cal', targetCollection },
    });
    const byState: Record<string, ReturnType<typeof job>[]> = {
      waiting: [job(team, 'events_v2'), job(team)],
      delayed: [job('other-team', 'events_v2')],
      failed: [job(team, 'events_v2'), job(team, 'events_v3'), job(team)],
    };
    const queue = {
      getJobs: (types: string[], start: number) =>
        Promise.resolve(start > 0 ? [] : types.flatMap((type) => byState[type] ?? [])),
    };

    await expect(targetCollectionJobs(queue, team, 'events_v2')).resolves.toEqual({
      unfinished: 1,
      failed: 1,
    });
    await expect(targetCollectionJobs(queue, team, 'events_v4')).resolves.toEqual({
      unfinished: 0,
      failed: 0,
    });
  });
});
