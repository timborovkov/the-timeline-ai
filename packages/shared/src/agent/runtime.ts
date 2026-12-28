import type { ToolSet } from 'ai';

import { createAnswerEvidenceCollector } from '#src/agent/answer-evidence.js';
import { instrumentAgentTools, type AgentToolObservation } from '#src/agent/observability.js';
import {
  resolveAgentPresentation,
  type AgentPresentationProfile,
} from '#src/agent/presentation.js';
import { AGENT_PROMPT_VERSION, buildSystemPrompt } from '#src/agent/system-prompt.js';
import { buildAgentTools, userApprovalForTools, type AgentToolOptions } from '#src/agent/tools.js';
import {
  askOperationId,
  mapAskBillingError,
  releaseBillingReservation,
  reserveAskAi,
  settleAskAiFromOpenRouterUsd,
  type AskBillingError,
} from '#src/billing/admission.js';
import {
  addAiTokenUsage,
  aiTokenUsageFromFinishEvent,
  openRouterUsdCostFromFinishEvent,
  openRouterUsdForCompletedStream,
  type AiTokenUsage,
  type OpenRouterFinishEvent,
} from '#src/billing/openrouter-usage.js';
import { streamChat, type ChatDeps, type StreamChatInput } from '#src/llm/chat.js';
import type { AiStage } from '#src/llm/stage.js';
import type { Logger } from '#src/logger.js';
import type { TeamScope } from '#src/team-scope.js';
import { workspaceTimeContext } from '#src/time/index.js';

const PROPOSAL_ONLY_INSTRUCTIONS = `SYNTHETIC TEAM AGENT MODE:\nThis requester is not a verified human member. You may read team-visible workspace data and create new team-visible approval-queue proposals, but you cannot revise existing proposals, use personal pins, request in-chat approval, or mutate canonical workspace state. For this mode only, when the request explicitly asks to create or change workspace state, use the matching available suggest_* or propose_* tool instead of the full-member execute_* path described in Rule 7. Clearly say that the proposal did not change canonical state and a human teammate must review it.`;

export interface PrepareAgentTurnInput {
  scope: TeamScope;
  /** Billing and presentation surface: `web`, `mcp`, or an external chat provider. */
  deliverySurface: string;
  /** Id of the ongoing conversation; its turns then share one provider prompt cache. */
  conversationId?: string | undefined;
  /** Prompt display name. Defaults to the identity context name, then "a teammate". */
  userName?: string | undefined;
  /** Team name to use when the scope has no team row; without it the turn ends as `no_team`. */
  teamNameFallback?: string | undefined;
  currentDate?: Date | undefined;
  /** Tool authority and callbacks; the turn supplies its own clock. */
  tools: Omit<AgentToolOptions, 'currentDate'>;
  /** Narrows the mode's tool set before instrumentation. */
  selectTools?: ((nativeTools: ToolSet) => ToolSet) | undefined;
  /** Auxiliary stages itemized on the turn's billing row, zero when unused. */
  billingStages?: readonly AiStage[] | undefined;
  /** Billing settle and release failures never fail the turn; the adapter logs them. */
  onBillingError?:
    ((phase: 'settle' | 'release', err: unknown, operationId: string) => void) | undefined;
}

export interface AgentTurn {
  presentation: AgentPresentationProfile;
  /** System prompt: static rules first, the request's session block last. */
  instructions: string;
  /** Every tool the mode allows, before selection and instrumentation. */
  nativeTools: ToolSet;
  /** Selected tools, instrumented for observability and answer evidence. */
  tools: ToolSet;
  toolApproval: Record<string, 'user-approval'> | undefined;
  toolObservations: AgentToolObservation[];
  answerEvidence: ReturnType<typeof createAnswerEvidenceCollector>;
  /** Holds Ask capacity for the turn; every later model call is settled through the result. */
  reserveBilling(): Promise<
    { ok: true; billing: AgentTurnBilling } | { ok: false; error: AskBillingError }
  >;
  logCompletion(log: Logger, message: string, fields: Record<string, unknown>): void;
}

