import { CHAT_TOOL_GROUPS, chatToolNames, type ChatToolGroup } from '@timeline/shared/agent';
import { contextIdsFromTrail, type ChatContextRef } from '@timeline/shared/chat-context';
import { isToolUIPart, type ToolSet, type UIMessage } from 'ai';

/**
 * Dashboard chat sends a subset of native agent tools per turn: each tool
 * declares the keyword groups that offer it. `list_team_members` stays in
 * `core` so the model can resolve teammate names even when the user message
 * is only "assign Cameron". Keyword matchers must cover the system prompt's
 * example phrases (scheduled, pins, sentry) and any snake_case tool name the
 * user mentions.
 */
const nativeToolNamePatterns: { group: ChatToolGroup; pattern: RegExp }[] =
  CHAT_TOOL_GROUPS.flatMap((group) =>
    chatToolNames(group).map((name) => ({ group, pattern: new RegExp(`\\b${name}\\b`) })),
  );

interface ChatToolDashboardContext {
  pathname?: string;
  routeKind?: string;
  objectId?: string;
  taskId?: string;
  boardId?: string;
  boardItemId?: string;
  documentId?: string;
  calendarEventId?: string;
  calendarDate?: string;
  meetingId?: string;
}

interface ToolSelection {
  groups: ChatToolGroup[];
}

function matchesAny(value: string, patterns: RegExp[]): boolean {
  return patterns.some((pattern) => pattern.test(value));
}

function addGroupsForNamedNativeTools(question: string, groups: Set<ChatToolGroup>): void {
  const lower = question.toLowerCase();
  for (const { group, pattern } of nativeToolNamePatterns) {
    if (pattern.test(lower)) groups.add(group);
  }
}

