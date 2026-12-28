import {
  artifactClusters,
  artifactEvidenceAssociations,
  calendarEventEntities,
  factEntities,
  facts,
  rawEvents,
  reconciliationEvidence,
} from '@timeline/db';
import { expect, vi } from '@timeline/test-support';
import { afterAll, beforeAll, beforeEach, describe, it } from 'bun:test';
import { eq, inArray, sql } from 'drizzle-orm';

import { encodeCursor } from '#src/pagination.js';
import { withTeam } from '#src/team-scope.js';
import { createPostgresFixture } from '#src/test/postgres.js';

await vi.mock(
  import.meta.resolve('#src/queue/queues.js'),
  async () => {
    const enqueue = vi.fn().mockResolvedValue({ enqueued: true, jobId: 'job' });
    return {
      ...(await import('#src/queue/queues.js')),
      enqueueObjectEmbedJob: enqueue,
      enqueueEntityEmbedJob: enqueue,
      enqueueObjectNoteEmbedJob: enqueue,
      enqueueObjectChangeEmbedJob: enqueue,
      enqueueCalendarEventEmbedJob: enqueue,
      enqueueEmbedJob: enqueue,
      enqueueObjectSummaryJob: enqueue,
      enqueueTaskCategoryJob: enqueue,
    };
  },
  () => import('#src/queue/queues.js'),
);

const USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const actor = { kind: 'user' as const, userId: USER_ID };

let fixture: Awaited<ReturnType<typeof createPostgresFixture>>;
let teamId: string;

beforeAll(async () => {
  fixture = await createPostgresFixture();
  await fixture.exec(`INSERT INTO users (id, email) VALUES ('${USER_ID}', 'owner@example.test')`);
});

afterAll(async () => {
  await fixture.close();
});

beforeEach(async () => {
  teamId = crypto.randomUUID();
  await fixture.exec(`
    INSERT INTO teams (id, slug, name) VALUES ('${teamId}', '${teamId}', 'Test');
    INSERT INTO team_members (team_id, user_id, role) VALUES ('${teamId}', '${USER_ID}', 'owner');
  `);
});

function firstId(rows: { id: string }[]): string {
  const id = rows[0]?.id;
  if (!id) throw new Error('Expected a row');
  return id;
}

async function addProviderEvidence(objectId: string, text: string): Promise<string> {
  const { db } = fixture;
  const rawEventId = firstId(
    await db
      .insert(rawEvents)
      .values({ teamId, source: 'integration', contentText: text, visibility: 'team' })
      .returning({ id: rawEvents.id }),
  );
  const evidenceId = firstId(
    await db
      .insert(reconciliationEvidence)
      .values({
        teamId,
        rawEventId,
        source: 'integration',
        provider: 'github',
        externalObjectId: rawEventId,
        eventType: 'issue.updated',
        occurredAt: new Date(),
        visibility: 'team',
        actor: {},
        contentDigest: rawEventId,
        normalizerVersion: 'test-v1',
        dedupeKey: rawEventId,
      })
      .returning({ id: reconciliationEvidence.id }),
  );
  const [existing] = await db
    .select({ id: artifactClusters.id })
    .from(artifactClusters)
    .where(eq(artifactClusters.canonicalEntityId, objectId));
  const clusterId =
    existing?.id ??
    firstId(
      await db
        .insert(artifactClusters)
        .values({
          teamId,
          artifactClusterKind: 'customer_project',
          artifactType: 'project',
          canonicalName: text,
          canonicalEntityId: objectId,
        })
        .returning({ id: artifactClusters.id }),
    );
  await db.insert(artifactEvidenceAssociations).values({
    teamId,
    clusterId,
    evidenceId,
    rawEventId,
    role: 'lifecycle_update',
    strength: 'provider',
    associationSource: 'authoritative_provider',
    sourceRefs: [],
    visibility: 'team',
    visibilityFloor: 'team',
    dedupeKey: rawEventId,
  });
  return rawEventId;
}

