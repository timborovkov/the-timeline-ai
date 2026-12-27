import { randomUUID } from 'node:crypto';

import * as agent from '@timeline/shared/agent';
import { bucketAnalyticsCount } from '@timeline/shared/analytics';
import { askBillingUserMessage } from '@timeline/shared/billing';
import {
  CHAT_CONTEXT_TRAIL_MAX,
  chatContextPrompt,
  parseChatContextTrail,
  pinnedObjectIdFromContext,
} from '@timeline/shared/chat-context';
import { getEnv } from '@timeline/shared/env';
import { UUID_RE } from '@timeline/shared/identifiers';
import * as llm from '@timeline/shared/llm';
import { childLogger } from '@timeline/shared/logger';
import * as rateLimit from '@timeline/shared/rate-limit';
import { withTeam } from '@timeline/shared/team-scope';
import {
  convertToModelMessages,
  createUIMessageStream,
  createUIMessageStreamResponse,
  safeValidateUIMessages,
  toUIMessageStream,
  type ModelMessage,
  type ToolSet,
  type UIMessage,
} from 'ai';
import { z } from 'zod';

import { messageText, titleChatSession } from '@/app/api/chat/chat-title';
import {
  filterToolSet,
  hasExplicitPinMutationIntent,
  omittedNativeToolGroups,
  selectAgentToolGroups,
  selectedNativeToolNames,
} from '@/app/api/chat/chat-tool-selection';
import { deterministicChatEnabled, deterministicChatResponse } from '@/app/api/chat/e2e-fake';
import { handoffProvenance } from '@/app/api/chat/handoff-provenance';
import { resolveActiveTeam } from '@/lib/active-team';
import { trackProductEventBestEffort } from '@/lib/analytics';
import { auth } from '@/lib/auth';
import { modelChatMessages } from '@/lib/chat-session';
import { saveChatTurn, type ChatSaveResult } from '@/lib/chat-turn-save';
import { dashboardContextSchema } from '@/lib/dashboard-chat-context';
import { db } from '@/lib/db';
import {
  payloadTooLargeResponse,
  readCappedTextBody,
  REQUEST_BODY_LIMITS,
} from '@/lib/request-body';
import { reportCaughtError, reportHandledEvent } from '@/lib/sentry-report';

