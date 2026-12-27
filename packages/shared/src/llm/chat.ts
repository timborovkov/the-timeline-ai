import {
  NoObjectGeneratedError,
  isStepCount,
  type RepairTextFunction,
  type LanguageModel,
  type ModelMessage,
  type StreamTextOnEndCallback,
  type StreamTextResult,
  type ToolSet,
} from 'ai';
import { z } from 'zod';

import { isBillingAdmissionError } from '#src/billing/errors.js';
import {
  addAiTokenUsage,
  aiTokenUsageFromFinishEvent,
  openRouterFinishFromAiResult,
  openRouterFinishFromCaughtError,
  openRouterFinishFromUsdCost,
  openRouterUsdCostFromFinishEvent,
  type AiTokenUsage,
} from '#src/billing/openrouter-usage.js';
import { withAiMetering } from '#src/billing/runtime.js';
import {
  TimelineAiError,
  toTimelineAiError,
  wrapAiFailure,
  type TimelineAiErrorMetadata,
} from '#src/llm/errors.js';
import { TIMELINE_MODELS } from '#src/llm/models.js';
import { openRouterPrivateProviderOptions, openRouterSessionId } from '#src/llm/privacy.js';
import { createOpenRouterProvider } from '#src/llm/provider.js';
import type { AiStage } from '#src/llm/stage.js';
import {
  generateObject,
  generateText,
  streamText,
  withLangSmithProviderOptions,
} from '#src/llm/tracing.js';

type GenerateObjectProviderOptions = NonNullable<
  Parameters<typeof generateObject>[0]['providerOptions']
>;

export const DEFAULT_AGENT_MAX_STEPS = 20;
/**
 * Default OpenRouter completion reservation for `chatStructured`. Keep this a
 * practical structured-JSON ceiling — not the model’s max completion size.
 * OpenRouter reserves credits against `max_tokens` before the call runs; the
 * prior 32_768 default caused production 402s ("requested up to 32768 tokens,
 * but can only afford …") even when the account still had headroom for real
 * extraction output. Aligns with vision’s cost bound (`llm/vision.ts` default
 * 8000). Bulk callers that may emit larger JSON should pass `maxOutputTokens`
 * and/or batch their prompts rather than raising this default.
 */
export const DEFAULT_STRUCTURED_MAX_OUTPUT_TOKENS = 8_000;
/**
 * One retry ceiling when a structured call stops at `finish_reason=length`.
 * Reasoning tokens share `max_tokens` with visible JSON, so the 8k default can
 * truncate extraction output even though OpenRouter still returns HTTP 200.
 * Stay below the 32k reservation that previously caused production 402s.
 */
export const STRUCTURED_LENGTH_RETRY_MAX_OUTPUT_TOKENS = 24_000;

/**
 * The pinned Flash model spends as much on `low` as on its default, so its small
 * jobs use `none`. Qwen honors `low`.
 */
type StructuredReasoningEffort = 'low' | 'none';

export interface ChatStructuredInput<TSchema extends z.ZodType> {
  /** Feature stage this call is billed and traced under. */
  stage: AiStage;
  schema: TSchema;
  normalizeOutput?: (value: unknown) => unknown;
  prompt: string;
  instructions?: string;
  /** Model id for this call, from `TIMELINE_MODELS.<role>.id`. */
  model: string;
  /**
   * Override the default completion-token reservation. Prefer batching bulk
   * prompts; raise this only when a single structured response legitimately
   * needs more headroom than `DEFAULT_STRUCTURED_MAX_OUTPUT_TOKENS`.
   */
  maxOutputTokens?: number;
  /** Optional reasoning effort for bounded structured extraction; defaults remain provider-owned. */
  reasoningEffort?: StructuredReasoningEffort;
  /** AbortSignal wired to the request lifecycle for bounded evals/workers. */
  abortSignal?: AbortSignal;
  /**
   * Total time budget across the primary attempt and its fallbacks. Each attempt
   * gets its own slice, so a hung first attempt cannot starve the fallbacks.
   */
  timeoutMs?: number;
}

/** Smallest slice (up to a quarter of the budget) any attempt gets under `timeoutMs`. */
const STRUCTURED_ATTEMPT_MIN_TIMEOUT_MS = 20_000;

/** An attempt ran out of its own slice; a different model may still answer in time. */
class StructuredAttemptTimeoutError extends Error {
  constructor(cause: unknown) {
    super('llm.chatStructured attempt exceeded its time budget', { cause });
  }
}

