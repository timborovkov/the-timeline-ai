import { PGlite } from '@electric-sql/pglite';
import { expect } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';
import { drizzle } from 'drizzle-orm/pglite';

import { blankEmbeddingPayload, buildEmbeddingPlan } from '#src/embedding/sources.js';
import { resetEnvForTests } from '#src/env.js';
import { NIL_UUID } from '#src/identifiers.js';
import { TIMELINE_MODELS } from '#src/llm/models.js';
import {
  createQdrantClient,
  resetQdrantClientCacheForTests,
  type QdrantClient,
} from '#src/qdrant/client.js';
import { buildChunkedPointId } from '#src/qdrant/point-id.js';
import { withTeam } from '#src/team-scope.js';
import { applyDbMigrations } from '#src/test/pglite.js';
import { createMemoryQdrant } from '#src/test/qdrant-memory.js';

// Private and specific_users sources are embedded for the viewer's own search.
// These tests run the real payload builder, Qdrant filter construction and
// Postgres hydration against an in-memory Qdrant that evaluates filters.

const TEAM = '11111111-1111-4111-8111-111111111111';
const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ADMIN = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const AUTHOR = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const RECIPIENT = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const TEAM_EVENT = '00000000-0000-4000-8000-000000000001';
const PRIVATE_EVENT = '00000000-0000-4000-8000-000000000002';
const SPECIFIC_EVENT = '00000000-0000-4000-8000-000000000003';
const SHARED_EVENT = '00000000-0000-4000-8000-000000000004';

const VECTOR = [1, 0, 0, 0];
const MODEL = TIMELINE_MODELS.embedding.id;
const ENV_BACKUP = { ...process.env };
const FETCH_BACKUP = globalThis.fetch;

type Db = ReturnType<typeof drizzle>;