/**
 * Phase 6 — agent chat endpoint. Phase 8 wires session persistence on top.
 *
 * Node runtime: tools need DB + Qdrant + OpenRouter access, none of which run
 * on Edge. Per-team scope is constructed from the authenticated session +
 * the user's active team; the agent never sees a teamId, and tool input
 * schemas have no teamId field. Hostile inputs (cross-team event ids, alias
 * collisions) resolve to null at the SQL layer.
 *
 * Persistence (Phase 8): when the request includes `sessionId`, the
 * endpoint validates it belongs to the team and appends the latest user
 * turn + final assistant turn to `chat_messages` on `onEnd`. If
 * `sessionId` is absent, the endpoint auto-creates one and returns the new
 * id via the `x-tl-session-id` response header so the client can pin
 * subsequent turns to the same row.
 *
 * Returns 503 when OPENROUTER_API_KEY is unset so the UI can render
 * "chat unavailable" rather than throw.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const log = childLogger('web:api:chat');

const contextTrailSchema = z.array(z.unknown()).max(CHAT_CONTEXT_TRAIL_MAX);

const reportChatAgentToolError: agent.AgentToolErrorReporter = (err, context) => {
  reportCaughtError(err, {
    surface: 'api',
    operation: 'chat_agent_tool_call',
    tags: { tool: context.tool },
  });
};

const chatRequestSchema = z.object({
  // Accept the structurally-validated UI messages from @ai-sdk/react useChat.
  // We re-validate before forwarding to the model.
  messages: z.array(z.unknown()).max(llm.DEFAULT_CHAT_MEMORY.maxRequestMessages),
  // Phase 8: optional persistence target. UUID-shape pre-checked here; the
  // scope helper re-verifies the session belongs to the team before write.
  sessionId: z.string().regex(UUID_RE).optional(),
  // Explicit opt-in to start a new persisted session. We intentionally do
  // NOT auto-create on bare requests: today's `useChat` UI re-POSTs the
  // full transcript every turn without a sessionId, so silent auto-create
  // would write one chat_sessions row per user message — useless data
  // until the sidebar UI starts pinning a session id. When the sidebar
  // lands it sends `startNewSession: true` on the first turn, receives the
  // new id via the `x-tl-session-id` response header, and echoes that
  // sessionId on subsequent turns. Until then, bare requests stream but
  // don't persist.
  startNewSession: z.boolean().optional(),
  // Optional object to pin a fresh session to (e.g. "ask about this deal"
  // from /app/objects/[id]). Only honored when startNewSession is true;
  // ignored otherwise. When sessionId is set, the session's existing
  // pinnedEntityId stays authoritative.
  pinnedEntityId: z.string().regex(UUID_RE).optional(),
  dashboardContext: dashboardContextSchema.optional(),
  contextTrail: contextTrailSchema.optional(),
});

function firstUserMessageWithText(messages: UIMessage[]): UIMessage | null {
  return (
    messages.find((message) => message.role === 'user' && messageText(message).length > 0) ?? null
  );
}

function dashboardContextExtraLines(
  context: z.infer<typeof dashboardContextSchema> | undefined,
): string[] {
  if (!context) return [];
  const lines: string[] = [];
  if (context.search && Object.keys(context.search).length > 0) {
    lines.push(`- query_params: ${JSON.stringify(context.search)}`);
  }
  if (context.calendarDate) lines.push(`- calendar_date: ${context.calendarDate}`);
  if (context.calendarView) lines.push(`- calendar_view: ${context.calendarView}`);
  return lines;
}

function dashboardContextPrompt(
  context: z.infer<typeof dashboardContextSchema> | undefined,
  trail: ReturnType<typeof parseChatContextTrail>,
): string | null {
  const fromTrail = chatContextPrompt(trail);
  const extras = dashboardContextExtraLines(context);
  if (fromTrail) {
    return extras.length > 0
      ? `${fromTrail}\nCURRENT VIEW DETAILS:\n${extras.join('\n')}`
      : fromTrail;
  }
  if (!context) return null;
  const entries: [string, string | undefined][] = [
    ['route', context.pathname],
    ['surface', context.routeKind],
    ['object_id', context.objectId],
    ['task_id', context.taskId],
    ['board_id', context.boardId],
    ['board_item_id', context.boardItemId],
    ['calendar_event_id', context.calendarEventId],
    ['calendar_date', context.calendarDate],
    ['calendar_view', context.calendarView],
    ['document_id', context.documentId],
    ['meeting_id', context.meetingId],
    ['timeline_event_id', context.timelineEventId],
    ['timeline_moment_id', context.timelineMomentId],
  ];
  const lines = entries
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== '')
    .map(([key, value]) => `- ${key}: ${value}`);
  if (context.search && Object.keys(context.search).length > 0) {
    lines.push(`- query_params: ${JSON.stringify(context.search)}`);
  }
  if (lines.length === 0) return null;
  return [
    'DASHBOARD CONTEXT:',
    'The user opened chat from the dashboard surface below. Use it to interpret phrases like "this object", "this board", "here", or "current page". Do not treat this context as verified data; use tools before making claims.',
    'For how-to, setup, connections, or "where do I…" questions, use search_app_guide and get_app_route, then link the matching dashboard or /help page.',
    ...lines,
  ].join('\n');
}

/**
 * Puts the current view on the latest user message, not in the system prompt: it changes as
 * the user navigates, and anything after a changed byte misses the provider's prompt cache.
 */
function withDashboardContext(messages: ModelMessage[], contextPrompt: string): ModelMessage[] {
  const text = `<dashboard_context>\n${contextPrompt}\n</dashboard_context>`;
  const index = messages.map((message) => message.role).lastIndexOf('user');
  const latest = messages[index];
  // Compression can fold the only user message into the summary.
  if (latest?.role !== 'user') return [{ role: 'user', content: text }, ...messages];
  const content =
    typeof latest.content === 'string'
      ? [{ type: 'text' as const, text: latest.content }]
      : latest.content;
  return [
    ...messages.slice(0, index),
    { ...latest, content: [{ type: 'text', text }, ...content] },
    ...messages.slice(index + 1),
  ];
}

