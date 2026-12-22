import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';

import { embed as aiEmbed, embedMany as aiEmbedMany, type EmbeddingModel } from 'ai';
import type * as Cl100kBaseTokenizer from 'gpt-tokenizer/encoding/cl100k_base';

import {
  EMBEDDING_AI_RESERVE_USD_PER_MILLION_TOKENS,
  customerAiChargeCentsFromOpenRouterUsd,
} from '#src/billing/catalog.js';
import { isBillingAdmissionError } from '#src/billing/errors.js';
import {
  attachOpenRouterFinish,
  openRouterFinishFromAiResult,
  openRouterFinishFromUsdCost,
  openRouterUsdCostFromFinishEvent,
  type AiTokenUsage,
  type OpenRouterFinishEvent,
} from '#src/billing/openrouter-usage.js';
import { withAiMetering } from '#src/billing/runtime.js';
import { getEnv } from '#src/env.js';
import { wrapAiFailure } from '#src/llm/errors.js';
import { TIMELINE_MODELS } from '#src/llm/models.js';
import { openRouterPrivateProviderRouting } from '#src/llm/privacy.js';
import { createOpenRouterProvider } from '#src/llm/provider.js';

export interface EmbedInput {
  text: string;
}

export interface EmbedResult {
  vector: number[];
  model: string;
}

export interface EmbedManyInput {
  texts: string[];
}

export interface EmbedManyResult {
  vectors: number[][];
  model: string;
}

export interface EmbedDeps {
  /** Inject a pre-built EmbeddingModel — used by tests with a mock. */
  model?: EmbeddingModel;
  /** Inject transport for boundary tests. */
  fetch?: (...args: Parameters<typeof globalThis.fetch>) => ReturnType<typeof globalThis.fetch>;
  /** Override SDK-level retries. Workers set this to 0 so BullMQ owns backoff. */
  maxRetries?: number;
}

function resolveModelId(): string {
  return TIMELINE_MODELS.embedding.id;
}

function embeddingInputTokenBudget(): number {
  const contextWindow = TIMELINE_MODELS.embedding.contextWindowTokens;
  return Math.max(1, Math.floor(contextWindow * 0.8));
}

const NO_DISALLOWED_SPECIAL_TOKENS = new Set<string>();
const CL100K_EMBEDDING_MODELS = new Set(['openai/text-embedding-3-small']);
const requireEmbeddingDependency = createRequire(import.meta.url);
type EmbeddingTokenizer = typeof Cl100kBaseTokenizer;
let loadedEmbeddingTokenizer: EmbeddingTokenizer | undefined;

function getEmbeddingTokenizer(): EmbeddingTokenizer {
  const modelId = resolveModelId();
  if (!CL100K_EMBEDDING_MODELS.has(modelId)) {
    throw new Error(`Embedding tokenizer is not configured for model ${modelId}`);
  }
  loadedEmbeddingTokenizer ??= requireEmbeddingDependency(
    'gpt-tokenizer/encoding/cl100k_base',
  ) as EmbeddingTokenizer;
  return loadedEmbeddingTokenizer;
}

function encodeEmbeddingText(text: string): number[] {
  return getEmbeddingTokenizer().encode(text, {
    disallowedSpecial: NO_DISALLOWED_SPECIAL_TOKENS,
  });
}

export function countEmbeddingTokens(text: string): number {
  return encodeEmbeddingText(text).length;
}

function embeddingReservationCents(texts: readonly string[], maxRetries: number): number {
  const tokens = texts.reduce((sum, text) => sum + countEmbeddingTokens(text), 0);
  const providerUsd =
    (tokens * (1 + maxRetries) * EMBEDDING_AI_RESERVE_USD_PER_MILLION_TOKENS) / 1_000_000;
  // Round up to the ledger’s six-decimal native-unit precision. Settlement
  // still uses reported provider cost, including failed attempts.
  return Math.max(
    0.000001,
    Math.ceil(
      customerAiChargeCentsFromOpenRouterUsd(providerUsd).customerChargeExactCents * 1_000_000,
    ) / 1_000_000,
  );
}

