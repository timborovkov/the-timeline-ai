import { stableJson } from '#src/reconciliation/stable-json.js';
import {
  timelineDateKey,
  timelineGroupKey,
  timelineShortFingerprint,
  type TimelineMomentEvent,
} from '#src/timeline-moments/index.js';

/** A pause this long ends a chat session; a topic switch after it becomes its own moment. */
const CHAT_SESSION_GAP_MS = 10 * 60 * 1000;
/** Non-stop chats still break into readable chapters. */
const CHAT_SESSION_MAX_SPAN_MS = 2 * 60 * 60 * 1000;
const CHAT_SESSION_MAX_EVENTS = 50;

export interface MomentVisibilityScope {
  visibility: 'team' | 'private' | 'specific_users';
  visibilityOwnerUserId: string | null;
  visibilityAuthorUserId: string | null;
  visibilityUserIds: string[] | null;
}

export type TimelineMomentFamily =
  | 'chat_session'
  | 'slack_thread'
  | 'email_thread'
  | 'github_pr'
  | 'github_issue'
  | 'github_ci'
  | 'github_commits'
  | 'other';

export type TimelineMomentAssignment =
  | { strategy: 'session'; family: 'chat_session'; groupScope: string }
  | { strategy: 'keyed'; family: TimelineMomentFamily; groupScope: string; key: string };

