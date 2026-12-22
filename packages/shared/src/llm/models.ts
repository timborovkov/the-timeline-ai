export type ModelCapability =
  | 'chat'
  | 'structured'
  | 'tools'
  | 'vision'
  | 'file'
  | 'audio'
  | 'video'
  | 'embedding'
  | 'transcription';

export type ModelPrivacyMode = 'zdr_required' | 'retained_no_training_exception';

export interface RetainedNoTrainingDisclosureSource {
  label: string;
  href: string;
  statement: string;
}

export interface RetainedNoTrainingDisclosure {
  openRouter: RetainedNoTrainingDisclosureSource;
  upstream: RetainedNoTrainingDisclosureSource;
}

/**
 * Bump whenever the hosted OpenRouter model/privacy contract changes. Keep
 * deployment evidence and public copy aligned with this exact version after
 * the key and account settings have been reviewed.
 */
export const TIMELINE_AI_PRIVACY_POLICY_VERSION = '2026-12-18' as const;

export interface TimelineModelConfig {
  id: string;
  provider: 'openrouter';
  privacyMode: ModelPrivacyMode;
  retainedNoTrainingDisclosure?: RetainedNoTrainingDisclosure;
  contextWindowTokens?: number;
  embeddingDimensions?: number;
  capabilities: readonly ModelCapability[];
}

export const TIMELINE_MODELS = {
  extraction: {
    id: 'deepseek/deepseek-v4.1-flash',
    provider: 'openrouter',
    privacyMode: 'zdr_required',
    contextWindowTokens: 1_048_576,
    capabilities: ['chat', 'structured', 'tools'],
  },
  suggestions: {
    // Event and conversation suggestions only. Document suggestions and object cleanup stay on
    // extraction: their stored model version decides reprocessing, and they were not benchmarked.
    id: 'qwen/qwen4-35b-a3b',
    provider: 'openrouter',
    privacyMode: 'zdr_required',
    contextWindowTokens: 1_048_576,
    capabilities: ['chat', 'structured', 'tools'],
  },
  structuredFallback: {
    id: 'deepseek/deepseek-v4-pro-0813',
    provider: 'openrouter',
    privacyMode: 'zdr_required',
    contextWindowTokens: 1_048_576,
    capabilities: ['chat', 'structured', 'tools'],
  },
  agent: {
    // Dated snapshot: beat the undated alias on the held-out agent benchmark at lower cost.
    id: 'deepseek/deepseek-v4.1-flash-1017',
    provider: 'openrouter',
    privacyMode: 'zdr_required',
    contextWindowTokens: 1_048_576,
    capabilities: ['chat', 'structured', 'tools'],
  },
  summarization: {
    id: 'deepseek/deepseek-v4.1-flash',
    provider: 'openrouter',
    privacyMode: 'zdr_required',
    contextWindowTokens: 1_048_576,
    capabilities: ['chat', 'structured', 'tools'],
  },
  taskCategorization: {
    // Only pin to pass every held-out task-category release gate run, at the lowest listed cost.
    id: 'qwen/qwen4-35b-a3b',
    provider: 'openrouter',
    privacyMode: 'zdr_required',
    contextWindowTokens: 1_048_576,
    capabilities: ['chat', 'structured'],
  },
  vision: {
    id: 'google/gemini-3.8-flash',
    provider: 'openrouter',
    privacyMode: 'zdr_required',
    contextWindowTokens: 1_048_576,
    capabilities: ['chat', 'structured', 'tools', 'vision', 'file', 'audio', 'video'],
  },
  embedding: {
    id: 'openai/text-embedding-3-small',
    provider: 'openrouter',
    privacyMode: 'zdr_required',
    contextWindowTokens: 8_192,
    embeddingDimensions: 1536,
    capabilities: ['embedding'],
  },
  transcription: {
    // Open-weight, served only by OpenRouter ZDR endpoints. Picked from public English and
    // multilingual WER benchmarks; the multilingual corpus gate has not been run against it.
    id: 'nvidia/nemotron-3.5-transcribe',
    provider: 'openrouter',
    privacyMode: 'zdr_required',
    capabilities: ['transcription'],
  },
} as const satisfies Record<string, TimelineModelConfig>;

/**
 * Every embedding model that may still own Qdrant points. Vector deletes must cover each
 * one until a re-embed retires the older model's points; append the outgoing id here when
 * the active embedding model changes.
 */
export const EMBEDDING_MODELS_WITH_POINTS: readonly string[] = [
  ...new Set<string>([TIMELINE_MODELS.embedding.id, 'openai/text-embedding-3-small']),
];

export type TimelineModelRole = keyof typeof TIMELINE_MODELS;

export function timelineModelEntries(): readonly [TimelineModelRole, TimelineModelConfig][] {
  return Object.entries(TIMELINE_MODELS) as [TimelineModelRole, TimelineModelConfig][];
}

/**
 * Chat history budgets are absolute token counts, not fractions of the agent model's context
 * window. Every turn resends the history, so cost grows with it, and a long unfocused transcript
 * degrades answers well before a large window fills. Past `triggerTokens` the older turns are
 * summarized and the most recent `keepRecentTokens` stay verbatim.
 */
export const DEFAULT_CHAT_MEMORY = {
  triggerTokens: 60_000,
  keepRecentTokens: 20_000,
  maxRequestMessages: 500,
  summaryMaxOutputTokens: 1200,
} as const;

export const DEFAULT_LLM_CONTEXT = {
  maxInputFraction: 0.8,
  reservedOutputTokens: 4_000,
} as const;

export function estimateTextTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

export function inputTokenBudgetFor(
  model: Pick<TimelineModelConfig, 'contextWindowTokens'>,
  opts: {
    fraction?: number;
    reservedOutputTokens?: number;
  } = {},
): number {
  const contextWindow = model.contextWindowTokens ?? 128_000;
  const fraction = opts.fraction ?? DEFAULT_LLM_CONTEXT.maxInputFraction;
  const reservedOutputTokens =
    opts.reservedOutputTokens ?? DEFAULT_LLM_CONTEXT.reservedOutputTokens;
  return Math.max(1, Math.floor(contextWindow * fraction) - reservedOutputTokens);
}

export function truncateTextToTokenBudget(text: string, maxTokens: number): string {
  if (estimateTextTokens(text) <= maxTokens) return text;
  return cutText(text, Math.max(1, maxTokens * 4));
}

/** Caps prompt text at `maxChars`, marking a cut with an ellipsis. */
export function truncateText(text: string, maxChars: number): string {
  return text.length <= maxChars ? text : cutText(text, maxChars);
}

function cutText(text: string, maxChars: number): string {
  return `${text.slice(0, Math.max(1, maxChars - 1))}…`;
}