export function truncateEmbeddingTextToTokenBudget(text: string, maxTokens: number): string {
  const tokens = encodeEmbeddingText(text);
  if (tokens.length <= maxTokens) return text;

  const suffix = '…';
  const suffixTokens = encodeEmbeddingText(suffix).length;
  if (suffixTokens > maxTokens) return '';

  const characters = Array.from(text);
  const prefixBudget = maxTokens - suffixTokens;
  let bestEnd = Math.floor((characters.length * prefixBudget) / tokens.length);
  let truncated = `${characters.slice(0, bestEnd).join('')}${suffix}`;
  let truncatedTokens = countEmbeddingTokens(truncated);
  while (bestEnd > 0 && truncatedTokens > maxTokens) {
    const scaledEnd = Math.floor((bestEnd * maxTokens) / truncatedTokens);
    bestEnd = Math.min(bestEnd - 1, scaledEnd);
    truncated = `${characters.slice(0, bestEnd).join('')}${suffix}`;
    truncatedTokens = countEmbeddingTokens(truncated);
  }
  return truncated;
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function privateEmbeddingFetch(
  fetchImpl: (...args: Parameters<typeof globalThis.fetch>) => ReturnType<typeof globalThis.fetch>,
): (...args: Parameters<typeof globalThis.fetch>) => ReturnType<typeof globalThis.fetch> {
  return async (input, init) => {
    if (typeof init?.body !== 'string') {
      throw new Error('OpenRouter embedding request did not serialize a JSON body');
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(init.body) as unknown;
    } catch {
      throw new Error('OpenRouter embedding request body was not valid JSON');
    }
    if (!isJsonObject(parsed)) {
      throw new Error('OpenRouter embedding request body was not a JSON object');
    }

    // JSON.parse guarantees JSON-compatible member values; the object guard
    // narrows only the container shape for TypeScript.
    const existingProvider = (isJsonObject(parsed.provider) ? parsed.provider : {}) as Parameters<
      typeof openRouterPrivateProviderRouting
    >[0];
    return fetchImpl(input, {
      ...init,
      body: JSON.stringify({
        ...parsed,
        provider: openRouterPrivateProviderRouting(existingProvider),
      }),
    });
  };
}

function buildDefaultModel(
  modelId: string,
  fetchImpl: (
    ...args: Parameters<typeof globalThis.fetch>
  ) => ReturnType<typeof globalThis.fetch> = globalThis.fetch.bind(globalThis),
): EmbeddingModel {
  const provider = createOpenRouterProvider({
    operation: 'llm.embed',
    // Embedding routing must be injected into the HTTP body: the SDK omits it.
    fetch: privateEmbeddingFetch(fetchImpl),
  });
  return provider.embeddingModel(modelId);
}

function deterministicEmbeddingsEnabled(): boolean {
  const env = getEnv();
  return env.NODE_ENV !== 'production' && env.E2E_DETERMINISTIC_EMBEDDINGS;
}

function deterministicEmbeddingVector(text: string): number[] {
  const dimensions = TIMELINE_MODELS.embedding.embeddingDimensions;
  const vector = new Array<number>(dimensions);
  let cursor = 0;
  let block = 0;
  while (cursor < dimensions) {
    const digest = createHash('sha256').update(text).update('\0').update(String(block)).digest();
    for (let offset = 0; offset < digest.length && cursor < dimensions; offset += 2) {
      vector[cursor] = digest.readInt16BE(offset) / 32768;
      cursor += 1;
    }
    block += 1;
  }
  return vector;
}

function embeddingResponseBody(body: unknown): Record<string, unknown> | null {
  if (isJsonObject(body)) return body;
  if (typeof body !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(body);
    return isJsonObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** OpenRouter reports `usage.cost` on the raw body. The compatible adapter keeps only `{ tokens }`. */
function embeddingBodyCost(body: unknown): number {
  const usage = embeddingResponseBody(body)?.usage;
  if (!isJsonObject(usage)) return 0;
  const cost = usage.cost;
  return typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : 0;
}

function embeddingMeterFinish(input: {
  usage: unknown;
  providerMetadata: unknown;
  bodies: readonly unknown[];
}): OpenRouterFinishEvent {
  const finish = openRouterFinishFromAiResult({
    usage: input.usage,
    providerMetadata: input.providerMetadata,
    totalUsage: undefined,
  });
  if (openRouterUsdCostFromFinishEvent(finish) > 0) return finish;
  const cost = input.bodies.reduce<number>((sum, body) => sum + embeddingBodyCost(body), 0);
  if (cost <= 0) return finish;
  const usage = isJsonObject(input.usage) ? input.usage : {};
  return openRouterFinishFromAiResult({
    usage: { ...usage, raw: { cost } },
    providerMetadata: input.providerMetadata,
    totalUsage: undefined,
  });
}

interface CapturedEmbeddingCall {
  usage: unknown;
  providerMetadata: unknown;
  body: unknown;
}

function embeddingFinishFromCalls(calls: readonly CapturedEmbeddingCall[]): OpenRouterFinishEvent {
  const usd = calls.reduce(
    (sum, call) =>
      sum +
      openRouterUsdCostFromFinishEvent(
        embeddingMeterFinish({
          usage: call.usage,
          providerMetadata: call.providerMetadata,
          bodies: [call.body],
        }),
      ),
    0,
  );
  return openRouterFinishFromUsdCost(usd);
}

/** Embeddings report one input count per request, so sum every request the call paid for. */
function embeddingTokenUsage(
  calls: readonly CapturedEmbeddingCall[],
  usage: unknown,
): AiTokenUsage | undefined {
  const reported = calls.length > 0 ? calls.map((call) => call.usage) : [usage];
  const input = reported.reduce<number>((sum, item) => {
    const tokens = isJsonObject(item) ? item.tokens : undefined;
    return typeof tokens === 'number' && Number.isFinite(tokens) ? sum + tokens : sum;
  }, 0);
  return input > 0 ? { input, cached_input: 0, output: 0, reasoning: 0 } : undefined;
}

function embeddingFinishWithCalls(
  finish: OpenRouterFinishEvent,
  calls: readonly CapturedEmbeddingCall[],
): OpenRouterFinishEvent {
  const captured = embeddingFinishFromCalls(calls);
  return openRouterUsdCostFromFinishEvent(captured) > openRouterUsdCostFromFinishEvent(finish)
    ? captured
    : finish;
}

function rethrowWithEmbeddingFinish(err: unknown, finish: OpenRouterFinishEvent): never {
  if (isBillingAdmissionError(err)) throw err;
  attachOpenRouterFinish(err, finish);
  throw err;
}

/**
 * The SDK validates a `doEmbed` payload before it returns that payload to us.
 * Record each call so a count or empty-vector rejection still carries its cost.
 */
function captureEmbeddingModel(
  model: EmbeddingModel,
  calls: CapturedEmbeddingCall[],
): EmbeddingModel {
  if (typeof model !== 'object' || !('doEmbed' in model)) return model;
  const target = model;
  return new Proxy(target, {
    get(receiverTarget, property, receiver) {
      if (property !== 'doEmbed') {
        const value: unknown = Reflect.get(receiverTarget, property, receiver);
        return typeof value === 'function'
          ? (value as (...args: never[]) => unknown).bind(receiverTarget)
          : value;
      }
      return (options: never) => {
        const embed = Reflect.get(receiverTarget, 'doEmbed', receiver);
        if (typeof embed !== 'function') {
          return Promise.reject(new Error('Embedding model is missing doEmbed'));
        }
        const pending = Reflect.apply(embed, receiverTarget, [options]) as unknown as PromiseLike<{
          providerMetadata?: unknown;
          response?: { body?: unknown };
          usage?: unknown;
        }>;
        return Promise.resolve(pending).then((result) => {
          calls.push({
            usage: result.usage,
            providerMetadata: result.providerMetadata,
            body: result.response?.body,
          });
          return result;
        });
      };
    },
  });
}

function assertEmbeddingCount(inputCount: number, outputCount: number): void {
  if (outputCount !== inputCount) {
    throw new Error(
      `Embedding provider returned ${String(outputCount)} vectors for ${String(inputCount)} inputs`,
    );
  }
}

function assertEmbeddingVector(vector: readonly number[], index: number): void {
  const expectedDimensions = TIMELINE_MODELS.embedding.embeddingDimensions;
  if (vector.length !== expectedDimensions) {
    throw new Error(
      `Embedding provider returned vector ${String(index)} with ${String(
        vector.length,
      )} dimensions; expected ${String(expectedDimensions)}`,
    );
  }
  const invalidIndex = vector.findIndex((value) => !Number.isFinite(value));
  if (invalidIndex !== -1) {
    throw new Error(
      `Embedding provider returned non-finite value at vector ${String(index)}, dimension ${String(
        invalidIndex,
      )}`,
    );
  }
}

/**
 * Embed a single piece of text. Pinned in `TIMELINE_MODELS`; the model id
 * is returned so callers can stamp it onto the Qdrant payload (load-bearing
 * for the re-embed procedure — points written with old + new models coexist
 * during cutover).
 *
 * Tests inject `deps.model`; otherwise the function builds an OpenRouter
 * provider from env (`OPENROUTER_API_KEY`, `OPENROUTER_BASE_URL`).
 */
export async function embed(input: EmbedInput, deps: EmbedDeps = {}): Promise<EmbedResult> {
  const modelId = resolveModelId();
  return wrapAiFailure({ operation: 'llm.embed', model: modelId }, async () => {
    const text = truncateEmbeddingTextToTokenBudget(input.text, embeddingInputTokenBudget());
    if (!deps.model && deterministicEmbeddingsEnabled()) {
      return { vector: deterministicEmbeddingVector(text), model: modelId };
    }
    const model = deps.model ?? buildDefaultModel(modelId, deps.fetch);
    return withAiMetering(
      {
        operationClass: 'embedding',
        model: modelId,
        operationKey: 'embed',
        stage: 'embedding.embed',
        reservedChargeCents: embeddingReservationCents([text], deps.maxRetries ?? 2),
        callMaterial: [modelId, text],
      },
      async () => {
        const captured: CapturedEmbeddingCall[] = [];
        const result = await aiEmbed({
          model: captureEmbeddingModel(model, captured),
          value: text,
          maxRetries: deps.maxRetries ?? 2,
        }).catch((err: unknown) => {
          rethrowWithEmbeddingFinish(err, embeddingFinishFromCalls(captured));
        });
        return {
          value: { vector: Array.from(result.embedding), model: modelId },
          finish: embeddingMeterFinish({
            usage: result.usage,
            providerMetadata: result.providerMetadata,
            bodies: [result.response?.body],
          }),
          tokens: embeddingTokenUsage(captured, result.usage),
        };
      },
    );
  });
}

export async function embedMany(
  input: EmbedManyInput,
  deps: EmbedDeps = {},
): Promise<EmbedManyResult> {
  const modelId = resolveModelId();
  return wrapAiFailure({ operation: 'llm.embedMany', model: modelId }, async () => {
    if (input.texts.length === 0) return { vectors: [], model: modelId };
    const texts = input.texts.map((text) =>
      truncateEmbeddingTextToTokenBudget(text, embeddingInputTokenBudget()),
    );
    if (!deps.model && deterministicEmbeddingsEnabled()) {
      return { vectors: texts.map(deterministicEmbeddingVector), model: modelId };
    }
    const model = deps.model ?? buildDefaultModel(modelId, deps.fetch);
    return withAiMetering(
      {
        operationClass: 'embedding',
        model: modelId,
        operationKey: 'embed_many',
        stage: 'embedding.embed',
        reservedChargeCents: embeddingReservationCents(texts, deps.maxRetries ?? 2),
        callMaterial: [modelId, String(texts.length), ...texts],
      },
      async () => {
        const captured: CapturedEmbeddingCall[] = [];
        const result = await aiEmbedMany({
          model: captureEmbeddingModel(model, captured),
          values: texts,
          maxRetries: deps.maxRetries ?? 2,
        }).catch((err: unknown) => {
          rethrowWithEmbeddingFinish(err, embeddingFinishFromCalls(captured));
        });
        // Read provider cost before rejecting the payload. A validation throw
        // otherwise settles as zero, and the retry pays OpenRouter again.
        const finish = embeddingFinishWithCalls(
          embeddingMeterFinish({
            usage: result.usage,
            providerMetadata: result.providerMetadata,
            bodies: (result.responses ?? []).map((response) => response?.body),
          }),
          captured,
        );
        try {
          assertEmbeddingCount(texts.length, result.embeddings.length);
          result.embeddings.forEach((embedding, index) => {
            assertEmbeddingVector(embedding, index);
          });
        } catch (err) {
          rethrowWithEmbeddingFinish(err, finish);
        }
        return {
          value: {
            vectors: result.embeddings.map((embedding) => Array.from(embedding)),
            model: modelId,
          },
          finish,
          tokens: embeddingTokenUsage(captured, result.usage),
        };
      },
    );
  });
}