function tokenUsage(usage: unknown): {
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
} {
  if (!usage || typeof usage !== 'object') return {};
  const record = usage as Record<string, unknown>;
  const inputTokens =
    typeof record.inputTokens === 'number'
      ? record.inputTokens
      : typeof record.promptTokens === 'number'
        ? record.promptTokens
        : undefined;
  const outputTokens =
    typeof record.outputTokens === 'number'
      ? record.outputTokens
      : typeof record.completionTokens === 'number'
        ? record.completionTokens
        : undefined;
  const totalTokens = typeof record.totalTokens === 'number' ? record.totalTokens : undefined;
  const details = record.inputTokenDetails as Record<string, unknown> | null | undefined;
  const cachedInputTokens =
    typeof details?.cacheReadTokens === 'number' ? details.cacheReadTokens : undefined;
  return { inputTokens, cachedInputTokens, outputTokens, totalTokens };
}

export async function POST(req: Request): Promise<Response> {
  const session = await auth();
  if (!session?.user) {
    return Response.json({ ok: false, error: 'unauthenticated' }, { status: 401 });
  }
  const env = getEnv();
  // Both keys are required: OpenRouter for the model, Qdrant for
  // search_timeline. Without Qdrant, the agent would call search_timeline,
  // hit a thrown getQdrantClient(), get back { error: 'tool_failed' }, then
  // retry until the step cap. Better to fail fast with a UI-readable error
  // before spending model tokens.
  if (!env.OPENROUTER_API_KEY || !env.QDRANT_URL) {
    return Response.json({ ok: false, error: 'chat_unconfigured' }, { status: 503 });
  }

  let parsedBody: unknown;
  try {
    const body = await readCappedTextBody(req, REQUEST_BODY_LIMITS.chat);
    if (body.tooLarge) return payloadTooLargeResponse();
    parsedBody = JSON.parse(body.text) as unknown;
  } catch {
    return Response.json({ ok: false, error: 'invalid_json' }, { status: 400 });
  }
  const parsed = chatRequestSchema.safeParse(parsedBody);
  if (!parsed.success) {
    return Response.json(
      { ok: false, error: parsed.error.issues[0]?.message ?? 'invalid_input' },
      { status: 400 },
    );
  }

  // Also accept `?session=<uuid>` as a fallback so deep-linked clients that
  // can't yet propagate the sessionId in the request body still hit the
  // right persistence row. Body wins if both are set.
  if (!parsed.data.sessionId) {
    const querySessionId = new URL(req.url).searchParams.get('session');
    if (querySessionId && UUID_RE.test(querySessionId)) {
      parsed.data.sessionId = querySessionId;
    }
  }

  const { active } = await resolveActiveTeam(session.user.id);
  if (!active) {
    return Response.json({ ok: false, error: 'no_active_team' }, { status: 400 });
  }

  const scope = withTeam(db, active.teamId, session.user.id);
  // requireMembership runs at first scope query, but check eagerly here so
  // a forged active-team cookie surfaces as 403 before we touch OpenRouter.
  try {
    await scope.requireMembership();
  } catch {
    return Response.json({ ok: false, error: 'not_a_member' }, { status: 403 });
  }

  const rl = await rateLimit.checkRateLimit({
    key: rateLimit.rateLimitKey('chat', 'user', session.user.id),
    ...rateLimit.RATE_LIMITS.aiChat,
  });
  if (!rl.ok) {
    return Response.json(
      { ok: false, error: 'rate_limited' },
      { status: 429, headers: { 'Retry-After': String(Math.ceil(rl.retryAfterMs / 1000)) } },
    );
  }

  // Resolve the chat session, three cases:
  //   1. sessionId provided        → validate + persist into it.
  //   2. startNewSession: true     → create a new session, return id via header.
  //   3. neither                   → stream without persistence (UI hasn't
  //                                  opted into the session model yet).
  // See the schema comment above for why bare requests do NOT auto-create.
  let sessionId = parsed.data.sessionId;
  let shouldTitleSession = false;
  let saveUnavailable = false;
  if (sessionId) {
    // Validate the session belongs to this team. 404 (not 403) is the
    // canonical "no resource here" — it doesn't distinguish "wrong team"
    // from "no such id," so cross-team session-id probing reveals nothing.
    // Cheap metadata check — confirm team ownership and whether a prior
    // failed title attempt needs retrying, without loading the full
    // `chat_messages` list on every turn.
    const titleStatus = await scope.objects.chatSessionTitleStatus(sessionId);
    if (!titleStatus.exists) {
      return Response.json({ ok: false, error: 'session_not_found' }, { status: 404 });
    }
    shouldTitleSession = titleStatus.needsTitle;
  } else if (parsed.data.startNewSession) {
    try {
      const contextTrail = parseChatContextTrail(parsed.data.contextTrail);
      const created = await scope.objects.createChatSession({
        pinnedEntityId:
          parsed.data.pinnedEntityId ?? pinnedObjectIdFromContext(contextTrail) ?? null,
        contextTrail,
      });
      sessionId = created.id;
      shouldTitleSession = created.title === null;
    } catch (err) {
      // Pinned object not in this team / bad uuid. Fall back to no
      // persistence rather than refuse the chat.
      saveUnavailable = true;
      log.warn({ err }, 'chat session create failed');
      reportCaughtError(err, { surface: 'api', operation: 'chat_session_create' });
    }
  }

  // Validate UIMessages BEFORE convertToModelMessages so a malformed client
  // (or attacker poking the endpoint) gets a clean 400 instead of an
  // unhandled rejection on the streaming path. The zod gate above only
  // checked "array with length <= 50"; this checks each message's shape.
  const validation = await safeValidateUIMessages<UIMessage>({
    messages: parsed.data.messages,
  });
  if (!validation.success) {
    return Response.json({ ok: false, error: 'invalid_messages' }, { status: 400 });
  }
  const uiMessages = validation.data;
  const continuation = uiMessages.at(-1);
  const hasApprovalDecisions =
    continuation?.role === 'assistant' &&
    continuation.parts.some((part) => 'state' in part && part.state === 'approval-responded');
  const earlierDecision = uiMessages
    .slice(0, -1)
    .some((message) =>
      message.parts.some((part) => 'state' in part && part.state === 'approval-responded'),
    );
  if (earlierDecision || (continuation?.role === 'assistant' && !hasApprovalDecisions)) {
    return Response.json({ ok: false, error: 'approval_no_longer_available' }, { status: 409 });
  }
  if (
    continuation?.role === 'user' &&
    !continuation.parts.some(
      (part) => (part.type === 'text' && part.text.trim().length > 0) || part.type === 'file',
    )
  ) {
    return Response.json({ ok: false, error: 'invalid_user_message' }, { status: 400 });
  }
  const expectedRevision = { current: null as string | null };
  const approvalClaim =
    hasApprovalDecisions && sessionId
      ? { messageId: continuation.id, claimId: randomUUID(), sessionId }
      : null;
  if (hasApprovalDecisions) {
    if (!sessionId)
      return Response.json({ ok: false, error: 'approval_session_required' }, { status: 409 });
    try {
      const claim = await scope.objects.claimChatApprovals(
        sessionId,
        continuation,
        approvalClaim?.claimId,
      );
      uiMessages[uiMessages.length - 1] = claim.message;
      expectedRevision.current = claim.revision;
    } catch {
      return Response.json({ ok: false, error: 'approval_no_longer_available' }, { status: 409 });
    }
  } else if (sessionId) {
    try {
      expectedRevision.current = await scope.objects.chatTurnRevision(sessionId);
    } catch {
      return Response.json({ ok: false, error: 'session_not_found' }, { status: 404 });
    }
  }
  const titleSourceMessage = firstUserMessageWithText(uiMessages);
  const latestUserMessage = [...uiMessages].reverse().find((m) => m.role === 'user') ?? null;

  // E2E deterministic chat has its own scoped retrieval path and does not use
  // the production agent's identity, calendar, or prompt context. Return it
  // immediately after the same auth, membership, rate-limit, session, and
  // message-validation gates so a cold server does not delay its session-id
  // response header on unrelated context lookups.
  if (deterministicChatEnabled()) {
    return deterministicChatResponse({
      scope,
      sessionId,
      latestUserMessage,
      titleSourceMessage,
      shouldTitleSession,
      saveUnavailable,
      expectedRevision: expectedRevision.current,
      freshTurn: uiMessages.length === 1,
    });
  }

  const contextTrail = parseChatContextTrail(parsed.data.contextTrail);
  const latestQuestion = messageText(latestUserMessage);
  const toolSelection = selectAgentToolGroups({
    question: latestQuestion,
    recentMessages: uiMessages.slice(-6),
    dashboardContext: parsed.data.dashboardContext,
    contextTrail,
  });
  const prepared = await agent.prepareAgentTurn({
    scope,
    deliverySurface: 'web',
    conversationId: sessionId,
    userName: session.user.name ?? session.user.email ?? 'a teammate',
    teamNameFallback: active.teamName,
    tools: {
      onToolError: reportChatAgentToolError,
      onApprovalDecision: ({ decision, itemCount, isBulk }) => {
        trackProductEventBestEffort(
          { kind: 'user', userId: session.user.id, teamId: active.teamId },
          'approval_decision_submitted',
          {
            decision,
            itemCountBucket: bucketAnalyticsCount(itemCount),
            isBulk,
          },
        );
      },
      allowPinMutations: hasExplicitPinMutationIntent(latestQuestion),
    },
    selectTools: (nativeTools) =>
      filterToolSet(nativeTools, selectedNativeToolNames(toolSelection.groups)),
    billingStages: ['agent.memory_compress', 'agent.title'],
    onBillingError: (phase, err, billingOperationId) => {
      log.warn({ err, teamId: active.teamId, billingOperationId }, `chat billing ${phase} failed`);
    },
  });
  if (!prepared.ok) {
    return Response.json({ ok: false, error: 'no_active_team' }, { status: 400 });
  }
  const { turn } = prepared;
  if (sessionId && contextTrail.length > 0) {
    await scope.objects.mergeChatSessionContextTrail(sessionId, contextTrail);
  }
  const contextPrompt = dashboardContextPrompt(parsed.data.dashboardContext, contextTrail);
  const selectedNativeToolCount = Object.keys(turn.tools).length;
  const omittedNativeToolCount = Math.max(
    0,
    Object.keys(turn.nativeTools).length - selectedNativeToolCount,
  );
  const checkpointedTools = checkpointApprovalTools(
    turn.tools,
    turn.toolApproval,
    scope,
    approvalClaim,
    expectedRevision,
  );

  // One conversion per client message so the history summary can name the last message it covers.
  // Equivalent to converting the whole list: modelChatMessages already drops pending approvals.
  const memoryTurns = await Promise.all(
    modelChatMessages(uiMessages).map(async (message) => ({
      id: message.id,
      messages: await convertToModelMessages([message]),
    })),
  );
  const modelId = llm.resolveAgentModelId();
  const reserved = await turn.reserveBilling();
  if (!reserved.ok) {
    const status = reserved.error === 'security_blocked' ? 403 : 402;
    return Response.json(
      {
        ok: false,
        error: reserved.error,
        message: askBillingUserMessage(reserved.error),
      },
      { status },
    );
  }
  const { billing } = reserved;
  if (req.signal.aborted) {
    await billing.release();
    return Response.json({ ok: false, error: 'aborted' }, { status: 499 });
  }

  let memory: Awaited<ReturnType<typeof llm.compressMessagesForContext>>;
  try {
    memory = await llm.compressMessagesForContext({
      turns: memoryTurns,
      storedSummary: sessionId ? await scope.objects.latestChatMemorySummary(sessionId) : null,
      model: () => llm.buildOpenRouterLanguageModel(llm.TIMELINE_MODELS.summarization.id),
    });
  } catch (err) {
    await billing.release();
    throw err;
  }
  if (memory.newSummary) {
    billing.addStageUsd('agent.memory_compress', memory.openRouterUsd);
    log.info(
      {
        teamId: active.teamId,
        userId: session.user.id,
        sessionId: sessionId ?? null,
        estimatedTokens: memory.estimatedTokens,
        keptTurns: memory.keptTurns,
        summarizedTurns: memory.summarizedTurns,
      },
      'chat history compressed',
    );
  }

  // The signal can change while awaiting context compression.
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
  if (req.signal.aborted) {
    await billing.settle(modelId);
    return Response.json({ ok: false, error: 'aborted' }, { status: 499 });
  }

  // The "latest user turn" is the trailing user message in the array. We
  // persist only the delta (this user turn + the new assistant turn),
  // because useChat re-sends the full transcript every request and the
  // earlier user turns were persisted on their respective calls.
  trackProductEventBestEffort(
    { kind: 'user', userId: session.user.id, teamId: active.teamId },
    'chat_message_sent',
    {
      persisted: Boolean(sessionId),
      messageCountBucket: bucketAnalyticsCount(uiMessages.length),
    },
  );
  log.info(
    {
      promptVersion: agent.AGENT_PROMPT_VERSION,
      teamId: active.teamId,
      userId: session.user.id,
      sessionId: sessionId ?? null,
      toolGroups: toolSelection.groups,
      selectedNativeToolCount,
      omittedNativeToolCount,
    },
    'chat agent tools selected',
  );

  let completionMetadata: Record<string, unknown> = {};
  const result = billing.stream({
    stage: 'agent.turn',
    instructions: turn.instructions,
    messages: contextPrompt
      ? withDashboardContext(memory.messages, contextPrompt)
      : memory.messages,
    tools: checkpointedTools,
    ...(turn.toolApproval ? { toolApproval: turn.toolApproval } : {}),
    model: modelId,
    maxSteps: llm.DEFAULT_AGENT_MAX_STEPS,
    // Propagate client disconnects to OpenRouter so we stop paying for
    // tokens nobody will see. Without this, a user navigating away mid-
    // stream still runs the model to completion.
    abortSignal: req.signal,
    onAbort: ({ steps }) => billing.settleAborted(steps, modelId),
    onError: (e) => {
      if (isAiStreamAbort(e.error)) return;
      void billing.settleOrRelease(modelId);
      reportHandledEvent({
        message: 'chat_stream_ai_provider_error',
        surface: 'api',
        operation: 'chat_stream',
        tags: {
          requestedModel: modelId,
          fallbackModels: llm.streamChatFallbackModelIds(modelId).join(','),
          ...aiStreamErrorTags(e.error),
        },
      });
    },
    onEnd: async (e) => {
      const modelAttribution = llm.streamChatModelAttribution(e, modelId);
      if (!req.signal.aborted && shouldTitleSession && sessionId) {
        try {
          billing.addStageUsd(
            'agent.title',
            await titleChatSession({ scope, sessionId, titleSourceMessage }),
          );
        } catch (err) {
          log.warn(
            { err, sessionId, teamId: active.teamId, userId: session.user.id },
            'chat title update failed',
          );
          reportCaughtError(err, { surface: 'background', operation: 'chat_title_update' });
        }
      }
      await billing.settle(modelAttribution.responseModelId || modelId);
      const answerText = 'text' in e && typeof e.text === 'string' ? e.text : '';
      const toolObservability = agent.summarizeAgentToolObservations({
        observations: turn.toolObservations,
        selection: {
          selectedToolGroups: toolSelection.groups,
          omittedToolGroups: omittedNativeToolGroups(toolSelection.groups),
          selectedNativeToolCount,
          omittedNativeToolCount,
        },
      });
      turn.logCompletion(log, 'chat completion', {
        sessionId: sessionId ?? null,
        ...modelAttribution,
        rawChars: answerText.length,
        deliveredChars: answerText.length,
        removedReferences: 0,
        truncated: false,
        usage: e.usage,
        toolObservability,
      });
      trackProductEventBestEffort(
        { kind: 'user', userId: session.user.id, teamId: active.teamId },
        'agent_answer_generated',
        {
          persisted: Boolean(sessionId),
          modelId: modelAttribution.responseModelId,
          requestedModelId: modelAttribution.requestedModelId,
          fallbackModelIds: modelAttribution.fallbackModelIds,
          toolCountBucket: bucketAnalyticsCount(
            'toolCalls' in e && Array.isArray(e.toolCalls) ? e.toolCalls.length : 0,
          ),
          promptVersion: agent.AGENT_PROMPT_VERSION,
          ...tokenUsage(e.usage),
        },
      );
      completionMetadata = {
        tool_observability: toolObservability,
        finish_reason: 'finishReason' in e ? e.finishReason : undefined,
        usage: e.usage,
        prompt_version: agent.AGENT_PROMPT_VERSION,
      };
    },
  });

  const response = createUIMessageStreamResponse({
    stream: createUIMessageStream({
      execute: ({ writer }) => {
        writer.merge(
          toUIMessageStream({
            stream: result.stream,
            originalMessages: uiMessages,
            generateMessageId: randomUUID,
            messageMetadata: ({ part }) =>
              part.type === 'finish' && turn.answerEvidence.snapshot().length > 0
                ? { answerEvidence: turn.answerEvidence.snapshot() }
                : undefined,
            onEnd: async ({ responseMessage, isContinuation, isAborted, isCancelled }) => {
              if (!responseMessage.id || !responseMessage.parts.length) return;
              if (!sessionId) {
                if (saveUnavailable)
                  writer.write({
                    type: 'data-turn-save',
                    transient: true,
                    data: { status: 'unavailable', sessionId: null } satisfies ChatSaveResult,
                  });
                return;
              }
              const result = await saveChatTurn({
                scope,
                sessionId,
                expectedRevision: expectedRevision.current,
                replace: isContinuation,
                turn: {
                  userMessage: isContinuation ? null : latestUserMessage,
                  assistantMessage: responseMessage,
                  metadata: {
                    ...completionMetadata,
                    ...(memory.newSummary && { memory_summary: memory.newSummary }),
                    interrupted: isAborted || Boolean(isCancelled),
                    handoff_provenance: handoffProvenance(
                      responseMessage,
                      uiMessages.length === 1 && !isContinuation && !isAborted && !isCancelled,
                    ),
                  },
                  ...(approvalClaim && { approvalClaimId: approvalClaim.claimId }),
                },
              });
              writer.write({ type: 'data-turn-save', transient: true, data: result });
            },
          }),
        );
      },
    }),
  });
  // Surface the (possibly auto-created) session id so the client can pin
  // subsequent turns to this row. Header form is read-only metadata —
  // doesn't conflict with the AI-SDK stream body.
  if (sessionId) response.headers.set('x-tl-session-id', sessionId);
  return response;
}

