import { PGlite } from '@electric-sql/pglite';
import {
  type Db,
  agentSuggestionItems,
  boardQualificationRequests,
  documentVersions,
  entities,
  entityRelationships,
  integrations as integrationsTable,
  integrationSyncState,
  meetings as meetingsTable,
  mcpOutboundOAuthClients,
  mcpOutboundOAuthCodes,
  mcpOutboundOAuthGrants,
  mcpOutboundOAuthTokens,
  taskCategoryProjectInvalidations,
  timelineMoments,
} from '@timeline/db';
import { integrations, withTeam } from '@timeline/shared';
import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';

import { sweepOrphanDriveTransientExtracts } from '#src/integrations/drive-extract-runtime.js';
import { applyDbMigrations } from '#src/test/pglite.js';
import { janitorTickIsIdle, processJanitorTick } from '#src/workers/janitor.js';
/**
 * Integration tests for the janitor tick. Uses pglite for Postgres + stub
 * enqueue functions so we can assert exactly which rows were re-enqueued
 * without touching Redis.
 *
 * The thresholds matter — we test that the age cutoffs actually gate the
 * sweep, not just that a stuck row gets requeued.
 */

const TEAM_ID = '11111111-1111-1111-1111-111111111111';
const OTHER_TEAM_ID = '22222222-2222-4222-8222-222222222222';
const USER_ID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const OTHER_USER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const DOC_ID = 'cccccccc-cccc-cccc-cccc-cccccccccccc';

async function seed(pg: PGlite): Promise<void> {
  await pg.exec(`INSERT INTO teams (id, slug, name) VALUES ('${TEAM_ID}', 't', 'Test');`);
  await pg.exec(`INSERT INTO users (id, email) VALUES ('${USER_ID}', 'a@x');`);
  await pg.exec(
    `INSERT INTO team_members (team_id, user_id, role) VALUES ('${TEAM_ID}', '${USER_ID}', 'owner');`,
  );
  await pg.exec(
    `INSERT INTO documents (id, team_id, name, visibility, owner_user_id) VALUES ('${DOC_ID}', '${TEAM_ID}', 'test.pdf', 'team', '${USER_ID}');`,
  );
}

async function seedVersion(
  db: Db,
  opts: {
    id: string;
    version: number;
    status: 'pending' | 'extracting' | 'chunked' | 'embedded' | 'failed';
    ageMinutes: number;
    byteSize?: number | null;
  },
): Promise<void> {
  await db.insert(documentVersions).values({
    id: opts.id,
    teamId: TEAM_ID,
    documentId: DOC_ID,
    version: opts.version,
    objectKey: `${TEAM_ID}/${DOC_ID}/v${String(opts.version)}/test.pdf`,
    byteSize: opts.byteSize === undefined ? 1024 : opts.byteSize,
    contentType: 'application/pdf',
    processingStatus: opts.status,
    createdAt: new Date(Date.now() - opts.ageMinutes * 60 * 1000),
  });
}

async function seedMeeting(
  db: Db,
  opts: {
    id: string;
    status: 'pending' | 'joining' | 'active' | 'processing' | 'completed' | 'failed';
    updatedMinutesAgo: number;
  },
): Promise<void> {
  const updatedAt = new Date(Date.now() - opts.updatedMinutesAgo * 60 * 1000);
  await db.insert(meetingsTable).values({
    id: opts.id,
    teamId: TEAM_ID,
    createdByUserId: USER_ID,
    provider: 'recall',
    platform: 'meet',
    meetingUrl: 'https://meet.google.com/test',
    status: opts.status,
    defaultVisibility: 'team',
    createdAt: updatedAt,
    updatedAt,
  });
}

let pg: PGlite;
let db: ReturnType<typeof drizzle>;

beforeEach(async () => {
  pg = new PGlite();
  await applyDbMigrations(pg);
  await seed(pg);
  db = drizzle(pg);
});

afterEach(async () => {
  await pg.close();
});

