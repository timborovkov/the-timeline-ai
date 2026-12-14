import {
  classifyCapturedEvent,
  visualWeightForEventClass,
  type TimelineEventClass,
  type TimelineVisualWeight,
} from '#src/event-class.js';
import { stableJson } from '#src/reconciliation/stable-json.js';
import type { TimelineMomentFamily } from '#src/timeline-moments/assignment.js';
import {
  buildTimelineMomentFromGroup,
  timelineLegacyMomentIds,
  timelineShortFingerprint,
  workflowNameFromContent,
  type TimelineAuthor,
  type TimelineMomentEvent,
  type TimelineMomentKind,
} from '#src/timeline-moments/index.js';

/** Small display facts kept on the moment row so a list read never touches raw events. */
export interface MaterializedMomentMetadata {
  family: TimelineMomentFamily;
  repo?: string;
  branch?: string;
  prNumber?: number;
  issueNumber?: number;
  prState?: 'open' | 'merged' | 'closed';
  ci?: {
    runs: number;
    passed: number;
    failed: number;
    cancelled: number;
    other: number;
    running: number;
  };
  reviews?: number;
  comments?: number;
  commits?: number;
  channel?: string;
  /** Distinct people or senders, for "3 people" cues. */
  actors?: number;
  meetingId?: string;
  transcriptionPending?: boolean;
}

export interface MaterializedMomentPresentation {
  kind: TimelineMomentKind;
  eventClass: TimelineEventClass;
  visualWeight: TimelineVisualWeight;
  source: TimelineMomentEvent['source'];
  sourceLabel: string;
  actorLabel: string;
  contextLabel: string;
  title: string;
  subtitle: string | null;
  preview: string | null;
  legacyKeys: string[];
  metadata: MaterializedMomentMetadata;
  sourceFingerprint: string;
}

