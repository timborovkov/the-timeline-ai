import {
  agentSuggestionEvidence,
  agentSuggestions,
  conversationReviews,
  type Db,
  ingestWebhooks,
  rawEvents,
} from '@timeline/db';
import type { llm, queue } from '@timeline/shared';
import { createResettablePGliteTestDb } from '@timeline/shared/test/pglite';
import { expect } from '@timeline/test-support';
import { afterAll, beforeAll, beforeEach, describe, it } from 'bun:test';
import { asc, ne } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';

import { type SuggestionDeps, suggestionDeps } from '#src/workers/suggestions/deps.js';
import { processSuggestionJob } from '#src/workers/suggestions.js';

const TEAM = '11111111-1111-4111-8111-111111111111';
const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const WEBHOOK = '99999999-9999-4999-8999-999999999999';
const MODEL = 'test-suggestion-model';

let store: Awaited<ReturnType<typeof createResettablePGliteTestDb>>;
let db: Db;
let prompts: string[];
let queued: { data: queue.SuggestionJobData; delayMs: number }[];
let draft: (prompt: string) => unknown;
let deps: SuggestionDeps;

beforeAll(async () => {
  store = await createResettablePGliteTestDb(async (pg) => {
    await pg.exec(`
      INSERT INTO teams (id,slug,name) VALUES ('${TEAM}','reports','Reports');
      INSERT INTO users (id,email,name) VALUES ('${USER}','owner@example.test','Owner');
      INSERT INTO team_members (team_id,user_id,role) VALUES ('${TEAM}','${USER}','owner');
    `);
  });
});
afterAll(() => store.close());

beforeEach(async () => {
  await store.reset();
  db = drizzle(store.pg) as unknown as Db;
  prompts = [];
  queued = [];
  draft = () => ({ bundles: [] });
  const chat = ((input: Parameters<typeof llm.chatStructured>[0]) => {
    prompts.push(input.prompt);
    return Promise.resolve().then(() => ({
      model: MODEL,
      object: input.schema.parse(draft(input.prompt)),
    }));
  }) as typeof llm.chatStructured;
  deps = suggestionDeps(db, {
    getEnv: () => ({ OPENROUTER_API_KEY: 'test' }) as never,
    models: { chat, modelId: MODEL },
    queue: {
      enqueue: (data, options) => {
        queued.push({ data, delayMs: options?.delayMs ?? 0 });
        return Promise.resolve({ enqueued: true, jobId: 'test' });
      },
    },
  });
});

const reportId = (index: number) => `bbbbbbbb-bbbb-4bbb-8bbb-${String(index).padStart(12, '0')}`;

/** Captures a report and runs the job capture queues for it. */
async function report(index: number, text: string, credential = 'key-1') {
  await db.insert(rawEvents).values({
    id: reportId(index),
    teamId: TEAM,
    source: 'ingest_webhook',
    contentText: text,
    occurredAt: new Date(Date.UTC(2026, 5, 1, 9, index)),
    visibility: 'team',
    sourceMetadata: {
      ingest_webhook_id: WEBHOOK,
      ingest_webhook_credential_id: credential,
      proposal_generation_enabled: true,
    },
  });
  await handOver(index);
}

const handOver = (index: number) =>
  processSuggestionJob(deps, { rawEventId: reportId(index), teamId: TEAM });

/** Lets every open window elapse, then runs the newest queued job of each review. */
async function runDueReviews() {
  await db.update(conversationReviews).set({ quietUntil: new Date(Date.now() - 1000) });
  const due = new Map(queued.map((job) => [JSON.stringify(job.data), job.data]));
  queued = [];
  for (const data of due.values()) await processSuggestionJob(deps, data);
}

const unreviewed = async () =>
  (await db.select().from(rawEvents).orderBy(asc(rawEvents.occurredAt)))
    .filter((row) => !(row.sourceMetadata as Record<string, unknown>).suggestion_model_version)
    .map((row) => row.id);