export interface ChatDeps {
  /** Inject a pre-built LanguageModel — used by tests with MockLanguageModelV3. */
  model?: LanguageModel;
  /** Inject fetch for provider-boundary tests. */
  fetch?: (...args: Parameters<typeof globalThis.fetch>) => ReturnType<typeof globalThis.fetch>;
}

export interface ChatStructuredResult<TSchema extends z.ZodType> {
  object: z.infer<TSchema>;
  /** Identifier of the model that produced the response — persisted for audits. */
  model: string;
  /** OpenRouter USD from this call when the provider reported `usage.cost`. */
  openRouterUsd?: number;
}

type StreamFinishEvent = Parameters<StreamTextOnEndCallback>[0];

export interface StreamChatModelAttribution {
  requestedModelId: string;
  responseModelId: string;
  fallbackModelIds: string[];
}

class StructuredOutputLengthError extends Error {
  readonly usage?: unknown;
  readonly providerMetadata?: unknown;
  readonly totalUsage?: unknown;
  readonly finishReason = 'length' as const;

  constructor(usage?: { usage?: unknown; providerMetadata?: unknown; totalUsage?: unknown }) {
    super('llm.chatStructured hit the completion token limit');
    this.name = 'StructuredOutputLengthError';
    if (usage?.usage !== undefined) this.usage = usage.usage;
    if (usage?.providerMetadata !== undefined) this.providerMetadata = usage.providerMetadata;
    if (usage?.totalUsage !== undefined) this.totalUsage = usage.totalUsage;
  }
}

class JsonObjectFallbackParseError extends Error {
  readonly usage?: unknown;
  readonly providerMetadata?: unknown;
  readonly totalUsage?: unknown;

  constructor(
    cause: unknown,
    usage?: { usage?: unknown; providerMetadata?: unknown; totalUsage?: unknown },
    message = 'llm.chatStructured json_object fallback returned invalid JSON',
  ) {
    super(message, { cause });
    this.name = 'JsonObjectFallbackParseError';
    if (usage?.usage !== undefined) this.usage = usage.usage;
    if (usage?.providerMetadata !== undefined) this.providerMetadata = usage.providerMetadata;
    if (usage?.totalUsage !== undefined) this.totalUsage = usage.totalUsage;
  }
}

function resolveAgentModelId(): string {
  return TIMELINE_MODELS.agent.id;
}

function structuredOutputSystem(system?: string): string {
  const jsonInstruction = 'Return JSON that matches the requested schema.';
  if (!system) return jsonInstruction;
  return system.toLowerCase().includes('json') ? system : `${system}\n\n${jsonInstruction}`;
}

function structuredSchemaFingerprint(schema: z.ZodType): string {
  try {
    return JSON.stringify(z.toJSONSchema(schema));
  } catch (err) {
    const name = err instanceof Error ? err.name : 'invalid';
    return `schema:${name}:${schema.description ?? ''}`;
  }
}

function structuredCallMaterial(input: {
  modelId: string;
  maxOutputTokens: number;
  instructions?: string;
  prompt: string;
  schema: z.ZodType;
}): string[] {
  return [
    input.modelId,
    String(input.maxOutputTokens),
    input.instructions ?? '',
    input.prompt,
    structuredSchemaFingerprint(input.schema),
  ];
}

function structuredOutputFallbackSystem(schema: z.ZodType, system?: string): string {
  const jsonSchema = JSON.stringify(z.toJSONSchema(schema));
  return `${structuredOutputSystem(system)}

Return only a JSON object matching this JSON Schema:
${jsonSchema}`;
}

/**
 * One-off jobs share only their stage's instructions, so the stage is the cache key;
 * a key per event or workspace would scatter that prefix across hosts.
 */
function openRouterRequireParametersOptions(
  stage: AiStage,
  reasoningEffort?: StructuredReasoningEffort,
): GenerateObjectProviderOptions {
  return openRouterPrivateProviderOptions({
    session_id: openRouterSessionId(`stage:${stage}`),
    provider: { require_parameters: true },
    ...(reasoningEffort ? { reasoning: { effort: reasoningEffort } } : {}),
  });
}

function openRouterJsonObjectOptions(
  stage: AiStage,
  reasoningEffort?: StructuredReasoningEffort,
): GenerateObjectProviderOptions {
  return openRouterPrivateProviderOptions({
    session_id: openRouterSessionId(`stage:${stage}`),
    provider: { require_parameters: true },
    ...(reasoningEffort ? { reasoning: { effort: reasoningEffort } } : {}),
    response_format: { type: 'json_object' },
  });
}