describe('processJanitorTick — document_versions sweep', () => {
  it('leaves disabled workspace recovery records untouched and enqueues nothing', async () => {
    const id = 'dddddddd-dddd-dddd-dddd-dddddddddd01';
    await seedVersion(db as unknown as Db, {
      id,
      version: 1,
      status: 'extracting',
      ageMinutes: 60,
    });
    await pg.exec(`UPDATE teams SET disabled_at = now() WHERE id = '${TEAM_ID}'`);
    const enqueue = vi.fn();
    const result = await processJanitorTick({
      db: db as unknown as Db,
      enqueueDocumentExtractJob: enqueue,
      enqueueMeetingFinalizeJob: enqueue,
      enqueueTaskCategoryJob: enqueue,
    });
    expect(result.documentVersionsRequeued).toBe(0);
    expect(enqueue).not.toHaveBeenCalled();
    const [row] = await db.select().from(documentVersions).where(eq(documentVersions.id, id));
    expect(row?.processingStatus).toBe('extracting');
  });

  it('re-enqueues a pending version older than the threshold', async () => {
    await seedVersion(db as never, {
      id: 'dddddddd-dddd-dddd-dddd-dddddddddd01',
      version: 1,
      status: 'pending',
      ageMinutes: 10,
    });
    const enqueueDoc = vi.fn().mockResolvedValue(undefined);
    const enqueueMeeting = vi.fn().mockResolvedValue(undefined);

    const result = await processJanitorTick({
      db: db as never,
      enqueueDocumentExtractJob: enqueueDoc,
      enqueueMeetingFinalizeJob: enqueueMeeting,
    });

    expect(result.documentVersionsRequeued).toBe(1);
    expect(enqueueDoc).toHaveBeenCalledWith({
      documentVersionId: 'dddddddd-dddd-dddd-dddd-dddddddddd01',
      teamId: TEAM_ID,
    });
  });

  it('does not re-enqueue a freshly-pending version under the threshold', async () => {
    await seedVersion(db as never, {
      id: 'dddddddd-dddd-dddd-dddd-dddddddddd02',
      version: 1,
      status: 'pending',
      ageMinutes: 1,
    });
    const enqueueDoc = vi.fn().mockResolvedValue(undefined);

    const result = await processJanitorTick({
      db: db as never,
      enqueueDocumentExtractJob: enqueueDoc,
      enqueueMeetingFinalizeJob: vi.fn(),
    });

    expect(result.documentVersionsRequeued).toBe(0);
    expect(enqueueDoc).not.toHaveBeenCalled();
  });

  it('re-enqueues an extracting version older than the threshold and resets status to pending', async () => {
    // Regression: the document extract worker bails on status='extracting'
    // under its advisory lock (documentExtract.ts:196), so the janitor
    // must flip stuck rows back to 'pending' for the re-enqueue to land.
    const ID = 'dddddddd-dddd-dddd-dddd-dddddddddd03';
    await seedVersion(db as never, {
      id: ID,
      version: 1,
      status: 'extracting',
      ageMinutes: 90,
    });
    const enqueueDoc = vi.fn().mockResolvedValue(undefined);

    const result = await processJanitorTick({
      db: db as never,
      enqueueDocumentExtractJob: enqueueDoc,
      enqueueMeetingFinalizeJob: vi.fn(),
    });

    expect(result.documentVersionsRequeued).toBe(1);
    expect(enqueueDoc).toHaveBeenCalledOnce();
    const after = await (db as never as Db)
      .select({ status: documentVersions.processingStatus })
      .from(documentVersions)
      .where(eq(documentVersions.id, ID));
    expect(after[0]?.status).toBe('pending');
  });

  it('does not reset pending rows (only extracting rows need the flip)', async () => {
    const ID = 'dddddddd-dddd-dddd-dddd-ddddddddddbb';
    await seedVersion(db as never, {
      id: ID,
      version: 1,
      status: 'pending',
      ageMinutes: 10,
    });
    const enqueueDoc = vi.fn().mockResolvedValue(undefined);

    await processJanitorTick({
      db: db as never,
      enqueueDocumentExtractJob: enqueueDoc,
      enqueueMeetingFinalizeJob: vi.fn(),
    });

    const after = await (db as never as Db)
      .select({
        status: documentVersions.processingStatus,
        error: documentVersions.processingError,
      })
      .from(documentVersions)
      .where(eq(documentVersions.id, ID));
    expect(after[0]?.status).toBe('pending');
  });

  it('does not re-enqueue an extracting version under the threshold (worker still working)', async () => {
    await seedVersion(db as never, {
      id: 'dddddddd-dddd-dddd-dddd-ddddddddddaa',
      version: 1,
      status: 'extracting',
      ageMinutes: 30,
    });
    const enqueueDoc = vi.fn().mockResolvedValue(undefined);

    const result = await processJanitorTick({
      db: db as never,
      enqueueDocumentExtractJob: enqueueDoc,
      enqueueMeetingFinalizeJob: vi.fn(),
    });

    expect(result.documentVersionsRequeued).toBe(0);
    expect(enqueueDoc).not.toHaveBeenCalled();
  });

  it('ignores terminal states (chunked, embedded, failed)', async () => {
    await seedVersion(db as never, {
      id: 'dddddddd-dddd-dddd-dddd-dddddddddd04',
      version: 1,
      status: 'chunked',
      ageMinutes: 1000,
    });
    await seedVersion(db as never, {
      id: 'dddddddd-dddd-dddd-dddd-dddddddddd05',
      version: 2,
      status: 'embedded',
      ageMinutes: 1000,
    });
    await seedVersion(db as never, {
      id: 'dddddddd-dddd-dddd-dddd-dddddddddd06',
      version: 3,
      status: 'failed',
      ageMinutes: 1000,
    });
    const enqueueDoc = vi.fn().mockResolvedValue(undefined);

    const result = await processJanitorTick({
      db: db as never,
      enqueueDocumentExtractJob: enqueueDoc,
      enqueueMeetingFinalizeJob: vi.fn(),
    });

    expect(result.documentVersionsRequeued).toBe(0);
    expect(enqueueDoc).not.toHaveBeenCalled();
  });

  it('skips abandoned pre-finalize rows (byteSize is null)', async () => {
    await seedVersion(db as never, {
      id: 'dddddddd-dddd-dddd-dddd-dddddddddd07',
      version: 1,
      status: 'pending',
      ageMinutes: 60,
      byteSize: null,
    });
    const enqueueDoc = vi.fn().mockResolvedValue(undefined);

    const result = await processJanitorTick({
      db: db as never,
      enqueueDocumentExtractJob: enqueueDoc,
      enqueueMeetingFinalizeJob: vi.fn(),
    });

    expect(result.documentVersionsRequeued).toBe(0);
    expect(enqueueDoc).not.toHaveBeenCalled();
  });
});

