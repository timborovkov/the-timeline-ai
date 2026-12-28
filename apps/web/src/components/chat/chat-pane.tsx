'use client';

import { useChat } from '@ai-sdk/react';
import {
  answerEvidenceSchema,
  answerEvidenceSourceLabel,
} from '@timeline/shared/agent/answer-evidence';
import {
  chatContextKey,
  mergeChatContextTrail,
  type ChatContextRef,
} from '@timeline/shared/chat-context';
import { numberCitations } from '@timeline/shared/citation';
import { getToolName, isToolUIPart } from 'ai';
import {
  DefaultChatTransport,
  lastAssistantMessageIsCompleteWithApprovalResponses,
  type UIMessage,
} from 'ai';
import { Send, Square, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  memo,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
  type RefObject,
} from 'react';

import { prepareChatApprovalResumeAction, unpinChatSessionAction } from '@/app/actions/chat';
import { saveProjectHandoff } from '@/app/actions/handoffs';
import { CitationText } from '@/components/chat/citation';
import { ToolStep } from '@/components/chat/tool-step';
import { InlineSpinner } from '@/components/loading-states';
import { Button } from '@/components/ui/button';
import { useRegionalFormat } from '@/components/workspace-timezone-context';
import { consumeChatHandoffEntry, type ChatHandoff } from '@/lib/chat-handoff';
import { chatRequestMessages } from '@/lib/chat-session';
import type { ChatSaveResult } from '@/lib/chat-turn-save';
import { type DashboardChatContext } from '@/lib/dashboard-chat-context';
import { formatDisplayDate } from '@/lib/display-dates';
import { displayObjectLabel } from '@/lib/display-labels';
import { notifyAction, notifyError } from '@/lib/notify';
import { cn } from '@/lib/utils';
import { chatErrorMessage } from '@/lib/ux-errors';

export type { DashboardChatContext } from '@/lib/dashboard-chat-context';

interface Props {
  teamId: string;
  teamName: string;
  sessionId: string | null;
  initialMessages: UIMessage[];
  pinnedEntityId: string | null;
  pinnedEntityName: string | null;
  contextTrail?: ChatContextRef[];
  initialPrompt?: string | null;
  suggestionPrompts?: readonly string[];
  emptyTitle?: string | null;
  emptyHint?: string | null;
}

const SUGGESTIONS = [
  'What did the team work on yesterday?',
  'What was discussed with our biggest customer last week?',
  "What's outstanding right now?",
] as const;

export function ChatPane(props: Props) {
  return (
    <Suspense fallback={null}>
      <ChatSurface {...props} updateUrlOnSessionCreate />
    </Suspense>
  );
}

export function ChatSurface(
  props: Props & {
    compact?: boolean;
    dashboardContext?: DashboardChatContext | null;
    contextTrail?: ChatContextRef[];
    emptyHint?: string | null;
    onSessionIdChange?: (sessionId: string) => void;
    updateUrlOnSessionCreate?: boolean;
    consumeHandoff?: boolean;
  },
) {
  const initialSessionSeedRef = useRef(props.sessionId);
  return (
    <Suspense fallback={null}>
      <ChatSurfaceContent key={initialSessionSeedRef.current ?? 'new-chat-session'} {...props} />
    </Suspense>
  );
}