export function streamChatFallbackModelIds(modelId: string): string[] {
  const fallbackModelId = TIMELINE_MODELS.structuredFallback.id;
  return fallbackModelId === modelId ? [] : [fallbackModelId];
}

export function streamChatModelAttribution(
  event: Pick<StreamFinishEvent, 'model' | 'finalStep'>,
  requestedModelId = event.model.modelId,
): StreamChatModelAttribution {
  return {
    requestedModelId,
    responseModelId: event.finalStep.response.modelId,
    fallbackModelIds: streamChatFallbackModelIds(requestedModelId),
  };
}

function openRouterModelFallbackOptions(
  modelId: string,
  cacheKey: string | undefined,
): GenerateObjectProviderOptions | undefined {
  const fallbackModelIds = streamChatFallbackModelIds(modelId);
  return openRouterPrivateProviderOptions({
    ...(cacheKey ? { session_id: openRouterSessionId(cacheKey) } : {}),
    ...(fallbackModelIds.length > 0 ? { models: [modelId, ...fallbackModelIds] } : {}),
  });
}

function errorMessage(err: unknown): string {
  if (err instanceof AggregateError) return err.errors.map(errorMessage).join('\n');
  if (err instanceof Error) return `${err.name}: ${err.message}`;
  return String(err);
}

function hasNoObjectGeneratedError(err: unknown): boolean {
  if (NoObjectGeneratedError.isInstance(err)) return true;
  if (err instanceof AggregateError) return err.errors.some(hasNoObjectGeneratedError);
  if (err instanceof Error && 'cause' in err) return hasNoObjectGeneratedError(err.cause);
  return false;
}

function hasSchemaValidationError(err: unknown): boolean {
  if (err instanceof z.ZodError) return true;
  if (err instanceof AggregateError) return err.errors.some(hasSchemaValidationError);
  if (err instanceof Error && 'cause' in err) return hasSchemaValidationError(err.cause);
  return false;
}

function shouldFallbackToJsonObject(err: unknown): boolean {
  const message = errorMessage(err).toLowerCase();
  return (
    hasNoObjectGeneratedError(err) ||
    isLengthLimitedStructuredFailure(err) ||
    message.includes('json_schema') ||
    message.includes('structured output') ||
    (message.includes('response_format') &&
      (message.includes('not supported') ||
        message.includes('unsupported') ||
        message.includes('rejected')))
  );
}

function statusCodesFromError(err: unknown): number[] {
  if (err instanceof AggregateError) {
    return err.errors.flatMap(statusCodesFromError);
  }
  if (!err || typeof err !== 'object') return [];
  const record = err as Record<string, unknown>;
  const statusCode = record.statusCode ?? record.status ?? record.responseStatus;
  return typeof statusCode === 'number' ? [statusCode] : [];
}

function isRetryableStatusCode(code: number): boolean {
  return code === 408 || code === 429 || code >= 500;
}

function hasRetryableProviderMessage(err: unknown): boolean {
  const message = errorMessage(err).toLowerCase();
  return (
    message.includes('rate limit') ||
    message.includes('temporarily unavailable') ||
    message.includes('provider unavailable') ||
    message.includes('overloaded') ||
    message.includes('timeout') ||
    message.includes('timed out') ||
    message.includes('503') ||
    message.includes('502') ||
    message.includes('504')
  );
}

function hasJsonObjectFallbackParseError(err: unknown): boolean {
  if (err instanceof JsonObjectFallbackParseError) return true;
  if (err instanceof AggregateError) return err.errors.some(hasJsonObjectFallbackParseError);
  if (err instanceof Error && 'cause' in err) return hasJsonObjectFallbackParseError(err.cause);
  return false;
}

function finishReasonFromError(err: unknown): string | undefined {
  if (NoObjectGeneratedError.isInstance(err) && err.finishReason) return err.finishReason;
  if (err instanceof StructuredOutputLengthError) return err.finishReason;
  if (err && typeof err === 'object' && 'finishReason' in err) {
    const reason = (err as { finishReason?: unknown }).finishReason;
    if (typeof reason === 'string') return reason;
  }
  if (err instanceof AggregateError) {
    for (const inner of err.errors) {
      const reason = finishReasonFromError(inner);
      if (reason) return reason;
    }
  }
  if (err instanceof Error && 'cause' in err) return finishReasonFromError(err.cause);
  return undefined;
}

