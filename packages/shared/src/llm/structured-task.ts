import type { z } from 'zod';

import { rethrowBillingAdmission } from '#src/billing/errors.js';
import {
  chatStructured,
  type ChatDeps,
  type ChatStructuredInput,
  type ChatStructuredResult,
} from '#src/llm/chat.js';

/**
 * One small background model job: a fixed stage, model, schema and
 * instructions. Untrusted source text in the prompt goes through
 * `fenceExternalText`.
 */
export type StructuredTask<TSchema extends z.ZodType> = Omit<
  ChatStructuredInput<TSchema>,
  'prompt' | 'abortSignal'
>;

export interface StructuredTaskDeps extends ChatDeps {
  /** Replaces the model call; tests and evals inject it. */
  chatStructured?: typeof chatStructured | undefined;
}

/** Stored with model output so a new model or prompt version invalidates it. */
export function modelPromptVersion(model: string, promptVersion: string): string {
  return `${model}@${promptVersion}`;
}

export async function runStructuredTask<TSchema extends z.ZodType>(
  task: StructuredTask<TSchema>,
  input: { prompt: string; abortSignal?: AbortSignal | undefined },
  deps: StructuredTaskDeps = {},
): Promise<ChatStructuredResult<TSchema>> {
  const { chatStructured: override, ...chatDeps } = deps;
  return (override ?? chatStructured)(
    {
      ...task,
      prompt: input.prompt,
      ...(input.abortSignal ? { abortSignal: input.abortSignal } : {}),
    },
    chatDeps,
  );
}

/**
 * Billing admission errors always leave the job so the worker can delay it;
 * any other model failure gets the caller's deterministic fallback.
 */
export async function withModelFallback<T>(
  work: () => Promise<T>,
  fallback: (error: unknown) => T | Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    rethrowBillingAdmission(error);
    return fallback(error);
  }
}
