import { randomUUID } from 'node:crypto';

import * as agent from '@timeline/shared/agent';
import type { TeamScope } from '@timeline/shared/team-scope';
import { createUIMessageStream, createUIMessageStreamResponse, type UIMessage } from 'ai';

import { fallbackChatTitle, messageText } from '@/app/api/chat/chat-title';
import { handoffProvenance } from '@/app/api/chat/handoff-provenance';
import { saveChatTurn, type ChatSaveResult } from '@/lib/chat-turn-save';
import { reportCaughtError } from '@/lib/sentry-report';

// Deterministic chat for browser E2E runs: answers from scoped workspace reads without calling a
// model, so specs can assert streaming, persistence and citations. Never enabled in production.
export function deterministicChatEnabled(): boolean {
  return process.env.NODE_ENV !== 'production' && process.env.E2E_DETERMINISTIC_CHAT === '1';
}

async function titleSession(
  scope: TeamScope,
  sessionId: string,
  titleSourceMessage: UIMessage | null,
): Promise<void> {
  const question = messageText(titleSourceMessage);
  if (!question) return;
  await scope.objects.setUniqueChatSessionTitle(sessionId, fallbackChatTitle(question), {
    touchUpdatedAt: false,
  });
}

function chooseDeterministicEvent(
  question: string,
  events: Awaited<ReturnType<TeamScope['timeline']['listEvents']>>,
) {
  const q = question.toLowerCase();
  if (q.includes('degraded')) return null;
  return (
    events.find((event) => {
      const text = event.contentText?.toLowerCase() ?? '';
      return text.length > 0 && q.includes(text);
    }) ??
    events.find((event) => {
      const text = event.contentText?.toLowerCase() ?? '';
      if (q.includes('specific')) return text.includes('specific');
      if (q.includes('private')) return text.includes('private');
      return text.includes('chat') || text.includes('team');
    }) ??
    null
  );
}

function chooseByQuestion<T>(question: string, items: T[], text: (item: T) => string): T[] {
  const q = question.toLowerCase();
  const tokens = q
    .split(/[^a-z0-9]+/i)
    .filter((token) => token.length >= 4 && !['what', 'does', 'from', 'state'].includes(token));
  const matches = items.filter((item) => {
    const value = text(item).toLowerCase();
    return value.length > 0 && (q.includes(value) || tokens.some((token) => value.includes(token)));
  });
  return matches.length > 0 ? matches : items.slice(0, 3);
}

async function deterministicWorkspaceState(input: { scope: TeamScope; question: string }) {
  // Look the subject up by name first: other E2E specs create records in
  // parallel and can push this one out of the most recent window.
  const subject = /\bfor (.+?)\??$/i.exec(input.question.trim())?.[1]?.trim();
  const listObjects = async (filter: { type?: 'task' }) => {
    const base = { ...filter, archived: false, limit: 50 };
    const named = subject ? await input.scope.objects.listObjects({ ...base, query: subject }) : [];
    return named.length > 0 ? named : input.scope.objects.listObjects(base);
  };
  const listCalendar = async () => {
    const window = {
      from: new Date('2000-01-01T00:00:00.000Z'),
      to: new Date('2100-01-01T00:00:00.000Z'),
      limit: 50,
    };
    const named = subject
      ? (await input.scope.calendar.listCalendarEventPage({ ...window, search: subject })).events
      : [];
    return named.length > 0 ? named : input.scope.calendar.listCalendarEvents(window);
  };
  const [tasks, objectsList, calendarEvents] = await Promise.all([
    listObjects({ type: 'task' }),
    listObjects({}),
    listCalendar(),
  ]);
  const matchedTasks = chooseByQuestion(input.question, tasks, (task) =>
    [task.canonicalName, task.status, task.stage ?? ''].join(' '),
  );
  const matchedObjects = chooseByQuestion(
    input.question,
    objectsList.filter((item) => item.type !== 'task'),
    (item) => [item.canonicalName, item.status, item.stage ?? ''].join(' '),
  );
  const matchedCalendar = chooseByQuestion(input.question, calendarEvents, (event) =>
    [event.title, event.description ?? '', event.location ?? ''].join(' '),
  );
  const results = {
    tasks: matchedTasks.map((task) => ({
      id: task.id,
      name: task.canonicalName,
      status: task.status,
      stage: task.stage,
      dueAt: task.dueAt?.toISOString() ?? null,
    })),
    objects: matchedObjects.map((item) => ({
      id: item.id,
      name: item.canonicalName,
      type: item.type,
      status: item.status,
      stage: item.stage,
    })),
    calendar: matchedCalendar.map((event) => ({
      id: event.id,
      title: event.title,
      startAt: event.startAt.toISOString(),
      allDay: event.allDay,
    })),
  };
  const lines: string[] = [];
  for (const task of results.tasks) {
    lines.push(`Task: ${task.name} (${task.status}) [ent:${task.id}]`);
  }
  for (const item of results.objects) {
    lines.push(
      `Object: ${item.name} (${item.status}${item.stage ? `, stage ${item.stage}` : ''}) [ent:${item.id}]`,
    );
  }
  for (const event of results.calendar) {
    lines.push(`Calendar: ${event.title} (${event.startAt.slice(0, 10)})`);
  }
  return {
    output: {
      count: results.tasks.length + results.objects.length + results.calendar.length,
      ...results,
    },
    answer:
      lines.length > 0
        ? lines.join('\n')
        : "I couldn't verify any durable workspace state for that question.",
  };
}