export function selectAgentToolGroups(input: {
  question: string;
  recentMessages?: UIMessage[];
  dashboardContext?: ChatToolDashboardContext | undefined;
  contextTrail?: ChatContextRef[];
}): ToolSelection {
  const trailIds = contextIdsFromTrail(input.contextTrail ?? []);
  const objectId = input.dashboardContext?.objectId ?? trailIds.objectId;
  const taskId = input.dashboardContext?.taskId ?? trailIds.taskId;
  const boardId = input.dashboardContext?.boardId ?? trailIds.boardId;
  const boardItemId = input.dashboardContext?.boardItemId ?? trailIds.boardItemId;
  const documentId = input.dashboardContext?.documentId ?? trailIds.documentId;
  const calendarEventId = input.dashboardContext?.calendarEventId ?? trailIds.calendarEventId;
  const meetingId = input.dashboardContext?.meetingId ?? trailIds.meetingId;
  const recent = (input.recentMessages ?? []).slice(-6);
  const shortFollowup =
    /^(yes|no|do it|go ahead|please|that one|this one|rename it|change it|try again)[.!?\s]*$/i.test(
      input.question.trim(),
    );
  const contextText = shortFollowup
    ? recent
        .filter((m) => m.role === 'user')
        .flatMap((m) => m.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])))
        .join(' ')
        .slice(-2000)
    : '';
  const latest = recent.at(-1);
  const pendingNames =
    latest?.role === 'assistant'
      ? latest.parts.flatMap((p) =>
          isToolUIPart(p) && ['approval-requested', 'approval-responded'].includes(p.state)
            ? [p.type === 'dynamic-tool' ? p.toolName : p.type.slice(5)]
            : [],
        )
      : [];
  const text = `${input.question} ${contextText} ${input.dashboardContext?.routeKind ?? ''} ${
    input.dashboardContext?.pathname ?? ''
  }`.toLowerCase();
  const groups = new Set<ChatToolGroup>(['core', 'guide']);
  const hasObjectContext = Boolean(objectId ?? taskId ?? boardItemId);
  const onSetupSurface = matchesAny(text, [
    /\b(team|sources|connections|integrations|slack|telegram|mcp|settings)\b/,
  ]);
  const hasObjectMemoryIntent = matchesAny(text, [
    /\b(remember|memory|notes?|alias|aka|also known as|typo|rename|relationships?|link|unlink|related|owner|owns|assignee|assign|assigned|reassign|reassigned|responsible|status|stage|priority|due)\b/,
    /\b(calls? this|known as|same as|belongs to|works? with|reports? to)\b/,
    /\b(promises?|promised|commits?|committed|commitment|responsibility)\b/,
  ]);
  const hasContrastiveCorrection = hasObjectMemoryIntent && /\bnot\b/.test(text);

  if (
    objectId ||
    taskId ||
    matchesAny(text, [
      /\b(objects?|person|people|compan(?:y|ies)|projects?|topic|deals?|vendor|incident|decision|hiring|tasks?|todo|follow[- ]?up|status|stage|archive|merge|changed|changes)\b/,
    ])
  ) {
    groups.add('objects');
  }

  if (hasObjectContext || hasObjectMemoryIntent) {
    groups.add('objects');
    groups.add('objectMemory');
  }

  if (
    boardId ||
    boardItemId ||
    matchesAny(text, [/\b(boards?|kanban|lanes?|cards?|pipelines?|crm)\b/])
  ) {
    groups.add('boards');
  }

  if (
    documentId ||
    matchesAny(text, [
      /\b(document|documents|docs|doc|file|pdf|contract|policy|onboarding|drive|chunk)\b/,
    ])
  ) {
    groups.add('documents');
  }

  if (
    calendarEventId ||
    meetingId ||
    input.dashboardContext?.calendarDate ||
    matchesAny(text, [
      /\b(calendar|schedule|scheduled|scheduling|reschedule|rescheduled|meeting|today|tomorrow|yesterday|week|month|date|time)\b/,
    ])
  ) {
    groups.add('calendar');
  }

  if (
    hasContrastiveCorrection ||
    matchesAny(text, [
      /\b(approval|pending|proposal|suggestion|queued|review)\b/,
      /\b(wrong|incorrect|correct this|fix this|actually|instead)\b/,
      /\bit(?:'s| is)\s+not\b/,
    ])
  ) {
    groups.add('approvals');
  }

  if (
    hasContrastiveCorrection ||
    matchesAny(text, [
      /\b(create|add|update|change|edit|rename|restore|unarchive|link|unlink|set|move|cancel|cancelled|canceled|delete|remove|archive|merge|schedule|reschedule|rescheduled|approve|correct|fix|wrong|incorrect|actually|instead|do it|mark|done|complete|finish|close|assign|assigned|reassign|reassigned)\b/,
      /\bit(?:'s| is)\s+not\b/,
    ])
  ) {
    groups.add('actions');
    groups.add('objects');
    if (hasObjectMemoryIntent) groups.add('objectMemory');
    if (
      boardId ||
      boardItemId ||
      matchesAny(text, [/\b(boards?|kanban|lanes?|cards?|pipelines?|crm)\b/])
    ) {
      groups.add('boards');
    }
  }

  if (
    hasObjectMemoryIntent ||
    matchesAny(text, [/\b(remember|suggest|propose|proposal|queue|track|follow[- ]?up)\b/])
  ) {
    groups.add('suggestions');
  }

  if (hasObjectContext && matchesAny(text, [/\b(mark|done|complete|close|finish)\b/])) {
    groups.add('actions');
    groups.add('objects');
  }

  if (
    onSetupSurface ||
    matchesAny(text, [
      /\b(integration|source|slack|telegram|tg|github|linear|notion|drive|email|connected|external|mcp|invite|setup|sentry|monday\.com|monday|hubspot|granola)\b/,
      // Work captured from connected tools. Word boundaries keep "pr" out of
      // "price" and "ci" out of "city".
      /\b(prs?|pull requests?|issues?|commits?|tickets?|deals?|ci|deploy(?:s|ed|ment|ments)?|releases?|builds?|incidents?)\b/,
    ])
  ) {
    groups.add('integrations');
  }

  if (matchesAny(text, [/\b(pin|pins|pinned|unpin|unpinned|pinned work)\b/])) {
    groups.add('pins');
  }

  addGroupsForNamedNativeTools(`${input.question} ${pendingNames.join(' ')}`, groups);

  return { groups: [...groups] };
}

export function hasExplicitPinMutationIntent(question: string): boolean {
  return matchesAny(question.toLowerCase(), [
    /\bunpin(?:ned)?\b/,
    /\b(pin|unpin)\s+(this|that|the|my|it|an?\s+)?\b/,
    /\b(add|save)\b.{0,40}\b(to|as)\s+(my\s+)?pins?\b/,
    /\b(remove|delete)\b.{0,40}\bfrom\s+(my\s+)?pins?\b/,
    /\b(move|reorder)\b.{0,40}\bpins?\b/,
  ]);
}

export function filterToolSet(tools: ToolSet, names: readonly string[]): ToolSet {
  const selected: ToolSet = {};
  for (const name of names) {
    const tool = tools[name];
    if (tool) selected[name] = tool;
  }
  return selected;
}

export function selectedNativeToolNames(groups: ChatToolGroup[]): string[] {
  // Sorted so the per-turn subset keeps a stable order for prompt caching.
  return [...new Set(groups.flatMap(chatToolNames))].sort();
}

export function omittedNativeToolGroups(groups: ChatToolGroup[]): ChatToolGroup[] {
  const selected = new Set(groups);
  return CHAT_TOOL_GROUPS.filter((group) => !selected.has(group));
}