function looksLikeTruncatedJson(text: string | undefined): boolean {
  if (!text) return false;
  const trimmed = text.trim();
  if (!trimmed) return false;
  try {
    JSON.parse(trimmed);
    return false;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return /unexpected eof|unterminated string|unexpected end of json/i.test(message);
  }
}

function isLengthLimitedStructuredFailure(err: unknown): boolean {
  if (finishReasonFromError(err) === 'length') return true;
  if (err instanceof StructuredOutputLengthError) return true;
  if (NoObjectGeneratedError.isInstance(err) && looksLikeTruncatedJson(err.text)) return true;
  if (err instanceof JsonObjectFallbackParseError) {
    return looksLikeTruncatedJsonCause(err.cause) || isLengthLimitedStructuredFailure(err.cause);
  }
  if (err instanceof AggregateError) return err.errors.some(isLengthLimitedStructuredFailure);
  if (err instanceof Error && 'cause' in err) return isLengthLimitedStructuredFailure(err.cause);
  return false;
}

function looksLikeTruncatedJsonCause(cause: unknown): boolean {
  if (!(cause instanceof Error)) return false;
  return /unexpected eof|unterminated string|unexpected end of json/i.test(cause.message);
}

function nextStructuredLengthRetryBudget(current: number): number | undefined {
  if (current >= STRUCTURED_LENGTH_RETRY_MAX_OUTPUT_TOKENS) return undefined;
  return STRUCTURED_LENGTH_RETRY_MAX_OUTPUT_TOKENS;
}

function shouldFallbackToAlternateModel(err: unknown): boolean {
  const statusCodes = statusCodesFromError(err);
  return (
    hasNoObjectGeneratedError(err) ||
    hasSchemaValidationError(err) ||
    hasJsonObjectFallbackParseError(err) ||
    isLengthLimitedStructuredFailure(err) ||
    statusCodes.some(isRetryableStatusCode) ||
    hasRetryableProviderMessage(err)
  );
}

