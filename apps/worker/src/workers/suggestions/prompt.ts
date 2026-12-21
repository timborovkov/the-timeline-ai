import {
  type conversationReview,
  evidencePacks,
  llm,
  suggestions,
  type time,
} from '@timeline/shared';
import { textMentionsAnyValue } from '@timeline/shared/sql-like';

import type { emailChronologyStatements } from '#src/workers/communication-grounding.js';
import { truncate } from '#src/workers/suggestions/common.js';

/**
 * Hard cap for suggestion prompt input. Still well below the extraction model
 * window, but large enough that a long meeting transcript and the workspace
 * context it needs fit together.
 */
export const SUGGESTION_PROMPT_MAX_INPUT_TOKENS = 80_000;

/** Workspace context (members, projects, pending work) long evidence cannot evict. */
const SUGGESTION_WORKSPACE_RESERVED_TOKENS = 20_000;

/** Full-text budget for a chat conversation window; older messages drop first. */
const CONVERSATION_WINDOW_MAX_TOKENS = 28_000;

function fenceAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function fenceExternalContent(
  text: string | null | undefined,
  attrs: { source: string; eventId: string },
): string {
  const sanitized = (text ?? '').replace(/<\/?external_content[^>]*>/gi, '[fence-removed]');
  return `<external_content source="${fenceAttr(attrs.source)}" event_id="${fenceAttr(attrs.eventId)}">${sanitized}</external_content>`;
}

export function evidencePackPrompt(
  pack: evidencePacks.EvidencePack,
  members: { userId: string; name: string | null; email: string | null }[],
): string {
  return [
    '# Cross-source evidence pack',
    `Pack version=${pack.version} policy=${pack.policyVersion} fingerprint=${pack.fingerprint}`,
    'For every proposed item, return evidenceRawEventIds with one or more exact row_id values from this pack. Cite only rows that directly support that item.',
    ...pack.items.map(
      (item) =>
        `- [row_id=${item.id} role=${item.role} surface=${fenceExternalContent(item.surface, {
          source: 'evidence-pack-surface',
          eventId: item.id,
        })} occurred_at=${item.occurredAt.toISOString()}] sender_context=${evidencePacks.evidenceSourceContextForPrompt(
          item.source,
          item.sourceMetadata,
          item.authorUserId,
          members,
          item.rawEventId,
        )} content=${fenceExternalContent(item.contentText, {
          source: `evidence-pack:${item.source}`,
          eventId: item.id,
        })}`,
    ),
  ].join('\n');
}

export function sourceContextForPrompt(
  source: string,
  sourceMetadata: unknown,
  authorUserId: string | null,
  members: { userId: string; name: string | null; email: string | null }[],
  eventId: string,
): string {
  return evidencePacks.evidenceSourceContextForPrompt(
    source,
    sourceMetadata,
    authorUserId,
    members,
    eventId,
  );
}

export class RequiredEvidenceBudgetError extends Error {}

export interface SuggestionPromptParts {
  workspace: string;
  evidence: string;
  anchor: string;
  requiredEvidence?: string;
}

/**
 * Prefer dropping fat workspace dump over evidence/anchor. Anchor is reserved
 * first, then evidence, then workspace fills the remaining token budget.
 */
/**
 * Keep every chat message whole so specs, decisions and deadlines in earlier
 * messages stay citable. When the window exceeds its budget, drop the oldest
 * messages first; only a single message larger than the budget is cut.
 */
function conversationWindowWithinBudget<T extends { contentText: string }>(
  events: T[],
  format: (event: T, content: string) => string,
): string[] {
  const kept: string[] = [];
  let remaining = CONVERSATION_WINDOW_MAX_TOKENS;
  for (const event of [...events].reverse()) {
    const line = format(event, event.contentText);
    const tokens = llm.estimateTextTokens(line) + 1;
    if (tokens <= remaining) {
      kept.push(line);
      remaining -= tokens;
      continue;
    }
    if (!kept.length) {
      const overhead = llm.estimateTextTokens(format(event, '')) + 1;
      kept.push(
        format(event, llm.truncateTextToTokenBudget(event.contentText, remaining - overhead)),
      );
    }
    break;
  }
  return kept.reverse();
}