function meta(event: TimelineMomentEvent): Record<string, unknown> {
  const value = event.sourceMetadata;
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function github(event: TimelineMomentEvent): Record<string, unknown> {
  const value = meta(event).github;
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function plural(count: number, noun: string): string {
  return `${String(count)} ${noun}${count === 1 ? '' : 's'}`;
}

function at(event: TimelineMomentEvent): number {
  return new Date(event.occurredAt).getTime();
}

function newestFirst<TEvent extends TimelineMomentEvent>(events: TEvent[]): TEvent[] {
  return [...events].sort((a, b) => at(b) - at(a) || b.id.localeCompare(a.id));
}

function ciConclusion(event: TimelineMomentEvent): 'passed' | 'failed' | 'cancelled' | 'other' {
  const conclusion =
    text(github(event).conclusion) ?? text(meta(event).event_type)?.replace(/^workflow_run\./, '');
  if (conclusion === 'success') return 'passed';
  if (conclusion === 'failure' || conclusion === 'timed_out' || conclusion === 'startup_failure')
    return 'failed';
  if (conclusion === 'cancelled') return 'cancelled';
  return 'other';
}

/** Older pollers stored queued and in-progress deliveries too. */
function ciCompleted(event: TimelineMomentEvent): boolean {
  const run = github(event);
  return text(run.status) === 'completed' || text(run.conclusion) !== null;
}

/**
 * One run can have several attempts; its latest completed attempt decides the
 * outcome. A run with no completed delivery is still running, never finished.
 */
function ciSummary(events: TimelineMomentEvent[]) {
  const latestByRun = new Map<string, TimelineMomentEvent>();
  const unfinished = new Set<string>();
  for (const event of newestFirst(events)) {
    if (text(github(event).type) !== 'workflow_run') continue;
    const run = text(meta(event).external_object_id) ?? event.id;
    if (!ciCompleted(event)) unfinished.add(run);
    else if (!latestByRun.has(run)) latestByRun.set(run, event);
  }
  for (const run of latestByRun.keys()) unfinished.delete(run);
  const summary = {
    runs: latestByRun.size + unfinished.size,
    passed: 0,
    failed: 0,
    cancelled: 0,
    other: 0,
    running: unfinished.size,
  };
  for (const event of latestByRun.values()) summary[ciConclusion(event)] += 1;
  return { summary, latest: [...latestByRun.values()] };
}

function ciOutcomeText(summary: NonNullable<MaterializedMomentMetadata['ci']>): string {
  return [
    summary.passed ? `${String(summary.passed)} passed` : null,
    summary.failed ? `${String(summary.failed)} failed` : null,
    summary.cancelled ? `${String(summary.cancelled)} cancelled` : null,
    summary.other ? `${String(summary.other)} other` : null,
    summary.running ? `${String(summary.running)} in progress` : null,
  ]
    .filter(Boolean)
    .join(', ');
}

function ciTitle(events: TimelineMomentEvent[], repo: string) {
  const { summary, latest } = ciSummary(events);
  const only = latest[0];
  if (summary.runs === 1 && summary.running === 1) {
    const first = events.find((event) => text(github(event).type) === 'workflow_run');
    const name = (first && workflowNameFromContent(first)) ?? 'Workflow';
    return { title: `${name} started on ${repo}`, summary };
  }
  if (summary.runs === 1 && only) {
    const name = workflowNameFromContent(only) ?? 'Workflow';
    const state = ciConclusion(only);
    const verb =
      state === 'passed'
        ? 'passed'
        : state === 'failed'
          ? 'failed'
          : state === 'cancelled'
            ? 'was cancelled'
            : 'finished';
    return { title: `${name} ${verb} on ${repo}`, summary };
  }
  return {
    title: `CI on ${repo}: ${ciOutcomeText(summary) || plural(summary.runs, 'run')}`,
    summary,
  };
}

function prTitle(events: TimelineMomentEvent[], repo: string, prNumber: number) {
  const ordered = newestFirst(events);
  const prEvent = ordered.find((event) => text(github(event).type) === 'pull_request');
  const prMeta = prEvent ? github(prEvent) : {};
  const eventType = prEvent ? text(meta(prEvent).event_type) : null;
  const state: MaterializedMomentMetadata['prState'] =
    eventType === 'pr.merged' || text(prMeta.merged_at)
      ? 'merged'
      : eventType === 'pr.closed' || text(prMeta.state) === 'closed'
        ? 'closed'
        : 'open';
  const prName = text(prMeta.title);
  const reviews = ordered.filter((event) => text(github(event).type) === 'review').length;
  const comments = ordered.filter((event) =>
    ['review_comment', 'issue_comment'].includes(text(github(event).type) ?? ''),
  ).length;
  const ci = ciSummary(ordered).summary;
  const label = `PR #${String(prNumber)}`;
  const title = prEvent
    ? `${label} ${state === 'open' ? 'updated' : state}${prName ? `: ${prName}` : ''}`
    : reviews > 0
      ? `${label} reviewed on ${repo}`
      : comments > 0
        ? `${label} discussed on ${repo}`
        : `CI for ${label} on ${repo}${ci.runs ? `: ${ciOutcomeText(ci)}` : ''}`;
  const subtitle = [
    repo,
    reviews ? plural(reviews, 'review') : null,
    comments ? plural(comments, 'comment') : null,
    ci.runs ? `CI ${ciOutcomeText(ci)}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return {
    title,
    subtitle,
    metadata: {
      prState: state,
      reviews,
      comments,
      ...(ci.runs ? { ci } : {}),
    } satisfies Partial<MaterializedMomentMetadata>,
  };
}

function issueTitle(events: TimelineMomentEvent[], repo: string, issueNumber: number) {
  const ordered = newestFirst(events);
  const issue = ordered.find((event) => text(github(event).type) === 'issue');
  const name = issue ? text(github(issue).title) : null;
  const comments = ordered.filter((event) => text(github(event).type) === 'issue_comment').length;
  const label = `Issue #${String(issueNumber)}`;
  return {
    title: issue
      ? `${label} ${text(github(issue).state) === 'closed' ? 'closed' : 'updated'}${name ? `: ${name}` : ''}`
      : `${label} discussed on ${repo}`,
    subtitle: [repo, comments ? plural(comments, 'comment') : null].filter(Boolean).join(' · '),
    comments,
  };
}

/**
 * The class a moment reads as: its newest substantive event, so a PR whose
 * latest signal is a CI run still reads as a work record.
 */
function leadingClass(events: TimelineMomentEvent[]): TimelineEventClass {
  const classes = newestFirst(events).map((event) =>
    classifyCapturedEvent({ source: event.source, metadata: event.sourceMetadata }),
  );
  return classes.find((value) => value !== 'pulse') ?? classes[0] ?? 'pulse';
}

function materializedSourceFingerprint(events: TimelineMomentEvent[]): string {
  return timelineShortFingerprint(
    stableJson(
      [...events]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((event) => [
          event.id,
          new Date(event.occurredAt).toISOString(),
          // The text itself: a same-length redaction is still new evidence.
          event.contentText ?? '',
        ]),
    ),
  );
}

export function presentMaterializedMoment(input: {
  key: string;
  family: TimelineMomentFamily;
  events: TimelineMomentEvent[];
  /** Total members; `events` may be the newest slice of a very large moment. */
  eventCount: number;
  /** Every member, when `events` is a slice and the title counts runs or reviews. */
  countedEvents?: TimelineMomentEvent[];
  authorMap: Map<string, TimelineAuthor>;
  timezone: string;
  previousLegacyKeys?: string[];
}): MaterializedMomentPresentation | null {
  const base = buildTimelineMomentFromGroup(input.key, input.events, input.authorMap, {
    now: new Date(),
    hydrated: {},
    artifactClustersByEventId: {},
    timezone: input.timezone,
    groupingMode: 'moments',
    hasAuthoritativeHydration: true,
  });
  if (!base) return null;
  const eventClass = leadingClass(input.events);
  const lead = base.rawEvents[0];
  const leadGithub = lead ? github(lead) : {};
  const repo = text(leadGithub.repo) ?? 'repository';
  const parts = input.key.split(':');
  let kind = base.kind;
  let title = base.title;
  let subtitle = base.subtitle;
  const metadata: MaterializedMomentMetadata = {
    family: input.family,
    actors: base.evidenceSummary.actorLabels.length,
  };
  if (input.family === 'github_ci') {
    const ci = ciTitle(input.countedEvents ?? input.events, repo);
    kind = 'ci_deploy';
    title = ci.title;
    subtitle = [repo, plural(ci.summary.runs, 'run')].join(' · ');
    Object.assign(metadata, { repo, ci: ci.summary });
  } else if (input.family === 'github_pr') {
    const prNumber = Number(parts[parts.length - 2]);
    const pr = prTitle(input.countedEvents ?? input.events, repo, prNumber);
    kind = 'code_review';
    title = pr.title;
    subtitle = pr.subtitle;
    Object.assign(metadata, { repo, prNumber, ...pr.metadata });
  } else if (input.family === 'github_issue') {
    const issueNumber = Number(parts[parts.length - 2]);
    const issue = issueTitle(input.events, repo, issueNumber);
    kind = 'integration_activity';
    title = issue.title;
    subtitle = issue.subtitle;
    Object.assign(metadata, { repo, issueNumber, comments: issue.comments });
  } else if (input.family === 'github_commits') {
    const branch = parts.slice(3, -1).join(':').replace(/~.*$/, '');
    kind = 'code_review';
    const pushed =
      input.eventCount === 1 ? 'Commit pushed' : `${plural(input.eventCount, 'commit')} pushed`;
    title = branch ? `${pushed} to ${branch} on ${repo}` : `${pushed} to ${repo}`;
    subtitle = [repo, branch].filter(Boolean).join(' · ');
    Object.assign(metadata, { repo, ...(branch ? { branch } : {}), commits: input.eventCount });
  } else if (input.family === 'chat_session' || input.family === 'slack_thread') {
    // A session reads best by how it opened; the AI headline replaces it once settled.
    const opener = [...base.rawEvents].reverse().find((event) => event.contentText?.trim());
    const openerMoment = opener
      ? buildTimelineMomentFromGroup(input.key, [opener], input.authorMap, {
          now: new Date(),
          hydrated: {},
          artifactClustersByEventId: {},
          timezone: input.timezone,
          groupingMode: 'moments',
          hasAuthoritativeHydration: true,
        })
      : null;
    if (openerMoment) title = openerMoment.title;
    metadata.channel = base.contextLabel;
    subtitle = [
      base.contextLabel,
      plural(input.eventCount, 'message'),
      base.evidenceSummary.actorLabels.slice(0, 3).join(', ') || null,
    ]
      .filter(Boolean)
      .join(' · ');
  }
  const meetingId = input.events
    .map((event) => text(meta(event).meeting_id))
    .find((value): value is string => Boolean(value));
  if (meetingId) metadata.meetingId = meetingId;
  if (
    input.events.some(
      (event) =>
        event.contentAudioUrl &&
        !event.contentText?.trim() &&
        meta(event).transcribe_failed !== true,
    )
  ) {
    metadata.transcriptionPending = true;
  }
  // Uncapped: aliases accumulate across recomputes, and a dropped one orphans a
  // saved pin or link. Presentation reads only the newest members, so older
  // members' aliases survive only through `previousLegacyKeys`.
  const legacyKeys = [
    ...new Set([
      ...(input.previousLegacyKeys ?? []),
      ...input.events.flatMap((event) => timelineLegacyMomentIds(event, input.timezone)),
    ]),
  ].filter((key) => key !== `moment:${input.key}`);
  return {
    kind,
    eventClass,
    visualWeight: visualWeightForEventClass(eventClass),
    source: base.source,
    sourceLabel: base.sourceLabel,
    actorLabel: base.actorLabel,
    contextLabel: base.contextLabel,
    title,
    subtitle,
    preview: base.preview,
    legacyKeys,
    metadata,
    sourceFingerprint: materializedSourceFingerprint(input.events),
  };
}
