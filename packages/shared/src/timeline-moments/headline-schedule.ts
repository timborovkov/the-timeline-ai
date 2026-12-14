import { CONVERSATION_REVIEW_DEBOUNCE_MS } from '#src/conversation-review/index.js';
import type { TimelineMomentFamily } from '#src/timeline-moments/assignment.js';

/** Work moments settle quickly; chat sessions wait out the conversation quiet window. */
const WORK_HEADLINE_DELAY_MS = 60_000;

/** Families whose deterministic titles already state the outcome exactly. */
const DETERMINISTIC_FAMILIES = new Set<TimelineMomentFamily>(['github_ci', 'github_commits']);

export function timelineMomentHeadlineDelayMs(family: TimelineMomentFamily): number | null {
  if (DETERMINISTIC_FAMILIES.has(family)) return null;
  return family === 'chat_session' || family === 'slack_thread'
    ? CONVERSATION_REVIEW_DEBOUNCE_MS
    : WORK_HEADLINE_DELAY_MS;
}