describe('processJanitorTick — meetings sweep', () => {
  it('re-enqueues a processing meeting stuck for >30min', async () => {
    await seedMeeting(db as never, {
      id: 'eeeeeeee-eeee-eeee-eeee-eeeeeeee0001',
      status: 'processing',
      updatedMinutesAgo: 60,
    });
    const enqueueMeeting = vi.fn().mockResolvedValue(undefined);

    const result = await processJanitorTick({
      db: db as never,
      enqueueDocumentExtractJob: vi.fn(),
      enqueueMeetingFinalizeJob: enqueueMeeting,
    });

    expect(result.meetingsRequeued).toBe(1);
    expect(enqueueMeeting).toHaveBeenCalledWith({
      meetingId: 'eeeeeeee-eeee-eeee-eeee-eeeeeeee0001',
      teamId: TEAM_ID,
    });
  });

  it('leaves a stuck meeting waiting while AI usage is paused and re-queues it once usage returns', async () => {
    await seedMeeting(db as never, {
      id: 'eeeeeeee-eeee-eeee-eeee-eeeeeeee0006',
      status: 'processing',
      updatedMinutesAgo: 60,
    });
    await pg.exec(
      `INSERT INTO team_billing_accounts (team_id, plan_id, billing_state, spend_cap_cents)
       VALUES ('${TEAM_ID}', 'free', 'restricted', 0);`,
    );
    const enqueueMeeting = vi.fn().mockResolvedValue(undefined);
    const tick = () =>
      processJanitorTick({
        db: db as never,
        enqueueDocumentExtractJob: vi.fn(),
        enqueueMeetingFinalizeJob: enqueueMeeting,
      });

    expect((await tick()).meetingsRequeued).toBe(0);
    expect(enqueueMeeting).not.toHaveBeenCalled();

    await pg.exec(
      `UPDATE team_billing_accounts SET billing_state = 'free' WHERE team_id = '${TEAM_ID}';`,
    );
    expect((await tick()).meetingsRequeued).toBe(1);
    expect(enqueueMeeting).toHaveBeenCalledWith({
      meetingId: 'eeeeeeee-eeee-eeee-eeee-eeeeeeee0006',
      teamId: TEAM_ID,
    });
  });

  it('does not sweep pending/joining/active (driven by webhook lifecycle)', async () => {
    await seedMeeting(db as never, {
      id: 'eeeeeeee-eeee-eeee-eeee-eeeeeeee0002',
      status: 'pending',
      updatedMinutesAgo: 1000,
    });
    await seedMeeting(db as never, {
      id: 'eeeeeeee-eeee-eeee-eeee-eeeeeeee0003',
      status: 'joining',
      updatedMinutesAgo: 1000,
    });
    await seedMeeting(db as never, {
      id: 'eeeeeeee-eeee-eeee-eeee-eeeeeeee0004',
      status: 'active',
      updatedMinutesAgo: 1000,
    });
    const enqueueMeeting = vi.fn().mockResolvedValue(undefined);

    const result = await processJanitorTick({
      db: db as never,
      enqueueDocumentExtractJob: vi.fn(),
      enqueueMeetingFinalizeJob: enqueueMeeting,
    });

    expect(result.meetingsRequeued).toBe(0);
    expect(enqueueMeeting).not.toHaveBeenCalled();
  });

  it('does not re-enqueue a processing meeting that updated <30min ago', async () => {
    await seedMeeting(db as never, {
      id: 'eeeeeeee-eeee-eeee-eeee-eeeeeeee0005',
      status: 'processing',
      updatedMinutesAgo: 5,
    });
    const enqueueMeeting = vi.fn().mockResolvedValue(undefined);

    const result = await processJanitorTick({
      db: db as never,
      enqueueDocumentExtractJob: vi.fn(),
      enqueueMeetingFinalizeJob: enqueueMeeting,
    });

    expect(result.meetingsRequeued).toBe(0);
    expect(enqueueMeeting).not.toHaveBeenCalled();
  });
});