export interface AgentTurnBilling {
  /** `streamChat` whose completed step and stream costs count toward this turn. */
  stream<TTools extends ToolSet>(
    input: StreamChatInput<TTools>,
    deps?: ChatDeps,
  ): ReturnType<typeof streamChat<TTools>>;
  /** Adds completed usage of an auxiliary call (title, memory compression). */
  addStageUsd(stage: AiStage, usd: number): void;
  /** True once any provider usage was recorded, settled or not. */
  hasUsage(): boolean;
  totalUsd(): number;
  /** Tokens of every completed step, including the part served from prompt cache. */
  tokens(): AiTokenUsage | undefined;
  settle(
    model?: string,
    options?: { providerUsageIncomplete?: boolean; answerUndelivered?: boolean },
  ): Promise<void>;
  /** Settles completed steps of an aborted stream; their finish payloads may be missing. */
  settleAborted(steps: readonly OpenRouterFinishEvent[], model?: string): Promise<void>;
  release(): Promise<void>;
  /** For a turn that failed without an answer: any AI cost is kept, the turn is not counted. */
  settleOrRelease(model?: string): Promise<void>;
}

/**
 * The shared part of every agent turn: context load, system prompt, the tool
 * set for the requester's mode, and one billing reservation that settles every
 * model call of the turn. Surfaces stream, present, and persist the answer.
 */
export async function prepareAgentTurn(
  input: PrepareAgentTurnInput,
): Promise<{ ok: true; turn: AgentTurn } | { ok: false; error: 'no_team' }> {
  const { scope } = input;
  const team = await scope.timeline.team();
  const teamName = team?.name ?? input.teamNameFallback;
  if (teamName === undefined) return { ok: false, error: 'no_team' };
  const [calendarSettings, currentUser] = await Promise.all([
    scope.calendar.getCalendarSettings(),
    scope.timeline.currentUserIdentityContext(),
  ]);
  const currentDate = input.currentDate ?? new Date();
  const presentation = resolveAgentPresentation(input.deliverySurface);
  const instructions = buildSystemPrompt({
    teamName,
    userName: input.userName ?? currentUser.name ?? 'a teammate',
    currentUser,
    currentDate,
    presentation,
    workspaceTime: workspaceTimeContext(calendarSettings.defaultTimezone, currentDate),
    modeInstructions:
      input.tools.toolMode === 'proposal_only' ? PROPOSAL_ONLY_INSTRUCTIONS : undefined,
  });
  const nativeTools = buildAgentTools(scope, { ...input.tools, currentDate });
  const toolObservations: AgentToolObservation[] = [];
  const answerEvidence = createAnswerEvidenceCollector();
  const tools = instrumentAgentTools(
    input.selectTools ? input.selectTools(nativeTools) : nativeTools,
    (observation) => {
      toolObservations.push(observation);
    },
    answerEvidence.observe,
  );
  let billing: AgentTurnBilling | undefined;
  return {
    ok: true,
    turn: {
      presentation,
      instructions,
      nativeTools,
      tools,
      toolApproval: userApprovalForTools(tools),
      toolObservations,
      answerEvidence,
      reserveBilling: async () => {
        const operationId = askOperationId(input.deliverySurface);
        const reserved = await reserveAskAi(scope.billing, {
          operationId,
          deliverySurface: input.deliverySurface,
        });
        if (!reserved.ok) return { ok: false, error: mapAskBillingError(reserved.code) };
        billing = createTurnBilling(scope, operationId, input);
        return { ok: true, billing };
      },
      logCompletion: (log, message, fields) => {
        log.info(
          {
            promptVersion: AGENT_PROMPT_VERSION,
            teamId: scope.teamId,
            userId: scope.userId,
            presentation,
            ...fields,
            openRouterUsd: billing?.totalUsd() ?? 0,
            tokens: billing?.tokens(),
          },
          message,
        );
      },
    },
  };
}