function ChatSurfaceContent({
  teamId,
  teamName,
  sessionId: initialSessionId,
  initialMessages,
  pinnedEntityId,
  pinnedEntityName,
  compact = false,
  dashboardContext,
  contextTrail,
  emptyHint,
  initialPrompt = null,
  suggestionPrompts,
  emptyTitle = null,
  onSessionIdChange,
  updateUrlOnSessionCreate = false,
  consumeHandoff = true,
}: Props & {
  compact?: boolean;
  dashboardContext?: DashboardChatContext | null;
  contextTrail?: ChatContextRef[];
  emptyHint?: string | null;
  onSessionIdChange?: (sessionId: string) => void;
  updateUrlOnSessionCreate?: boolean;
  consumeHandoff?: boolean;
}) {
  const router = useRouter();
  const search = useSearchParams();
  const chatHandoffRef = useRef<ChatHandoff | null>(null);
  const [consumedHandoff, setConsumedHandoff] = useState<ChatHandoff | null>(null);
  const visibleTrail = mergeChatContextTrail(
    contextTrail ?? [],
    consumedHandoff?.contextTrail ?? [],
  );
  const { sessionId, transport } = useChatSessionTransport({
    initialSessionId,
    initialPinnedEntityId: pinnedEntityId,
    chatHandoffRef,
    search,
    dashboardContext,
    contextTrail: visibleTrail,
    onSessionIdChange,
    updateUrlOnSessionCreate,
  });
  const {
    history,
    messages,
    setMessages,
    sendMessage,
    regenerate,
    stop,
    status,
    error,
    isStreaming,
    approveTool,
  } = useSavedChat(sessionId, transport, initialMessages, () => {
    router.refresh();
  });

  const scrollRef = useRef<HTMLDivElement>(null);

  const handoffPin = initialSessionId === null ? consumedHandoff : null;
  const visiblePinnedEntity = handoffPin?.pinnedEntityId
    ? { id: handoffPin.pinnedEntityId, name: handoffPin.pinnedEntityName ?? null }
    : pinnedEntityId
      ? { id: pinnedEntityId, name: pinnedEntityName }
      : null;

  useChatHandoffHydration({
    consumeHandoff,
    chatHandoffRef,
    initialMessagesLength: initialMessages.length,
    initialSessionId,
    sendMessage,
    setConsumedHandoff,
    teamId,
  });
  const stickToBottomOnNextMessage = useStickTranscriptToBottom(scrollRef, messages, status);

  function submit(text: string): boolean {
    const t = text.trim();
    if (!t || isStreaming || history.saveBlocked) return false;
    history.reset();
    stickToBottomOnNextMessage();
    void sendMessage({ text: t });
    return true;
  }

  function retryAnswer() {
    history.reset();
    stickToBottomOnNextMessage();
    void regenerate();
  }

  return (
    <div className={cn('flex h-full min-h-0 flex-col', compact ? 'gap-3' : 'gap-4')}>
      <PinnedEntityBanner
        pinnedEntityId={visiblePinnedEntity?.id ?? null}
        pinnedEntityName={visiblePinnedEntity?.name ?? null}
        sessionId={sessionId}
        onUnpinned={() => {
          setConsumedHandoff(null);
          router.refresh();
        }}
      />
      <ChatContextBadges refs={visibleTrail} compact={compact} />
      <ChatTranscript
        compact={compact}
        emptyHint={emptyHint}
        emptyTitle={emptyTitle}
        suggestionPrompts={suggestionPrompts}
        isStreaming={isStreaming}
        messages={messages}
        approvalsBlocked={history.saveBlocked}
        onToolApprovalResponse={approveTool}
        onSuggestion={submit}
        scrollRef={scrollRef}
        teamName={teamName}
      />
      {isStreaming ? null : (
        <MissingAnswer
          error={error}
          onRetry={
            !history.saveBlocked && canRetryAnswer(messages.at(-1), error) ? retryAnswer : null
          }
        />
      )}
      <ChatSessionControls
        sessionId={sessionId}
        messages={messages}
        isStreaming={isStreaming}
        history={history}
        initialPrompt={initialPrompt}
        setMessages={setMessages}
        onSubmit={submit}
        onStop={() => {
          void stop();
        }}
        pinned={Boolean(visiblePinnedEntity)}
      />
    </div>
  );
}

function useChatHandoffHydration({
  consumeHandoff,
  chatHandoffRef,
  initialMessagesLength,
  initialSessionId,
  sendMessage,
  setConsumedHandoff,
  teamId,
}: {
  consumeHandoff: boolean;
  chatHandoffRef: RefObject<ChatHandoff | null>;
  initialMessagesLength: number;
  initialSessionId: string | null;
  sendMessage: (input: { text: string }) => void | Promise<void>;
  setConsumedHandoff: (handoff: ChatHandoff | null) => void;
  teamId: string;
}) {
  const handoffConsumedRef = useRef(false);
  // react-doctor-disable-next-line react-doctor/no-event-handler -- One-time sessionStorage handoff can only run after mount; sending a Home prompt is that hydration, not a click handler.
  useEffect(() => {
    if (!consumeHandoff) return;
    // The SDK stops its chat during Strict Mode's effect cleanup. Consume and
    // send only after that setup/cleanup cycle, otherwise it cancels the prompt
    // before the request starts and the one-time handoff is already gone.
    let active = true;
    queueMicrotask(() => {
      if (!active || handoffConsumedRef.current) return;
      handoffConsumedRef.current = true;
      let handoff: ChatHandoff | null = null;
      try {
        handoff = consumeChatHandoffEntry(window.sessionStorage, teamId);
      } catch {
        return;
      }
      if (!handoff) return;
      chatHandoffRef.current = handoff;
      // react-doctor-disable-next-line react-doctor/no-adjust-state-on-prop-change, react-doctor/no-chain-state-updates -- This hydrates a consumed one-time sessionStorage message after SSR; it does not mirror a prop or chain derived state.
      setConsumedHandoff(handoff);
      // react-doctor-disable-next-line react-doctor/no-event-handler -- Home Ask stores the prompt in sessionStorage; sending it after mount is hydration, not a click handler.
      if (!initialSessionId && handoff.prompt) void sendMessage({ text: handoff.prompt });
    });
    return () => {
      active = false;
    };
  }, [
    chatHandoffRef,
    consumeHandoff,
    initialMessagesLength,
    initialSessionId,
    sendMessage,
    setConsumedHandoff,
    teamId,
  ]);
}