describe('processJanitorTick — task category sweep', () => {
  it('re-enqueues durable project fanout continuations', async () => {
    const [project] = await db
      .insert(entities)
      .values({ teamId: TEAM_ID, type: 'project', canonicalName: 'Large rollout' })
      .returning({ id: entities.id });
    await db.insert(taskCategoryProjectInvalidations).values({
      teamId: TEAM_ID,
      projectId: project?.id ?? '',
      projectVersion: 'project-version',
      afterTaskId: '00000000-0000-4000-8000-000000000500',
    });
    const enqueue = vi.fn().mockResolvedValue({ enqueued: true });

    const result = await processJanitorTick({
      db: db as never,
      enqueueDocumentExtractJob: vi.fn(),
      enqueueMeetingFinalizeJob: vi.fn(),
      enqueueTaskCategoryJob: enqueue,
    });

    expect(enqueue).toHaveBeenCalledWith({
      kind: 'project_fanout',
      teamId: TEAM_ID,
      projectId: project?.id,
      projectVersion: 'project-version',
      afterTaskId: '00000000-0000-4000-8000-000000000500',
    });
    expect(result.taskCategoryFanoutsRequeued).toBe(1);
  });

  it('re-enqueues an automatic task stuck pending even when it retains a category', async () => {
    const [task] = await db
      .insert(entities)
      .values({
        teamId: TEAM_ID,
        type: 'task',
        canonicalName: 'Reclassify retained category',
        taskCategory: 'product',
        taskCategoryMode: 'automatic',
        taskCategorySource: 'llm',
        taskCategoryStatus: 'pending',
        taskCategoryAppliedInputHash: 'old-hash',
        taskCategoryRequestedInputHash: 'new-hash',
        taskCategoryTaxonomyVersion: 'task-categories-v1',
        taskCategoryUpdatedAt: new Date(Date.now() - 10 * 60 * 1000),
      })
      .returning({ id: entities.id });
    const enqueue = vi.fn().mockResolvedValue({ enqueued: true });

    const result = await processJanitorTick({
      db: db as never,
      enqueueDocumentExtractJob: vi.fn(),
      enqueueMeetingFinalizeJob: vi.fn(),
      enqueueTaskCategoryJob: enqueue,
    });

    expect(enqueue).toHaveBeenCalledWith({
      teamId: TEAM_ID,
      taskId: task?.id,
      inputHash: 'new-hash',
      trigger: 'retry',
    });
    expect(result.taskCategoriesRequeued).toBe(1);
  });

  it('leaves pending tasks waiting while AI usage is paused, and gives up on old ones', async () => {
    await pg.exec(
      `INSERT INTO team_billing_accounts (team_id, plan_id, billing_state, spend_cap_cents)
       VALUES ('${TEAM_ID}', 'free', 'restricted', 0);`,
    );
    const pending = (name: string, ageMs: number, hash: string) => ({
      teamId: TEAM_ID,
      type: 'task' as const,
      canonicalName: name,
      taskCategoryMode: 'automatic' as const,
      taskCategoryStatus: 'pending' as const,
      taskCategoryRequestedInputHash: hash,
      taskCategoryTaxonomyVersion: 'task-categories-v1',
      taskCategoryUpdatedAt: new Date(Date.now() - ageMs),
    });
    const [recent, old] = await db
      .insert(entities)
      .values([
        pending('Waiting on usage', 10 * 60 * 1000, 'recent-hash'),
        pending('Waited too long', 31 * 24 * 60 * 60 * 1000, 'old-hash'),
      ])
      .returning({ id: entities.id });
    const enqueue = vi.fn().mockResolvedValue({ enqueued: true });

    const result = await processJanitorTick({
      db: db as never,
      enqueueDocumentExtractJob: vi.fn(),
      enqueueMeetingFinalizeJob: vi.fn(),
      enqueueTaskCategoryJob: enqueue,
    });

    expect(enqueue).not.toHaveBeenCalled();
    expect(result.taskCategoriesRequeued).toBe(0);
    const statusOf = async (id: string | undefined) =>
      (
        await db
          .select({ status: entities.taskCategoryStatus })
          .from(entities)
          .where(eq(entities.id, id ?? ''))
      )[0]?.status;
    expect(await statusOf(recent?.id)).toBe('pending');
    expect(await statusOf(old?.id)).toBe('failed');
  });

  it('does not re-enqueue a task intentionally left for guarded backfill', async () => {
    await db.insert(entities).values({
      teamId: TEAM_ID,
      type: 'task',
      canonicalName: 'Disabled-era task',
      taskCategoryMode: 'automatic',
      taskCategoryStatus: null,
      taskCategoryRequestedInputHash: null,
      taskCategoryUpdatedAt: null,
    });
    const enqueue = vi.fn().mockResolvedValue({ enqueued: true });

    const result = await processJanitorTick({
      db: db as never,
      enqueueDocumentExtractJob: vi.fn(),
      enqueueMeetingFinalizeJob: vi.fn(),
      enqueueTaskCategoryJob: enqueue,
    });

    expect(enqueue).not.toHaveBeenCalled();
    expect(result.taskCategoriesRequeued).toBe(0);
  });

  it('re-enqueues only the stale task when it belongs to a project', async () => {
    const [project] = await db
      .insert(entities)
      .values({ teamId: TEAM_ID, type: 'project', canonicalName: 'Clover redesign' })
      .returning({ id: entities.id });
    const [task] = await db
      .insert(entities)
      .values({
        teamId: TEAM_ID,
        type: 'task',
        canonicalName: 'Prepare wireframes',
        taskCategoryMode: 'automatic',
        taskCategoryStatus: 'pending',
        taskCategoryRequestedInputHash: 'new-hash',
        taskCategoryTaxonomyVersion: 'task-categories-v1',
        taskCategoryUpdatedAt: new Date(Date.now() - 10 * 60 * 1000),
      })
      .returning({ id: entities.id });
    await db.insert(entityRelationships).values({
      teamId: TEAM_ID,
      fromEntityId: task?.id ?? '',
      toEntityId: project?.id ?? '',
      kind: 'child',
    });
    const enqueue = vi.fn().mockResolvedValue({ enqueued: true });

    await processJanitorTick({
      db: db as never,
      enqueueDocumentExtractJob: vi.fn(),
      enqueueMeetingFinalizeJob: vi.fn(),
      enqueueTaskCategoryJob: enqueue,
    });

    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledWith({
      teamId: TEAM_ID,
      taskId: task?.id,
      inputHash: 'new-hash',
      trigger: 'retry',
    });
  });

  it('bounds failed enqueue attempts during a Redis outage', async () => {
    await db.insert(entities).values([
      {
        teamId: TEAM_ID,
        type: 'task',
        canonicalName: 'First stale task',
        taskCategoryMode: 'automatic',
        taskCategoryStatus: 'pending',
        taskCategoryRequestedInputHash: 'first-hash',
        taskCategoryTaxonomyVersion: 'task-categories-v1',
        taskCategoryUpdatedAt: new Date(Date.now() - 10 * 60 * 1000),
      },
      {
        teamId: TEAM_ID,
        type: 'task',
        canonicalName: 'Second stale task',
        taskCategoryMode: 'automatic',
        taskCategoryStatus: 'pending',
        taskCategoryRequestedInputHash: 'second-hash',
        taskCategoryTaxonomyVersion: 'task-categories-v1',
        taskCategoryUpdatedAt: new Date(Date.now() - 10 * 60 * 1000),
      },
    ]);
    const enqueue = vi.fn().mockRejectedValue(new Error('redis down'));

    const result = await processJanitorTick({
      db: db as never,
      enqueueDocumentExtractJob: vi.fn(),
      enqueueMeetingFinalizeJob: vi.fn(),
      enqueueTaskCategoryJob: enqueue,
      taskCategoryAttemptLimit: 1,
    });

    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(result.taskCategoriesRequeued).toBe(0);
  });
});

