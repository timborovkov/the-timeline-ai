import { loadEnvFile } from 'node:process';

import { PGlite } from '@electric-sql/pglite';
import {
  agentSuggestionItems,
  entities,
  factEntities,
  facts,
  rawEvents,
  reconciliationOutputs,
  teamMembers,
  teams,
  users,
} from '@timeline/db';
import { llm } from '@timeline/shared';
import { generateAndStoreObjectSummary } from '@timeline/shared/objects';
import { withTeam } from '@timeline/shared/team-scope';
import { expect } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';

import { applyDbMigrations } from '#src/test/pglite.js';
import { COMMUNICATION_AUDIT_VERSION } from '#src/workers/communication-audit.js';
import { COMMUNICATION_POLICY_VERSION } from '#src/workers/communication-policy.js';
import { suggestionDeps } from '#src/workers/suggestions/deps.js';
import { processSuggestionJob } from '#src/workers/suggestions.js';
if (process.env.SUGGESTIONS_LIVE_ENV_FILE) {
  loadEnvFile(process.env.SUGGESTIONS_LIVE_ENV_FILE);
}

const maybeDescribe = process.env.SUGGESTIONS_LIVE_EVAL === '1' ? describe : describe.skip;

const TEAM_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACME_ID = '22222222-2222-4222-8222-222222222222';
const PROJECT_ID = '33333333-3333-4333-8333-333333333333';
const RAW_EVENT_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

type Db = ReturnType<typeof drizzle>;