function useStickTranscriptToBottom(
  scrollRef: RefObject<HTMLDivElement | null>,
  messages: UIMessage[],
  status: string,
) {
  const forceNext = useRef(false);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (forceNext.current || distanceFromBottom < 80) {
      forceNext.current = false;
      el.scrollTop = el.scrollHeight;
    }
  }, [messages, scrollRef, status]);
  // A user's own send always lands at the bottom, even when they had scrolled up.
  return () => {
    forceNext.current = true;
  };
}

const chatFooterActionClassName =
  'inline-flex min-h-6 items-center rounded-sm text-xs text-fg-muted underline-offset-4 hover:underline focus-visible:underline disabled:opacity-50';

function ChatSessionControls({
  sessionId,
  messages,
  isStreaming,
  history,
  initialPrompt,
  setMessages,
  onSubmit,
  onStop,
  pinned,
}: {
  sessionId: string | null;
  messages: UIMessage[];
  isStreaming: boolean;
  history: ReturnType<typeof useChatHistorySave>;
  initialPrompt: string | null;
  setMessages: (update: (messages: UIMessage[]) => UIMessage[]) => void;
  onSubmit: (text: string) => boolean;
  onStop: () => void;
  pinned: boolean;
}) {
  return (
    <>
      <ReviewUnstartedSteps
        sessionId={sessionId}
        message={messages.at(-1)}
        isStreaming={isStreaming || history.saveBlocked}
        setMessages={setMessages}
      />
      <ChatSaveNotice
        save={history.activeSave}
        retrying={history.retrying}
        onRetry={history.retrySave}
      />
      <div className="flex shrink-0 flex-col gap-1">
        <ChatComposer
          initialPrompt={initialPrompt}
          isStreaming={isStreaming}
          saveBlocked={history.saveBlocked}
          onSubmit={onSubmit}
          onStop={onStop}
        />
        {sessionId && !isStreaming && messages.length > 0 && (
          <div className="flex items-center justify-end gap-3">
            <ChatHandoffControl sessionId={sessionId} pinned={pinned} messages={messages} />
            <Link
              href={`/app/diagnostics?session=${encodeURIComponent(sessionId)}`}
              prefetch={false}
              className={chatFooterActionClassName}
            >
              Report an issue
            </Link>
          </div>
        )}
      </div>
    </>
  );
}

function ChatHandoffControl({
  sessionId,
  pinned,
  messages,
}: {
  sessionId: string;
  pinned: boolean;
  messages: UIMessage[];
}) {
  if (!pinned) return null;
  const message = messages.find(
    (item) =>
      item.role === 'assistant' &&
      item.parts.some((part) => part.type === 'text' && numberCitations(part.text).size > 0),
  );
  return message ? <SaveHandoffButton sessionId={sessionId} messageId={message.id} /> : null;
}

function SaveHandoffButton({ sessionId, messageId }: { sessionId: string; messageId: string }) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  return (
    <button
      className={chatFooterActionClassName}
      type="button"
      disabled={saving}
      title="Save a snapshot for teammates who can read the project and its sources"
      onClick={async () => {
        setSaving(true);
        const id = `handoff:${messageId}`;
        try {
          const result = await notifyAction({
            id,
            loading: 'Saving handoff…',
            success: 'Handoff saved',
            error: 'Couldn’t save handoff',
            run: () => saveProjectHandoff(sessionId, messageId),
          });
          if ('id' in result && result.id) router.push(`/app/handoffs/${result.id}`);
        } catch {
          notifyError(id, 'Couldn’t complete handoff');
        } finally {
          setSaving(false);
        }
      }}
    >
      Save handoff
    </button>
  );
}

function useSavedChat(
  sessionId: string | null,
  transport: DefaultChatTransport<UIMessage>,
  initialMessages: UIMessage[],
  refresh: () => void,
) {
  const history = useChatHistorySave(sessionId, refresh);
  const {
    messages,
    setMessages,
    sendMessage,
    regenerate,
    stop,
    status,
    error,
    addToolApprovalResponse,
  } = useChat({
    transport,
    messages: initialMessages,
    onData: history.onData,
    onFinish: ({ message }) => {
      if (
        history.mayContinue() &&
        message.parts.some(
          (part) =>
            isToolUIPart(part) &&
            getToolName(part).startsWith('execute_') &&
            part.state === 'output-available',
        )
      )
        refresh();
    },
    sendAutomaticallyWhen: (input) =>
      history.mayContinue() && lastAssistantMessageIsCompleteWithApprovalResponses(input),
  });

  const isStreaming = status === 'streaming' || status === 'submitted';
  const approvalsBlocked = history.saveBlocked || isStreaming;
  // Stable between turns, so finished messages skip rendering while an answer streams.
  const approveTool = useCallback(
    (approval: Parameters<typeof addToolApprovalResponse>[0]) => {
      if (!approvalsBlocked) void addToolApprovalResponse(approval);
    },
    [addToolApprovalResponse, approvalsBlocked],
  );
  return {
    history,
    messages,
    setMessages,
    sendMessage,
    regenerate,
    stop,
    status,
    error,
    isStreaming,
    approveTool,
  };
}