export function assembleSuggestionPrompt(parts: SuggestionPromptParts, maxTokens: number): string {
  const estimate = llm.estimateTextTokens;
  const truncate = llm.truncateTextToTokenBudget;
  const separatorTokens = estimate('\n\n');

  if (parts.requiredEvidence) {
    const requiredTokens = estimate(parts.requiredEvidence);
    if (requiredTokens > maxTokens) {
      throw new RequiredEvidenceBudgetError(
        'suggestions: required evidence exceeds the prompt token budget',
      );
    }
    const selected = {
      workspace: '',
      evidence: '',
      requiredEvidence: parts.requiredEvidence,
      anchor: '',
    };
    let remainingTokens = maxTokens - requiredTokens;
    const addOptional = (
      key: 'workspace' | 'evidence' | 'anchor',
      value: string,
      cap = Number.POSITIVE_INFINITY,
    ) => {
      // A retry may reuse the space its own earlier allocation holds.
      const held = selected[key] ? separatorTokens + estimate(selected[key]) : 0;
      const available = remainingTokens + held;
      if (!value || available <= separatorTokens) return;
      const budget = Math.min(cap, available - separatorTokens);
      const fitted = estimate(value) > budget ? truncate(value, budget) : value;
      if (!fitted || estimate(fitted) <= estimate(selected[key])) return;
      selected[key] = fitted;
      remainingTokens = available - separatorTokens - estimate(fitted);
    };
    addOptional('workspace', parts.workspace, SUGGESTION_WORKSPACE_RESERVED_TOKENS);
    addOptional('anchor', parts.anchor);
    addOptional('evidence', parts.evidence);
    if (selected.workspace !== parts.workspace) addOptional('workspace', parts.workspace);
    return [selected.workspace, selected.evidence, selected.requiredEvidence, selected.anchor]
      .filter(Boolean)
      .join('\n\n');
  }

  let anchor = parts.anchor;
  let evidence = parts.evidence;
  let workspace = parts.workspace;
  // Long transcripts must not evict member IDs or existing project identities.
  const workspaceReserve = Math.min(
    estimate(workspace),
    SUGGESTION_WORKSPACE_RESERVED_TOKENS,
    Math.floor(maxTokens / 4),
  );
  const contentBudget = maxTokens - workspaceReserve;

  let anchorTokens = estimate(anchor);
  if (anchorTokens + 2 * separatorTokens >= contentBudget) {
    anchor = truncate(anchor, Math.max(1, contentBudget - 2 * separatorTokens));
    anchorTokens = estimate(anchor);
    evidence = '';
  }

  const evidenceBudget = contentBudget - anchorTokens - 2 * separatorTokens;
  if (estimate(evidence) > evidenceBudget) {
    evidence = truncate(evidence, Math.max(1, evidenceBudget));
  }

  const evidenceTokens = evidence ? estimate(evidence) : 0;
  const workspaceBudget = maxTokens - anchorTokens - evidenceTokens - 2 * separatorTokens;
  if (workspaceBudget <= 0) {
    return [evidence, anchor].filter(Boolean).join('\n\n');
  }
  if (estimate(workspace) > workspaceBudget) {
    workspace = truncate(workspace, workspaceBudget);
  }
  return [workspace, evidence, anchor].filter(Boolean).join('\n\n');
}