function createTurnBilling(
  scope: TeamScope,
  operationId: string,
  input: PrepareAgentTurnInput,
): AgentTurnBilling {
  // Settled usage, plus usage of completed steps whose stream has not finished.
  let openRouterUsd = 0;
  let streamedOpenRouterUsd = 0;
  let tokens: AiTokenUsage | undefined;
  const stageUsd: Partial<Record<AiStage, number>> = Object.fromEntries(
    (input.billingStages ?? []).map((stage) => [stage, 0]),
  );
  let finalized = false;
  const completeStream = (finishEvent?: OpenRouterFinishEvent) => {
    const usd = openRouterUsdForCompletedStream(
      finishEvent
        ? { stepUsd: streamedOpenRouterUsd, finishEvent }
        : { stepUsd: streamedOpenRouterUsd },
    );
    openRouterUsd += usd;
    streamedOpenRouterUsd = 0;
    return usd;
  };
  const settle: AgentTurnBilling['settle'] = async (model, options) => {
    if (finalized) return;
    completeStream();
    finalized = true;
    try {
      await settleAskAiFromOpenRouterUsd(scope.billing, {
        operationId,
        openRouterUsd,
        deliverySurface: input.deliverySurface,
        stage: 'agent.turn',
        stageUsd,
        ...(options?.providerUsageIncomplete ? { providerUsageIncomplete: true } : {}),
        ...(options?.answerUndelivered ? { answerUndelivered: true } : {}),
        ...(model ? { model } : {}),
      });
    } catch (err) {
      // Keep the reservation so a later settle of the same operation id can
      // charge completed OpenRouter work. Releasing here restores wallet
      // headroom while the provider call stays unpaid.
      input.onBillingError?.('settle', err, operationId);
    }
  };
  const release = async () => {
    if (finalized) return;
    finalized = true;
    await releaseBillingReservation(scope.billing, operationId).catch((err: unknown) => {
      input.onBillingError?.('release', err, operationId);
    });
  };
  const hasUsage = () => openRouterUsd + streamedOpenRouterUsd > 0;
  return {
    stream: (request, deps) =>
      streamChat(
        {
          // Without a conversation, the steps of this turn still resend each other's prefix.
          cacheKey: input.conversationId ? `conversation:${input.conversationId}` : operationId,
          ...request,
          onStepEnd: (step) => {
            streamedOpenRouterUsd += openRouterUsdCostFromFinishEvent(step);
            tokens = addAiTokenUsage(tokens, aiTokenUsageFromFinishEvent(step));
            return request.onStepEnd?.(step);
          },
          onEnd: (event) => {
            const usd = completeStream(event);
            if (request.stage in stageUsd) {
              stageUsd[request.stage] = (stageUsd[request.stage] ?? 0) + usd;
            }
            return request.onEnd?.(event);
          },
        },
        deps,
      ),
    addStageUsd: (stage, usd) => {
      stageUsd[stage] = (stageUsd[stage] ?? 0) + usd;
      openRouterUsd += usd;
    },
    hasUsage,
    totalUsd: () => openRouterUsd,
    tokens: () => tokens,
    settle,
    settleAborted: async (steps, model) => {
      // Settle only after the SDK has drained completed steps. The abort can
      // arrive before the final step's usage callback.
      streamedOpenRouterUsd = Math.max(
        streamedOpenRouterUsd,
        steps.reduce((total, step) => total + openRouterUsdCostFromFinishEvent(step), 0),
      );
      await settle(model, { providerUsageIncomplete: true });
    },
    release,
    settleOrRelease: async (model) => {
      if (hasUsage()) await settle(model, { answerUndelivered: true });
      else await release();
    },
  };
}