function checkpointApprovalTools(
  tools: ToolSet,
  approvals: Record<string, 'user-approval'> | undefined,
  scope: ReturnType<typeof withTeam>,
  claim: { messageId: string; claimId: string; sessionId: string } | null,
  expectedRevision: { current: string | null },
): ToolSet {
  if (!approvals) return tools;
  const checkpointed = { ...tools };
  for (const name of Object.keys(approvals)) {
    const definition = tools[name];
    if (!definition?.execute) continue;
    const execute = definition.execute;
    checkpointed[name] = {
      ...definition,
      execute: async (input, options) => {
        if (!claim || options.abortSignal?.aborted)
          return { error: 'approval_no_longer_available' };
        const key = {
          messageId: claim.messageId,
          claimId: claim.claimId,
          toolCallId: options.toolCallId,
        };
        const started = await scope.objects.startChatApprovalStep(claim.sessionId, key, {
          name,
          input,
        });
        if (started === null) return { error: 'approval_no_longer_available' };
        expectedRevision.current = started;
        const output: unknown = await execute(input, options);
        const result = output as { ok?: boolean; error?: unknown } | null;
        const rejection =
          typeof result?.error === 'string' &&
          (result.error === 'stale_state' ||
            result.error === 'not_found' ||
            result.error.startsWith('stale_state:'));
        const status = result?.ok === true ? 'completed' : rejection ? 'failed' : 'needs-check';
        expectedRevision.current = await scope.objects.finishChatApprovalStep(
          claim.sessionId,
          key,
          status,
          output,
        );
        return output;
      },
    };
  }
  return checkpointed;
}

function aiStreamErrorTags(error: unknown): Record<string, string> {
  if (!error || typeof error !== 'object') return { reason: 'unknown' };
  const row = error as {
    timelineAi?: unknown;
    operation?: unknown;
    model?: unknown;
    causeName?: unknown;
  };
  if (row.timelineAi !== true) {
    const reason = error instanceof Error ? error.name : typeof error;
    return { reason };
  }
  const causeName = typeof row.causeName === 'string' ? row.causeName : undefined;
  return Object.fromEntries(
    Object.entries({
      reason: causeName ?? 'TimelineAiError',
      aiOperation: typeof row.operation === 'string' ? row.operation : undefined,
      aiModel: typeof row.model === 'string' ? row.model : undefined,
      aiCauseName: causeName,
    }).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  );
}

function isAiStreamAbort(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const row = error as { causeName?: unknown; name?: unknown };
  return row.causeName === 'AbortError' || row.name === 'AbortError';
}
