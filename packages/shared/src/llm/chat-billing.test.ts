import { PGlite } from '@electric-sql/pglite';
import { billingUsageLedger, type Db } from '@timeline/db';
import { expect } from '@timeline/test-support';
import type { LanguageModel } from 'ai';
import { MockLanguageModelV3 } from 'ai/test';
import { afterEach, beforeEach, describe, it } from 'bun:test';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { z } from 'zod';

import { setModelCallEventSource } from '#src/billing/context.js';
import { runWorkerBilling } from '#src/billing/runtime.js';
import { resetEnvForTests } from '#src/env.js';
import { EXTRACTION_SYSTEM_PROMPT } from '#src/extract/prompt.js';
import { extractionResultSchema } from '#src/extract/schema.js';
import { chatStructured } from '#src/llm/chat.js';
import { embedMany } from '#src/llm/embed.js';
import { TIMELINE_MODELS } from '#src/llm/models.js';
import { type ModelCallRecord, observeModelCalls } from '#src/monitoring/model-call.js';
import { applyDbMigrations } from '#src/test/pglite.js';

type ProviderFetch = (
  ...args: Parameters<typeof globalThis.fetch>
) => ReturnType<typeof globalThis.fetch>;

const TEAM_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const USER_ID = '11111111-2222-4333-8444-555555555555';

const extractSchema = z.object({ bundles: z.array(z.string()) });
const classifySchema = z.object({ predictions: z.array(z.string()) });

function modelForStages(): { model: LanguageModel; calls: string[] } {
  const calls: string[] = [];
  const model = new MockLanguageModelV3({
    doGenerate: (({ prompt }: { prompt: unknown }) => {
      const encoded = JSON.stringify(prompt);
      calls.push(encoded);
      const text = encoded.includes('classify-stage')
        ? '{"predictions":["task"]}'
        : '{"bundles":["commitment"]}';
      return Promise.resolve({
        finishReason: { unified: 'stop', raw: undefined },
        usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        content: [{ type: 'text', text }],
        warnings: [],
      });
    }) as never,
  });
  return { model, calls };
}

