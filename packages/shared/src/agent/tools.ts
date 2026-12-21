import type { ToolSet } from 'ai';

import { capabilityAllowed, capabilityTool } from '#src/agent/tool-policy.js';
import { boardsTools } from '#src/agent/tools/boards.js';
import { calendarTools } from '#src/agent/tools/calendar.js';
import {
  type AgentToolContext,
  type AgentToolDefinition,
  type AgentToolErrorReporter,
  type AgentToolOptions,
  type ChatToolGroup,
} from '#src/agent/tools/define.js';
import { documentsTools } from '#src/agent/tools/documents.js';
import { integrationsTools } from '#src/agent/tools/integrations.js';
import { objectsTools } from '#src/agent/tools/objects.js';
import { pinsTools } from '#src/agent/tools/pins.js';
import { proposalsTools } from '#src/agent/tools/proposals.js';
import { timelineTools } from '#src/agent/tools/timeline.js';
import { workspaceTools } from '#src/agent/tools/workspace.js';
import { childLogger } from '#src/logger.js';
import { StaleWorkspaceStateError } from '#src/mutation-errors.js';
import { withQdrantOperation, QdrantUnavailableError } from '#src/qdrant/operation.js';
import { type TeamScope } from '#src/team-scope.js';

export {
  type AgentApprovalDecisionObservation,
  type AgentToolContext,
  type AgentApprovalDecisionReporter,
  type AgentProposalOrigin,
  type AgentToolErrorReporter,
  type AgentToolOptions,
  type ChatToolGroup,
} from '#src/agent/tools/define.js';
export { CHAT_TOOL_GROUPS } from '#src/agent/tools/define.js';
export { userApprovalForTools, type AgentToolMode } from '#src/agent/tool-policy.js';

const log = childLogger('agent:tools');

// Sorted by name so every request lists tools in the same order, keeping the
// provider's prompt prefix cacheable.
const AGENT_TOOLS: readonly AgentToolDefinition[] = [
  ...workspaceTools,
  ...pinsTools,
  ...objectsTools,
  ...boardsTools,
  ...timelineTools,
  ...proposalsTools,
  ...documentsTools,
  ...integrationsTools,
  ...calendarTools,
].sort((left, right) => left.name.localeCompare(right.name));

/** Tools web chat offers for a keyword group, from each tool's declared groups. */
export function chatToolNames(group: ChatToolGroup): string[] {
  return AGENT_TOOLS.filter((tool) => tool.groups.includes(group)).map((tool) => tool.name);
}

/**
 * Runs one tool for a surface with its own error contract (hosted MCP): input
 * validation and tool failures throw instead of becoming model-facing errors.
 */
export function executeAgentTool(
  name: string,
  ctx: AgentToolContext,
  raw: unknown,
): Promise<unknown> {
  const tool = AGENT_TOOLS.find((candidate) => candidate.name === name);
  if (!tool) throw new Error(`Unknown agent tool: ${name}`);
  return tool.execute(ctx, raw);
}

async function safe<T>(
  label: string,
  fn: () => Promise<T>,
  onToolError?: AgentToolErrorReporter,
  sanitizeError?: (err: unknown) => unknown,
): Promise<T | { error: string }> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof StaleWorkspaceStateError) return { error: `stale_state: ${err.message}` };
    if (err instanceof QdrantUnavailableError) {
      return {
        error: err.outcomeUnknown
          ? 'operation_outcome_unknown: Could not confirm whether the change completed. Check current state before retrying.'
          : 'retrieval_unavailable: Evidence could not be retrieved. Tell the user search is temporarily unavailable; this is not evidence that no matching information exists.',
      };
    }
    const safeError = sanitizeError?.(err) ?? err;
    log.error({ err: safeError, tool: label }, 'tool failed');
    onToolError?.(safeError, { tool: label });
    return { error: 'tool_failed' };
  }
}

/**
 * Build the agent's tool set bound to a single `TeamScope`. The scope is
 * constructed from `(db, activeTeamId, sessionUserId)` server-side — the
 * LLM never sees a teamId, and tool input schemas have no teamId field.
 * Every tool is a thin wrapper over one `withTeam` method.
 *
 * Team isolation is enforced by construction: tools cannot reach a different
 * team because they don't accept one. Hostile inputs (cross-team event_ids,
 * entity_ids leaked from URLs, alias collisions) resolve to `null` or `[]`
 * at the SQL layer via the visibility filter baked into `withTeam`.
 *
 * Errors are caught and returned as `{ error }` rather than thrown — keeps
 * the stream alive so the agent can recover or report failure with a
 * citation-aware message.
 */
export function buildAgentTools(scope: TeamScope, options: AgentToolOptions = {}): ToolSet {
  const ctx = { scope, options, currentDate: options.currentDate ?? new Date() };
  return Object.fromEntries(
    AGENT_TOOLS.filter((tool) => capabilityAllowed(tool.capability, options)).map(
      ({ name, groups: _groups, execute, ...definition }) => [
        name,
        capabilityTool({
          ...definition,
          execute: (raw: unknown) =>
            safe(
              name,
              () =>
                withQdrantOperation({ signal: options.abortSignal }, () => execute(ctx, raw), name),
              options.onToolError,
              options.sanitizeError,
            ),
        }).definition,
      ],
    ),
  );
}
