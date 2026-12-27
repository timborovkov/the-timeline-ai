import type { PGlite } from '@electric-sql/pglite';
import type { Db } from '@timeline/db';
import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterAll, afterEach, beforeAll, beforeEach, describe, it } from 'bun:test';
import { z } from 'zod';

import type { ChatStructuredInput, ChatStructuredResult } from '#src/llm/chat.js';
import type { ResettablePGliteTestDb } from '#src/test/pglite.js';
/**
 * Real-DB integration tests for workspace objects. This module owns a large
 * part of the product contract: object CRUD, audit rows, notes, suggestions,
 * notifications, chat sessions, and team/user isolation. These tests exercise
 * persisted behavior through `withTeam(...).objects`, not private helpers.
 */

const qdrantFakes = vi.hoisted(() => ({
  deletePoints: vi.fn().mockResolvedValue(undefined),
  deletePointsForSource: vi.fn().mockResolvedValue(undefined),
  getQdrantClient: vi.fn(),
}));

await vi.mock(
  import.meta.resolve('#src/conversation-surfaces/runtime.js'),
  () => ({
    acceptDirectAgentTurn: vi.fn().mockResolvedValue({
      status: 'queued',
      turnId: '00000000-0000-4000-8000-000000000001',
      sessionId: '00000000-0000-4000-8000-000000000002',
    }),
  }),
  () => import('#src/conversation-surfaces/runtime.js'),
);
await vi.mock(
  import.meta.resolve('#src/queue/queues.js'),
  async () => ({
    ...(await import('#src/queue/queues.js')),
    enqueueObjectEmbedJob: vi.fn().mockResolvedValue(undefined),
    enqueueEntityEmbedJob: vi.fn().mockResolvedValue(undefined),
    enqueueObjectNoteEmbedJob: vi.fn().mockResolvedValue(undefined),
    enqueueObjectChangeEmbedJob: vi.fn().mockResolvedValue(undefined),
    enqueueCalendarEventEmbedJob: vi.fn().mockResolvedValue(undefined),
    enqueueObjectSummaryJob: vi.fn().mockResolvedValue({ enqueued: true, jobId: 'summary-job' }),
    enqueueTaskCategoryJob: vi.fn().mockResolvedValue({ enqueued: true, jobId: 'category-job' }),
  }),
  () => import('#src/queue/queues.js'),
);
await vi.mock(
  import.meta.resolve('#src/qdrant/client.js'),
  () => ({
    getQdrantClient: qdrantFakes.getQdrantClient,
  }),
  () => import('#src/qdrant/client.js'),
);

const {
  agentSuggestionEvidence,
  agentSuggestionItems,
  agentSuggestions,
  artifactClusterMembers,
  artifactClusters,
  artifactEvidenceAssociations,
  boardItemChanges,
  boardItems,
  calendarEventEntities,
  calendarEvents,
  documents,
  documentChunks,
  documentVersions,
  chatMessages,
  chatSessions,
  chatSurfaceSessionLinks,
  chatSurfaceTurns,
  entities,
  entityRelationships,
  factEntities,
  facts,
  objectChanges,
  objectIdentityFacets,
  objectNotes,
  objectNoteMentions,
  objectSummaries,
  objectSummaryRuns,
  notifications,
  rawEvents,
  reconciliationEvidence,
  reconciliationEvidenceAnchors,
  reconciliationOutputs,
  reconciliationRuns,
  userPins,
  integrations,
  integrationSelections,
} = await import('@timeline/db');
const { and, eq, inArray, or } = await import('drizzle-orm');
const { drizzle } = await import('drizzle-orm/pglite');
const { acceptDirectAgentTurn } = await import('#src/conversation-surfaces/runtime.js');
const { resetEnvForTests } = await import('#src/env.js');
const { chatStructured } = await import('#src/llm/chat.js');
const { BillingAdmissionError } = await import('#src/billing/errors.js');
const { TimelineAiError } = await import('#src/llm/errors.js');
const { buildObjectDirectWriteSourceContext } = await import('#src/objects/index.js');
const {
  generateAndStoreObjectSummary,
  invalidateObjectSummariesForRawEvent,
  listSummariesWithHiddenSources,
  removeAndRebuildSummary,
} = await import('#src/objects/summaries.js');
const { TIMELINE_MODELS } = await import('#src/llm/models.js');
const { encodeCursor } = await import('#src/pagination.js');
const queue = await import('#src/queue/queues.js');
const { withTeam } = await import('#src/team-scope.js');
const { createResettablePGliteTestDb } = await import('#src/test/pglite.js');

type AnyDb = Db;

const TEAM_A = '11111111-1111-1111-1111-111111111111';
const TEAM_B = '22222222-2222-2222-2222-222222222222';
const USER_OWNER = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const USER_MEMBER = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const USER_OTHER_TEAM = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
const OPENROUTER_API_KEY_BACKUP = process.env.OPENROUTER_API_KEY;
const OPENROUTER_BASE_URL_BACKUP = process.env.OPENROUTER_BASE_URL;

let pg: PGlite;
let db: AnyDb;
let testDb: ResettablePGliteTestDb;

async function flushBackgroundWork(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function seedWorkspace(target: PGlite): Promise<void> {
  await target.exec(`
    INSERT INTO teams (id, slug, name)
    VALUES
      ('${TEAM_A}', 'team-a', 'Team A'),
      ('${TEAM_B}', 'team-b', 'Team B');

    INSERT INTO users (id, email)
    VALUES
      ('${USER_OWNER}', 'owner@test.local'),
      ('${USER_MEMBER}', 'member@test.local'),
      ('${USER_OTHER_TEAM}', 'other@test.local');

    INSERT INTO team_members (team_id, user_id, role)
    VALUES
      ('${TEAM_A}', '${USER_OWNER}', 'owner'),
      ('${TEAM_A}', '${USER_MEMBER}', 'member'),
      ('${TEAM_B}', '${USER_OTHER_TEAM}', 'owner');
  `);
}

beforeAll(async () => {
  testDb = await createResettablePGliteTestDb(seedWorkspace);
  pg = testDb.pg;
  db = drizzle(pg) as unknown as AnyDb;
}, 60_000);

beforeEach(async () => {
  vi.clearAllMocks();
  qdrantFakes.getQdrantClient.mockReturnValue({
    deletePoints: qdrantFakes.deletePoints,
    deletePointsForSource: qdrantFakes.deletePointsForSource,
  });
  await testDb.reset();
});

afterEach(async () => {
  if (OPENROUTER_API_KEY_BACKUP === undefined) delete process.env.OPENROUTER_API_KEY;
  else process.env.OPENROUTER_API_KEY = OPENROUTER_API_KEY_BACKUP;
  if (OPENROUTER_BASE_URL_BACKUP === undefined) delete process.env.OPENROUTER_BASE_URL;
  else process.env.OPENROUTER_BASE_URL = OPENROUTER_BASE_URL_BACKUP;
  resetEnvForTests();
  await flushBackgroundWork();
});

afterAll(async () => {
  await testDb.close();
});

async function upsertObjectSummary(values: typeof objectSummaries.$inferInsert): Promise<void> {
  await db
    .insert(objectSummaries)
    .values(values)
    .onConflictDoUpdate({
      target: [objectSummaries.teamId, objectSummaries.entityId],
      set: values,
    });
}

async function withHistoricalLegacyObjectProvenance<T>(fn: () => Promise<T>): Promise<T> {
  await pg.exec(`
    ALTER TABLE entities DISABLE TRIGGER entities_legacy_provenance_write_guard;
    ALTER TABLE object_changes DROP CONSTRAINT object_changes_legacy_source_event_id_null_chk;
  `);
  try {
    return await fn();
  } finally {
    await pg.exec(`
      ALTER TABLE entities ENABLE TRIGGER entities_legacy_provenance_write_guard;
      ALTER TABLE object_changes ADD CONSTRAINT object_changes_legacy_source_event_id_null_chk CHECK (source_event_id IS NULL) NOT VALID;
    `);
  }
}

describe('object scope — team ownership and audit behavior', () => {
  it('keeps object pins per user and supports every workspace object type', async () => {
    const owner = withTeam(db, TEAM_A, USER_OWNER);
    const member = withTeam(db, TEAM_A, USER_MEMBER);
    const otherTeam = withTeam(db, TEAM_B, USER_OTHER_TEAM);
    const task = await owner.objects.createObject({
      type: 'task',
      canonicalName: 'Pinned follow-up',
      actor: { kind: 'user', userId: USER_OWNER },
    });

    await expect(owner.pins.pin({ kind: 'object', key: task.id })).resolves.toEqual(
      expect.objectContaining({ title: 'Pinned follow-up' }),
    );
    await expect(owner.pins.isPinned({ kind: 'object', key: task.id })).resolves.toBe(true);
    await expect(owner.pins.list()).resolves.toMatchObject({
      items: [
        expect.objectContaining({
          target: { kind: 'object', key: task.id },
          title: 'Pinned follow-up',
        }),
      ],
    });
    await expect(member.pins.isPinned({ kind: 'object', key: task.id })).resolves.toBe(false);
    await expect(member.pins.list()).resolves.toMatchObject({ items: [] });
    await expect(otherTeam.pins.pin({ kind: 'object', key: task.id })).rejects.toThrow(
      'Pinned item not available',
    );

    await owner.objects.archiveObject(task.id, { kind: 'user', userId: USER_OWNER });
    await expect(owner.pins.list()).resolves.toMatchObject({ items: [] });
    await db.update(entities).set({ archivedAt: null }).where(eq(entities.id, task.id));
    await expect(owner.pins.list()).resolves.toMatchObject({
      items: [expect.objectContaining({ target: { kind: 'object', key: task.id } })],
    });
    await expect(owner.pins.unpin({ kind: 'object', key: task.id })).resolves.toBe(true);
    await expect(owner.pins.isPinned({ kind: 'object', key: task.id })).resolves.toBe(false);
  });

  it('orders one mixed personal collection, paginates deterministically, and cleans hard deletes', async () => {
    const workspace = withTeam(db, TEAM_A, USER_OWNER);
    const rows = await Promise.all(
      ['Alpha', 'Beta', 'Gamma'].map((canonicalName) =>
        workspace.objects.createObject({
          type: 'project',
          canonicalName,
          actor: { kind: 'user', userId: USER_OWNER },
        }),
      ),
    );
    const [alpha, beta, gamma] = rows;
    if (!alpha || !beta || !gamma) throw new Error('expected objects');

    const alphaPin = await workspace.pins.pin({ kind: 'object', key: alpha.id });
    await workspace.pins.pin({ kind: 'object', key: beta.id });
    await workspace.pins.pin({ kind: 'object', key: gamma.id });
    await workspace.pins.pin({ kind: 'object', key: gamma.id });
    await expect(workspace.pins.list()).resolves.toMatchObject({
      items: [{ title: 'Gamma' }, { title: 'Beta' }, { title: 'Alpha' }],
    });

    const firstPage = await workspace.pins.list({ limit: 2 });
    expect(firstPage.items.map((item) => item.title)).toEqual(['Gamma', 'Beta']);
    expect(firstPage.nextCursor).toEqual(expect.any(String));
    const secondPage = await workspace.pins.list({ limit: 2, cursor: firstPage.nextCursor });
    expect(secondPage.items.map((item) => item.title)).toEqual(['Alpha']);
    expect(secondPage.nextCursor).toBeNull();

    const gammaPin = firstPage.items[0];
    if (!gammaPin) throw new Error('expected gamma pin');
    await expect(
      workspace.pins.move({ pinId: alphaPin.pinId, beforePinId: gammaPin.pinId }),
    ).resolves.toBe(true);
    await expect(workspace.pins.list()).resolves.toMatchObject({
      items: [{ title: 'Alpha' }, { title: 'Gamma' }, { title: 'Beta' }],
    });

    await db.update(entities).set({ archivedAt: new Date() }).where(eq(entities.id, gamma.id));
    const visiblePage = await workspace.pins.list({ limit: 2 });
    expect(visiblePage.items.map((item) => item.title)).toEqual(['Alpha', 'Beta']);
    expect(visiblePage.nextCursor).toBeNull();

    await db.delete(entities).where(eq(entities.id, alpha.id));
    const remainingPins = await db.select().from(userPins).where(eq(userPins.userId, USER_OWNER));
    expect(remainingPins.some((pin) => pin.targetKey === alpha.id)).toBe(false);
  });

  it('scans every timeline pin page when pruning moments whose source evidence is gone', async () => {
    const workspace = withTeam(db, TEAM_A, USER_OWNER);
    await db.insert(userPins).values([
      {
        teamId: TEAM_A,
        userId: USER_OWNER,
        targetKind: 'timeline_moment',
        targetKey: 'moment:telegram:chat-a:2026-06-27:18:00',
        sortKey: 0n,
      },
      {
        teamId: TEAM_A,
        userId: USER_OWNER,
        targetKind: 'timeline_moment',
        targetKey: 'moment:telegram:chat-b:2026-06-27:18:00',
        sortKey: 1024n,
      },
    ]);

    await expect(workspace.pins.pruneDeletedTimelineMomentPins(1)).resolves.toBe(2);
    await expect(
      db.select().from(userPins).where(eq(userPins.targetKind, 'timeline_moment')),
    ).resolves.toEqual([]);
  });

  it('builds direct-write source context from private evidence visibility', async () => {
    const [raw] = await db
      .insert(rawEvents)
      .values({
        teamId: TEAM_A,
        authorUserId: USER_OWNER,
        source: 'integration',
        contentText: 'Private Sentry incident context',
        occurredAt: new Date('2026-07-01T10:00:00.000Z'),
        visibility: 'private',
        visibilityOwnerUserId: USER_OWNER,
        sourceMetadata: {
          provider: 'sentry',
          source_payload_ref: 'sentry://incident/raw-1',
        },
      })
      .returning({ id: rawEvents.id });
    if (!raw) throw new Error('expected raw event');

    const [evidence] = await db
      .insert(reconciliationEvidence)
      .values({
        teamId: TEAM_A,
        rawEventId: raw.id,
        sourcePayloadRef: 'sentry://incident/evidence-1',
        source: 'integration',
        provider: 'sentry',
        externalObjectId: 'INC-1',
        externalEventId: 'INC-1:update',
        eventType: 'sentry.issue',
        occurredAt: new Date('2026-07-01T10:00:00.000Z'),
        visibility: 'private',
        visibilityOwnerUserId: USER_OWNER,
        actor: {},
        contentDigest: 'sentry-private-digest',
        normalizerVersion: 'test-normalizer',
        replayState: 'full',
        dedupeKey: 'sentry-private-dedupe',
      })
      .returning({ id: reconciliationEvidence.id });
    if (!evidence) throw new Error('expected evidence');

    const firstContext = await buildObjectDirectWriteSourceContext({
      db,
      teamId: TEAM_A,
      sourceRawEventId: raw.id,
    });
    expect(firstContext).toEqual({
      sourceRefs: [
        {
          source: 'integration',
          rawEventId: raw.id,
          sourcePayloadRef: 'sentry://incident/raw-1',
        },
      ],
      sourcePayloadRefs: ['sentry://incident/evidence-1', 'sentry://incident/raw-1'],
      visibility: 'private',
      visibilityOwnerUserId: USER_OWNER,
      visibilityUserIds: null,
    });
    expect(firstContext.sourceRefs[0]).not.toHaveProperty('evidenceId');

    await db.insert(reconciliationEvidence).values({
      teamId: TEAM_A,
      rawEventId: raw.id,
      sourcePayloadRef: 'sentry://incident/evidence-2',
      source: 'integration',
      provider: 'sentry',
      externalObjectId: 'INC-1',
      externalEventId: 'INC-1:update:v2',
      eventType: 'sentry.issue',
      occurredAt: new Date('2026-07-01T10:00:00.000Z'),
      visibility: 'private',
      visibilityOwnerUserId: USER_OWNER,
      actor: {},
      contentDigest: 'sentry-private-digest-v2',
      normalizerVersion: 'test-normalizer-v2',
      replayState: 'full',
      dedupeKey: 'sentry-private-dedupe-v2',
    });

    const secondContext = await buildObjectDirectWriteSourceContext({
      db,
      teamId: TEAM_A,
      sourceRawEventId: raw.id,
    });
    expect(secondContext.sourceRefs).toEqual(firstContext.sourceRefs);
    expect(secondContext.sourceRefs[0]).not.toHaveProperty('evidenceId');
  });

  it('falls back to raw-event visibility when direct-write evidence is absent', async () => {
    const [raw] = await db
      .insert(rawEvents)
      .values({
        teamId: TEAM_A,
        authorUserId: USER_OWNER,
        source: 'integration',
        contentText: 'Monday item assigned to selected users',
        occurredAt: new Date('2026-07-01T10:05:00.000Z'),
        visibility: 'specific_users',
        visibilityUserIds: [USER_OWNER, USER_MEMBER],
        sourceMetadata: {
          provider: 'monday',
          sourcePayloadRef: 'monday://board/42/item/7',
        },
      })
      .returning({ id: rawEvents.id });
    if (!raw) throw new Error('expected raw event');

    await expect(
      buildObjectDirectWriteSourceContext({
        db,
        teamId: TEAM_A,
        sourceRawEventId: raw.id,
      }),
    ).resolves.toEqual({
      sourceRefs: [
        {
          source: 'integration',
          rawEventId: raw.id,
          sourcePayloadRef: 'monday://board/42/item/7',
        },
      ],
      sourcePayloadRefs: ['monday://board/42/item/7'],
      visibility: 'specific_users',
      visibilityOwnerUserId: null,
      visibilityUserIds: [USER_OWNER, USER_MEMBER],
    });
  });

  it('rejects direct-write source refs that are missing from the scoped team', async () => {
    const [otherTeamRaw] = await db
      .insert(rawEvents)
      .values({
        teamId: TEAM_B,
        authorUserId: USER_OTHER_TEAM,
        source: 'integration',
        contentText: 'Other team source event',
        occurredAt: new Date('2026-07-01T10:10:00.000Z'),
        visibility: 'team',
        sourceMetadata: {
          provider: 'sentry',
          source_payload_ref: 'sentry://other-team/incident',
        },
      })
      .returning({ id: rawEvents.id });
    if (!otherTeamRaw) throw new Error('expected raw event');

    await expect(
      buildObjectDirectWriteSourceContext({
        db,
        teamId: TEAM_A,
        sourceRawEventId: otherTeamRaw.id,
      }),
    ).rejects.toThrow('Source raw event not found for team');

    await expect(
      buildObjectDirectWriteSourceContext({
        db,
        teamId: TEAM_A,
        sourceRawEventId: '99999999-9999-4999-8999-999999999999',
      }),
    ).rejects.toThrow('Source raw event not found for team');
  });

  it('rejects direct-write source refs without a replay payload ref', async () => {
    const [raw] = await db
      .insert(rawEvents)
      .values({
        teamId: TEAM_A,
        authorUserId: USER_OWNER,
        source: 'integration',
        contentText: 'Legacy source event without replay metadata',
        occurredAt: new Date('2026-07-01T10:20:00.000Z'),
        visibility: 'team',
        sourceMetadata: { provider: 'legacy' },
      })
      .returning({ id: rawEvents.id });
    if (!raw) throw new Error('expected raw event');

    await expect(
      buildObjectDirectWriteSourceContext({
        db,
        teamId: TEAM_A,
        sourceRawEventId: raw.id,
      }),
    ).rejects.toThrow('Source raw event is missing a replay payload ref');
  });

  it('rejects owner and assignee values that are not members of the scoped team', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;

    await expect(
      scope.createObject({
        type: 'task',
        canonicalName: 'Leaky assignment',
        ownerUserId: USER_OTHER_TEAM,
        actor: { kind: 'user', userId: USER_OWNER },
      }),
    ).rejects.toThrow('Referenced user is not a member of this team');

    const object = await scope.createObject({
      type: 'task',
      canonicalName: 'Scoped assignment',
      actor: { kind: 'user', userId: USER_OWNER },
    });

    await expect(
      scope.updateObject(
        object.id,
        { assigneeUserId: USER_OTHER_TEAM },
        { kind: 'user', userId: USER_OWNER },
      ),
    ).rejects.toThrow('Referenced user is not a member of this team');
  });

  it('creates agent actor objects without canonical legacy provenance fields', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;

    const object = await scope.createObject({
      type: 'task',
      canonicalName: 'Follow up on approved chat command',
      actor: { kind: 'agent', userId: USER_OWNER },
    });

    expect(object.status).toBe('open');
    expect(object.agentSuggested).toBe(false);

    const [entityRow] = await db
      .select({ sourceEventId: entities.sourceEventId })
      .from(entities)
      .where(eq(entities.id, object.id));
    expect(entityRow?.sourceEventId).toBeNull();

    const rows = await db.select().from(objectChanges).where(eq(objectChanges.entityId, object.id));

    expect(rows).toEqual([
      expect.objectContaining({
        status: 'applied',
        sourceEventId: null,
      }),
    ]);

    const outputs = await db
      .select()
      .from(reconciliationOutputs)
      .where(eq(reconciliationOutputs.targetId, object.id));
    expect(outputs).toHaveLength(1);
    expect(outputs[0]).toMatchObject({
      outputKind: 'direct_write',
      targetKind: 'object',
      operation: 'create',
      status: 'applied',
      requiresApproval: false,
      visibility: 'team',
      visibilityFloor: 'team',
    });
    const createSourceRefs = outputs[0]?.sourceRefs as
      { source?: string; rawEventId?: string; sourcePayloadRef?: string | null }[] | undefined;
    const createSourceRef = createSourceRefs?.[0];
    expect(createSourceRef?.source).toBe('system');
    expect(typeof createSourceRef?.rawEventId).toBe('string');
    expect(createSourceRef?.sourcePayloadRef).toMatch(
      /^inline:\/\/timeline\/system\/object_create\//,
    );
    expect(outputs[0]?.sourcePayloadRefs).toEqual([
      expect.stringMatching(/^inline:\/\/timeline\/system\/object_create\//),
    ]);
    expect(outputs[0]?.payload).toMatchObject({
      source: 'system',
      system_event_kind: 'object_create',
      object_type: 'task',
      canonical_name: 'Follow up on approved chat command',
      actor_kind: 'agent',
      actor_user_id: USER_OWNER,
    });
    expect(outputs[0]?.authorityDecision).toMatchObject({
      decision: 'direct_write',
      authority_decision: 'direct',
      source: 'system',
      target_kind: 'object',
      target_field: '__create__',
    });

    const output = outputs[0];
    if (!output) throw new Error('Expected object create reconciliation output');
    const runs = await db
      .select()
      .from(reconciliationRuns)
      .where(eq(reconciliationRuns.id, output.runId));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      trigger: 'raw_event',
      scope: 'object_direct_write',
      status: 'completed',
    });
  });

  it('does not expose legacy agentSuggested flags on object read models', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const object = await scope.createObject({
      type: 'task',
      canonicalName: 'Legacy suggested canonical row',
      actor: { kind: 'user', userId: USER_OWNER },
    });

    await withHistoricalLegacyObjectProvenance(async () => {
      await db
        .update(entities)
        .set({ agentSuggested: true, status: 'suggested' })
        .where(eq(entities.id, object.id));
    });

    await expect(scope.getObject(object.id)).resolves.toMatchObject({
      id: object.id,
      status: 'suggested',
      agentSuggested: false,
    });
    await expect(scope.listObjects({ id: object.id })).resolves.toEqual([
      expect.objectContaining({
        id: object.id,
        status: 'suggested',
        agentSuggested: false,
      }),
    ]);
  });

  it('writes one timeline event and one object change for a real update, but none for a no-op', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const object = await scope.createObject({
      type: 'task',
      canonicalName: 'Prepare launch review',
      status: 'todo',
      actor: { kind: 'user', userId: USER_OWNER },
    });

    const noOp = await scope.updateObject(
      object.id,
      { metadata: {}, status: 'todo' },
      { kind: 'user', userId: USER_OWNER },
    );
    expect(noOp.changedFields).toEqual([]);
    const outputsAfterNoOp = await db
      .select()
      .from(reconciliationOutputs)
      .where(eq(reconciliationOutputs.targetId, object.id));
    expect(outputsAfterNoOp).toHaveLength(1);
    expect(outputsAfterNoOp[0]?.operation).toBe('create');

    const update = await scope.updateObject(
      object.id,
      { status: 'done' },
      { kind: 'user', userId: USER_OWNER },
    );
    expect(update.changedFields).toEqual(['status']);

    const events = await db
      .select()
      .from(rawEvents)
      .where(eq(rawEvents.teamId, TEAM_A))
      .orderBy(rawEvents.createdAt);
    const eventKinds = events.map(
      (event) => (event.sourceMetadata as { kind?: string } | null)?.kind,
    );
    expect(eventKinds.filter((kind) => kind === 'object_create')).toHaveLength(1);
    expect(eventKinds.filter((kind) => kind === 'object_update')).toHaveLength(1);
    const updateEvent = events.find(
      (event) => (event.sourceMetadata as { kind?: string } | null)?.kind === 'object_update',
    );
    expect(updateEvent?.id).toEqual(expect.any(String));

    const evidence = await db
      .select()
      .from(reconciliationEvidence)
      .where(
        inArray(
          reconciliationEvidence.rawEventId,
          events.map((event) => event.id),
        ),
      )
      .orderBy(reconciliationEvidence.eventType);
    expect(evidence).toEqual([
      expect.objectContaining({
        source: 'system',
        provider: 'system',
        externalObjectId: object.id,
        eventType: 'system.object_create',
        replayState: 'full',
      }),
      expect.objectContaining({
        source: 'system',
        provider: 'system',
        externalObjectId: object.id,
        eventType: 'system.object_update',
        replayState: 'full',
      }),
    ]);
    expect(evidence[0]?.sourcePayloadRef).toMatch(/^inline:\/\/timeline\/system\/object_create\//);
    expect(evidence[1]?.sourcePayloadRef).toMatch(/^inline:\/\/timeline\/system\/object_update\//);
    expect(evidence[0]?.payloadDigest).toEqual(expect.stringMatching(/^sha256:[0-9a-f]{64}$/));
    expect(evidence[1]?.payloadDigest).toEqual(expect.stringMatching(/^sha256:[0-9a-f]{64}$/));
    const updateMetadata = updateEvent?.sourceMetadata as Record<string, unknown> | undefined;
    expect(updateMetadata?.payload_digest).toEqual(expect.stringMatching(/^sha256:[0-9a-f]{64}$/));
    expect(updateMetadata).toMatchObject({
      source_snapshot_kind: 'system_direct_write_event',
      source_snapshot_version: 'system-direct-write-source-snapshot-2026-06',
      changed_fields: ['status'],
      source_snapshot: {
        event_kind: 'object_update',
        entity_id: object.id,
        changes: [
          expect.objectContaining({
            field: 'status',
            previousValue: 'todo',
            newValue: 'done',
          }),
        ],
      },
    });

    const anchors = await db
      .select()
      .from(reconciliationEvidenceAnchors)
      .where(
        inArray(
          reconciliationEvidenceAnchors.evidenceId,
          evidence.map((row) => row.id),
        ),
      );
    expect(anchors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          anchorType: 'object',
          anchorValue: object.id,
        }),
        expect.objectContaining({
          anchorType: 'source_object:system',
          anchorValue: object.id,
        }),
      ]),
    );

    const changes = await db
      .select()
      .from(objectChanges)
      .where(eq(objectChanges.entityId, object.id));
    expect(changes.map((change) => change.field).sort()).toEqual(['__create__', 'status']);

    const directWriteOutputs = await db
      .select()
      .from(reconciliationOutputs)
      .where(eq(reconciliationOutputs.targetId, object.id));
    expect(directWriteOutputs.map((output) => output.operation).sort()).toEqual([
      'create',
      'update',
    ]);
    const updateOutput = directWriteOutputs.find((output) => output.operation === 'update');
    expect(updateOutput).toMatchObject({
      outputKind: 'direct_write',
      targetKind: 'object',
      operation: 'update',
      status: 'applied',
      requiresApproval: false,
      visibility: 'team',
      visibilityFloor: 'team',
    });
    expect(updateOutput?.sourceRefs).toEqual([
      expect.objectContaining({
        source: 'system',
        rawEventId: updateEvent?.id,
      }),
    ]);
    expect(updateOutput?.payload).toMatchObject({
      source: 'system',
      system_event_kind: 'object_update',
      object_type: 'task',
      canonical_name: 'Prepare launch review',
      actor_kind: 'user',
      actor_user_id: USER_OWNER,
      changed_fields: ['status'],
      changes: [
        expect.objectContaining({
          field: 'status',
          previousValue: 'todo',
          newValue: 'done',
        }),
      ],
    });
    expect(updateOutput?.authorityDecision).toMatchObject({
      decision: 'direct_write',
      authority_decision: 'direct',
      source: 'system',
      target_kind: 'object',
      target_field: '__update__',
      changed_fields: ['status'],
    });
  });

  it('stores and audits a planned task date independently of the deadline', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const actor = { kind: 'user', userId: USER_OWNER } as const;
    const task = await scope.createObject({
      type: 'task',
      canonicalName: 'Investigate login issue',
      plannedDate: '2026-11-27',
      actor,
    });
    expect(task).toMatchObject({ plannedDate: '2026-11-27', dueAt: null });

    await expect(scope.updateObject(task.id, { plannedDate: '2026-02-30' }, actor)).rejects.toThrow(
      'valid calendar date',
    );
    const updated = await scope.updateObject(task.id, { plannedDate: '2026-11-30' }, actor);
    expect(updated.object).toMatchObject({ plannedDate: '2026-11-30', dueAt: null });
    expect(updated.changedFields).toEqual(['plannedDate']);
    const history = await db
      .select()
      .from(objectChanges)
      .where(eq(objectChanges.entityId, task.id));
    expect(history).toContainEqual(
      expect.objectContaining({
        field: 'plannedDate',
        previousValue: '2026-11-27',
        newValue: '2026-11-30',
        actorUserId: USER_OWNER,
      }),
    );
  });

  it('keeps a manual planned date when older evidence is replayed', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const actor = { kind: 'user', userId: USER_OWNER } as const;
    const task = await scope.createObject({
      type: 'task',
      canonicalName: 'Verify the login fix',
      plannedDate: '2026-06-05',
      actor,
    });
    await scope.updateObject(task.id, { plannedDate: '2026-06-09' }, actor);
    await expect(
      scope.updateObject(
        task.id,
        { plannedDate: '2026-06-05' },
        { kind: 'agent', userId: null },
        { plannedDateEvidence: { rawEventId: task.id, assertedAt: new Date('2026-06-01') } },
      ),
    ).rejects.toThrow('This item changed');
    expect(await scope.getObject(task.id)).toMatchObject({ plannedDate: '2026-06-09' });
  });

  it('notifies the responsible user and mirrors task due dates to the team calendar', async () => {
    const teamScope = withTeam(db, TEAM_A, USER_OWNER);
    await teamScope.calendar.upsertCalendarSettings({ defaultTimezone: 'Europe/Madrid' });
    const scope = teamScope.objects;
    const dueAt = new Date('2026-07-20T23:00:00.000Z');

    const task = await scope.createObject({
      type: 'task',
      canonicalName: 'Send renewal brief',
      assigneeUserId: USER_MEMBER,
      dueAt,
      actor: { kind: 'user', userId: USER_OWNER },
    });

    const inboxRows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.entityId, task.id));
    expect(inboxRows).toEqual([
      expect.objectContaining({
        userId: USER_MEMBER,
        kind: 'task_due',
        summary: 'Send renewal brief — Due · Jul 21, 2026',
      }),
    ]);

    let eventRows = await db.select().from(calendarEvents).where(eq(calendarEvents.teamId, TEAM_A));
    expect(eventRows).toEqual([
      expect.objectContaining({
        title: 'Due: Send renewal brief - member@test.local',
        startAt: new Date('2026-07-20T22:00:00.000Z'),
        endAt: new Date('2026-07-21T22:00:00.000Z'),
        timezone: 'Europe/Madrid',
        allDay: true,
        showAs: 'free',
        visibility: 'team',
      }),
    ]);
    expect(eventRows[0]?.metadata).toEqual(
      expect.objectContaining({ kind: 'due_date', source: 'object', entity_id: task.id }),
    );
    expect(eventRows[0]?.scheduledRawEventId).toEqual(expect.any(String));
    expect(eventRows[0]?.startAtRawEventId).toEqual(expect.any(String));

    const rawIds = [eventRows[0]?.scheduledRawEventId, eventRows[0]?.startAtRawEventId].filter(
      (id): id is string => id !== null && id !== undefined,
    );
    await scope.updateObject(task.id, { dueAt: null }, { kind: 'user', userId: USER_OWNER });
    eventRows = await db.select().from(calendarEvents).where(eq(calendarEvents.teamId, TEAM_A));
    expect(eventRows[0]?.deletedAt).toBeInstanceOf(Date);
    const afterClearInboxRows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.entityId, task.id));
    expect(afterClearInboxRows.find((row) => row.kind === 'task_due')?.readAt).toBeInstanceOf(Date);
    const rawRows = await db.select().from(rawEvents).where(eq(rawEvents.teamId, TEAM_A));
    expect(
      rawRows
        .filter((row) => rawIds.includes(row.id))
        .every((row) => (row.sourceMetadata as { deleted?: boolean }).deleted === true),
    ).toBe(true);
  });

  it('mirrors task due dates without responsible-person inbox notifications', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const dueAt = new Date('2026-07-10T09:00:00.000Z');

    const task = await scope.createObject({
      type: 'task',
      canonicalName: 'Unassigned renewal checklist',
      dueAt,
      actor: { kind: 'user', userId: USER_OWNER },
    });

    const inboxRows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.entityId, task.id));
    expect(inboxRows).toEqual([]);

    const eventRows = await db
      .select()
      .from(calendarEvents)
      .where(eq(calendarEvents.teamId, TEAM_A));
    expect(eventRows).toEqual([
      expect.objectContaining({
        title: 'Due: Unassigned renewal checklist',
        startAt: new Date('2026-07-09T21:00:00.000Z'),
        allDay: true,
        showAs: 'free',
        visibility: 'team',
      }),
    ]);
  });

  it('filters object lists by text, people, priority, and due windows', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const dueAt = new Date('2026-08-05T09:00:00.000Z');
    const matching = await scope.createObject({
      type: 'task',
      canonicalName: 'Prepare audit pilot',
      status: 'todo',
      priority: 1,
      assigneeUserId: USER_MEMBER,
      dueAt,
      metadata: { customer_region: 'Nordics' },
      actor: { kind: 'user', userId: USER_OWNER },
    });
    await scope.createObject({
      type: 'task',
      canonicalName: 'Prepare sales pilot',
      status: 'todo',
      priority: 2,
      assigneeUserId: USER_OWNER,
      dueAt: null,
      metadata: { customer_region: 'Benelux' },
      actor: { kind: 'user', userId: USER_OWNER },
    });
    await db
      .update(entities)
      .set({
        createdAt: new Date('2026-07-10T00:00:00.000Z'),
        updatedAt: new Date('2026-07-20T00:00:00.000Z'),
      })
      .where(eq(entities.id, matching.id));

    await expect(
      scope.listObjects({
        id: matching.id,
        type: 'task',
        query: 'nordics',
        priority: 1,
        assigneeUserId: USER_MEMBER,
        dueAfter: new Date('2026-08-01T00:00:00.000Z'),
        dueBefore: new Date('2026-08-06T00:00:00.000Z'),
        createdAfter: new Date('2026-07-01T00:00:00.000Z'),
        createdBefore: new Date('2026-07-31T00:00:00.000Z'),
        updatedAfter: new Date('2026-07-15T00:00:00.000Z'),
        updatedBefore: new Date('2026-07-25T00:00:00.000Z'),
      }),
    ).resolves.toEqual([expect.objectContaining({ id: matching.id })]);

    await expect(
      scope.listObjects({
        id: '00000000-0000-4000-8000-000000000000',
        type: 'task',
        query: 'nordics',
        priority: 1,
        assigneeUserId: USER_MEMBER,
      }),
    ).resolves.toEqual([]);

    await expect(
      scope.listObjects({
        id: 'not-a-uuid',
        type: 'task',
        query: 'nordics',
      }),
    ).resolves.toEqual([]);
    await expect(
      scope.countObjects({
        id: 'not-a-uuid',
        type: 'task',
        query: 'nordics',
      }),
    ).resolves.toBe(0);
    await expect(
      scope.listObjects({
        id: ['not-a-uuid', matching.id],
        type: 'task',
        query: 'nordics',
      }),
    ).resolves.toEqual([expect.objectContaining({ id: matching.id })]);

    await expect(
      scope.listObjects({
        type: 'task',
        priorityNull: true,
        dueNull: true,
      }),
    ).resolves.toEqual([]);
  });

  it('lists integration-linked objects only within the team scope', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const linked = await scope.createObject({
      type: 'task',
      canonicalName: 'Linked GitHub PR',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    await db
      .update(entities)
      .set({
        metadata: {
          integration_provider: 'github',
          integration_external_id: 'acme/app#12',
        },
      })
      .where(eq(entities.id, linked.id));
    const foreign = await withTeam(db, TEAM_B, USER_OTHER_TEAM).objects.createObject({
      type: 'task',
      canonicalName: 'Foreign GitHub PR',
      actor: { kind: 'user', userId: USER_OTHER_TEAM },
    });
    await db
      .update(entities)
      .set({
        metadata: {
          integration_provider: 'github',
          integration_external_id: 'acme/app#12',
        },
      })
      .where(eq(entities.id, foreign.id));
    await expect(
      scope.listObjectsLinkedToIntegration({
        provider: 'github',
        ids: ['acme/app#12', linked.id, foreign.id],
      }),
    ).resolves.toEqual([
      expect.objectContaining({ id: linked.id, integrationExternalId: 'acme/app#12' }),
    ]);
  });

  it('filters mixed due timestamps by workspace calendar date', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const rows = await Promise.all([
      scope.createObject({
        type: 'task',
        canonicalName: 'Yesterday canonical',
        dueAt: new Date('2026-07-19T00:00:00.000Z'),
        actor: { kind: 'user', userId: USER_OWNER },
      }),
      scope.createObject({
        type: 'task',
        canonicalName: 'Today canonical',
        dueAt: new Date('2026-07-20T00:00:00.000Z'),
        actor: { kind: 'user', userId: USER_OWNER },
      }),
      scope.createObject({
        type: 'task',
        canonicalName: 'Today workspace-local',
        dueAt: new Date('2026-07-19T22:00:00.000Z'),
        actor: { kind: 'user', userId: USER_OWNER },
      }),
    ]);

    await expect(
      scope.listObjects({
        type: 'task',
        dueDateRange: { timezone: 'Europe/Madrid', to: '2026-07-20' },
      }),
    ).resolves.toEqual([expect.objectContaining({ id: rows[0].id })]);
    await expect(
      scope.countObjects({
        type: 'task',
        dueDateRange: {
          timezone: 'Europe/Madrid',
          from: '2026-07-20',
          to: '2026-07-21',
        },
      }),
    ).resolves.toBe(2);
  });

  it('counts terminal statuses case-insensitively when requested', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const dueAt = new Date('2026-07-15T09:00:00.000Z');
    await Promise.all([
      scope.createObject({
        type: 'task',
        canonicalName: 'Completed mixed-case task',
        status: 'Done',
        dueAt,
        actor: { kind: 'user', userId: USER_OWNER },
      }),
      scope.createObject({
        type: 'task',
        canonicalName: 'Open overdue task',
        status: 'todo',
        dueAt,
        actor: { kind: 'user', userId: USER_OWNER },
      }),
    ]);

    await expect(
      scope.countObjects({
        type: 'task',
        dueBefore: new Date('2026-07-16T09:00:00.000Z'),
        statusNotCaseInsensitive: ['done', 'cancelled', 'canceled', 'shipped'],
      }),
    ).resolves.toBe(1);
  });

  it('does not mirror legacy suggested task due dates before human acceptance', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;

    const task = await scope.createObject({
      type: 'task',
      canonicalName: 'Review agent-suggested deadline',
      assigneeUserId: USER_MEMBER,
      dueAt: new Date('2026-07-11T09:00:00.000Z'),
      status: 'suggested',
      actor: { kind: 'agent', userId: null },
    });
    const [legacySuggestion] = await db
      .insert(objectChanges)
      .values({
        teamId: TEAM_A,
        entityId: task.id,
        actorKind: 'agent',
        status: 'suggested',
        field: '__create__',
        previousValue: null,
        newValue: { type: 'task', canonicalName: task.canonicalName, status: 'suggested' },
      })
      .returning({ id: objectChanges.id });

    const inboxRows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.entityId, task.id));
    expect(inboxRows).toEqual([]);
    expect(inboxRows.some((row) => row.kind === 'task_due')).toBe(false);
    await expect(
      db.select().from(calendarEvents).where(eq(calendarEvents.teamId, TEAM_A)),
    ).resolves.toEqual([]);

    await expect(
      scope.acceptObjectChange(legacySuggestion?.id ?? '', { kind: 'user', userId: USER_OWNER }),
    ).resolves.toBe(true);

    const acceptedInboxRows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.entityId, task.id));
    expect(acceptedInboxRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          userId: USER_MEMBER,
          kind: 'task_due',
          summary: 'Review agent-suggested deadline — Due · Jul 11, 2026',
        }),
      ]),
    );
    await expect(
      db.select().from(calendarEvents).where(eq(calendarEvents.teamId, TEAM_A)),
    ).resolves.toEqual([
      expect.objectContaining({
        title: 'Due: Review agent-suggested deadline - member@test.local',
      }),
    ]);
  });

  it('restores due inbox notifications when an archived task is unarchived', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const task = await scope.createObject({
      type: 'task',
      canonicalName: 'Restart archived launch task',
      assigneeUserId: USER_MEMBER,
      dueAt: new Date('2026-07-13T09:00:00.000Z'),
      actor: { kind: 'user', userId: USER_OWNER },
    });

    await scope.archiveObject(task.id, { kind: 'user', userId: USER_OWNER });
    let inboxRows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.entityId, task.id));
    expect(inboxRows.find((row) => row.kind === 'task_due')?.readAt).toBeInstanceOf(Date);

    await scope.unarchiveObject(task.id, { kind: 'user', userId: USER_OWNER });

    inboxRows = await db.select().from(notifications).where(eq(notifications.entityId, task.id));
    expect(inboxRows.filter((row) => row.kind === 'task_due' && row.readAt === null)).toEqual([
      expect.objectContaining({
        userId: USER_MEMBER,
        summary: 'Restart archived launch task — Due · Jul 13, 2026',
      }),
    ]);
    await expect(
      db.select().from(calendarEvents).where(eq(calendarEvents.teamId, TEAM_A)),
    ).resolves.toEqual([
      expect.objectContaining({
        deletedAt: null,
        title: 'Due: Restart archived launch task - member@test.local',
      }),
    ]);
  });

  it('notifies the owner when ownership changes on an unassigned due task', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const task = await scope.createObject({
      type: 'task',
      canonicalName: 'Assign owner for launch note',
      dueAt: new Date('2026-07-12T09:00:00.000Z'),
      actor: { kind: 'user', userId: USER_OWNER },
    });

    await scope.updateObject(
      task.id,
      { ownerUserId: USER_MEMBER },
      { kind: 'user', userId: USER_OWNER },
    );

    const inboxRows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.entityId, task.id));
    expect(inboxRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          userId: USER_MEMBER,
          kind: 'task_due',
          summary: 'Assign owner for launch note — Due · Jul 12, 2026',
        }),
      ]),
    );
    expect(inboxRows.filter((row) => row.kind === 'task_due')).toHaveLength(1);
    await expect(
      db.select().from(calendarEvents).where(eq(calendarEvents.teamId, TEAM_A)),
    ).resolves.toEqual([
      expect.objectContaining({
        title: 'Due: Assign owner for launch note - member@test.local',
      }),
    ]);

    await scope.updateObject(
      task.id,
      { ownerUserId: USER_OWNER },
      { kind: 'user', userId: USER_MEMBER },
    );

    const afterOwnerChangeRows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.entityId, task.id));
    expect(
      afterOwnerChangeRows.filter((row) => row.kind === 'task_due' && row.readAt === null),
    ).toEqual([
      expect.objectContaining({
        userId: USER_OWNER,
        summary: 'Assign owner for launch note — Due · Jul 12, 2026',
      }),
    ]);

    await scope.updateObject(task.id, { ownerUserId: null }, { kind: 'user', userId: USER_OWNER });

    const afterUnassignRows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.entityId, task.id));
    expect(
      afterUnassignRows.filter((row) => row.kind === 'task_due' && row.readAt === null),
    ).toEqual([]);
  });

  it('refreshes due inbox summaries when a due task is renamed', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER);
    const task = await scope.objects.createObject({
      type: 'task',
      canonicalName: 'Old launch name',
      assigneeUserId: USER_MEMBER,
      dueAt: new Date('2026-07-14T09:00:00.000Z'),
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const board = await scope.boards.createBoard({
      name: 'Rename board',
      templateKind: 'task_board',
      lanes: [{ name: 'Todo', kind: 'active' }],
    });
    await scope.boards.addBoardItem(board.id, {
      entityId: task.id,
      responsibleUserId: USER_MEMBER,
      dueAt: new Date('2026-07-15T09:00:00.000Z'),
      actor: { kind: 'user', userId: USER_OWNER },
    });

    await scope.objects.updateObject(
      task.id,
      { canonicalName: 'New launch name' },
      { kind: 'user', userId: USER_OWNER },
    );

    const inboxRows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.entityId, task.id));
    expect(
      inboxRows.find(
        (row) => row.kind === 'task_due' && row.summary === 'Old launch name — Due · Jul 14, 2026',
      )?.readAt,
    ).toBeInstanceOf(Date);
    expect(
      inboxRows.find(
        (row) => row.kind === 'board_item_due' && row.summary.includes('Old launch name'),
      )?.readAt,
    ).toBeInstanceOf(Date);
    expect(inboxRows.filter((row) => row.kind === 'task_due' && row.readAt === null)).toEqual([
      expect.objectContaining({
        summary: 'New launch name — Due · Jul 14, 2026',
      }),
    ]);
    expect(inboxRows.filter((row) => row.kind === 'board_item_due' && row.readAt === null)).toEqual(
      [
        expect.objectContaining({
          summary: 'New launch name on Rename board — Due · Jul 15, 2026',
        }),
      ],
    );
  });

  it('tombstones board item due-date calendar events when the object is archived', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER);
    const board = await scope.boards.createBoard({
      name: 'Renewal pipeline',
      templateKind: 'pipeline',
      lanes: [{ name: 'Open', kind: 'active' }],
    });
    const company = await scope.objects.createObject({
      type: 'company',
      canonicalName: 'Soft Archive LLC',
      actor: { kind: 'user', userId: USER_OWNER },
    });

    await scope.boards.addBoardItem(board.id, {
      entityId: company.id,
      responsibleUserId: USER_MEMBER,
      dueAt: new Date('2026-10-01T12:00:00.000Z'),
      actor: { kind: 'user', userId: USER_OWNER },
    });
    let eventRows = await db.select().from(calendarEvents).where(eq(calendarEvents.teamId, TEAM_A));
    const calendarEventId = eventRows[0]?.id;
    expect(eventRows[0]?.deletedAt).toBeNull();

    await scope.objects.archiveObject(company.id, { kind: 'user', userId: USER_OWNER });

    eventRows = await db.select().from(calendarEvents).where(eq(calendarEvents.teamId, TEAM_A));
    expect(eventRows[0]?.deletedAt).toBeInstanceOf(Date);
    expect(qdrantFakes.deletePointsForSource).toHaveBeenCalledWith(
      expect.objectContaining({
        teamId: TEAM_A,
        scope: 'calendar_event',
        sourceId: calendarEventId,
      }),
    );
    const inboxRows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.entityId, company.id));
    expect(inboxRows.find((row) => row.kind === 'board_item_due')?.readAt).toBeInstanceOf(Date);

    await scope.objects.unarchiveObject(company.id, { kind: 'user', userId: USER_OWNER });

    const afterUnarchiveRows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.entityId, company.id));
    expect(
      afterUnarchiveRows.filter((row) => row.kind === 'board_item_due' && row.readAt === null),
    ).toEqual([
      expect.objectContaining({
        userId: USER_MEMBER,
        summary: 'Soft Archive LLC on Renewal pipeline — Due · Oct 1, 2026',
      }),
    ]);
    eventRows = await db.select().from(calendarEvents).where(eq(calendarEvents.teamId, TEAM_A));
    expect(eventRows[0]).toEqual(
      expect.objectContaining({
        deletedAt: null,
        title: 'Due: Soft Archive LLC - member@test.local',
      }),
    );
  });
});