function ReviewUnstartedSteps({
  sessionId,
  message,
  isStreaming,
  setMessages,
}: {
  sessionId: string | null;
  message: UIMessage | undefined;
  isStreaming: boolean;
  setMessages: (update: (messages: UIMessage[]) => UIMessage[]) => void;
}) {
  const [resuming, startResume] = useTransition();
  if (!sessionId || !message || isStreaming || !resumableApprovalMessage(message)) return null;
  const messageId = message.id;
  return (
    <Button
      type="button"
      className="self-start"
      variant="outline"
      size="sm"
      disabled={resuming}
      onClick={() => {
        startResume(async () => {
          const result = await prepareChatApprovalResumeAction({ sessionId, messageId }).catch(
            () => ({ error: 'Could not prepare chat approval.' }),
          );
          if ('message' in result && result.message) {
            const prepared = result.message;
            setMessages((current) =>
              current.map((entry) => (entry.id === messageId ? prepared : entry)),
            );
          } else {
            notifyError('chat-approval-resume', result.error ?? 'Could not prepare chat approval.');
          }
        });
      }}
    >
      {resuming ? 'Loading approvals…' : 'Review unstarted steps'}
    </Button>
  );
}

function resumableApprovalMessage(message: UIMessage | undefined): boolean {
  if (message?.role !== 'assistant') return false;
  const recoveryStates = message.parts.flatMap((part) =>
    part.type === 'data-tool-history' ? [(part.data as { state?: string }).state] : [],
  );
  return (
    recoveryStates.includes('approval-unstarted') &&
    !message.parts.some(
      (part) =>
        isToolUIPart(part) &&
        part.approval &&
        (part.state === 'approval-requested' ||
          part.state === 'output-error' ||
          part.state === 'output-denied' ||
          (part.state === 'output-available' &&
            part.output !== null &&
            typeof part.output === 'object' &&
            'error' in part.output)),
    ) &&
    !recoveryStates.some((state) => state === 'approval-needs-check' || state === 'output-denied')
  );
}

function useChatHistorySave(sessionId: string | null, refresh: () => void) {
  const [save, setSave] = useState<ChatSaveResult | null>(null);
  const [retrying, startRetry] = useTransition();
  const lastSave = useRef<ChatSaveResult | null>(null);
  const activeSave = save?.sessionId === sessionId ? save : null;
  const saveBlocked = Boolean(sessionId && activeSave && activeSave.status !== 'saved');

  function updateSave(result: ChatSaveResult | null) {
    lastSave.current = result;
    setSave(result);
  }

  function retrySave() {
    if (activeSave?.status !== 'retry' || retrying) return;
    startRetry(async () => {
      try {
        const response = await fetch('/api/chat/save', {
          method: 'POST',
          headers: { 'content-type': 'text/plain' },
          body: activeSave.token,
        });
        if (lastSave.current !== activeSave) return;
        if (response.ok) {
          updateSave({ sessionId: activeSave.sessionId, status: 'saved' });
          refresh();
        } else if (response.status === 409) {
          updateSave({ sessionId: activeSave.sessionId, status: 'conflict' });
        } else if (response.status === 400) {
          updateSave({ sessionId: activeSave.sessionId, status: 'unavailable' });
        } else {
          notifyError('chat-save', 'Unable to save this answer. Try again.');
        }
      } catch {
        notifyError('chat-save', 'Unable to save this answer. Try again.');
      }
    });
  }

  return {
    activeSave,
    retrying,
    saveBlocked,
    retrySave,
    reset: () => {
      updateSave(null);
    },
    onData: (part: { type: string; data: unknown }) => {
      if (part.type === 'data-turn-save') updateSave(part.data as ChatSaveResult);
    },
    mayContinue: () => {
      const latest = lastSave.current;
      return latest?.sessionId !== sessionId || latest.status === 'saved';
    },
  };
}