function parseStructuredRepairText(text: string): unknown {
  const stripped = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(stripped);
  } catch {
    const start = stripped.search(/[{[]/);
    const end = Math.max(stripped.lastIndexOf('}'), stripped.lastIndexOf(']'));
    if (start < 0 || end <= start) return null;
    try {
      return JSON.parse(stripped.slice(start, end + 1));
    } catch {
      return null;
    }
  }
}

function repairStructuredOutput(
  schema: z.ZodType,
  normalizeOutput?: (value: unknown) => unknown,
): RepairTextFunction {
  return ({ text }) => {
    const parsed = parseStructuredRepairText(text);
    if (parsed === null) return Promise.resolve(null);
    const candidates = normalizeOutput ? [normalizeOutput(parsed), parsed] : [parsed];
    for (const candidate of candidates) {
      if (schema.safeParse(candidate).success) return Promise.resolve(JSON.stringify(candidate));
    }
    return Promise.resolve(null);
  };
}

export function buildOpenRouterLanguageModel(
  modelId: string,
  deps: Pick<ChatDeps, 'fetch'> = {},
  options: { supportsStructuredOutputs?: boolean } = {},
): LanguageModel {
  const provider = createOpenRouterProvider({
    operation: 'llm.chat',
    supportsStructuredOutputs: options.supportsStructuredOutputs ?? true,
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
  });
  return provider(modelId);
}

async function generateStructuredObject<TSchema extends z.ZodType>({
  stage,
  schema,
  normalizeOutput,
  prompt,
  instructions,
  model,
  modelId,
  operation,
  maxOutputTokens,
  reasoningEffort,
  abortSignal,
}: {
  stage: AiStage;
  schema: TSchema;
  normalizeOutput?: (value: unknown) => unknown;
  prompt: string;
  instructions: string;
  model: LanguageModel;
  modelId: string;
  operation: 'chat_structured' | 'chat_structured_json_object_fallback';
  maxOutputTokens: number;
  reasoningEffort?: StructuredReasoningEffort;
  abortSignal?: AbortSignal;
}) {
  // generateObject is the right primitive for structured-output extraction;
  // the "use generateText with output" deprecation guidance applies to chat
  // surfaces where streaming matters. Revisit once that path is stable.
  // eslint-disable-next-line @typescript-eslint/no-deprecated
  return generateObject({
    model,
    schema,
    prompt,
    instructions,
    maxOutputTokens,
    maxRetries: 0,
    ...(abortSignal ? { abortSignal } : {}),
    repairText: repairStructuredOutput(schema, normalizeOutput),
    providerOptions: withLangSmithProviderOptions(
      openRouterRequireParametersOptions(stage, reasoningEffort),
      {
        name: 'llm.chatStructured',
        model: modelId,
        metadata: {
          operation,
        },
      },
    ),
  });
}

async function generateJsonObjectFallback<TSchema extends z.ZodType>({
  stage,
  schema,
  normalizeOutput,
  prompt,
  instructions,
  model,
  modelId,
  maxOutputTokens,
  reasoningEffort,
  abortSignal,
}: {
  stage: AiStage;
  schema: TSchema;
  normalizeOutput?: (value: unknown) => unknown;
  prompt: string;
  instructions: string;
  model: LanguageModel;
  modelId: string;
  maxOutputTokens: number;
  reasoningEffort?: StructuredReasoningEffort;
  abortSignal?: AbortSignal;
}) {
  const result = await generateText({
    model,
    prompt,
    instructions,
    maxOutputTokens,
    maxRetries: 0,
    ...(abortSignal ? { abortSignal } : {}),
    providerOptions: withLangSmithProviderOptions(
      openRouterJsonObjectOptions(stage, reasoningEffort),
      {
        name: 'llm.chatStructured',
        model: modelId,
        metadata: {
          operation: 'chat_structured_json_object_fallback',
        },
      },
    ),
  });
  const usage = {
    usage: result.usage,
    providerMetadata: result.finalStep.providerMetadata,
    totalUsage: result.usage,
  };
  const repair = repairStructuredOutput(schema, normalizeOutput);
  const repaired = await repair({
    text: result.text,
    error: new Error('json_object fallback validation') as never,
  });
  const candidateText = repaired ?? result.text;
  let parsed: unknown;
  try {
    parsed = JSON.parse(candidateText);
  } catch (err) {
    if (result.finishReason === 'length') throw new StructuredOutputLengthError(usage);
    throw new JsonObjectFallbackParseError(err, usage);
  }
  try {
    const object: z.infer<TSchema> = schema.parse(withoutNulChars(parsed));
    return {
      object,
      usage: result.usage,
      providerMetadata: result.finalStep.providerMetadata,
      totalUsage: result.usage,
    };
  } catch (err) {
    if (result.finishReason === 'length') throw new StructuredOutputLengthError(usage);
    throw new JsonObjectFallbackParseError(
      err,
      usage,
      'llm.chatStructured json_object fallback returned JSON that failed schema validation',
    );
  }
}

// Models occasionally emit U+0000, which Postgres rejects in text and jsonb.
// It never carries meaning in structured output, so drop it before any caller stores it.
function withoutNulChars<T>(value: T): T {
  if (typeof value === 'string') return value.replaceAll('\u0000', '') as T;
  if (Array.isArray(value)) return value.map((item: unknown) => withoutNulChars(item)) as T;
  if (
    value !== null &&
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype
  )
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, withoutNulChars(item)]),
    ) as T;
  return value;
}

/**
 * Structured-output chat against OpenRouter (OpenAI-compatible). Returns the
 * parsed object plus the model id that produced it; the model id is persisted
 * with each extracted fact so re-extraction is versioned and auditable.
 *
 * Tests inject `deps.model` (typically a MockLanguageModelV2). When unset, the
 * function builds a provider from env (`OPENROUTER_API_KEY`,
 * `OPENROUTER_BASE_URL`).
 */