describe('object scope — identity facets', () => {
  it('emits direct-write outputs when identity facets are created and updated', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const person = await scope.createObject({
      type: 'person',
      canonicalName: 'Nora Acme',
      actor: { kind: 'user', userId: USER_OWNER },
    });

    const facet = await scope.createIdentityFacet({
      entityId: person.id,
      kind: 'email',
      value: 'Nora@Acme.com',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const updatedFacet = await scope.createIdentityFacet({
      entityId: person.id,
      kind: 'email',
      value: 'nora@acme.com',
      metadata: { verified: true },
      actor: { kind: 'agent', userId: USER_OWNER },
    });
    expect(updatedFacet.id).toBe(facet.id);

    const facetRows = await db
      .select()
      .from(objectIdentityFacets)
      .where(eq(objectIdentityFacets.id, facet.id));
    expect(facetRows[0]).toEqual(
      expect.objectContaining({
        entityId: person.id,
        kind: 'email',
        value: 'nora@acme.com',
        normalizedValue: 'nora@acme.com',
      }),
    );

    const changes = await db
      .select()
      .from(objectChanges)
      .where(eq(objectChanges.entityId, person.id));
    expect(changes.map((change) => change.field)).toEqual(
      expect.arrayContaining(['__identity_facet_create__', '__identity_facet_update__']),
    );
    expect(
      changes
        .filter((change) =>
          ['__identity_facet_create__', '__identity_facet_update__'].includes(change.field),
        )
        .every((change) => change.sourceEventId === null),
    ).toBe(true);

    const outputs = await db
      .select()
      .from(reconciliationOutputs)
      .where(eq(reconciliationOutputs.targetId, facet.id));
    expect(outputs.map((output) => output.operation).sort()).toEqual(['create', 'update']);
    for (const output of outputs) {
      expect(output).toEqual(
        expect.objectContaining({
          outputKind: 'direct_write',
          targetKind: 'identity_facet',
          targetId: facet.id,
          status: 'applied',
          requiresApproval: false,
          visibility: 'team',
          visibilityFloor: 'team',
        }),
      );
      expect(Array.isArray(output.sourceRefs)).toBe(true);
      const [sourceRef] = output.sourceRefs as unknown[];
      const sourceRefRecord =
        sourceRef && typeof sourceRef === 'object' ? (sourceRef as Record<string, unknown>) : {};
      expect(sourceRefRecord.source).toBe('system');
      expect(typeof sourceRefRecord.rawEventId).toBe('string');
      expect(sourceRefRecord.evidenceId).toBeUndefined();
      expect(sourceRefRecord.sourcePayloadRef).toEqual(
        expect.stringMatching(/^inline:\/\/timeline\/system\/identity_facet_/),
      );
      expect(output.sourcePayloadRefs).toEqual([
        expect.stringMatching(/^inline:\/\/timeline\/system\/identity_facet_/),
      ]);
    }

    const createOutput = outputs.find((output) => output.operation === 'create');
    expect(createOutput?.payload).toEqual(
      expect.objectContaining({
        system_event_kind: 'identity_facet_create',
        entity_id: person.id,
        identity_facet_id: facet.id,
        identity_facet_kind: 'email',
        value: 'Nora@Acme.com',
        normalized_value: 'nora@acme.com',
        actor_kind: 'user',
        actor_user_id: USER_OWNER,
      }),
    );
    const updateOutput = outputs.find((output) => output.operation === 'update');
    expect(updateOutput?.payload).toEqual(
      expect.objectContaining({
        system_event_kind: 'identity_facet_update',
        entity_id: person.id,
        identity_facet_id: facet.id,
        identity_facet_kind: 'email',
        value: 'nora@acme.com',
        normalized_value: 'nora@acme.com',
        actor_kind: 'agent',
        actor_user_id: USER_OWNER,
        previous: expect.objectContaining({
          value: 'Nora@Acme.com',
          normalized_value: 'nora@acme.com',
        }) as unknown,
      }),
    );
  });
});

describe('object scope — notes and suggestions', () => {
  it('keeps note edits and deletes author-only, including direct action-style calls', async () => {
    const ownerScope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const memberScope = withTeam(db, TEAM_A, USER_MEMBER).objects;
    const object = await ownerScope.createObject({
      type: 'project',
      canonicalName: 'Customer rollout',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const note = await ownerScope.createNote({
      entityId: object.id,
      body: 'Original rollout note',
      authorUserId: USER_OWNER,
    });
    const noteOutputsAfterCreate = await db
      .select()
      .from(reconciliationOutputs)
      .where(eq(reconciliationOutputs.targetId, note.id));
    expect(noteOutputsAfterCreate).toHaveLength(1);
    expect(noteOutputsAfterCreate[0]).toEqual(
      expect.objectContaining({
        outputKind: 'direct_write',
        targetKind: 'object_note',
        operation: 'create',
        status: 'applied',
        requiresApproval: false,
        visibility: 'team',
        visibilityFloor: 'team',
      }),
    );
    expect(noteOutputsAfterCreate[0]?.payload).toEqual(
      expect.objectContaining({
        source: 'system',
        system_event_kind: 'object_note_create',
        entity_id: object.id,
        note_id: note.id,
        body: 'Original rollout note',
      }),
    );

    await expect(
      memberScope.updateNote({
        noteId: note.id,
        body: 'Hijacked note',
        actorUserId: USER_MEMBER,
      }),
    ).resolves.toBe(false);
    await expect(
      memberScope.deleteNote({ noteId: note.id, actorUserId: USER_MEMBER }),
    ).resolves.toBe(false);
    const noteOutputsAfterUnauthorizedAttempts = await db
      .select()
      .from(reconciliationOutputs)
      .where(eq(reconciliationOutputs.targetId, note.id));
    expect(noteOutputsAfterUnauthorizedAttempts).toHaveLength(1);

    await expect(
      ownerScope.updateNote({
        noteId: note.id,
        body: 'Updated rollout note',
        actorUserId: USER_OWNER,
      }),
    ).resolves.toBe(true);
    await expect(ownerScope.deleteNote({ noteId: note.id, actorUserId: USER_OWNER })).resolves.toBe(
      true,
    );

    const rows = await db.select().from(objectNotes).where(eq(objectNotes.id, note.id));
    expect(rows[0]?.body).toBe('Updated rollout note');
    expect(rows[0]?.deletedAt).toBeInstanceOf(Date);

    const changes = await db
      .select()
      .from(objectChanges)
      .where(eq(objectChanges.entityId, object.id));
    expect(changes.map((change) => change.field)).toEqual(
      expect.arrayContaining(['__note_create__', '__note_update__', '__note_delete__']),
    );
    expect(
      changes
        .filter((change) =>
          ['__note_create__', '__note_update__', '__note_delete__'].includes(change.field),
        )
        .every((change) => change.sourceEventId === null),
    ).toBe(true);

    const noteOutputs = await db
      .select()
      .from(reconciliationOutputs)
      .where(eq(reconciliationOutputs.targetId, note.id));
    expect(noteOutputs.map((output) => output.operation).sort()).toEqual([
      'archive_or_cancel',
      'create',
      'update',
    ]);
    for (const output of noteOutputs) {
      expect(output).toEqual(
        expect.objectContaining({
          outputKind: 'direct_write',
          targetKind: 'object_note',
          targetId: note.id,
          status: 'applied',
          requiresApproval: false,
          visibility: 'team',
          visibilityFloor: 'team',
        }),
      );
      expect(Array.isArray(output.sourceRefs)).toBe(true);
      const [sourceRef] = output.sourceRefs as unknown[];
      const sourceRefRecord =
        sourceRef && typeof sourceRef === 'object' ? (sourceRef as Record<string, unknown>) : {};
      expect(sourceRefRecord.source).toBe('system');
      expect(typeof sourceRefRecord.rawEventId).toBe('string');
      expect(sourceRefRecord.evidenceId).toBeUndefined();
      expect(sourceRefRecord.sourcePayloadRef).toEqual(
        expect.stringMatching(/^inline:\/\/timeline\/system\/object_note_/),
      );
      expect(output.sourcePayloadRefs).toEqual([
        expect.stringMatching(/^inline:\/\/timeline\/system\/object_note_/),
      ]);
    }
    const updateOutput = noteOutputs.find((output) => output.operation === 'update');
    expect(updateOutput?.payload).toEqual(
      expect.objectContaining({
        system_event_kind: 'object_note_update',
        entity_id: object.id,
        note_id: note.id,
        body: 'Updated rollout note',
        previous_body: 'Original rollout note',
      }),
    );
    const deleteOutput = noteOutputs.find((output) => output.operation === 'archive_or_cancel');
    expect(deleteOutput?.payload).toEqual(
      expect.objectContaining({
        system_event_kind: 'object_note_delete',
        entity_id: object.id,
        note_id: note.id,
        previous_body: 'Updated rollout note',
      }),
    );
  });

  it('records discussion mentions, notifies teammates, skips self, and pings Timeline', async () => {
    const ownerScope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const object = await ownerScope.createObject({
      type: 'project',
      canonicalName: 'Mention rollout',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const note = await ownerScope.createNote({
      entityId: object.id,
      body: 'Hey @member and @owner and @timeline, please review.',
      authorUserId: USER_OWNER,
    });
    await flushBackgroundWork();

    const mentionRows = await db
      .select()
      .from(objectNoteMentions)
      .where(eq(objectNoteMentions.noteId, note.id));
    expect(mentionRows.map((row) => row.kind).sort()).toEqual(['agent', 'user', 'user']);
    expect(mentionRows.some((row) => row.mentionedUserId === USER_MEMBER)).toBe(true);
    expect(mentionRows.some((row) => row.mentionedUserId === USER_OWNER)).toBe(true);
    expect(mentionRows.some((row) => row.kind === 'agent' && row.mentionedUserId === null)).toBe(
      true,
    );

    const mentionNotifications = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.entityId, object.id), eq(notifications.kind, 'mention')));
    expect(mentionNotifications).toHaveLength(1);
    expect(mentionNotifications[0]?.userId).toBe(USER_MEMBER);
    expect(mentionNotifications[0]?.payload).toEqual(
      expect.objectContaining({
        note_id: note.id,
        actor_user_id: USER_OWNER,
      }),
    );
    await vi.waitFor(() => {
      expect(vi.mocked(acceptDirectAgentTurn)).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          surface: 'object_discussion',
          externalConversationKey: `object:${object.id}`,
        }),
        expect.anything(),
        expect.objectContaining({ providerAcknowledgement: 'background' }),
      );
    });
  });

  it('creates link artifact evidence from object audit note text', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const object = await scope.createObject({
      type: 'project',
      canonicalName: 'Link audit project',
      actor: { kind: 'user', userId: USER_OWNER },
    });

    const note = await scope.createNote({
      entityId: object.id,
      body: 'Launch checklist: https://example.com/checklists/launch?utm_source=note&step=2',
      authorUserId: USER_OWNER,
    });

    const clusters = await db.select().from(artifactClusters);
    expect(clusters).toContainEqual(
      expect.objectContaining({
        artifactType: 'link',
        canonicalName: 'example.com/checklists/launch',
      }),
    );
    const linkCluster = clusters.find(
      (cluster) =>
        cluster.artifactType === 'link' &&
        cluster.canonicalName === 'example.com/checklists/launch',
    );
    if (!linkCluster) throw new Error('expected link cluster');
    const initialAssociationRows = await db
      .select()
      .from(artifactEvidenceAssociations)
      .where(eq(artifactEvidenceAssociations.clusterId, linkCluster.id));
    expect(initialAssociationRows).toEqual([
      expect.objectContaining({
        role: 'related_context',
        strength: 'hard',
        associationSource: 'hard_anchor',
      }),
    ]);
    await db.insert(artifactClusterMembers).values({
      teamId: TEAM_A,
      clusterId: linkCluster.id,
      rawEventId: initialAssociationRows[0]?.rawEventId ?? null,
      role: 'related_context',
      strength: 'semantic',
      metadata: {
        canonical_name: 'legacy.example.com/stale-checklist',
        canonical_url: 'https://legacy.example.com/stale-checklist',
        display_url: 'legacy.example.com/stale-checklist',
        domain: 'legacy.example.com',
      },
    });
    await db
      .update(artifactEvidenceAssociations)
      .set({ rawEventId: null })
      .where(eq(artifactEvidenceAssociations.clusterId, linkCluster.id));

    const detail = await scope.getObject(object.id);
    expect(detail?.connectedWork.links).toEqual([
      expect.objectContaining({
        canonicalUrl: 'https://example.com/checklists/launch?step=2',
        displayUrl: 'example.com/checklists/launch',
      }),
    ]);

    await expect(
      scope.updateNote({
        noteId: note.id,
        body: 'Updated checklist: https://example.com/checklists/final?step=3',
        actorUserId: USER_OWNER,
      }),
    ).resolves.toBe(true);
    const detailAfterEdit = await scope.getObject(object.id);
    expect(detailAfterEdit?.connectedWork.links).toEqual([
      expect.objectContaining({
        canonicalUrl: 'https://example.com/checklists/final?step=3',
        displayUrl: 'example.com/checklists/final',
      }),
    ]);
    await expect(
      db
        .select()
        .from(artifactClusterMembers)
        .where(eq(artifactClusterMembers.clusterId, linkCluster.id)),
    ).resolves.toHaveLength(1);

    await expect(
      scope.updateNote({
        noteId: note.id,
        body: 'Updated checklist now lives in the internal launch tracker',
        actorUserId: USER_OWNER,
      }),
    ).resolves.toBe(true);
    const detailAfterDroppingLink = await scope.getObject(object.id);
    expect(detailAfterDroppingLink?.connectedWork.links).toEqual([]);

    await expect(scope.deleteNote({ noteId: note.id, actorUserId: USER_OWNER })).resolves.toBe(
      true,
    );
    const detailAfterDelete = await scope.getObject(object.id);
    expect(detailAfterDelete?.connectedWork.links).toEqual([]);
  });

  it('returns approved identity facets on object detail', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const person = await scope.createObject({
      type: 'person',
      canonicalName: 'Ada Lovelace',
      actor: { kind: 'user', userId: USER_OWNER },
    });

    await scope.createIdentityFacet({
      entityId: person.id,
      kind: 'email',
      value: 'Ada@Example.com',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    await scope.createIdentityFacet({
      entityId: person.id,
      kind: 'phone',
      value: '+1 213 373 4253',
      actor: { kind: 'user', userId: USER_OWNER },
    });

    await expect(scope.getObject(person.id)).resolves.toMatchObject({
      identityFacets: [
        expect.objectContaining({
          kind: 'email',
          value: 'Ada@Example.com',
          normalizedValue: 'ada@example.com',
        }),
        expect.objectContaining({
          kind: 'phone',
          value: '+1 213 373 4253',
          normalizedValue: '+12133734253',
        }),
      ],
    });
  });

  it('canonicalizes email and phone identity facets instead of trusting supplied normalized values', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const person = await scope.createObject({
      type: 'person',
      canonicalName: 'Grace Hopper',
      actor: { kind: 'user', userId: USER_OWNER },
    });

    await scope.createIdentityFacet({
      entityId: person.id,
      kind: 'email',
      value: 'Grace@Example.com',
      normalizedValue: 'grace@example.com?bcc=attacker@example.com',
      actor: { kind: 'agent', userId: null },
    });
    await scope.createIdentityFacet({
      entityId: person.id,
      kind: 'phone',
      value: '+1 (213) 373-4253',
      normalizedValue: '+12133734253;ext=999',
      actor: { kind: 'agent', userId: null },
    });

    await expect(scope.listIdentityFacets(person.id)).resolves.toEqual([
      expect.objectContaining({
        kind: 'email',
        normalizedValue: 'grace@example.com',
      }),
      expect.objectContaining({
        kind: 'phone',
        normalizedValue: '+12133734253',
      }),
    ]);
  });

  it('accepts local phone identity facets with a leading trunk zero', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const person = await scope.createObject({
      type: 'person',
      canonicalName: 'Alan Turing',
      actor: { kind: 'user', userId: USER_OWNER },
    });

    await scope.createIdentityFacet({
      entityId: person.id,
      kind: 'phone',
      value: '07700 900123',
      actor: { kind: 'user', userId: USER_OWNER },
    });

    await expect(scope.listIdentityFacets(person.id)).resolves.toEqual([
      expect.objectContaining({
        kind: 'phone',
        normalizedValue: '07700900123',
      }),
    ]);
  });

  it('archives identity facets and hides them from object detail', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const person = await scope.createObject({
      type: 'person',
      canonicalName: 'Contact Archive',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const facet = await scope.createIdentityFacet({
      entityId: person.id,
      kind: 'email',
      value: 'archive@example.com',
      actor: { kind: 'user', userId: USER_OWNER },
    });

    await expect(
      scope.archiveIdentityFacet(facet.id, { kind: 'user', userId: USER_OWNER }),
    ).resolves.toBe(true);
    await expect(scope.listIdentityFacets(person.id)).resolves.toEqual([]);
    await expect(scope.getObject(person.id)).resolves.toMatchObject({
      identityFacets: [],
    });
  });

  it('creates identity facets for companies', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const company = await scope.createObject({
      type: 'company',
      canonicalName: 'Facet Company',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const facet = await scope.createIdentityFacet({
      entityId: company.id,
      kind: 'phone',
      value: '+1 415 555 0100',
      actor: { kind: 'user', userId: USER_OWNER },
    });

    await expect(scope.getObject(company.id)).resolves.toMatchObject({
      identityFacets: [
        expect.objectContaining({
          id: facet.id,
          kind: 'phone',
          normalizedValue: '+14155550100',
        }),
      ],
    });
  });

  it('sets a single primary company for a person', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const [person, company] = await Promise.all([
      scope.createObject({
        type: 'person',
        canonicalName: 'Primary Person',
        actor: { kind: 'user', userId: USER_OWNER },
      }),
      scope.createObject({
        type: 'company',
        canonicalName: 'Primary Company',
        actor: { kind: 'user', userId: USER_OWNER },
      }),
    ]);

    const result = await scope.setPersonCompany(person.id, company.id, {
      kind: 'user',
      userId: USER_OWNER,
    });
    expect(result.changed).toBe(true);
    await expect(scope.listPrimaryCompaniesForPeople([person.id])).resolves.toEqual([
      expect.objectContaining({
        personId: person.id,
        companyId: company.id,
        companyName: 'Primary Company',
      }),
    ]);
  });

  it('rejects generic related links for person↔company employment', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const [person, company] = await Promise.all([
      scope.createObject({
        type: 'person',
        canonicalName: 'Guarded Person',
        actor: { kind: 'user', userId: USER_OWNER },
      }),
      scope.createObject({
        type: 'company',
        canonicalName: 'Guarded Company',
        actor: { kind: 'user', userId: USER_OWNER },
      }),
    ]);

    await expect(
      scope.addRelationship({
        fromEntityId: person.id,
        toEntityId: company.id,
        kind: 'related',
        actorUserId: USER_OWNER,
      }),
    ).rejects.toThrow(/Company field/i);
  });

  it('keeps the oldest related company as primary when legacy multi-links exist', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const [person, firstCompany, secondCompany] = await Promise.all([
      scope.createObject({
        type: 'person',
        canonicalName: 'Multi Company Person',
        actor: { kind: 'user', userId: USER_OWNER },
      }),
      scope.createObject({
        type: 'company',
        canonicalName: 'First Company',
        actor: { kind: 'user', userId: USER_OWNER },
      }),
      scope.createObject({
        type: 'company',
        canonicalName: 'Second Company',
        actor: { kind: 'user', userId: USER_OWNER },
      }),
    ]);

    await scope.setPersonCompany(person.id, firstCompany.id, {
      kind: 'user',
      userId: USER_OWNER,
    });
    // Simulate a legacy second related edge that bypassed the Company-field guard.
    const [fromEntityId, toEntityId] = [person.id, secondCompany.id].sort();
    if (!fromEntityId || !toEntityId) throw new Error('expected relationship endpoints');
    await db.insert(entityRelationships).values({
      teamId: TEAM_A,
      fromEntityId,
      toEntityId,
      kind: 'related',
      createdBy: USER_OWNER,
    });

    await expect(scope.listPrimaryCompaniesForPeople([person.id])).resolves.toEqual([
      expect.objectContaining({
        personId: person.id,
        companyId: firstCompany.id,
        companyName: 'First Company',
      }),
    ]);

    const unchanged = await scope.setPersonCompany(person.id, firstCompany.id, {
      kind: 'user',
      userId: USER_OWNER,
    });
    expect(unchanged.changed).toBe(false);
  });

  it('removeRelationship clears primary company via Company field and keeps secondary surgical', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const [person, firstCompany, secondCompany] = await Promise.all([
      scope.createObject({
        type: 'person',
        canonicalName: 'Unlink Person',
        actor: { kind: 'user', userId: USER_OWNER },
      }),
      scope.createObject({
        type: 'company',
        canonicalName: 'Primary Unlink Co',
        actor: { kind: 'user', userId: USER_OWNER },
      }),
      scope.createObject({
        type: 'company',
        canonicalName: 'Secondary Unlink Co',
        actor: { kind: 'user', userId: USER_OWNER },
      }),
    ]);

    await scope.setPersonCompany(person.id, firstCompany.id, {
      kind: 'user',
      userId: USER_OWNER,
    });
    const [fromEntityId, toEntityId] = [person.id, secondCompany.id].sort();
    if (!fromEntityId || !toEntityId) throw new Error('expected relationship endpoints');
    const [secondary] = await db
      .insert(entityRelationships)
      .values({
        teamId: TEAM_A,
        fromEntityId,
        toEntityId,
        kind: 'related',
        createdBy: USER_OWNER,
      })
      .returning({ id: entityRelationships.id });

    const secondaryRemoval = await scope.removeRelationship(secondary?.id ?? '', {
      kind: 'user',
      userId: USER_OWNER,
    });
    expect(secondaryRemoval.removed).toBe(true);
    expect(secondaryRemoval.touchedIds).toContain(person.id);
    expect(secondaryRemoval.touchedIds).toContain(secondCompany.id);
    await expect(scope.listPrimaryCompaniesForPeople([person.id])).resolves.toEqual([
      expect.objectContaining({
        personId: person.id,
        companyId: firstCompany.id,
        companyName: 'Primary Unlink Co',
      }),
    ]);

    const [primaryEdge] = await db
      .select({ id: entityRelationships.id })
      .from(entityRelationships)
      .where(
        and(
          eq(entityRelationships.teamId, TEAM_A),
          eq(entityRelationships.kind, 'related'),
          or(
            and(
              eq(entityRelationships.fromEntityId, person.id),
              eq(entityRelationships.toEntityId, firstCompany.id),
            ),
            and(
              eq(entityRelationships.fromEntityId, firstCompany.id),
              eq(entityRelationships.toEntityId, person.id),
            ),
          ),
        ),
      )
      .limit(1);
    const primaryRemoval = await scope.removeRelationship(primaryEdge?.id ?? '', {
      kind: 'user',
      userId: USER_OWNER,
    });
    expect(primaryRemoval.removed).toBe(true);
    expect(primaryRemoval.touchedIds).toContain(person.id);
    expect(primaryRemoval.touchedIds).toContain(firstCompany.id);
    await expect(scope.listPrimaryCompaniesForPeople([person.id])).resolves.toEqual([]);
  });

  it('merges metadata patches instead of replacing the whole object metadata blob', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const company = await scope.createObject({
      type: 'company',
      canonicalName: 'Metadata Merge Co',
      metadata: { domain: 'old.example', relationship: 'partner' },
      actor: { kind: 'user', userId: USER_OWNER },
    });

    await scope.updateObject(
      company.id,
      { metadata: { domain: 'new.example' } },
      { kind: 'user', userId: USER_OWNER },
    );
    await expect(scope.getObject(company.id)).resolves.toMatchObject({
      metadata: {
        domain: 'new.example',
        relationship: 'partner',
      },
    });
  });

  it('accepts a suggested field change once and rejects unsupported suggestion fields', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const object = await scope.createObject({
      type: 'task',
      canonicalName: 'Follow up with finance',
      status: 'todo',
      actor: { kind: 'user', userId: USER_OWNER },
    });

    const suggestion = await scope.proposeObjectChange({
      entityId: object.id,
      field: 'status',
      newValue: 'done',
      note: 'The conversation says this was completed.',
    });
    await expect(
      scope.acceptObjectChange(suggestion.id, { kind: 'user', userId: USER_OWNER }),
    ).resolves.toBe(true);
    await expect(
      scope.acceptObjectChange(suggestion.id, { kind: 'user', userId: USER_OWNER }),
    ).resolves.toBe(false);

    await expect(scope.getObject(object.id)).resolves.toMatchObject({ status: 'done' });

    const handcrafted = await db
      .insert(objectChanges)
      .values({
        teamId: TEAM_A,
        entityId: object.id,
        actorKind: 'agent',
        status: 'suggested',
        field: 'canonicalName',
        previousValue: 'Follow up with finance',
        newValue: 'Silently renamed',
      })
      .returning({ id: objectChanges.id });

    await expect(
      scope.acceptObjectChange(handcrafted[0]?.id ?? '', { kind: 'user', userId: USER_OWNER }),
    ).resolves.toBe(false);
    await expect(scope.getObject(object.id)).resolves.toMatchObject({
      canonicalName: 'Follow up with finance',
    });
  });

  it('surfaces connected work from active work, artifacts, approvals, and evidence', async () => {
    const workspace = withTeam(db, TEAM_A, USER_OWNER);
    const scope = workspace.objects;
    const company = await scope.createObject({
      type: 'company',
      canonicalName: 'NVP',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const person = await scope.createObject({
      type: 'person',
      canonicalName: 'Riley Example',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const openTask = await scope.createObject({
      type: 'task',
      canonicalName: 'Send message to NVP with proposed meeting times',
      status: 'todo',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const doneTask = await scope.createObject({
      type: 'task',
      canonicalName: 'Send pilot times to NVP',
      status: 'done',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const substringTask = await scope.createObject({
      type: 'task',
      canonicalName: 'Investigate ANVP parser warning',
      status: 'todo',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    await db.insert(entityRelationships).values([
      {
        teamId: TEAM_A,
        fromEntityId: openTask.id,
        toEntityId: company.id,
        kind: 'related',
        createdBy: USER_OWNER,
      },
      {
        teamId: TEAM_A,
        fromEntityId: doneTask.id,
        toEntityId: company.id,
        kind: 'related',
        createdBy: USER_OWNER,
      },
    ]);
    await db.insert(calendarEvents).values([
      {
        teamId: TEAM_A,
        createdByUserId: USER_OWNER,
        title: 'Meeting with NVP Example Ltd',
        startAt: new Date('2026-06-16T21:00:00.000Z'),
        endAt: new Date('2026-06-17T21:00:00.000Z'),
        timezone: 'Europe/Helsinki',
        allDay: true,
        visibility: 'team',
      },
      {
        teamId: TEAM_A,
        createdByUserId: USER_MEMBER,
        title: 'Private planning for NVP',
        startAt: new Date('2026-06-17T15:00:00.000Z'),
        endAt: new Date('2026-06-17T16:00:00.000Z'),
        timezone: 'America/Los_Angeles',
        visibility: 'private',
      },
      {
        teamId: TEAM_A,
        createdByUserId: USER_OWNER,
        title: 'ANVP parser planning',
        startAt: new Date('2026-06-18T12:00:00.000Z'),
        endAt: new Date('2026-06-18T13:00:00.000Z'),
        timezone: 'Europe/Helsinki',
        visibility: 'team',
      },
    ]);
    const [raw, substringRaw] = await db
      .insert(rawEvents)
      .values([
        {
          teamId: TEAM_A,
          authorUserId: USER_OWNER,
          source: 'web',
          contentText: 'Riley from NVP discussed the pilot.',
          occurredAt: new Date('2026-06-16T10:00:00.000Z'),
          visibility: 'team',
        },
        {
          teamId: TEAM_A,
          authorUserId: USER_OWNER,
          source: 'web',
          contentText: 'ANVP parser emitted a warning.',
          occurredAt: new Date('2026-06-18T10:00:00.000Z'),
          visibility: 'team',
        },
      ])
      .returning({ id: rawEvents.id });
    const [fact] = await db
      .insert(facts)
      .values({
        teamId: TEAM_A,
        rawEventId: raw?.id ?? '',
        statement: 'Riley from NVP discussed the pilot.',
        confidence: 0.9,
        modelVersion: 'test',
      })
      .returning({ id: facts.id });
    await db.insert(factEntities).values([
      { factId: fact?.id ?? '', entityId: company.id, role: 'subject' },
      { factId: fact?.id ?? '', entityId: person.id, role: 'object' },
    ]);
    const board = await workspace.boards.createBoard({
      name: 'Pilot pipeline',
      templateKind: 'pipeline',
      lanes: [{ name: 'Proposal', kind: 'active' }],
    });
    await workspace.boards.addBoardItem(board.id, {
      entityId: company.id,
      nextStep: 'Agree pilot scope',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    await db.insert(documents).values([
      {
        teamId: TEAM_A,
        ownerUserId: USER_OWNER,
        name: 'NVP pilot deck.pdf',
        visibility: 'team',
      },
      {
        teamId: TEAM_A,
        ownerUserId: USER_OWNER,
        name: 'ANVP parser notes.pdf',
        visibility: 'team',
      },
    ]);
    const [capturedFile] = await db
      .insert(documents)
      .values({
        teamId: TEAM_A,
        fileKind: 'captured',
        ownerUserId: USER_OWNER,
        name: 'nvp-whiteboard.png',
        visibility: 'team',
        sourceRawEventId: raw?.id ?? '',
      })
      .returning({ id: documents.id });
    const [capturedVersion] = await db
      .insert(documentVersions)
      .values({
        teamId: TEAM_A,
        documentId: capturedFile?.id ?? '',
        version: 1,
        objectKey: 'team/captured/v1/nvp-whiteboard.png',
        contentType: 'image/png',
      })
      .returning({ id: documentVersions.id });
    await db
      .update(documents)
      .set({ currentVersionId: capturedVersion?.id ?? null })
      .where(eq(documents.id, capturedFile?.id ?? ''));
    const [linkCluster] = await db
      .insert(artifactClusters)
      .values({
        teamId: TEAM_A,
        artifactType: 'link',
        canonicalName: 'example.com/nvp-pilot',
        metadata: {
          canonical_url: 'https://example.com/nvp-pilot',
          display_url: 'example.com/nvp-pilot',
          domain: 'example.com',
        },
      })
      .returning({ id: artifactClusters.id });
    const [linkEvidence] = await db
      .insert(reconciliationEvidence)
      .values({
        teamId: TEAM_A,
        rawEventId: raw?.id ?? '',
        source: 'web',
        eventType: 'link.detected',
        occurredAt: new Date('2026-06-16T10:00:00.000Z'),
        visibility: 'team',
        actor: {},
        contentDigest: 'digest:connected-work-link',
        normalizerVersion: 'test-v1',
        dedupeKey: 'evidence:connected-work-link',
      })
      .returning({ id: reconciliationEvidence.id });
    await db.insert(artifactEvidenceAssociations).values({
      teamId: TEAM_A,
      clusterId: linkCluster?.id ?? '',
      evidenceId: linkEvidence?.id ?? '',
      rawEventId: raw?.id ?? '',
      role: 'related_context',
      strength: 'semantic',
      associationSource: 'model_candidate',
      sourceRefs: [],
      visibility: 'team',
      visibilityFloor: 'team',
      metadata: {
        canonical_name: 'example.com/nvp-pilot',
        canonical_url: 'https://example.com/nvp-pilot',
        display_url: 'example.com/nvp-pilot',
        domain: 'example.com',
      },
      dedupeKey: 'association:connected-work-link',
    });
    const [suggestion, substringSuggestion] = await db
      .insert(agentSuggestions)
      .values([
        {
          teamId: TEAM_A,
          source: 'background',
          title: 'Merge duplicate NVP object',
          dedupeKey: 'merge-nvp-object',
          visibility: 'team',
        },
        {
          teamId: TEAM_A,
          source: 'background',
          title: 'Review ANVP parser object',
          dedupeKey: 'review-anvp-parser',
          visibility: 'team',
        },
      ])
      .returning({ id: agentSuggestions.id });
    await db.insert(agentSuggestionItems).values([
      {
        suggestionId: suggestion?.id ?? '',
        teamId: TEAM_A,
        operation: 'merge',
        targetKind: 'object_merge',
        title: 'Merge NVP Example Ltd into NVP',
        dedupeKey: 'merge-nvp-object:item',
        proposedPayload: { objectIds: [company.id, '77777777-7777-4777-8777-777777777777'] },
      },
      {
        suggestionId: substringSuggestion?.id ?? '',
        teamId: TEAM_A,
        operation: 'update',
        targetKind: 'object',
        title: 'Review ANVP parser settings',
        dedupeKey: 'review-anvp-parser:item',
        proposedPayload: { canonicalName: 'ANVP parser settings' },
      },
    ]);
    const [artifactRaw] = await db
      .insert(rawEvents)
      .values({
        teamId: TEAM_A,
        authorUserId: USER_OWNER,
        source: 'integration',
        contentText: 'Sentry incident INC-42 moved to active customer impact.',
        occurredAt: new Date('2026-06-19T10:00:00.000Z'),
        visibility: 'team',
      })
      .returning({ id: rawEvents.id, occurredAt: rawEvents.occurredAt });
    const [cluster] = await db
      .insert(artifactClusters)
      .values({
        teamId: TEAM_A,
        artifactClusterKind: 'incident',
        artifactType: 'incident',
        canonicalName: 'Checkout incident INC-42',
        status: 'active',
        canonicalEntityId: company.id,
      })
      .returning({ id: artifactClusters.id });
    const [artifactEvidence] = await db
      .insert(reconciliationEvidence)
      .values({
        teamId: TEAM_A,
        rawEventId: artifactRaw?.id ?? '',
        source: 'integration',
        provider: 'sentry',
        externalObjectId: 'INC-42',
        eventType: 'issue.updated',
        occurredAt: artifactRaw?.occurredAt ?? new Date('2026-06-19T10:00:00.000Z'),
        visibility: 'team',
        actor: {},
        contentDigest: 'digest:connected-work-artifact',
        normalizerVersion: 'test-v1',
        dedupeKey: 'evidence:connected-work-artifact',
      })
      .returning({ id: reconciliationEvidence.id });
    await db.insert(artifactEvidenceAssociations).values({
      teamId: TEAM_A,
      clusterId: cluster?.id ?? '',
      evidenceId: artifactEvidence?.id ?? '',
      role: 'lifecycle_update',
      strength: 'provider',
      associationSource: 'authoritative_provider',
      sourceRefs: [],
      visibility: 'team',
      visibilityFloor: 'team',
      dedupeKey: 'association:connected-work-artifact',
    });
    const [run] = await db
      .insert(reconciliationRuns)
      .values({
        teamId: TEAM_A,
        trigger: 'eval',
        scope: 'connected-work-test',
        status: 'completed',
        inputFingerprint: 'connected-work-output',
        engineVersion: 'test-v1',
      })
      .returning({ id: reconciliationRuns.id });
    await db.insert(reconciliationOutputs).values({
      teamId: TEAM_A,
      runId: run?.id ?? '',
      clusterId: cluster?.id ?? null,
      outputKind: 'approval_bundle',
      targetKind: 'object',
      operation: 'update',
      targetId: null,
      payload: { title: 'Review customer-impact incident', status: 'blocked' },
      authorityDecision: { decision: 'approval_required', policy_version: 'test-v1' },
      requiresApproval: true,
      sourceRefs: [{ source: 'sentry', rawEventId: artifactRaw?.id }],
      visibility: 'team',
      visibilityFloor: 'team',
      dedupeKey: 'output:connected-work-artifact',
      status: 'pending',
    });

    const detail = await scope.getObject(company.id);
    const eventsPage = await scope.getObjectSectionPage(company.id, 'events');

    expect(detail?.connectedWork.openTasks).toEqual([expect.objectContaining({ id: openTask.id })]);
    expect(detail?.openTasks).toEqual([expect.objectContaining({ id: openTask.id })]);
    expect(detail?.connectedWork.openTasks).not.toContainEqual(
      expect.objectContaining({ id: substringTask.id }),
    );
    expect(detail?.connectedWork.recentTasks).toEqual([
      expect.objectContaining({ id: doneTask.id }),
    ]);
    expect(detail?.connectedWork.calendarEvents).toEqual([
      expect.objectContaining({
        title: 'Meeting with NVP Example Ltd',
        allDay: true,
        timezone: 'Europe/Helsinki',
      }),
    ]);
    expect(detail?.connectedWork.calendarEvents).not.toContainEqual(
      expect.objectContaining({ title: 'ANVP parser planning' }),
    );
    expect(detail?.connectedWork.timelineEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: raw?.id,
          contentText: 'Riley from NVP discussed the pilot.',
        }),
        expect.objectContaining({
          id: artifactRaw?.id,
          contentText: 'Sentry incident INC-42 moved to active customer impact.',
        }),
      ]),
    );
    expect(detail?.connectedWork.timelineEvents).not.toContainEqual(
      expect.objectContaining({ id: substringRaw?.id }),
    );
    expect(eventsPage?.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: raw?.id }),
        expect.objectContaining({ id: artifactRaw?.id }),
      ]),
    );
    expect(eventsPage?.items).not.toContainEqual(expect.objectContaining({ id: substringRaw?.id }));
    expect(detail?.connectedWork.objects).toEqual([
      expect.objectContaining({ id: person.id, canonicalName: 'Riley Example', factCount: 1 }),
    ]);
    expect(detail?.connectedWork.boards).toEqual([
      expect.objectContaining({ boardName: 'Pilot pipeline', nextStep: 'Agree pilot scope' }),
    ]);
    expect(detail?.connectedWork.pendingApprovals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ title: 'Merge NVP Example Ltd into NVP' }),
        expect.objectContaining({ title: 'Review customer-impact incident' }),
      ]),
    );
    expect(detail?.connectedWork.pendingApprovals).not.toContainEqual(
      expect.objectContaining({ title: 'Review ANVP parser settings' }),
    );
    expect(detail?.connectedWork.documents).toEqual([
      expect.objectContaining({ name: 'NVP pilot deck.pdf' }),
    ]);
    expect(detail?.connectedWork.documents).not.toContainEqual(
      expect.objectContaining({ name: 'ANVP parser notes.pdf' }),
    );
    expect(detail?.connectedWork.links).toEqual([
      expect.objectContaining({
        canonicalUrl: 'https://example.com/nvp-pilot',
        displayUrl: 'example.com/nvp-pilot',
      }),
    ]);
    expect(detail?.connectedWork.capturedFiles).toEqual([
      expect.objectContaining({ name: 'nvp-whiteboard.png', contentType: 'image/png' }),
    ]);
  });

  it('connects tasks through explicit links and shared facts, not title mentions', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const company = await scope.createObject({
      type: 'company',
      canonicalName: 'Northstar Works',
      aliases: ['Northstar'],
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const reverseHost = await scope.createObject({
      type: 'deal',
      canonicalName: 'Series A process',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const relatedTask = await scope.createObject({
      type: 'task',
      canonicalName: 'Validate Northstar pilot export',
      status: 'blocked',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const reverseRelatedTask = await scope.createObject({
      type: 'task',
      canonicalName: 'Answer Northwind diligence Q&A',
      status: 'doing',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const childTask = await scope.createObject({
      type: 'task',
      canonicalName: 'Prepare Brightline MSA excerpt',
      status: 'todo',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const nameOnlyTask = await scope.createObject({
      type: 'task',
      canonicalName: 'Crop Northstar screenshot for webinar',
      status: 'todo',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const sharedFactTask = await scope.createObject({
      type: 'task',
      canonicalName: 'Ping Elena Park on field-mapping',
      status: 'todo',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    await db.insert(entityRelationships).values([
      {
        teamId: TEAM_A,
        fromEntityId: relatedTask.id,
        toEntityId: company.id,
        kind: 'related',
        createdBy: USER_OWNER,
      },
      {
        teamId: TEAM_A,
        fromEntityId: reverseHost.id,
        toEntityId: reverseRelatedTask.id,
        kind: 'related',
        createdBy: USER_OWNER,
      },
      {
        teamId: TEAM_A,
        fromEntityId: childTask.id,
        toEntityId: company.id,
        kind: 'child',
        createdBy: USER_OWNER,
      },
    ]);
    const [raw] = await db
      .insert(rawEvents)
      .values({
        teamId: TEAM_A,
        authorUserId: USER_OWNER,
        source: 'web',
        contentText: 'Elena still owes Northstar field-mapping.',
        occurredAt: new Date('2026-06-16T10:00:00.000Z'),
        visibility: 'team',
      })
      .returning({ id: rawEvents.id });
    const [fact] = await db
      .insert(facts)
      .values({
        teamId: TEAM_A,
        rawEventId: raw?.id ?? '',
        statement: 'Elena still owes Northstar field-mapping.',
        confidence: 0.9,
        modelVersion: 'test',
      })
      .returning({ id: facts.id });
    await db.insert(factEntities).values([
      { factId: fact?.id ?? '', entityId: company.id, role: 'subject' },
      { factId: fact?.id ?? '', entityId: sharedFactTask.id, role: 'object' },
    ]);

    const companyDetail = await scope.getObject(company.id);
    const companyTaskPage = await scope.getObjectSectionPage(company.id, 'tasks');
    const reverseDetail = await scope.getObject(reverseHost.id);

    expect(companyDetail?.connectedWork.openTasks.map((task) => task.id).sort()).toEqual(
      [relatedTask.id, childTask.id, sharedFactTask.id].sort(),
    );
    expect(companyDetail?.connectedWork.openTasks).not.toContainEqual(
      expect.objectContaining({ id: nameOnlyTask.id }),
    );
    expect(companyTaskPage?.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: relatedTask.id }),
        expect.objectContaining({ id: childTask.id }),
      ]),
    );
    expect(companyTaskPage?.items).toHaveLength(2);
    expect(companyTaskPage?.items).not.toContainEqual(
      expect.objectContaining({ id: nameOnlyTask.id }),
    );
    expect(reverseDetail?.connectedWork.openTasks).toEqual([
      expect.objectContaining({ id: reverseRelatedTask.id }),
    ]);
  });

  it('keeps explicitly linked tasks when unrelated relationships exceed the lookup cap', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const company = await scope.createObject({
      type: 'company',
      canonicalName: 'Northstar Works',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const task = await scope.createObject({
      type: 'task',
      canonicalName: 'Validate Northstar pilot export',
      status: 'todo',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const unrelated = await db
      .insert(entities)
      .values(
        Array.from({ length: 400 }, (_, index) => ({
          teamId: TEAM_A,
          type: 'person' as const,
          canonicalName: `Unrelated contact ${String(index).padStart(3, '0')}`,
        })),
      )
      .returning({ id: entities.id });
    await db.insert(entityRelationships).values(
      unrelated.map((row) => ({
        teamId: TEAM_A,
        fromEntityId: company.id,
        toEntityId: row.id,
        kind: 'related' as const,
        createdBy: USER_OWNER,
      })),
    );
    await db.insert(entityRelationships).values([
      {
        teamId: TEAM_A,
        fromEntityId: task.id,
        toEntityId: company.id,
        kind: 'related',
        createdBy: USER_OWNER,
      },
    ]);

    const detail = await scope.getObject(company.id);
    const taskPage = await scope.getObjectSectionPage(company.id, 'tasks');
    expect(detail?.connectedWork.openTasks).toEqual([expect.objectContaining({ id: task.id })]);
    expect(detail?.connectedWork.openTaskCount).toBe(1);
    expect(detail?.connectedWork.doneTaskCount).toBe(0);
    expect(taskPage?.items).toEqual([expect.objectContaining({ id: task.id })]);
  });

  it('counts connected tasks independently of preview limits', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const company = await scope.createObject({
      type: 'company',
      canonicalName: 'Northstar Works',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const openRows = await db
      .insert(entities)
      .values(
        Array.from({ length: 13 }, (_, index) => ({
          teamId: TEAM_A,
          type: 'task' as const,
          canonicalName: `Open connected task ${String(index).padStart(2, '0')}`,
          status: 'todo',
        })),
      )
      .returning({ id: entities.id });
    const doneRows = await db
      .insert(entities)
      .values(
        Array.from({ length: 9 }, (_, index) => ({
          teamId: TEAM_A,
          type: 'task' as const,
          canonicalName: `Done connected task ${String(index).padStart(2, '0')}`,
          status: 'done',
        })),
      )
      .returning({ id: entities.id });
    await db.insert(entityRelationships).values(
      [...openRows, ...doneRows].map((row) => ({
        teamId: TEAM_A,
        fromEntityId: row.id,
        toEntityId: company.id,
        kind: 'related' as const,
        createdBy: USER_OWNER,
      })),
    );

    const detail = await scope.getObject(company.id);
    expect(detail?.connectedWork.openTaskCount).toBe(13);
    expect(detail?.connectedWork.doneTaskCount).toBe(9);
    expect(detail?.connectedWork.openTasks).toHaveLength(12);
    expect(detail?.connectedWork.recentTasks).toHaveLength(8);
  });

  it('still counts older open tasks when many newer done tasks exist', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const company = await scope.createObject({
      type: 'company',
      canonicalName: 'Northstar Works',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const [openTask] = await db
      .insert(entities)
      .values([
        {
          teamId: TEAM_A,
          type: 'task',
          canonicalName: 'Older open connected task',
          status: 'todo',
          updatedAt: new Date('2026-01-01T00:00:00.000Z'),
        },
      ])
      .returning({ id: entities.id });
    if (!openTask) throw new Error('expected older open task row');
    const doneRows = await db
      .insert(entities)
      .values(
        Array.from({ length: 40 }, (_, index) => ({
          teamId: TEAM_A,
          type: 'task' as const,
          canonicalName: `Newer done connected task ${String(index).padStart(2, '0')}`,
          status: 'done',
          updatedAt: new Date('2026-06-01T00:00:00.000Z'),
        })),
      )
      .returning({ id: entities.id });
    await db.insert(entityRelationships).values(
      [openTask, ...doneRows].map((row) => ({
        teamId: TEAM_A,
        fromEntityId: row.id,
        toEntityId: company.id,
        kind: 'related' as const,
        createdBy: USER_OWNER,
      })),
    );

    const detail = await scope.getObject(company.id);
    expect(detail?.connectedWork.openTaskCount).toBe(1);
    expect(detail?.connectedWork.doneTaskCount).toBe(40);
    expect(detail?.connectedWork.openTasks).toEqual([expect.objectContaining({ id: openTask.id })]);
    expect(detail?.connectedWork.recentTasks).toHaveLength(8);
  });

  it('stamps connected done-task completedAt from the status change, not later edits', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const company = await scope.createObject({
      type: 'company',
      canonicalName: 'Northstar Works',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const task = await scope.createObject({
      type: 'task',
      canonicalName: 'Send Northwind data room',
      status: 'todo',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    await db.insert(entityRelationships).values([
      {
        teamId: TEAM_A,
        fromEntityId: task.id,
        toEntityId: company.id,
        kind: 'related',
        createdBy: USER_OWNER,
      },
    ]);
    await scope.updateObject(task.id, { status: 'done' }, { kind: 'user', userId: USER_OWNER });
    const [statusChange] = await db
      .select({ changedAt: objectChanges.changedAt })
      .from(objectChanges)
      .where(
        and(
          eq(objectChanges.teamId, TEAM_A),
          eq(objectChanges.entityId, task.id),
          eq(objectChanges.field, 'status'),
          eq(objectChanges.status, 'applied'),
        ),
      );
    expect(statusChange?.changedAt).toBeInstanceOf(Date);
    await db
      .update(entities)
      .set({
        canonicalName: 'Send Northwind data room (renamed)',
        updatedAt: new Date((statusChange?.changedAt.getTime() ?? 0) + 60_000),
      })
      .where(eq(entities.id, task.id));

    const detail = await scope.getObject(company.id);
    expect(detail?.connectedWork.doneTaskCount).toBe(1);
    expect(detail?.connectedWork.recentTasks).toEqual([
      expect.objectContaining({
        id: task.id,
        completedAt: statusChange?.changedAt,
      }),
    ]);
    expect(detail?.connectedWork.recentTasks[0]?.updatedAt).not.toEqual(
      detail?.connectedWork.recentTasks[0]?.completedAt,
    );
  });

  it('adds completedAt only when the latest audited status change closed the row', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const actor = { kind: 'user' as const, userId: USER_OWNER };
    const closed = await scope.createObject({
      type: 'task',
      canonicalName: 'Close the quarter',
      status: 'todo',
      actor,
    });
    const reopened = await scope.createObject({
      type: 'task',
      canonicalName: 'Revisit pricing page',
      status: 'todo',
      actor,
    });
    const open = await scope.createObject({
      type: 'task',
      canonicalName: 'Draft onboarding email',
      status: 'todo',
      actor,
    });
    await scope.updateObject(closed.id, { status: 'done' }, actor);
    await scope.updateObject(reopened.id, { status: 'done' }, actor);
    await scope.updateObject(reopened.id, { status: 'todo' }, actor);
    // A close without an audit row (such as an imported status) must not reuse the earlier close.
    await db.update(entities).set({ status: 'done' }).where(eq(entities.id, reopened.id));

    const rows = await scope.listObjects({ id: [closed.id, reopened.id, open.id] });
    const withTimes = new Map(
      (await scope.withCompletionTimes(rows)).map((row) => [row.id, row.completedAt]),
    );
    const [closeChange] = await db
      .select({ changedAt: objectChanges.changedAt })
      .from(objectChanges)
      .where(
        and(
          eq(objectChanges.teamId, TEAM_A),
          eq(objectChanges.entityId, closed.id),
          eq(objectChanges.field, 'status'),
        ),
      );

    expect(withTimes.get(closed.id)).toEqual(closeChange?.changedAt);
    expect(withTimes.get(reopened.id)).toBeUndefined();
    expect(withTimes.get(open.id)).toBeUndefined();
  });

  it('paginates beyond 100 artifact-associated evidence events', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const object = await scope.createObject({
      type: 'project',
      canonicalName: 'Atlas migration',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const [cluster] = await db
      .insert(artifactClusters)
      .values({
        teamId: TEAM_A,
        artifactClusterKind: 'customer_project',
        artifactType: 'project',
        canonicalName: 'Provider project AP-42',
        canonicalEntityId: object.id,
      })
      .returning({ id: artifactClusters.id });
    const baseTime = new Date('2026-07-01T10:00:00.000Z').getTime();
    const rawEventRows = await db
      .insert(rawEvents)
      .values(
        Array.from({ length: 101 }, (_, index) => ({
          teamId: TEAM_A,
          authorUserId: USER_OWNER,
          source: 'integration' as const,
          contentText: `Provider lifecycle update AP-42 sequence ${String(index)}`,
          occurredAt: new Date(baseTime + index * 60_000),
          visibility: 'team' as const,
        })),
      )
      .returning({ id: rawEvents.id, occurredAt: rawEvents.occurredAt });
    const evidenceRows = await db
      .insert(reconciliationEvidence)
      .values(
        rawEventRows.map((event, index) => ({
          teamId: TEAM_A,
          rawEventId: event.id,
          source: 'integration' as const,
          provider: 'test-provider',
          externalObjectId: 'AP-42',
          eventType: 'project.updated',
          occurredAt: event.occurredAt,
          visibility: 'team' as const,
          actor: {},
          contentDigest: `digest:artifact-pagination:${String(index)}`,
          normalizerVersion: 'test-v1',
          dedupeKey: `evidence:artifact-pagination:${String(index)}`,
        })),
      )
      .returning({ id: reconciliationEvidence.id, rawEventId: reconciliationEvidence.rawEventId });
    const evidenceIdByRawEventId = new Map(
      evidenceRows.map((evidence) => [evidence.rawEventId, evidence.id]),
    );
    await db.insert(artifactEvidenceAssociations).values(
      rawEventRows.map((event, index) => ({
        teamId: TEAM_A,
        clusterId: cluster?.id ?? '',
        evidenceId: evidenceIdByRawEventId.get(event.id) ?? '',
        rawEventId: event.id,
        role: 'lifecycle_update' as const,
        strength: 'provider' as const,
        associationSource: 'authoritative_provider' as const,
        sourceRefs: [],
        visibility: 'team' as const,
        visibilityFloor: 'team' as const,
        dedupeKey: `association:artifact-pagination:${String(index)}`,
        createdAt: new Date(baseTime + index * 60_000),
      })),
    );

    const firstPage = await scope.getObjectSectionPage(object.id, 'events', { limit: 100 });
    expect(firstPage?.items).toHaveLength(100);
    const nextCursor = firstPage?.nextCursor ?? null;
    expect(nextCursor).not.toBeNull();
    if (!nextCursor) throw new Error('Expected a second artifact evidence page');

    const secondPage = await scope.getObjectSectionPage(object.id, 'events', {
      limit: 100,
      cursor: nextCursor,
    });
    expect(secondPage?.items).toEqual([expect.objectContaining({ id: rawEventRows[0]?.id })]);
    expect(secondPage?.nextCursor).toBeNull();
  });

  it('does not surface connected work links from legacy artifact_cluster_members', async () => {
    const workspace = withTeam(db, TEAM_A, USER_OWNER);
    const scope = workspace.objects;
    const company = await scope.createObject({
      type: 'company',
      canonicalName: 'NVP',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const [raw] = await db
      .insert(rawEvents)
      .values({
        teamId: TEAM_A,
        authorUserId: USER_OWNER,
        source: 'web',
        contentText: 'NVP shared https://legacy.example.com/nvp-pilot.',
        occurredAt: new Date('2026-06-16T10:00:00.000Z'),
        visibility: 'team',
      })
      .returning({ id: rawEvents.id });
    const [fact] = await db
      .insert(facts)
      .values({
        teamId: TEAM_A,
        rawEventId: raw?.id ?? '',
        statement: 'NVP shared a legacy pilot link.',
        confidence: 0.9,
        modelVersion: 'test',
      })
      .returning({ id: facts.id });
    await db.insert(factEntities).values({
      factId: fact?.id ?? '',
      entityId: company.id,
      role: 'subject',
    });
    const [linkCluster] = await db
      .insert(artifactClusters)
      .values({
        teamId: TEAM_A,
        artifactType: 'link',
        canonicalName: 'legacy.example.com/nvp-pilot',
        metadata: {
          canonical_url: 'https://legacy.example.com/nvp-pilot',
          display_url: 'legacy.example.com/nvp-pilot',
          domain: 'legacy.example.com',
        },
      })
      .returning({ id: artifactClusters.id });
    await db.insert(artifactClusterMembers).values({
      teamId: TEAM_A,
      clusterId: linkCluster?.id ?? '',
      rawEventId: raw?.id ?? '',
      role: 'related_context',
      strength: 'semantic',
      metadata: {
        canonical_name: 'legacy.example.com/nvp-pilot',
        canonical_url: 'https://legacy.example.com/nvp-pilot',
        display_url: 'legacy.example.com/nvp-pilot',
        domain: 'legacy.example.com',
      },
    });

    const detail = await scope.getObject(company.id);

    expect(detail?.connectedWork.timelineEvents).toEqual([
      expect.objectContaining({ id: raw?.id }),
    ]);
    expect(detail?.connectedWork.links).toEqual([]);
  });

  it('does not surface fact-backed connected work from raw events hidden from the viewer', async () => {
    const workspace = withTeam(db, TEAM_A, USER_OWNER);
    const company = await workspace.objects.createObject({
      type: 'company',
      canonicalName: 'NVP',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const hiddenPerson = await workspace.objects.createObject({
      type: 'person',
      canonicalName: 'Private Contact',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const [raw] = await db
      .insert(rawEvents)
      .values({
        teamId: TEAM_A,
        authorUserId: USER_MEMBER,
        source: 'web',
        contentText: 'Private Contact from NVP discussed confidential terms.',
        occurredAt: new Date('2026-06-16T10:00:00.000Z'),
        visibility: 'private',
      })
      .returning({ id: rawEvents.id });
    const [fact] = await db
      .insert(facts)
      .values({
        teamId: TEAM_A,
        rawEventId: raw?.id ?? '',
        statement: 'Private Contact from NVP discussed confidential terms.',
        confidence: 0.9,
        modelVersion: 'test',
      })
      .returning({ id: facts.id });
    await db.insert(factEntities).values([
      { factId: fact?.id ?? '', entityId: company.id, role: 'subject' },
      { factId: fact?.id ?? '', entityId: hiddenPerson.id, role: 'object' },
    ]);
    const [cluster] = await db
      .insert(artifactClusters)
      .values({
        teamId: TEAM_A,
        artifactClusterKind: 'customer_project',
        artifactType: 'project',
        canonicalName: 'Private NVP terms',
        canonicalEntityId: company.id,
      })
      .returning({ id: artifactClusters.id });
    const [evidence] = await db
      .insert(reconciliationEvidence)
      .values({
        teamId: TEAM_A,
        rawEventId: raw?.id ?? '',
        source: 'web',
        eventType: 'private.note',
        occurredAt: new Date('2026-06-16T10:00:00.000Z'),
        visibility: 'private',
        visibilityOwnerUserId: USER_MEMBER,
        actor: {},
        contentDigest: 'digest:hidden-connected-work',
        normalizerVersion: 'test-v1',
        dedupeKey: 'evidence:hidden-connected-work',
      })
      .returning({ id: reconciliationEvidence.id });
    await db.insert(artifactEvidenceAssociations).values({
      teamId: TEAM_A,
      clusterId: cluster?.id ?? '',
      evidenceId: evidence?.id ?? '',
      role: 'evidence_only',
      strength: 'human',
      associationSource: 'human',
      sourceRefs: [],
      visibility: 'private',
      visibilityOwnerUserId: USER_MEMBER,
      visibilityFloor: 'private',
      visibilityFloorOwnerUserId: USER_MEMBER,
      dedupeKey: 'association:hidden-connected-work',
    });

    const detail = await workspace.objects.getObject(company.id);

    expect(detail?.connectedWork.objects).toEqual([]);
    expect(detail?.connectedWork.timelineEvents).toEqual([]);
  });

  it('does not surface pending reconciliation outputs hidden from the viewer', async () => {
    const workspace = withTeam(db, TEAM_A, USER_OWNER);
    const company = await workspace.objects.createObject({
      type: 'company',
      canonicalName: 'NVP',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const [raw] = await db
      .insert(rawEvents)
      .values({
        teamId: TEAM_A,
        authorUserId: USER_OWNER,
        source: 'integration',
        contentText: 'Sentry incident INC-99 affects NVP onboarding.',
        occurredAt: new Date('2026-06-17T10:00:00.000Z'),
        visibility: 'team',
      })
      .returning({ id: rawEvents.id });
    const [cluster] = await db
      .insert(artifactClusters)
      .values({
        teamId: TEAM_A,
        artifactClusterKind: 'incident',
        artifactType: 'incident',
        canonicalName: 'INC-99',
        canonicalEntityId: company.id,
      })
      .returning({ id: artifactClusters.id });
    const [evidence] = await db
      .insert(reconciliationEvidence)
      .values({
        teamId: TEAM_A,
        rawEventId: raw?.id ?? '',
        source: 'integration',
        provider: 'sentry',
        externalObjectId: 'INC-99',
        eventType: 'issue.updated',
        occurredAt: new Date('2026-06-17T10:00:00.000Z'),
        visibility: 'team',
        actor: {},
        contentDigest: 'digest:hidden-output-evidence',
        normalizerVersion: 'test-v1',
        dedupeKey: 'evidence:hidden-output-evidence',
      })
      .returning({ id: reconciliationEvidence.id });
    await db.insert(artifactEvidenceAssociations).values({
      teamId: TEAM_A,
      clusterId: cluster?.id ?? '',
      evidenceId: evidence?.id ?? '',
      rawEventId: raw?.id ?? '',
      role: 'lifecycle_update',
      strength: 'provider',
      associationSource: 'authoritative_provider',
      sourceRefs: [],
      visibility: 'team',
      visibilityFloor: 'team',
      dedupeKey: 'association:hidden-output-evidence',
    });
    const [run] = await db
      .insert(reconciliationRuns)
      .values({
        teamId: TEAM_A,
        trigger: 'eval',
        scope: 'connected-work-hidden-output',
        status: 'completed',
        inputFingerprint: 'connected-work-hidden-output',
        engineVersion: 'test-v1',
      })
      .returning({ id: reconciliationRuns.id });
    await db.insert(reconciliationOutputs).values([
      {
        teamId: TEAM_A,
        runId: run?.id ?? '',
        clusterId: cluster?.id ?? null,
        outputKind: 'approval_bundle',
        targetKind: 'object',
        operation: 'update',
        targetId: company.id,
        payload: { title: 'Visible NVP incident review' },
        authorityDecision: { decision: 'approval_required', policy_version: 'test-v1' },
        requiresApproval: true,
        sourceRefs: [{ source: 'sentry', rawEventId: raw?.id }],
        visibility: 'team',
        visibilityFloor: 'team',
        dedupeKey: 'output:visible-nvp-incident-review',
        status: 'pending',
      },
      {
        teamId: TEAM_A,
        runId: run?.id ?? '',
        clusterId: cluster?.id ?? null,
        outputKind: 'approval_bundle',
        targetKind: 'object',
        operation: 'update',
        targetId: company.id,
        payload: { title: 'Hidden direct NVP approval' },
        authorityDecision: { decision: 'approval_required', policy_version: 'test-v1' },
        requiresApproval: true,
        sourceRefs: [{ source: 'sentry', rawEventId: raw?.id }],
        visibility: 'private',
        visibilityOwnerUserId: USER_MEMBER,
        visibilityFloor: 'private',
        visibilityFloorOwnerUserId: USER_MEMBER,
        dedupeKey: 'output:hidden-direct-nvp-approval',
        status: 'pending',
      },
      {
        teamId: TEAM_A,
        runId: run?.id ?? '',
        clusterId: cluster?.id ?? null,
        outputKind: 'approval_bundle',
        targetKind: 'object',
        operation: 'update',
        targetId: null,
        payload: { title: 'Hidden source-ref NVP approval' },
        authorityDecision: { decision: 'approval_required', policy_version: 'test-v1' },
        requiresApproval: true,
        sourceRefs: [{ source: 'sentry', rawEventId: raw?.id }],
        visibility: 'private',
        visibilityOwnerUserId: USER_MEMBER,
        visibilityFloor: 'private',
        visibilityFloorOwnerUserId: USER_MEMBER,
        dedupeKey: 'output:hidden-source-ref-nvp-approval',
        status: 'pending',
      },
    ]);

    const detail = await workspace.objects.getObject(company.id);

    expect(detail?.connectedWork.pendingApprovals).toEqual([
      expect.objectContaining({ title: 'Visible NVP incident review' }),
    ]);
    expect(detail?.connectedWork.pendingApprovals).not.toContainEqual(
      expect.objectContaining({ title: 'Hidden direct NVP approval' }),
    );
    expect(detail?.connectedWork.pendingApprovals).not.toContainEqual(
      expect.objectContaining({ title: 'Hidden source-ref NVP approval' }),
    );
  });

  it('surfaces paraphrased timeline evidence for long task titles', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const task = await scope.createObject({
      type: 'task',
      canonicalName: 'Replace queue sorting logic with priority-aware ordering',
      aliases: ['queue-sorting-logic-overhaul'],
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const weakEventInputs = Array.from({ length: 25 }, (_, index) => ({
      teamId: TEAM_A,
      authorUserId: USER_OWNER,
      source: 'telegram' as const,
      contentText: `The team discussed a general priority policy for queue planning update ${index}.`,
      occurredAt: new Date(`2026-06-29T12:${String(index).padStart(2, '0')}:00.000Z`),
      visibility: 'team' as const,
    }));
    const [sourceEvent, ...weakEvents] = await db
      .insert(rawEvents)
      .values([
        {
          teamId: TEAM_A,
          authorUserId: USER_OWNER,
          source: 'telegram',
          contentText:
            'Cameron asked to replace the current queue sorting logic in CedarAI with priority-aware ordering based on ticket age and queue depth.',
          occurredAt: new Date('2026-06-29T11:00:00.000Z'),
          visibility: 'team',
        },
        ...weakEventInputs,
      ])
      .returning({ id: rawEvents.id });

    const detail = await scope.getObject(task.id);
    const eventsPage = await scope.getObjectSectionPage(task.id, 'events');

    expect(detail?.connectedWork.timelineEvents).toEqual([
      expect.objectContaining({
        id: sourceEvent?.id,
        contentText:
          'Cameron asked to replace the current queue sorting logic in CedarAI with priority-aware ordering based on ticket age and queue depth.',
      }),
    ]);
    expect(detail?.provenance.relatedEvidence).toEqual([
      expect.objectContaining({
        evidence: [expect.objectContaining({ rawEventId: sourceEvent?.id })],
      }),
    ]);
    expect(eventsPage?.items).toEqual([
      expect.objectContaining({ id: sourceEvent?.id, source: 'telegram' }),
    ]);
    expect(detail?.connectedWork.timelineEvents).not.toContainEqual(
      expect.objectContaining({ id: weakEvents[0]?.id }),
    );
  });

  it('names the agent and shows its words when a note is related evidence', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const task = await scope.createObject({
      type: 'task',
      canonicalName: 'Rotate the Larkspur gateway certificate',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const body = JSON.stringify({
      source: 'mcp_remember',
      text: 'Rotate the Larkspur gateway certificate before Friday.',
    });
    await db.insert(rawEvents).values({
      teamId: TEAM_A,
      authorUserId: USER_OWNER,
      source: 'ingest_webhook',
      contentText: `Ingest webhook: MCP remember\nContent-Type: application/json\n\n${body}`,
      sourceMetadata: { ingest_origin: 'mcp_remember', agent: { harness: 'Claude Code' } },
      occurredAt: new Date('2026-06-29T11:00:00.000Z'),
      visibility: 'team',
    });

    const detail = await scope.getObject(task.id);

    const note = {
      source: 'Claude Code',
      contentText: 'Rotate the Larkspur gateway certificate before Friday.',
    };
    expect(detail?.connectedWork.timelineEvents).toEqual([expect.objectContaining(note)]);
    expect(detail?.provenance.relatedEvidence[0]?.evidence).toEqual([
      expect.objectContaining(note),
    ]);
  });

  it('keeps multi-kilobyte related evidence compact without duplicating raw content', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const task = await scope.createObject({
      type: 'task',
      canonicalName: 'Repair sample rollup calculations',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const longSuffix = ' multi-kilobyte audit evidence'.repeat(80);
    await db.insert(rawEvents).values(
      Array.from({ length: 10 }, (_, index) => ({
        teamId: TEAM_A,
        authorUserId: USER_OWNER,
        source: 'integration' as const,
        contentText: `Repair sample rollup calculations event ${index}.${longSuffix}`,
        occurredAt: new Date(`2026-07-10T10:${String(index).padStart(2, '0')}:00.000Z`),
        visibility: 'team' as const,
        sourceMetadata: { provider: 'github' },
      })),
    );

    const detail = await scope.getObject(task.id);

    expect(detail?.connectedWork.timelineEvents).toHaveLength(10);
    expect(detail?.provenance.relatedEvidence).toHaveLength(8);
    for (const entry of detail?.provenance.relatedEvidence ?? []) {
      expect(entry.title).toHaveLength(160);
      expect(entry.title.endsWith('...')).toBe(true);
      expect(entry.evidence).toHaveLength(1);
      expect(entry.evidence[0]?.contentText).toHaveLength(320);
      expect(entry.evidence[0]?.contentText?.endsWith('...')).toBe(true);
      expect(typeof entry.evidence[0]?.rawEventId).toBe('string');
    }
  });
});

describe('object scope — chat session isolation', () => {
  it('offers value followup only after an answer in the current user and team', async () => {
    const owner = withTeam(db, TEAM_A, USER_OWNER).objects;
    const member = withTeam(db, TEAM_A, USER_MEMBER).objects;
    const other = withTeam(db, TEAM_B, USER_OTHER_TEAM).objects;
    expect(await owner.hasCompletedChatAnswer()).toBe(false);
    const session = await owner.createChatSession();
    await owner.appendChatMessages(session.id, [{ role: 'user', content: 'Question' }]);
    expect(await owner.hasCompletedChatAnswer()).toBe(false);
    await owner.appendChatMessages(session.id, [{ role: 'assistant', content: { text: '  ' } }]);
    expect(await owner.hasCompletedChatAnswer()).toBe(false);
    await owner.appendChatMessages(session.id, [
      { role: 'assistant', content: { text: 'Answer' } },
    ]);
    expect(await owner.hasCompletedChatAnswer()).toBe(true);
    expect(await member.hasCompletedChatAnswer()).toBe(false);
    expect(await other.hasCompletedChatAnswer()).toBe(false);
  });

  it('only lets the creator read, append to, pin, and archive their chat sessions', async () => {
    const ownerScope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const memberScope = withTeam(db, TEAM_A, USER_MEMBER).objects;
    const object = await ownerScope.createObject({
      type: 'project',
      canonicalName: 'Internal AI thread',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const session = await ownerScope.createChatSession({ surface: 'future-provider' });
    expect(session.surface).toBe('future-provider');
    await db.insert(chatSurfaceSessionLinks).values({
      surface: 'future-provider',
      externalConversationKey: 'tenant:one:dm:one',
      teamId: TEAM_A,
      userId: USER_OWNER,
      chatSessionId: session.id,
    });
    const surfaceTurns = await db
      .insert(chatSurfaceTurns)
      .values({
        surface: 'future-provider',
        externalEventId: 'archive-event',
        externalMessageId: 'archive-message',
        externalConversationKey: 'tenant:one:dm:one',
        externalUserKey: 'tenant:one:user:owner',
        teamId: TEAM_A,
        userId: USER_OWNER,
        chatSessionId: session.id,
        questionText: 'Will this turn be cancelled?',
      })
      .returning({ id: chatSurfaceTurns.id });
    const surfaceTurnId = surfaceTurns[0]?.id;
    if (!surfaceTurnId) throw new Error('expected surface turn');
    await expect(ownerScope.chatSessionTitleStatus(session.id)).resolves.toEqual({
      exists: true,
      needsTitle: true,
    });

    await ownerScope.appendChatMessages(session.id, [
      { role: 'user', authorUserId: USER_OWNER, content: 'Summarize the rollout' },
    ]);
    const afterAppend = await db.select().from(chatSessions).where(eq(chatSessions.id, session.id));
    await ownerScope.setChatSessionTitle(session.id, 'Rollout summary', { touchUpdatedAt: false });
    await expect(ownerScope.chatSessionTitleStatus(session.id)).resolves.toEqual({
      exists: true,
      needsTitle: false,
    });

    await expect(memberScope.getChatSession(session.id)).resolves.toBeNull();
    await expect(memberScope.chatSessionTitleStatus(session.id)).resolves.toEqual({
      exists: false,
      needsTitle: false,
    });
    await expect(
      memberScope.appendChatMessages(session.id, [
        { role: 'user', authorUserId: USER_MEMBER, content: 'Intrude' },
      ]),
    ).rejects.toThrow('Session not found');

    await memberScope.setChatSessionTitle(session.id, 'Renamed by teammate');
    await memberScope.setUniqueChatSessionTitle(session.id, 'Uniquely renamed by teammate');
    await memberScope.archiveChatSession(session.id);
    await memberScope.linkChatSessionToObject(session.id, object.id);

    const rows = await db.select().from(chatSessions).where(eq(chatSessions.id, session.id));
    expect(rows[0]).toMatchObject({
      title: 'Rollout summary',
      pinnedEntityId: null,
      createdBy: USER_OWNER,
    });
    expect(rows[0]?.updatedAt.getTime()).toBe(afterAppend[0]?.updatedAt.getTime());
    expect(rows[0]?.archivedAt).toBeNull();
    expect(await db.select().from(chatSurfaceSessionLinks)).toHaveLength(1);
    expect(
      (
        await db
          .select({ status: chatSurfaceTurns.status })
          .from(chatSurfaceTurns)
          .where(eq(chatSurfaceTurns.id, surfaceTurnId))
      )[0]?.status,
    ).toBe('queued');

    await ownerScope.linkChatSessionToObject(session.id, object.id);
    await ownerScope.archiveChatSession(session.id);

    await expect(ownerScope.chatSessionExists(session.id)).resolves.toBe(false);
    await expect(ownerScope.chatSessionTitleStatus(session.id)).resolves.toEqual({
      exists: false,
      needsTitle: false,
    });
    await expect(ownerScope.getChatSession(session.id)).resolves.toBeNull();
    expect(await db.select().from(chatSurfaceSessionLinks)).toHaveLength(0);

    const messages = await db
      .select()
      .from(chatMessages)
      .where(eq(chatMessages.sessionId, session.id));
    expect(messages).toHaveLength(1);

    const archived = await db.select().from(chatSessions).where(eq(chatSessions.id, session.id));
    expect(archived[0]?.pinnedEntityId).toBe(object.id);
    expect(archived[0]?.archivedAt).toBeInstanceOf(Date);
    expect(
      (
        await db
          .select({ status: chatSurfaceTurns.status })
          .from(chatSurfaceTurns)
          .where(eq(chatSurfaceTurns.id, surfaceTurnId))
      )[0]?.status,
    ).toBe('cancelled');
  });

  it('assigns unique chat titles within the creator sidebar', async () => {
    const ownerScope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const first = await ownerScope.createChatSession();
    const second = await ownerScope.createChatSession();
    const otherUserScope = withTeam(db, TEAM_A, USER_MEMBER).objects;
    const otherUserSession = await otherUserScope.createChatSession();

    await ownerScope.setUniqueChatSessionTitle(first.id, 'Rollout summary', {
      touchUpdatedAt: false,
    });
    const beforeSecondTitle = await db
      .select()
      .from(chatSessions)
      .where(eq(chatSessions.id, second.id));
    await ownerScope.setUniqueChatSessionTitle(second.id, 'Rollout summary', {
      touchUpdatedAt: false,
    });
    await otherUserScope.setUniqueChatSessionTitle(otherUserSession.id, 'Rollout summary');

    const rows = await db
      .select({ id: chatSessions.id, title: chatSessions.title, updatedAt: chatSessions.updatedAt })
      .from(chatSessions)
      .where(inArray(chatSessions.id, [first.id, second.id, otherUserSession.id]));
    const titles = new Map(rows.map((row) => [row.id, row.title]));
    expect(titles.get(first.id)).toBe('Rollout summary');
    expect(titles.get(second.id)).toBe('Rollout summary 2');
    expect(titles.get(otherUserSession.id)).toBe('Rollout summary');
    expect(rows.find((row) => row.id === second.id)?.updatedAt.getTime()).toBe(
      beforeSecondTitle[0]?.updatedAt.getTime(),
    );
  });

  it('does not replace an existing title through the unique auto-title helper', async () => {
    const ownerScope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const session = await ownerScope.createChatSession({ title: 'Original title' });
    const beforeAutoTitle = await db
      .select()
      .from(chatSessions)
      .where(eq(chatSessions.id, session.id));

    await ownerScope.setUniqueChatSessionTitle(session.id, 'Late generated title', {
      touchUpdatedAt: false,
    });

    const rows = await db.select().from(chatSessions).where(eq(chatSessions.id, session.id));
    expect(rows[0]?.title).toBe('Original title');
    expect(rows[0]?.updatedAt.getTime()).toBe(beforeAutoTitle[0]?.updatedAt.getTime());
  });

  it('rejects pinning a chat session to an object from another team', async () => {
    const ownerScope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const otherScope = withTeam(db, TEAM_B, USER_OTHER_TEAM).objects;
    const session = await ownerScope.createChatSession({ title: 'Scoped session' });
    const otherTeamObject = await otherScope.createObject({
      type: 'project',
      canonicalName: 'Other team project',
      actor: { kind: 'user', userId: USER_OTHER_TEAM },
    });

    await expect(
      ownerScope.linkChatSessionToObject(session.id, otherTeamObject.id),
    ).rejects.toThrow('Pinned object not in this team');

    const rows = await db.select().from(chatSessions).where(eq(chatSessions.id, session.id));
    expect(rows[0]?.pinnedEntityId).toBeNull();
  });

  it('stores and appends a capped dashboard context trail on a chat session', async () => {
    const ownerScope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const object = await ownerScope.createObject({
      type: 'project',
      canonicalName: 'Launch plan',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const session = await ownerScope.createChatSession({
      contextTrail: [
        {
          kind: 'object',
          href: `/app/objects/${object.id}`,
          label: 'Launch plan',
          objectId: object.id,
        },
      ],
    });

    expect(session.pinnedEntityId).toBe(object.id);
    expect(session.contextTrail).toEqual([
      {
        kind: 'object',
        href: `/app/objects/${object.id}`,
        label: 'Launch plan',
        objectId: object.id,
      },
    ]);

    const documentId = '55555555-5555-4555-8555-555555555555';
    const merged = await ownerScope.mergeChatSessionContextTrail(session.id, [
      {
        kind: 'document',
        href: `/app/documents/${documentId}`,
        label: 'Q3 contract',
        documentId,
      },
      {
        kind: 'object',
        href: `/app/objects/${object.id}`,
        label: 'Launch plan',
        objectId: object.id,
      },
    ]);

    expect(merged.map((ref) => ref.kind)).toEqual(['document', 'object']);
    const loaded = await ownerScope.getChatSession(session.id);
    expect(loaded?.session.contextTrail.map((ref) => ref.kind)).toEqual(['document', 'object']);

    await ownerScope.archiveChatSession(session.id);
    const afterArchive = await ownerScope.mergeChatSessionContextTrail(session.id, [
      {
        kind: 'page',
        href: '/app/connections',
        label: 'Connections',
      },
    ]);
    expect(afterArchive).toEqual([]);
  });
});

describe('object scope — archive visibility', () => {
  it('hides archived objects when requested', async () => {
    const ownerScope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const object = await ownerScope.createObject({
      type: 'task',
      canonicalName: 'Archive me',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    await ownerScope.archiveObject(object.id, { kind: 'user', userId: USER_OWNER });

    await expect(ownerScope.listObjects({ archived: false })).resolves.not.toContainEqual(
      expect.objectContaining({ id: object.id }),
    );
    await expect(ownerScope.listObjects({ archived: true })).resolves.toContainEqual(
      expect.objectContaining({ id: object.id }),
    );

    await db.insert(entities).values({
      id: '99999999-9999-9999-9999-999999999999',
      teamId: TEAM_A,
      type: 'task',
      canonicalName: 'Merged duplicate',
      mergedIntoId: object.id,
    });
    await expect(ownerScope.listObjects({ archived: true })).resolves.not.toContainEqual(
      expect.objectContaining({ canonicalName: 'Merged duplicate' }),
    );
  });

  it('does not rewrite archivedAt when archiving an already archived object', async () => {
    const ownerScope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const object = await ownerScope.createObject({
      type: 'task',
      canonicalName: 'Archive once',
      actor: { kind: 'user', userId: USER_OWNER },
    });

    const first = await ownerScope.archiveObject(object.id, {
      kind: 'user',
      userId: USER_OWNER,
    });
    const second = await ownerScope.archiveObject(object.id, {
      kind: 'user',
      userId: USER_OWNER,
    });

    expect(first.changedFields).toEqual(['archivedAt']);
    expect(second.changedFields).toEqual([]);
    expect(second.archivedAt?.getTime()).toBe(first.archivedAt?.getTime());
    const changeRows = await db
      .select()
      .from(objectChanges)
      .where(eq(objectChanges.entityId, object.id));
    expect(
      changeRows
        .filter((change) => change.field === 'archivedAt' || change.field === '__create__')
        .every((change) => change.sourceEventId === null),
    ).toBe(true);

    const outputs = await db
      .select()
      .from(reconciliationOutputs)
      .where(eq(reconciliationOutputs.targetId, object.id));
    expect(outputs.map((output) => output.operation).sort()).toEqual([
      'archive_or_cancel',
      'create',
    ]);
    const archiveOutput = outputs.find((output) => output.operation === 'archive_or_cancel');
    expect(archiveOutput).toEqual(
      expect.objectContaining({
        outputKind: 'direct_write',
        targetKind: 'object',
        status: 'applied',
        requiresApproval: false,
        visibility: 'team',
        visibilityFloor: 'team',
      }),
    );
    expect(archiveOutput?.payload).toEqual(
      expect.objectContaining({
        system_event_kind: 'object_update',
        changed_fields: ['archivedAt'],
      }),
    );
    expect(archiveOutput?.authorityDecision).toEqual(
      expect.objectContaining({
        target_kind: 'object',
        target_field: '__archive__',
      }),
    );
  });

  it('searches exact object names outside the recent list window', async () => {
    await pg.query(
      `INSERT INTO entities (team_id, type, canonical_name, status, aliases, metadata, updated_at)
       VALUES ($1, 'company', 'Ancient Customer Contract', 'open', '[]'::jsonb, '{}'::jsonb, '2020-01-01T00:00:00.000Z')`,
      [TEAM_A],
    );
    await pg.query(
      `INSERT INTO entities (team_id, type, canonical_name, status, aliases, metadata, updated_at)
       SELECT $1, 'company', 'Recent filler ' || gs::text, 'open', '[]'::jsonb, '{}'::jsonb, '2026-01-01T00:00:00.000Z'::timestamptz + (gs || ' seconds')::interval
       FROM generate_series(1, 500) AS gs`,
      [TEAM_A],
    );
    const ownerScope = withTeam(db, TEAM_A, USER_OWNER).objects;

    const recent = await ownerScope.listObjects({ archived: false, limit: 500 });
    expect(recent.map((row) => row.canonicalName)).not.toContain('Ancient Customer Contract');

    const found = await ownerScope.searchObjects({
      query: 'Ancient Customer Contract',
      archived: false,
      limit: 10,
    });
    expect(found.map((row) => row.canonicalName)).toEqual(['Ancient Customer Contract']);
  });

  it('requires every object search token to match across indexed object fields', async () => {
    await pg.query(
      `INSERT INTO entities (team_id, type, canonical_name, status, aliases, metadata, updated_at)
       VALUES
         ($1, 'company', 'Acme Corporation', 'open', '[]'::jsonb, '{}'::jsonb, '2026-01-01T00:00:00.000Z'),
         ($1, 'project', 'Acme Migration', 'open', '[]'::jsonb, '{}'::jsonb, '2026-01-01T00:00:01.000Z'),
         ($1, 'company', 'Beta Corporation', 'open', '[]'::jsonb, '{}'::jsonb, '2026-01-01T00:00:02.000Z')`,
      [TEAM_A],
    );
    const ownerScope = withTeam(db, TEAM_A, USER_OWNER).objects;

    const found = await ownerScope.searchObjects({
      query: 'acme company',
      archived: false,
      limit: 10,
    });

    expect(found.map((row) => row.canonicalName)).toEqual(['Acme Corporation']);
  });

  it('finds tasks without a category when searching for Uncategorized', async () => {
    await pg.query(
      `INSERT INTO entities (team_id, type, canonical_name, status, aliases, metadata, task_category)
       VALUES ($1, 'task', 'Prepare launch notes', 'todo', '[]'::jsonb, '{}'::jsonb, NULL)`,
      [TEAM_A],
    );
    const ownerScope = withTeam(db, TEAM_A, USER_OWNER).objects;

    const found = await ownerScope.searchObjects({
      query: 'Uncategorized',
      type: 'task',
      archived: false,
      limit: 10,
    });

    expect(found.map((row) => row.canonicalName)).toEqual(['Prepare launch notes']);
  });

  it('matches object search tokens against aliases case-insensitively', async () => {
    await pg.query(
      `INSERT INTO entities (team_id, type, canonical_name, status, aliases, metadata, updated_at)
       VALUES
         ($1, 'company', 'Acme Corporation', 'open', '["Acme Corp"]'::jsonb, '{}'::jsonb, '2026-01-01T00:00:00.000Z'),
         ($1, 'company', 'Beta Corporation', 'open', '[]'::jsonb, '{}'::jsonb, '2026-01-01T00:00:01.000Z')`,
      [TEAM_A],
    );
    const ownerScope = withTeam(db, TEAM_A, USER_OWNER).objects;

    const found = await ownerScope.searchObjects({
      query: 'acme corp',
      archived: false,
      limit: 10,
    });

    expect(found.map((row) => row.canonicalName)).toEqual(['Acme Corporation']);
  });

  it('lists object, search, and notification pages beyond the old 500-row cap', async () => {
    await pg.query(
      `INSERT INTO entities (team_id, type, canonical_name, status, aliases, metadata, updated_at)
       SELECT $1, 'task', 'Bulk Window Task ' || gs::text, 'open', '[]'::jsonb, '{}'::jsonb, '2026-01-01T00:00:00.000Z'::timestamptz + (gs || ' seconds')::interval
       FROM generate_series(1, 501) AS gs`,
      [TEAM_A],
    );
    await pg.query(
      `INSERT INTO notifications (team_id, user_id, kind, summary, payload, created_at)
       SELECT $1, $2, 'mention', 'Bulk notification ' || gs::text, '{}'::jsonb, '2026-01-01T00:00:00.000Z'::timestamptz + (gs || ' seconds')::interval
       FROM generate_series(1, 501) AS gs`,
      [TEAM_A, USER_OWNER],
    );
    const ownerScope = withTeam(db, TEAM_A, USER_OWNER).objects;

    await expect(
      ownerScope.listObjects({ archived: false, type: 'task', limit: 501 }),
    ).resolves.toHaveLength(501);
    await expect(
      ownerScope.searchObjects({ query: 'Bulk Window Task', archived: false, limit: 501 }),
    ).resolves.toHaveLength(501);
    await expect(ownerScope.listNotifications({ limit: 501 })).resolves.toHaveLength(501);
  });

  it('lists notifications newest first regardless of when they were read', async () => {
    await pg.query(
      `INSERT INTO notifications (team_id, user_id, kind, summary, payload, created_at, read_at)
       VALUES
         ($1, $2, 'mention', 'Old notification', '{}'::jsonb, '2026-01-01T00:00:00.000Z', '2026-01-01T01:00:00.000Z'),
         ($1, $2, 'mention', 'Middle notification', '{}'::jsonb, '2026-01-02T00:00:00.000Z', '2026-01-02T01:00:00.000Z'),
         ($1, $2, 'mention', 'New notification', '{}'::jsonb, '2026-01-03T00:00:00.000Z', '2026-01-03T01:00:00.000Z')`,
      [TEAM_A, USER_OWNER],
    );
    const ownerScope = withTeam(db, TEAM_A, USER_OWNER).objects;

    const rows = await ownerScope.listNotifications({ limit: 3 });

    expect(rows.map((row) => row.summary)).toEqual([
      'New notification',
      'Middle notification',
      'Old notification',
    ]);
  });

  it('returns no object search results for queries without searchable tokens', async () => {
    await pg.query(
      `INSERT INTO entities (team_id, type, canonical_name, status, aliases, metadata, updated_at)
       VALUES ($1, 'project', 'Visible Recent Object', 'open', '[]'::jsonb, '{}'::jsonb, '2026-01-01T00:00:00.000Z')`,
      [TEAM_A],
    );
    const ownerScope = withTeam(db, TEAM_A, USER_OWNER).objects;

    await expect(
      ownerScope.searchObjects({ query: '---', archived: false, limit: 10 }),
    ).resolves.toEqual([]);
  });

  it('searches non-Latin object-name prefixes and exact aliases', async () => {
    await pg.query(
      `INSERT INTO entities (team_id, type, canonical_name, status, aliases, metadata, updated_at)
       VALUES ($1, 'project', '東京 Project', 'open', '["首都"]'::jsonb, '{}'::jsonb, '2026-01-01T00:00:00.000Z')`,
      [TEAM_A],
    );
    const ownerScope = withTeam(db, TEAM_A, USER_OWNER).objects;

    const foundByName = await ownerScope.searchObjects({
      query: '東京',
      archived: false,
      limit: 10,
    });
    const foundByAlias = await ownerScope.searchObjects({
      query: '首都',
      archived: false,
      limit: 10,
    });

    expect(foundByName.map((row) => row.canonicalName)).toEqual(['東京 Project']);
    expect(foundByAlias.map((row) => row.canonicalName)).toEqual(['東京 Project']);
  });

  it('lists objects after an updated-at cursor', async () => {
    const newestId = '00000000-0000-4000-8000-000000000101';
    const middleId = '00000000-0000-4000-8000-000000000102';
    const oldestId = '00000000-0000-4000-8000-000000000103';
    await db.insert(entities).values([
      {
        id: newestId,
        teamId: TEAM_A,
        type: 'task',
        canonicalName: 'Cursor newest',
        updatedAt: new Date('2026-06-01T10:00:03.000Z'),
      },
      {
        id: middleId,
        teamId: TEAM_A,
        type: 'task',
        canonicalName: 'Cursor middle',
        updatedAt: new Date('2026-06-01T10:00:02.000Z'),
      },
      {
        id: oldestId,
        teamId: TEAM_A,
        type: 'task',
        canonicalName: 'Cursor oldest',
        updatedAt: new Date('2026-06-01T10:00:01.000Z'),
      },
    ]);
    const ownerScope = withTeam(db, TEAM_A, USER_OWNER).objects;

    const rows = await ownerScope.listObjects({
      archived: false,
      type: 'task',
      limit: 20,
      cursor: encodeCursor({ at: '2026-06-01T10:00:02.000Z', id: middleId }),
    });
    const rowIds = rows.map((row) => row.id);

    expect(rowIds).toContain(oldestId);
    expect(rowIds).not.toContain(newestId);
    expect(rowIds).not.toContain(middleId);
  });

  it('pages active objects before newer closed work, with no gaps between groups', async () => {
    await pg.query(
      `INSERT INTO entities (id, team_id, type, canonical_name, status, updated_at)
       VALUES
         ('00000000-0000-4000-8000-000000000101', $1, 'task', 'Active task', 'doing', '2026-06-01T10:00:01.123456Z'),
         ('00000000-0000-4000-8000-000000000102', $1, 'project', 'Active project', 'active', '2026-06-01T10:00:01.123456Z'),
         ('00000000-0000-4000-8000-000000000103', $1, 'task', 'Finished task', 'DONE', '2026-06-01T10:00:03Z'),
         ('00000000-0000-4000-8000-000000000104', $1, 'incident', 'Resolved incident', 'resolved', '2026-06-01T10:00:02Z')`,
      [TEAM_A],
    );
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const filter = { archived: false, order: 'active' as const, limit: 1 };
    let cursor: string | null = null;
    for (const [name, rank] of [
      ['Active project', 1],
      ['Active task', 1],
      ['Finished task', 0],
      ['Resolved incident', 0],
    ] as const) {
      const [item] = await scope.listObjects({ ...filter, cursor });
      if (!item) throw new Error(`Expected a row for ${name}`);
      expect(item.canonicalName).toBe(name);
      cursor = encodeCursor({ at: item.updatedAt.toISOString(), id: item.id, rank });
    }
    await expect(scope.listObjects({ ...filter, cursor })).resolves.toEqual([]);
    await expect(scope.listObjects({ ...filter, type: 'task', status: 'DONE' })).resolves.toEqual([
      expect.objectContaining({ canonicalName: 'Finished task' }),
    ]);
  });
});

describe('object scope — relationships', () => {
  it('stores related relationships in canonical endpoint order, dedupes reverse inserts, and emits direct-write outputs', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    // Use non-employment types: person↔company related is owned by setPersonCompany.
    const first = await scope.createObject({
      type: 'project',
      canonicalName: 'Atlas rollout',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const second = await scope.createObject({
      type: 'deal',
      canonicalName: 'Acme renewal',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const [expectedFrom, expectedTo] = [first.id, second.id].sort();

    const created = await scope.addRelationship({
      fromEntityId: second.id,
      toEntityId: first.id,
      kind: 'related',
      actorUserId: USER_OWNER,
    });
    const duplicate = await scope.addRelationship({
      fromEntityId: first.id,
      toEntityId: second.id,
      kind: 'related',
      actorUserId: USER_OWNER,
    });

    expect(duplicate?.id).toBe(created?.id);
    const relationshipId = created?.id;
    if (!relationshipId) throw new Error('expected relationship id');
    const relationships = await db
      .select()
      .from(entityRelationships)
      .where(eq(entityRelationships.teamId, TEAM_A));
    expect(relationships).toEqual([
      expect.objectContaining({
        fromEntityId: expectedFrom,
        toEntityId: expectedTo,
        kind: 'related',
      }),
    ]);

    const linkEventRows = await db.select().from(rawEvents).where(eq(rawEvents.teamId, TEAM_A));
    const linkEvent = linkEventRows.find(
      (row) => (row.sourceMetadata as { kind?: string } | null)?.kind === 'relationship_create',
    );
    expect(linkEvent?.id).toEqual(expect.any(String));
    const linkOutputs = await db
      .select()
      .from(reconciliationOutputs)
      .where(eq(reconciliationOutputs.targetId, relationshipId));
    expect(linkOutputs).toHaveLength(1);
    expect(linkOutputs[0]).toMatchObject({
      outputKind: 'direct_write',
      targetKind: 'object_relationship',
      operation: 'link',
      status: 'applied',
      requiresApproval: false,
      visibility: 'team',
      visibilityFloor: 'team',
    });
    expect(linkOutputs[0]?.sourceRefs).toEqual([
      expect.objectContaining({
        source: 'system',
        rawEventId: linkEvent?.id,
      }),
    ]);
    const linkSourceRefs = linkOutputs[0]?.sourceRefs as
      { sourcePayloadRef?: string | null }[] | undefined;
    const linkSourceRef = linkSourceRefs?.[0];
    expect(linkSourceRef?.sourcePayloadRef).toMatch(
      /^inline:\/\/timeline\/system\/relationship_create\//,
    );
    expect(linkOutputs[0]?.sourcePayloadRefs).toEqual([
      expect.stringMatching(/^inline:\/\/timeline\/system\/relationship_create\//),
    ]);
    expect(linkOutputs[0]?.payload).toMatchObject({
      source: 'system',
      system_event_kind: 'relationship_create',
      relationship_id: relationshipId,
      from_entity_id: expectedFrom,
      to_entity_id: expectedTo,
      relationship_kind: 'related',
      actor_kind: 'user',
      actor_user_id: USER_OWNER,
    });
    expect(linkOutputs[0]?.authorityDecision).toMatchObject({
      decision: 'direct_write',
      authority_decision: 'direct',
      source: 'system',
      target_kind: 'object_relationship',
      target_field: '__relationship_create__',
    });

    const removedRelationship = await scope.removeRelationship(relationshipId, {
      kind: 'user',
      userId: USER_OWNER,
    });
    expect(removedRelationship.removed).toBe(true);
    expect(removedRelationship.touchedIds.length).toBeGreaterThan(0);
    const relationshipChangeRows = await db
      .select()
      .from(objectChanges)
      .where(eq(objectChanges.teamId, TEAM_A));
    expect(
      relationshipChangeRows
        .filter((change) =>
          ['__relationship_create__', '__relationship_delete__'].includes(change.field),
        )
        .every((change) => change.sourceEventId === null),
    ).toBe(true);
    const unlinkEventRows = await db.select().from(rawEvents).where(eq(rawEvents.teamId, TEAM_A));
    const unlinkEvent = unlinkEventRows.find(
      (row) => (row.sourceMetadata as { kind?: string } | null)?.kind === 'relationship_delete',
    );
    expect(unlinkEvent?.id).toEqual(expect.any(String));
    const relationshipOutputs = await db
      .select()
      .from(reconciliationOutputs)
      .where(eq(reconciliationOutputs.targetId, relationshipId));
    expect(relationshipOutputs.map((output) => output.operation).sort()).toEqual([
      'link',
      'unlink',
    ]);
    const unlinkOutput = relationshipOutputs.find((output) => output.operation === 'unlink');
    expect(unlinkOutput).toMatchObject({
      outputKind: 'direct_write',
      targetKind: 'object_relationship',
      operation: 'unlink',
      status: 'applied',
      requiresApproval: false,
      visibility: 'team',
      visibilityFloor: 'team',
    });
    expect(unlinkOutput?.sourceRefs).toEqual([
      expect.objectContaining({
        source: 'system',
        rawEventId: unlinkEvent?.id,
      }),
    ]);
    const unlinkSourceRefs = unlinkOutput?.sourceRefs as
      { sourcePayloadRef?: string | null }[] | undefined;
    const unlinkSourceRef = unlinkSourceRefs?.[0];
    expect(unlinkSourceRef?.sourcePayloadRef).toMatch(
      /^inline:\/\/timeline\/system\/relationship_delete\//,
    );
    expect(unlinkOutput?.sourcePayloadRefs).toEqual([
      expect.stringMatching(/^inline:\/\/timeline\/system\/relationship_delete\//),
    ]);
    expect(unlinkOutput?.payload).toMatchObject({
      source: 'system',
      system_event_kind: 'relationship_delete',
      relationship_id: relationshipId,
      from_entity_id: expectedFrom,
      to_entity_id: expectedTo,
      relationship_kind: 'related',
    });
    expect(unlinkOutput?.authorityDecision).toMatchObject({
      decision: 'direct_write',
      authority_decision: 'direct',
      source: 'system',
      target_kind: 'object_relationship',
      target_field: '__relationship_delete__',
    });
  });

  it('collapses reverse related duplicates when transferring relationships during merge', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const survivor = await scope.createObject({
      type: 'company',
      canonicalName: 'Acme',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const duplicate = await scope.createObject({
      type: 'company',
      canonicalName: 'ACME Ltd',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    // Project (not person): person↔company related edges are exclusive via setPersonCompany.
    const project = await scope.createObject({
      type: 'project',
      canonicalName: 'Atlas rollout',
      actor: { kind: 'user', userId: USER_OWNER },
    });

    await scope.addRelationship({
      fromEntityId: survivor.id,
      toEntityId: project.id,
      kind: 'related',
      actorUserId: USER_OWNER,
    });
    await scope.addRelationship({
      fromEntityId: project.id,
      toEntityId: duplicate.id,
      kind: 'related',
      actorUserId: USER_OWNER,
    });

    await scope.mergeObjects({
      survivorId: survivor.id,
      mergedIds: [duplicate.id],
      actor: { kind: 'user', userId: USER_OWNER },
    });

    const [expectedFrom, expectedTo] = [survivor.id, project.id].sort();
    const relationships = await db
      .select()
      .from(entityRelationships)
      .where(eq(entityRelationships.teamId, TEAM_A));
    expect(
      relationships.filter(
        (relationship) =>
          relationship.kind === 'related' &&
          relationship.fromEntityId === expectedFrom &&
          relationship.toEntityId === expectedTo,
      ),
    ).toHaveLength(1);
    expect(relationships).not.toContainEqual(
      expect.objectContaining({ fromEntityId: duplicate.id }),
    );
    expect(relationships).not.toContainEqual(expect.objectContaining({ toEntityId: duplicate.id }));
  });
});

describe('object scope — section feeds', () => {
  it('orders fact rows by source event time so older backfills do not look newer', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const project = await scope.createObject({
      type: 'project',
      canonicalName: 'Atlas rollout',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const eventRows = await db
      .insert(rawEvents)
      .values([
        {
          teamId: TEAM_A,
          authorUserId: USER_OWNER,
          source: 'system',
          contentText: 'Older evidence extracted later',
          visibility: 'team',
          occurredAt: new Date('2026-06-14T09:00:00.000Z'),
        },
        {
          teamId: TEAM_A,
          authorUserId: USER_OWNER,
          source: 'telegram',
          contentText: 'Newer evidence extracted earlier',
          visibility: 'team',
          occurredAt: new Date('2026-06-15T09:00:00.000Z'),
        },
      ])
      .returning({ id: rawEvents.id });
    const olderEventId = eventRows[0]?.id;
    const newerEventId = eventRows[1]?.id;
    if (!olderEventId || !newerEventId) throw new Error('Failed to insert test raw events');
    const factRows = await db
      .insert(facts)
      .values([
        {
          teamId: TEAM_A,
          rawEventId: olderEventId,
          statement: 'Older source claim.',
          confidence: 0.9,
          modelVersion: 'test',
          extractedAt: new Date('2026-06-16T09:00:00.000Z'),
        },
        {
          teamId: TEAM_A,
          rawEventId: newerEventId,
          statement: 'Newer source claim.',
          confidence: 0.9,
          modelVersion: 'test',
          extractedAt: new Date('2026-06-15T10:00:00.000Z'),
        },
      ])
      .returning({ id: facts.id });
    const olderFactId = factRows[0]?.id;
    const newerFactId = factRows[1]?.id;
    if (!olderFactId || !newerFactId) throw new Error('Failed to insert test facts');
    await db.insert(factEntities).values([
      { factId: olderFactId, entityId: project.id, role: 'subject' },
      { factId: newerFactId, entityId: project.id, role: 'subject' },
    ]);

    const page = await scope.getObjectSectionPage(project.id, 'facts');

    expect(page?.items).toEqual([
      expect.objectContaining({
        id: newerFactId,
        statement: 'Newer source claim.',
        occurredAt: new Date('2026-06-15T09:00:00.000Z'),
        source: 'telegram',
      }),
      expect.objectContaining({
        id: olderFactId,
        statement: 'Older source claim.',
        occurredAt: new Date('2026-06-14T09:00:00.000Z'),
        source: 'system',
      }),
    ]);
  });

  it('includes other active objects attached to the same fact', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const project = await scope.createObject({
      type: 'project',
      canonicalName: 'Atlas rollout',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const customer = await scope.createObject({
      type: 'company',
      canonicalName: 'Northwind',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const owner = await scope.createObject({
      type: 'person',
      canonicalName: 'Mia Chen',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const otherTeamObject = await withTeam(db, TEAM_B, USER_OTHER_TEAM).objects.createObject({
      type: 'company',
      canonicalName: 'Other Team Co',
      actor: { kind: 'user', userId: USER_OTHER_TEAM },
    });
    const event = await db
      .insert(rawEvents)
      .values({
        teamId: TEAM_A,
        authorUserId: USER_OWNER,
        source: 'system',
        contentText: 'Atlas rollout evidence',
        visibility: 'team',
      })
      .returning({ id: rawEvents.id });
    const eventId = event[0]?.id;
    if (!eventId) throw new Error('Failed to insert test raw event');
    const fact = await db
      .insert(facts)
      .values({
        teamId: TEAM_A,
        rawEventId: eventId,
        statement: 'Atlas rollout depends on Northwind approval from Mia Chen.',
        confidence: 0.9,
        modelVersion: 'test',
      })
      .returning({ id: facts.id });
    const factId = fact[0]?.id;
    if (!factId) throw new Error('Failed to insert test fact');
    await db.insert(factEntities).values([
      { factId, entityId: project.id, role: 'subject' },
      { factId, entityId: customer.id, role: 'object' },
      { factId, entityId: owner.id, role: 'subject' },
      { factId, entityId: owner.id, role: 'topic' },
      { factId, entityId: otherTeamObject.id, role: 'topic' },
    ]);

    const page = await scope.getObjectSectionPage(project.id, 'facts');

    expect(page?.items).toEqual([
      expect.objectContaining({
        id: factId,
        statement: 'Atlas rollout depends on Northwind approval from Mia Chen.',
        sharedObjects: [
          {
            id: owner.id,
            canonicalName: 'Mia Chen',
            type: 'person',
            role: 'subject, topic',
          },
          {
            id: customer.id,
            canonicalName: 'Northwind',
            type: 'company',
            role: 'object',
          },
        ],
      }),
    ]);
  });
});

describe('object scope — merge cleanup', () => {
  it('transfers personal pins to the survivor and dedupes users who pinned both objects', async () => {
    const workspace = withTeam(db, TEAM_A, USER_OWNER);
    const memberWorkspace = withTeam(db, TEAM_A, USER_MEMBER);
    const survivor = await workspace.objects.createObject({
      type: 'company',
      canonicalName: 'Acme',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const duplicate = await workspace.objects.createObject({
      type: 'company',
      canonicalName: 'Acme Incorporated',
      actor: { kind: 'user', userId: USER_OWNER },
    });

    await workspace.pins.pin({ kind: 'object', key: duplicate.id });
    await memberWorkspace.pins.pin({ kind: 'object', key: survivor.id });
    await memberWorkspace.pins.pin({ kind: 'object', key: duplicate.id });

    await workspace.objects.mergeObjects({
      survivorId: survivor.id,
      mergedIds: [duplicate.id],
      actor: { kind: 'user', userId: USER_OWNER },
    });

    await expect(workspace.pins.list()).resolves.toMatchObject({
      items: [expect.objectContaining({ target: { kind: 'object', key: survivor.id } })],
    });
    await expect(memberWorkspace.pins.list()).resolves.toMatchObject({
      items: [expect.objectContaining({ target: { kind: 'object', key: survivor.id } })],
    });
    const pinRows = await db.select().from(userPins).where(eq(userPins.teamId, TEAM_A));
    expect(pinRows).toHaveLength(2);
    expect(pinRows.every((pin) => pin.targetKey === survivor.id)).toBe(true);
  });

  it('migrates Drive selection links from merged objects onto the survivor', async () => {
    const workspace = withTeam(db, TEAM_A, USER_OWNER);
    const survivor = await workspace.objects.createObject({
      type: 'company',
      canonicalName: 'Northstar',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const duplicate = await workspace.objects.createObject({
      type: 'company',
      canonicalName: 'North Star Inc',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_A,
        connectedByUserId: USER_OWNER,
        provider: 'google_drive',
        displayName: 'Google Drive',
        externalAccountId: 'drive-acct-merge-selection',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');
    await db.insert(integrationSelections).values({
      integrationId: integration.id,
      selectionKind: 'drive.folder',
      externalId: 'clients',
      linkedObjectId: duplicate.id,
    });

    await workspace.objects.mergeObjects({
      survivorId: survivor.id,
      mergedIds: [duplicate.id],
      actor: { kind: 'user', userId: USER_OWNER },
    });

    const [selection] = await db
      .select()
      .from(integrationSelections)
      .where(eq(integrationSelections.integrationId, integration.id));
    expect(selection?.linkedObjectId).toBe(survivor.id);
  });

  it('merges compatible objects, moves derived rows, dedupes edges, and hides merged rows', async () => {
    const workspace = withTeam(db, TEAM_A, USER_OWNER);
    const scope = workspace.objects;
    const survivor = await scope.createObject({
      type: 'company',
      canonicalName: 'PwC',
      aliases: ['PricewaterhouseCoopers'],
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const typo = await scope.createObject({
      type: 'company',
      canonicalName: 'PVC',
      aliases: ['P.W.C.'],
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const vendor = await scope.createObject({
      type: 'vendor',
      canonicalName: 'PwC Finland',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const related = await scope.createObject({
      type: 'project',
      canonicalName: 'Audit rollout',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const task = await scope.createObject({
      type: 'task',
      canonicalName: 'Follow up with PwC',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    // Historical data can contain task → non-project child edges. The rollout
    // preserves and retargets those legacy edges, while new parentObjectId
    // writes are reserved for the dedicated primary Project field.
    await db.insert(entityRelationships).values({
      teamId: TEAM_A,
      fromEntityId: task.id,
      toEntityId: typo.id,
      kind: 'child',
      createdBy: USER_OWNER,
    });
    const board = await workspace.boards.createBoard({
      name: 'Pilot pipeline',
      templateKind: 'pipeline',
      lanes: [
        { name: 'Discussed', kind: 'active' },
        { name: 'Contract signed', kind: 'done' },
      ],
    });
    const survivorCard = await workspace.boards.addBoardItem(board.id, {
      entityId: survivor.id,
      laneId: board.lanes[0]?.id ?? null,
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const typoCardDueAt = new Date('2026-11-05T11:00:00.000Z');
    const typoCard = await workspace.boards.addBoardItem(board.id, {
      entityId: typo.id,
      laneId: board.lanes[1]?.id ?? null,
      responsibleUserId: USER_MEMBER,
      dueAt: typoCardDueAt,
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const [typoDueEventBeforeMerge] = await db
      .select()
      .from(calendarEvents)
      .where(eq(calendarEvents.teamId, TEAM_A));
    expect(typoDueEventBeforeMerge).toEqual(
      expect.objectContaining({
        startAt: new Date('2026-11-04T22:00:00.000Z'),
        allDay: true,
        deletedAt: null,
      }),
    );
    const [staleTypoObjectDueEvent] = await db
      .insert(calendarEvents)
      .values({
        teamId: TEAM_A,
        createdByUserId: USER_OWNER,
        title: 'Due: PVC',
        startAt: new Date('2026-11-06T11:00:00.000Z'),
        endAt: new Date('2026-11-06T11:30:00.000Z'),
        timezone: 'UTC',
        metadata: {
          kind: 'due_date',
          source: 'object',
          entity_id: typo.id,
        },
      })
      .returning();
    if (!staleTypoObjectDueEvent) throw new Error('Failed to insert object due event');

    await scope.addRelationship({
      fromEntityId: survivor.id,
      toEntityId: related.id,
      kind: 'related',
      actorUserId: USER_OWNER,
    });
    await scope.addRelationship({
      fromEntityId: typo.id,
      toEntityId: related.id,
      kind: 'related',
      actorUserId: USER_OWNER,
    });
    await scope.createNote({
      entityId: typo.id,
      body: 'Duplicate spelling from capture',
      authorUserId: USER_OWNER,
    });
    await scope.createNote({
      entityId: survivor.id,
      body: 'Existing survivor note',
      authorUserId: USER_OWNER,
    });
    const event = await db
      .insert(rawEvents)
      .values({
        teamId: TEAM_A,
        authorUserId: USER_OWNER,
        source: 'system',
        contentText: 'PwC evidence',
        visibility: 'team',
      })
      .returning({ id: rawEvents.id });
    const eventId = event[0]?.id;
    if (!eventId) throw new Error('Failed to insert test raw event');
    const fact = await db
      .insert(facts)
      .values({
        teamId: TEAM_A,
        rawEventId: eventId,
        statement: 'PVC is PwC',
        confidence: 0.9,
        modelVersion: 'test',
      })
      .returning({ id: facts.id });
    const factId = fact[0]?.id;
    if (!factId) throw new Error('Failed to insert test fact');
    await db.insert(factEntities).values({
      factId,
      entityId: typo.id,
      role: 'subject',
    });
    const survivorFact = await db
      .insert(facts)
      .values({
        teamId: TEAM_A,
        rawEventId: eventId,
        statement: 'PwC is already known',
        confidence: 0.9,
        modelVersion: 'test',
      })
      .returning({ id: facts.id });
    const survivorFactId = survivorFact[0]?.id;
    if (!survivorFactId) throw new Error('Failed to insert survivor test fact');
    await db.insert(factEntities).values({
      factId: survivorFactId,
      entityId: survivor.id,
      role: 'subject',
    });

    const preview = await scope.getObjectMergePreview(
      [survivor.id, typo.id, vendor.id],
      survivor.id,
    );
    expect(preview.survivorId).toBe(survivor.id);
    expect(preview.aliasesToAdd).toEqual(expect.arrayContaining(['PVC', 'P.W.C.', 'PwC Finland']));
    expect(preview.counts).toMatchObject({ facts: 2, notes: 2, relationships: 3, openTasks: 1 });
    expect(preview.countsBySurvivorId[survivor.id]).toMatchObject({
      facts: 2,
      notes: 2,
      relationships: 3,
      openTasks: 1,
    });
    expect(preview.countsBySurvivorId[typo.id]).toEqual(preview.countsBySurvivorId[survivor.id]);
    expect(preview.factSamplesByObjectId[survivor.id]).toEqual([
      expect.objectContaining({ statement: 'PwC is already known' }),
    ]);
    expect(preview.factSamplesByObjectId[typo.id]).toEqual([
      expect.objectContaining({ statement: 'PVC is PwC' }),
    ]);

    await expect(
      scope.mergeObjects({
        survivorId: survivor.id,
        mergedIds: [typo.id, vendor.id],
        actor: { kind: 'user', userId: USER_OWNER },
      }),
    ).resolves.toMatchObject({ mergedIds: [typo.id, vendor.id] });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(qdrantFakes.deletePointsForSource).toHaveBeenCalledWith(
      expect.objectContaining({
        teamId: TEAM_A,
        scope: 'object',
        sourceId: typo.id,
      }),
    );
    expect(qdrantFakes.deletePointsForSource).toHaveBeenCalledWith(
      expect.objectContaining({
        teamId: TEAM_A,
        scope: 'entity',
        sourceId: typo.id,
      }),
    );
    expect(qdrantFakes.deletePointsForSource).toHaveBeenCalledWith(
      expect.objectContaining({
        teamId: TEAM_A,
        scope: 'object',
        sourceId: vendor.id,
      }),
    );
    expect(qdrantFakes.deletePointsForSource).toHaveBeenCalledWith(
      expect.objectContaining({
        teamId: TEAM_A,
        scope: 'entity',
        sourceId: vendor.id,
      }),
    );
    expect(qdrantFakes.deletePoints).toHaveBeenCalled();

    await expect(scope.listObjects({ archived: false })).resolves.not.toContainEqual(
      expect.objectContaining({ id: typo.id }),
    );
    await expect(scope.getMergedObjectTarget(typo.id)).resolves.toMatchObject({ id: survivor.id });
    const detail = await scope.getObject(survivor.id);
    expect(detail?.aliases).toEqual(
      expect.arrayContaining(['PricewaterhouseCoopers', 'PVC', 'P.W.C.', 'PwC Finland']),
    );
    expect(detail?.openTasks).toEqual([expect.objectContaining({ id: task.id })]);

    const factLinks = await db.select().from(factEntities).where(eq(factEntities.factId, factId));
    expect(factLinks).toEqual([
      expect.objectContaining({ entityId: survivor.id, role: 'subject' }),
    ]);

    const rels = await db
      .select()
      .from(entityRelationships)
      .where(eq(entityRelationships.teamId, TEAM_A));
    const [expectedRelFrom, expectedRelTo] = [survivor.id, related.id].sort();
    expect(
      rels.filter(
        (rel) =>
          rel.fromEntityId === expectedRelFrom &&
          rel.toEntityId === expectedRelTo &&
          rel.kind === 'related',
      ),
    ).toHaveLength(1);
    expect(rels).not.toContainEqual(expect.objectContaining({ fromEntityId: typo.id }));

    const changeRows = await db
      .select()
      .from(objectChanges)
      .where(eq(objectChanges.entityId, survivor.id));
    expect(changeRows.map((row) => row.field)).toEqual(
      expect.arrayContaining(['__merge__', '__merged_from__', '__note_create__']),
    );
    expect(
      changeRows
        .filter((row) => ['__merge__', '__merged_from__'].includes(row.field))
        .every((row) => row.sourceEventId === null),
    ).toBe(true);
    const mergeEventRows = await db.select().from(rawEvents).where(eq(rawEvents.teamId, TEAM_A));
    const mergeEvent = mergeEventRows.find(
      (row) => (row.sourceMetadata as { kind?: string } | null)?.kind === 'object_merge',
    );
    expect(mergeEvent?.id).toEqual(expect.any(String));
    const mergeOutputs = await db
      .select()
      .from(reconciliationOutputs)
      .where(eq(reconciliationOutputs.targetId, survivor.id));
    const mergeOutput = mergeOutputs.find((output) => output.operation === 'merge');
    expect(mergeOutput).toMatchObject({
      outputKind: 'direct_write',
      targetKind: 'object',
      operation: 'merge',
      status: 'applied',
      requiresApproval: false,
      visibility: 'team',
      visibilityFloor: 'team',
    });
    expect(mergeOutput?.sourceRefs).toEqual([
      expect.objectContaining({
        source: 'system',
        rawEventId: mergeEvent?.id,
      }),
    ]);
    const mergeSourceRefs = mergeOutput?.sourceRefs as
      { sourcePayloadRef?: string | null }[] | undefined;
    const mergeSourceRef = mergeSourceRefs?.[0];
    expect(mergeSourceRef?.sourcePayloadRef).toMatch(
      /^inline:\/\/timeline\/system\/object_merge\//,
    );
    expect(mergeOutput?.sourcePayloadRefs).toEqual([
      expect.stringMatching(/^inline:\/\/timeline\/system\/object_merge\//),
    ]);
    expect(mergeOutput?.payload).toMatchObject({
      source: 'system',
      system_event_kind: 'object_merge',
      object_type: 'company',
      canonical_name: 'PwC',
      actor_kind: 'user',
      actor_user_id: USER_OWNER,
      merged_entity_ids: [typo.id, vendor.id],
      merged_objects: [
        expect.objectContaining({ id: typo.id, canonicalName: 'PVC', type: 'company' }),
        expect.objectContaining({ id: vendor.id, canonicalName: 'PwC Finland', type: 'vendor' }),
      ],
    });
    expect(mergeOutput?.authorityDecision).toMatchObject({
      decision: 'direct_write',
      authority_decision: 'direct',
      source: 'system',
      target_kind: 'object',
      target_field: '__merge__',
    });
    const cardRows = await db.select().from(boardItems).where(eq(boardItems.boardId, board.id));
    expect(cardRows.filter((row) => !row.archivedAt)).toEqual([
      expect.objectContaining({ id: survivorCard.id, entityId: survivor.id }),
    ]);
    const archivedTypoCard = cardRows.find((row) => row.id === typoCard.id);
    expect(archivedTypoCard?.entityId).toBe(survivor.id);
    expect(archivedTypoCard?.archivedAt).toBeInstanceOf(Date);
    const [typoDueEventAfterMerge] = await db
      .select()
      .from(calendarEvents)
      .where(eq(calendarEvents.id, typoDueEventBeforeMerge?.id ?? ''));
    expect(typoDueEventAfterMerge?.deletedAt).toBeInstanceOf(Date);
    const [staleTypoObjectDueEventAfterMerge] = await db
      .select()
      .from(calendarEvents)
      .where(eq(calendarEvents.id, staleTypoObjectDueEvent.id));
    expect(staleTypoObjectDueEventAfterMerge?.deletedAt).toBeInstanceOf(Date);
    const boardHistoryRows = await db
      .select()
      .from(boardItemChanges)
      .where(eq(boardItemChanges.boardId, board.id));
    expect(boardHistoryRows.every((row) => row.entityId !== typo.id)).toBe(true);

    const finalSurvivor = await scope.createObject({
      type: 'company',
      canonicalName: 'PwC Global',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const [calendarLinkedToLoser, calendarLinkedToBoth] = await db
      .insert(calendarEvents)
      .values([
        {
          teamId: TEAM_A,
          createdByUserId: USER_OWNER,
          title: 'PwC cleanup review',
          startAt: new Date('2026-06-12T09:00:00Z'),
          endAt: new Date('2026-06-12T10:00:00Z'),
          timezone: 'UTC',
          metadata: {},
        },
        {
          teamId: TEAM_A,
          createdByUserId: USER_OWNER,
          title: 'PwC duplicate link review',
          startAt: new Date('2026-06-13T09:00:00Z'),
          endAt: new Date('2026-06-13T10:00:00Z'),
          timezone: 'UTC',
          metadata: {},
        },
      ])
      .returning({ id: calendarEvents.id });
    if (!calendarLinkedToLoser || !calendarLinkedToBoth) {
      throw new Error('Failed to insert calendar events');
    }
    await db.insert(calendarEventEntities).values([
      {
        calendarEventId: calendarLinkedToLoser.id,
        entityId: survivor.id,
        teamId: TEAM_A,
      },
      {
        calendarEventId: calendarLinkedToBoth.id,
        entityId: survivor.id,
        teamId: TEAM_A,
      },
      {
        calendarEventId: calendarLinkedToBoth.id,
        entityId: finalSurvivor.id,
        teamId: TEAM_A,
      },
    ]);

    await expect(
      scope.mergeObjects({
        survivorId: finalSurvivor.id,
        mergedIds: [survivor.id],
        actor: { kind: 'user', userId: USER_OWNER },
      }),
    ).resolves.toMatchObject({ survivor: { id: finalSurvivor.id }, mergedIds: [survivor.id] });
    await expect(scope.getMergedObjectTarget(typo.id)).resolves.toMatchObject({
      id: finalSurvivor.id,
    });

    const calendarLinks = await db
      .select()
      .from(calendarEventEntities)
      .where(
        inArray(calendarEventEntities.calendarEventId, [
          calendarLinkedToLoser.id,
          calendarLinkedToBoth.id,
        ]),
      );
    expect(calendarLinks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          calendarEventId: calendarLinkedToLoser.id,
          entityId: finalSurvivor.id,
        }),
        expect.objectContaining({
          calendarEventId: calendarLinkedToBoth.id,
          entityId: finalSurvivor.id,
        }),
      ]),
    );
    expect(
      calendarLinks.filter((link) => link.calendarEventId === calendarLinkedToBoth.id),
    ).toHaveLength(1);
  });

  it('blocks task merges and cross-team ids', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const otherScope = withTeam(db, TEAM_B, USER_OTHER_TEAM).objects;
    const first = await scope.createObject({
      type: 'task',
      canonicalName: 'One task',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const second = await scope.createObject({
      type: 'task',
      canonicalName: 'Another task',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const otherTeamObject = await otherScope.createObject({
      type: 'company',
      canonicalName: 'Other team company',
      actor: { kind: 'user', userId: USER_OTHER_TEAM },
    });

    await expect(
      scope.mergeObjects({
        survivorId: first.id,
        mergedIds: [second.id],
        actor: { kind: 'user', userId: USER_OWNER },
      }),
    ).rejects.toThrow('Only same-type objects can be merged');
    await expect(
      scope.mergeObjects({
        survivorId: first.id,
        mergedIds: [otherTeamObject.id],
        actor: { kind: 'user', userId: USER_OWNER },
      }),
    ).rejects.toThrow('One or more objects no longer exists');
  });

  it('queues summaries only from sufficient team-visible object memory', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const object = await scope.createObject({
      type: 'company',
      canonicalName: 'NVP',
      actor: { kind: 'user', userId: USER_OWNER },
    });

    const [privateEvent] = await db
      .insert(rawEvents)
      .values({
        teamId: TEAM_A,
        authorUserId: USER_OWNER,
        source: 'web',
        contentText: 'NVP private note',
        occurredAt: new Date('2026-06-01T10:00:00.000Z'),
        visibility: 'private',
        visibilityOwnerUserId: USER_OWNER,
      })
      .returning({ id: rawEvents.id });
    if (!privateEvent) throw new Error('failed to insert private event');
    const [privateFact] = await db
      .insert(facts)
      .values({
        teamId: TEAM_A,
        rawEventId: privateEvent.id,
        statement: 'NVP has private evidence.',
        confidence: 1,
        modelVersion: 'test',
      })
      .returning({ id: facts.id });
    if (!privateFact) throw new Error('failed to insert private fact');
    await db.insert(factEntities).values({
      factId: privateFact.id,
      entityId: object.id,
      role: 'subject',
    });

    await expect(
      scope.enqueueObjectSummaryRefresh(object.id, { trigger: 'manual' }),
    ).resolves.toMatchObject({ canGenerate: false, reason: 'not_enough_object_memory' });

    const [teamEvent] = await db
      .insert(rawEvents)
      .values({
        teamId: TEAM_A,
        authorUserId: USER_OWNER,
        source: 'web',
        contentText: 'NVP team-visible planning',
        occurredAt: new Date('2026-06-02T10:00:00.000Z'),
        visibility: 'team',
      })
      .returning({ id: rawEvents.id });
    if (!teamEvent) throw new Error('failed to insert team event');
    const teamFacts = await db
      .insert(facts)
      .values([
        {
          teamId: TEAM_A,
          rawEventId: teamEvent.id,
          statement: 'NVP is discussing a pilot.',
          confidence: 1,
          modelVersion: 'test',
        },
        {
          teamId: TEAM_A,
          rawEventId: teamEvent.id,
          statement: 'NVP meeting is confirmed for June 30.',
          confidence: 1,
          modelVersion: 'test',
        },
      ])
      .returning({ id: facts.id });
    await db.insert(factEntities).values(
      teamFacts.map((fact) => ({
        factId: fact.id,
        entityId: object.id,
        role: 'subject' as const,
      })),
    );

    await expect(
      scope.enqueueObjectSummaryRefresh(object.id, { trigger: 'manual' }),
    ).resolves.toMatchObject({ canGenerate: true, enqueued: true });
    expect(queue.enqueueObjectSummaryJob).toHaveBeenCalledWith(
      { teamId: TEAM_A, objectId: object.id, trigger: 'manual' },
      {},
    );
  });

  it('does not mark summaries pending when manual enqueue fails', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const object = await scope.createObject({
      type: 'company',
      canonicalName: 'NVP',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const [event] = await db
      .insert(rawEvents)
      .values({
        teamId: TEAM_A,
        authorUserId: USER_OWNER,
        source: 'web',
        contentText: 'NVP team-visible planning',
        occurredAt: new Date('2026-06-02T10:00:00.000Z'),
        visibility: 'team',
      })
      .returning({ id: rawEvents.id });
    if (!event) throw new Error('failed to insert event');
    const teamFacts = await db
      .insert(facts)
      .values([
        {
          teamId: TEAM_A,
          rawEventId: event.id,
          statement: 'NVP is discussing a pilot.',
          confidence: 1,
          modelVersion: 'test',
        },
        {
          teamId: TEAM_A,
          rawEventId: event.id,
          statement: 'NVP meeting is confirmed for June 30.',
          confidence: 1,
          modelVersion: 'test',
        },
      ])
      .returning({ id: facts.id });
    await db.insert(factEntities).values(
      teamFacts.map((fact) => ({
        factId: fact.id,
        entityId: object.id,
        role: 'subject' as const,
      })),
    );
    await upsertObjectSummary({
      teamId: TEAM_A,
      entityId: object.id,
      status: 'ready',
      summary: {
        overview: 'NVP is in discovery.',
        overviewSourceRefs: [{ kind: 'field', id: 'status' }],
        currentState: [],
        openQuestions: [],
        conflicts: [],
      },
      plainText: 'NVP is in discovery.',
      sourceRefs: [{ kind: 'field', id: 'status' }],
      sourceCounts: {
        fields: 1,
        facts: 0,
        events: 0,
        notes: 0,
        relationships: 0,
        tasks: 0,
        changes: 0,
      },
      inputFingerprint: 'old-fingerprint',
      generatedAt: new Date('2026-06-02T10:05:00.000Z'),
    });
    vi.mocked(queue.enqueueObjectSummaryJob).mockRejectedValueOnce(new Error('redis down'));

    await expect(
      scope.enqueueObjectSummaryRefresh(object.id, { trigger: 'manual' }),
    ).rejects.toThrow('redis down');

    const rows = await db
      .select()
      .from(objectSummaries)
      .where(eq(objectSummaries.entityId, object.id));
    expect(rows[0]?.status).toBe('ready');
    expect(rows[0]?.plainText).toBe('NVP is in discovery.');
  });

  it('refreshes parent object summaries when a linked task changes', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const parent = await scope.createObject({
      type: 'project',
      canonicalName: 'NVP rollout',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const task = await scope.createObject({
      type: 'task',
      canonicalName: 'Send NVP proposal',
      parentObjectId: parent.id,
      actor: { kind: 'user', userId: USER_OWNER },
    });
    vi.mocked(queue.enqueueObjectSummaryJob).mockClear();

    await scope.updateObject(task.id, { status: 'doing' }, { kind: 'user', userId: USER_OWNER });

    await vi.waitFor(() => {
      expect(queue.enqueueObjectSummaryJob).toHaveBeenCalledWith(
        { teamId: TEAM_A, objectId: task.id, trigger: 'auto' },
        { delayMs: 120_000 },
      );
      expect(queue.enqueueObjectSummaryJob).toHaveBeenCalledWith(
        { teamId: TEAM_A, objectId: parent.id, trigger: 'auto' },
        { delayMs: 120_000 },
      );
    });
  });

  it('does not block object updates on automatic summary refresh enqueue', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const object = await scope.createObject({
      type: 'company',
      canonicalName: 'NVP',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    await vi.waitFor(() => {
      expect(queue.enqueueObjectSummaryJob).toHaveBeenCalled();
    });
    vi.mocked(queue.enqueueObjectSummaryJob).mockClear();
    let resolveSummaryJob: ((value: { enqueued: boolean; jobId: string }) => void) | undefined;
    vi.mocked(queue.enqueueObjectSummaryJob).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSummaryJob = resolve;
        }),
    );
    const updatePromise = scope.updateObject(
      object.id,
      { status: 'active' },
      { kind: 'user', userId: USER_OWNER },
    );

    try {
      await vi.waitFor(() => {
        expect(queue.enqueueObjectSummaryJob).toHaveBeenCalled();
      });
      await expect(
        Promise.race([
          updatePromise,
          new Promise((_, reject) => {
            setTimeout(() => {
              reject(new Error('update waited for summary refresh'));
            }, 100);
          }),
        ]),
      ).resolves.toMatchObject({ object: { id: object.id }, changedFields: ['status'] });
    } finally {
      vi.mocked(queue.enqueueObjectSummaryJob).mockResolvedValue({
        enqueued: true,
        jobId: 'summary-job',
      });
      if (resolveSummaryJob) {
        resolveSummaryJob({ enqueued: true, jobId: 'summary-job' });
      }
      await updatePromise.catch(() => undefined);
      await flushBackgroundWork();
    }
  });

  it('marks an existing summary stale when an automatic refresh is requested', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const object = await scope.createObject({
      type: 'company',
      canonicalName: 'NVP',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    vi.mocked(queue.enqueueObjectSummaryJob).mockClear();
    await upsertObjectSummary({
      teamId: TEAM_A,
      entityId: object.id,
      status: 'ready',
      summary: {
        overview: 'NVP is in discovery.',
        overviewSourceRefs: [{ kind: 'field', id: 'status' }],
        currentState: [],
        openQuestions: [],
        conflicts: [],
      },
      plainText: 'NVP is in discovery.',
      sourceRefs: [{ kind: 'field', id: 'status' }],
      sourceCounts: {
        fields: 1,
        facts: 0,
        events: 0,
        notes: 0,
        relationships: 0,
        tasks: 0,
        changes: 0,
      },
      inputFingerprint: 'old-fingerprint',
      generatedAt: new Date('2026-06-02T10:05:00.000Z'),
    });

    await scope.updateObject(object.id, { status: 'active' }, { kind: 'user', userId: USER_OWNER });

    await vi.waitFor(async () => {
      const rows = await db
        .select()
        .from(objectSummaries)
        .where(eq(objectSummaries.entityId, object.id));
      expect(rows[0]?.status).toBe('stale');
      expect(rows[0]?.staleAt).toBeInstanceOf(Date);
      expect(rows[0]?.plainText).toBe('NVP is in discovery.');
    });
    await vi.waitFor(() => {
      expect(queue.enqueueObjectSummaryJob).toHaveBeenCalledWith(
        { teamId: TEAM_A, objectId: object.id, trigger: 'auto' },
        { delayMs: 600_000 },
      );
    });
  });

  it('uses generator source windows for object detail summary eligibility', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const object = await scope.createObject({
      type: 'company',
      canonicalName: 'NVP',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const base = Date.parse('2026-06-02T10:00:00.000Z');
    await db.insert(objectNotes).values([
      {
        teamId: TEAM_A,
        entityId: object.id,
        authorUserId: USER_OWNER,
        body: 'This older note is long enough to generate a summary, but it is outside the top eight note source window.',
        createdAt: new Date(base),
        updatedAt: new Date(base),
      },
      ...Array.from({ length: 8 }, (_, index) => ({
        teamId: TEAM_A,
        entityId: object.id,
        authorUserId: USER_OWNER,
        body: `short ${index}`,
        createdAt: new Date(base + (index + 1) * 1000),
        updatedAt: new Date(base + (index + 1) * 1000),
      })),
    ]);

    const detail = await scope.getObject(object.id);

    expect(detail?.notes).toHaveLength(9);
    expect(detail?.summary?.canGenerate).toBe(false);
    expect(detail?.summary?.cannotGenerateReason).toBe('not_enough_object_memory');
  });

  it('can generate a summary from one accepted create-evidence event', async () => {
    const workspace = withTeam(db, TEAM_A, USER_OWNER);
    const object = await workspace.objects.createObject({
      type: 'task',
      canonicalName: 'Fix sample counter direction',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const [event] = await db
      .insert(rawEvents)
      .values({
        teamId: TEAM_A,
        authorUserId: USER_OWNER,
        source: 'integration',
        contentText:
          'A reviewer flagged a counter error in example-org/cedar-ai#88: sample counter direction.',
        occurredAt: new Date('2026-05-11T12:10:00.000Z'),
        visibility: 'team',
      })
      .returning({ id: rawEvents.id });
    if (!event) throw new Error('failed to insert event');
    const [suggestion] = await db
      .insert(agentSuggestions)
      .values({
        teamId: TEAM_A,
        source: 'background',
        title: 'Create Bugbot task',
        dedupeKey: 'create-bugbot-task',
        visibility: 'team',
      })
      .returning({ id: agentSuggestions.id });
    if (!suggestion) throw new Error('failed to insert suggestion');
    await db.insert(agentSuggestionItems).values({
      suggestionId: suggestion.id,
      teamId: TEAM_A,
      status: 'accepted',
      operation: 'create',
      targetKind: 'task',
      targetId: object.id,
      resultId: object.id,
      title: 'Fix sample counter direction',
      dedupeKey: 'create-bugbot-task:item',
      proposedPayload: { canonicalName: 'Fix sample counter direction' },
    });
    await db.insert(agentSuggestionEvidence).values({
      suggestionId: suggestion.id,
      teamId: TEAM_A,
      rawEventId: event.id,
      quote: 'A reviewer flagged a counter error in example-org/cedar-ai#88.',
    });

    const detail = await workspace.objects.getObject(object.id);
    expect(detail?.summary?.canGenerate).toBe(true);
    await expect(
      workspace.objects.enqueueObjectSummaryRefresh(object.id, { trigger: 'manual' }),
    ).resolves.toMatchObject({ canGenerate: true, enqueued: true });
  });

  it('does not count legacy object-change source_event_id rows as summary change sources', async () => {
    const workspace = withTeam(db, TEAM_A, USER_OWNER);
    const object = await workspace.objects.createObject({
      type: 'company',
      canonicalName: 'Legacy Summary Co',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const legacyEvent = await workspace.timeline.createEvent({
      authorUserId: USER_OWNER,
      source: 'telegram',
      contentText: 'Legacy object change source pointer.',
      visibility: 'team',
    });

    await withHistoricalLegacyObjectProvenance(async () => {
      await db.insert(objectChanges).values({
        teamId: TEAM_A,
        entityId: object.id,
        actorKind: 'agent',
        actorUserId: null,
        status: 'applied',
        field: 'stage',
        previousValue: null,
        newValue: 'pilot',
        sourceEventId: legacyEvent.id,
        note: 'Legacy pointer should not feed summary context.',
      });
    });

    const detail = await workspace.objects.getObject(object.id);

    expect(detail?.summary?.sourceCounts.changes).toBe(0);
  });

  it('invalidates object summaries from output source refs, not legacy object-change pointers', async () => {
    const workspace = withTeam(db, TEAM_A, USER_OWNER);
    const object = await workspace.objects.createObject({
      type: 'company',
      canonicalName: 'Output Summary Co',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const task = await workspace.objects.createObject({
      type: 'task',
      canonicalName: 'Refresh output-backed summary',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const legacyEvent = await workspace.timeline.createEvent({
      authorUserId: USER_OWNER,
      source: 'telegram',
      contentText: 'Legacy object summary pointer.',
      visibility: 'team',
    });
    await upsertObjectSummary({
      teamId: TEAM_A,
      entityId: object.id,
      status: 'ready',
      summary: {
        overview: 'Output Summary Co is ready.',
        overviewSourceRefs: [{ kind: 'field', id: 'status' }],
        currentState: [],
        openQuestions: [],
        conflicts: [],
      },
      plainText: 'Output Summary Co is ready.',
      sourceRefs: [{ kind: 'field', id: 'status' }],
      sourceCounts: {
        fields: 1,
        facts: 0,
        events: 0,
        notes: 0,
        relationships: 0,
        tasks: 0,
        changes: 0,
      },
      inputFingerprint: 'legacy-pointer-summary',
      generatedAt: new Date('2026-06-02T10:05:00.000Z'),
    });
    await upsertObjectSummary({
      teamId: TEAM_A,
      entityId: task.id,
      status: 'ready',
      summary: {
        overview: 'Refresh output-backed summary is queued.',
        overviewSourceRefs: [{ kind: 'field', id: 'status' }],
        currentState: [],
        openQuestions: [],
        conflicts: [],
      },
      plainText: 'Refresh output-backed summary is queued.',
      sourceRefs: [{ kind: 'field', id: 'status' }],
      sourceCounts: {
        fields: 1,
        facts: 0,
        events: 0,
        notes: 0,
        relationships: 0,
        tasks: 0,
        changes: 0,
      },
      inputFingerprint: 'task-output-summary',
      generatedAt: new Date('2026-06-02T10:05:00.000Z'),
    });
    await withHistoricalLegacyObjectProvenance(async () => {
      await db.insert(objectChanges).values({
        teamId: TEAM_A,
        entityId: object.id,
        actorKind: 'agent',
        actorUserId: null,
        status: 'applied',
        field: 'stage',
        previousValue: null,
        newValue: 'pilot',
        sourceEventId: legacyEvent.id,
        note: 'Legacy pointer should not invalidate summaries.',
      });
    });

    await expect(
      invalidateObjectSummariesForRawEvent(db, workspace, legacyEvent.id),
    ).resolves.toEqual([]);
    await expect(
      db.select().from(objectSummaries).where(eq(objectSummaries.entityId, object.id)),
    ).resolves.toHaveLength(1);

    const [run] = await db
      .insert(reconciliationRuns)
      .values({
        teamId: TEAM_A,
        trigger: 'manual_repair',
        scope: 'object-summary-output-source-ref',
        status: 'completed',
        inputFingerprint: 'object-summary-output-source-ref',
        engineVersion: 'test-v1',
      })
      .returning({ id: reconciliationRuns.id });
    await db.insert(reconciliationOutputs).values([
      {
        teamId: TEAM_A,
        runId: run?.id ?? '',
        outputKind: 'direct_write',
        targetKind: 'object',
        operation: 'update',
        targetId: object.id,
        payload: { canonical_name: object.canonicalName, status: 'pilot' },
        authorityDecision: { decision: 'authoritative', policy_version: 'test-v1' },
        requiresApproval: false,
        sourceRefs: [{ source: 'telegram', rawEventId: legacyEvent.id }],
        visibility: 'team',
        visibilityFloor: 'team',
        dedupeKey: 'object-summary-output-source-ref',
        status: 'applied',
      },
      {
        teamId: TEAM_A,
        runId: run?.id ?? '',
        outputKind: 'direct_write',
        targetKind: 'task',
        operation: 'update',
        targetId: task.id,
        payload: { canonical_name: task.canonicalName, status: 'open' },
        authorityDecision: { decision: 'authoritative', policy_version: 'test-v1' },
        requiresApproval: false,
        sourceRefs: [{ source: 'telegram', rawEventId: legacyEvent.id }],
        visibility: 'team',
        visibilityFloor: 'team',
        dedupeKey: 'task-summary-output-source-ref',
        status: 'applied',
      },
    ]);

    await expect(
      invalidateObjectSummariesForRawEvent(db, workspace, legacyEvent.id),
    ).resolves.toEqual(expect.arrayContaining([object.id, task.id]));
    await expect(
      db.select().from(objectSummaries).where(eq(objectSummaries.entityId, object.id)),
    ).resolves.toHaveLength(0);
    await expect(
      db.select().from(objectSummaries).where(eq(objectSummaries.entityId, task.id)),
    ).resolves.toHaveLength(0);
    expect(queue.enqueueObjectSummaryJob).toHaveBeenCalledWith(
      { teamId: TEAM_A, objectId: object.id, trigger: 'auto' },
      { delayMs: 120_000 },
    );
    expect(queue.enqueueObjectSummaryJob).toHaveBeenCalledWith(
      { teamId: TEAM_A, objectId: task.id, trigger: 'auto' },
      { delayMs: 120_000 },
    );
  });

  it('creates a pending summary row when an automatic refresh starts without an existing summary', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const object = await scope.createObject({
      type: 'company',
      canonicalName: 'NVP',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    vi.mocked(queue.enqueueObjectSummaryJob).mockClear();

    await scope.updateObject(object.id, { status: 'active' }, { kind: 'user', userId: USER_OWNER });

    await vi.waitFor(async () => {
      const rows = await db
        .select()
        .from(objectSummaries)
        .where(eq(objectSummaries.entityId, object.id));
      expect(rows).toHaveLength(1);
      expect(rows[0]?.status).toBe('pending');
      expect(rows[0]?.plainText).toBe('');
    });
    await vi.waitFor(() => {
      expect(queue.enqueueObjectSummaryJob).toHaveBeenCalledWith(
        { teamId: TEAM_A, objectId: object.id, trigger: 'auto' },
        { delayMs: 120_000 },
      );
    });
  });

  it('marks a pending summary with existing prose stale when memory changes mid-generation', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const object = await scope.createObject({
      type: 'company',
      canonicalName: 'NVP',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    vi.mocked(queue.enqueueObjectSummaryJob).mockClear();
    await upsertObjectSummary({
      teamId: TEAM_A,
      entityId: object.id,
      status: 'pending',
      summary: {
        overview: 'NVP is in discovery.',
        overviewSourceRefs: [{ kind: 'field', id: 'status' }],
        currentState: [],
        openQuestions: [],
        conflicts: [],
      },
      plainText: 'NVP is in discovery.',
      sourceRefs: [{ kind: 'field', id: 'status' }],
      sourceCounts: {
        fields: 1,
        facts: 0,
        events: 0,
        notes: 0,
        relationships: 0,
        tasks: 0,
        changes: 0,
      },
      inputFingerprint: 'old-fingerprint',
      generatedAt: new Date('2026-06-02T10:05:00.000Z'),
      lastAttemptedAt: new Date('2026-06-02T10:06:00.000Z'),
    });

    await scope.updateObject(object.id, { status: 'active' }, { kind: 'user', userId: USER_OWNER });

    await vi.waitFor(async () => {
      const rows = await db
        .select()
        .from(objectSummaries)
        .where(eq(objectSummaries.entityId, object.id));
      expect(rows[0]?.status).toBe('stale');
      expect(rows[0]?.staleAt).toBeInstanceOf(Date);
      expect(rows[0]?.plainText).toBe('NVP is in discovery.');
    });
    await vi.waitFor(() => {
      expect(queue.enqueueObjectSummaryJob).toHaveBeenCalledWith(
        { teamId: TEAM_A, objectId: object.id, trigger: 'auto' },
        { delayMs: 600_000 },
      );
    });
  });

  it('keeps stale summaries available for object search snippets', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const object = await scope.createObject({
      type: 'company',
      canonicalName: 'NVP',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    await upsertObjectSummary({
      teamId: TEAM_A,
      entityId: object.id,
      status: 'stale',
      summary: {
        overview: 'NVP has a confirmed June 30 pilot discussion.',
        overviewSourceRefs: [{ kind: 'field', id: 'status' }],
        currentState: [],
        openQuestions: [],
        conflicts: [],
      },
      plainText: 'NVP has a confirmed June 30 pilot discussion.',
      sourceRefs: [{ kind: 'field', id: 'status' }],
      sourceCounts: {
        fields: 1,
        facts: 0,
        events: 0,
        notes: 0,
        relationships: 0,
        tasks: 0,
        changes: 0,
      },
      inputFingerprint: 'old-fingerprint',
      generatedAt: new Date('2026-06-02T10:05:00.000Z'),
      staleAt: new Date('2026-06-02T10:10:00.000Z'),
    });

    await expect(scope.listReadyObjectSummaries([object.id])).resolves.toMatchObject([
      {
        entityId: object.id,
        plainText: 'NVP has a confirmed June 30 pilot discussion.',
      },
    ]);
  });

  it('stores generated summaries with validated source refs', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER);
    const object = await scope.objects.createObject({
      type: 'company',
      canonicalName: 'NVP',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const [event] = await db
      .insert(rawEvents)
      .values({
        teamId: TEAM_A,
        authorUserId: USER_OWNER,
        source: 'web',
        contentText: 'NVP team-visible planning',
        occurredAt: new Date('2026-06-02T10:00:00.000Z'),
        visibility: 'team',
      })
      .returning({ id: rawEvents.id });
    if (!event) throw new Error('failed to insert event');
    const [fact] = await db
      .insert(facts)
      .values({
        teamId: TEAM_A,
        rawEventId: event.id,
        statement: 'NVP meeting is confirmed for June 30.',
        confidence: 1,
        modelVersion: 'test',
      })
      .returning({ id: facts.id });
    if (!fact) throw new Error('failed to insert fact');
    await db.insert(factEntities).values({
      factId: fact.id,
      entityId: object.id,
      role: 'subject',
    });
    await scope.objects.createNote({
      entityId: object.id,
      authorUserId: USER_OWNER,
      body: 'NVP summary note with enough human-authored context for generation.',
    });

    const enqueueObjectEmbedJob = vi.fn().mockResolvedValue(undefined);

    await expect(
      generateAndStoreObjectSummary(
        db,
        scope,
        object.id,
        { trigger: 'manual' },
        {
          chatStructured: <TSchema extends z.ZodType>(
            input: ChatStructuredInput<TSchema>,
          ): Promise<ChatStructuredResult<TSchema>> =>
            Promise.resolve({
              model: 'test-summary-model',
              object: input.schema.parse({
                overview: 'NVP has a confirmed June 30 meeting.',
                overviewSourceRefs: [{ kind: 'fact', id: fact.id }],
                currentState: [
                  {
                    label: 'Timing',
                    text: 'The meeting is confirmed for June 30.',
                    sourceRefs: [{ kind: 'fact', id: fact.id }],
                  },
                ],
                openQuestions: [],
                conflicts: [],
              }),
            }),
          enqueueObjectEmbedJob,
        },
      ),
    ).resolves.toEqual({ status: 'ready' });

    const rows = await db
      .select()
      .from(objectSummaries)
      .where(eq(objectSummaries.entityId, object.id));
    expect(rows[0]?.status).toBe('ready');
    expect(rows[0]?.model).toBe('test-summary-model');
    expect(rows[0]?.plainText).toContain('confirmed June 30');
  });

  it('reuses an unchanged automatic summary until someone asks to regenerate it', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER);
    const object = await scope.objects.createObject({
      type: 'company',
      canonicalName: 'Steady Co',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    await scope.objects.createNote({
      entityId: object.id,
      authorUserId: USER_OWNER,
      body: 'Steady Co summary note with enough human-authored context for generation.',
    });
    let modelCalls = 0;
    const deps = {
      chatStructured: <TSchema extends z.ZodType>(
        input: ChatStructuredInput<TSchema>,
      ): Promise<ChatStructuredResult<TSchema>> => {
        modelCalls++;
        return Promise.resolve({
          model: TIMELINE_MODELS.summarization.id,
          object: input.schema.parse({
            overview: 'Steady Co has a human-authored note.',
            overviewSourceRefs: [{ kind: 'field', id: 'status' }],
          }),
        });
      },
      enqueueObjectEmbedJob: vi.fn().mockResolvedValue(undefined),
    };

    await expect(
      generateAndStoreObjectSummary(db, scope, object.id, { trigger: 'auto' }, deps),
    ).resolves.toEqual({ status: 'ready' });
    await db
      .update(objectSummaries)
      .set({ status: 'stale', staleAt: new Date(Date.now() - 1_000) })
      .where(eq(objectSummaries.entityId, object.id));
    await expect(
      generateAndStoreObjectSummary(db, scope, object.id, { trigger: 'auto' }, deps),
    ).resolves.toEqual({ status: 'skipped', reason: 'unchanged_input' });

    expect(modelCalls).toBe(1);
    const [summary] = await db
      .select()
      .from(objectSummaries)
      .where(eq(objectSummaries.entityId, object.id));
    expect(summary).toMatchObject({ status: 'ready', staleAt: null });
    expect(summary?.plainText).toContain('human-authored note');

    await expect(
      generateAndStoreObjectSummary(db, scope, object.id, { trigger: 'manual' }, deps),
    ).resolves.toEqual({ status: 'ready' });
    expect(modelCalls).toBe(2);
  });

  it('keeps an oversized summary prompt as valid JSON within its budget', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER);
    const object = await scope.objects.createObject({
      type: 'company',
      canonicalName: 'Verbose Co',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const [event] = await db
      .insert(rawEvents)
      .values({
        teamId: TEAM_A,
        authorUserId: USER_OWNER,
        source: 'web',
        contentText: 'Verbose Co planning.',
        occurredAt: new Date('2026-06-02T10:00:00.000Z'),
        visibility: 'team',
      })
      .returning({ id: rawEvents.id });
    if (!event) throw new Error('failed to insert event');
    const factRows = await db
      .insert(facts)
      .values(
        Array.from({ length: 24 }, (_, index) => ({
          teamId: TEAM_A,
          rawEventId: event.id,
          statement: `Verbose Co fact ${String(index)}: ${'detail "quoted" text. '.repeat(1_000)}`,
          confidence: 1,
          modelVersion: 'test',
        })),
      )
      .returning({ id: facts.id });
    await db.insert(factEntities).values(
      factRows.map((fact) => ({
        factId: fact.id,
        entityId: object.id,
        role: 'subject' as const,
      })),
    );
    let prompt = '';

    await expect(
      generateAndStoreObjectSummary(
        db,
        scope,
        object.id,
        { trigger: 'manual' },
        {
          chatStructured: <TSchema extends z.ZodType>(
            input: ChatStructuredInput<TSchema>,
          ): Promise<ChatStructuredResult<TSchema>> => {
            prompt = input.prompt;
            return Promise.resolve({
              model: 'test-summary-model',
              object: input.schema.parse({
                overview: 'Verbose Co has extensive planning facts.',
                overviewSourceRefs: [{ kind: 'field', id: 'status' }],
              }),
            });
          },
          enqueueObjectEmbedJob: vi.fn().mockResolvedValue(undefined),
        },
      ),
    ).resolves.toEqual({ status: 'ready' });

    expect(prompt.length).toBeLessThanOrEqual(24_000 * 4);
    const parsed = JSON.parse(prompt) as { sources: { ref: { kind: string } }[] };
    const sentFacts = parsed.sources.filter((source) => source.ref.kind === 'fact');
    expect(sentFacts.length).toBeGreaterThan(0);
    expect(sentFacts.length).toBeLessThan(24);
  });

  it('fails summary generation instead of storing hallucinated source refs', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER);
    const object = await scope.objects.createObject({
      type: 'company',
      canonicalName: 'Invalid Ref Co',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const [event] = await db
      .insert(rawEvents)
      .values({
        teamId: TEAM_A,
        authorUserId: USER_OWNER,
        source: 'web',
        contentText: 'Invalid Ref Co team-visible planning.',
        occurredAt: new Date('2026-06-02T10:00:00.000Z'),
        visibility: 'team',
      })
      .returning({ id: rawEvents.id });
    if (!event) throw new Error('failed to insert event');
    const [fact] = await db
      .insert(facts)
      .values({
        teamId: TEAM_A,
        rawEventId: event.id,
        statement: 'Invalid Ref Co has enough source-backed planning context.',
        confidence: 1,
        modelVersion: 'test',
      })
      .returning({ id: facts.id });
    if (!fact) throw new Error('failed to insert fact');
    await db.insert(factEntities).values({
      factId: fact.id,
      entityId: object.id,
      role: 'subject',
    });
    await scope.objects.createNote({
      entityId: object.id,
      authorUserId: USER_OWNER,
      body: 'Invalid Ref Co summary note with enough human-authored context for generation.',
    });
    const enqueueObjectEmbedJob = vi.fn().mockResolvedValue(undefined);

    await expect(
      generateAndStoreObjectSummary(
        db,
        scope,
        object.id,
        { trigger: 'manual' },
        {
          chatStructured: <TSchema extends z.ZodType>(
            input: ChatStructuredInput<TSchema>,
          ): Promise<ChatStructuredResult<TSchema>> =>
            Promise.resolve({
              model: 'test-summary-model',
              object: input.schema.parse({
                overview: 'Invalid Ref Co has source-backed planning context.',
                overviewSourceRefs: [
                  { kind: 'timeline_event', id: '99999999-9999-4999-8999-999999999999' },
                ],
                currentState: [],
                openQuestions: [],
                conflicts: [],
              }),
            }),
          enqueueObjectEmbedJob,
        },
      ),
    ).resolves.toEqual({
      status: 'failed',
      reason: 'invalid_source_ref:timeline_event:99999999-9999-4999-8999-999999999999',
      retryable: false,
    });

    const [summary] = await db
      .select()
      .from(objectSummaries)
      .where(eq(objectSummaries.entityId, object.id));
    expect(summary?.status).toBe('failed');
    expect(summary?.plainText).toBe('');
    expect(summary?.sourceRefs).toEqual([]);
    expect(summary?.lastErrorCode).toBe(
      'invalid_source_ref:timeline_event:99999999-9999-4999-8999-999999999999',
    );
    expect(enqueueObjectEmbedJob).not.toHaveBeenCalled();
  });

  it('rethrows billing admission instead of storing a failed object summary', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER);
    const object = await scope.objects.createObject({
      type: 'company',
      canonicalName: 'Busy Slot Co',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const [event] = await db
      .insert(rawEvents)
      .values({
        teamId: TEAM_A,
        authorUserId: USER_OWNER,
        source: 'web',
        contentText: 'Busy Slot Co team-visible planning.',
        occurredAt: new Date('2026-06-02T10:00:00.000Z'),
        visibility: 'team',
      })
      .returning({ id: rawEvents.id });
    if (!event) throw new Error('failed to insert event');
    const [fact] = await db
      .insert(facts)
      .values({
        teamId: TEAM_A,
        rawEventId: event.id,
        statement: 'Busy Slot Co has enough source-backed planning context.',
        confidence: 1,
        modelVersion: 'test',
      })
      .returning({ id: facts.id });
    if (!fact) throw new Error('failed to insert fact');
    await db.insert(factEntities).values({
      factId: fact.id,
      entityId: object.id,
      role: 'subject',
    });
    await scope.objects.createNote({
      entityId: object.id,
      authorUserId: USER_OWNER,
      body: 'Busy Slot Co summary note with enough human-authored context for generation.',
    });

    const admission = new BillingAdmissionError('costly_worker_busy');
    await expect(
      generateAndStoreObjectSummary(
        db,
        scope,
        object.id,
        { trigger: 'manual' },
        {
          chatStructured: <TSchema extends z.ZodType>(
            _input: ChatStructuredInput<TSchema>,
          ): Promise<ChatStructuredResult<TSchema>> => Promise.reject(admission),
          enqueueObjectEmbedJob: vi.fn().mockResolvedValue(undefined),
        },
      ),
    ).rejects.toBe(admission);

    const summaries = await db
      .select({ status: objectSummaries.status })
      .from(objectSummaries)
      .where(eq(objectSummaries.entityId, object.id));
    expect(summaries.some((row) => row.status === 'failed')).toBe(false);
    const [run] = await db
      .select({ status: objectSummaryRuns.status })
      .from(objectSummaryRuns)
      .where(eq(objectSummaryRuns.entityId, object.id));
    expect(run?.status).toBe('pending');
  });

  it('does not retry a structured-output validation error whose constraint contains 500', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER);
    const object = await scope.objects.createObject({
      type: 'company',
      canonicalName: 'Schema Limit Co',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    await scope.objects.createNote({
      entityId: object.id,
      authorUserId: USER_OWNER,
      body: 'Schema Limit Co has enough human-authored context to generate an object summary.',
    });
    let validationError: unknown;
    try {
      z.string().max(500).parse('x'.repeat(501));
    } catch (err) {
      validationError = err;
    }

    await expect(
      generateAndStoreObjectSummary(
        db,
        scope,
        object.id,
        { trigger: 'manual' },
        {
          chatStructured: () =>
            Promise.reject(
              new TimelineAiError(
                { operation: 'llm.chatStructured', model: 'test-summary-model' },
                validationError,
              ),
            ),
          enqueueObjectEmbedJob: vi.fn().mockResolvedValue(undefined),
        },
      ),
    ).resolves.toEqual({
      status: 'failed',
      reason: 'llm.chatStructured failed',
      retryable: false,
    });
  });

  it('persists HTTP-200 malformed structured outputs without requesting a BullMQ retry', async () => {
    process.env.OPENROUTER_API_KEY = 'sk-test-key';
    process.env.OPENROUTER_BASE_URL = 'https://example.test/v1';
    resetEnvForTests();
    const scope = withTeam(db, TEAM_A, USER_OWNER);
    const object = await scope.objects.createObject({
      type: 'company',
      canonicalName: 'Schema Limit Co',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    await scope.objects.createNote({
      entityId: object.id,
      authorUserId: USER_OWNER,
      body: 'Schema Limit Co has enough human-authored context to generate an object summary.',
    });
    const requests: unknown[] = [];
    const fetchStub: (
      ...args: Parameters<typeof globalThis.fetch>
    ) => ReturnType<typeof globalThis.fetch> = (_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('expected request body');
      requests.push(JSON.parse(init.body));
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: `chatcmpl-malformed-summary-${requests.length}`,
            object: 'chat.completion',
            created: 0,
            model: TIMELINE_MODELS.structuredFallback.id,
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: JSON.stringify({ overview: 'x'.repeat(501) }),
                },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    };
    // Creating the object and its note each request a refresh in the background.
    await vi.waitFor(() => {
      expect(
        vi
          .mocked(queue.enqueueObjectSummaryJob)
          .mock.calls.filter(([data]) => data.objectId === object.id),
      ).toHaveLength(2);
    });
    vi.mocked(queue.enqueueObjectSummaryJob).mockClear();

    await expect(
      generateAndStoreObjectSummary(
        db,
        scope,
        object.id,
        { trigger: 'manual' },
        {
          chatStructured: (input) =>
            chatStructured(
              { ...input, model: TIMELINE_MODELS.structuredFallback.id },
              { fetch: fetchStub },
            ),
          enqueueObjectEmbedJob: vi.fn().mockResolvedValue(undefined),
        },
      ),
    ).resolves.toEqual({
      status: 'failed',
      reason: 'llm.chatStructured failed',
      retryable: false,
    });
    expect(requests).toHaveLength(2);
    expect(
      requests.map(
        (request) =>
          z.object({ response_format: z.object({ type: z.string() }) }).parse(request)
            .response_format.type,
      ),
    ).toEqual(['json_schema', 'json_object']);
    const [summary] = await db
      .select()
      .from(objectSummaries)
      .where(eq(objectSummaries.entityId, object.id));
    expect(summary).toMatchObject({
      status: 'failed',
      lastErrorCode: 'llm.chatStructured failed',
    });
    expect(queue.enqueueObjectSummaryJob).not.toHaveBeenCalled();
  });

  it('retries text-only ECONNRESET errors nested below the LLM wrapper', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER);
    const object = await scope.objects.createObject({
      type: 'company',
      canonicalName: 'Transient Network Co',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    await scope.objects.createNote({
      entityId: object.id,
      authorUserId: USER_OWNER,
      body: 'Transient Network Co has enough human-authored context to generate a summary.',
    });
    const networkError = new Error('socket hang up: ECONNRESET');
    const providerError = new Error('provider request failed', { cause: networkError });

    await expect(
      generateAndStoreObjectSummary(
        db,
        scope,
        object.id,
        { trigger: 'manual' },
        {
          chatStructured: () =>
            Promise.reject(
              new TimelineAiError(
                { operation: 'llm.chatStructured', model: 'test-summary-model' },
                new AggregateError([providerError], 'all provider requests failed'),
              ),
            ),
          enqueueObjectEmbedJob: vi.fn().mockResolvedValue(undefined),
        },
      ),
    ).resolves.toEqual({
      status: 'failed',
      reason: 'llm.chatStructured failed',
      retryable: true,
    });
  });

  it('lets generated summaries cite reconciliation association evidence', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER);
    const object = await scope.objects.createObject({
      type: 'project',
      canonicalName: 'Acme rollout',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    await db.update(entities).set({ stage: 'implementation' }).where(eq(entities.id, object.id));
    const [event] = await db
      .insert(rawEvents)
      .values({
        teamId: TEAM_A,
        authorUserId: USER_OWNER,
        source: 'email',
        contentText: 'Forwarded email: Acme approved rollout implementation.',
        occurredAt: new Date('2026-06-02T10:00:00.000Z'),
        visibility: 'team',
        sourceMetadata: {
          source_payload_ref: 'inline://test/acme-rollout-email',
          payload_digest: 'sha256:acme-rollout-email',
        },
      })
      .returning({ id: rawEvents.id });
    if (!event) throw new Error('failed to insert event');
    const [cluster] = await db
      .insert(artifactClusters)
      .values({
        teamId: TEAM_A,
        artifactClusterKind: 'customer_project',
        artifactType: 'project',
        canonicalName: 'Acme rollout',
        canonicalEntityId: object.id,
      })
      .returning({ id: artifactClusters.id });
    if (!cluster) throw new Error('failed to insert cluster');
    const [evidence] = await db
      .insert(reconciliationEvidence)
      .values({
        teamId: TEAM_A,
        rawEventId: event.id,
        sourcePayloadRef: 'inline://test/acme-rollout-email',
        payloadDigest: 'sha256:acme-rollout-email',
        source: 'email',
        provider: 'email',
        eventType: 'customer_project_update',
        occurredAt: new Date('2026-06-02T10:00:00.000Z'),
        visibility: 'team',
        actor: { kind: 'customer' },
        contentDigest: 'sha256:acme-rollout-content',
        title: 'Acme approved rollout implementation',
        summary: 'Acme approved the rollout implementation plan.',
        metadata: {},
        normalizerVersion: 'summary-test',
        replayState: 'full',
        dedupeKey: 'summary-test-evidence',
      })
      .returning({ id: reconciliationEvidence.id });
    if (!evidence) throw new Error('failed to insert evidence');
    await db.insert(artifactEvidenceAssociations).values({
      teamId: TEAM_A,
      clusterId: cluster.id,
      evidenceId: evidence.id,
      rawEventId: event.id,
      role: 'decision',
      strength: 'hard',
      associationSource: 'hard_anchor',
      sourceRefs: [{ source: 'email', rawEventId: event.id, evidenceId: evidence.id }],
      dedupeKey: 'summary-test-association',
    });
    let prompt = '';

    await expect(
      generateAndStoreObjectSummary(
        db,
        scope,
        object.id,
        { trigger: 'manual' },
        {
          chatStructured: <TSchema extends z.ZodType>(
            input: ChatStructuredInput<TSchema>,
          ): Promise<ChatStructuredResult<TSchema>> => {
            prompt = input.prompt;
            return Promise.resolve({
              model: 'test-summary-model',
              object: input.schema.parse({
                overview: 'Acme rollout is in implementation after customer approval.',
                overviewSourceRefs: [{ kind: 'timeline_event', id: event.id }],
                currentState: [
                  {
                    label: 'Customer approval',
                    text: 'Acme approved the implementation plan.',
                    sourceRefs: [{ kind: 'timeline_event', id: event.id }],
                  },
                ],
                openQuestions: [],
                conflicts: [],
              }),
            });
          },
          enqueueObjectEmbedJob: vi.fn().mockResolvedValue(undefined),
        },
      ),
    ).resolves.toEqual({ status: 'ready' });

    expect(prompt).toContain('Reconciliation decision');
    expect(prompt).toContain('Acme approved the rollout implementation plan.');
    const [summary] = await db
      .select()
      .from(objectSummaries)
      .where(eq(objectSummaries.entityId, object.id));
    expect(summary?.sourceRefs).toEqual([{ kind: 'timeline_event', id: event.id }]);
    expect(summary?.sourceCounts).toMatchObject({ events: 1, facts: 0 });
  });

  it('includes related curated document chunks in the object summary packet', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER);
    const object = await scope.objects.createObject({
      type: 'company',
      canonicalName: 'Acme Labs',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const [event] = await db
      .insert(rawEvents)
      .values({
        teamId: TEAM_A,
        authorUserId: USER_OWNER,
        source: 'web',
        contentText: 'Acme Labs is the pilot customer.',
        occurredAt: new Date('2026-06-02T10:00:00.000Z'),
        visibility: 'team',
      })
      .returning({ id: rawEvents.id });
    if (!event) throw new Error('failed to insert event');
    const [fact] = await db
      .insert(facts)
      .values({
        teamId: TEAM_A,
        rawEventId: event.id,
        statement: 'Acme Labs is the pilot customer.',
        confidence: 1,
        modelVersion: 'test',
      })
      .returning({ id: facts.id });
    if (!fact) throw new Error('failed to insert fact');
    await db.insert(factEntities).values({
      factId: fact.id,
      entityId: object.id,
      role: 'subject',
    });
    const [document] = await db
      .insert(documents)
      .values({
        teamId: TEAM_A,
        ownerUserId: USER_OWNER,
        name: 'Acme MSA.pdf',
        visibility: 'team',
      })
      .returning({ id: documents.id });
    if (!document) throw new Error('failed to insert document');
    const [version] = await db
      .insert(documentVersions)
      .values({
        teamId: TEAM_A,
        documentId: document.id,
        version: 1,
        objectKey: 'team/acme-msa.pdf',
        contentType: 'application/pdf',
      })
      .returning({ id: documentVersions.id });
    if (!version) throw new Error('failed to insert version');
    await db
      .update(documents)
      .set({ currentVersionId: version.id })
      .where(eq(documents.id, document.id));
    const [chunk] = await db
      .insert(documentChunks)
      .values({
        teamId: TEAM_A,
        documentId: document.id,
        documentVersionId: version.id,
        chunkIndex: 0,
        text: 'Payment terms for Acme Labs are net 30.',
        tokenCount: 12,
      })
      .returning({ id: documentChunks.id });
    if (!chunk) throw new Error('failed to insert chunk');
    let prompt = '';

    await expect(
      generateAndStoreObjectSummary(
        db,
        scope,
        object.id,
        { trigger: 'manual' },
        {
          chatStructured: <TSchema extends z.ZodType>(
            input: ChatStructuredInput<TSchema>,
          ): Promise<ChatStructuredResult<TSchema>> => {
            prompt = input.prompt;
            return Promise.resolve({
              model: 'test-summary-model',
              object: input.schema.parse({
                overview: 'Acme Labs is the pilot customer on net-30 payment terms.',
                overviewSourceRefs: [
                  { kind: 'fact', id: fact.id },
                  {
                    kind: 'document_chunk',
                    id: chunk.id,
                    documentId: document.id,
                    version: 1,
                  },
                ],
                currentState: [
                  {
                    label: 'Payment terms',
                    text: 'The MSA sets net 30.',
                    sourceRefs: [
                      {
                        kind: 'document_chunk',
                        id: chunk.id,
                        documentId: document.id,
                        version: 1,
                      },
                    ],
                  },
                ],
                openQuestions: [],
                conflicts: [],
              }),
            });
          },
          enqueueObjectEmbedJob: vi.fn().mockResolvedValue(undefined),
        },
      ),
    ).resolves.toEqual({ status: 'ready' });

    expect(prompt).toContain('Acme MSA.pdf');
    expect(prompt).toContain('Payment terms for Acme Labs are net 30.');
    const [summary] = await db
      .select()
      .from(objectSummaries)
      .where(eq(objectSummaries.entityId, object.id));
    expect(summary?.sourceRefs).toEqual(
      expect.arrayContaining([
        { kind: 'fact', id: fact.id },
        {
          kind: 'document_chunk',
          id: chunk.id,
          documentId: document.id,
          version: 1,
        },
      ]),
    );
  });

  it('does not store a generated summary when the object changed during generation', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER);
    const object = await scope.objects.createObject({
      type: 'company',
      canonicalName: 'NVP',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const [event] = await db
      .insert(rawEvents)
      .values({
        teamId: TEAM_A,
        authorUserId: USER_OWNER,
        source: 'web',
        contentText: 'NVP team-visible planning',
        occurredAt: new Date('2026-06-02T10:00:00.000Z'),
        visibility: 'team',
      })
      .returning({ id: rawEvents.id });
    if (!event) throw new Error('failed to insert event');
    const [fact] = await db
      .insert(facts)
      .values({
        teamId: TEAM_A,
        rawEventId: event.id,
        statement: 'NVP meeting is confirmed for June 30.',
        confidence: 1,
        modelVersion: 'test',
      })
      .returning({ id: facts.id });
    if (!fact) throw new Error('failed to insert fact');
    await db.insert(factEntities).values({
      factId: fact.id,
      entityId: object.id,
      role: 'subject',
    });
    await scope.objects.createNote({
      entityId: object.id,
      authorUserId: USER_OWNER,
      body: 'NVP summary note with enough human-authored context for generation.',
    });
    await upsertObjectSummary({
      teamId: TEAM_A,
      entityId: object.id,
      status: 'pending',
      summary: {
        overview: 'NVP is in discovery.',
        overviewSourceRefs: [{ kind: 'field', id: 'status' }],
        currentState: [],
        openQuestions: [],
        conflicts: [],
      },
      plainText: 'NVP is in discovery.',
      sourceRefs: [{ kind: 'field', id: 'status' }],
      sourceCounts: {
        fields: 1,
        facts: 0,
        events: 0,
        notes: 0,
        relationships: 0,
        tasks: 0,
        changes: 0,
      },
      inputFingerprint: 'old-fingerprint',
      generatedAt: new Date('2026-06-02T10:05:00.000Z'),
      lastAttemptedAt: new Date('2026-06-02T10:06:00.000Z'),
    });
    vi.mocked(queue.enqueueObjectSummaryJob).mockClear();

    await expect(
      generateAndStoreObjectSummary(
        db,
        scope,
        object.id,
        { trigger: 'auto' },
        {
          chatStructured: async <TSchema extends z.ZodType>(
            input: ChatStructuredInput<TSchema>,
          ): Promise<ChatStructuredResult<TSchema>> => {
            await db
              .update(objectSummaries)
              .set({
                status: 'stale',
                staleAt: new Date(Date.now() + 60_000),
                updatedAt: new Date(),
              })
              .where(eq(objectSummaries.entityId, object.id));
            return {
              model: 'test-summary-model',
              object: input.schema.parse({
                overview: 'Outdated NVP summary.',
                overviewSourceRefs: [{ kind: 'fact', id: fact.id }],
                currentState: [],
                openQuestions: [],
                conflicts: [],
              }),
            };
          },
          enqueueObjectEmbedJob: vi.fn().mockResolvedValue(undefined),
        },
      ),
    ).resolves.toEqual({ status: 'skipped', reason: 'stale_during_generation' });

    const rows = await db
      .select()
      .from(objectSummaries)
      .where(eq(objectSummaries.entityId, object.id));
    expect(rows[0]?.status).toBe('stale');
    expect(rows[0]?.plainText).toBe('NVP is in discovery.');
    expect(rows[0]?.plainText).not.toContain('Outdated');
    expect(queue.enqueueObjectSummaryJob).toHaveBeenCalledWith(
      { teamId: TEAM_A, objectId: object.id, trigger: 'auto' },
      { delayMs: 600_000 },
    );
  });

  // A request that arrives after the removal recreates an empty row for the object.
  it.each([false, true])(
    'does not store a summary whose source became private during generation (row recreated: %p)',
    async (rowRecreated) => {
      const scope = withTeam(db, TEAM_A, USER_OWNER);
      const object = await scope.objects.createObject({
        type: 'company',
        canonicalName: 'NVP',
        actor: { kind: 'user', userId: USER_OWNER },
      });
      const event = await scope.timeline.createEvent({
        authorUserId: USER_OWNER,
        visibilityOwnerUserId: USER_OWNER,
        source: 'web',
        contentText: 'NVP plans to cancel in March',
        occurredAt: new Date('2026-06-02T10:00:00.000Z'),
        visibility: 'team',
      });
      const [fact] = await db
        .insert(facts)
        .values({
          teamId: TEAM_A,
          rawEventId: event.id,
          statement: 'NVP plans to cancel in March.',
          confidence: 1,
          modelVersion: 'test',
        })
        .returning({ id: facts.id });
      if (!fact) throw new Error('failed to insert fact');
      await db
        .insert(factEntities)
        .values({ factId: fact.id, entityId: object.id, role: 'subject' });
      const enqueueObjectEmbedJob = vi.fn().mockResolvedValue(undefined);

      await expect(
        generateAndStoreObjectSummary(
          db,
          scope,
          object.id,
          { trigger: 'manual' },
          {
            chatStructured: async <TSchema extends z.ZodType>(
              input: ChatStructuredInput<TSchema>,
            ): Promise<ChatStructuredResult<TSchema>> => {
              expect(input.prompt).toContain('NVP plans to cancel in March.');
              await scope.timeline.setEventVisibility(event.id, { visibility: 'private' });
              if (rowRecreated) {
                await db
                  .insert(objectSummaries)
                  .values({ teamId: TEAM_A, entityId: object.id, status: 'pending' });
              }
              return {
                model: 'test-summary-model',
                object: input.schema.parse({
                  overview: 'NVP plans to cancel in March.',
                  overviewSourceRefs: [{ kind: 'fact', id: fact.id }],
                  currentState: [],
                  openQuestions: [],
                  conflicts: [],
                }),
              };
            },
            enqueueObjectEmbedJob,
          },
        ),
      ).resolves.toEqual({ status: 'skipped', reason: 'source_withdrawn' });

      expect((await scope.objects.getObjectSummary(object.id))?.plainText).toBe('');
      expect(enqueueObjectEmbedJob).not.toHaveBeenCalled();
      expect(queue.enqueueObjectSummaryJob).toHaveBeenCalledWith(
        { teamId: TEAM_A, objectId: object.id, trigger: 'auto' },
        { delayMs: 120_000 },
      );
    },
  );

  it('removes a summary when evidence of the accepted proposal becomes private', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER);
    const object = await scope.objects.createObject({
      type: 'company',
      canonicalName: 'NVP',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const event = await scope.timeline.createEvent({
      authorUserId: USER_OWNER,
      visibilityOwnerUserId: USER_OWNER,
      source: 'web',
      contentText: 'NVP plans to cancel in March',
      occurredAt: new Date('2026-06-02T10:00:00.000Z'),
      visibility: 'team',
    });
    const [proposal] = await db
      .insert(agentSuggestions)
      .values({
        teamId: TEAM_A,
        source: 'background',
        title: 'Create NVP',
        dedupeKey: 'create-nvp',
      })
      .returning({ id: agentSuggestions.id });
    if (!proposal) throw new Error('failed to insert proposal');
    await db.insert(agentSuggestionItems).values({
      teamId: TEAM_A,
      suggestionId: proposal.id,
      status: 'accepted',
      operation: 'create',
      targetKind: 'object',
      title: 'NVP',
      dedupeKey: 'create-nvp',
      proposedPayload: {},
      resultId: object.id,
    });
    await db.insert(agentSuggestionEvidence).values({
      teamId: TEAM_A,
      suggestionId: proposal.id,
      rawEventId: event.id,
    });
    await scope.objects.createNote({
      entityId: object.id,
      authorUserId: USER_OWNER,
      body: 'NVP summary note with enough human-authored context for generation.',
    });

    let prompt = '';
    await expect(
      generateAndStoreObjectSummary(
        db,
        scope,
        object.id,
        { trigger: 'manual' },
        {
          chatStructured: <TSchema extends z.ZodType>(
            input: ChatStructuredInput<TSchema>,
          ): Promise<ChatStructuredResult<TSchema>> => {
            prompt = input.prompt;
            return Promise.resolve({
              model: 'test-summary-model',
              object: input.schema.parse({
                overview: 'NVP plans to cancel in March.',
                overviewSourceRefs: [{ kind: 'timeline_event', id: event.id }],
                currentState: [],
                openQuestions: [],
                conflicts: [],
              }),
            });
          },
          enqueueObjectEmbedJob: vi.fn().mockResolvedValue(undefined),
        },
      ),
    ).resolves.toEqual({ status: 'ready' });
    expect(prompt).toContain('NVP plans to cancel in March');

    await scope.timeline.setEventVisibility(event.id, { visibility: 'private' });

    expect(await scope.objects.getObjectSummary(object.id)).toMatchObject({
      status: 'missing',
      plainText: '',
    });
  });

  it('finds and removes only stored summaries that may carry hidden source text', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER);
    const seed = async (name: string, visibility: 'team' | 'private', cite: boolean) => {
      const object = await scope.objects.createObject({
        type: 'company',
        canonicalName: name,
        actor: { kind: 'user', userId: USER_OWNER },
      });
      const [event] = await db
        .insert(rawEvents)
        .values({
          teamId: TEAM_A,
          authorUserId: USER_OWNER,
          visibilityOwnerUserId: USER_OWNER,
          source: 'web',
          contentText: `${name} plans`,
          occurredAt: new Date('2026-06-02T10:00:00.000Z'),
          visibility,
        })
        .returning({ id: rawEvents.id });
      if (!event) throw new Error('failed to insert event');
      const [fact] = await db
        .insert(facts)
        .values({
          teamId: TEAM_A,
          rawEventId: event.id,
          statement: `${name} plans to cancel.`,
          confidence: 1,
          modelVersion: 'test',
        })
        .returning({ id: facts.id });
      if (!fact) throw new Error('failed to insert fact');
      await db
        .insert(factEntities)
        .values({ factId: fact.id, entityId: object.id, role: 'subject' });
      await upsertObjectSummary({
        teamId: TEAM_A,
        entityId: object.id,
        status: 'ready',
        summary: {
          overview: `${name} plans to cancel.`,
          overviewSourceRefs: [{ kind: 'field', id: 'status' }],
          currentState: [],
          openQuestions: [],
          conflicts: [],
        },
        plainText: `${name} plans to cancel.`,
        sourceRefs: [cite ? { kind: 'fact', id: fact.id } : { kind: 'field', id: 'status' }],
      });
      return object.id;
    };
    const citesHidden = await seed('Cites hidden', 'private', true);
    const uncitedHidden = await seed('Uncited hidden', 'private', false);
    const citesVisible = await seed('Cites visible', 'team', true);
    // Linked to a private message, but written only from what the team can see.
    const writtenWithoutIt = await seed('Written without it', 'private', false);
    for (const suffix of ['first', 'second']) {
      await scope.objects.createNote({
        entityId: writtenWithoutIt,
        authorUserId: USER_OWNER,
        body: `Shared ${suffix} note with enough human-authored context for generation.`,
      });
    }
    await expect(
      generateAndStoreObjectSummary(
        db,
        scope,
        writtenWithoutIt,
        { trigger: 'manual' },
        {
          chatStructured: <TSchema extends z.ZodType>(
            input: ChatStructuredInput<TSchema>,
          ): Promise<ChatStructuredResult<TSchema>> =>
            Promise.resolve({
              model: TIMELINE_MODELS.summarization.id,
              object: input.schema.parse({
                overview: 'Shared notes only.',
                overviewSourceRefs: [{ kind: 'field', id: 'status' }],
                currentState: [],
                openQuestions: [],
                conflicts: [],
              }),
            }),
          enqueueObjectEmbedJob: vi.fn().mockResolvedValue(undefined),
        },
      ),
    ).resolves.toEqual({ status: 'ready' });

    const found = await listSummariesWithHiddenSources(db, scope);
    expect(found.map((row) => row.entityId).sort()).toEqual([citesHidden, uncitedHidden].sort());
    expect(
      await listSummariesWithHiddenSources(
        db,
        withTeam(db, TEAM_B, USER_OWNER, { skipMembershipCheck: true }),
      ),
    ).toEqual([]);

    // Every reader hides a summary that cites a hidden message, even before cleanup.
    expect(await scope.objects.getObjectSummary(citesHidden)).toMatchObject({
      status: 'missing',
      plainText: '',
    });
    expect(
      (await scope.objects.listReadyObjectSummaries([citesHidden, citesVisible])).map(
        (row) => row.entityId,
      ),
    ).toEqual([citesVisible]);

    // A failed queue leaves the row, so the next run finds it again.
    const [first] = found;
    if (!first) throw new Error('expected a summary');
    vi.mocked(queue.enqueueObjectSummaryJob).mockRejectedValueOnce(new Error('redis down'));
    await expect(removeAndRebuildSummary(db, scope, first)).rejects.toThrow('redis down');
    expect(await listSummariesWithHiddenSources(db, scope)).toEqual(found);

    vi.mocked(queue.enqueueObjectSummaryJob).mockClear();
    for (const summary of found) await removeAndRebuildSummary(db, scope, summary);

    const kept = await db
      .select({ entityId: objectSummaries.entityId })
      .from(objectSummaries)
      .where(inArray(objectSummaries.entityId, [citesHidden, uncitedHidden, citesVisible]));
    expect(kept).toEqual([{ entityId: citesVisible }]);
    expect(queue.enqueueObjectSummaryJob).toHaveBeenCalledTimes(2);
    expect(await listSummariesWithHiddenSources(db, scope)).toEqual([]);
  });

  it('leaves no pending summary behind when billing blocks a first generation', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER);
    const object = await scope.objects.createObject({
      type: 'company',
      canonicalName: 'NVP',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    for (const suffix of ['first', 'second']) {
      await scope.objects.createNote({
        entityId: object.id,
        authorUserId: USER_OWNER,
        body: `NVP ${suffix} note with enough human-authored context for generation.`,
      });
    }
    await db.delete(objectSummaries).where(eq(objectSummaries.entityId, object.id));

    await expect(
      generateAndStoreObjectSummary(
        db,
        scope,
        object.id,
        { trigger: 'auto' },
        { chatStructured: () => Promise.reject(new BillingAdmissionError('usage_limit_reached')) },
      ),
    ).rejects.toBeInstanceOf(BillingAdmissionError);

    expect((await scope.objects.getObjectSummary(object.id))?.status).toBe('missing');
  });

  it('keeps an existing summary visible when a source event becomes team-visible', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER);
    const object = await scope.objects.createObject({
      type: 'company',
      canonicalName: 'NVP',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const event = await scope.timeline.createEvent({
      authorUserId: USER_OWNER,
      visibilityOwnerUserId: USER_OWNER,
      source: 'web',
      contentText: 'NVP private planning becomes team-visible',
      occurredAt: new Date('2026-06-02T10:00:00.000Z'),
      visibility: 'private',
    });
    const [fact] = await db
      .insert(facts)
      .values({
        teamId: TEAM_A,
        rawEventId: event.id,
        statement: 'NVP meeting is confirmed for June 30.',
        confidence: 1,
        modelVersion: 'test',
      })
      .returning({ id: facts.id });
    if (!fact) throw new Error('failed to insert fact');
    await db.insert(factEntities).values({
      factId: fact.id,
      entityId: object.id,
      role: 'subject',
    });
    await upsertObjectSummary({
      teamId: TEAM_A,
      entityId: object.id,
      status: 'ready',
      summary: {
        overview: 'NVP is in discovery.',
        overviewSourceRefs: [{ kind: 'field', id: 'status' }],
        currentState: [],
        openQuestions: [],
        conflicts: [],
      },
      plainText: 'NVP is in discovery.',
      sourceRefs: [{ kind: 'field', id: 'status' }],
      sourceCounts: {
        fields: 1,
        facts: 0,
        events: 0,
        notes: 0,
        relationships: 0,
        tasks: 0,
        changes: 0,
      },
      inputFingerprint: 'old-fingerprint',
      generatedAt: new Date('2026-06-02T10:05:00.000Z'),
    });
    vi.mocked(queue.enqueueObjectSummaryJob).mockClear();

    await scope.timeline.setEventVisibility(event.id, { visibility: 'team' });

    const rows = await db
      .select()
      .from(objectSummaries)
      .where(eq(objectSummaries.entityId, object.id));
    expect(rows[0]?.status).toBe('stale');
    expect(rows[0]?.staleAt).toBeInstanceOf(Date);
    expect(rows[0]?.plainText).toBe('NVP is in discovery.');
    expect(queue.enqueueObjectSummaryJob).toHaveBeenCalledWith(
      { teamId: TEAM_A, objectId: object.id, trigger: 'auto' },
      { delayMs: 600_000 },
    );
  });

  it('removes stored summaries when a cited source event becomes private', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER);
    const object = await scope.objects.createObject({
      type: 'company',
      canonicalName: 'NVP',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const event = await scope.timeline.createEvent({
      authorUserId: USER_OWNER,
      visibilityOwnerUserId: USER_OWNER,
      source: 'web',
      contentText: 'NVP team-visible planning',
      occurredAt: new Date('2026-06-02T10:00:00.000Z'),
      visibility: 'team',
    });
    const [fact] = await db
      .insert(facts)
      .values({
        teamId: TEAM_A,
        rawEventId: event.id,
        statement: 'NVP meeting is confirmed for June 30.',
        confidence: 1,
        modelVersion: 'test',
      })
      .returning({ id: facts.id });
    if (!fact) throw new Error('failed to insert fact');
    await db.insert(factEntities).values({
      factId: fact.id,
      entityId: object.id,
      role: 'subject',
    });
    await upsertObjectSummary({
      teamId: TEAM_A,
      entityId: object.id,
      status: 'ready',
      summary: {
        overview: 'NVP has a confirmed June 30 meeting.',
        overviewSourceRefs: [{ kind: 'fact', id: fact.id }],
        currentState: [],
        openQuestions: [],
        conflicts: [],
      },
      plainText: 'NVP has a confirmed June 30 meeting.',
      sourceRefs: [{ kind: 'fact', id: fact.id }],
      sourceCounts: {
        fields: 2,
        facts: 1,
        events: 1,
        notes: 0,
        relationships: 0,
        tasks: 0,
        changes: 0,
      },
      inputFingerprint: 'test-fingerprint',
      model: 'test-summary-model',
      promptVersion: 'object-summary-v1',
      generatedAt: new Date('2026-06-02T10:05:00.000Z'),
    });

    await scope.timeline.setEventVisibility(event.id, { visibility: 'private' });

    const rows = await db
      .select()
      .from(objectSummaries)
      .where(eq(objectSummaries.entityId, object.id));
    expect(rows).toHaveLength(0);
    expect(queue.enqueueObjectSummaryJob).toHaveBeenCalledWith(
      { teamId: TEAM_A, objectId: object.id, trigger: 'auto' },
      { delayMs: 120_000 },
    );
  });

  it('removes stored summaries when a cited source event is tombstoned', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER);
    const object = await scope.objects.createObject({
      type: 'company',
      canonicalName: 'NVP',
      actor: { kind: 'user', userId: USER_OWNER },
    });
    const event = await scope.timeline.createEvent({
      authorUserId: USER_OWNER,
      visibilityOwnerUserId: USER_OWNER,
      source: 'telegram',
      contentText: 'NVP team-visible planning',
      occurredAt: new Date('2026-06-02T10:00:00.000Z'),
      visibility: 'team',
      sourceMetadata: {
        tg_chat_id: 42,
        tg_chat_type: 'private',
        tg_message_id: 10,
        tg_update_id: 123,
      },
    });
    const [fact] = await db
      .insert(facts)
      .values({
        teamId: TEAM_A,
        rawEventId: event.id,
        statement: 'NVP meeting is confirmed for June 30.',
        confidence: 1,
        modelVersion: 'test',
      })
      .returning({ id: facts.id });
    if (!fact) throw new Error('failed to insert fact');
    await db.insert(factEntities).values({
      factId: fact.id,
      entityId: object.id,
      role: 'subject',
    });
    await upsertObjectSummary({
      teamId: TEAM_A,
      entityId: object.id,
      status: 'ready',
      summary: {
        overview: 'NVP has a confirmed June 30 meeting.',
        overviewSourceRefs: [{ kind: 'fact', id: fact.id }],
        currentState: [],
        openQuestions: [],
        conflicts: [],
      },
      plainText: 'NVP has a confirmed June 30 meeting.',
      sourceRefs: [{ kind: 'fact', id: fact.id }],
      sourceCounts: {
        fields: 2,
        facts: 1,
        events: 1,
        notes: 0,
        relationships: 0,
        tasks: 0,
        changes: 0,
      },
      inputFingerprint: 'test-fingerprint',
      model: 'test-summary-model',
      promptVersion: 'object-summary-v1',
      generatedAt: new Date('2026-06-02T10:05:00.000Z'),
    });

    await expect(scope.timeline.removeTelegramMessage(event.id)).resolves.toBe(true);

    const rows = await db
      .select()
      .from(objectSummaries)
      .where(eq(objectSummaries.entityId, object.id));
    expect(rows).toHaveLength(0);
    expect(queue.enqueueObjectSummaryJob).toHaveBeenCalledWith(
      { teamId: TEAM_A, objectId: object.id, trigger: 'auto' },
      { delayMs: 120_000 },
    );
  });
});
