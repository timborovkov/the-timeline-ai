import { expect, vi } from '@timeline/test-support';
import { beforeEach, describe, it } from 'bun:test';
/**
 * Route-handler tests for `/api/chat`. Agent/tool implementations own their
 * own behavior; this route owns auth/config/rate gates, session persistence
 * decisions, UI-message validation, scoped tool construction, stream response
 * metadata, and non-fatal failure handling.
 */

const fakes = vi.hoisted(() => ({
  fakeAuth: vi.fn(),
  fakeResolveActiveTeam: vi.fn(),
  fakeGetEnv: vi.fn(),
  fakeRequireMembership: vi.fn(),
  fakeCheckRateLimit: vi.fn(),
  fakeTeam: vi.fn(),
  fakeCurrentUserIdentityContext: vi.fn(),
  fakeChatSessionExists: vi.fn(),
  fakeChatSessionTitleStatus: vi.fn(),
  fakeCreateChatSession: vi.fn(),
  fakeMergeChatSessionContextTrail: vi.fn(),
  fakeListChatSessions: vi.fn(),
  fakeSetChatSessionTitle: vi.fn(),
  fakeSetUniqueChatSessionTitle: vi.fn(),
  fakeListObjects: vi.fn(),
  fakeGetCalendarSettings: vi.fn(),
  fakeListCalendarEvents: vi.fn(),
  fakeBuildSystemPrompt: vi.fn(),
  fakeResolveAgentPresentation: vi.fn(),
  fakeBuildAgentTools: vi.fn(),
  fakeInstrumentAgentTools: vi.fn(),
  fakeSummarizeAgentToolObservations: vi.fn(),
  fakeWorkspaceTimeContext: vi.fn(),
  fakeSafeValidateUIMessages: vi.fn(),
  fakeConvertToModelMessages: vi.fn(),
  fakeResolveAgentModelId: vi.fn(),
  fakeBuildOpenRouterLanguageModel: vi.fn(),
  fakeCompressMessagesForContext: vi.fn(),
  fakeChatStructured: vi.fn(),
  fakeStreamChat: vi.fn(),
  fakePersistChatTurn: vi.fn(),
  fakeChatTurnRevision: vi.fn(),
  fakeLatestChatMemorySummary: vi.fn(),
  fakeClaimChatApprovals: vi.fn(),
  fakeStartChatApprovalStep: vi.fn(),
  fakeFinishChatApprovalStep: vi.fn(),
  fakeCreateUIMessageStream: vi.fn(),
  fakeCreateUIMessageStreamResponse: vi.fn(),
  fakeToUIMessageStream: vi.fn(),
  fakeLoggerWarn: vi.fn(),
  fakeLoggerInfo: vi.fn(),
  fakeReportCaughtError: vi.fn(),
  fakeReportHandledEvent: vi.fn(),
  fakeOpenRouterUsdCost: vi.fn((_event: unknown) => 0),
  fakeReserveAskAi: vi.fn(),
  fakeSettleAskAi: vi.fn(),
  fakeReleaseBillingReservation: vi.fn(),
}));

// The shared agent turn runtime imports its collaborators from their defining
// modules, so the fakes replace those modules rather than the package barrels.
function sharedModule(barrel: string, file: string): string {
  return new URL(`./${file}.ts`, import.meta.resolve(barrel)).href;
}