export async function deterministicChatResponse(input: {
  scope: TeamScope;
  sessionId: string | undefined;
  latestUserMessage: UIMessage | null;
  titleSourceMessage: UIMessage | null;
  shouldTitleSession: boolean;
  saveUnavailable: boolean;
  expectedRevision: string | null;
  freshTurn: boolean;
}): Promise<Response> {
  const question = messageText(input.latestUserMessage);
  const wantsWorkspaceState =
    /\b(task|calendar|object|status|stage|durable|workspace state)\b/i.test(question) &&
    !/\btimeline\b/i.test(question);
  const toolCallId = randomUUID();
  const textId = randomUUID();
  const toolInput = { query: question };
  const toolName = wantsWorkspaceState ? 'list_workspace_state' : 'search_timeline';
  let toolOutput: Record<string, unknown>;
  let answer: string;
  if (wantsWorkspaceState) {
    const state = await deterministicWorkspaceState({ scope: input.scope, question });
    toolOutput = state.output;
    answer = state.answer;
  } else {
    // Look the subject up by keyword first: in a long E2E run, fixtures seeded at setup
    // fall outside the most recent window.
    const subject = /\babout (.+?)\??$/i.exec(question.trim())?.[1]?.trim();
    const subjectEvents = subject
      ? await input.scope.timeline.listEvents({ keyword: subject, limit: 5 })
      : [];
    const visibleEvents =
      subjectEvents.length > 0
        ? subjectEvents
        : await input.scope.timeline.listEvents({ limit: 50 });
    const match = chooseDeterministicEvent(question, visibleEvents);
    toolOutput = match
      ? {
          count: 1,
          results: [
            {
              eventId: match.id,
              event_id: match.id,
              snippet: match.contentText ?? '',
              citation: `[ev:${match.id}]`,
              source: match.source,
            },
          ],
        }
      : { count: 0, results: [] };
    answer = match
      ? `${match.contentText ?? 'Found a matching timeline event.'} [ev:${match.id}]`
      : "I couldn't verify that from the accessible timeline.";
  }

  const sessionId = input.sessionId;
  return createDeterministicResponse({
    streamId: textId,
    toolCallId,
    toolName,
    toolInput,
    toolOutput,
    answer,
    sessionId,
    save: sessionId
      ? async () => {
          const assistantMessage: UIMessage = {
            id: textId,
            role: 'assistant',
            parts: [
              {
                type: `tool-${toolName}`,
                toolCallId,
                state: 'output-available',
                input: toolInput,
                output: toolOutput,
              },
              { type: 'text', text: answer },
            ],
          };
          const result = await saveChatTurn({
            scope: input.scope,
            sessionId,
            expectedRevision: input.expectedRevision,
            turn: {
              userMessage: input.latestUserMessage,
              assistantMessage,
              metadata: {
                finish_reason: 'stop',
                prompt_version: agent.AGENT_PROMPT_VERSION,
                handoff_provenance: handoffProvenance(assistantMessage, input.freshTurn),
              },
            },
          });
          if (result.status === 'saved' && input.shouldTitleSession) {
            await titleSession(input.scope, sessionId, input.titleSourceMessage).catch(
              (err: unknown) => {
                reportCaughtError(err, { surface: 'background', operation: 'chat_title_update' });
              },
            );
          }
          return result;
        }
      : input.saveUnavailable
        ? () => Promise.resolve({ status: 'unavailable', sessionId: null })
        : undefined,
  });
}

function createDeterministicResponse(input: {
  streamId: string;
  toolCallId: string;
  toolName: string;
  toolInput: { query: string };
  toolOutput: Record<string, unknown>;
  answer: string;
  sessionId: string | undefined;
  save?: () => Promise<ChatSaveResult>;
}): Response {
  const stream = createUIMessageStream({
    execute: async ({ writer }) => {
      writer.write({ type: 'start', messageId: input.streamId });
      writer.write({
        type: 'tool-input-available',
        toolCallId: input.toolCallId,
        toolName: input.toolName,
        input: input.toolInput,
      });
      writer.write({
        type: 'tool-output-available',
        toolCallId: input.toolCallId,
        output: input.toolOutput,
      });
      writer.write({ type: 'text-start', id: input.streamId });
      writer.write({ type: 'text-delta', id: input.streamId, delta: input.answer });
      writer.write({ type: 'text-end', id: input.streamId });
      if (input.save)
        writer.write({ type: 'data-turn-save', transient: true, data: await input.save() });
      writer.write({ type: 'finish', finishReason: 'stop' });
    },
  });
  const response = createUIMessageStreamResponse({ stream });
  if (input.sessionId) response.headers.set('x-tl-session-id', input.sessionId);
  return response;
}