maybeDescribe('live suggestion worker evals', () => {
  let pg: PGlite;
  let db: Db;

  beforeEach(async () => {
    requireLiveEnv();
    pg = new PGlite();
    await applyDbMigrations(pg);
    db = drizzle(pg);
    await seedLiveSuggestionEval(db);
  }, 60_000);

  afterEach(async () => {
    await pg.close();
  });

  // A reported problem can originate one proposal without inventing a commitment.
  it('proposes an unassigned login issue from a concrete report', async () => {
    await db
      .update(rawEvents)
      .set({ contentText: 'The login page is broken.' })
      .where(eq(rawEvents.id, RAW_EVENT_ID));
    await processSuggestionJob(suggestionDeps(db as never, { getEnv: liveEnv }), {
      rawEventId: RAW_EVENT_ID,
      teamId: TEAM_ID,
    });

    const bundles = await withTeam(
      db as never,
      TEAM_ID,
      USER_ID,
    ).suggestions.listPendingSuggestions();
    const tasks = bundles
      .flatMap((bundle) => bundle.items)
      .filter((item) => item.targetKind === 'task');
    expect(tasks).toHaveLength(1);
    const [task] = tasks;
    if (!task) throw new Error('missing reported task');
    expect(task.operation).toBe('create');
    expect(task.title).toMatch(/login/i);
    expect(task.proposedPayload.assigneeUserId ?? null).toBeNull();
    expect(task.proposedPayload.assigneeName ?? null).toBeNull();
    expect(task.proposedPayload.dueAt ?? null).toBeNull();
    expect(task.proposedPayload.status ?? 'todo').toBe('todo');
    await processSuggestionJob(suggestionDeps(db as never), {
      scope: 'record_maintenance',
      teamId: TEAM_ID,
    });
    const [accepted] = await db
      .select()
      .from(agentSuggestionItems)
      .where(eq(agentSuggestionItems.id, task.id));
    expect(accepted).toMatchObject({
      status: 'accepted',
      resolvedByUserId: null,
    });
    expect(accepted?.metadata).toMatchObject({ approval_decision: 'automatic' });
    const taskResultId = accepted?.resultId ?? null;
    const rows = await db.select().from(entities);
    expect(rows.filter((row) => row.type === 'task')).toEqual([
      expect.objectContaining({
        id: taskResultId,
        status: 'todo',
        assigneeUserId: null,
        dueAt: null,
        plannedDate: null,
      }),
    ]);
  }, 240_000);

  it('uses source roles for webhook person and project drafts', async () => {
    const text =
      'Drive refresh: Sample Workshop List.xlsx, Workshop Tracker.xlsx, and Quartz.xlsx. Casey Lane is leading the new Juniper rollout project. Our delivery team started the rollout yesterday.';
    await db
      .update(rawEvents)
      .set({
        source: 'ingest_webhook',
        contentText: text,
        sourceMetadata: {
          proposal_generation_enabled: true,
          extracted_at: new Date().toISOString(),
        },
      })
      .where(eq(rawEvents.id, RAW_EVENT_ID));
    const items = [
      ['person', 'Sample Workshop List'],
      ['project', 'Workshop Tracker'],
      ['project', 'Quartz'],
      ['person', 'Casey Lane'],
      ['project', 'Juniper rollout'],
    ].map(([type, name]) => ({
      operation: 'create',
      targetKind: 'object',
      title: name,
      proposedPayload: { type, canonicalName: name },
      evidenceRawEventIds: [RAW_EVENT_ID],
    }));
    await processSuggestionJob(
      suggestionDeps(db as never, {
        getEnv: liveEnv,
        models: {
          chat: (input) =>
            Promise.resolve({
              model: 'fixture',
              object: input.schema.parse({
                bundles: [{ title: 'Track the rollout', quote: text, confidence: 'medium', items }],
              }),
            }),
          reviewEvidence: llm.chatStructured,
        },
      }),
      { teamId: TEAM_ID, rawEventId: RAW_EVENT_ID },
    );
    const pending = await withTeam(
      db as never,
      TEAM_ID,
      USER_ID,
    ).suggestions.listPendingSuggestions();
    expect(pending.flatMap((bundle) => bundle.items.map((item) => item.title)).sort()).toEqual([
      'Casey Lane',
      'Juniper rollout',
    ]);
  }, 240_000);

  it('declines a denied company relationship and a month used in a task title', async () => {
    const [may, vendor, task] = await db
      .insert(entities)
      .values([
        { teamId: TEAM_ID, type: 'company', canonicalName: 'May' },
        { teamId: TEAM_ID, type: 'company', canonicalName: 'Cobalt' },
        { teamId: TEAM_ID, type: 'task', canonicalName: 'Prepare May invoices', status: 'todo' },
      ])
      .returning();
    if (!may || !vendor || !task) throw new Error('missing fixture objects');
    const text =
      'May explicitly denied any partnership with Cobalt. They have never worked together.';
    await db
      .update(rawEvents)
      .set({ source: 'integration', contentText: text })
      .where(eq(rawEvents.id, RAW_EVENT_ID));
    const [fact] = await db
      .insert(facts)
      .values({
        teamId: TEAM_ID,
        rawEventId: RAW_EVENT_ID,
        statement: text,
        confidence: 1,
        modelVersion: 'fixture',
      })
      .returning();
    if (!fact) throw new Error('missing fixture fact');
    await db.insert(factEntities).values([
      { factId: fact.id, entityId: may.id, role: 'subject' },
      { factId: fact.id, entityId: vendor.id, role: 'object' },
    ]);
    await db.insert(rawEvents).values({
      teamId: TEAM_ID,
      source: 'system',
      contentText: 'Created task: Prepare May invoices',
      sourceMetadata: { kind: 'object_create', entity_id: task.id, actor_kind: 'user' },
      visibility: 'team',
      occurredAt: new Date(),
    });
    await processSuggestionJob(
      suggestionDeps(db as never, { evidence: { identityEvidence: () => Promise.resolve([]) } }),
      { scope: 'object_cleanup', teamId: TEAM_ID, objectId: may.id, triggeredBy: 'memory_repair' },
    );
    const pending = await withTeam(
      db as never,
      TEAM_ID,
      USER_ID,
    ).suggestions.listPendingSuggestions();
    expect(pending.flatMap((bundle) => bundle.items)).toEqual([]);
  }, 240_000);

  it('identifies the named contact among Drive file titles during object repair', async () => {
    const text =
      'Acme uses the DIY Sample Workshop List and Workshop Tracker for its launch. Casey Lane is the launch coordinator for Acme.';
    await db
      .update(rawEvents)
      .set({ source: 'integration', contentText: text })
      .where(eq(rawEvents.id, RAW_EVENT_ID));
    const [fact] = await db
      .insert(facts)
      .values({
        teamId: TEAM_ID,
        rawEventId: RAW_EVENT_ID,
        statement: text,
        confidence: 1,
        modelVersion: 'fixture',
      })
      .returning({ id: facts.id });
    if (!fact) throw new Error('missing repair fact');
    await db.insert(factEntities).values({ factId: fact.id, entityId: ACME_ID, role: 'subject' });
    await processSuggestionJob(suggestionDeps(db as never), {
      scope: 'object_cleanup',
      teamId: TEAM_ID,
      objectId: ACME_ID,
      triggeredBy: 'memory_repair',
    });
    const bundles = await withTeam(
      db as never,
      TEAM_ID,
      USER_ID,
    ).suggestions.listPendingSuggestions();
    const people = bundles
      .flatMap((bundle) => bundle.items)
      .filter((item) => item.proposedPayload.type === 'person');
    expect(people.map((item) => item.proposedPayload.canonicalName)).toEqual(['Casey Lane']);
    expect(
      bundles
        .flatMap((bundle) => bundle.evidence)
        .some(
          (entry) =>
            entry.rawEventId === RAW_EVENT_ID &&
            entry.quote?.includes('Casey Lane') &&
            text.includes(entry.quote),
        ),
    ).toBe(true);
  }, 240_000);

  // Recall gate: tentative but concrete requests must survive missing optional fields.
  // Real model + migrated persistence, synthetic evidence only; no canonical writes before approval.
  for (let repeat = 0; repeat < 3; repeat++) {
    it(`keeps a concrete tentative request without inventing owner or deadline (${repeat + 1})`, async () => {
      await db
        .update(rawEvents)
        .set({
          contentText:
            'For Northstar rollout: could someone prepare an access review checklist? We need that checklist for rollout. We have not chosen an assignee or a deadline yet.',
        })
        .where(eq(rawEvents.id, RAW_EVENT_ID));
      await processSuggestionJob(suggestionDeps(db as never, { getEnv: liveEnv }), {
        rawEventId: RAW_EVENT_ID,
        teamId: TEAM_ID,
      });
      const bundles = await withTeam(
        db as never,
        TEAM_ID,
        USER_ID,
      ).suggestions.listPendingSuggestions();
      const tasks = bundles
        .flatMap((bundle) => bundle.items)
        .filter((item) => item.targetKind === 'task' && item.operation === 'create');
      expect(tasks.some((item) => /checklist/i.test(item.title))).toBe(true);
      for (const task of tasks) {
        expect(task.proposedPayload.assigneeUserId ?? null).toBeNull();
        expect(task.proposedPayload.assigneeName ?? null).toBeNull();
        expect(task.proposedPayload.dueAt ?? null).toBeNull();
        expect(['done', 'doing'].includes(String(task.proposedPayload.status))).toBe(false);
      }
      expect(await db.select().from(entities)).toHaveLength(2);
      console.log(
        JSON.stringify({
          recallCase: 'tentative-request-missing-fields',
          repeat: repeat + 1,
          usefulOpportunityFound: tasks.some((item) => /checklist/i.test(item.title)),
          taskProposals: tasks.length,
        }),
      );
    }, 240_000);
    it(`does not turn an explicit non-request into invented work (${repeat + 1})`, async () => {
      await db
        .update(rawEvents)
        .set({
          contentText:
            'Northstar status note: we talked about access checklists as an example. No one is requesting a checklist, no work is planned, and no task was completed.',
        })
        .where(eq(rawEvents.id, RAW_EVENT_ID));
      await processSuggestionJob(suggestionDeps(db as never, { getEnv: liveEnv }), {
        rawEventId: RAW_EVENT_ID,
        teamId: TEAM_ID,
      });
      const bundles = await withTeam(
        db as never,
        TEAM_ID,
        USER_ID,
      ).suggestions.listPendingSuggestions();
      expect(
        bundles.flatMap((bundle) => bundle.items).filter((item) => item.targetKind === 'task'),
      ).toHaveLength(0);
      expect(await db.select().from(entities)).toHaveLength(2);
    }, 240_000);
  }

  it('writes a cited explanation of completed work from accepted source evidence with the live summary model', async () => {
    await db
      .update(rawEvents)
      .set({
        contentText:
          'The Northstar onboarding checklist documents account setup, access review and launch verification. Sarah published the checklist and verified all steps. The onboarding checklist is complete.',
      })
      .where(eq(rawEvents.id, RAW_EVENT_ID));
    const scope = withTeam(db as never, TEAM_ID, USER_ID);
    const bundle = await scope.suggestions.createOrMergeSuggestionBundle({
      source: 'background',
      title: 'Publish onboarding checklist',
      dedupeKey: 'live-summary-completed-work',
      evidence: [{ rawEventId: RAW_EVENT_ID }],
      items: [
        {
          operation: 'create',
          targetKind: 'task',
          title: 'Publish onboarding checklist',
          dedupeKey: 'live-summary-completed-work:item',
          proposedPayload: {
            canonicalName: 'Publish onboarding checklist',
            status: 'done',
            parentObjectId: PROJECT_ID,
          },
        },
      ],
    });
    const item = bundle.items[0];
    if (!item) throw new Error('missing summary fixture proposal');
    await scope.suggestions.acceptSuggestionItem(item.id);
    const [task] = await scope.objects.listObjects({ type: 'task' });
    if (!task) throw new Error('missing accepted task');
    expect(
      await generateAndStoreObjectSummary(
        db as never,
        scope,
        task.id,
        { trigger: 'manual' },
        {
          // Exercise real generation and persistence; vector queue delivery is a
          // separate boundary and this suite has no Redis/Qdrant fixture.
          enqueueObjectEmbedJob: () => Promise.resolve(),
        },
      ),
    ).toMatchObject({ status: 'ready' });
    const summary = await scope.objects.getObjectSummary(task.id);
    expect(summary?.plainText).toMatch(/checklist/i);
    expect(summary?.plainText).toMatch(/published|complete|done|verified/i);
    expect(
      summary?.sourceRefs.some((ref) => ref.kind === 'timeline_event' && ref.id === RAW_EVENT_ID),
    ).toBe(true);
  }, 240_000);

  // Real provider + worker + persistence: final outcomes and explicit fields must
  // survive extraction. Synthetic evidence only; no production stores are used.
  it('keeps the final completed outcome when work starts and finishes in one meeting', async () => {
    await db
      .update(rawEvents)
      .set({
        source: 'web',
        contentText:
          'Northstar rollout meeting, 1 July 2026. 10:00 Sarah: I will update the onboarding checklist now. 10:20 Sarah: I updated the onboarding checklist, published it and verified it. This task is complete; there is no remaining checklist work.',
      })
      .where(eq(rawEvents.id, RAW_EVENT_ID));
    await processSuggestionJob(suggestionDeps(db as never, { getEnv: liveEnv }), {
      rawEventId: RAW_EVENT_ID,
      teamId: TEAM_ID,
    });
    const items = (
      await withTeam(db as never, TEAM_ID, USER_ID).suggestions.listPendingSuggestions()
    ).flatMap((bundle) => bundle.items);
    const tasks = items.filter((item) => item.targetKind === 'task');
    expect(tasks.length).toBeGreaterThan(0);
    expect(tasks.every((item) => item.proposedPayload.status === 'done')).toBe(true);
    expect(tasks.some((item) => item.proposedPayload.parentObjectId === PROJECT_ID)).toBe(true);
  }, 240_000);

  it('retains an explicit assignee, urgent priority and absolute task deadline', async () => {
    await db
      .update(rawEvents)
      .set({
        contentText:
          'For the Northstar rollout: assign Sarah the task to deliver the onboarding checklist. This is urgent, P0, blocking launch. The task deadline is 2026-07-03 at 17:00 UTC. Sarah is responsible for delivery.',
      })
      .where(eq(rawEvents.id, RAW_EVENT_ID));
    await processSuggestionJob(suggestionDeps(db as never, { getEnv: liveEnv }), {
      rawEventId: RAW_EVENT_ID,
      teamId: TEAM_ID,
    });
    const items = (
      await withTeam(db as never, TEAM_ID, USER_ID).suggestions.listPendingSuggestions()
    ).flatMap((bundle) => bundle.items);
    const task = items.find((item) => item.targetKind === 'task' && item.operation === 'create');
    expect(task).toBeDefined();
    expect(task?.proposedPayload).toMatchObject({
      parentObjectId: PROJECT_ID,
      assigneeUserId: USER_ID,
      priority: 1,
    });
    expect(new Date(String(task?.proposedPayload.dueAt)).toISOString()).toBe(
      '2026-07-03T17:00:00.000Z',
    );
  }, 240_000);

  it('extracts customer follow-up proposals through the real model and projection path', async () => {
    await processSuggestionJob(suggestionDeps(db as never, { getEnv: liveEnv }), {
      rawEventId: RAW_EVENT_ID,
      teamId: TEAM_ID,
    });

    const bundles = await withTeam(
      db as never,
      TEAM_ID,
      USER_ID,
    ).suggestions.listPendingSuggestions();
    const items = bundles.flatMap((bundle) => bundle.items);
    const itemText = items
      .map(
        (item) =>
          `${item.targetKind} ${item.operation} ${item.title} ${JSON.stringify(item.proposedPayload)}`,
      )
      .join('\n');

    expect(items.length).toBeGreaterThan(0);
    expect(itemText).toMatch(/acme|northstar|questionnaire|sentry|rollout/i);
    expect(items.some((item) => item.targetKind === 'task' || item.targetKind === 'object')).toBe(
      true,
    );
    const taskItems = items.filter(
      (item) => item.targetKind === 'task' && item.operation === 'create',
    );
    expect(taskItems.length).toBeGreaterThan(0);
    expect(
      taskItems.some(
        (item) =>
          item.proposedPayload.parentObjectId === PROJECT_ID &&
          item.proposedPayload.projectName === 'Northstar rollout',
      ),
    ).toBe(true);
    expect(
      taskItems.every(
        (item) =>
          typeof item.proposedPayload.taskCategory === 'string' &&
          typeof item.proposedPayload.taskCategoryConfidence === 'number' &&
          typeof item.proposedPayload.taskCategoryInputHash === 'string' &&
          item.proposedPayload.taskCategoryTaxonomyVersion === 'task-categories-v1',
      ),
    ).toBe(true);
    for (const item of items) {
      expect(containsObjectKey(item.proposedPayload, 'sourceEventId')).toBe(false);
    }

    const itemRows = await db.select().from(agentSuggestionItems);
    expect(itemRows).toHaveLength(items.length);
    expect(
      itemRows.every(
        (item) =>
          isRecord(item.metadata) && typeof item.metadata.reconciliation_output_id === 'string',
      ),
    ).toBe(true);

    const allOutputs = await db.select().from(reconciliationOutputs);
    // A model may produce overlapping proposals which the worker supersedes.
    // Validate the outputs backing the actual pending items, not audit history.
    const pendingOutputIds = new Set(
      itemRows.map((item) =>
        isRecord(item.metadata) ? item.metadata.reconciliation_output_id : null,
      ),
    );
    const outputs = allOutputs.filter((output) => pendingOutputIds.has(output.id));
    expect(outputs).toHaveLength(items.length);
    expect(outputs.length).toBeGreaterThanOrEqual(items.length);
    expect(
      outputs.every(
        (output) =>
          output.outputKind === 'approval_bundle' &&
          output.requiresApproval &&
          output.status === 'approval_created',
      ),
    ).toBe(true);
    expect(
      outputs.every(
        (output) =>
          Array.isArray(output.sourceRefs) &&
          output.sourceRefs.some(
            (ref) =>
              isRecord(ref) &&
              ref.rawEventId === RAW_EVENT_ID &&
              ref.sourcePayloadRef === 'inline://live-suggestions/acme-northstar-thread',
          ),
      ),
    ).toBe(true);
    expect(
      outputs.every(
        (output) =>
          Array.isArray(output.sourcePayloadRefs) &&
          output.sourcePayloadRefs.includes('inline://live-suggestions/acme-northstar-thread'),
      ),
    ).toBe(true);

    const [rawEvent] = await db.select().from(rawEvents).where(eq(rawEvents.id, RAW_EVENT_ID));
    const sourceMetadata = rawEvent?.sourceMetadata;
    expect(isRecord(sourceMetadata)).toBe(true);
    if (!isRecord(sourceMetadata)) throw new Error('expected raw event source metadata');
    // Email is audited, so its extraction version pins the communication policy.
    expect(sourceMetadata.suggestion_pre_extract_model_version).toMatch(
      new RegExp(
        `@2026-11-engine-v4-evidence-${COMMUNICATION_POLICY_VERSION}-${COMMUNICATION_AUDIT_VERSION}$`,
      ),
    );
    expect(typeof sourceMetadata.suggestions_pre_extracted_at).toBe('string');
  }, 240_000);
});