await vi.mock(
  import.meta.resolve('@/lib/auth'),
  () => ({ auth: fakes.fakeAuth }),
  () => import('@/lib/auth'),
);
await vi.mock(
  import.meta.resolve('@/lib/active-team'),
  () => ({ resolveActiveTeam: fakes.fakeResolveActiveTeam }),
  () => import('@/lib/active-team'),
);
await vi.mock(
  import.meta.resolve('@/lib/db'),
  () => ({ db: {} }),
  () => import('@/lib/db'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/env'),
  () => ({ getEnv: fakes.fakeGetEnv }),
  () => import('@timeline/shared/env'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/logger'),
  () => ({
    childLogger: () => ({ info: fakes.fakeLoggerInfo, warn: fakes.fakeLoggerWarn }),
  }),
  () => import('@timeline/shared/logger'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/rate-limit'),
  () => ({
    RATE_LIMITS: { aiChat: { limit: 5, windowMs: 60_000 } },
    checkRateLimit: fakes.fakeCheckRateLimit,
    rateLimitKey: (...parts: string[]) => parts.join(':'),
  }),
  () => import('@timeline/shared/rate-limit'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/team-scope'),
  () => ({
    withTeam: (_db: unknown, teamId: string, userId: string) => ({
      teamId,
      userId,
      requireMembership: fakes.fakeRequireMembership,
      billing: {},
      timeline: {
        team: fakes.fakeTeam,
        currentUserIdentityContext: fakes.fakeCurrentUserIdentityContext,
      },
      objects: {
        persistChatTurn: fakes.fakePersistChatTurn,
        chatTurnRevision: fakes.fakeChatTurnRevision,
        latestChatMemorySummary: fakes.fakeLatestChatMemorySummary,
        claimChatApprovals: fakes.fakeClaimChatApprovals,
        startChatApprovalStep: fakes.fakeStartChatApprovalStep,
        finishChatApprovalStep: fakes.fakeFinishChatApprovalStep,
        chatSessionExists: fakes.fakeChatSessionExists,
        chatSessionTitleStatus: fakes.fakeChatSessionTitleStatus,
        createChatSession: fakes.fakeCreateChatSession,
        mergeChatSessionContextTrail: fakes.fakeMergeChatSessionContextTrail,
        listChatSessions: fakes.fakeListChatSessions,
        setChatSessionTitle: fakes.fakeSetChatSessionTitle,
        setUniqueChatSessionTitle: fakes.fakeSetUniqueChatSessionTitle,
        listObjects: fakes.fakeListObjects,
      },
      calendar: {
        getCalendarSettings: fakes.fakeGetCalendarSettings,
        listCalendarEvents: fakes.fakeListCalendarEvents,
      },
    }),
  }),
  () => import('@timeline/shared/team-scope'),
);
await vi.mock(
  sharedModule('@timeline/shared/agent', 'system-prompt'),
  () => ({
    AGENT_PROMPT_VERSION: 'test-prompt-v1',
    buildSystemPrompt: fakes.fakeBuildSystemPrompt,
  }),
  () => import(sharedModule('@timeline/shared/agent', 'system-prompt')),
);
await vi.mock(
  sharedModule('@timeline/shared/agent', 'presentation'),
  async (original) => ({
    ...(await original<Record<string, unknown>>()),
    resolveAgentPresentation: fakes.fakeResolveAgentPresentation,
  }),
  () => import(sharedModule('@timeline/shared/agent', 'presentation')),
);
await vi.mock(
  sharedModule('@timeline/shared/agent', 'tools'),
  async (original) => ({
    ...(await original<Record<string, unknown>>()),
    buildAgentTools: fakes.fakeBuildAgentTools,
    userApprovalForTools: (tools: Record<string, unknown> = {}) => {
      const approval = Object.fromEntries(
        Object.keys(tools)
          .filter((name) => name.startsWith('execute_'))
          .map((name) => [name, 'user-approval' as const]),
      );
      return Object.keys(approval).length > 0 ? approval : undefined;
    },
  }),
  () => import(sharedModule('@timeline/shared/agent', 'tools')),
);
await vi.mock(
  sharedModule('@timeline/shared/agent', 'observability'),
  async (original) => ({
    ...(await original<Record<string, unknown>>()),
    instrumentAgentTools: fakes.fakeInstrumentAgentTools,
    summarizeAgentToolObservations: fakes.fakeSummarizeAgentToolObservations,
  }),
  () => import(sharedModule('@timeline/shared/agent', 'observability')),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/time'),
  () => ({
    workspaceTimeContext: fakes.fakeWorkspaceTimeContext,
  }),
  () => import('@timeline/shared/time'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/objects'),
  () => ({
    appendChatMessages: fakes.fakePersistChatTurn,
  }),
  () => import('@timeline/shared/objects'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/llm'),
  () => ({
    DEFAULT_AGENT_MAX_STEPS: 20,
    DEFAULT_CHAT_MEMORY: { maxRequestMessages: 50 },
    TIMELINE_MODELS: {
      agent: { contextWindowTokens: 128_000 },
      summarization: { id: 'summarizer-model' },
    },
    buildOpenRouterLanguageModel: fakes.fakeBuildOpenRouterLanguageModel,
    compressMessagesForContext: fakes.fakeCompressMessagesForContext,
    chatStructured: fakes.fakeChatStructured,
    resolveAgentModelId: fakes.fakeResolveAgentModelId,
    streamChatFallbackModelIds: (modelId: string) =>
      modelId === 'fallback-agent-model' ? [] : ['fallback-agent-model'],
    streamChatModelAttribution: (
      event: { model?: { modelId?: string }; response?: { modelId?: string } },
      requestedModelId?: string,
    ) => ({
      requestedModelId: requestedModelId ?? event.model?.modelId ?? 'agent-model',
      responseModelId: event.response?.modelId ?? event.model?.modelId ?? requestedModelId,
      fallbackModelIds: requestedModelId === 'fallback-agent-model' ? [] : ['fallback-agent-model'],
    }),
    streamChat: fakes.fakeStreamChat,
  }),
  () => import('@timeline/shared/llm'),
);
await vi.mock(
  sharedModule('@timeline/shared/llm', 'chat'),
  async (original) => ({
    ...(await original<Record<string, unknown>>()),
    streamChat: fakes.fakeStreamChat,
  }),
  () => import(sharedModule('@timeline/shared/llm', 'chat')),
);
await vi.mock(
  sharedModule('@timeline/shared/billing', 'admission'),
  async (original) => ({
    ...(await original<Record<string, unknown>>()),
    askOperationId: () => 'ask:web:test',
    reserveAskAi: fakes.fakeReserveAskAi,
    settleAskAiFromOpenRouterUsd: fakes.fakeSettleAskAi,
    releaseBillingReservation: fakes.fakeReleaseBillingReservation,
  }),
  () => import(sharedModule('@timeline/shared/billing', 'admission')),
);
await vi.mock(
  sharedModule('@timeline/shared/billing', 'openrouter-usage'),
  async (original) => ({
    ...(await original<Record<string, unknown>>()),
    openRouterUsdCostFromFinishEvent: fakes.fakeOpenRouterUsdCost,
    openRouterUsdForCompletedStream: (input: { stepUsd: number; finishEvent?: unknown }) => {
      const stepUsd = Number.isFinite(input.stepUsd) && input.stepUsd > 0 ? input.stepUsd : 0;
      const finishUsd = input.finishEvent ? fakes.fakeOpenRouterUsdCost(input.finishEvent) : 0;
      return Math.max(stepUsd, finishUsd);
    },
  }),
  () => import(sharedModule('@timeline/shared/billing', 'openrouter-usage')),
);
await vi.mock(
  import.meta.resolve('@/lib/sentry-report'),
  () => ({
    reportCaughtError: fakes.fakeReportCaughtError,
    reportHandledEvent: fakes.fakeReportHandledEvent,
  }),
  () => import('@/lib/sentry-report'),
);
await vi.mock(
  import.meta.resolve('ai'),
  async () => ({
    ...(await import('ai')),
    convertToModelMessages: fakes.fakeConvertToModelMessages,
    createUIMessageStream: fakes.fakeCreateUIMessageStream,
    createUIMessageStreamResponse: fakes.fakeCreateUIMessageStreamResponse,
    toUIMessageStream: fakes.fakeToUIMessageStream,
    safeValidateUIMessages: fakes.fakeSafeValidateUIMessages,
  }),
  () => import('ai'),
);

const { REQUEST_BODY_LIMITS } = await import('@/lib/request-body');

const { POST } = await import('./route.js');
const { POST: RETRY } = await import('./save/route.js');
const { openChatRecovery } = await import('@/lib/chat-turn-save');
const releaseBillingReservation = fakes.fakeReleaseBillingReservation;
const settleAskAiFromOpenRouterUsd = fakes.fakeSettleAskAi;

const TEAM_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const SESSION_ID = '33333333-3333-4333-8333-333333333333';
const PINNED_ID = '44444444-4444-4444-8444-444444444444';

const userMessage = { id: 'm1', role: 'user', parts: [{ type: 'text', text: 'What happened?' }] };
const followUpMessage = {
  id: 'm2',
  role: 'user',
  parts: [{ type: 'text', text: 'What changed since then?' }],
};
let capturedSaveChunks: { type: string; data?: unknown }[] = [];
let capturedUiEnd:
  | ((input: {
      responseMessage: unknown;
      isContinuation: boolean;
      isAborted: boolean;
    }) => Promise<void>)
  | null = null;
const CHAT_MEMORY_SUMMARY = {
  summary: 'Earlier the user asked about the launch.',
  coversThroughMessageId: 'm-earlier',
  model: 'summarizer',
  promptVersion: 'chat-memory-v1',
};

async function finishUi(text = 'Answer', parts: unknown[] = [], isContinuation = false) {
  await capturedUiEnd?.({
    responseMessage: {
      id: 'assistant-1',
      role: 'assistant',
      parts: [...parts, { type: 'text', text }],
    },
    isContinuation,
    isAborted: false,
  });
}
let capturedOnFinish: ((event: Record<string, unknown>) => void | Promise<void>) | null = null;
let capturedOnError: ((event: { error: unknown }) => void) | null = null;
let capturedOnStepEnd: ((step: Record<string, unknown>) => void) | null = null;
let capturedOnAbort:
  ((event: { steps: Record<string, unknown>[] }) => void | Promise<void>) | null = null;

function request(
  body: unknown,
  url = 'https://timeline.test/api/chat',
  init: RequestInit = {},
): Request {
  return new Request(url, {
    method: 'POST',
    body: JSON.stringify(body),
    ...init,
  });
}

function validBody(overrides: Record<string, unknown> = {}) {
  return { messages: [userMessage], ...overrides };
}

function streamResponse(body = 'chat stream'): Response {
  return new Response(body, { status: 200 });
}

interface TestStreamChunk {
  type?: unknown;
  toolName?: unknown;
  output?: unknown;
  delta?: unknown;
}

function isStreamBody(value: unknown): value is { chunks: TestStreamChunk[] } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'chunks' in value &&
    Array.isArray((value as { chunks?: unknown }).chunks)
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  capturedOnFinish = null;
  capturedUiEnd = null;
  capturedOnError = null;
  capturedOnStepEnd = null;
  capturedOnAbort = null;
  fakes.fakeOpenRouterUsdCost.mockReset();
  fakes.fakeOpenRouterUsdCost.mockImplementation(() => 0);
  delete process.env.E2E_DETERMINISTIC_CHAT;
  fakes.fakeAuth.mockResolvedValue({
    user: { id: USER_ID, name: 'Taylor', email: 'taylor@example.test' },
  });
  fakes.fakeResolveActiveTeam.mockResolvedValue({
    active: { teamId: TEAM_ID, teamName: 'Timeline E2E' },
  });
  fakes.fakeGetEnv.mockReturnValue({
    OPENROUTER_API_KEY: 'test-openrouter',
    QDRANT_URL: 'https://qdrant.test',
  });
  fakes.fakeRequireMembership.mockResolvedValue('member');
  fakes.fakeCheckRateLimit.mockResolvedValue({ ok: true, remaining: 4, retryAfterMs: 0 });
  fakes.fakeTeam.mockResolvedValue({ name: 'Team From Scope' });
  fakes.fakeCurrentUserIdentityContext.mockResolvedValue({
    userId: USER_ID,
    role: 'member',
    name: 'Taylor',
    email: 'taylor@example.test',
    person: null,
    facets: [],
  });
  fakes.fakeChatSessionExists.mockResolvedValue(true);
  fakes.fakeChatSessionTitleStatus.mockResolvedValue({ exists: true, needsTitle: false });
  fakes.fakeCreateChatSession.mockResolvedValue({ id: SESSION_ID, title: null });
  fakes.fakeMergeChatSessionContextTrail.mockResolvedValue([]);
  fakes.fakeListChatSessions.mockResolvedValue([]);
  fakes.fakeSetChatSessionTitle.mockResolvedValue(undefined);
  fakes.fakeSetUniqueChatSessionTitle.mockResolvedValue(undefined);
  fakes.fakeListObjects.mockImplementation((filter?: { type?: string }) =>
    filter?.type === 'task'
      ? Promise.resolve([
          {
            id: '55555555-5555-4555-8555-555555555555',
            type: 'task',
            canonicalName: 'Durable task',
            status: 'todo',
            stage: null,
            dueAt: null,
          },
        ])
      : Promise.resolve([
          {
            id: '66666666-6666-4666-8666-666666666666',
            type: 'project',
            canonicalName: 'Durable object',
            status: 'active',
            stage: 'review',
            dueAt: null,
          },
        ]),
  );
  fakes.fakeGetCalendarSettings.mockResolvedValue({ defaultTimezone: 'Europe/Tallinn' });
  fakes.fakeListCalendarEvents.mockResolvedValue([
    {
      id: '77777777-7777-4777-8777-777777777777',
      title: 'Durable calendar event',
      description: null,
      location: null,
      startAt: new Date('2026-06-09T00:00:00.000Z'),
      allDay: true,
    },
  ]);
  fakes.fakeWorkspaceTimeContext.mockReturnValue('Tallinn time');
  fakes.fakeBuildSystemPrompt.mockReturnValue('system prompt');
  fakes.fakeResolveAgentPresentation.mockReturnValue('web_rich');
  fakes.fakeBuildAgentTools.mockReturnValue({ search_timeline: { type: 'native' } });
  fakes.fakeInstrumentAgentTools.mockImplementation((tools: unknown) => tools);
  fakes.fakeSummarizeAgentToolObservations.mockImplementation(
    (input: { observations: unknown[]; selection?: unknown }) => ({
      toolObservations: input.observations,
      selection: input.selection ?? null,
      totalResultCount: 0,
      topArtifactRefs: [],
      warningCodes: [],
    }),
  );
  fakes.fakeSafeValidateUIMessages.mockResolvedValue({
    success: true,
    data: [userMessage],
  });
  fakes.fakeConvertToModelMessages.mockResolvedValue([{ role: 'user', content: 'What happened?' }]);
  fakes.fakeResolveAgentModelId.mockReturnValue('agent-model');
  fakes.fakeBuildOpenRouterLanguageModel.mockReturnValue({ model: 'summarizer' });
  fakes.fakeCompressMessagesForContext.mockResolvedValue({
    newSummary: null,
    messages: [{ role: 'user', content: 'What happened?' }],
    openRouterUsd: 0,
  });
  fakes.fakeChatStructured.mockResolvedValue({ object: { title: 'Generated chat title' } });
  fakes.fakeStreamChat.mockImplementation(
    (input: {
      onError?: (event: { error: unknown }) => void;
      onEnd?: (event: Record<string, unknown>) => void | Promise<void>;
      onStepEnd?: (step: Record<string, unknown>) => void;
      onAbort?: (event: { steps: Record<string, unknown>[] }) => void | Promise<void>;
    }) => {
      capturedOnError = input.onError ?? null;
      capturedOnFinish = input.onEnd ?? null;
      capturedOnStepEnd = input.onStepEnd ?? null;
      capturedOnAbort = input.onAbort ?? null;
      return { stream: { kind: 'chat' } };
    },
  );
  fakes.fakeReserveAskAi.mockResolvedValue({ ok: true });
  fakes.fakeSettleAskAi.mockResolvedValue(undefined);
  fakes.fakeReleaseBillingReservation.mockResolvedValue(undefined);
  fakes.fakePersistChatTurn.mockResolvedValue('saved');
  fakes.fakeChatTurnRevision.mockResolvedValue(null);
  fakes.fakeLatestChatMemorySummary.mockResolvedValue(null);
  fakes.fakeClaimChatApprovals.mockRejectedValue(new Error('Approval no longer available'));
  capturedSaveChunks = [];
  fakes.fakeCreateUIMessageStream.mockImplementation(
    (input: { execute: (args: unknown) => void | Promise<void> }) => {
      const chunks = capturedSaveChunks;
      const stream = { chunks, merged: false, ready: undefined as void | Promise<void> };
      stream.ready = input.execute({
        writer: {
          write: (chunk: (typeof chunks)[number]) => chunks.push(chunk),
          merge: () => {
            stream.merged = true;
          },
        },
      });
      return stream;
    },
  );
  fakes.fakeToUIMessageStream.mockImplementation((input: { onEnd: typeof capturedUiEnd }) => {
    capturedUiEnd = input.onEnd;
    return { kind: 'ui-stream' };
  });
  fakes.fakeCreateUIMessageStreamResponse.mockImplementation(
    ({
      stream,
    }: {
      stream: { chunks: unknown[]; merged: boolean; ready: void | Promise<void> };
    }) =>
      stream.merged
        ? streamResponse()
        : new Response(
            new ReadableStream({
              async start(controller) {
                await stream.ready;
                controller.enqueue(
                  new TextEncoder().encode(JSON.stringify({ chunks: stream.chunks })),
                );
                controller.close();
              },
            }),
            { status: 200 },
          ),
  );
});

describe('POST /api/chat', () => {
  it('rejects oversized JSON before parsing declared and chunked bodies', async () => {
    const cap = REQUEST_BODY_LIMITS.chat;
    const url = 'https://timeline.test/api/chat';
    const declared = new Request(url, {
      method: 'POST',
      body: '{',
      headers: { 'content-length': String(cap + 1) },
    });
    const chunked = new Request(url, {
      method: 'POST',
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(cap));
          controller.enqueue(new Uint8Array(1));
          controller.close();
        },
      }),
    });
    for (const req of [declared, chunked]) {
      const response = await POST(req);
      expect(response.status).toBe(413);
      await expect(response.json()).resolves.toEqual({ ok: false, reason: 'payload_too_large' });
    }
  });

  it('rejects historical decisions and unclaimed assistant continuations before inference', async () => {
    fakes.fakeSafeValidateUIMessages.mockImplementation(({ messages }: { messages: unknown }) =>
      Promise.resolve({ success: true, data: messages }),
    );
    const approved = {
      id: 'prior-assistant',
      role: 'assistant',
      parts: [
        {
          type: 'tool-execute_board_create',
          toolCallId: 'call-1',
          state: 'approval-responded',
          input: { name: 'CRM' },
          approval: { id: 'approval-1', approved: true },
        },
      ],
    };
    const historical = await POST(
      request(
        validBody({
          sessionId: SESSION_ID,
          messages: [
            approved,
            {
              id: 'empty-user',
              role: 'user',
              parts: [{ type: 'data-tool-history', data: { state: 'result-unavailable' } }],
            },
          ],
        }),
      ),
    );
    expect(historical.status).toBe(409);
    const pending = structuredClone(approved);
    Object.assign(required(pending.parts[0]), {
      state: 'approval-requested',
      approval: { id: 'approval-1' },
    });
    const replay = await POST(
      request(validBody({ sessionId: SESSION_ID, messages: [userMessage, pending] })),
    );
    expect(replay.status).toBe(409);
    expect(fakes.fakeStreamChat).not.toHaveBeenCalled();
  });

  it('uses the claimed server call and does not append a duplicate user on approval continuation', async () => {
    fakes.fakeSafeValidateUIMessages.mockImplementation(({ messages }: { messages: unknown }) =>
      Promise.resolve({ success: true, data: messages }),
    );
    const decision = {
      id: 'pending-assistant',
      role: 'assistant',
      parts: [
        {
          type: 'tool-execute_object_update',
          toolCallId: 'call-1',
          state: 'approval-responded',
          input: {
            entityId: PINNED_ID,
            field: 'status',
            expectedCurrentValue: 'open',
            newValue: 'done',
          },
          approval: { id: 'approval-1', approved: true },
        },
      ],
    };
    fakes.fakeClaimChatApprovals.mockResolvedValue({
      message: decision,
      revision: 'claimed-revision',
    });
    const calls: string[] = [];
    const mutation = vi.fn(() => {
      calls.push('execute');
      return Promise.resolve({ ok: false, error: 'stale_state' });
    });
    fakes.fakeStartChatApprovalStep.mockImplementation(() => {
      calls.push('start');
      return Promise.resolve('started-revision');
    });
    fakes.fakeFinishChatApprovalStep.mockImplementation(() => {
      calls.push('finish');
      return Promise.resolve('finished-revision');
    });
    fakes.fakeBuildAgentTools.mockReturnValue({ execute_object_update: { execute: mutation } });
    const response = await POST(
      request(validBody({ sessionId: SESSION_ID, messages: [userMessage, decision] })),
    );
    expect(response.status).toBe(200);
    const claim = fakes.fakeClaimChatApprovals.mock.calls[0] as
      [string, unknown, string] | undefined;
    const [sessionId, submitted, claimId] = claim ?? [];
    expect(sessionId).toBe(SESSION_ID);
    expect(submitted).toEqual(decision);
    expect(typeof claimId).toBe('string');
    const execute = (
      fakes.fakeStreamChat.mock.calls.at(-1)?.[0] as {
        tools: {
          execute_object_update: {
            execute: (input: unknown, options: unknown) => Promise<unknown>;
          };
        };
      }
    ).tools.execute_object_update.execute;
    const input = decision.parts[0]?.input;
    const options = { toolCallId: 'call-1' };
    await expect(execute(input, options)).resolves.toEqual({ ok: false, error: 'stale_state' });
    expect(calls).toEqual(['start', 'execute', 'finish']);
    const key = { messageId: decision.id, claimId, toolCallId: 'call-1' };
    expect(fakes.fakeFinishChatApprovalStep).toHaveBeenCalledWith(SESSION_ID, key, 'failed', {
      ok: false,
      error: 'stale_state',
    });
    fakes.fakeStartChatApprovalStep.mockResolvedValue(null);
    await expect(execute(input, options)).resolves.toEqual({
      error: 'approval_no_longer_available',
    });
    expect(mutation).toHaveBeenCalledTimes(1);
    await finishUi(
      'Updated.',
      [{ ...decision.parts[0], state: 'output-available', output: { ok: true } }],
      true,
    );
    expect(fakes.fakePersistChatTurn).toHaveBeenCalledWith(
      SESSION_ID,
      matchingObject({
        userMessage: null,
        approvalClaimId: claimId,
        save: matchingObject({
          expectedRevision: 'finished-revision',
          replace: true,
        }),
        assistantMessage: matchingObject({
          parts: matchingArray([
            matchingObject({ state: 'output-available', output: { ok: true } }),
          ]),
        }),
      }),
    );
  });

  it('rejects stale approval claims instead of executing them', async () => {
    fakes.fakeSafeValidateUIMessages.mockImplementation(({ messages }: { messages: unknown }) =>
      Promise.resolve({ success: true, data: messages }),
    );
    const decision = {
      id: 'pending-assistant',
      role: 'assistant',
      parts: [
        {
          type: 'tool-execute_board_create',
          toolCallId: 'call-1',
          state: 'approval-responded',
          input: { name: 'CRM' },
          approval: { id: 'approval-1', approved: true },
        },
      ],
    };
    const response = await POST(
      request(validBody({ sessionId: SESSION_ID, messages: [userMessage, decision] })),
    );
    expect(response.status).toBe(409);
    expect(fakes.fakeStreamChat).not.toHaveBeenCalled();
  });

  it('rejects unauthenticated users and unconfigured chat before parsing body', async () => {
    fakes.fakeAuth.mockResolvedValue(null);
    const unauthenticated = await POST(request(validBody()));
    expect(unauthenticated.status).toBe(401);
    await expect(unauthenticated.json()).resolves.toEqual({
      ok: false,
      error: 'unauthenticated',
    });

    fakes.fakeAuth.mockResolvedValue({ user: { id: USER_ID } });
    fakes.fakeGetEnv.mockReturnValue({ OPENROUTER_API_KEY: '', QDRANT_URL: 'https://qdrant.test' });
    const unconfigured = await POST(request(validBody()));
    expect(unconfigured.status).toBe(503);
    await expect(unconfigured.json()).resolves.toEqual({
      ok: false,
      error: 'chat_unconfigured',
    });
  });

  it('validates JSON and schema before resolving the active team', async () => {
    const badJson = await POST(
      new Request('https://timeline.test/api/chat', { method: 'POST', body: '{' }),
    );
    expect(badJson.status).toBe(400);
    await expect(badJson.json()).resolves.toEqual({ ok: false, error: 'invalid_json' });

    const badSchema = await POST(request({ messages: 'not-an-array' }));
    expect(badSchema.status).toBe(400);
    const payload = (await badSchema.json()) as { ok: false; error: string };
    expect(payload.error).toBeTypeOf('string');
    expect(fakes.fakeResolveActiveTeam).not.toHaveBeenCalled();
  });

  it('returns no-active-team, not-a-member, and rate-limit responses', async () => {
    fakes.fakeResolveActiveTeam.mockResolvedValue({ active: null });
    const noTeam = await POST(request(validBody()));
    expect(noTeam.status).toBe(400);
    await expect(noTeam.json()).resolves.toEqual({ ok: false, error: 'no_active_team' });

    fakes.fakeResolveActiveTeam.mockResolvedValue({
      active: { teamId: TEAM_ID, teamName: 'Timeline E2E' },
    });
    fakes.fakeRequireMembership.mockRejectedValueOnce(new Error('forbidden'));
    const notMember = await POST(request(validBody()));
    expect(notMember.status).toBe(403);
    await expect(notMember.json()).resolves.toEqual({ ok: false, error: 'not_a_member' });

    fakes.fakeCheckRateLimit.mockResolvedValue({ ok: false, retryAfterMs: 2500 });
    const limited = await POST(request(validBody()));
    expect(limited.status).toBe(429);
    expect(limited.headers.get('Retry-After')).toBe('3');
    await expect(limited.json()).resolves.toEqual({ ok: false, error: 'rate_limited' });
  });

  it('returns invalid_messages when AI SDK UI-message validation fails', async () => {
    fakes.fakeSafeValidateUIMessages.mockResolvedValue({ success: false });

    const response = await POST(request(validBody()));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ ok: false, error: 'invalid_messages' });
    expect(fakes.fakeStreamChat).not.toHaveBeenCalled();
  });

  it.each([
    [
      'free_allowance_reached',
      /Free Included usage.*share the allowance.*ask a workspace admin about upgrading to Team/,
    ],
    [
      'spend_cap_reached',
      /Included usage.*ask a workspace admin about enabling capped additional spending/,
    ],
  ] as const)(
    'returns customer guidance without starting inference for %s',
    async (code, message) => {
      fakes.fakeReserveAskAi.mockResolvedValueOnce({
        ok: false,
        code,
      });

      const response = await POST(request(validBody()));

      expect(response.status).toBe(402);
      const body = (await response.json()) as { ok: boolean; error: string; message: string };
      expect(body).toMatchObject({ ok: false, error: code });
      expect(body.message).toMatch(message);
      expect(fakes.fakeStreamChat).not.toHaveBeenCalled();
      expect(fakes.fakeReportCaughtError).not.toHaveBeenCalled();
    },
  );

  it('forwards chat tool BillingAdmissionError through reportCaughtError for expected caps', async () => {
    let onToolError: ((err: unknown, context: { tool: string }) => void) | undefined;
    fakes.fakeBuildAgentTools.mockImplementation(
      (_scope: unknown, options?: { onToolError?: typeof onToolError }) => {
        onToolError = options?.onToolError;
        return { search_timeline_moments: { type: 'native' } };
      },
    );

    const response = await POST(request(validBody()));
    expect(response.status).toBe(200);
    expect(onToolError).toBeTypeOf('function');

    const admission = Object.assign(new Error('Billing admission failed: free_allowance_reached'), {
      name: 'BillingAdmissionError',
      code: 'free_allowance_reached',
    });
    onToolError?.(admission, { tool: 'search_timeline_moments' });

    expect(fakes.fakeReportCaughtError).toHaveBeenCalledWith(admission, {
      surface: 'api',
      operation: 'chat_agent_tool_call',
      tags: { tool: 'search_timeline_moments' },
    });
  });

  it('requires an existing persisted session when sessionId is provided', async () => {
    fakes.fakeChatSessionTitleStatus.mockResolvedValue({ exists: false, needsTitle: false });

    const response = await POST(request(validBody({ sessionId: SESSION_ID })));

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ ok: false, error: 'session_not_found' });
    expect(fakes.fakeStreamChat).not.toHaveBeenCalled();
  });

  it('honors query session fallback and streams with scoped tools and workspace context', async () => {
    const response = await POST(
      request(validBody(), `https://timeline.test/api/chat?session=${SESSION_ID}`),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('x-tl-session-id')).toBe(SESSION_ID);
    await expect(response.text()).resolves.toBe('chat stream');
    expect(fakes.fakeChatSessionTitleStatus).toHaveBeenCalledWith(SESSION_ID);
    expect(fakes.fakeWorkspaceTimeContext).toHaveBeenCalledWith('Europe/Tallinn', expect.any(Date));
    expect(fakes.fakeBuildSystemPrompt).toHaveBeenCalledWith(
      matchingObject({
        teamName: 'Team From Scope',
        userName: 'Taylor',
        presentation: 'web_rich',
        currentUser: {
          userId: USER_ID,
          role: 'member',
          name: 'Taylor',
          email: 'taylor@example.test',
          person: null,
          facets: [],
        },
        workspaceTime: 'Tallinn time',
      }),
    );
    expect(fakes.fakeStreamChat.mock.calls.at(-1)?.[0]).toEqual(
      matchingObject({
        instructions: 'system prompt',
        messages: [{ role: 'user', content: 'What happened?' }],
        tools: {
          search_timeline: { type: 'native' },
        },
        model: 'agent-model',
        maxSteps: 20,
      }),
    );
    expect(fakes.fakeResolveAgentPresentation).toHaveBeenCalledWith('web');
    const streamInput = fakes.fakeStreamChat.mock.calls.at(-1)?.[0] as
      { maxOutputTokens?: number } | undefined;
    expect(streamInput).not.toHaveProperty('maxOutputTokens');
  });

  it('adds dashboard route context to the latest user message and keeps the system prompt stable', async () => {
    const response = await POST(
      request(
        validBody({
          dashboardContext: {
            pathname: '/app/objects/44444444-4444-4444-8444-444444444444',
            routeKind: 'objects',
            objectId: '44444444-4444-4444-8444-444444444444',
            search: { tab: 'notes' },
          },
        }),
      ),
    );

    expect(response.status).toBe(200);
    expect(fakes.fakeStreamChat).toHaveBeenCalled();
    const streamCall = fakes.fakeStreamChat.mock.calls.at(-1) as unknown as
      [{ instructions?: string; messages?: unknown }] | undefined;
    expect(streamCall?.[0].instructions).toBe('system prompt');
    const contextText = JSON.stringify(streamCall?.[0].messages);
    expect(contextText).toEqual(matchingString('DASHBOARD CONTEXT:'));
    expect(contextText).toEqual(matchingString('/app/objects/'));
    expect(contextText).toEqual(matchingString('object_id'));
    expect(contextText).toEqual(matchingString('use tools before making claims'));
  });

  it('leaves earlier turns untouched when the dashboard view changes', async () => {
    const history = [
      { role: 'user', content: 'What happened?' },
      { role: 'assistant', content: 'The launch moved.' },
    ];
    const contextBody = () =>
      request(validBody({ dashboardContext: { pathname: '/app/tasks', routeKind: 'tasks' } }));
    const sentMessages = () =>
      (fakes.fakeStreamChat.mock.calls.at(-1)?.[0] as { messages: unknown[] }).messages;

    fakes.fakeCompressMessagesForContext.mockResolvedValueOnce({
      newSummary: null,
      messages: [...history, { role: 'user', content: 'Why?' }],
      openRouterUsd: 0,
    });
    expect((await POST(contextBody())).status).toBe(200);
    expect(sentMessages().slice(0, 2)).toEqual(history);
    expect(sentMessages()[2]).toMatchObject({
      role: 'user',
      content: [{ text: matchingString('/app/tasks') }, { type: 'text', text: 'Why?' }],
    });

    const summaryOnly = [{ role: 'assistant', content: 'Compressed earlier conversation.' }];
    fakes.fakeCompressMessagesForContext.mockResolvedValueOnce({
      newSummary: null,
      messages: summaryOnly,
      openRouterUsd: 0,
    });
    expect((await POST(contextBody())).status).toBe(200);
    expect(JSON.stringify(sentMessages()[0])).toContain('/app/tasks');
    expect(sentMessages().slice(1)).toEqual(summaryOnly);
  });

  it('prioritizes the current view in a persisted context trail', async () => {
    const response = await POST(
      request(
        validBody({
          sessionId: SESSION_ID,
          dashboardContext: {
            pathname: '/app/documents/55555555-5555-4555-8555-555555555555',
            routeKind: 'documents',
            documentId: '55555555-5555-4555-8555-555555555555',
            search: { tab: 'notes' },
          },
          contextTrail: [
            {
              kind: 'document',
              href: '/app/documents/55555555-5555-4555-8555-555555555555',
              label: 'Q3 contract',
              documentId: '55555555-5555-4555-8555-555555555555',
            },
            {
              kind: 'object',
              href: `/app/objects/${PINNED_ID}`,
              label: 'Launch plan',
              objectId: PINNED_ID,
            },
          ],
        }),
      ),
    );

    expect(response.status).toBe(200);
    expect(fakes.fakeMergeChatSessionContextTrail).toHaveBeenCalled();
    const streamCall = fakes.fakeStreamChat.mock.calls.at(-1) as unknown as
      [{ instructions?: string; messages?: unknown }] | undefined;
    expect(streamCall?.[0].instructions).toBe('system prompt');
    const contextText = JSON.stringify(streamCall?.[0].messages);
    expect(contextText).toEqual(matchingString('CURRENT VIEW (priority)'));
    expect(contextText).toEqual(matchingString('Q3 contract'));
    expect(contextText).toEqual(matchingString('EARLIER VIEWS (background)'));
    expect(contextText).toEqual(matchingString('Launch plan'));
    expect(contextText).toEqual(matchingString('query_params'));
    expect(contextText).toEqual(matchingString('notes'));
  });

  it('adds object tools when dashboard context points at an object', async () => {
    fakes.fakeBuildAgentTools.mockReturnValue({
      retrieve_workspace_context: { type: 'native' },
      search_timeline: { type: 'native' },
      search_app_guide: { type: 'native' },
      get_app_route: { type: 'native' },
      get_object: { type: 'native' },
      search_objects: { type: 'native' },
      list_pending_approvals: { type: 'native' },
      suggest_object_memory: { type: 'native' },
      execute_object_update: { type: 'native' },
    });

    const response = await POST(
      request(
        validBody({
          dashboardContext: {
            pathname: '/app/objects/44444444-4444-4444-8444-444444444444',
            routeKind: 'objects',
            objectId: '44444444-4444-4444-8444-444444444444',
          },
        }),
      ),
    );

    expect(response.status).toBe(200);
    const streamCall = fakes.fakeStreamChat.mock.calls.at(-1) as unknown as
      [{ tools?: Record<string, unknown> }] | undefined;
    expect(streamCall?.[0].tools).toMatchObject({
      retrieve_workspace_context: { type: 'native' },
      search_timeline: { type: 'native' },
      search_app_guide: { type: 'native' },
      get_app_route: { type: 'native' },
      get_object: { type: 'native' },
      search_objects: { type: 'native' },
      list_pending_approvals: { type: 'native' },
      suggest_object_memory: { type: 'native' },
    });
    expect(streamCall?.[0].tools).not.toHaveProperty('execute_object_update');
  });

  it('adds object-memory proposal tools for durable memory turns', async () => {
    const memoryMessage = {
      id: 'm-memory',
      role: 'user',
      parts: [{ type: 'text', text: 'Remember that CedarAL is an alias for CedarAI' }],
    };
    fakes.fakeSafeValidateUIMessages.mockResolvedValue({
      success: true,
      data: [memoryMessage],
    });
    fakes.fakeBuildAgentTools.mockReturnValue({
      retrieve_workspace_context: { type: 'native' },
      search_timeline: { type: 'native' },
      search_app_guide: { type: 'native' },
      get_app_route: { type: 'native' },
      get_object: { type: 'native' },
      search_objects: { type: 'native' },
      list_pending_approvals: { type: 'native' },
      suggest_task: { type: 'native' },
      suggest_object_memory: { type: 'native' },
      execute_object_update: { type: 'native' },
    });

    const response = await POST(request(validBody({ messages: [memoryMessage] })));

    expect(response.status).toBe(200);
    const streamCall = fakes.fakeStreamChat.mock.calls.at(-1) as unknown as
      [{ tools?: Record<string, unknown> }] | undefined;
    expect(streamCall?.[0].tools).toMatchObject({
      search_objects: { type: 'native' },
      list_pending_approvals: { type: 'native' },
      suggest_object_memory: { type: 'native' },
    });
    expect(streamCall?.[0].tools).toMatchObject({
      suggest_task: { type: 'native' },
    });
    expect(streamCall?.[0].tools).not.toHaveProperty('execute_object_update');
  });

  it('adds proposal revision and canonical action tools for natural correction turns', async () => {
    const correctionMessage = {
      id: 'm-correction',
      role: 'user',
      parts: [{ type: 'text', text: "It's not Remy who is in Italy, it's Casey." }],
    };
    fakes.fakeSafeValidateUIMessages.mockResolvedValue({
      success: true,
      data: [correctionMessage],
    });
    fakes.fakeBuildAgentTools.mockReturnValue({
      retrieve_workspace_context: { type: 'native' },
      list_pending_approvals: { type: 'native' },
      revise_suggestion: { type: 'native' },
      search_objects: { type: 'native' },
      execute_object_update: { type: 'native' },
    });

    const response = await POST(request(validBody({ messages: [correctionMessage] })));

    expect(response.status).toBe(200);
    const streamCall = fakes.fakeStreamChat.mock.calls.at(-1) as unknown as
      [{ tools?: Record<string, unknown> }] | undefined;
    expect(streamCall?.[0].tools).toMatchObject({
      list_pending_approvals: { type: 'native' },
      revise_suggestion: { type: 'native' },
      search_objects: { type: 'native' },
      execute_object_update: { type: 'native' },
    });
  });

  it('keeps proposal revision available when a follow-up only corrects who promised', async () => {
    const correctionMessage = {
      id: 'm-promise-correction',
      role: 'user',
      parts: [{ type: 'text', text: 'Casey promised it, not Taylor.' }],
    };
    fakes.fakeSafeValidateUIMessages.mockResolvedValue({
      success: true,
      data: [correctionMessage],
    });
    fakes.fakeBuildAgentTools.mockReturnValue({
      retrieve_workspace_context: { type: 'native' },
      list_pending_approvals: { type: 'native' },
      revise_suggestion: { type: 'native' },
      suggest_object_memory: { type: 'native' },
      execute_object_update: { type: 'native' },
    });

    const response = await POST(request(validBody({ messages: [correctionMessage] })));

    expect(response.status).toBe(200);
    const streamCall = fakes.fakeStreamChat.mock.calls.at(-1) as unknown as
      [{ tools?: Record<string, unknown> }] | undefined;
    expect(streamCall?.[0].tools).toMatchObject({
      list_pending_approvals: { type: 'native' },
      revise_suggestion: { type: 'native' },
      suggest_object_memory: { type: 'native' },
      execute_object_update: { type: 'native' },
    });
  });

  it('adds action tools for completion-style commands on object context', async () => {
    const completionMessage = {
      id: 'm-complete',
      role: 'user',
      parts: [{ type: 'text', text: 'Mark this done' }],
    };
    fakes.fakeSafeValidateUIMessages.mockResolvedValue({
      success: true,
      data: [completionMessage],
    });
    fakes.fakeBuildAgentTools.mockReturnValue({
      retrieve_workspace_context: { type: 'native' },
      execute_object_update: { type: 'native' },
      execute_object_archive: { type: 'native' },
      search_app_guide: { type: 'native' },
      get_app_route: { type: 'native' },
      get_object: { type: 'native' },
      search_objects: { type: 'native' },
      search_timeline: { type: 'native' },
    });

    const response = await POST(
      request(
        validBody({
          messages: [completionMessage],
          dashboardContext: {
            pathname: '/app/objects/44444444-4444-4444-8444-444444444444',
            routeKind: 'objects',
            objectId: '44444444-4444-4444-8444-444444444444',
          },
        }),
      ),
    );

    expect(response.status).toBe(200);
    const streamCall = fakes.fakeStreamChat.mock.calls.at(-1) as unknown as
      [{ tools?: Record<string, unknown> }] | undefined;
    expect(streamCall?.[0].tools).toMatchObject({
      execute_object_update: { type: 'native' },
    });
  });

  it('records dashboard action/HITL tool selection without inventing an action result', async () => {
    const completionMessage = {
      id: 'm-complete',
      role: 'user',
      parts: [{ type: 'text', text: 'Mark this done' }],
    };
    fakes.fakeSafeValidateUIMessages.mockResolvedValue({
      success: true,
      data: [completionMessage],
    });
    fakes.fakeBuildAgentTools.mockReturnValue({
      retrieve_workspace_context: { type: 'native' },
      search_timeline: { type: 'native' },
      search_app_guide: { type: 'native' },
      get_app_route: { type: 'native' },
      get_object: { type: 'native' },
      search_objects: { type: 'native' },
      list_objects: { type: 'native' },
      list_tasks: { type: 'native' },
      execute_object_update: { type: 'native' },
      execute_object_archive: { type: 'native' },
      suggest_task: { type: 'native' },
    });
    fakes.fakeSummarizeAgentToolObservations.mockImplementationOnce(
      (input: { observations: unknown[]; selection?: unknown }) => ({
        toolObservations: input.observations,
        selection: input.selection,
        totalResultCount: 0,
        topArtifactRefs: [],
        warningCodes: [],
      }),
    );

    const response = await POST(
      request(
        validBody({
          messages: [completionMessage],
          sessionId: SESSION_ID,
          dashboardContext: {
            pathname: '/app/objects/44444444-4444-4444-8444-444444444444',
            routeKind: 'objects',
            objectId: '44444444-4444-4444-8444-444444444444',
          },
        }),
      ),
    );

    expect(response.status).toBe(200);
    const streamCall = fakes.fakeStreamChat.mock.calls.at(-1) as unknown as
      [{ messages?: unknown; tools?: Record<string, unknown> }] | undefined;
    expect(JSON.stringify(streamCall?.[0].messages)).toEqual(matchingString('DASHBOARD CONTEXT:'));
    expect(streamCall?.[0].tools).toMatchObject({
      get_object: { type: 'native' },
      execute_object_update: { type: 'native' },
      suggest_task: { type: 'native' },
    });

    await capturedOnFinish?.({
      text: 'I can update this once you confirm the exact status.',
      toolCalls: [],
      finishReason: 'stop',
      usage: { inputTokens: 14, outputTokens: 9 },
    });
    await Promise.resolve();

    const summarizeCall = fakes.fakeSummarizeAgentToolObservations.mock.calls.at(-1) as
      | [
          {
            selection?: {
              selectedToolGroups?: string[];
              omittedToolGroups?: string[];
              selectedNativeToolCount?: number;
            };
          },
        ]
      | undefined;
    expect(summarizeCall?.[0].selection).toMatchObject({
      selectedToolGroups: ['core', 'guide', 'objects', 'objectMemory', 'actions'],
      omittedToolGroups: [
        'suggestions',
        'boards',
        'documents',
        'calendar',
        'approvals',
        'integrations',
        'pins',
      ],
      selectedNativeToolCount: 11,
    });

    await finishUi('I can update this once you confirm the exact status.');
    expect(fakes.fakePersistChatTurn).toHaveBeenCalledWith(
      SESSION_ID,
      matchingObject({
        userMessage: completionMessage,
        assistantMessage: matchingObject({
          parts: [{ type: 'text', text: 'I can update this once you confirm the exact status.' }],
        }),
        metadata: matchingObject({
          tool_observability: matchingObject({
            selection: matchingObject({
              selectedToolGroups: ['core', 'guide', 'objects', 'objectMemory', 'actions'],
            }),
          }),
        }),
      }),
    );
  });

  it('keeps list_team_members and board update tools for assign-by-name turns', async () => {
    const assignMessage = {
      id: 'm-assign',
      role: 'user',
      parts: [{ type: 'text', text: 'assign cameron' }],
    };
    fakes.fakeSafeValidateUIMessages.mockResolvedValue({
      success: true,
      data: [assignMessage],
    });
    fakes.fakeBuildAgentTools.mockReturnValue({
      retrieve_workspace_context: { type: 'native' },
      search_timeline: { type: 'native' },
      search_app_guide: { type: 'native' },
      get_app_route: { type: 'native' },
      list_team_members: { type: 'native' },
      search_boards: { type: 'native' },
      execute_board_update_item: { type: 'native' },
      execute_object_update: { type: 'native' },
    });

    const response = await POST(
      request(
        validBody({
          messages: [assignMessage],
          dashboardContext: {
            pathname: '/app/boards/66666666-6666-4666-8666-666666666666',
            routeKind: 'boards',
            boardId: '66666666-6666-4666-8666-666666666666',
            boardItemId: '77777777-7777-4777-8777-777777777777',
          },
        }),
      ),
    );

    expect(response.status).toBe(200);
    const streamCall = fakes.fakeStreamChat.mock.calls.at(-1) as unknown as
      [{ tools?: Record<string, unknown> }] | undefined;
    expect(streamCall?.[0].tools).toMatchObject({
      list_team_members: { type: 'native' },
      search_boards: { type: 'native' },
      execute_board_update_item: { type: 'native' },
    });
  });

  it('uses captured evidence tools for connected-source turns', async () => {
    const sourceMessage = {
      id: 'm-source',
      role: 'user',
      parts: [{ type: 'text', text: 'Search our connected Slack source for launch notes' }],
    };
    fakes.fakeSafeValidateUIMessages.mockResolvedValue({
      success: true,
      data: [sourceMessage],
    });

    const response = await POST(request(validBody({ messages: [sourceMessage] })));

    expect(response.status).toBe(200);
    const streamCall = fakes.fakeStreamChat.mock.calls.at(-1) as unknown as
      [{ tools?: Record<string, unknown> }] | undefined;
    expect(streamCall?.[0].tools).toMatchObject({
      search_timeline: { type: 'native' },
    });
  });

  it('streams deterministic durable workspace state without bypassing route gates', async () => {
    process.env.E2E_DETERMINISTIC_CHAT = '1';
    const durableMessage = {
      id: 'm-durable',
      role: 'user',
      parts: [{ type: 'text', text: 'What durable task calendar object state exists?' }],
    };
    fakes.fakeSafeValidateUIMessages.mockResolvedValue({
      success: true,
      data: [durableMessage],
    });

    const response = await POST(
      request(validBody({ messages: [durableMessage], sessionId: SESSION_ID })),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('x-tl-session-id')).toBe(SESSION_ID);
    expect(fakes.fakeRequireMembership).toHaveBeenCalled();
    expect(fakes.fakeChatSessionTitleStatus).toHaveBeenCalledWith(SESSION_ID);
    // The deterministic response builds its own scoped result. It must not
    // wait for production-only prompt context before returning its session
    // header on a cold E2E server.
    expect(fakes.fakeTeam).not.toHaveBeenCalled();
    expect(fakes.fakeCurrentUserIdentityContext).not.toHaveBeenCalled();
    expect(fakes.fakeGetCalendarSettings).not.toHaveBeenCalled();
    expect(fakes.fakeBuildSystemPrompt).not.toHaveBeenCalled();
    expect(fakes.fakeListObjects).toHaveBeenCalledWith(
      matchingObject({ type: 'task', archived: false, limit: 50 }),
    );
    expect(fakes.fakeListObjects).toHaveBeenCalledWith(
      matchingObject({ archived: false, limit: 50 }),
    );
    const calendarCall = fakes.fakeListCalendarEvents.mock.calls.at(0) as unknown as
      [{ from: Date; to: Date; limit: number }] | undefined;
    expect(calendarCall?.[0].from).toBeInstanceOf(Date);
    expect(calendarCall?.[0].to).toBeInstanceOf(Date);
    expect(calendarCall?.[0].limit).toBe(50);
    expect(fakes.fakeStreamChat).not.toHaveBeenCalled();
    expect(fakes.fakeConvertToModelMessages).not.toHaveBeenCalled();
    const body: unknown = await response.json();
    if (!isStreamBody(body)) throw new Error('expected deterministic stream chunks');
    expect(
      body.chunks.some(
        (chunk) =>
          chunk.type === 'tool-input-available' && chunk.toolName === 'list_workspace_state',
      ),
    ).toBe(true);
    expect(
      body.chunks.some((chunk) => {
        if (chunk.type !== 'tool-output-available') return false;
        const output = chunk.output as { count?: unknown } | undefined;
        return output?.count === 3;
      }),
    ).toBe(true);
    expect(
      body.chunks.some(
        (chunk) => chunk.type === 'text-delta' && String(chunk.delta).includes('Durable object'),
      ),
    ).toBe(true);
    expect(fakes.fakePersistChatTurn).toHaveBeenCalledWith(
      SESSION_ID,
      matchingObject({
        userMessage: durableMessage,
        assistantMessage: matchingObject({
          role: 'assistant',
          parts: [
            matchingObject({
              type: 'tool-list_workspace_state',
              state: 'output-available',
              output: matchingObject({ count: 3 }),
            }),
            matchingObject({
              type: 'text',
              text: matchingString('Durable calendar event'),
            }),
          ],
        }),
      }),
    );
  });

  it('starts a new persisted session and returns its id header', async () => {
    const response = await POST(
      request(validBody({ startNewSession: true, pinnedEntityId: PINNED_ID })),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('x-tl-session-id')).toBe(SESSION_ID);
    expect(fakes.fakeCreateChatSession).toHaveBeenCalledWith({
      pinnedEntityId: PINNED_ID,
      contextTrail: [],
    });
  });

  it('titles a newly-created session from the first user turn without renaming existing sessions', async () => {
    const response = await POST(request(validBody({ startNewSession: true })));

    expect(response.status).toBe(200);
    await capturedOnFinish?.({
      text: 'Answer',
      toolCalls: [],
      finishReason: 'stop',
      usage: { inputTokens: 10, outputTokens: 5 },
    });
    await vi.waitFor(() => {
      expect(fakes.fakeSetUniqueChatSessionTitle).toHaveBeenCalled();
    });

    const titleCall = fakes.fakeChatStructured.mock.calls.at(0) as unknown as
      [{ schema?: unknown; model?: unknown; prompt?: unknown }] | undefined;
    expect(titleCall?.[0].schema).toBeDefined();
    expect(titleCall?.[0].model).toBeTypeOf('string');
    expect(titleCall?.[0].prompt).toEqual(matchingString('What happened?'));
    expect(fakes.fakeSetUniqueChatSessionTitle).toHaveBeenCalledWith(
      SESSION_ID,
      'Generated chat title',
      { touchUpdatedAt: false },
    );

    fakes.fakeSetUniqueChatSessionTitle.mockClear();
    await POST(request(validBody({ sessionId: SESSION_ID })));
    await capturedOnFinish?.({
      text: 'Answer',
      toolCalls: [],
      finishReason: 'stop',
      usage: { inputTokens: 10, outputTokens: 5 },
    });
    await Promise.resolve();
    expect(fakes.fakeSetUniqueChatSessionTitle).not.toHaveBeenCalled();
  });

  it('retries titling an existing persisted session that still has no title', async () => {
    fakes.fakeChatSessionTitleStatus.mockResolvedValue({ exists: true, needsTitle: true });
    fakes.fakeSafeValidateUIMessages.mockResolvedValue({
      success: true,
      data: [userMessage, followUpMessage],
    });

    const response = await POST(
      request(validBody({ messages: [userMessage, followUpMessage], sessionId: SESSION_ID })),
    );

    expect(response.status).toBe(200);
    await capturedOnFinish?.({
      text: 'Answer',
      toolCalls: [],
      finishReason: 'stop',
      usage: { inputTokens: 10, outputTokens: 5 },
    });
    await vi.waitFor(() => {
      expect(fakes.fakeSetUniqueChatSessionTitle).toHaveBeenCalledWith(
        SESSION_ID,
        'Generated chat title',
        { touchUpdatedAt: false },
      );
    });
    const titleCall = fakes.fakeChatStructured.mock.calls.at(0) as unknown as
      [{ prompt?: unknown }] | undefined;
    expect(titleCall?.[0].prompt).toEqual(matchingString('What happened?'));
    expect(titleCall?.[0].prompt).not.toEqual(matchingString('What changed since then?'));
  });

  it('titles from the first user message with text when an earlier user message has no text', async () => {
    const nonTextMessage = {
      id: 'image-only',
      role: 'user',
      parts: [{ type: 'file', mediaType: 'image/png', url: 'https://example.test/image.png' }],
    };
    fakes.fakeChatSessionTitleStatus.mockResolvedValue({ exists: true, needsTitle: true });
    fakes.fakeSafeValidateUIMessages.mockResolvedValue({
      success: true,
      data: [nonTextMessage, followUpMessage],
    });

    const response = await POST(
      request(validBody({ messages: [nonTextMessage, followUpMessage], sessionId: SESSION_ID })),
    );

    expect(response.status).toBe(200);
    await capturedOnFinish?.({
      text: 'Answer',
      toolCalls: [],
      finishReason: 'stop',
      usage: { inputTokens: 10, outputTokens: 5 },
    });
    await vi.waitFor(() => {
      expect(fakes.fakeSetUniqueChatSessionTitle).toHaveBeenCalledWith(
        SESSION_ID,
        'Generated chat title',
        { touchUpdatedAt: false },
      );
    });
    const titleCall = fakes.fakeChatStructured.mock.calls.at(0) as unknown as
      [{ prompt?: unknown }] | undefined;
    expect(titleCall?.[0].prompt).toEqual(matchingString('What changed since then?'));
  });

  it('falls back to a sanitized first-message title when title generation fails', async () => {
    fakes.fakeChatStructured.mockRejectedValue(new Error('title model down'));

    await POST(request(validBody({ startNewSession: true })));
    await capturedOnFinish?.({
      text: 'Answer',
      toolCalls: [],
      finishReason: 'stop',
      usage: { inputTokens: 10, outputTokens: 5 },
    });
    await vi.waitFor(() => {
      expect(fakes.fakeSetUniqueChatSessionTitle).toHaveBeenCalled();
    });

    expect(fakes.fakeSetUniqueChatSessionTitle).toHaveBeenCalledWith(SESSION_ID, 'What happened', {
      touchUpdatedAt: false,
    });
    const warnCall = fakes.fakeLoggerWarn.mock.calls.find(
      (call) => call[1] === 'chat title generation failed; using fallback',
    ) as unknown as [{ err?: unknown }, string] | undefined;
    expect(warnCall?.[0].err).toBeInstanceOf(Error);
  });

  it('truncates long unbroken fallback titles to the maximum length', async () => {
    const longText = 'x'.repeat(80);
    const longMessage = {
      id: 'long',
      role: 'user',
      parts: [{ type: 'text', text: longText }],
    };
    fakes.fakeSafeValidateUIMessages.mockResolvedValue({
      success: true,
      data: [longMessage],
    });
    fakes.fakeChatStructured.mockRejectedValue(new Error('title model down'));

    await POST(request(validBody({ messages: [longMessage], startNewSession: true })));
    await capturedOnFinish?.({
      text: 'Answer',
      toolCalls: [],
      finishReason: 'stop',
      usage: { inputTokens: 10, outputTokens: 5 },
    });

    await vi.waitFor(() => {
      expect(fakes.fakeSetUniqueChatSessionTitle).toHaveBeenCalledWith(SESSION_ID, 'x'.repeat(48), {
        touchUpdatedAt: false,
      });
    });
  });

  it('still titles a new session when persisting the first turn fails', async () => {
    fakes.fakePersistChatTurn.mockRejectedValue(new Error('append failed'));

    const response = await POST(request(validBody({ startNewSession: true })));

    expect(response.status).toBe(200);
    await capturedOnFinish?.({
      text: 'Answer',
      toolCalls: [],
      finishReason: 'stop',
      usage: { inputTokens: 10, outputTokens: 5 },
    });
    await finishUi();
    expect(capturedSaveChunks).toContainEqual(
      matchingObject({
        type: 'data-turn-save',
        data: matchingObject({ status: 'retry', sessionId: SESSION_ID }),
      }),
    );

    expect(fakes.fakeSetUniqueChatSessionTitle).toHaveBeenCalledWith(
      SESSION_ID,
      'Generated chat title',
      { touchUpdatedAt: false },
    );
  });

  it('tolerates new-session creation failures by streaming without persistence', async () => {
    fakes.fakeCreateChatSession.mockRejectedValue(new Error('bad pinned object'));
    const sourceMessage = {
      id: 'm-source',
      role: 'user',
      parts: [{ type: 'text', text: 'Use the connected Slack source' }],
    };
    fakes.fakeSafeValidateUIMessages.mockResolvedValue({
      success: true,
      data: [sourceMessage],
    });

    const response = await POST(
      request(
        validBody({ messages: [sourceMessage], startNewSession: true, pinnedEntityId: PINNED_ID }),
      ),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('x-tl-session-id')).toBeNull();
    await finishUi();
    expect(capturedSaveChunks).toContainEqual(
      matchingObject({
        type: 'data-turn-save',
        data: { status: 'unavailable', sessionId: null },
      }),
    );
    const createSessionWarning = fakes.fakeLoggerWarn.mock.calls.find(
      (call) => call[1] === 'chat session create failed',
    )?.[0] as { err?: unknown } | undefined;
    expect(createSessionWarning?.err).toBeInstanceOf(Error);
  });

  it('retries a streamed turn with the same payload and no second generation', async () => {
    fakes.fakePersistChatTurn.mockRejectedValue(new Error('append failed'));
    const expectedObservability = {
      toolObservations: [
        {
          tool: 'search_timeline',
          group: 'timeline',
          ok: true,
          durationMs: 3,
          inputKeys: ['query'],
          retrievalRecipe: { hasQuery: true, filters: [], limit: null, lookupKind: null },
          resultCount: 1,
          topArtifactRefs: [{ kind: 'timeline_event', id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' }],
          warningCodes: [],
        },
      ],
      selection: {
        selectedToolGroups: ['core', 'guide'],
        omittedToolGroups: [
          'objects',
          'boards',
          'documents',
          'calendar',
          'approvals',
          'actions',
          'integrations',
        ],
        selectedNativeToolCount: 1,
        omittedNativeToolCount: 0,
      },
      totalResultCount: 1,
      topArtifactRefs: [{ kind: 'timeline_event', id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' }],
      warningCodes: [],
    };
    fakes.fakeSummarizeAgentToolObservations.mockReturnValueOnce(expectedObservability);
    const response = await POST(request(validBody({ sessionId: SESSION_ID })));

    expect(response.status).toBe(200);
    expect(capturedOnFinish).toBeTypeOf('function');
    await capturedOnFinish?.({
      text: 'Answer',
      toolCalls: [{ toolName: 'search_timeline' }],
      finishReason: 'stop',
      usage: { inputTokens: 10, outputTokens: 5 },
      model: { modelId: 'agent-model' },
      response: { modelId: 'fallback-agent-model' },
    });
    await Promise.resolve();

    const toolPart = {
      type: 'tool-search_timeline',
      toolCallId: 'call-1',
      state: 'output-available',
      input: { query: 'work' },
      output: { count: 1 },
    };
    await finishUi('Answer', [toolPart]);
    expect(fakes.fakePersistChatTurn).toHaveBeenCalledWith(
      SESSION_ID,
      matchingObject({
        userMessage,
        assistantMessage: matchingObject({
          parts: [toolPart, { type: 'text', text: 'Answer' }],
        }),
        metadata: matchingObject({
          tool_observability: expectedObservability,
          usage: { inputTokens: 10, outputTokens: 5 },
        }),
      }),
    );
    const save = capturedSaveChunks.find((chunk) => chunk.type === 'data-turn-save')?.data as {
      status: string;
      token: string;
    };
    expect(save.status).toBe('retry');
    expect(openChatRecovery(save.token, { teamId: PINNED_ID, userId: USER_ID })).toBeNull();
    expect(openChatRecovery(save.token, { teamId: TEAM_ID, userId: PINNED_ID })).toBeNull();
    expect(openChatRecovery(`x${save.token}`, { teamId: TEAM_ID, userId: USER_ID })).toBeNull();

    fakes.fakeReserveAskAi.mockResolvedValue({ ok: true });
    fakes.fakeSettleAskAi.mockResolvedValue(undefined);
    fakes.fakeReleaseBillingReservation.mockResolvedValue(undefined);
    fakes.fakePersistChatTurn.mockResolvedValue('saved');
    const retry = () =>
      RETRY(
        new Request('https://app.test/api/chat/save', {
          method: 'POST',
          headers: { 'content-type': 'text/plain' },
          body: save.token,
        }),
      );
    expect((await retry()).status).toBe(200);
    expect(fakes.fakePersistChatTurn.mock.calls[0]).toEqual(
      fakes.fakePersistChatTurn.mock.calls[1],
    );
    expect(fakes.fakeStreamChat).toHaveBeenCalledTimes(1);
    expect(fakes.fakeClaimChatApprovals).not.toHaveBeenCalled();
    fakes.fakePersistChatTurn.mockResolvedValue('conflict');
    expect((await retry()).status).toBe(409);
  });

  it('reports stream-time AI provider failures as handled telemetry events', async () => {
    const response = await POST(request(validBody({ sessionId: SESSION_ID })));

    expect(response.status).toBe(200);
    expect(capturedOnError).toBeTypeOf('function');
    capturedOnError?.({
      error: {
        timelineAi: true,
        operation: 'llm.streamChat',
        model: 'agent-model',
        causeName: 'AI_APICallError',
        causeMessage: 'OpenRouter 503 response body: [redacted]',
      },
    });

    expect(fakes.fakeReportCaughtError).not.toHaveBeenCalled();
    expect(fakes.fakeReportHandledEvent).toHaveBeenCalledWith({
      message: 'chat_stream_ai_provider_error',
      surface: 'api',
      operation: 'chat_stream',
      tags: {
        requestedModel: 'agent-model',
        fallbackModels: 'fallback-agent-model',
        reason: 'AI_APICallError',
        aiOperation: 'llm.streamChat',
        aiModel: 'agent-model',
        aiCauseName: 'AI_APICallError',
      },
    });
  });

  it('does not report client-aborted chat streams as provider failures', async () => {
    const response = await POST(request(validBody({ sessionId: SESSION_ID })));

    expect(response.status).toBe(200);
    expect(capturedOnError).toBeTypeOf('function');
    capturedOnError?.({
      error: {
        timelineAi: true,
        operation: 'llm.streamChat',
        model: 'agent-model',
        causeName: 'AbortError',
        causeMessage: 'This operation was aborted',
      },
    });

    expect(fakes.fakeReportCaughtError).not.toHaveBeenCalled();
    expect(fakes.fakeReportHandledEvent).not.toHaveBeenCalled();
    expect(settleAskAiFromOpenRouterUsd).not.toHaveBeenCalled();
    await capturedOnAbort?.({ steps: [] });
    await vi.waitFor(() => {
      expect(settleAskAiFromOpenRouterUsd).toHaveBeenCalledWith(
        matchingObject({}),
        matchingObject({ openRouterUsd: 0 }),
      );
    });
    expect(releaseBillingReservation).not.toHaveBeenCalled();
  });

  it('keeps the chat reservation when settlement fails after the stream finishes', async () => {
    vi.mocked(settleAskAiFromOpenRouterUsd).mockRejectedValueOnce(new Error('settle down'));
    const response = await POST(request(validBody({ sessionId: SESSION_ID })));
    expect(response.status).toBe(200);
    await capturedOnFinish?.({
      text: 'Answer',
      finishReason: 'stop',
      usage: { inputTokens: 10, outputTokens: 5 },
      model: { modelId: 'agent-model' },
      response: { modelId: 'agent-model' },
    });
    await Promise.resolve();
    expect(settleAskAiFromOpenRouterUsd).toHaveBeenCalled();
    expect(releaseBillingReservation).not.toHaveBeenCalled();
  });

  it('resumes from the session memory summary and saves the one it replaces', async () => {
    const stored = { ...CHAT_MEMORY_SUMMARY, coversThroughMessageId: 'm-older' };
    fakes.fakeLatestChatMemorySummary.mockResolvedValueOnce(stored);
    fakes.fakeCompressMessagesForContext.mockResolvedValueOnce({
      newSummary: CHAT_MEMORY_SUMMARY,
      messages: [{ role: 'user', content: 'What happened?' }],
      openRouterUsd: 0.02,
    });

    const response = await POST(request(validBody({ sessionId: SESSION_ID })));
    expect(response.status).toBe(200);
    expect(fakes.fakeLatestChatMemorySummary).toHaveBeenCalledWith(SESSION_ID);
    expect(fakes.fakeCompressMessagesForContext).toHaveBeenCalledWith(
      matchingObject({ storedSummary: stored }),
    );
    await finishUi();
    expect(fakes.fakePersistChatTurn).toHaveBeenCalledWith(
      SESSION_ID,
      matchingObject({
        metadata: matchingObject({ memory_summary: CHAT_MEMORY_SUMMARY }),
      }),
    );
  });

  it('settles completed compression usage when the answer stream fails', async () => {
    fakes.fakeCompressMessagesForContext.mockResolvedValueOnce({
      newSummary: CHAT_MEMORY_SUMMARY,
      messages: [{ role: 'user', content: 'What happened?' }],
      openRouterUsd: 0.02,
    });
    const response = await POST(request(validBody({ sessionId: SESSION_ID })));
    expect(response.status).toBe(200);
    expect(capturedOnError).toBeTypeOf('function');
    capturedOnError?.({
      error: {
        timelineAi: true,
        operation: 'llm.streamChat',
        model: 'agent-model',
        causeName: 'AI_APICallError',
        causeMessage: 'OpenRouter 503',
      },
    });
    await vi.waitFor(() => {
      expect(settleAskAiFromOpenRouterUsd).toHaveBeenCalled();
    });
    expect(releaseBillingReservation).not.toHaveBeenCalled();
    expect(fakes.fakeReportHandledEvent).toHaveBeenCalledWith({
      message: 'chat_stream_ai_provider_error',
      surface: 'api',
      operation: 'chat_stream',
      tags: {
        requestedModel: 'agent-model',
        fallbackModels: 'fallback-agent-model',
        reason: 'AI_APICallError',
        aiOperation: 'llm.streamChat',
        aiModel: 'agent-model',
        aiCauseName: 'AI_APICallError',
      },
    });
  });

  it('settles completed tool-round usage when a later model step errors', async () => {
    fakes.fakeCompressMessagesForContext.mockResolvedValueOnce({
      newSummary: CHAT_MEMORY_SUMMARY,
      messages: [{ role: 'user', content: 'What happened?' }],
      openRouterUsd: 0.02,
    });
    fakes.fakeOpenRouterUsdCost.mockImplementation((event: unknown) => {
      const row = event as {
        providerMetadata?: { openrouter?: { usage?: { cost?: number } } };
        usage?: { raw?: { cost?: number } };
      };
      return row.providerMetadata?.openrouter?.usage?.cost ?? row.usage?.raw?.cost ?? 0;
    });
    const response = await POST(request(validBody({ sessionId: SESSION_ID })));
    expect(response.status).toBe(200);
    expect(capturedOnStepEnd).toBeTypeOf('function');
    capturedOnStepEnd?.({ providerMetadata: { openrouter: { usage: { cost: 0.03 } } } });
    capturedOnStepEnd?.({ usage: { raw: { cost: 0.04 } } });
    capturedOnError?.({
      error: {
        timelineAi: true,
        operation: 'llm.streamChat',
        model: 'agent-model',
        causeName: 'AI_APICallError',
        causeMessage: 'OpenRouter 503',
      },
    });
    await vi.waitFor(() => {
      expect(settleAskAiFromOpenRouterUsd).toHaveBeenCalled();
    });
    const failedStreamSettle = vi.mocked(settleAskAiFromOpenRouterUsd).mock.calls[0]?.[1] as
      { openRouterUsd?: number } | undefined;
    expect(failedStreamSettle?.openRouterUsd).toBeCloseTo(0.09, 8);
    expect(releaseBillingReservation).not.toHaveBeenCalled();
    await capturedOnFinish?.({
      providerMetadata: { openrouter: { usage: { cost: 0.04 } } },
      text: '',
      finishReason: 'error',
    });
    expect(settleAskAiFromOpenRouterUsd).toHaveBeenCalledTimes(1);
  });

  it('bills each completed step once when the finish payload repeats the last step', async () => {
    fakes.fakeOpenRouterUsdCost.mockImplementation((event: unknown) => {
      const row = event as {
        providerMetadata?: { openrouter?: { usage?: { cost?: number } } };
        usage?: { raw?: { cost?: number } };
      };
      return row.providerMetadata?.openrouter?.usage?.cost ?? row.usage?.raw?.cost ?? 0;
    });
    const response = await POST(request(validBody({ sessionId: SESSION_ID })));
    expect(response.status).toBe(200);
    capturedOnStepEnd?.({ providerMetadata: { openrouter: { usage: { cost: 0.03 } } } });
    capturedOnStepEnd?.({ providerMetadata: { openrouter: { usage: { cost: 0.04 } } } });
    await capturedOnFinish?.({
      text: 'Answer',
      finishReason: 'stop',
      providerMetadata: { openrouter: { usage: { cost: 0.04 } } },
      usage: { inputTokens: 10, outputTokens: 5 },
      model: { modelId: 'agent-model' },
      response: { modelId: 'agent-model' },
    });
    expect(settleAskAiFromOpenRouterUsd).toHaveBeenCalledTimes(1);
    const finishedStreamSettle = vi.mocked(settleAskAiFromOpenRouterUsd).mock.calls[0]?.[1] as
      { openRouterUsd?: number } | undefined;
    expect(finishedStreamSettle?.openRouterUsd).toBeCloseTo(0.07, 8);
    expect(releaseBillingReservation).not.toHaveBeenCalled();
  });

  it('releases the Ask reservation when the client aborts before work starts', async () => {
    const controller = new AbortController();
    controller.abort();
    const response = await POST(
      request(validBody({ sessionId: SESSION_ID }), 'https://timeline.test/api/chat', {
        signal: controller.signal,
      }),
    );
    expect(response.status).toBe(499);
    expect(fakes.fakeStreamChat).not.toHaveBeenCalled();
    expect(releaseBillingReservation).toHaveBeenCalled();
    expect(settleAskAiFromOpenRouterUsd).not.toHaveBeenCalled();
  });

  it('settles recorded usage without a minimum when the client aborts after work starts', async () => {
    const controller = new AbortController();
    const response = await POST(
      request(validBody({ sessionId: SESSION_ID }), 'https://timeline.test/api/chat', {
        signal: controller.signal,
      }),
    );
    expect(response.status).toBe(200);
    expect(fakes.fakeStreamChat).toHaveBeenCalled();
    controller.abort();
    expect(settleAskAiFromOpenRouterUsd).not.toHaveBeenCalled();
    await capturedOnAbort?.({ steps: [] });
    await vi.waitFor(() => {
      expect(settleAskAiFromOpenRouterUsd).toHaveBeenCalledWith(
        matchingObject({}),
        matchingObject({ openRouterUsd: 0 }),
      );
    });
    expect(releaseBillingReservation).not.toHaveBeenCalled();
  });
});

it('waits for SDK abort completion and charges the final completed step only once', async () => {
  fakes.fakeOpenRouterUsdCost.mockImplementation(
    (event: unknown) =>
      (event as { providerMetadata?: { openrouter?: { usage?: { cost?: number } } } })
        .providerMetadata?.openrouter?.usage?.cost ?? 0,
  );
  const controller = new AbortController();
  await POST(
    request(validBody({ sessionId: SESSION_ID }), 'https://timeline.test/api/chat', {
      signal: controller.signal,
    }),
  );
  controller.abort();
  expect(settleAskAiFromOpenRouterUsd).not.toHaveBeenCalled();
  const step = { providerMetadata: { openrouter: { usage: { cost: 0.12 } } } };
  capturedOnStepEnd?.(step);
  await capturedOnAbort?.({ steps: [step] });
  await capturedOnAbort?.({ steps: [step] });
  expect(settleAskAiFromOpenRouterUsd).toHaveBeenCalledTimes(1);
  expect(settleAskAiFromOpenRouterUsd).toHaveBeenCalledWith(
    expect.anything(),
    matchingObject({ openRouterUsd: 0.12, providerUsageIncomplete: true }),
  );
});

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('Required test fixture missing');
  return value;
}

function matchingObject(value: object): unknown {
  return expect.objectContaining(value);
}

function matchingArray(value: unknown[]): unknown {
  return expect.arrayContaining(value);
}
function matchingString(value: string): unknown {
  return expect.stringContaining(value);
}
