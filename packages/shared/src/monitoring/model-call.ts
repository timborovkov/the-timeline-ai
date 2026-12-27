import type { AiTokenUsage } from '#src/billing/openrouter-usage.js';

/**
 * What one background model call cost. Holds labels and counts only: this leaves
 * the process as telemetry, so never add prompts, answers, names or workspace ids.
 */
export interface ModelCallRecord {
  stage: string;
  model: string | undefined;
  eventSource: string | undefined;
  startedAt: number;
  endedAt: number;
  ok: boolean;
  /** Missing when the provider reported none, as for some failed calls. */
  tokens: AiTokenUsage | undefined;
  costUsd: number;
}

let observer: ((record: ModelCallRecord) => void) | undefined;

/** Lets the process that owns telemetry receive every metered model call. */
export function observeModelCalls(next: ((record: ModelCallRecord) => void) | undefined): void {
  observer = next;
}

export function reportModelCall(record: ModelCallRecord): void {
  try {
    observer?.(record);
  } catch {
    // Telemetry must not fail a model call that has already been paid for.
  }
}