describe('structured billing operation ids', () => {
  let pg: PGlite;
  let db: Db;

  beforeEach(async () => {
    pg = new PGlite();
    await applyDbMigrations(pg);
    await pg.exec(`
      INSERT INTO teams (id, slug, name)
      VALUES ('${TEAM_ID}', 'chat-billing', 'Chat Billing');
      INSERT INTO users (id, email)
      VALUES ('${USER_ID}', 'owner@example.test');
      INSERT INTO team_members (team_id, user_id, role)
      VALUES ('${TEAM_ID}', '${USER_ID}', 'owner');
    `);
    db = drizzle(pg) as unknown as Db;
  });

  afterEach(async () => {
    observeModelCalls(undefined);
    resetEnvForTests();
    await pg.close();
  });

  it('bills extraction and classification separately under one worker operation id', async () => {
    const { model, calls } = modelForStages();
    const call = <TSchema extends z.ZodType>(prompt: string, schema: TSchema) =>
      runWorkerBilling(
        db,
        TEAM_ID,
        'suggestions',
        () =>
          chatStructured(
            {
              stage: 'test.call',
              model: TIMELINE_MODELS.extraction.id,
              schema,
              prompt,
              instructions: prompt,
            },
            { model },
          ),
        { operationId: 'suggestions:job-shared' },
      );

    const extracted = await call('extract-stage', extractSchema);
    const classified = await call('classify-stage', classifySchema);
    const callsBeforeReplay = calls.length;
    const replayed = await call('extract-stage', extractSchema);

    expect(extracted.object).toEqual({ bundles: ['commitment'] });
    expect(classified.object).toEqual({ predictions: ['task'] });
    expect(replayed.object).toEqual(extracted.object);
    expect(calls.length).toBe(callsBeforeReplay);
    expect(calls.some((entry) => entry.includes('classify-stage'))).toBe(true);
    expect(calls.some((entry) => entry.includes('extract-stage'))).toBe(true);

    const operationIds = (
      await db
        .select({ operationId: billingUsageLedger.operationId })
        .from(billingUsageLedger)
        .where(eq(billingUsageLedger.teamId, TEAM_ID))
    ).map((row) => row.operationId);
    expect(operationIds).toHaveLength(2);
    expect(
      operationIds.every((operationId) =>
        operationId.startsWith('suggestions:job-shared:chat_structured:'),
      ),
    ).toBe(true);
    expect(new Set(operationIds).size).toBe(2);
  });

  it('reports each paid call once with its cause and counts but none of its content', async () => {
    const { model } = modelForStages();
    const records: ModelCallRecord[] = [];
    observeModelCalls((record) => {
      records.push(record);
      throw new Error('telemetry is down');
    });
    const run = () =>
      runWorkerBilling(
        db,
        TEAM_ID,
        'suggestions',
        () => {
          setModelCallEventSource({
            source: 'integration',
            sourceMetadata: { provider: 'github', title: 'Private title' },
          });
          return chatStructured(
            {
              stage: 'suggestion.draft',
              model: TIMELINE_MODELS.extraction.id,
              schema: extractSchema,
              prompt: 'extract-stage private prompt',
            },
            { model },
          );
        },
        { operationId: 'suggestions:observed' },
      );

    await expect(run()).resolves.toMatchObject({ object: { bundles: ['commitment'] } });
    // A replay returns the settled answer without calling the provider.
    await run();

    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      stage: 'suggestion.draft',
      eventSource: 'integration:github',
      ok: true,
    });
    expect(JSON.stringify(records)).not.toMatch(/private|commitment|aaaaaaaa/i);
  });

  it('records the caller stage and the fallback model that answered', async () => {
    process.env.AUTH_SECRET = 'a'.repeat(32);
    process.env.DATABASE_URL = 'postgres://x:y@localhost:5432/x';
    process.env.OPENROUTER_API_KEY = 'sk-test-key';
    process.env.OPENROUTER_BASE_URL = 'https://example.test/v1';
    resetEnvForTests();
    const fetchStub: ProviderFetch = (_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('expected request body');
      const { model } = z.object({ model: z.string() }).parse(JSON.parse(init.body));
      if (model === TIMELINE_MODELS.extraction.id) {
        return Promise.resolve(
          new Response(JSON.stringify({ error: { message: 'provider temporarily unavailable' } }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: 'chatcmpl-stage-fallback',
            object: 'chat.completion',
            created: 0,
            model,
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: '{"bundles":["commitment"]}' },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2, cost: 0.02 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    };

    await runWorkerBilling(
      db,
      TEAM_ID,
      'suggestions',
      () =>
        chatStructured(
          {
            stage: 'suggestion.draft',
            model: TIMELINE_MODELS.extraction.id,
            schema: extractSchema,
            prompt: 'extract-stage',
          },
          { fetch: fetchStub },
        ),
      { operationId: 'suggestions:stage-fallback' },
    );

    const [row] = await db
      .select({ model: billingUsageLedger.model, metadata: billingUsageLedger.metadata })
      .from(billingUsageLedger)
      .where(eq(billingUsageLedger.teamId, TEAM_ID));
    expect(row?.model).toBe(TIMELINE_MODELS.extraction.id);
    expect(row?.metadata).toMatchObject({
      stage: 'suggestion.draft',
      response_model: TIMELINE_MODELS.structuredFallback.id,
      openrouter_usd: 0.02,
    });
  });

  it('records the tokens of every attempt a call paid for', async () => {
    process.env.AUTH_SECRET = 'a'.repeat(32);
    process.env.DATABASE_URL = 'postgres://x:y@localhost:5432/x';
    process.env.OPENROUTER_API_KEY = 'sk-test-key';
    process.env.OPENROUTER_BASE_URL = 'https://example.test/v1';
    resetEnvForTests();
    let requests = 0;
    const fetchStub: ProviderFetch = () => {
      requests += 1;
      const cutOff = requests === 1;
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: `chatcmpl-tokens-${String(requests)}`,
            object: 'chat.completion',
            created: 0,
            model: TIMELINE_MODELS.extraction.id,
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: cutOff ? '{"bundles":["comm' : '{"bundles":["commitment"]}',
                },
                finish_reason: cutOff ? 'length' : 'stop',
              },
            ],
            usage: {
              prompt_tokens: 100,
              completion_tokens: cutOff ? 40 : 60,
              total_tokens: cutOff ? 140 : 160,
              prompt_tokens_details: { cached_tokens: cutOff ? 0 : 80 },
              completion_tokens_details: { reasoning_tokens: 30 },
              cost: 0.01,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    };

    await runWorkerBilling(
      db,
      TEAM_ID,
      'suggestions',
      () =>
        chatStructured(
          {
            stage: 'drive.judge',
            model: TIMELINE_MODELS.extraction.id,
            schema: extractSchema,
            prompt: 'extract-stage',
          },
          { fetch: fetchStub },
        ),
      { operationId: 'suggestions:tokens' },
    );

    const [row] = await db
      .select({ metadata: billingUsageLedger.metadata })
      .from(billingUsageLedger)
      .where(eq(billingUsageLedger.teamId, TEAM_ID));
    expect(row?.metadata).toMatchObject({
      openrouter_usd: 0.02,
      tokens: { input: 200, cached_input: 80, output: 100, reasoning: 60 },
    });
  });

  it('records the input tokens of an embedding batch', async () => {
    process.env.AUTH_SECRET = 'a'.repeat(32);
    process.env.DATABASE_URL = 'postgres://x:y@localhost:5432/x';
    process.env.OPENROUTER_API_KEY = 'sk-test-key';
    process.env.OPENROUTER_BASE_URL = 'https://example.test/v1';
    resetEnvForTests();
    const embedding = new Array<number>(TIMELINE_MODELS.embedding.embeddingDimensions).fill(0.01);
    const fetchStub: ProviderFetch = () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            data: [
              { embedding, index: 0 },
              { embedding, index: 1 },
            ],
            usage: { prompt_tokens: 50, total_tokens: 50, cost: 0.001 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

    await runWorkerBilling(
      db,
      TEAM_ID,
      'embed',
      () => embedMany({ texts: ['first', 'second'] }, { fetch: fetchStub }),
      { operationId: 'embed:tokens' },
    );

    const [row] = await db
      .select({ metadata: billingUsageLedger.metadata })
      .from(billingUsageLedger)
      .where(eq(billingUsageLedger.teamId, TEAM_ID));
    expect(row?.metadata).toMatchObject({ openrouter_usd: 0.001, tokens: { input: 50 } });
  });

  it('settles OpenRouter cost when json_object fallback JSON fails the schema', async () => {
    process.env.AUTH_SECRET = 'a'.repeat(32);
    process.env.DATABASE_URL = 'postgres://x:y@localhost:5432/x';
    process.env.OPENROUTER_API_KEY = 'sk-test-key';
    process.env.OPENROUTER_BASE_URL = 'https://example.test/v1';
    resetEnvForTests();
    const fetchStub: ProviderFetch = (_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('expected request body');
      const request = z
        .object({
          model: z.string(),
          response_format: z.object({ type: z.string() }),
        })
        .parse(JSON.parse(init.body));
      if (request.response_format.type === 'json_schema') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              error: { message: 'Provider rejected json_schema for this route' },
            }),
            { status: 400, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: `chatcmpl-schema-invalid-${request.model}`,
            object: 'chat.completion',
            created: 0,
            model: request.model,
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: JSON.stringify({ facts: [{ text: 42 }] }),
                },
                finish_reason: 'stop',
              },
            ],
            usage: {
              prompt_tokens: 1,
              completion_tokens: 1,
              total_tokens: 2,
              cost: request.model === TIMELINE_MODELS.extraction.id ? 0.03 : 0.04,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    };

    await expect(
      runWorkerBilling(
        db,
        TEAM_ID,
        'suggestions',
        () =>
          chatStructured(
            {
              stage: 'test.call',
              model: TIMELINE_MODELS.extraction.id,
              schema: extractionResultSchema,
              prompt: 'Extract facts from: Heading out for lunch.',
              instructions: EXTRACTION_SYSTEM_PROMPT,
            },
            { fetch: fetchStub },
          ),
        { operationId: 'suggestions:schema-invalid-fallback' },
      ),
    ).rejects.toThrow('llm.chatStructured failed');

    const ledger = await db
      .select()
      .from(billingUsageLedger)
      .where(eq(billingUsageLedger.teamId, TEAM_ID));
    const attempt = ledger.find((row) => row.operationId.includes(':failed:'));
    expect(attempt?.customerChargeCents).toBeGreaterThan(0);
    expect(attempt?.metadata).toMatchObject({ openrouter_usd: 0.07 });
  });
});