export function buildPromptParts(args: {
  text: string;
  sourceEventId: string;
  occurredAt: Date;
  workspaceTime: time.WorkspaceTimeContext;
  facts: string[];
  members: { userId: string; name: string | null; email: string | null }[];
  objects: {
    id: string;
    type: string;
    name: string;
    aliases: string[];
    status: string;
    plannedDate?: string | null;
  }[];
  mentionedHubs: { id: string; type: string; name: string; aliases: string[]; status: string }[];
  relatedOpenWork: { id: string; type: string; name: string; aliases: string[]; status: string }[];
  relatedDecisions: { id: string; name: string; aliases: string[]; status: string }[];
  projects: { id: string; name: string; aliases: string[]; status: string }[];
  qnaNotes: {
    id: string;
    entityId: string;
    entityType: string;
    entityName: string;
    body: string;
  }[];
  calendar: {
    id: string;
    title: string;
    description: string | null;
    startAt: string;
    endAt: string;
    timezone: string;
    allDay: boolean;
    location: string | null;
    showAs: string;
    rrule: string | null;
    recurringParentId: string | null;
    originalStartAt: string | null;
    isException: boolean;
    metadata: Record<string, unknown>;
  }[];
  pendingCalendar: {
    id: string;
    operation: string;
    targetId: string | null;
    title: string;
    suggestionTitle: string;
    payload: Record<string, unknown>;
  }[];
  pendingTasks: {
    id: string;
    humanEdited: boolean;
    operation: string;
    targetKind: string;
    title: string;
    suggestionTitle: string;
    payload: Record<string, unknown>;
  }[];
  boards: {
    id: string;
    name: string;
    purpose: string | null;
    templateKind: string;
    lanes: { id: string; name: string }[];
    items: {
      id: string;
      objectId: string;
      objectType: string;
      objectName: string;
      laneId: string | null;
      responsibleUserId: string | null;
      responsibleName: string | null;
      priority: number | null;
      dueAt: string | null;
      nextStep: string | null;
    }[];
  }[];
  source: string;
  sourceMetadata: unknown;
  authorUserId: string | null;
  completeEmailIds?: ReadonlySet<string> | undefined;
  reviewedLaterEmailIds?: ReadonlySet<string> | undefined;
  emailChronologyLookahead?: ReturnType<typeof emailChronologyStatements> | undefined;
  conversationWindow: conversationReview.ConversationEvidenceEvent[] | null;
  /** The rendered evidence pack: a required section the other evidence cannot evict. */
  evidencePack: string;
  referenceDocuments: {
    citation: string;
    documentName: string;
    text: string;
  }[];
}): SuggestionPromptParts {
  const workspace = [
    `Workspace timezone: ${args.workspaceTime.timezone}`,
    `Current workspace date: ${args.workspaceTime.today}`,
    `Source event occurred at: ${args.occurredAt.toISOString()}`,
    `Use the source event time, not current time, for relative phrases inside the event.`,
    '',
    '# Team members',
    'Use ownerUserId/assigneeUserId only when one listed member clearly matches. If the member is clear but the UUID is uncertain, use ownerName/assigneeName instead; acceptance resolves only unique active members by name or email and fails safe on ambiguous or missing names.',
    ...args.members.map((m) => `- ${m.userId}: ${m.name ?? 'Unnamed'} <${m.email ?? 'no-email'}>`),
    '',
    '# Related open work',
    'These open tasks/follow-ups share distinctive title tokens with the evidence. They are recall into the prompt, not proof of a write. If exactly one of them is the work whose deliverable just appeared (brand book captured, naming decision accepted, project already using the name), update that UUID to status=done even if nobody said "this is complete". Example: listed task "Create branding and name proposal" + evidence "brand book v3 is in drive, we went with Helix" → update that task to done; do not create a sibling branding task. If two listed open tasks could own the outcome, return no lifecycle proposal. A file/link share with none listed is not a create.',
    ...(args.relatedOpenWork.length > 0
      ? args.relatedOpenWork.map(
          (work) =>
            `- ${work.id}: ${work.type} "${work.name}" status=${work.status} aliases=${
              work.aliases.join(', ') || 'none'
            }`,
        )
      : ['- (none recalled from this evidence)']),
    '',
    '# Related accepted decisions',
    'These standing decisions share distinctive words with the evidence. They are recall, not proof that the evidence changes them. When the evidence clearly replaces, reverses or abandons exactly one of them, follow the decision reversal rule; otherwise leave them alone.',
    ...(args.relatedDecisions.length > 0
      ? args.relatedDecisions.map(
          (decision) =>
            `- ${decision.id}: decision "${decision.name}" status=${decision.status} aliases=${
              decision.aliases.join(', ') || 'none'
            }`,
        )
      : ['- (none recalled from this evidence)']),
    '',
    '# Existing workspace objects',
    'Prefer updating one listed object over creating a sibling. Open tasks listed here can be marked done from later outcome evidence (the deliverable exists, a naming decision was accepted, the project already uses the name) even if nobody said "this is complete". If two listed open tasks could own that outcome, do not guess.',
    ...args.objects.map(
      (o) =>
        `- ${o.id}: ${o.type} "${o.name}" status=${o.status}${o.plannedDate ? ` plannedDate=${o.plannedDate}` : ''} aliases=${
          o.aliases.join(', ') || 'none'
        }`,
    ),
    '',
    '# Mentioned workspace hubs',
    'These existing companies, vendors, deals, and projects are named in the evidence (including meeting titles). If a create task is for that client or project, attach it: parentObjectId for the unique project, and an object_relationship to the unique company/vendor/deal. Do not leave a client-named commitment as a standalone task. If two clients are named, omit rather than guess.',
    ...(args.mentionedHubs.length > 0
      ? args.mentionedHubs.map(
          (hub) =>
            `- ${hub.id}: ${hub.type} "${hub.name}" status=${hub.status} aliases=${
              hub.aliases.join(', ') || 'none'
            }`,
        )
      : ['- (none named in this evidence)']),
    '',
    '# Existing projects',
    'Use these UUIDs for proposedPayload.parentObjectId when a create task clearly belongs to one project.',
    ...args.projects.map(
      (project) =>
        `- ${project.id}: project "${project.name}" status=${project.status} aliases=${
          project.aliases.join(', ') || 'none'
        }`,
    ),
    '',
    '# Existing Q&A object notes',
    ...args.qnaNotes.map(
      (note) =>
        `- note:${note.id} object:${note.entityId} ${note.entityType} "${note.entityName}" ${truncate(
          note.body,
          220,
        )}`,
    ),
    '',
    '# Reference knowledge (curated documents)',
    'These chunks are team-visible drive documents related to names already in the conversation. They may fill counterparties, dates, constraints, and project names already implied by the evidence. They must not originate a proposal. Proposal evidence ids stay raw events. You may mention the [doc:...] citation in reason text.',
    ...args.referenceDocuments.map(
      (doc) =>
        `- ${doc.citation} "${doc.documentName}" ${fenceExternalContent(truncate(doc.text, 320), {
          source: 'document-chunk',
          eventId: doc.citation,
        })}`,
    ),
    '',
    '# Existing calendar events',
    ...args.calendar.map(
      (ev) =>
        `- ${ev.id}: "${ev.title}" ${ev.startAt} -> ${ev.endAt} tz=${ev.timezone} all_day=${
          ev.allDay
        } show_as=${ev.showAs} location=${ev.location ?? 'none'} rrule=${
          ev.rrule ?? 'none'
        } recurring_parent=${ev.recurringParentId ?? 'none'} original_start=${
          ev.originalStartAt ?? 'none'
        } exception=${ev.isException} metadata=${JSON.stringify(ev.metadata)} description=${truncate(
          ev.description ?? '',
          220,
        )}`,
    ),
    '',
    '# Pending task approvals',
    'Treat these as already proposed but not canonical. Do not create another equivalent task. If later evidence only names the client or project for one of these, return no new create; only an eligible PENDING_AMENDMENTS_JSON candidate may amend an unedited pending item. human_edited=true means preserve the pending payload. Pending approval IDs are not canonical task IDs: never use them as a normal proposal targetId.',
    ...args.pendingTasks.map(
      (item) =>
        `- ${item.id}: ${item.operation} ${item.targetKind} "${item.title}" bundle="${
          item.suggestionTitle
        }" human_edited=${item.humanEdited} payload=${JSON.stringify(item.payload)}`,
    ),
    '',
    '# Pending calendar approvals',
    'Treat these as already proposed but not canonical. Do not create another equivalent calendar proposal; update or target one only when the evidence clearly confirms/refines/cancels it.',
    ...args.pendingCalendar.map(
      (item) =>
        `- ${item.id}: ${item.operation} target=${item.targetId ?? 'none'} "${item.title}" bundle="${
          item.suggestionTitle
        }" payload=${JSON.stringify(item.payload)}`,
    ),
    '',
    '# Existing boards',
    'Use board_membership only when evidence clearly says an existing object belongs on a listed board. operation=create, targetKind=board_membership, proposedPayload={ boardId, entityId, laneId?, note? }. Evidence is carried by the approval source refs, not by sourceEventId payload fields.',
    'Use board_item_update only when evidence clearly changes one listed board item. operation=update, targetKind=board_item_update, targetId=<board item id>, proposedPayload={ boardItemId, field, newValue, note? }. Evidence is carried by the approval source refs. Allowed fields: laneId, position, responsibleUserId, dueAt, priority, nextStep, notes, customFields. For field=responsibleUserId, use a listed member UUID as newValue when known; otherwise set responsibleName to the clear member name/email and leave newValue null.',
    ...args.boards.flatMap((board) => [
      `- board ${board.id}: "${board.name}" template=${board.templateKind} purpose=${
        board.purpose ?? 'none'
      }`,
      ...board.lanes.map((lane) => `  lane ${lane.id}: "${lane.name}"`),
      ...board.items.map(
        (item) =>
          `  item ${item.id}: object=${item.objectId} ${item.objectType} "${
            item.objectName
          }" lane=${item.laneId ?? 'none'} priority=${item.priority ?? 'none'} due=${
            item.dueAt ?? 'none'
          } responsible=${item.responsibleUserId ?? 'none'} responsible_name=${
            item.responsibleName ?? 'none'
          } next_step=${item.nextStep ?? 'none'}`,
      ),
    ]),
    '',
    '# Existing facts from this event',
    ...args.facts.map((f) => `- ${f}`),
  ].join('\n');

  const formatWindowEvent = (
    event: conversationReview.ConversationEvidenceEvent,
    content: string,
  ) =>
    `- [${event.id} ${event.occurredAt.toISOString()} ${sourceContextForPrompt(
      args.source,
      event.sourceMetadata,
      event.authorUserId,
      args.members,
      event.id,
    )}] ${fenceExternalContent(content, {
      source: 'raw-event-conversation-window',
      eventId: event.id,
    })}`;
  const window = args.conversationWindow ?? [];
  const completeEmails = window.filter((event) => args.completeEmailIds?.has(event.id));
  const projectNames = args.projects.flatMap((project) => [project.name, ...project.aliases]);
  const laterDecisions = (args.emailChronologyLookahead ?? [])
    .filter((event) => !event.routingOnly || textMentionsAnyValue(event.contentText, projectNames))
    .map(
      (event) =>
        `- [${event.id} ${event.occurredAt.toISOString()}] ${fenceExternalContent(
          event.contentText,
          {
            source: 'email-thread-chronology',
            eventId: event.id,
          },
        )}`,
    );
  const evidence = args.conversationWindow
    ? [
        ...(laterDecisions.length
          ? [
              '# Other thread decisions',
              'Compare original statement timestamps to rule out stale status, deadline, ownership and primary-project changes. These decisions cannot support new proposals on this page.',
              ...laterDecisions,
              '',
            ]
          : []),
        '# Conversation evidence window',
        ...conversationWindowWithinBudget(
          window.filter(
            (event) =>
              !args.completeEmailIds?.has(event.id) && !args.reviewedLaterEmailIds?.has(event.id),
          ),
          formatWindowEvent,
        ),
      ].join('\n')
    : '';

  const anchor = [
    args.conversationWindow ? '# Anchor raw event' : '# Current raw event',
    `[${sourceContextForPrompt(
      args.source,
      args.sourceMetadata,
      args.authorUserId,
      args.members,
      args.sourceEventId,
    )}] ${fenceExternalContent(args.text, {
      source: args.conversationWindow ? 'raw-event-anchor' : 'raw-event-current',
      eventId: args.sourceEventId,
    })}`,
  ].join('\n');

  if (args.completeEmailIds?.has(args.sourceEventId)) {
    const pendingEvidence = [
      '# Email thread evidence in chronological order',
      ...completeEmails.map((event) =>
        event.id === args.sourceEventId
          ? `# Anchor raw event (${event.occurredAt.toISOString()})\n${formatWindowEvent(event, event.contentText)}`
          : formatWindowEvent(event, event.contentText),
      ),
    ];
    const reviewed = window.filter((event) => args.reviewedLaterEmailIds?.has(event.id));
    const fullEvidence = [
      ...pendingEvidence,
      ...reviewed.map((event) => formatWindowEvent(event, event.contentText)),
    ].join('\n\n');
    if (
      llm.estimateTextTokens(`${args.evidencePack}\n\n${fullEvidence}`) <=
      SUGGESTION_PROMPT_MAX_INPUT_TOKENS
    )
      return {
        workspace,
        evidence,
        anchor: '',
        requiredEvidence: `${args.evidencePack}\n\n${fullEvidence}`,
      };

    const heading = '# Later reviewed emails (excerpts; in chronological order)';
    const requiredEvidence = [args.evidencePack, ...pendingEvidence].join('\n\n');
    const perEmailBudget = Math.floor(
      (SUGGESTION_PROMPT_MAX_INPUT_TOKENS -
        llm.estimateTextTokens(`${requiredEvidence}\n\n${heading}`)) /
        reviewed.length,
    );
    const excerpts = reviewed.flatMap((event) => {
      const budget = perEmailBudget - llm.estimateTextTokens(formatWindowEvent(event, '')) - 1;
      if (budget <= 0) return [];
      const statements = event.contentText.split(/(?<=[.!?])\s+|\n+/u);
      const selected = statements.filter(
        (sentence, index) =>
          index >= statements.length - 4 || suggestions.explicitLifecycleState(sentence),
      );
      const excerpt =
        llm.estimateTextTokens(event.contentText) <= budget
          ? event.contentText
          : llm.truncateTextToTokenBudget(selected.join('\n[… omitted text …]\n'), budget);
      return [formatWindowEvent(event, excerpt)];
    });
    return {
      workspace,
      evidence,
      anchor: '',
      requiredEvidence: excerpts.length
        ? [requiredEvidence, heading, ...excerpts].join('\n\n')
        : requiredEvidence,
    };
  }
  return { workspace, evidence, anchor, requiredEvidence: args.evidencePack };
}