function meta(event: TimelineMomentEvent): Record<string, unknown> {
  const value = event.sourceMetadata;
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() ? value.trim() : null;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function positiveInt(value: unknown): number | null {
  const parsed = typeof value === 'string' ? Number(value) : value;
  return typeof parsed === 'number' && Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Exact audience of an event. Grouping is partitioned by it, so a private or
 * restricted event can never join, retitle or recount a moment others see.
 */
export function momentVisibilityScope(event: TimelineMomentEvent): MomentVisibilityScope {
  if (event.visibility === 'private') {
    return {
      visibility: 'private',
      visibilityOwnerUserId: event.visibilityOwnerUserId ?? null,
      visibilityAuthorUserId: event.authorUserId,
      visibilityUserIds: null,
    };
  }
  if (event.visibility === 'specific_users') {
    return {
      visibility: 'specific_users',
      visibilityOwnerUserId: null,
      visibilityAuthorUserId: null,
      visibilityUserIds: [...new Set(event.visibilityUserIds ?? [])].sort(),
    };
  }
  return {
    visibility: 'team',
    visibilityOwnerUserId: null,
    visibilityAuthorUserId: null,
    visibilityUserIds: null,
  };
}

export function visibilityScopeToken(scope: MomentVisibilityScope): string {
  if (scope.visibility === 'team') return '';
  return `~${scope.visibility === 'private' ? 'p' : 'u'}${timelineShortFingerprint(
    stableJson([
      scope.visibility,
      scope.visibilityOwnerUserId,
      scope.visibilityAuthorUserId,
      scope.visibilityUserIds,
    ]),
  )}`;
}

function githubAssignment(
  github: Record<string, unknown>,
  dateKey: string,
): { family: TimelineMomentFamily; key: string } | null {
  const repo = text(github.repo);
  if (!repo) return null;
  const type = text(github.type);
  const parent = record(github.parent);
  const parentType = text(parent.type);
  const parentNumber = positiveInt(parent.number);
  const pr = (number: number | null) =>
    number
      ? { family: 'github_pr' as const, key: `github:pr:${repo}:${String(number)}:${dateKey}` }
      : null;
  if (type === 'pull_request') return pr(positiveInt(github.number));
  if (type === 'review') return pr(positiveInt(github.pr_number) ?? parentNumber);
  if (type === 'review_comment') return pr(parentNumber ?? positiveInt(github.pr_number));
  if (type === 'issue_comment' || type === 'issue') {
    const number = type === 'issue' ? positiveInt(github.number) : parentNumber;
    if (!number) return null;
    if (type === 'issue_comment' && parentType === 'pull_request') return pr(number);
    return { family: 'github_issue', key: `github:issue:${repo}:${String(number)}:${dateKey}` };
  }
  if (type === 'workflow_run') {
    const prs = Array.isArray(github.pull_requests)
      ? github.pull_requests.map(positiveInt).filter((value): value is number => value !== null)
      : [];
    const first = prs.sort((a, b) => a - b)[0];
    if (first) return pr(first);
    return { family: 'github_ci', key: `github:ci:${repo}:${dateKey}` };
  }
  if (type === 'commit') {
    // Empty when unknown: git forbids an empty branch name, so it cannot collide
    // with a real branch, and the headline omits it.
    const branch = text(github.branch) ?? text(github.ref)?.replace(/^refs\/heads\//, '') ?? '';
    return { family: 'github_commits', key: `github:commits:${repo}:${branch}:${dateKey}` };
  }
  return null;
}

/** Deterministic grouping decision for one event; pure, so backfills reproduce ingest. */
export function timelineMomentAssignment(
  event: TimelineMomentEvent,
  timezone: string,
): TimelineMomentAssignment {
  const scope = visibilityScopeToken(momentVisibilityScope(event));
  const metadata = meta(event);
  const day = timelineDateKey(event.occurredAt, timezone);
  const keyed = (family: TimelineMomentFamily, key: string): TimelineMomentAssignment => ({
    strategy: 'keyed',
    family,
    groupScope: `${key}${scope}`,
    key: `${key}${scope}`,
  });
  if (event.source === 'telegram') {
    const chat = text(metadata.tg_chat_id) ?? text(metadata.tg_chat_title);
    if (chat) {
      return {
        strategy: 'session',
        family: 'chat_session',
        groupScope: `chat:telegram:${chat}${scope}`,
      };
    }
  }
  if (event.source === 'slack') {
    const channel = text(metadata.slack_channel_id) ?? text(metadata.slack_channel_name);
    const thread = text(metadata.slack_thread_ts);
    const message = text(metadata.slack_message_ts);
    if (channel && thread && thread !== message) {
      return keyed('slack_thread', `slack:thread:${channel}:${thread}:${day}`);
    }
    if (channel) {
      return {
        strategy: 'session',
        family: 'chat_session',
        groupScope: `chat:slack:${channel}${scope}`,
      };
    }
  }
  if (event.source === 'email') {
    const thread = text(metadata.thread_root_id);
    if (thread) return keyed('email_thread', `email:${thread}:${day}`);
  }
  if (event.source === 'integration' && text(metadata.provider) === 'github') {
    const github = githubAssignment(record(metadata.github), day);
    if (github) return keyed(github.family, github.key);
  }
  if (event.source === 'integration' && text(metadata.provider) === 'linear') {
    // Comments carry `issue#comment:id` identities; they belong with their issue.
    const linear = record(metadata.linear);
    const issue = text(linear.kind) === 'comment' ? text(record(linear.issue).id) : null;
    if (issue) return keyed('other', `integration:linear:${issue}:${day}`);
  }
  const fallback = timelineGroupKey(event, timezone);
  // Other providers' items (Linear issues, Drive files, Sentry issues) roll up per
  // day like GitHub items; a stored projection would otherwise span months.
  if (event.source === 'integration' && !fallback.includes(day)) {
    return keyed('other', `${fallback}:${day}`);
  }
  return keyed('other', fallback);
}

function slackParts(event: TimelineMomentEvent) {
  if (event.source !== 'slack') return null;
  const metadata = meta(event);
  const channel = text(metadata.slack_channel_id) ?? text(metadata.slack_channel_name);
  const message = text(metadata.slack_message_ts);
  if (!channel || !message) return null;
  return { channel, message, thread: text(metadata.slack_thread_ts) };
}

/**
 * The thread moment a Slack top-level message would anchor on its own day.
 * The root joins it once a same-day reply has started the thread, so the
 * question and its answers read as one moment.
 */
export function slackThreadRootKey(event: TimelineMomentEvent, timezone: string): string | null {
  const parts = slackParts(event);
  if (!parts || (parts.thread && parts.thread !== parts.message)) return null;
  const scope = visibilityScopeToken(momentVisibilityScope(event));
  const day = timelineDateKey(event.occurredAt, timezone);
  return `slack:thread:${parts.channel}:${parts.message}:${day}${scope}`;
}

/** A Slack reply's root message timestamp, in epoch milliseconds, for finding the root. */
export function slackReplyRootAt(event: TimelineMomentEvent): number | null {
  const parts = slackParts(event);
  if (!parts?.thread || parts.thread === parts.message) return null;
  const seconds = Number(parts.thread);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null;
}

export function chatSessionKey(groupScope: string, firstEventId: string): string {
  return `${groupScope}:s:${firstEventId}`;
}

export interface SessionCandidate {
  id: string;
  startedAt: Date;
  endedAt: Date;
  eventCount: number;
}

function fitsSession(startedAt: number, endedAt: number, eventCount: number): boolean {
  return eventCount <= CHAT_SESSION_MAX_EVENTS && endedAt - startedAt <= CHAT_SESSION_MAX_SPAN_MS;
}

/**
 * Picks the open sessions an event joins. Usually one; an out-of-order event
 * that closes the gap between two sessions joins and merges both when the
 * merged session still fits the caps.
 */
export function chooseChatSession(
  occurredAt: Date,
  candidates: SessionCandidate[],
): SessionCandidate[] {
  const at = occurredAt.getTime();
  const reachable = candidates
    .filter(
      (candidate) =>
        candidate.endedAt.getTime() >= at - CHAT_SESSION_GAP_MS &&
        candidate.startedAt.getTime() <= at + CHAT_SESSION_GAP_MS &&
        fitsSession(
          Math.min(candidate.startedAt.getTime(), at),
          Math.max(candidate.endedAt.getTime(), at),
          candidate.eventCount + 1,
        ),
    )
    .sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
  if (reachable.length === 0) return [];
  if (reachable.length > 1) {
    const start = Math.min(at, ...reachable.map((item) => item.startedAt.getTime()));
    const end = Math.max(at, ...reachable.map((item) => item.endedAt.getTime()));
    const count = reachable.reduce((sum, item) => sum + item.eventCount, 1);
    if (fitsSession(start, end, count)) return reachable;
  }
  const distance = (candidate: SessionCandidate) =>
    at < candidate.startedAt.getTime()
      ? candidate.startedAt.getTime() - at
      : Math.max(0, at - candidate.endedAt.getTime());
  const nearest = [...reachable].sort((a, b) => distance(a) - distance(b))[0];
  return nearest ? [nearest] : [];
}