function useChatSessionTransport({
  initialSessionId,
  initialPinnedEntityId,
  chatHandoffRef,
  search,
  dashboardContext,
  contextTrail,
  onSessionIdChange,
  updateUrlOnSessionCreate,
}: {
  initialSessionId: string | null;
  initialPinnedEntityId: string | null;
  chatHandoffRef: RefObject<ChatHandoff | null>;
  search: URLSearchParams;
  dashboardContext?: DashboardChatContext | null;
  contextTrail?: ChatContextRef[];
  onSessionIdChange?: (sessionId: string) => void;
  updateUrlOnSessionCreate: boolean;
}) {
  const [sessionId, setSessionId] = useState<string | null>(initialSessionId);
  const sessionIdRef = useRef<string | null>(initialSessionId);
  const searchRef = useRef(search);
  const dashboardContextRef = useRef<DashboardChatContext | null | undefined>(dashboardContext);
  const contextTrailRef = useRef<ChatContextRef[] | undefined>(contextTrail);
  const pinnedEntityIdRef = useRef<string | null>(initialPinnedEntityId);
  const onSessionIdChangeRef = useRef(onSessionIdChange);
  const sessionCreateAttempted = useRef(initialSessionId !== null);
  const requestAskedForNewSession = useRef(false);

  useEffect(() => {
    sessionIdRef.current = sessionId;
  }, [sessionId]);

  useEffect(() => {
    searchRef.current = search;
  }, [search]);

  useEffect(() => {
    dashboardContextRef.current = dashboardContext;
  }, [dashboardContext]);

  useEffect(() => {
    contextTrailRef.current = contextTrail;
  }, [contextTrail]);

  useEffect(() => {
    pinnedEntityIdRef.current = initialPinnedEntityId;
  }, [initialPinnedEntityId]);

  useEffect(() => {
    onSessionIdChangeRef.current = onSessionIdChange;
  }, [onSessionIdChange]);

  // Keep transport state aligned when the host page swaps `session=` in response
  // to navigation (for example opening a historical thread). -- event logic is
  // a prop-driven sync that must run outside interaction handlers.
  // react-doctor-disable-next-line react-doctor/no-event-handler
  useEffect(() => {
    sessionIdRef.current = initialSessionId;
    setSessionId(initialSessionId);
    // react-doctor-disable-next-line react-doctor/no-event-handler
    if (initialSessionId === null) {
      sessionCreateAttempted.current = false;
    }
  }, [initialSessionId]);

  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: '/api/chat',
        prepareSendMessagesRequest: ({ id, messages, body, trigger, messageId }) => ({
          body: { ...body, id, trigger, messageId, messages: chatRequestMessages(messages) },
        }),
        body: () => {
          const askForNew = sessionIdRef.current === null && !sessionCreateAttempted.current;
          if (askForNew) sessionCreateAttempted.current = true;
          requestAskedForNewSession.current = askForNew;
          const handoff = askForNew ? chatHandoffRef.current : null;
          return {
            sessionId: sessionIdRef.current ?? undefined,
            startNewSession: askForNew,
            pinnedEntityId: askForNew
              ? (handoff?.pinnedEntityId ?? pinnedEntityIdRef.current ?? undefined)
              : undefined,
            dashboardContext:
              chatHandoffRef.current?.context ?? dashboardContextRef.current ?? undefined,
            contextTrail: contextTrailRef.current,
          };
        },
        fetch: Object.assign(
          async (url: Parameters<typeof fetch>[0], init: Parameters<typeof fetch>[1]) => {
            try {
              const res = await fetch(url, init);
              if (!res.ok) {
                const data = (await res
                  .clone()
                  .json()
                  .catch(() => null)) as { error?: string } | null;
                throw new Error(chatErrorMessage(data?.error, res.status));
              }
              const id = res.headers.get('x-tl-session-id');
              if (id) {
                if (requestAskedForNewSession.current) chatHandoffRef.current = null;
                if (id !== sessionIdRef.current) {
                  sessionIdRef.current = id;
                  setSessionId(id);
                  onSessionIdChangeRef.current?.(id);
                  if (updateUrlOnSessionCreate && typeof window !== 'undefined') {
                    window.history.replaceState(
                      null,
                      '',
                      `/app/chat?session=${encodeURIComponent(id)}`,
                    );
                  }
                }
              } else if (requestAskedForNewSession.current && sessionIdRef.current === null) {
                sessionCreateAttempted.current = false;
              }
              requestAskedForNewSession.current = false;
              return res;
            } catch (error) {
              if (requestAskedForNewSession.current && sessionIdRef.current === null) {
                sessionCreateAttempted.current = false;
              }
              requestAskedForNewSession.current = false;
              throw error;
            }
          },
          { preconnect: globalThis.fetch.preconnect },
        ),
      }),
    [chatHandoffRef, updateUrlOnSessionCreate],
  );

  return { sessionId, transport };
}