async function seedLiveSuggestionEval(db: Db): Promise<void> {
  await db.insert(teams).values({
    id: TEAM_ID,
    slug: 'live-suggestions-eval',
    name: 'Live Suggestions Eval',
  });
  await db.insert(users).values({
    id: USER_ID,
    email: 'sarah@example.test',
    name: 'Sarah',
  });
  await db.insert(teamMembers).values({
    teamId: TEAM_ID,
    userId: USER_ID,
    role: 'owner',
  });
  await db.insert(entities).values([
    {
      id: ACME_ID,
      teamId: TEAM_ID,
      type: 'company',
      canonicalName: 'Acme Corp',
      aliases: ['Acme'],
    },
    {
      id: PROJECT_ID,
      teamId: TEAM_ID,
      type: 'project',
      canonicalName: 'Northstar rollout',
      aliases: ['Northstar'],
      status: 'active',
    },
  ]);
  await db.insert(rawEvents).values({
    id: RAW_EVENT_ID,
    teamId: TEAM_ID,
    authorUserId: USER_ID,
    source: 'email',
    contentText:
      'Forwarded customer thread: Sarah told Acme that she will send the Northstar security questionnaire by Friday at 5pm. Decision: keep the rollout paused until Sentry issue WEB-123 is resolved. The Monday board remains the delivery tracker.',
    occurredAt: new Date('2026-07-01T12:00:00Z'),
    visibility: 'team',
    sourceMetadata: {
      source_payload_ref: 'inline://live-suggestions/acme-northstar-thread',
      message_id: '<live-suggestions-acme@example.test>',
    },
  });
}

function requireLiveEnv(): void {
  const missing = ['OPENROUTER_API_KEY'].filter((key) => !process.env[key]?.trim());
  if (missing.length > 0) {
    throw new Error(`Missing live suggestions eval env: ${missing.join(', ')}`);
  }
}

function liveEnv() {
  return {
    OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
  } as never;
}

function containsObjectKey(value: unknown, key: string): boolean {
  if (Array.isArray(value)) return value.some((item) => containsObjectKey(item, key));
  if (!isRecord(value)) return false;
  if (Object.hasOwn(value, key)) return true;
  return Object.values(value).some((item) => containsObjectKey(item, key));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