describe('processJanitorTick — interrupted task acceptances', () => {
  it('returns an acceptance a crash left without a task to the failed list', async () => {
    const scope = withTeam(db as unknown as Db, TEAM_ID, USER_ID);
    const bundle = await scope.suggestions.createOrMergeSuggestionBundle({
      source: 'background',
      title: 'Two tasks',
      dedupeKey: 'janitor-interrupted',
      items: ['Interrupted', 'Still running'].map((name) => ({
        operation: 'create' as const,
        targetKind: 'task' as const,
        title: name,
        dedupeKey: `janitor-interrupted:${name}`,
        proposedPayload: { canonicalName: name },
      })),
    });
    for (const item of bundle.items) {
      const at = new Date(Date.now() - (item.title === 'Interrupted' ? 10 : 1) * 60 * 1000);
      await db
        .update(agentSuggestionItems)
        .set({ status: 'accepted', resolvedAt: at, updatedAt: at })
        .where(eq(agentSuggestionItems.id, item.id));
    }

    const result = await processJanitorTick({
      db: db as unknown as Db,
      sweepOrphanDriveTransientExtracts: () => Promise.resolve(0),
    });

    expect(result.taskAcceptancesRecovered).toBe(1);
    const rows = await db.select().from(agentSuggestionItems);
    expect(Object.fromEntries(rows.map((row) => [row.title, row.status]))).toEqual({
      Interrupted: 'failed',
      'Still running': 'accepted',
    });
  });
});