function PinnedEntityBanner({
  pinnedEntityId,
  pinnedEntityName,
  sessionId,
  onUnpinned,
}: {
  pinnedEntityId: string | null;
  pinnedEntityName: string | null;
  sessionId: string | null;
  onUnpinned: () => void;
}) {
  if (!pinnedEntityId) return null;
  const displayLabel = displayObjectLabel(
    pinnedEntityName ? { canonicalName: pinnedEntityName } : null,
  );
  const label = displayLabel === 'Untitled object' ? 'Unavailable object' : displayLabel;
  return (
    <div className="flex shrink-0 items-center gap-2 self-start rounded-full border border-signal/30 bg-signal-soft py-1 pl-3 pr-1 text-xs">
      <Link
        href={`/app/objects/${pinnedEntityId}`}
        className="text-signal underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-strong focus-visible:ring-offset-2 focus-visible:ring-offset-bg"
      >
        About {label}
      </Link>
      {sessionId && (
        <button
          type="button"
          aria-label={`Remove ${label}`}
          onClick={() => {
            void unpinChatSessionAction({ sessionId })
              .then(onUnpinned)
              .catch(() => {
                notifyError('chat:unpin', 'Couldn’t remove the pinned chat');
              });
          }}
          className="flex size-6 items-center justify-center rounded-full text-fg-muted transition-colors hover:bg-signal-soft hover:text-signal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-strong focus-visible:ring-offset-2 focus-visible:ring-offset-bg"
        >
          <X aria-hidden="true" className="size-3" />
        </button>
      )}
    </div>
  );
}

function ChatContextBadges({ refs, compact }: { refs: ChatContextRef[]; compact: boolean }) {
  if (refs.length === 0) return null;
  return (
    <div
      className={cn('flex flex-wrap gap-1.5', compact && 'max-h-16 overflow-y-auto')}
      aria-label="Conversation context"
    >
      {refs.map((ref, index) => (
        <Link
          key={chatContextKey(ref)}
          href={ref.href}
          className={cn(
            'max-w-full truncate rounded-sm border px-2 py-0.5 text-xs no-underline',
            index === 0
              ? 'border-signal/30 bg-signal-soft text-signal'
              : 'border-border bg-surface text-fg-muted hover:text-fg',
          )}
          title={ref.label}
        >
          {ref.label}
        </Link>
      ))}
    </div>
  );
}

function ChatTranscript({
  compact,
  emptyHint,
  emptyTitle,
  suggestionPrompts,
  isStreaming,
  messages,
  approvalsBlocked,
  onToolApprovalResponse,
  onSuggestion,
  scrollRef,
  teamName,
}: {
  compact: boolean;
  emptyHint?: string | null;
  emptyTitle?: string | null;
  suggestionPrompts?: readonly string[];
  isStreaming: boolean;
  messages: UIMessage[];
  approvalsBlocked: boolean;
  onToolApprovalResponse: (input: { id: string; approved: boolean; reason?: string }) => void;
  onSuggestion: (text: string) => void;
  scrollRef: RefObject<HTMLDivElement | null>;
  teamName: string;
}) {
  return (
    <div
      ref={scrollRef}
      role="region"
      aria-label="Conversation transcript"
      className={cn(
        'min-h-0 flex-1 overflow-y-auto',
        !compact && 'md:first:pt-4',
        messages.length === 0 && !compact && 'flex flex-col justify-end',
      )}
    >
      {messages.length === 0 ? (
        <ChatEmptyState
          compact={compact}
          emptyHint={emptyHint}
          emptyTitle={emptyTitle}
          suggestionPrompts={suggestionPrompts}
          onSuggestion={onSuggestion}
          teamName={teamName}
        />
      ) : (
        <MessageList
          compact={compact}
          isStreaming={isStreaming}
          approvalsBlocked={approvalsBlocked}
          messages={messages}
          onToolApprovalResponse={onToolApprovalResponse}
        />
      )}
    </div>
  );
}

function ChatEmptyState({
  compact,
  emptyHint,
  emptyTitle,
  suggestionPrompts,
  onSuggestion,
  teamName,
}: {
  compact: boolean;
  emptyHint?: string | null;
  emptyTitle?: string | null;
  suggestionPrompts?: readonly string[];
  onSuggestion: (text: string) => void;
  teamName: string;
}) {
  const prompts = suggestionPrompts ?? SUGGESTIONS;
  if (compact) {
    return (
      <p className="pt-1 text-sm text-fg-muted">
        {emptyHint ?? `Ask about ${teamName}'s timeline`}
      </p>
    );
  }
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 py-8 sm:py-12">
      <div>
        <h2 className="text-xl font-semibold tracking-tight text-fg">
          {emptyTitle ?? `Ask anything about ${teamName}'s timeline`}
        </h2>
        {emptyHint ? <p className="mt-2 text-sm leading-6 text-fg-muted">{emptyHint}</p> : null}
      </div>
      <div className="flex flex-wrap gap-2">
        {prompts.map((suggestion) => (
          <button
            key={suggestion}
            type="button"
            onClick={() => {
              onSuggestion(suggestion);
            }}
            className="rounded-sm border border-border bg-surface px-3 py-2.5 text-left text-sm text-fg-muted transition-colors hover:border-border-strong hover:bg-surface-2 hover:text-fg"
          >
            {suggestion}
          </button>
        ))}
      </div>
    </div>
  );
}