describe('viewer-scoped semantic search', () => {
  let pg: PGlite;
  let db: Db;
  let client: QdrantClient;
  let memory: ReturnType<typeof createMemoryQdrant>;

  async function embedRawEvent(rawEventId: string): Promise<void> {
    await embedPlan({ scope: 'raw_event', teamId: TEAM, rawEventId }, 'event');
  }

  async function embedPlan(
    data: Parameters<typeof buildEmbeddingPlan>[1],
    scope: Parameters<typeof buildEmbeddingPlan>[2],
  ): Promise<void> {
    const plan = await buildEmbeddingPlan(db as never, data, scope);
    if (!plan) return;
    await client.upsertVector(buildChunkedPointId(plan.scope, plan.sourceId, MODEL, 0), VECTOR, {
      ...blankEmbeddingPayload({
        teamId: TEAM,
        occurredAt: plan.occurredAt,
        authorUserId: plan.authorUserId,
        model: MODEL,
        sourceKind: plan.sourceKind,
      }),
      ...plan.payloadOverrides,
      embedding_model: MODEL,
      source_scope: plan.scope,
      source_id: plan.sourceId,
      chunk_index: 0,
    });
  }

  function scopeFor(userId: string) {
    return withTeam(db as never, TEAM, userId, {
      embed: () => Promise.resolve({ vector: VECTOR, model: MODEL }),
      qdrantSearch: (...args) => client.search(...args),
      qdrantStoredEventSearch: (...args) => client.searchByStoredEventVectors(...args),
      enqueueRawEventEmbed: ({ rawEventId }) => embedRawEvent(rawEventId),
      enqueueFactEmbed: ({ rawEventId, factId }) =>
        embedPlan({ scope: 'fact', teamId: TEAM, rawEventId, factId }, 'fact'),
    });
  }

  async function searchIds(userId: string): Promise<string[]> {
    const results = await scopeFor(userId).timeline.searchEvents({ query: 'Acme', limit: 10 });
    return results.map((row) => row.eventId).sort();
  }

  beforeEach(async () => {
    process.env = {
      ...ENV_BACKUP,
      AUTH_SECRET: 'a'.repeat(32),
      DATABASE_URL: 'postgres://x:y@localhost:5432/x',
      QDRANT_URL: 'http://qdrant.test:6333',
      QDRANT_COLLECTION: 'viewer_scoped_test',
    };
    delete process.env.REDIS_URL;
    resetEnvForTests();
    resetQdrantClientCacheForTests();
    memory = createMemoryQdrant(VECTOR.length);
    // Cleanup paths use the module client; route them to the same store.
    globalThis.fetch = memory.fetcher as typeof globalThis.fetch;
    client = createQdrantClient({ fetcher: memory.fetcher, vectorSize: VECTOR.length });

    pg = new PGlite();
    await applyDbMigrations(pg);
    db = drizzle(pg);
    await pg.exec(`
      INSERT INTO teams (id, slug, name) VALUES ('${TEAM}', 'viewer-scope', 'Viewer Scope');
      INSERT INTO users (id, email) VALUES
        ('${OWNER}', 'owner@example.com'),
        ('${ADMIN}', 'admin@example.com'),
        ('${AUTHOR}', 'author@example.com'),
        ('${RECIPIENT}', 'recipient@example.com');
      INSERT INTO team_members (team_id, user_id, role) VALUES
        ('${TEAM}', '${OWNER}', 'owner'),
        ('${TEAM}', '${ADMIN}', 'admin'),
        ('${TEAM}', '${AUTHOR}', 'member'),
        ('${TEAM}', '${RECIPIENT}', 'member');
      INSERT INTO raw_events
        (id, team_id, author_user_id, visibility_owner_user_id, source, content_text, occurred_at, visibility, visibility_user_ids, source_metadata)
      VALUES
        ('${TEAM_EVENT}', '${TEAM}', '${OWNER}', '${OWNER}', 'web', 'Acme kickoff notes.', '2026-06-01T09:00:00Z', 'team', NULL, '{}'::jsonb),
        ('${PRIVATE_EVENT}', '${TEAM}', '${AUTHOR}', '${AUTHOR}', 'web', 'Acme private salary thoughts.', '2026-06-01T10:00:00Z', 'private', NULL, '{}'::jsonb),
        ('${SPECIFIC_EVENT}', '${TEAM}', '${AUTHOR}', '${AUTHOR}', 'web', 'Acme note for the recipient.', '2026-06-01T11:00:00Z', 'specific_users', ARRAY['${RECIPIENT}'::uuid], '{}'::jsonb),
        ('${SHARED_EVENT}', '${TEAM}', '${AUTHOR}', '${AUTHOR}', 'web', 'Acme roadmap shared with the team.', '2026-06-01T12:00:00Z', 'team', NULL, '{}'::jsonb);
    `);
    for (const id of [TEAM_EVENT, PRIVATE_EVENT, SPECIFIC_EVENT, SHARED_EVENT]) {
      await embedRawEvent(id);
    }
  });

  afterEach(async () => {
    await pg.close();
    globalThis.fetch = FETCH_BACKUP;
    process.env = { ...ENV_BACKUP };
    resetEnvForTests();
    resetQdrantClientCacheForTests();
  });

  it('lets the author find their own private event', async () => {
    // The author owns both restricted events (raw-event visibility admits the author).
    expect(await searchIds(AUTHOR)).toContain(PRIVATE_EVENT);
    expect(await searchIds(RECIPIENT)).toEqual([TEAM_EVENT, SPECIFIC_EVENT, SHARED_EVENT].sort());
  });

  it('gives other members, the admin, the owner and the system actor no private hits', async () => {
    for (const viewer of [OWNER, ADMIN]) {
      expect(await searchIds(viewer)).toEqual([TEAM_EVENT, SHARED_EVENT].sort());
      const raw = await client.search(TEAM, viewer, VECTOR, { limit: 50 });
      expect(raw.map((hit) => hit.payload.event_id).sort()).toEqual(
        [TEAM_EVENT, SHARED_EVENT].sort(),
      );
    }
    const system = await client.search(TEAM, NIL_UUID, VECTOR, { limit: 50 });
    expect(system.map((hit) => hit.payload.event_id).sort()).toEqual(
      [TEAM_EVENT, SHARED_EVENT].sort(),
    );
  });

  it('hides an event from other viewers as soon as it moves from team to private', async () => {
    expect(await searchIds(OWNER)).toContain(SHARED_EVENT);

    await scopeFor(AUTHOR).timeline.setEventVisibility(SHARED_EVENT, { visibility: 'private' });

    expect(await searchIds(OWNER)).not.toContain(SHARED_EVENT);
    expect(await searchIds(ADMIN)).not.toContain(SHARED_EVENT);
    // The vector itself no longer admits other viewers, not only hydration.
    const raw = await client.search(TEAM, OWNER, VECTOR, { limit: 50 });
    expect(raw.map((hit) => hit.payload.event_id)).not.toContain(SHARED_EVENT);
    // Re-embedded with the narrowed audience, still findable by the author.
    expect(await searchIds(AUTHOR)).toContain(SHARED_EVENT);
    const vectors = [...memory.points.values()].filter(
      (point) => point.payload.event_id === SHARED_EVENT,
    );
    expect(vectors.length).toBeGreaterThan(0);
    expect(vectors.every((point) => point.payload.visibility === 'private')).toBe(true);
  });

  it('keeps an event’s fact vectors on the event’s audience as it narrows and widens', async () => {
    const fact = '00000000-0000-4000-8000-0000000000f1';
    await pg.exec(`
      INSERT INTO facts (id, team_id, raw_event_id, statement, confidence, model_version)
      VALUES ('${fact}', '${TEAM}', '${SHARED_EVENT}', 'Acme renews in June.', 0.9, 'test');
    `);
    await embedPlan(
      { scope: 'fact', teamId: TEAM, rawEventId: SHARED_EVENT, factId: fact },
      'fact',
    );
    const factPoints = () =>
      [...memory.points.values()].filter((point) => point.payload.fact_id === fact);
    const teamHits = async () =>
      (await client.search(TEAM, OWNER, VECTOR, { limit: 50 })).map((hit) => hit.payload.fact_id);

    expect(await teamHits()).toContain(fact);

    await scopeFor(AUTHOR).timeline.setEventVisibility(SHARED_EVENT, { visibility: 'private' });
    expect(await teamHits()).not.toContain(fact);
    expect(factPoints().map((point) => point.payload.visibility)).toEqual(['private']);

    await scopeFor(AUTHOR).timeline.setEventVisibility(SHARED_EVENT, { visibility: 'team' });
    expect(factPoints().map((point) => point.payload.visibility)).toEqual(['team']);
    expect(await teamHits()).toContain(fact);
  });

  it('lets a calendar creator find an event shared only with others, without broadening other sources', async () => {
    const calendarRawEvent = '00000000-0000-4000-8000-000000000005';
    const calendarEvent = '00000000-0000-4000-8000-0000000000c1';
    await pg.exec(`
      INSERT INTO raw_events
        (id, team_id, author_user_id, visibility_owner_user_id, source, content_text, occurred_at, visibility, visibility_user_ids, source_metadata)
      VALUES
        ('${calendarRawEvent}', '${TEAM}', '${AUTHOR}', '${AUTHOR}', 'calendar', 'Acme review meeting', '2026-06-02T09:00:00Z', 'specific_users', ARRAY['${RECIPIENT}'::uuid], '{"calendar_event_id":"${calendarEvent}","action":"event"}'::jsonb);
      INSERT INTO calendar_events
        (id, team_id, created_by_user_id, title, start_at, end_at, visibility, visibility_user_ids, start_at_raw_event_id)
      VALUES
        ('${calendarEvent}', '${TEAM}', '${AUTHOR}', 'Acme review', '2026-06-02T09:00:00Z', '2026-06-02T10:00:00Z', 'specific_users', ARRAY['${RECIPIENT}'::uuid], '${calendarRawEvent}');
    `);
    await embedPlan(
      { scope: 'calendar_event', teamId: TEAM, calendarEventId: calendarEvent },
      'calendar_event',
    );

    async function calendarSearch(userId: string): Promise<string[]> {
      const results = await scopeFor(userId).timeline.searchEvents({
        query: 'Acme',
        sourceKind: ['calendar_event'],
        limit: 10,
      });
      return results.map((row) => row.eventId);
    }

    expect(await calendarSearch(AUTHOR)).toEqual([calendarRawEvent]);
    expect(await calendarSearch(RECIPIENT)).toEqual([calendarRawEvent]);
    expect(await calendarSearch(OWNER)).toEqual([]);
    expect(await calendarSearch(ADMIN)).toEqual([]);

    // The creator branch is calendar-only: authoring a specific_users note
    // for someone else still does not admit its author.
    expect(await searchIds(AUTHOR)).not.toContain(SPECIFIC_EVENT);

    // Deleting the calendar event withdraws the creator's access.
    await pg.exec(`UPDATE calendar_events SET deleted_at = now() WHERE id = '${calendarEvent}'`);
    expect(await calendarSearch(AUTHOR)).toEqual([]);
  });

  it('hands a creator their calendar moments by id without reopening a linked source message', async () => {
    const calendarRawEvent = '00000000-0000-4000-8000-000000000007';
    const calendarEvent = '00000000-0000-4000-8000-0000000000c3';
    await pg.exec(`
      INSERT INTO raw_events
        (id, team_id, author_user_id, visibility_owner_user_id, source, content_text, occurred_at, visibility, visibility_user_ids, source_metadata)
      VALUES
        ('${calendarRawEvent}', '${TEAM}', '${AUTHOR}', '${AUTHOR}', 'calendar', 'Quarterly sync', '2026-06-04T09:00:00Z', 'specific_users', ARRAY['${RECIPIENT}'::uuid], '{"calendar_event_id":"${calendarEvent}","action":"event"}'::jsonb);
      INSERT INTO calendar_events
        (id, team_id, created_by_user_id, title, start_at, end_at, visibility, visibility_user_ids, start_at_raw_event_id, scheduled_raw_event_id)
      VALUES
        ('${calendarEvent}', '${TEAM}', '${AUTHOR}', 'Quarterly sync', '2026-06-04T09:00:00Z', '2026-06-04T10:00:00Z', 'specific_users', ARRAY['${RECIPIENT}'::uuid], '${calendarRawEvent}', '${SPECIFIC_EVENT}');
    `);

    // Moment lookups hydrate through getEventsByIds.
    async function byId(userId: string): Promise<string[]> {
      const rows = await scopeFor(userId).timeline.getEventsByIds([
        calendarRawEvent,
        SPECIFIC_EVENT,
      ]);
      return rows.map((row) => row.id).sort();
    }

    // The linked note is not calendar-generated, so the link does not admit it.
    expect(await byId(AUTHOR)).toEqual([calendarRawEvent]);
    expect(await byId(RECIPIENT)).toEqual([calendarRawEvent, SPECIFIC_EVENT].sort());
    expect(await byId(OWNER)).toEqual([]);
    expect(await byId(ADMIN)).toEqual([]);

    await pg.exec(`UPDATE calendar_events SET deleted_at = now() WHERE id = '${calendarEvent}'`);
    expect(await byId(AUTHOR)).toEqual([]);
  });

  it('does not let a team calendar row widen its private raw event to other members', async () => {
    const privateRawEvent = '00000000-0000-4000-8000-000000000006';
    const teamCalendarEvent = '00000000-0000-4000-8000-0000000000c2';
    await pg.exec(`
      INSERT INTO raw_events
        (id, team_id, author_user_id, visibility_owner_user_id, source, content_text, occurred_at, visibility, source_metadata)
      VALUES
        ('${privateRawEvent}', '${TEAM}', '${AUTHOR}', '${AUTHOR}', 'calendar', 'Borealis planning session', '2026-06-03T09:00:00Z', 'private', '{"calendar_event_id":"${teamCalendarEvent}","action":"event"}'::jsonb);
      INSERT INTO calendar_events
        (id, team_id, created_by_user_id, title, start_at, end_at, visibility, start_at_raw_event_id)
      VALUES
        ('${teamCalendarEvent}', '${TEAM}', '${AUTHOR}', 'Borealis planning', '2026-06-03T09:00:00Z', '2026-06-03T10:00:00Z', 'team', '${privateRawEvent}');
    `);
    await embedPlan(
      { scope: 'calendar_event', teamId: TEAM, calendarEventId: teamCalendarEvent },
      'calendar_event',
    );

    async function calendarSearch(userId: string): Promise<string[]> {
      const results = await scopeFor(userId).timeline.searchEvents({
        query: 'Borealis',
        sourceKind: ['calendar_event'],
        limit: 10,
      });
      return results.map((row) => row.eventId);
    }

    expect(await calendarSearch(AUTHOR)).toEqual([privateRawEvent]);
    expect(await calendarSearch(RECIPIENT)).toEqual([]);
    expect(await calendarSearch(OWNER)).toEqual([]);
  });

  it('keeps background team work on team vectors even when run as the author', async () => {
    const teamOnly = await client.search(TEAM, AUTHOR, VECTOR, {
      limit: 50,
      teamVisibleOnly: true,
    });
    expect(teamOnly.map((hit) => hit.payload.event_id).sort()).toEqual(
      [TEAM_EVENT, SHARED_EVENT].sort(),
    );

    // Proposal evidence ranking reads stored vectors; private anchors and
    // candidates contribute nothing.
    const ranked = await scopeFor(AUTHOR).timeline.rankEvidencePackSupportByStoredVectors(
      [PRIVATE_EVENT],
      [TEAM_EVENT, SPECIFIC_EVENT, SHARED_EVENT],
    );
    expect(ranked).toEqual([]);
    const teamRanked = await scopeFor(AUTHOR).timeline.rankEvidencePackSupportByStoredVectors(
      [TEAM_EVENT],
      [PRIVATE_EVENT, SPECIFIC_EVENT, SHARED_EVENT],
    );
    expect(teamRanked.map((row) => row.rawEventId)).toEqual([SHARED_EVENT]);
  });
});
