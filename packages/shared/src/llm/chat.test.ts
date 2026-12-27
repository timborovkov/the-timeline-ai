import { expect, vi } from '@timeline/test-support';
import { tool, type LanguageModel, type StreamTextOnErrorCallback } from 'ai';
import { MockLanguageModelV3 } from 'ai/test';
import { afterEach, beforeEach, describe, it } from 'bun:test';
import { z } from 'zod';

import { openRouterUsdCostFromFinishEvent } from '#src/billing/openrouter-usage.js';
import { resetEnvForTests } from '#src/env.js';
import { normalizeExtractionModelOutput } from '#src/extract/model-output.js';
import { EXTRACTION_SYSTEM_PROMPT } from '#src/extract/prompt.js';
import { extractionResultSchema } from '#src/extract/schema.js';
import {
  STRUCTURED_LENGTH_RETRY_MAX_OUTPUT_TOKENS,
  DEFAULT_STRUCTURED_MAX_OUTPUT_TOKENS,
  chatStructured,
  streamChat,
} from '#src/llm/chat.js';
import { TIMELINE_MODELS } from '#src/llm/models.js';
import { normalizeMeetingSummaryOutput } from '#src/meetings/model-output.js';
import { normalizeTaskCategoryModelJson } from '#src/task-categories/model-output.js';

type ProviderFetch = (
  ...args: Parameters<typeof globalThis.fetch>
) => ReturnType<typeof globalThis.fetch>;

const aiSdkGlobal = globalThis as typeof globalThis & {
  AI_SDK_LOG_WARNINGS?: boolean;
};

aiSdkGlobal.AI_SDK_LOG_WARNINGS = false;

const ENV_BACKUP = { ...process.env };
const liveOpenRouterIt =
  ENV_BACKUP.OPENROUTER_API_KEY && ENV_BACKUP.OPENROUTER_LIVE_TESTS === '1' ? it : it.skip;
const openRouterRequestSchema = z.object({
  model: z.unknown(),
  max_completion_tokens: z.number().optional(),
  max_tokens: z.number().optional(),
  messages: z.array(z.object({ role: z.unknown(), content: z.unknown() })),
  provider: z
    .object({
      require_parameters: z.unknown(),
      data_collection: z.literal('deny'),
      zdr: z.literal(true),
    })
    .optional(),
  response_format: z.object({
    type: z.unknown(),
    json_schema: z.object({
      strict: z.unknown(),
      schema: z.object({
        properties: z.object({
          facts: z.object({
            items: z.object({
              required: z.unknown(),
              properties: z.record(z.string(), z.unknown()),
            }),
          }),
        }),
      }),
    }),
  }),
});

function makeMockModel(text: string): LanguageModel {
  // The MockLanguageModelV3 constructor accepts any partial of the
  // LanguageModelV3 interface; `as never` shape-shifts past the strict
  // `{ unified, raw }` finishReason typing the SDK now enforces.
  return new MockLanguageModelV3({
    doGenerate: (() =>
      Promise.resolve({
        finishReason: { unified: 'stop', raw: undefined },
        usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        content: [{ type: 'text', text }],
        warnings: [],
      })) as never,
  });
}

beforeEach(() => {
  process.env = {
    ...ENV_BACKUP,
    AUTH_SECRET: 'a'.repeat(32),
    DATABASE_URL: 'postgres://x:y@localhost:5432/x',
    OPENROUTER_API_KEY: 'sk-test-key',
    OPENROUTER_BASE_URL: 'https://example.test/v1',
  };
  resetEnvForTests();
});

afterEach(() => {
  process.env = { ...ENV_BACKUP };
  resetEnvForTests();
});