export async function chatStructured<TSchema extends z.ZodType>(
  input: ChatStructuredInput<TSchema>,
  deps: ChatDeps = {},
): Promise<ChatStructuredResult<TSchema>> {
  const modelId = input.model;
  const maxOutputTokens = input.maxOutputTokens ?? DEFAULT_STRUCTURED_MAX_OUTPUT_TOKENS;
  return wrapAiFailure({ operation: 'llm.chatStructured', model: modelId }, async () => {
    return withAiMetering(
      {
        operationClass: 'chat_structured',
        operationKey: 'chat_structured',
        stage: input.stage,
        model: modelId,
        callMaterial: structuredCallMaterial({
          modelId,
          maxOutputTokens,
          prompt: input.prompt,
          schema: input.schema,
          ...(input.instructions ? { instructions: input.instructions } : {}),
        }),
      },
      async () => {
        let accumulatedUsd = 0;
        let tokens: AiTokenUsage | undefined;
        const captureFinish = (
          event: ReturnType<typeof openRouterFinishFromAiResult> | undefined,
        ) => {
          if (!event) return;
          accumulatedUsd += openRouterUsdCostFromFinishEvent(event);
          tokens = addAiTokenUsage(tokens, aiTokenUsageFromFinishEvent(event));
        };
        const finishEvent = () =>
          accumulatedUsd > 0 ? openRouterFinishFromUsdCost(accumulatedUsd) : undefined;
        const fail = (err: unknown): never => {
          if (accumulatedUsd > 0 && err && typeof err === 'object') {
            Object.assign(err, { openRouterUsd: accumulatedUsd });
          }
          throw err;
        };
        const deadline = input.timeoutMs === undefined ? undefined : Date.now() + input.timeoutMs;
        // Share of the remaining budget for one attempt, with a floor for fallbacks
        // that never extends past the deadline.
        const attempt = (share: number) => {
          if (deadline === undefined)
            return { abortSignal: input.abortSignal, timedOut: () => false };
          const remaining = deadline - Date.now();
          // No attempt may outlive the caller's overall deadline.
          if (remaining <= 0) return fail(new Error('llm.chatStructured exceeded its deadline'));
          const floor = Math.min(STRUCTURED_ATTEMPT_MIN_TIMEOUT_MS, (input.timeoutMs ?? 0) / 4);
          const timeout = AbortSignal.timeout(
            Math.min(remaining, Math.max(floor, Math.floor(remaining * share))),
          );
          return {
            abortSignal: input.abortSignal
              ? AbortSignal.any([input.abortSignal, timeout])
              : timeout,
            timedOut: () => timeout.aborted && !input.abortSignal?.aborted,
          };
        };
        // Once an answer hits the limit, every later attempt keeps the larger budget.
        let completionBudget = maxOutputTokens;
        const runModel = async (
          candidateModelId: string,
          lastModel: boolean,
        ): Promise<ChatStructuredResult<TSchema>> => {
          const model = deps.model ?? buildOpenRouterLanguageModel(candidateModelId, deps);
          // A timed-out attempt never reaches the JSON fallback, so the last
          // model's structured attempt may use the whole remaining budget.
          const structured = attempt(lastModel ? 1 : 0.5);
          const runStructured = (budget: number, abortSignal?: AbortSignal) =>
            generateStructuredObject({
              stage: input.stage,
              schema: input.schema,
              ...(input.normalizeOutput ? { normalizeOutput: input.normalizeOutput } : {}),
              prompt: input.prompt,
              instructions: structuredOutputSystem(input.instructions),
              model,
              modelId: candidateModelId,
              operation: 'chat_structured',
              maxOutputTokens: budget,
              ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
              ...(abortSignal ? { abortSignal } : {}),
            });
          const acceptStructured = (
            result: Awaited<ReturnType<typeof generateStructuredObject<TSchema>>>,
          ): ChatStructuredResult<TSchema> => {
            captureFinish(
              openRouterFinishFromAiResult({
                usage: result.usage,
                providerMetadata: result.providerMetadata,
                totalUsage: result.usage,
              }),
            );
            const object: z.infer<TSchema> = input.schema.parse(withoutNulChars(result.object));
            return { object, model: candidateModelId };
          };
          try {
            return acceptStructured(await runStructured(completionBudget, structured.abortSignal));
          } catch (err) {
            if (isBillingAdmissionError(err)) throw err;
            captureFinish(openRouterFinishFromCaughtError(err));
            if (structured.timedOut()) return fail(new StructuredAttemptTimeoutError(err));
            let structuredError = err;
            const lengthRetryBudget = isLengthLimitedStructuredFailure(err)
              ? nextStructuredLengthRetryBudget(completionBudget)
              : undefined;
            if (lengthRetryBudget !== undefined) {
              completionBudget = lengthRetryBudget;
              const lengthRetry = attempt(lastModel ? 1 : 0.5);
              try {
                return acceptStructured(
                  await runStructured(lengthRetryBudget, lengthRetry.abortSignal),
                );
              } catch (retryErr) {
                if (isBillingAdmissionError(retryErr)) throw retryErr;
                captureFinish(openRouterFinishFromCaughtError(retryErr));
                if (lengthRetry.timedOut())
                  return fail(new StructuredAttemptTimeoutError(retryErr));
                structuredError = retryErr;
              }
            }
            if (deps.model || !shouldFallbackToJsonObject(structuredError))
              return fail(structuredError);
            // JSON mode has the same limit, so an answer cut off at the ceiling
            // moves on to the other model instead of paying for the same failure.
            if (
              isLengthLimitedStructuredFailure(structuredError) &&
              nextStructuredLengthRetryBudget(completionBudget) === undefined
            )
              return fail(structuredError);
            const unstructured = attempt(lastModel ? 1 : 0.5);
            const fallbackModel = buildOpenRouterLanguageModel(candidateModelId, deps, {
              supportsStructuredOutputs: false,
            });
            const runJsonObject = (budget: number, abortSignal?: AbortSignal) =>
              generateJsonObjectFallback({
                stage: input.stage,
                schema: input.schema,
                ...(input.normalizeOutput ? { normalizeOutput: input.normalizeOutput } : {}),
                prompt: input.prompt,
                instructions: structuredOutputFallbackSystem(input.schema, input.instructions),
                model: fallbackModel,
                modelId: candidateModelId,
                maxOutputTokens: budget,
                ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
                ...(abortSignal ? { abortSignal } : {}),
              });
            const result = await runJsonObject(completionBudget, unstructured.abortSignal).catch(
              async (fallbackErr: unknown) => {
                if (isBillingAdmissionError(fallbackErr)) throw fallbackErr;
                captureFinish(openRouterFinishFromCaughtError(fallbackErr));
                if (unstructured.timedOut())
                  return fail(new StructuredAttemptTimeoutError(fallbackErr));
                const jsonLengthRetryBudget = isLengthLimitedStructuredFailure(fallbackErr)
                  ? nextStructuredLengthRetryBudget(completionBudget)
                  : undefined;
                if (jsonLengthRetryBudget !== undefined) {
                  completionBudget = jsonLengthRetryBudget;
                  const jsonLengthRetry = attempt(lastModel ? 1 : 0.5);
                  try {
                    return await runJsonObject(jsonLengthRetryBudget, jsonLengthRetry.abortSignal);
                  } catch (retryErr: unknown) {
                    if (isBillingAdmissionError(retryErr)) throw retryErr;
                    captureFinish(openRouterFinishFromCaughtError(retryErr));
                    if (jsonLengthRetry.timedOut())
                      return fail(new StructuredAttemptTimeoutError(retryErr));
                    return fail(
                      new AggregateError(
                        [structuredError, fallbackErr, retryErr],
                        'llm.chatStructured failed with json_schema and json_object response formats',
                      ),
                    );
                  }
                }
                return fail(
                  new AggregateError(
                    [structuredError, fallbackErr],
                    'llm.chatStructured failed with json_schema and json_object response formats',
                  ),
                );
              },
            );
            captureFinish(
              openRouterFinishFromAiResult({
                usage: result.usage,
                providerMetadata: result.providerMetadata,
                totalUsage: result.totalUsage,
              }),
            );
            return { object: result.object, model: candidateModelId };
          }
        };

        try {
          const value = await runModel(modelId, false);
          const finish = finishEvent();
          const titled = accumulatedUsd > 0 ? { ...value, openRouterUsd: accumulatedUsd } : value;
          return finish
            ? { value: titled, finish, model: value.model, tokens }
            : { value: titled, model: value.model, tokens };
        } catch (err) {
          if (isBillingAdmissionError(err)) throw err;
          const fallbackModelId = TIMELINE_MODELS.structuredFallback.id;
          if (
            deps.model ||
            fallbackModelId === modelId ||
            !(err instanceof StructuredAttemptTimeoutError || shouldFallbackToAlternateModel(err))
          ) {
            return fail(err);
          }
          try {
            const value = await runModel(fallbackModelId, true);
            const finish = finishEvent();
            const titled = accumulatedUsd > 0 ? { ...value, openRouterUsd: accumulatedUsd } : value;
            return finish
              ? { value: titled, finish, model: value.model, tokens }
              : { value: titled, model: value.model, tokens };
          } catch (fallbackErr: unknown) {
            if (isBillingAdmissionError(fallbackErr)) throw fallbackErr;
            return fail(
              new AggregateError(
                [err, fallbackErr],
                'llm.chatStructured failed with primary and fallback structured models',
              ),
            );
          }
        }
      },
    );
  });
}