describe('processJanitorTick — failure isolation', () => {
  it('continues sweeping when one enqueue throws', async () => {
    await seedVersion(db as never, {
      id: 'dddddddd-dddd-dddd-dddd-dddddddddd08',
      version: 1,
      status: 'pending',
      ageMinutes: 10,
    });
    await seedVersion(db as never, {
      id: 'dddddddd-dddd-dddd-dddd-dddddddddd09',
      version: 2,
      status: 'pending',
      ageMinutes: 10,
    });
    const enqueueDoc = vi
      .fn()
      .mockRejectedValueOnce(new Error('redis down'))
      .mockResolvedValueOnce(undefined);

    const result = await processJanitorTick({
      db: db as never,
      enqueueDocumentExtractJob: enqueueDoc,
      enqueueMeetingFinalizeJob: vi.fn(),
    });

    expect(enqueueDoc).toHaveBeenCalledTimes(2);
    expect(result.documentVersionsRequeued).toBe(1);
  });
});

describe('processJanitorTick — MCP OAuth retention', () => {
  it('prunes every exact team scope and reports deletion counters', async () => {
    await pg.exec(`
      INSERT INTO teams (id, slug, name)
      VALUES ('${OTHER_TEAM_ID}', 'other-oauth-team', 'Other OAuth Team');
      INSERT INTO users (id, email)
      VALUES ('${OTHER_USER_ID}', 'other-oauth@example.test');
      INSERT INTO team_members (team_id, user_id, role)
      VALUES ('${OTHER_TEAM_ID}', '${OTHER_USER_ID}', 'owner');
    `);
    const expiredAt = new Date(Date.now() - 60_000);
    const oldRevokedAt = new Date(Date.now() - 32 * 24 * 60 * 60 * 1_000);
    const clients = ['janitor-oauth-team-one', 'janitor-oauth-team-two'];
    const grants = ['60000000-0000-4000-8000-000000000001', '60000000-0000-4000-8000-000000000002'];
    await db.insert(mcpOutboundOAuthClients).values(
      clients.map((clientId) => ({
        clientId,
        clientName: clientId,
        redirectUris: ['https://client.example/oauth/callback'],
      })),
    );
    await db.insert(mcpOutboundOAuthGrants).values([
      {
        id: grants[0],
        clientId: clients[0] ?? '',
        teamId: TEAM_ID,
        userId: USER_ID,
        membershipAuthorizationEpoch: '70000000-0000-4000-8000-000000000001',
        scopes: ['read'],
        resource: 'https://thetimeline.cc/api/mcp/server',
        revokedAt: oldRevokedAt,
      },
      {
        id: grants[1],
        clientId: clients[1] ?? '',
        teamId: OTHER_TEAM_ID,
        userId: OTHER_USER_ID,
        membershipAuthorizationEpoch: '70000000-0000-4000-8000-000000000002',
        scopes: ['read'],
        resource: 'https://thetimeline.cc/api/mcp/server',
        revokedAt: oldRevokedAt,
      },
    ]);
    await db.insert(mcpOutboundOAuthCodes).values(
      grants.map((grantId, index) => ({
        grantId,
        clientId: clients[index] ?? '',
        codeHash: `janitor-expired-code-${String(index)}`,
        redirectUri: 'https://client.example/oauth/callback',
        codeChallenge: 'x'.repeat(43),
        scopes: ['read'],
        resource: 'https://thetimeline.cc/api/mcp/server',
        expiresAt: expiredAt,
      })),
    );
    await db.insert(mcpOutboundOAuthTokens).values(
      grants.map((grantId, index) => ({
        grantId,
        accessTokenHash: `janitor-expired-access-${String(index)}`,
        accessTokenPrefix: `janitor-a-${String(index)}`,
        accessExpiresAt: expiredAt,
        refreshTokenHash: `janitor-expired-refresh-${String(index)}`,
        refreshTokenPrefix: `janitor-r-${String(index)}`,
        refreshExpiresAt: expiredAt,
      })),
    );

    const result = await processJanitorTick({
      db: db as never,
      enqueueDocumentExtractJob: vi.fn(),
      enqueueMeetingFinalizeJob: vi.fn(),
      enqueueTaskCategoryJob: vi.fn(),
    });

    expect(result).toMatchObject({
      mcpOAuthAuthorizationCodesDeleted: 2,
      mcpOAuthTokensDeleted: 2,
      mcpOAuthGrantsDeleted: 2,
    });
    await expect(db.select().from(mcpOutboundOAuthCodes)).resolves.toEqual([]);
    await expect(db.select().from(mcpOutboundOAuthTokens)).resolves.toEqual([]);
    await expect(db.select().from(mcpOutboundOAuthGrants)).resolves.toEqual([]);
  });
});

