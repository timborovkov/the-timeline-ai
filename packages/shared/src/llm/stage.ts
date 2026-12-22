/**
 * Stable `domain.stage` name of one model call, such as `suggestion.draft`.
 * The usage ledger records it so spend and fallback rate can be read per
 * feature. Renaming a stage splits its billing history.
 */
export type AiStage = `${string}.${string}`;