function MessageList({
  compact,
  isStreaming,
  messages,
  approvalsBlocked,
  onToolApprovalResponse,
}: {
  compact: boolean;
  isStreaming: boolean;
  messages: UIMessage[];
  approvalsBlocked: boolean;
  onToolApprovalResponse: (input: { id: string; approved: boolean; reason?: string }) => void;
}) {
  return (
    <ol className={cn('flex flex-col', compact ? 'gap-4' : 'gap-6')}>
      {messages.map((message) => (
        <ChatMessage
          key={message.id}
          message={message}
          isActive={isStreaming && message.id === messages.at(-1)?.id}
          canApprove={!approvalsBlocked && !isStreaming && message.id === messages.at(-1)?.id}
          onToolApprovalResponse={onToolApprovalResponse}
        />
      ))}
      {isStreaming && (
        <li>
          <InlineSpinner label="Thinking…" />
        </li>
      )}
    </ol>
  );
}

/** Memoized: an answer streams by replacing only its own message. */
const ChatMessage = memo(function ChatMessage({
  message,
  isActive,
  canApprove,
  onToolApprovalResponse,
}: {
  message: UIMessage;
  isActive: boolean;
  canApprove: boolean;
  onToolApprovalResponse: (input: { id: string; approved: boolean; reason?: string }) => void;
}) {
  const isUser = message.role === 'user';
  const citationNumbers = useMemo(
    () =>
      numberCitations(
        message.parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n'),
      ),
    [message.parts],
  );
  return (
    <li className={cn('flex flex-col gap-1.5', isUser ? 'items-end' : 'items-start')}>
      <span className="px-1 text-xs text-fg-dim">{isUser ? 'You' : 'Agent'}</span>
      <div
        className={cn(
          'max-w-[90%] text-sm leading-relaxed',
          isUser
            ? 'rounded-sm bg-surface-2 px-4 py-2.5 text-fg'
            : 'border-l-2 border-signal bg-transparent py-1 pl-4 pr-1 text-fg',
        )}
      >
        <div className="space-y-2">
          {message.parts.map((part, idx) => (
            <ChatMessagePart
              key={`${message.id}-${String(idx)}`}
              citationNumbers={citationNumbers}
              part={part}
              isActive={isActive}
              canApprove={canApprove}
              onToolApprovalResponse={onToolApprovalResponse}
            />
          ))}
          {!isUser ? <AnswerEvidence metadata={message.metadata} /> : null}
        </div>
      </div>
    </li>
  );
});