describe('processJanitorTick — Drive transient extract orphans', () => {
  it('clears extract objects whose resume never ran', async () => {
    const sweepOrphanDriveTransientExtracts = vi.fn().mockResolvedValue(2);
    const result = await processJanitorTick({
      db: db as never,
      enqueueDocumentExtractJob: vi.fn(),
      enqueueMeetingFinalizeJob: vi.fn(),
      enqueueTaskCategoryJob: vi.fn(),
      sweepOrphanDriveTransientExtracts,
    });
    expect(sweepOrphanDriveTransientExtracts).toHaveBeenCalledWith({
      db: db as never,
      limit: 500,
    });
    expect(result.driveTransientExtractsCleared).toBe(2);
    expect(janitorTickIsIdle(result)).toBe(false);
  });

  it('enumerates teams then clears orphans through withTeam integrations', async () => {
    await pg.exec(`
      INSERT INTO teams (id, slug, name) VALUES ('${OTHER_TEAM_ID}', 'other', 'Other');
      INSERT INTO users (id, email) VALUES ('${OTHER_USER_ID}', 'b@x');
      INSERT INTO team_members (team_id, user_id, role) VALUES
        ('${OTHER_TEAM_ID}', '${OTHER_USER_ID}', 'owner');
    `);
    const [home] = await db
      .insert(integrationsTable)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'google_drive',
        displayName: 'Google Drive',
        externalAccountId: 'drive-home',
        visibilityDefault: 'team',
      })
      .returning();
    const [away] = await db
      .insert(integrationsTable)
      .values({
        teamId: OTHER_TEAM_ID,
        connectedByUserId: OTHER_USER_ID,
        provider: 'google_drive',
        displayName: 'Google Drive',
        externalAccountId: 'drive-away',
        visibilityDefault: 'team',
      })
      .returning();
    if (!home || !away) throw new Error('integration insert failed');

    const now = new Date('2026-11-03T00:00:00.000Z');
    const staleEnqueuedAt = new Date(
      now.getTime() - integrations.DRIVE_TRANSIENT_EXTRACT_ORPHAN_MS,
    ).toISOString();
    await db.insert(integrationSyncState).values([
      {
        integrationId: home.id,
        resourceType: integrations.driveExtractCursorKey('cleared-file'),
        cursor: {},
        updatedAt: new Date('2026-10-01T00:00:00.000Z'),
      },
      {
        integrationId: home.id,
        resourceType: integrations.driveExtractCursorKey('home-orphan'),
        cursor: {
          extractId: 'ext-home',
          objectKey: 'home-source',
          resultObjectKey: 'home-result.json',
          contentType: 'application/pdf',
          filename: 'Home.pdf',
          enqueuedAt: staleEnqueuedAt,
        },
      },
      {
        integrationId: away.id,
        resourceType: integrations.driveExtractCursorKey('away-orphan'),
        cursor: {
          extractId: 'ext-away',
          objectKey: 'away-source',
          resultObjectKey: 'away-result.json',
          contentType: 'application/pdf',
          filename: 'Away.pdf',
          enqueuedAt: staleEnqueuedAt,
        },
      },
    ]);

    const deleteDocumentObject = vi.fn().mockResolvedValue(undefined);
    const cleared = await sweepOrphanDriveTransientExtracts({
      db: db as never,
      now,
      io: {
        getDocumentsBucket: () => 'docs',
        getDocumentObject: vi.fn(),
        putDocumentObject: vi.fn(),
        deleteDocumentObject,
        enqueueDocumentExtractJob: vi.fn(),
      },
    });
    expect(cleared).toBe(2);
    expect(deleteDocumentObject).toHaveBeenCalledTimes(4);
    expect(deleteDocumentObject).toHaveBeenCalledWith({ bucket: 'docs', key: 'home-source' });
    expect(deleteDocumentObject).toHaveBeenCalledWith({
      bucket: 'docs',
      key: 'home-result.json',
    });
    expect(deleteDocumentObject).toHaveBeenCalledWith({ bucket: 'docs', key: 'away-source' });
    expect(deleteDocumentObject).toHaveBeenCalledWith({
      bucket: 'docs',
      key: 'away-result.json',
    });
    const homeLeft = await withTeam(
      db as never,
      TEAM_ID,
      USER_ID,
    ).integrations.listDriveExtractCursors({ now });
    const awayLeft = await withTeam(
      db as never,
      OTHER_TEAM_ID,
      OTHER_USER_ID,
    ).integrations.listDriveExtractCursors({ now });
    expect(homeLeft).toEqual([]);
    expect(awayLeft).toEqual([]);
  });
});