describe('merging objects', () => {
  it.each([{ survivorHasEvidence: true }, { survivorHasEvidence: false }])(
    'keeps shared facts, calendar links and provider evidence (survivor has its own: $survivorHasEvidence)',
    async ({ survivorHasEvidence }) => {
      const { db } = fixture;
      const scope = withTeam(db, teamId, USER_ID);
      const [survivor, first, second] = await Promise.all(
        ['Atlas', 'Atlas project', 'Project Atlas'].map((canonicalName) =>
          scope.objects.createObject({ type: 'project', canonicalName, actor }),
        ),
      );
      if (!survivor || !first || !second) throw new Error('Expected three projects');
      const losers = [first.id, second.id];

      const rawEventIds = [
        ...(survivorHasEvidence ? [await addProviderEvidence(survivor.id, 'Survivor issue')] : []),
        await addProviderEvidence(first.id, 'First issue'),
        await addProviderEvidence(second.id, 'Second issue'),
      ];
      const factId = firstId(
        await db
          .insert(facts)
          .values({
            teamId,
            rawEventId: rawEventIds[0] ?? '',
            statement: 'Atlas ships in spring',
            confidence: 0.9,
            modelVersion: 'test',
          })
          .returning({ id: facts.id }),
      );
      await db
        .insert(factEntities)
        .values(losers.map((entityId) => ({ factId, entityId, role: 'subject' as const })));
      const event = await scope.calendar.createCalendarEvent({
        title: 'Atlas review',
        startAt: new Date('2026-05-01T10:00:00.000Z'),
        endAt: new Date('2026-05-01T11:00:00.000Z'),
        timezone: 'UTC',
      });
      await db
        .insert(calendarEventEntities)
        .values(losers.map((entityId) => ({ teamId, calendarEventId: event.id, entityId })));

      await scope.objects.mergeObjects({ survivorId: survivor.id, mergedIds: losers, actor });

      const everyone = [survivor.id, ...losers];
      expect(
        await db
          .select({ entityId: factEntities.entityId })
          .from(factEntities)
          .where(inArray(factEntities.entityId, everyone)),
      ).toEqual([{ entityId: survivor.id }]);
      expect(
        await db
          .select({ entityId: calendarEventEntities.entityId })
          .from(calendarEventEntities)
          .where(inArray(calendarEventEntities.entityId, everyone)),
      ).toEqual([{ entityId: survivor.id }]);
      const page = await scope.objects.getObjectSectionPage(survivor.id, 'events');
      expect(page?.items.map((item) => (item as { id: string }).id)).toEqual(
        expect.arrayContaining(rawEventIds),
      );
    },
  );
});

describe('writes that compare stored times', () => {
  it('undoes a category correction', async () => {
    const scope = withTeam(fixture.db, teamId, USER_ID).objects;
    const task = await scope.createObject({ type: 'task', canonicalName: 'Send invoices', actor });
    const correction = await scope.setTaskCategory(task.id, 'finance', actor);

    const undone = await scope.undoTaskCategoryChange(task.id, correction.changeId, actor);
    expect(undone).toMatchObject({ taskCategory: null, taskCategoryMode: 'automatic' });
  });

  it('archives an object its proposal created until someone works on it', async () => {
    const scope = withTeam(fixture.db, teamId, USER_ID).objects;
    const create = async (canonicalName: string) => {
      const itemId = crypto.randomUUID();
      const object = await scope.createObject({
        type: 'project',
        canonicalName,
        metadata: { agent_suggestion_item_id: itemId },
        actor,
      });
      return { itemId, object };
    };
    const untouched = await create('Untouched project');
    const used = await create('Used project');
    await scope.updateObject(used.object.id, { status: 'active' }, actor);

    await expect(
      scope.archiveSuggestionCreatedObjectIfUnadopted(untouched.itemId, actor),
    ).resolves.toBe('archived');
    await expect(scope.archiveSuggestionCreatedObjectIfUnadopted(used.itemId, actor)).resolves.toBe(
      'adopted',
    );
  });
});

describe('proposals that repeat a name', () => {
  it('fails the item with a reason a person can act on', async () => {
    const scope = withTeam(fixture.db, teamId, USER_ID);
    const bundle = await scope.suggestions.createOrMergeSuggestionBundle({
      source: 'background',
      title: 'Track the client',
      dedupeKey: 'repeat-name',
      items: [
        {
          operation: 'create',
          targetKind: 'object',
          title: 'Northwind',
          dedupeKey: 'repeat-name:item',
          proposedPayload: { type: 'company', canonicalName: 'Northwind' },
        },
      ],
    });
    await scope.objects.createObject({ type: 'company', canonicalName: 'Northwind', actor });

    await expect(scope.suggestions.acceptSuggestionItem(bundle.items[0]?.id ?? '')).rejects.toThrow(
      'already exists',
    );
    const [failed] = await scope.suggestions.listSuggestions({ status: 'failed' });
    expect(failed?.items[0]?.failureReason).toContain('already exists');
  });
});