describe('chatStructured', () => {
  it('caps structured maxOutputTokens so OpenRouter credit reservation stays affordable', () => {
    // Do not raise the default toward the model max completion size; OpenRouter
    // reserves credits against max_tokens and 32k caused production 402s.
    expect(DEFAULT_STRUCTURED_MAX_OUTPUT_TOKENS).toBe(8_000);
  });

  it('allows per-call maxOutputTokens overrides for bulk structured callers', async () => {
    const requests: unknown[] = [];
    const fetchStub: ProviderFetch = (_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('expected request body');
      requests.push(JSON.parse(init.body));
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: 'chatcmpl-test-max-output-override',
            object: 'chat.completion',
            created: 0,
            model: TIMELINE_MODELS.extraction.id,
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: JSON.stringify({ ok: true }) },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    };

    await chatStructured(
      {
        stage: 'test.call',
        model: TIMELINE_MODELS.extraction.id,
        schema: z.object({ ok: z.boolean() }),
        prompt: 'bulk',
        maxOutputTokens: 12_000,
        reasoningEffort: 'low',
      },
      { fetch: fetchStub },
    );

    const body = z
      .object({
        max_completion_tokens: z.number().optional(),
        max_tokens: z.number().optional(),
      })
      .parse(requests[0]);
    expect(body.max_completion_tokens ?? body.max_tokens).toBe(12_000);
    expect(requests[0]).toMatchObject({ reasoning: { effort: 'low' } });
  });

  it('retries length-truncated structured JSON with a larger completion budget', async () => {
    // Production extract/object-cleanup failures returned HTTP 200 with
    // finish_reason=length and truncated JSON. Retrying json_object at the
    // same cap cannot recover; a larger completion budget can.
    const requests: unknown[] = [];
    const truncatedFacts =
      '{\n  "facts": [\n    {\n      "statement": "Alex opened a draft pull request.",\n      "confidence": 0.95,\n      "mentions": [\n        {"name": "Alex", "type": "person", "role": "subject"}\n      ]\n    },\n    {\n      "statement": "Alex mad';
    const fetchStub: ProviderFetch = (_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('expected request body');
      const parsed: unknown = JSON.parse(init.body);
      requests.push(parsed);
      const request = z
        .object({
          max_completion_tokens: z.number().optional(),
          max_tokens: z.number().optional(),
        })
        .parse(parsed);
      const maxOutputTokens = request.max_completion_tokens ?? request.max_tokens ?? 0;
      if (maxOutputTokens <= DEFAULT_STRUCTURED_MAX_OUTPUT_TOKENS) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              id: 'chatcmpl-truncated-json',
              object: 'chat.completion',
              created: 0,
              model: TIMELINE_MODELS.extraction.id,
              choices: [
                {
                  index: 0,
                  message: { role: 'assistant', content: truncatedFacts },
                  finish_reason: 'length',
                },
              ],
              usage: {
                prompt_tokens: 12,
                completion_tokens: DEFAULT_STRUCTURED_MAX_OUTPUT_TOKENS,
                total_tokens: 12 + DEFAULT_STRUCTURED_MAX_OUTPUT_TOKENS,
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: 'chatcmpl-complete-json',
            object: 'chat.completion',
            created: 0,
            model: TIMELINE_MODELS.extraction.id,
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    facts: [
                      {
                        statement: 'Alex opened a draft pull request.',
                        confidence: 0.95,
                        mentions: [{ name: 'Alex', type: 'person', role: 'subject' }],
                      },
                    ],
                  }),
                },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 12, completion_tokens: 40, total_tokens: 52 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    };

    const result = await chatStructured(
      {
        stage: 'extract.facts',
        model: TIMELINE_MODELS.extraction.id,
        schema: extractionResultSchema,
        normalizeOutput: normalizeExtractionModelOutput,
        prompt: 'Extract facts from: Alex opened a draft pull request.',
        instructions: EXTRACTION_SYSTEM_PROMPT,
      },
      { fetch: fetchStub },
    );

    expect(result.object.facts[0]).toMatchObject({
      statement: 'Alex opened a draft pull request.',
    });
    expect(result.model).toBe(TIMELINE_MODELS.extraction.id);
    const budgets = requests.map((request) => {
      const body = z
        .object({
          max_completion_tokens: z.number().optional(),
          max_tokens: z.number().optional(),
        })
        .parse(request);
      return body.max_completion_tokens ?? body.max_tokens;
    });
    expect(budgets[0]).toBe(DEFAULT_STRUCTURED_MAX_OUTPUT_TOKENS);
    expect(budgets.some((budget) => (budget ?? 0) > DEFAULT_STRUCTURED_MAX_OUTPUT_TOKENS)).toBe(
      true,
    );
  });

  it('retries empty length-limited structured responses instead of treating them as model refusal', async () => {
    const requests: unknown[] = [];
    const fetchStub: ProviderFetch = (_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('expected request body');
      const parsed: unknown = JSON.parse(init.body);
      requests.push(parsed);
      const request = z
        .object({
          max_completion_tokens: z.number().optional(),
          max_tokens: z.number().optional(),
        })
        .parse(parsed);
      const maxOutputTokens = request.max_completion_tokens ?? request.max_tokens ?? 0;
      if (maxOutputTokens <= DEFAULT_STRUCTURED_MAX_OUTPUT_TOKENS) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              id: 'chatcmpl-empty-length',
              object: 'chat.completion',
              created: 0,
              model: TIMELINE_MODELS.extraction.id,
              choices: [
                {
                  index: 0,
                  message: { role: 'assistant', content: '' },
                  finish_reason: 'length',
                },
              ],
              usage: {
                prompt_tokens: 8,
                completion_tokens: DEFAULT_STRUCTURED_MAX_OUTPUT_TOKENS,
                total_tokens: 8 + DEFAULT_STRUCTURED_MAX_OUTPUT_TOKENS,
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: 'chatcmpl-empty-length-recovery',
            object: 'chat.completion',
            created: 0,
            model: TIMELINE_MODELS.extraction.id,
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: JSON.stringify({ facts: [] }) },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    };

    const result = await chatStructured(
      {
        stage: 'extract.facts',
        model: TIMELINE_MODELS.extraction.id,
        schema: extractionResultSchema,
        normalizeOutput: normalizeExtractionModelOutput,
        prompt: 'Extract facts from: Heading out for lunch.',
        instructions: EXTRACTION_SYSTEM_PROMPT,
      },
      { fetch: fetchStub },
    );

    expect(result.object).toEqual({ facts: [] });
    expect(requests.length).toBeGreaterThan(1);
  });

  it('moves to the fallback model when an answer is still cut off at the larger budget', async () => {
    const requests: { model: string; budget: number | undefined }[] = [];
    const fetchStub: ProviderFetch = (_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('expected request body');
      const body = z
        .object({
          model: z.string(),
          max_completion_tokens: z.number().optional(),
          max_tokens: z.number().optional(),
        })
        .parse(JSON.parse(init.body));
      requests.push({ model: body.model, budget: body.max_completion_tokens ?? body.max_tokens });
      const recovered = body.model === TIMELINE_MODELS.structuredFallback.id;
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: 'chatcmpl-runaway',
            object: 'chat.completion',
            created: 0,
            model: body.model,
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: recovered ? '{"facts":[]}' : '{"facts":[{"statement":"Alex mad',
                },
                finish_reason: recovered ? 'stop' : 'length',
              },
            ],
            usage: { prompt_tokens: 4, completion_tokens: 8, total_tokens: 12 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    };

    const result = await chatStructured(
      {
        stage: 'extract.facts',
        model: TIMELINE_MODELS.extraction.id,
        schema: extractionResultSchema,
        normalizeOutput: normalizeExtractionModelOutput,
        prompt: 'Extract facts from: Alex made a plan.',
      },
      { fetch: fetchStub },
    );

    expect(result.model).toBe(TIMELINE_MODELS.structuredFallback.id);
    expect(requests).toEqual([
      { model: TIMELINE_MODELS.extraction.id, budget: DEFAULT_STRUCTURED_MAX_OUTPUT_TOKENS },
      { model: TIMELINE_MODELS.extraction.id, budget: STRUCTURED_LENGTH_RETRY_MAX_OUTPUT_TOKENS },
      {
        model: TIMELINE_MODELS.structuredFallback.id,
        budget: STRUCTURED_LENGTH_RETRY_MAX_OUTPUT_TOKENS,
      },
    ]);
  });

  it('keeps a schema-valid structured object even when the provider reports finish_reason length', async () => {
    const requests: unknown[] = [];
    const fetchStub: ProviderFetch = (_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('expected request body');
      requests.push(JSON.parse(init.body));
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: 'chatcmpl-valid-length',
            object: 'chat.completion',
            created: 0,
            model: TIMELINE_MODELS.extraction.id,
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: JSON.stringify({ facts: [] }) },
                finish_reason: 'length',
              },
            ],
            usage: { prompt_tokens: 4, completion_tokens: 8, total_tokens: 12 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    };

    const result = await chatStructured(
      {
        stage: 'extract.facts',
        model: TIMELINE_MODELS.extraction.id,
        schema: extractionResultSchema,
        normalizeOutput: normalizeExtractionModelOutput,
        prompt: 'Extract facts from: Heading out for lunch.',
        instructions: EXTRACTION_SYSTEM_PROMPT,
      },
      { fetch: fetchStub },
    );

    expect(result.object).toEqual({ facts: [] });
    expect(requests).toHaveLength(1);
  });

  it('returns the parsed object and the resolved model id', async () => {
    const result = await chatStructured(
      {
        stage: 'test.call',
        model: TIMELINE_MODELS.extraction.id,
        schema: z.object({ name: z.string(), type: z.string() }),
        prompt: 'extract',
      },
      { model: makeMockModel('{"name":"Apple","type":"company"}') },
    );
    expect(result.object).toEqual({ name: 'Apple', type: 'company' });
    expect(result.model).toBe(TIMELINE_MODELS.extraction.id);
    expect(JSON.parse(JSON.stringify(result))).toEqual({
      object: { name: 'Apple', type: 'company' },
      model: TIMELINE_MODELS.extraction.id,
    });
  });

  it('drops NUL characters the model emits so callers can store the object', async () => {
    const result = await chatStructured(
      {
        schema: z.object({ headline: z.string(), tags: z.array(z.string()) }),
        prompt: 'summarize',
        stage: 'test.call',
        model: TIMELINE_MODELS.extraction.id,
      },
      { model: makeMockModel('{"headline":"Shipped\\u0000 release","tags":["a\\u0000b"]}') },
    );
    expect(result.object).toEqual({ headline: 'Shipped release', tags: ['ab'] });
  });

  it('passes abortSignal through to provider fetches', async () => {
    const controller = new AbortController();
    const seenSignals: unknown[] = [];
    const fetchStub: ProviderFetch = (_url, init) => {
      seenSignals.push(init?.signal);
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: 'chatcmpl-test-abort-signal',
            object: 'chat.completion',
            created: 0,
            model: TIMELINE_MODELS.extraction.id,
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: JSON.stringify({ ok: true }) },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    };

    const result = await chatStructured(
      {
        stage: 'test.call',
        model: TIMELINE_MODELS.extraction.id,
        schema: z.object({ ok: z.boolean() }),
        prompt: 'p',
        abortSignal: controller.signal,
      },
      { fetch: fetchStub },
    );

    expect(result.object).toEqual({ ok: true });
    expect(seenSignals).toEqual([controller.signal]);
  });

  it('repairs known legacy extraction field aliases', async () => {
    const result = await chatStructured(
      {
        stage: 'test.call',
        model: TIMELINE_MODELS.extraction.id,
        schema: extractionResultSchema,
        normalizeOutput: normalizeExtractionModelOutput,
        prompt: 'Extract facts from: The CedarAI team has a meeting scheduled for Monday.',
        instructions: EXTRACTION_SYSTEM_PROMPT,
      },
      {
        model: makeMockModel(
          JSON.stringify({
            facts: [
              {
                text: 'The CedarAI team has a meeting scheduled for Monday.',
                confidence: 0.7,
                entities: [
                  { name: 'CedarAI', type: 'project', role: 'subject' },
                  { name: 'Monday meeting', type: 'topic', role: 'topic' },
                ],
              },
            ],
          }),
        ),
      },
    );

    expect(result.object.facts[0]).toEqual({
      statement: 'The CedarAI team has a meeting scheduled for Monday.',
      confidence: 0.7,
      mentions: [
        { name: 'CedarAI', type: 'project', role: 'subject' },
        { name: 'Monday meeting', type: 'topic', role: 'topic' },
      ],
    });
  });

  it('repairs bare extraction fact arrays returned by the model', async () => {
    const result = await chatStructured(
      {
        stage: 'test.call',
        model: TIMELINE_MODELS.extraction.id,
        schema: extractionResultSchema,
        normalizeOutput: normalizeExtractionModelOutput,
        prompt: 'Extract facts from: Cameron Vale shared a Google Drive folder for Remy.',
        instructions: EXTRACTION_SYSTEM_PROMPT,
      },
      {
        model: makeMockModel(
          JSON.stringify([
            {
              statement:
                'Cameron Vale shared a Google Drive folder link containing zip files and an HTML version for Remy.',
              confidence: 1,
              mentions: [
                {
                  name: 'Cameron Vale',
                  type: 'person',
                  role: 'subject',
                  aliases: ['@cameronvale'],
                },
                { name: 'Remy', type: 'person', role: 'object', aliases: [] },
                { name: 'Google Drive', type: 'company', role: 'object', aliases: [] },
              ],
            },
          ]),
        ),
      },
    );

    expect(result.object.facts).toHaveLength(1);
    expect(result.object.facts[0]).toMatchObject({
      statement:
        'Cameron Vale shared a Google Drive folder link containing zip files and an HTML version for Remy.',
      mentions: [
        { name: 'Cameron Vale', type: 'person', role: 'subject' },
        { name: 'Remy', type: 'person', role: 'object' },
        { name: 'Google Drive', type: 'company', role: 'object' },
      ],
    });
  });

  it('repairs camelCase actionItems in structured meeting summaries', async () => {
    const result = await chatStructured(
      {
        stage: 'test.call',
        model: TIMELINE_MODELS.extraction.id,
        schema: z.object({
          summary: z.string(),
          action_items: z.array(
            z.object({ text: z.string(), owner: z.string().nullable().optional() }),
          ),
        }),
        prompt: 'Summarize the meeting.',
        normalizeOutput: normalizeMeetingSummaryOutput,
      },
      {
        model: makeMockModel(
          JSON.stringify({
            summary: 'The team discussed launch readiness.',
            actionItems: [{ text: 'Send the launch checklist.', owner: 'Cameron' }],
          }),
        ),
      },
    );

    expect(result.object).toEqual({
      summary: 'The team discussed launch readiness.',
      action_items: [{ text: 'Send the launch checklist.', owner: 'Cameron' }],
    });
  });

  it('requests OpenRouter json_schema structured output for extraction', async () => {
    const requests: unknown[] = [];
    const requestHeaders: Headers[] = [];
    const fetchStub: ProviderFetch = (_url, init) => {
      requestHeaders.push(new Headers(init?.headers));
      if (typeof init?.body === 'string') {
        const parsed: unknown = JSON.parse(init.body);
        requests.push(parsed);
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: 'chatcmpl-test',
            object: 'chat.completion',
            created: 0,
            model: TIMELINE_MODELS.extraction.id,
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    facts: [
                      {
                        statement: 'Cameron Vale shared a Google Drive folder for CedarAI.',
                        confidence: 1,
                        mentions: [
                          {
                            name: 'Cameron Vale',
                            type: 'person',
                            role: 'subject',
                            aliases: ['cameronvale'],
                          },
                        ],
                      },
                    ],
                  }),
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

    const result = await chatStructured(
      {
        stage: 'test.call',
        model: TIMELINE_MODELS.extraction.id,
        schema: extractionResultSchema,
        normalizeOutput: normalizeExtractionModelOutput,
        prompt: 'Extract facts from: Cameron Vale shared a Google Drive folder for CedarAI.',
        instructions: EXTRACTION_SYSTEM_PROMPT,
      },
      { fetch: fetchStub },
    );

    expect(result.model).toBe(TIMELINE_MODELS.extraction.id);
    expect(result.object.facts[0]).toMatchObject({
      statement: 'Cameron Vale shared a Google Drive folder for CedarAI.',
      mentions: [{ name: 'Cameron Vale', type: 'person', role: 'subject' }],
    });
    expect(requests).toHaveLength(1);
    expect(requestHeaders[0]?.get('X-OpenRouter-Cache')).toBe('false');
    const body = openRouterRequestSchema.parse(requests[0]);
    expect(body.model).toBe(TIMELINE_MODELS.extraction.id);
    expect(
      body.messages.some((message) => String(message.content).toLowerCase().includes('json')),
    ).toBe(true);
    expect(body.response_format.type).toBe('json_schema');
    expect(body.max_completion_tokens ?? body.max_tokens).toBe(
      DEFAULT_STRUCTURED_MAX_OUTPUT_TOKENS,
    );
    expect(body.provider?.require_parameters).toBe(true);
    expect(body.provider).toMatchObject({ data_collection: 'deny', zdr: true });
    expect(body.response_format.json_schema.strict).toBe(true);
    const factSchema = body.response_format.json_schema.schema.properties.facts.items;
    expect(factSchema.required).toEqual(
      expect.arrayContaining(['statement', 'confidence', 'mentions']),
    );
    expect(factSchema.properties).toHaveProperty('statement');
    expect(factSchema.properties).toHaveProperty('mentions');
  });

  it('normalizes wrapped task-category JSON before accepting the object', async () => {
    const fetchStub: ProviderFetch = () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            id: 'chatcmpl-task-category-repair',
            object: 'chat.completion',
            created: 0,
            model: TIMELINE_MODELS.taskCategorization.id,
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content:
                    '```json\n{"reasoning":"customer work","result":{"predictions":[{"key":"0:0","category":"Customer Success","confidence":"0.91"}]}}\n```',
                },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

    const result = await chatStructured(
      {
        stage: 'test.call',
        schema: z.object({
          predictions: z.array(
            z.object({
              key: z.string(),
              category: z.literal('customer_success'),
              confidence: z.number(),
            }),
          ),
        }),
        prompt: 'Classify the task.',
        normalizeOutput: normalizeTaskCategoryModelJson,
        instructions: 'Return schema-valid JSON.',
        model: TIMELINE_MODELS.taskCategorization.id,
      },
      { fetch: fetchStub },
    );

    expect(result.object).toEqual({
      predictions: [{ key: '0:0', category: 'customer_success', confidence: 0.91 }],
    });
  });

  it('keeps one-off jobs of a stage on one host so they reuse its prompt cache', async () => {
    const sessionIds: unknown[] = [];
    const fetchStub: ProviderFetch = (_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('expected request body');
      const body: unknown = JSON.parse(init.body);
      sessionIds.push(z.object({ session_id: z.string().max(256) }).parse(body).session_id);
      return Promise.resolve(
        Response.json({
          id: 'chatcmpl-test-session',
          object: 'chat.completion',
          created: 0,
          model: TIMELINE_MODELS.extraction.id,
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: JSON.stringify({ ok: true }) },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
      );
    };
    const run = (stage: 'test.call' | 'test.other', prompt: string) =>
      chatStructured(
        {
          stage,
          model: TIMELINE_MODELS.extraction.id,
          schema: z.object({ ok: z.boolean() }),
          prompt,
        },
        { fetch: fetchStub },
      );

    await run('test.call', 'First event');
    await run('test.call', 'Second event');
    await run('test.other', 'First event');

    expect(sessionIds).toHaveLength(3);
    expect(sessionIds[1]).toBe(sessionIds[0]);
    expect(sessionIds[2]).not.toBe(sessionIds[0]);
  });

  it('falls back to json_object mode when OpenRouter rejects strict json_schema', async () => {
    const requests: unknown[] = [];
    const fetchStub: ProviderFetch = (_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('expected request body');
      const parsed: unknown = JSON.parse(init.body);
      requests.push(parsed);
      if (requests.length === 1) {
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
            id: 'chatcmpl-test-fallback',
            object: 'chat.completion',
            created: 0,
            model: TIMELINE_MODELS.extraction.id,
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    facts: [
                      {
                        statement: 'Acme is evaluating Timeline for Q4.',
                        confidence: 0.92,
                        mentions: [{ name: 'Acme', type: 'company', role: 'subject' }],
                      },
                    ],
                  }),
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

    const result = await chatStructured(
      {
        stage: 'test.call',
        model: TIMELINE_MODELS.extraction.id,
        schema: extractionResultSchema,
        normalizeOutput: normalizeExtractionModelOutput,
        prompt: 'Extract facts from: Acme is evaluating Timeline for Q4.',
        instructions: EXTRACTION_SYSTEM_PROMPT,
      },
      { fetch: fetchStub },
    );

    expect(result.object.facts[0]).toMatchObject({
      statement: 'Acme is evaluating Timeline for Q4.',
      mentions: [{ name: 'Acme', type: 'company', role: 'subject' }],
    });
    expect(requests).toHaveLength(2);
    const primary = openRouterRequestSchema.parse(requests[0]);
    expect(primary.response_format.type).toBe('json_schema');
    expect(primary.provider?.require_parameters).toBe(true);
    const fallback = z
      .object({
        messages: z.array(z.object({ role: z.unknown(), content: z.unknown() })),
        provider: z
          .object({
            require_parameters: z.unknown(),
            data_collection: z.literal('deny'),
            zdr: z.literal(true),
          })
          .optional(),
        max_completion_tokens: z.number().optional(),
        max_tokens: z.number().optional(),
        response_format: z.object({ type: z.unknown() }),
      })
      .parse(requests[1]);
    expect(fallback.response_format.type).toBe('json_object');
    expect(fallback.max_completion_tokens ?? fallback.max_tokens).toBe(
      DEFAULT_STRUCTURED_MAX_OUTPUT_TOKENS,
    );
    expect(fallback.provider?.require_parameters).toBe(true);
    expect(fallback.provider).toMatchObject({ data_collection: 'deny', zdr: true });
    expect(
      fallback.messages.some((message) =>
        String(message.content).includes('Return only a JSON object matching this JSON Schema'),
      ),
    ).toBe(true);
  });

  it('falls back to json_object mode when structured generation returns no object', async () => {
    const requests: unknown[] = [];
    const fetchStub: ProviderFetch = (_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('expected request body');
      const parsed: unknown = JSON.parse(init.body);
      requests.push(parsed);
      if (requests.length === 1) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              id: 'chatcmpl-no-object',
              object: 'chat.completion',
              created: 0,
              model: TIMELINE_MODELS.extraction.id,
              choices: [
                {
                  index: 0,
                  message: { role: 'assistant', content: 'I cannot produce structured JSON.' },
                  finish_reason: 'stop',
                },
              ],
              usage: {
                prompt_tokens: 1,
                completion_tokens: 1,
                total_tokens: 2,
                cost: 0.04,
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: 'chatcmpl-json-object-recovery',
            object: 'chat.completion',
            created: 0,
            model: TIMELINE_MODELS.extraction.id,
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: JSON.stringify({ facts: [] }) },
                finish_reason: 'stop',
              },
            ],
            usage: {
              prompt_tokens: 1,
              completion_tokens: 1,
              total_tokens: 2,
              cost: 0.02,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    };

    const result = await chatStructured(
      {
        stage: 'test.call',
        model: TIMELINE_MODELS.extraction.id,
        schema: extractionResultSchema,
        normalizeOutput: normalizeExtractionModelOutput,
        prompt: 'Extract facts from: Heading out for lunch.',
        instructions: EXTRACTION_SYSTEM_PROMPT,
      },
      { fetch: fetchStub },
    );

    expect(result).toMatchObject({
      object: { facts: [] },
      model: TIMELINE_MODELS.extraction.id,
    });
    expect(result.openRouterUsd).toBeCloseTo(0.06);
    expect(requests).toHaveLength(2);
    const summaries = requests.map((request) =>
      z
        .object({
          model: z.string(),
          response_format: z.object({ type: z.string() }),
        })
        .parse(request),
    );
    expect(summaries).toEqual([
      { model: TIMELINE_MODELS.extraction.id, response_format: { type: 'json_schema' } },
      { model: TIMELINE_MODELS.extraction.id, response_format: { type: 'json_object' } },
    ]);
  });

  it('drops NUL characters from json_object fallback output before validating it', async () => {
    let calls = 0;
    const completion = (content: string) =>
      new Response(
        JSON.stringify({
          id: `chatcmpl-${calls}`,
          object: 'chat.completion',
          created: 0,
          model: TIMELINE_MODELS.extraction.id,
          choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    const fetchStub: ProviderFetch = () => {
      calls += 1;
      return Promise.resolve(
        calls === 1
          ? completion('I cannot produce structured JSON.')
          : completion(JSON.stringify({ headline: 'Shipped\u0000 release' })),
      );
    };

    const result = await chatStructured(
      {
        schema: z.object({ headline: z.string() }),
        prompt: 'summarize',
        stage: 'test.call',
        model: TIMELINE_MODELS.extraction.id,
      },
      { fetch: fetchStub },
    );

    expect(calls).toBe(2);
    expect(result.object).toEqual({ headline: 'Shipped release' });
  });

  it('does not retry with a fallback model for auth failures', async () => {
    const requests: unknown[] = [];
    const fetchStub: ProviderFetch = (_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('expected request body');
      requests.push(JSON.parse(init.body));
      return Promise.resolve(
        new Response(JSON.stringify({ error: { message: 'invalid api key' } }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    };

    await expect(
      chatStructured(
        {
          stage: 'test.call',
          model: TIMELINE_MODELS.extraction.id,
          schema: extractionResultSchema,
          normalizeOutput: normalizeExtractionModelOutput,
          prompt: 'Extract facts from: Acme is evaluating Timeline for Q4.',
          instructions: EXTRACTION_SYSTEM_PROMPT,
        },
        { fetch: fetchStub },
      ),
    ).rejects.toThrow('llm.chatStructured failed');

    expect(requests).toHaveLength(1);
    const primary = openRouterRequestSchema.parse(requests[0]);
    expect(primary.response_format.type).toBe('json_schema');
  });

  it('retries retryable provider failures on the structured fallback model', async () => {
    const requests: unknown[] = [];
    const fetchStub: ProviderFetch = (_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('expected request body');
      const parsed: unknown = JSON.parse(init.body);
      requests.push(parsed);
      const model = z.object({ model: z.string() }).parse(parsed).model;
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
            id: 'chatcmpl-test-fallback-model',
            object: 'chat.completion',
            created: 0,
            model: TIMELINE_MODELS.structuredFallback.id,
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    facts: [
                      {
                        statement: 'Acme is evaluating Timeline for Q4.',
                        confidence: 0.92,
                        mentions: [{ name: 'Acme', type: 'company', role: 'subject' }],
                      },
                    ],
                  }),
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

    const result = await chatStructured(
      {
        stage: 'test.call',
        model: TIMELINE_MODELS.extraction.id,
        schema: extractionResultSchema,
        normalizeOutput: normalizeExtractionModelOutput,
        prompt: 'Extract facts from: Acme is evaluating Timeline for Q4.',
        instructions: EXTRACTION_SYSTEM_PROMPT,
      },
      { fetch: fetchStub },
    );

    expect(result.model).toBe(TIMELINE_MODELS.structuredFallback.id);
    expect(openRouterRequestSchema.parse(requests[0]).model).toBe(TIMELINE_MODELS.extraction.id);
    expect(requests.map((request) => openRouterRequestSchema.parse(request).model)).toContain(
      TIMELINE_MODELS.structuredFallback.id,
    );
    expect(result.object.facts[0]).toMatchObject({
      statement: 'Acme is evaluating Timeline for Q4.',
      mentions: [{ name: 'Acme', type: 'company', role: 'subject' }],
    });
  });

  it('retries request timeouts on the structured fallback model', async () => {
    const requests: unknown[] = [];
    const fetchStub: ProviderFetch = (_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('expected request body');
      const parsed: unknown = JSON.parse(init.body);
      requests.push(parsed);
      const model = z.object({ model: z.string() }).parse(parsed).model;
      if (model === TIMELINE_MODELS.extraction.id) {
        return Promise.resolve(
          new Response(JSON.stringify({ error: { message: 'provider request timeout' } }), {
            status: 408,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: 'chatcmpl-test-timeout-fallback',
            object: 'chat.completion',
            created: 0,
            model: TIMELINE_MODELS.structuredFallback.id,
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: JSON.stringify({ facts: [] }) },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    };

    const result = await chatStructured(
      {
        stage: 'test.call',
        model: TIMELINE_MODELS.extraction.id,
        schema: extractionResultSchema,
        normalizeOutput: normalizeExtractionModelOutput,
        prompt: 'Extract facts from: Heading out for lunch.',
        instructions: EXTRACTION_SYSTEM_PROMPT,
      },
      { fetch: fetchStub },
    );

    expect(result.model).toBe(TIMELINE_MODELS.structuredFallback.id);
    expect(requests.map((request) => openRouterRequestSchema.parse(request).model)).toEqual([
      TIMELINE_MODELS.extraction.id,
      TIMELINE_MODELS.structuredFallback.id,
    ]);
  });

  it('gives the fallback model its own time slice when the first attempt hangs', async () => {
    const requests: string[] = [];
    const fetchStub: ProviderFetch = (_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('expected request body');
      const model = z.object({ model: z.string() }).parse(JSON.parse(init.body)).model;
      requests.push(model);
      if (model === TIMELINE_MODELS.extraction.id) {
        // Hang until this attempt's own slice aborts it.
        return new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            const reason: unknown = init.signal?.reason;
            reject(reason instanceof Error ? reason : new Error('aborted'));
          });
        });
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: 'chatcmpl-test-slice-fallback',
            object: 'chat.completion',
            created: 0,
            model: TIMELINE_MODELS.structuredFallback.id,
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: JSON.stringify({ facts: [] }) },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    };

    const result = await chatStructured(
      {
        stage: 'test.call',
        model: TIMELINE_MODELS.extraction.id,
        schema: extractionResultSchema,
        normalizeOutput: normalizeExtractionModelOutput,
        prompt: 'Extract facts from: Heading out for lunch.',
        instructions: EXTRACTION_SYSTEM_PROMPT,
        timeoutMs: 400,
      },
      { fetch: fetchStub },
    );

    expect(result.model).toBe(TIMELINE_MODELS.structuredFallback.id);
    expect(requests[0]).toBe(TIMELINE_MODELS.extraction.id);
    expect(requests.at(-1)).toBe(TIMELINE_MODELS.structuredFallback.id);
  });

  it('lets the last model use the rest of the deadline for its structured answer', async () => {
    const fetchStub: ProviderFetch = (_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('expected request body');
      const model = z.object({ model: z.string() }).parse(JSON.parse(init.body)).model;
      return new Promise((resolve, reject) => {
        const abort = () => {
          const reason: unknown = init.signal?.reason;
          reject(reason instanceof Error ? reason : new Error('aborted'));
        };
        init.signal?.addEventListener('abort', abort);
        // The primary hangs; the fallback answers after most of what is left.
        if (model === TIMELINE_MODELS.extraction.id) return;
        setTimeout(() => {
          init.signal?.removeEventListener('abort', abort);
          resolve(
            new Response(
              JSON.stringify({
                id: 'chatcmpl-test-last-model',
                object: 'chat.completion',
                created: 0,
                model: TIMELINE_MODELS.structuredFallback.id,
                choices: [
                  {
                    index: 0,
                    message: { role: 'assistant', content: JSON.stringify({ facts: [] }) },
                    finish_reason: 'stop',
                  },
                ],
                usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
          );
        }, 800);
      });
    };

    const result = await chatStructured(
      {
        stage: 'test.call',
        model: TIMELINE_MODELS.extraction.id,
        schema: extractionResultSchema,
        normalizeOutput: normalizeExtractionModelOutput,
        prompt: 'Extract facts from: Heading out for lunch.',
        instructions: EXTRACTION_SYSTEM_PROMPT,
        timeoutMs: 2_000,
      },
      { fetch: fetchStub },
    );

    expect(result.model).toBe(TIMELINE_MODELS.structuredFallback.id);
  });

  it('does not accept a fallback answer that arrives after the overall deadline', async () => {
    const delay = (ms: number, signal?: AbortSignal | null) =>
      new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, ms);
        signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          const reason: unknown = signal.reason;
          reject(reason instanceof Error ? reason : new Error('aborted'));
        });
      });
    const fetchStub: ProviderFetch = async (_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('expected request body');
      const request = z
        .object({ model: z.string(), response_format: z.object({ type: z.string() }).optional() })
        .parse(JSON.parse(init.body));
      if (request.model === TIMELINE_MODELS.extraction.id) {
        // The primary hangs through its whole slice.
        await delay(60_000, init.signal);
      }
      if (request.response_format?.type === 'json_schema') {
        // The fallback model rejects structured output just before its slice ends.
        await delay(1_150, init.signal);
        return new Response(
          JSON.stringify({ error: { message: 'response_format json_schema is not supported' } }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        );
      }
      // The json_object retry answers, but only after the caller's deadline.
      await delay(950, init.signal);
      return new Response(
        JSON.stringify({
          id: 'chatcmpl-test-late',
          object: 'chat.completion',
          created: 0,
          model: TIMELINE_MODELS.structuredFallback.id,
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: JSON.stringify({ facts: [] }) },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const started = Date.now();
    await expect(
      chatStructured(
        {
          stage: 'test.call',
          model: TIMELINE_MODELS.extraction.id,
          schema: extractionResultSchema,
          normalizeOutput: normalizeExtractionModelOutput,
          prompt: 'Extract facts from: Heading out for lunch.',
          instructions: EXTRACTION_SYSTEM_PROMPT,
          timeoutMs: 4_000,
        },
        { fetch: fetchStub },
      ),
    ).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(4_200);
  });

  it('retries the structured fallback model when json_object fallback hits a retryable provider failure', async () => {
    const requests: unknown[] = [];
    const fetchStub: ProviderFetch = (_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('expected request body');
      const parsed: unknown = JSON.parse(init.body);
      requests.push(parsed);
      const request = z
        .object({
          model: z.string(),
          response_format: z.object({ type: z.string() }).optional(),
        })
        .parse(parsed);
      if (
        request.model === TIMELINE_MODELS.extraction.id &&
        request.response_format?.type === 'json_schema'
      ) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ error: { message: 'Provider rejected json_schema for this route' } }),
            { status: 400, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (request.model === TIMELINE_MODELS.extraction.id) {
        return Promise.resolve(
          new Response(JSON.stringify({ error: { message: 'OpenRouter unavailable' } }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: 'chatcmpl-test-fallback-model',
            object: 'chat.completion',
            created: 0,
            model: TIMELINE_MODELS.structuredFallback.id,
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: JSON.stringify({ facts: [] }) },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    };

    const result = await chatStructured(
      {
        stage: 'test.call',
        model: TIMELINE_MODELS.extraction.id,
        schema: extractionResultSchema,
        reasoningEffort: 'low',
        normalizeOutput: normalizeExtractionModelOutput,
        prompt: 'Extract facts from: Heading out for lunch.',
        instructions: EXTRACTION_SYSTEM_PROMPT,
      },
      { fetch: fetchStub },
    );

    for (const request of requests) expect(request).toMatchObject({ reasoning: { effort: 'low' } });
    expect(result.model).toBe(TIMELINE_MODELS.structuredFallback.id);
    const requestSummaries = requests.map((request) =>
      z
        .object({
          model: z.string(),
          response_format: z.object({ type: z.string() }),
        })
        .parse(request),
    );
    expect(requestSummaries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          model: TIMELINE_MODELS.extraction.id,
          response_format: { type: 'json_schema' },
        }),
        expect.objectContaining({
          model: TIMELINE_MODELS.extraction.id,
          response_format: { type: 'json_object' },
        }),
        expect.objectContaining({
          model: TIMELINE_MODELS.structuredFallback.id,
          response_format: { type: 'json_schema' },
        }),
      ]),
    );
  });

  it('retries the structured fallback model when json_object fallback also returns no object', async () => {
    const requests: unknown[] = [];
    const fetchStub: ProviderFetch = (_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('expected request body');
      const parsed: unknown = JSON.parse(init.body);
      requests.push(parsed);
      const request = z
        .object({
          model: z.string(),
          response_format: z.object({ type: z.string() }),
        })
        .parse(parsed);
      if (request.model === TIMELINE_MODELS.extraction.id) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              id: `chatcmpl-no-object-${request.response_format.type}`,
              object: 'chat.completion',
              created: 0,
              model: TIMELINE_MODELS.extraction.id,
              choices: [
                {
                  index: 0,
                  message: { role: 'assistant', content: 'No structured object here.' },
                  finish_reason: 'stop',
                },
              ],
              usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: 'chatcmpl-fallback-model-recovery',
            object: 'chat.completion',
            created: 0,
            model: TIMELINE_MODELS.structuredFallback.id,
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: JSON.stringify({ facts: [] }) },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    };

    const result = await chatStructured(
      {
        stage: 'test.call',
        model: TIMELINE_MODELS.extraction.id,
        schema: extractionResultSchema,
        normalizeOutput: normalizeExtractionModelOutput,
        prompt: 'Extract facts from: Heading out for lunch.',
        instructions: EXTRACTION_SYSTEM_PROMPT,
      },
      { fetch: fetchStub },
    );

    expect(result).toEqual({ object: { facts: [] }, model: TIMELINE_MODELS.structuredFallback.id });
    expect(
      requests.map((request) =>
        z
          .object({
            model: z.string(),
            response_format: z.object({ type: z.string() }),
          })
          .parse(request),
      ),
    ).toEqual([
      { model: TIMELINE_MODELS.extraction.id, response_format: { type: 'json_schema' } },
      { model: TIMELINE_MODELS.extraction.id, response_format: { type: 'json_object' } },
      { model: TIMELINE_MODELS.structuredFallback.id, response_format: { type: 'json_schema' } },
    ]);
  });

  it('retries the structured fallback model when json_object fallback returns schema-invalid JSON', async () => {
    const requests: unknown[] = [];
    const fetchStub: ProviderFetch = (_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('expected request body');
      const parsed: unknown = JSON.parse(init.body);
      requests.push(parsed);
      const request = z
        .object({
          model: z.string(),
          response_format: z.object({ type: z.string() }),
        })
        .parse(parsed);
      if (
        request.model === TIMELINE_MODELS.extraction.id &&
        request.response_format.type === 'json_schema'
      ) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ error: { message: 'Provider rejected json_schema for this route' } }),
            { status: 400, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (request.model === TIMELINE_MODELS.extraction.id) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              id: 'chatcmpl-schema-invalid-json-object',
              object: 'chat.completion',
              created: 0,
              model: TIMELINE_MODELS.extraction.id,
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
              usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: 'chatcmpl-schema-invalid-recovery',
            object: 'chat.completion',
            created: 0,
            model: TIMELINE_MODELS.structuredFallback.id,
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: JSON.stringify({ facts: [] }) },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    };

    const result = await chatStructured(
      {
        stage: 'test.call',
        model: TIMELINE_MODELS.extraction.id,
        schema: extractionResultSchema,
        normalizeOutput: normalizeExtractionModelOutput,
        prompt: 'Extract facts from: Heading out for lunch.',
        instructions: EXTRACTION_SYSTEM_PROMPT,
      },
      { fetch: fetchStub },
    );

    expect(result).toEqual({ object: { facts: [] }, model: TIMELINE_MODELS.structuredFallback.id });
    expect(
      requests.map((request) =>
        z
          .object({
            model: z.string(),
            response_format: z.object({ type: z.string() }),
          })
          .parse(request),
      ),
    ).toEqual([
      { model: TIMELINE_MODELS.extraction.id, response_format: { type: 'json_schema' } },
      { model: TIMELINE_MODELS.extraction.id, response_format: { type: 'json_object' } },
      { model: TIMELINE_MODELS.structuredFallback.id, response_format: { type: 'json_schema' } },
    ]);
  });

  it('bills a schema-invalid json_object fallback when a later model succeeds', async () => {
    const requests: unknown[] = [];
    const fetchStub: ProviderFetch = (_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('expected request body');
      const parsed: unknown = JSON.parse(init.body);
      requests.push(parsed);
      const request = z
        .object({
          model: z.string(),
          response_format: z.object({ type: z.string() }),
        })
        .parse(parsed);
      if (
        request.model === TIMELINE_MODELS.extraction.id &&
        request.response_format.type === 'json_schema'
      ) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              id: 'chatcmpl-schema-cost-primary',
              object: 'chat.completion',
              created: 0,
              model: TIMELINE_MODELS.extraction.id,
              choices: [
                {
                  index: 0,
                  message: { role: 'assistant', content: 'I cannot produce structured JSON.' },
                  finish_reason: 'stop',
                },
              ],
              usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2, cost: 0.04 },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (request.model === TIMELINE_MODELS.extraction.id) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              id: 'chatcmpl-schema-cost-fallback',
              object: 'chat.completion',
              created: 0,
              model: TIMELINE_MODELS.extraction.id,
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
              usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2, cost: 0.03 },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: 'chatcmpl-schema-cost-recovery',
            object: 'chat.completion',
            created: 0,
            model: TIMELINE_MODELS.structuredFallback.id,
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: JSON.stringify({ facts: [] }) },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2, cost: 0.05 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    };

    const result = await chatStructured(
      {
        stage: 'test.call',
        model: TIMELINE_MODELS.extraction.id,
        schema: extractionResultSchema,
        normalizeOutput: normalizeExtractionModelOutput,
        prompt: 'Extract facts from: Heading out for lunch.',
        instructions: EXTRACTION_SYSTEM_PROMPT,
      },
      { fetch: fetchStub },
    );

    expect(result.object).toEqual({ facts: [] });
    expect(result.model).toBe(TIMELINE_MODELS.structuredFallback.id);
    expect(result.openRouterUsd).toBeCloseTo(0.12);
    expect(requests).toHaveLength(3);
  });

  it('retries the structured fallback model when json_object fallback returns invalid JSON text', async () => {
    const requests: unknown[] = [];
    const fetchStub: ProviderFetch = (_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('expected request body');
      const parsed: unknown = JSON.parse(init.body);
      requests.push(parsed);
      const request = z
        .object({
          model: z.string(),
          response_format: z.object({ type: z.string() }),
        })
        .parse(parsed);
      if (
        request.model === TIMELINE_MODELS.extraction.id &&
        request.response_format.type === 'json_schema'
      ) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ error: { message: 'Provider rejected json_schema for this route' } }),
            { status: 400, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (request.model === TIMELINE_MODELS.extraction.id) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              id: 'chatcmpl-invalid-json-object',
              object: 'chat.completion',
              created: 0,
              model: TIMELINE_MODELS.extraction.id,
              choices: [
                {
                  index: 0,
                  message: {
                    role: 'assistant',
                    content: 'I cannot produce JSON for this one.',
                  },
                  finish_reason: 'stop',
                },
              ],
              usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: 'chatcmpl-invalid-json-recovery',
            object: 'chat.completion',
            created: 0,
            model: TIMELINE_MODELS.structuredFallback.id,
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: JSON.stringify({ facts: [] }) },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    };

    const result = await chatStructured(
      {
        stage: 'test.call',
        model: TIMELINE_MODELS.extraction.id,
        schema: extractionResultSchema,
        normalizeOutput: normalizeExtractionModelOutput,
        prompt: 'Extract facts from: Heading out for lunch.',
        instructions: EXTRACTION_SYSTEM_PROMPT,
      },
      { fetch: fetchStub },
    );

    expect(result).toEqual({ object: { facts: [] }, model: TIMELINE_MODELS.structuredFallback.id });
    expect(
      requests.map((request) =>
        z
          .object({
            model: z.string(),
            response_format: z.object({ type: z.string() }),
          })
          .parse(request),
      ),
    ).toEqual([
      { model: TIMELINE_MODELS.extraction.id, response_format: { type: 'json_schema' } },
      { model: TIMELINE_MODELS.extraction.id, response_format: { type: 'json_object' } },
      { model: TIMELINE_MODELS.structuredFallback.id, response_format: { type: 'json_schema' } },
    ]);
  });

  it('does not try the structured fallback model when json_object fallback fails with auth error', async () => {
    const requests: unknown[] = [];
    const fetchStub: ProviderFetch = (_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('expected request body');
      const parsed: unknown = JSON.parse(init.body);
      requests.push(parsed);
      const request = z
        .object({
          model: z.string(),
          response_format: z.object({ type: z.string() }),
        })
        .parse(parsed);
      if (request.model === TIMELINE_MODELS.structuredFallback.id) {
        throw new Error('structuredFallback must not be called for auth failures');
      }
      if (request.response_format.type === 'json_schema') {
        return Promise.resolve(
          new Response(
            JSON.stringify({ error: { message: 'Provider rejected json_schema for this route' } }),
            { status: 400, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ error: { message: 'Invalid API key' } }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    };

    await expect(
      chatStructured(
        {
          stage: 'test.call',
          model: TIMELINE_MODELS.extraction.id,
          schema: extractionResultSchema,
          normalizeOutput: normalizeExtractionModelOutput,
          prompt: 'Extract facts from: Heading out for lunch.',
          instructions: EXTRACTION_SYSTEM_PROMPT,
        },
        { fetch: fetchStub },
      ),
    ).rejects.toMatchObject({
      timelineAi: true,
      operation: 'llm.chatStructured',
      model: TIMELINE_MODELS.extraction.id,
    });
    expect(
      requests.map((request) =>
        z
          .object({
            model: z.string(),
            response_format: z.object({ type: z.string() }),
          })
          .parse(request),
      ),
    ).toEqual([
      { model: TIMELINE_MODELS.extraction.id, response_format: { type: 'json_schema' } },
      { model: TIMELINE_MODELS.extraction.id, response_format: { type: 'json_object' } },
    ]);
  });

  liveOpenRouterIt(
    'integration/live: extracts facts with OpenRouter structured output',
    async () => {
      process.env = {
        ...ENV_BACKUP,
        AUTH_SECRET: ENV_BACKUP.AUTH_SECRET ?? 'a'.repeat(32),
        DATABASE_URL: ENV_BACKUP.DATABASE_URL ?? 'postgres://x:y@localhost:5432/x',
        OPENROUTER_API_KEY: ENV_BACKUP.OPENROUTER_API_KEY,
        OPENROUTER_BASE_URL: ENV_BACKUP.OPENROUTER_BASE_URL ?? 'https://openrouter.ai/api/v1',
      };
      resetEnvForTests();

      const result = await chatStructured({
        stage: 'test.call',
        model: TIMELINE_MODELS.extraction.id,
        schema: extractionResultSchema,
        normalizeOutput: normalizeExtractionModelOutput,
        instructions: EXTRACTION_SYSTEM_PROMPT,
        prompt:
          'Current event: Taylor met Apple about SaaS licensing. Return one explicit fact with mentions.',
      });

      expect(result.model).toBe(TIMELINE_MODELS.extraction.id);
      expect(result.object.facts.length).toBeGreaterThan(0);
      const fact = result.object.facts[0];
      expect(fact).toBeDefined();
      if (!fact) throw new Error('OpenRouter returned no facts');
      expect(typeof fact.statement).toBe('string');
      expect(typeof fact.confidence).toBe('number');
      expect(Array.isArray(fact.mentions)).toBe(true);
    },
    30_000,
  );

  it('throws when OPENROUTER_API_KEY is missing AND no model is injected', async () => {
    delete process.env.OPENROUTER_API_KEY;
    resetEnvForTests();
    await expect(
      chatStructured({
        stage: 'test.call',
        model: TIMELINE_MODELS.extraction.id,
        schema: z.object({ k: z.number() }),
        prompt: 'p',
      }),
    ).rejects.toMatchObject({
      name: 'TimelineAiError',
      timelineAi: true,
      operation: 'llm.chatStructured',
      model: TIMELINE_MODELS.extraction.id,
      causeName: 'Error',
    });
  });
});

describe('streamChat', () => {
  it('forwards an explicit output-token ceiling to the AI SDK', async () => {
    let maxOutputTokens: number | undefined;
    const model = new MockLanguageModelV3({
      doStream: ((options: { maxOutputTokens?: number }) => {
        maxOutputTokens = options.maxOutputTokens;
        return Promise.resolve({
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({
                type: 'finish',
                finishReason: { unified: 'stop', raw: undefined },
                usage: { inputTokens: 1, outputTokens: 0, totalTokens: 1 },
              });
              controller.close();
            },
          }),
        });
      }) as never,
    });

    const result = streamChat(
      {
        stage: 'test.call',
        instructions: 'sys',
        messages: [{ role: 'user', content: 'hi' }],
        tools: {},
        maxOutputTokens: 900,
      },
      { model },
    );
    await result.consumeStream();

    expect(maxOutputTokens).toBe(900);
  });

  it('configures OpenRouter model fallbacks for agent streams', async () => {
    let providerOptions: unknown;
    const model = new MockLanguageModelV3({
      doStream: ((options: { providerOptions?: unknown }) => {
        providerOptions = options.providerOptions;
        return Promise.resolve({
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({
                type: 'finish',
                finishReason: { unified: 'stop', raw: undefined },
                usage: { inputTokens: 1, outputTokens: 0, totalTokens: 1 },
              });
              controller.close();
            },
          }),
        });
      }) as never,
    });

    const result = streamChat(
      {
        stage: 'test.call',
        instructions: 'sys',
        messages: [{ role: 'user', content: 'hi' }],
        tools: {},
      },
      { model },
    );
    await result.consumeStream();

    expect(providerOptions).toMatchObject({
      openrouter: {
        models: [TIMELINE_MODELS.agent.id, TIMELINE_MODELS.structuredFallback.id],
        provider: { data_collection: 'deny', zdr: true },
      },
    });
  });

  it('wraps stream-time provider failures before invoking onError', async () => {
    const cause = new Error('provider streamed a private payload');
    const onError = vi.fn<StreamTextOnErrorCallback>();
    const model = new MockLanguageModelV3({
      doStream: (() => {
        throw cause;
      }) as never,
    });

    const result = streamChat(
      {
        stage: 'test.call',
        instructions: 'sys',
        messages: [{ role: 'user', content: 'hi' }],
        tools: {},
        onError,
      },
      { model },
    );

    await expect(result.text).rejects.toThrow();
    expect(onError).toHaveBeenCalledOnce();
    const event = onError.mock.calls[0]?.[0];
    expect(event?.error).toMatchObject({
      name: 'TimelineAiError',
      timelineAi: true,
      operation: 'llm.streamChat',
      model: TIMELINE_MODELS.agent.id,
      causeName: 'Error',
    });
    expect(event?.error).not.toHaveProperty('cause');
  });

  it('reports completed step usage when a later model step fails', async () => {
    let call = 0;
    const sequence: string[] = [];
    const stepCosts: number[] = [];
    let finishCost = -1;
    const onError = vi.fn<StreamTextOnErrorCallback>(() => {
      sequence.push('error');
    });
    const model = new MockLanguageModelV3({
      doStream: (() => {
        call += 1;
        if (call > 2) return Promise.reject(new Error('later step failed'));
        const cost = call === 1 ? 0.11 : 0.13;
        return Promise.resolve({
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({
                type: 'tool-call',
                toolCallId: `call-${call}`,
                toolName: 'lookup',
                input: '{}',
              });
              controller.enqueue({
                type: 'finish',
                finishReason: { unified: 'tool-calls', raw: undefined },
                usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
                providerMetadata: { openrouter: { usage: { cost } } },
              });
              controller.close();
            },
          }),
        });
      }) as never,
    });

    const result = streamChat(
      {
        stage: 'test.call',
        instructions: 'sys',
        messages: [{ role: 'user', content: 'hi' }],
        tools: {
          lookup: tool({
            description: 'Look up a fact.',
            inputSchema: z.object({}),
            execute: () => Promise.resolve('ok'),
          }),
        },
        onStepEnd: (step) => {
          sequence.push('step');
          stepCosts.push(openRouterUsdCostFromFinishEvent(step));
        },
        onEnd: (event) => {
          sequence.push('end');
          finishCost = openRouterUsdCostFromFinishEvent(event);
        },
        onError,
      },
      { model },
    );

    try {
      await result.text;
    } catch {
      // The failed step rejects after onError and onEnd have already run.
    }
    expect(sequence).toEqual(['step', 'step', 'error', 'end']);
    expect(stepCosts).toEqual([0.11, 0.13]);
    // The finish payload repeats only the last step's provider cost, and it
    // arrives after onError. Callers that bill from onEnd alone miss the
    // earlier tool round and finalize before this callback.
    expect(finishCost).toBeCloseTo(0.13);
  });
});

it('forwards terminal abort callbacks so callers can settle completed stream steps', async () => {
  const controller = new AbortController();
  const onAbort = vi.fn();
  const model = new MockLanguageModelV3({
    doStream: (() =>
      Promise.resolve({
        stream: new ReadableStream({
          start(stream) {
            stream.enqueue({ type: 'text-start', id: 'text' });
            stream.enqueue({ type: 'text-delta', id: 'text', delta: 'Partial' });
            setTimeout(() => {
              controller.abort();
            }, 0);
          },
        }),
      })) as never,
  });
  const result = streamChat(
    {
      stage: 'test.call',
      instructions: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      tools: {},
      abortSignal: controller.signal,
      onAbort,
    },
    { model },
  );
  await result.consumeStream();
  expect(onAbort).toHaveBeenCalledTimes(1);
  expect(onAbort).toHaveBeenCalledWith(expect.objectContaining({ steps: [] }));
});