describe('processJanitorTick — work waiting on paused usage', () => {
  it('gives up board suggestions and headlines that waited over 30 days, only while usage is paused', async () => {
    const days = (count: number) => new Date(Date.now() - count * 24 * 60 * 60 * 1000);
    const [oldTask, recentTask] = await db
      .insert(entities)
      .values([
        { teamId: TEAM_ID, type: 'task' as const, canonicalName: 'Old request' },
        { teamId: TEAM_ID, type: 'task' as const, canonicalName: 'Recent request' },
      ])
      .returning({ id: entities.id });
    await db.insert(boardQualificationRequests).values([
      { teamId: TEAM_ID, userId: USER_ID, entityId: oldTask?.id ?? '', requestedAt: days(31) },
      { teamId: TEAM_ID, userId: USER_ID, entityId: recentTask?.id ?? '', requestedAt: days(2) },
    ]);
    const moment = (key: string, requestedAt: Date) => ({
      teamId: TEAM_ID,
      momentKey: key,
      groupScope: key,
      kind: 'conversation',
      eventClass: 'conversation',
      visualWeight: 'standard',
      visibility: 'team' as const,
      source: 'telegram' as const,
      sourceLabel: 'Telegram',
      actorLabel: 'Owner',
      contextLabel: 'Founders',
      startedAt: requestedAt,
      endedAt: requestedAt,
      eventCount: 2,
      deterministicTitle: key,
      sourceFingerprint: key,
      headlineRequestedAt: requestedAt,
    });
    await db.insert(timelineMoments).values([moment('old', days(31)), moment('recent', days(2))]);
    const tick = () =>
      processJanitorTick({
        db: db as never,
        enqueueDocumentExtractJob: vi.fn(),
        enqueueMeetingFinalizeJob: vi.fn(),
      });
    const waiting = async () => ({
      board: (await db.select().from(boardQualificationRequests)).length,
      headlines: (await db.select().from(timelineMoments)).filter((row) => row.headlineRequestedAt)
        .length,
    });

    // Usage is available: old work is still wanted and will run.
    await tick();
    expect(await waiting()).toEqual({ board: 2, headlines: 2 });

    await pg.exec(
      `UPDATE team_billing_accounts SET billing_state = 'restricted' WHERE team_id = '${TEAM_ID}';`,
    );
    await tick();
    expect(await waiting()).toEqual({ board: 1, headlines: 1 });
  });
});

describe('janitorTickIsIdle', () => {
  const idleResult = {
    documentVersionsRequeued: 0,
    meetingsRequeued: 0,
    taskCategoriesRequeued: 0,
    taskCategoryFanoutsRequeued: 0,
    taskAcceptancesRecovered: 0,
    timelineMomentPinsDeleted: 0,
    mcpOAuthAuthorizationCodesDeleted: 0,
    mcpOAuthTokensDeleted: 0,
    mcpOAuthGrantsDeleted: 0,
    driveTransientExtractsCleared: 0,
  };

  it('treats a zero-result tick as idle', () => {
    expect(janitorTickIsIdle(idleResult)).toBe(true);
  });

  it('does not log idle when OAuth maintenance deleted rows', () => {
    expect(janitorTickIsIdle({ ...idleResult, mcpOAuthTokensDeleted: 1 })).toBe(false);
  });
});