describe('paging rows from one millisecond', () => {
  const pageThrough = async (
    load: (cursor: string | null) => Promise<{ items: { id: string }[]; next: string | null }>,
  ) => {
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await load(cursor);
      seen.push(...page.items.map((item) => item.id));
      cursor = page.next;
    } while (cursor && seen.length < 20);
    return seen;
  };

  it('returns every note, newest first, and tells the detail page where older ones start', async () => {
    const { db } = fixture;
    const scope = withTeam(db, teamId, USER_ID).objects;
    const object = await scope.createObject({ type: 'project', canonicalName: 'Notes', actor });
    await db.execute(sql`
      INSERT INTO object_notes (team_id, entity_id, author_user_id, body, created_at)
      SELECT ${teamId}::uuid, ${object.id}::uuid, ${USER_ID}::uuid, 'Note ' || n,
        '2026-07-15T09:00:00Z'::timestamptz + n * interval '1 microsecond'
      FROM generate_series(1, 103) AS n`);

    const detail = await scope.getObject(object.id);
    expect(detail?.notes.map((note) => note.body)).toEqual(
      Array.from({ length: 100 }, (_, index) => `Note ${String(index + 4)}`),
    );
    expect(detail?.commentCount).toBe(103);
    const older = await scope.getObjectSectionPage(object.id, 'notes', {
      cursor: detail?.olderNotesCursor ?? null,
    });
    expect(older?.items.map((note) => (note as { body: string }).body)).toEqual([
      'Note 3',
      'Note 2',
      'Note 1',
    ]);
    expect(older?.nextCursor).toBeNull();
  });

  it('returns every object, fact and captured event', async () => {
    const { db } = fixture;
    const scope = withTeam(db, teamId, USER_ID);
    const object = await scope.objects.createObject({
      type: 'project',
      canonicalName: 'Paging hub',
      actor,
    });
    await db.execute(sql`
      WITH events AS (
        INSERT INTO raw_events (team_id, source, content_text, visibility, occurred_at)
        SELECT ${teamId}::uuid, 'integration', 'Update ' || n, 'team',
          '2026-07-15T09:00:00Z'::timestamptz + n * interval '1 microsecond'
        FROM generate_series(1, 5) AS n
        RETURNING id
      ), new_facts AS (
        INSERT INTO facts (team_id, raw_event_id, statement, confidence, model_version)
        SELECT ${teamId}::uuid, id, 'A fact', 0.9, 'test' FROM events
        RETURNING id
      )
      INSERT INTO fact_entities (fact_id, entity_id, role)
      SELECT id, ${object.id}::uuid, 'subject' FROM new_facts`);
    await db.execute(sql`
      INSERT INTO entities (team_id, type, canonical_name, updated_at)
      SELECT ${teamId}::uuid, 'topic', 'Topic ' || n,
        '2026-07-15T09:00:00Z'::timestamptz + n * interval '1 microsecond'
      FROM generate_series(1, 5) AS n`);

    for (const section of ['facts', 'events'] as const) {
      const seen = await pageThrough(async (cursor) => {
        const page = await scope.objects.getObjectSectionPage(object.id, section, {
          cursor,
          limit: 2,
        });
        return { items: page?.items as { id: string }[], next: page?.nextCursor ?? null };
      });
      expect([section, new Set(seen).size, seen.length]).toEqual([section, 5, 5]);
    }
    const events = await pageThrough(async (cursor) => {
      const page = await scope.timeline.listEventsPage({ cursor, limit: 2, source: 'integration' });
      return { items: page.items, next: page.nextCursor };
    });
    expect([new Set(events).size, events.length]).toEqual([5, 5]);
    const topics = await pageThrough(async (cursor) => {
      const items = await scope.objects.listObjects({ type: 'topic', limit: 2, cursor });
      const last = items.at(-1);
      return {
        items,
        next:
          last && items.length === 2
            ? encodeCursor({ at: last.updatedAt.toISOString(), id: last.id })
            : null,
      };
    });
    expect([new Set(topics).size, topics.length]).toEqual([5, 5]);
  });
});