export interface StreamChatInput<TTools extends ToolSet> {
  /**
   * Feature stage of this stream. The caller settles stream cost itself and
   * passes the same stage to its settlement.
   */
  stage: AiStage;
  /** Calls that resend the same history share this, so they reach one host's prompt cache. */
  cacheKey?: string;
  instructions: string;
  messages: ModelMessage[];
  tools: TTools;
  /** Override the configured agent model for this call. */
  model?: string;
  /** Hard cap on tool-call rounds. Defaults to `DEFAULT_AGENT_MAX_STEPS`. */
  maxSteps?: number;
  /** Optional completion-token ceiling for the current presentation surface. */
  maxOutputTokens?: number;
  /** Forwarded to streamText.onEnd for usage/audit logging. */
  onEnd?: Parameters<typeof streamText>[0]['onEnd'];
  /**
   * Forwarded to streamText.onStepEnd. Each completed model call reports its
   * own usage here, including when a later step errors before `onEnd`.
   */
  onStepEnd?: Parameters<typeof streamText>[0]['onStepEnd'];
  /** Forwarded to streamText.toolApproval for in-chat execute_* gates. */
  toolApproval?: Parameters<typeof streamText>[0]['toolApproval'];
  /** Forwarded to streamText.onError for provider/stream failures. */
  onError?: Parameters<typeof streamText>[0]['onError'];
  onAbort?: Parameters<typeof streamText>[0]['onAbort'];
  /**
   * AbortSignal wired to the request lifecycle. The AI SDK propagates it to
   * the underlying OpenRouter fetch, so a client disconnect stops billing
   * for tokens we'll never deliver. Pass `req.signal` from Next.js route
   * handlers.
   */
  abortSignal?: AbortSignal;
}

