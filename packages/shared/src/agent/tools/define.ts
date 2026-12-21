import type { z } from 'zod';

import type { AgentToolCapability, AgentToolMode } from '#src/agent/tool-policy.js';
import type {
  TaskProposalBatchClassifier,
  TaskProposalClassifier,
} from '#src/task-categories/proposal.js';
import type { TeamScope } from '#src/team-scope.js';

export type AgentToolErrorReporter = (err: unknown, context: { tool: string }) => void;

export interface AgentApprovalDecisionObservation {
  decision: 'accepted' | 'rejected' | 'revised';
  itemCount: number;
  isBulk: boolean;
}

export type AgentApprovalDecisionReporter = (observation: AgentApprovalDecisionObservation) => void;

export interface AgentProposalOrigin {
  surface: string;
  actorKind: 'team_agent';
  mcpOutboundKeyId?: string;
}

export interface AgentToolOptions {
  onToolError?: AgentToolErrorReporter | undefined;
  onApprovalDecision?: AgentApprovalDecisionReporter | undefined;
  sanitizeError?: ((err: unknown) => unknown) | undefined;
  toolMode?: AgentToolMode | undefined;
  proposalOrigin?: AgentProposalOrigin | undefined;
  classifyTaskCategories?: TaskProposalBatchClassifier | undefined;
  classifyTaskCategory?: TaskProposalClassifier | undefined;
  allowPinMutations?: boolean | undefined;
  /** Trusted request clock used by relative calendar/time reads. */
  currentDate?: Date | undefined;
  abortSignal?: AbortSignal | undefined;
}

/** What every tool run sees instead of closure state. */
export interface AgentToolContext {
  scope: TeamScope;
  options: AgentToolOptions;
  currentDate: Date;
}

/** Keyword groups web chat uses to send a per-turn subset of tools. */
export const CHAT_TOOL_GROUPS = [
  'core',
  'guide',
  'objects',
  'objectMemory',
  'suggestions',
  'boards',
  'documents',
  'calendar',
  'approvals',
  'actions',
  'integrations',
  'pins',
] as const;

export type ChatToolGroup = (typeof CHAT_TOOL_GROUPS)[number];

type ToolPolicy =
  | { capability: 'mutation'; userApproval: 'required' | 'none' }
  | { capability: Exclude<AgentToolCapability, 'mutation'>; userApproval?: never };

type AgentToolSpec<S extends z.ZodType> = ToolPolicy & {
  name: string;
  description: string;
  inputSchema: S;
  /** Web chat groups that offer the tool; none keeps it off web chat. */
  groups: readonly ChatToolGroup[];
  run: (ctx: AgentToolContext, input: z.output<S>) => unknown;
};

export type AgentToolDefinition = ToolPolicy & {
  name: string;
  description: string;
  inputSchema: z.ZodType;
  groups: readonly ChatToolGroup[];
  /** Validates the raw model input against `inputSchema`, then runs the tool. */
  execute: (ctx: AgentToolContext, raw: unknown) => Promise<unknown>;
};

export function defineAgentTool<S extends z.ZodType>({
  run,
  ...tool
}: AgentToolSpec<S>): AgentToolDefinition {
  return {
    ...tool,
    execute: async (ctx, raw) => await run(ctx, tool.inputSchema.parse(raw)),
  };
}

export function proposalMetadata(
  options: AgentToolOptions,
  metadata: Record<string, unknown> = {},
): Record<string, unknown> {
  const origin = options.proposalOrigin;
  return {
    ...metadata,
    ...(origin
      ? {
          origin_surface: origin.surface,
          origin_actor_kind: origin.actorKind,
          ...(origin.mcpOutboundKeyId ? { mcp_outbound_key_id: origin.mcpOutboundKeyId } : {}),
        }
      : {}),
  };
}