function AnswerEvidence({ metadata }: { metadata: unknown }) {
  const region = useRegionalFormat();
  const parsed = answerEvidenceSchema.safeParse(
    (metadata as { answerEvidence?: unknown } | null | undefined)?.answerEvidence,
  );
  if (!parsed.success || parsed.data.length === 0) return null;
  const incomplete = parsed.data.some((source) => source.status !== 'queried');
  return (
    <details className="mt-2 border-t border-border pt-2 text-xs text-fg-muted">
      <summary className="w-fit cursor-pointer py-1 font-medium">
        {incomplete ? 'Sources checked · partial coverage' : 'Sources checked'}
      </summary>
      <ul className="mt-1 grid gap-2">
        {parsed.data.map(({ source, status, latest }) => (
          <li key={source}>
            <span className="font-medium text-fg">{answerEvidenceSourceLabel(source)}</span>
            {status === 'unavailable' ? ' · Unavailable or partial' : null}
            {status === 'indexing' ? ' · Still indexing' : null}
            {latest && (latest.date || latest.version) ? (
              <div className="flex flex-wrap items-baseline gap-x-1.5">
                <span>
                  {latest.basis === 'observed'
                    ? 'Latest relevant observation'
                    : latest.basis === 'uploaded'
                      ? 'Latest relevant upload'
                      : 'Latest relevant evidence'}
                  {latest.date ? ` · ${formatDisplayDate(latest.date, region)}` : ''}
                  {latest.version ? ` · Document v${String(latest.version)}` : ''}
                </span>
                {latest.citation ? <CitationText text={latest.citation} /> : null}
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </details>
  );
}

function ChatMessagePart({
  citationNumbers,
  isActive,
  canApprove,
  part,
  onToolApprovalResponse,
}: {
  citationNumbers: Map<string, number>;
  part: UIMessage['parts'][number];
  isActive: boolean;
  canApprove: boolean;
  onToolApprovalResponse: (input: { id: string; approved: boolean; reason?: string }) => void;
}) {
  if (part.type === 'text') {
    return <CitationText numbers={citationNumbers} text={part.text} />;
  }
  if (part.type === 'data-tool-history') {
    const data = part.data as { name: string; state: string; input?: unknown };
    return <ToolStep name={data.name} state={data.state} input={data.input} />;
  }
  if (!isToolUIPart(part)) return null;
  return (
    <ToolStep
      name={getToolName(part)}
      state={
        part.state === 'approval-requested' && !canApprove ? 'approval-unavailable' : part.state
      }
      input={part.input}
      output={part.output}
      errorText={part.errorText}
      isActive={isActive}
      approval={part.approval}
      onApprovalResponse={onToolApprovalResponse}
    />
  );
}

function ChatSaveNotice({
  save,
  retrying,
  onRetry,
}: {
  save: ChatSaveResult | null;
  retrying: boolean;
  onRetry: () => void;
}) {
  if (!save || save.status === 'saved') return null;
  return (
    <div className="min-w-0 shrink-0">
      <p role="alert" className="notice-badge">
        {save.status === 'conflict'
          ? 'Chat history changed before this answer could be saved.'
          : 'This answer could not be saved to chat history.'}
      </p>
      {save.status === 'retry' && (
        <button
          type="button"
          className="min-h-9 text-sm underline disabled:opacity-50"
          onClick={onRetry}
          disabled={retrying}
        >
          {retrying ? 'Saving…' : 'Retry save'}
        </button>
      )}
    </div>
  );
}

/** Asking again would drop an assistant turn's approval decisions, so those are never replayed. */
function canRetryAnswer(last: UIMessage | undefined, error: Error | undefined): boolean {
  if (last?.role === 'user') return true;
  return Boolean(
    error && last && !last.parts.some((part) => isToolUIPart(part) && part.approval !== undefined),
  );
}

function MissingAnswer({
  error,
  onRetry,
}: {
  error: Error | undefined;
  onRetry: (() => void) | null;
}) {
  if (!error && !onRetry) return null;
  return (
    <div className="min-w-0 shrink-0">
      {error ? (
        <div role="alert">
          <p className="notice-badge">{error.message || 'Unable to answer right now.'}</p>
          <p className="mt-1 text-xs text-fg-muted">
            Your question is still in the conversation. Timeline history is still available.
          </p>
        </div>
      ) : (
        <p className="text-xs text-fg-muted">Your last question has no answer.</p>
      )}
      {onRetry ? (
        <button type="button" className="min-h-9 text-sm underline" onClick={onRetry}>
          Try again
        </button>
      ) : null}
    </div>
  );
}

/** Owns the draft, so typing never renders the transcript. */
function ChatComposer({
  initialPrompt,
  isStreaming,
  saveBlocked,
  onSubmit,
  onStop,
}: {
  initialPrompt: string | null;
  isStreaming: boolean;
  saveBlocked: boolean;
  onSubmit: (text: string) => boolean;
  onStop: () => void;
}) {
  const [input, setInput] = useState(initialPrompt ?? '');
  function submit() {
    if (onSubmit(input)) setInput('');
  }
  return (
    <div className="shrink-0">
      <div className="relative rounded-sm border border-border bg-surface focus-within:border-border-strong focus-within:ring-2 focus-within:ring-signal/40 focus-within:ring-offset-2 focus-within:ring-offset-bg">
        <label htmlFor="chat-composer" className="sr-only">
          Ask the timeline
        </label>
        <p id="chat-composer-hint" className="sr-only">
          Press Enter to send or Shift+Enter for a new line.
        </p>
        <textarea
          id="chat-composer"
          name="message"
          aria-describedby="chat-composer-hint"
          rows={2}
          maxLength={4000}
          value={input}
          onChange={(e) => {
            setInput(e.target.value);
          }}
          onKeyDown={(event) => {
            if (
              event.key !== 'Enter' ||
              event.shiftKey ||
              event.nativeEvent.isComposing ||
              // Safari can report composition Enter after clearing isComposing.
              // eslint-disable-next-line @typescript-eslint/no-deprecated
              event.nativeEvent.keyCode === 229
            ) {
              return;
            }
            event.preventDefault();
            submit();
          }}
          placeholder="Ask the timeline…"
          disabled={saveBlocked}
          className="block min-h-10 max-h-[min(10rem,35dvh)] w-full resize-none overflow-y-auto rounded-sm bg-transparent py-2 pr-12 pl-3 text-base leading-6 [field-sizing:content] focus:outline-none sm:text-sm"
        />
        <button
          type="button"
          onClick={(event) => {
            if (!isStreaming) submit();
            // The second click of a double-click on Send must not stop the new answer.
            else if (event.detail < 2) onStop();
          }}
          disabled={!isStreaming && (saveBlocked || !input.trim())}
          aria-label={isStreaming ? 'Stop' : 'Send'}
          className="absolute right-1 bottom-1 grid size-8 place-items-center rounded-sm bg-signal text-signal-fg transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-strong focus-visible:ring-offset-2 focus-visible:ring-offset-bg disabled:opacity-30"
        >
          {isStreaming ? (
            <Square aria-hidden="true" className="size-3.5 fill-current" />
          ) : (
            <Send aria-hidden="true" className="size-4" />
          )}
        </button>
      </div>
    </div>
  );
}