/**
 * Streaming, tool-using chat against OpenRouter (OpenAI-compatible). Mirrors
 * `chatStructured`'s env-gating, model-pinning, deps-injectable shape, but
 * returns a `StreamTextResult` so the caller can pipe it into a Response.
 *
 * Tests inject `deps.model` (typically a MockLanguageModelV3 with a `doStream`
 * implementation). When unset, the function builds a provider from env
 * (`OPENROUTER_API_KEY`, `OPENROUTER_BASE_URL`). Use this for `/api/chat` —
 * tool calls happen between streamed text chunks and the UI shows progress
 * for each one.
 */
export function streamChat<TTools extends ToolSet>(
  input: StreamChatInput<TTools>,
  deps: ChatDeps = {},
): StreamTextResult<TTools, never, never> {
  const modelId = input.model ?? resolveAgentModelId();
  const metadata = { operation: 'llm.streamChat', model: modelId };
  let model: LanguageModel;
  try {
    model = deps.model ?? buildOpenRouterLanguageModel(modelId, deps);
  } catch (err) {
    throw new TimelineAiError(metadata, err);
  }
  const args: Parameters<typeof streamText>[0] = {
    model,
    instructions: input.instructions,
    messages: input.messages,
    tools: input.tools,
    stopWhen: isStepCount(input.maxSteps ?? DEFAULT_AGENT_MAX_STEPS),
    providerOptions: withLangSmithProviderOptions(
      openRouterModelFallbackOptions(modelId, input.cacheKey),
      {
        name: 'llm.streamChat',
        model: modelId,
        metadata: {
          operation: 'stream_chat',
          stage: input.stage,
          max_steps: input.maxSteps ?? DEFAULT_AGENT_MAX_STEPS,
          requested_model_id: modelId,
          fallback_model_ids: streamChatFallbackModelIds(modelId).join(','),
        },
      },
    ),
  };
  if (input.maxOutputTokens !== undefined) args.maxOutputTokens = input.maxOutputTokens;
  if (input.onEnd) args.onEnd = input.onEnd;
  if (input.onAbort) args.onAbort = input.onAbort;
  if (input.onStepEnd) args.onStepEnd = input.onStepEnd;
  if (input.toolApproval) args.toolApproval = input.toolApproval;
  if (input.onError) {
    args.onError = (event) => {
      input.onError?.({ ...event, error: callbackSafeTimelineAiError(metadata, event.error) });
    };
  }
  if (input.abortSignal) args.abortSignal = input.abortSignal;
  return streamText(args) as unknown as StreamTextResult<TTools, never, never>;
}

function callbackSafeTimelineAiError(
  metadata: TimelineAiErrorMetadata,
  err: unknown,
): TimelineAiError {
  const wrapped = toTimelineAiError(metadata, err);
  const { cause: _cause, ...withoutCause } = wrapped as TimelineAiError & { cause?: unknown };
  return Object.assign(new Error(wrapped.message), withoutCause, {
    name: wrapped.name,
    stack: wrapped.stack,
  }) as TimelineAiError;
}

export { resolveAgentModelId };