describe('agent report review', () => {
  it('reads a burst of reports from one credential in a single model call', async () => {
    await report(1, 'Finished webhook retries.');
    await report(2, 'Upgraded the staging cluster.');
    await report(3, 'Rotated the sandbox keys.');
    // Extraction hands each report over a second time.
    await handOver(1);
    expect(prompts).toHaveLength(0);

    await runDueReviews();

    expect(prompts).toHaveLength(1);
    for (const text of ['webhook retries', 'staging cluster', 'sandbox keys'])
      expect(prompts[0]).toContain(text);
    expect(await unreviewed()).toEqual([]);
    expect(queued).toEqual([]);

    await handOver(2);
    expect(queued).toEqual([]);
  });

  it('never mixes reports from different credentials', async () => {
    await report(1, 'Alpha agent finished retries.', 'key-a');
    await report(2, 'Beta agent upgraded staging.', 'key-b');
    await runDueReviews();

    expect(prompts).toHaveLength(2);
    expect(prompts.filter((p) => p.includes('Alpha') && p.includes('Beta'))).toEqual([]);
  });

  it('keeps the deadline of the first report while an agent keeps reporting', async () => {
    await report(1, 'First.');
    const [opened] = await db.select().from(conversationReviews);
    await report(2, 'Second.');
    const [later] = await db.select().from(conversationReviews);
    expect(later?.quietUntil.getTime()).toBe(opened?.quietUntil.getTime());
  });

  it('reviews only new reports in the next batch, including backdated ones', async () => {
    await report(5, 'Already reviewed work.');
    await runDueReviews();
    await report(1, 'Late report about older work.');
    await runDueReviews();

    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('Late report about older work.');
    expect(await unreviewed()).toEqual([]);
  });

  it('reviews every report of a burst larger than one page', async () => {
    for (let index = 1; index <= 30; index++) await report(index, `Report number ${index} done.`);
    await runDueReviews();
    expect(queued.map((job) => job.delayMs)).toEqual([0]);
    await runDueReviews();

    expect(prompts).toHaveLength(2);
    expect(await unreviewed()).toEqual([]);
    expect(queued).toEqual([]);
  });

  it('moves past a full page of reports that no longer need review', async () => {
    for (let index = 1; index <= 25; index++) await report(index, `Report number ${index} done.`);
    await db
      .update(rawEvents)
      .set({ visibility: 'private' })
      .where(ne(rawEvents.id, reportId(25)));
    while (queued.length) await runDueReviews();

    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('Report number 25 done.');
    expect(await unreviewed()).toEqual([]);
  });

  it('gives a report that arrives during a pass its own window', async () => {
    await report(1, 'First.');
    await report(2, 'Second.');
    let arrived: Promise<void> | undefined;
    draft = () => {
      arrived ??= report(3, 'Arrived mid-pass.');
      return { bundles: [] };
    };
    const isolated = deps.models.chat;
    deps.models.chat = async (input: Parameters<typeof isolated>[0]) => {
      const result = await isolated(input);
      await arrived;
      return result;
    };
    await runDueReviews();

    expect(await unreviewed()).toEqual([reportId(3)]);
    expect(queued.at(-1)?.delayMs).toBeGreaterThan(0);
    await runDueReviews();
    expect(prompts).toHaveLength(2);
    expect(await unreviewed()).toEqual([]);
  });

  it('cites the report behind each proposal', async () => {
    await report(1, 'Person needs to renew the TLS certificate by Friday.');
    await report(2, 'Cleaned up old branches.');
    draft = () => ({
      bundles: [
        {
          title: 'Renew the TLS certificate',
          confidence: 'high',
          items: [
            {
              operation: 'create',
              targetKind: 'task',
              title: 'Renew the TLS certificate',
              evidenceRawEventIds: [reportId(1)],
              proposedPayload: { type: 'task', canonicalName: 'Renew the TLS certificate' },
            },
          ],
        },
      ],
    });
    await runDueReviews();

    expect(await db.select().from(agentSuggestions)).toHaveLength(1);
    const evidence = await db.select().from(agentSuggestionEvidence);
    expect([...new Set(evidence.map((row) => row.rawEventId))]).toEqual([reportId(1)]);
  });

  it('sets aside one report that always fails and still reviews the others', async () => {
    for (let index = 1; index <= 4; index++)
      await report(index, index === 2 ? 'POISON' : `Report ${index} fine.`);
    draft = (prompt) => {
      if (prompt.includes('POISON')) throw new Error('model rejected input');
      return { bundles: [] };
    };
    for (let attempt = 0; attempt < 20 && queued.length; attempt++)
      await runDueReviews().catch(() => undefined);

    expect(queued).toEqual([]);
    expect(await unreviewed()).toEqual([reportId(2)]);
    const [poison] = (await db.select().from(rawEvents)).filter((row) => row.id === reportId(2));
    expect(poison?.sourceMetadata).toHaveProperty('suggestions_failed_at');
  });

  it('retries a failed batch later without waiting for another report', async () => {
    await report(1, 'First.');
    await report(2, 'Second.');
    draft = () => {
      throw new Error('provider unavailable');
    };
    await expect(runDueReviews()).rejects.toThrow('provider unavailable');
    expect(queued.at(-1)?.delayMs).toBeGreaterThan(0);

    draft = () => ({ bundles: [] });
    while (queued.length) await runDueReviews();
    expect(await unreviewed()).toEqual([]);
  });

  it('proposes nothing when the webhook is disabled while reports wait', async () => {
    await report(1, 'First.');
    await db.insert(ingestWebhooks).values({
      id: WEBHOOK,
      teamId: TEAM,
      name: 'Agent',
      disabledAt: new Date(),
      createdByUserId: USER,
    } as never);
    await runDueReviews();

    expect(prompts).toHaveLength(0);
    expect(await unreviewed()).toEqual([]);
  });
});
