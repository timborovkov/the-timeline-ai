import { splitStoredEmailContent } from '#src/email/parser.js';
import { textMentionsAnyValue } from '#src/sql-like.js';

export const WORKSPACE_HUB_TYPES = ['project', 'company', 'vendor', 'deal'] as const;
type WorkspaceHubType = (typeof WORKSPACE_HUB_TYPES)[number];

const ACCOUNT_HUB_TYPES = new Set<string>(['company', 'vendor', 'deal']);
const MIN_FULL_NAME_LENGTH = 3;
const MIN_TOKEN_LENGTH = 4;
// Extraction allows ten items per bundle; leave room for attached relationships.
const MAX_BUNDLE_ITEMS_AFTER_ATTACH = 12;

const GENERIC_WORK_TOKENS = new Set([
  'book',
  'complete',
  'completed',
  'create',
  'creating',
  'done',
  'file',
  'finish',
  'finished',
  'just',
  'make',
  'making',
  'name',
  'names',
  'naming',
  'page',
  'proposal',
  'select',
  'selection',
  'send',
  'sending',
  'someone',
  'thing',
  'tomorrow',
  'whatever',
  'yeah',
]);

const OPEN_WORK_TYPES = new Set(['task', 'follow_up']);
const CLOSED_WORK_STATUSES = new Set(['done', 'cancelled', 'canceled']);

const GENERIC_HUB_TOKENS = new Set([
  'about',
  'after',
  'agency',
  'and',
  'app',
  'application',
  'audit',
  'board',
  'call',
  'client',
  'company',
  'deal',
  'design',
  'dev',
  'development',
  'for',
  'from',
  'general',
  'group',
  'internal',
  'kickoff',
  'labs',
  'meeting',
  'new',
  'onboarding',
  'our',
  'platform',
  'portal',
  'project',
  'redesign',
  'review',
  'rollout',
  'standup',
  'sync',
  'system',
  'task',
  'team',
  'the',
  'this',
  'update',
  'website',
  'weekly',
  'with',
  'work',
]);

const TITLE_METADATA_KEYS = ['meeting_title', 'title', 'subject'] as const;

/** Envelope keys adapters stamp for conversation/board/repo containers. */
const CONTAINER_LABEL_METADATA_KEYS = [
  'slack_channel_name',
  'tg_chat_title',
  'monday_board_name',
  'monday_item_board_name',
  'monday_workspace_name',
  'github_repo',
] as const;

export interface WorkspaceHub {
  id: string;
  type: string;
  name: string;
  aliases: string[];
  status: string;
}

export interface QualifiedWorkspaceHubs {
  mentioned: WorkspaceHub[];
  explicitlyNamed?: WorkspaceHub[];
  uniqueProject: WorkspaceHub | null;
  uniqueCompany: WorkspaceHub | null;
}

export interface HubAttachableItem {
  auditId?: string | undefined;
  operation: string;
  targetKind: string;
  title: string;
  description?: string | null | undefined;
  proposedPayload: Record<string, unknown>;
  targetId?: string | null | undefined;
}

export interface HubAttachableBundle<T extends HubAttachableItem = HubAttachableItem> {
  items: T[];
}

function isWorkspaceHubType(type: string): type is WorkspaceHubType {
  return (WORKSPACE_HUB_TYPES as readonly string[]).includes(type);
}

function metadataString(value: unknown, key: string): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = (value as Record<string, unknown>)[key];
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const text = String(raw).trim();
  return text.length > 0 ? text : null;
}

function nestedContainerLabels(value: unknown): string[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
  const record = value as Record<string, unknown>;
  const labels: string[] = [];
  const github = record.github;
  if (github && typeof github === 'object' && !Array.isArray(github)) {
    const repo = metadataString(github, 'repo');
    if (repo) labels.push(repo);
  }
  const linear = record.linear;
  if (linear && typeof linear === 'object' && !Array.isArray(linear)) {
    const linearRecord = linear as Record<string, unknown>;
    const teamName = metadataString(linearRecord.team, 'name');
    const project = linearRecord.project;
    const projectName =
      typeof project === 'string' ? project.trim() || null : metadataString(project, 'name');
    if (teamName) labels.push(teamName);
    if (projectName) labels.push(projectName);
  }
  return labels;
}

function containerLabelsFromMetadata(value: unknown): string[] {
  return [
    ...CONTAINER_LABEL_METADATA_KEYS.map((key) => metadataString(value, key)),
    ...nestedContainerLabels(value),
  ].filter((text): text is string => typeof text === 'string');
}

function evidenceLabelsFromMetadata(value: unknown): string[] {
  return [
    ...TITLE_METADATA_KEYS.map((key) => metadataString(value, key)).filter(
      (text): text is string => typeof text === 'string',
    ),
    ...containerLabelsFromMetadata(value),
  ];
}

export function hubEvidenceText(args: {
  text: string;
  sourceMetadata?: unknown;
  window?: readonly { contentText: string; sourceMetadata?: unknown }[];
  linkedContext?: readonly { contentText: string; sourceMetadata?: unknown }[];
}): string {
  const related = [...(args.window ?? []), ...(args.linkedContext ?? [])];
  const labels = [
    ...evidenceLabelsFromMetadata(args.sourceMetadata),
    ...related.flatMap((event) => [
      event.contentText,
      ...evidenceLabelsFromMetadata(event.sourceMetadata),
    ]),
  ].filter((value) => value.trim().length > 0);
  return [args.text, ...labels].join('\n');
}

export function mentionKeysForHub(hub: Pick<WorkspaceHub, 'name' | 'aliases'>): string[] {
  const labels = [hub.name, ...hub.aliases]
    .map((value) => value.replace(/\s+/g, ' ').trim())
    .filter((value) => value.length >= MIN_FULL_NAME_LENGTH);
  const tokens: string[] = [];
  for (const label of labels) {
    for (const raw of label.match(/[\p{L}\p{N}]+/gu) ?? []) {
      const token = raw.toLocaleLowerCase('en-US');
      if (token.length < MIN_TOKEN_LENGTH) continue;
      if (GENERIC_HUB_TOKENS.has(token)) continue;
      tokens.push(raw);
    }
  }
  return [...new Set([...labels, ...tokens])];
}

export function hubMentionedInText(
  hub: Pick<WorkspaceHub, 'name' | 'aliases'>,
  text: string,
): boolean {
  const keys = mentionKeysForHub(hub);
  return keys.length > 0 && textMentionsAnyValue(text, keys);
}

export function uniqueHubOfType(
  mentioned: readonly WorkspaceHub[],
  type: WorkspaceHubType,
): WorkspaceHub | null {
  const matches = mentioned.filter((hub) => hub.type === type);
  return matches.length === 1 ? (matches[0] ?? null) : null;
}

export function uniqueAccountHub(mentioned: readonly WorkspaceHub[]): WorkspaceHub | null {
  const matches = mentioned.filter((hub) => ACCOUNT_HUB_TYPES.has(hub.type));
  return matches.length === 1 ? (matches[0] ?? null) : null;
}

export function qualifyWorkspaceHubs(args: {
  hubs: readonly WorkspaceHub[];
  text: string;
}): QualifiedWorkspaceHubs {
  const mentioned = args.hubs.filter(
    (hub) => isWorkspaceHubType(hub.type) && hubMentionedInText(hub, args.text),
  );
  // Broad token matches recall siblings (e.g. two projects for one client).
  // Prefer explicit names/aliases for identity; a shared alias remains ambiguous.
  const explicitlyNamed = mentioned.filter((hub) =>
    textMentionsAnyValue(
      args.text,
      [hub.name, ...hub.aliases].filter(
        (name) =>
          name.trim().length >= MIN_FULL_NAME_LENGTH &&
          !(
            hub.type === 'project' &&
            name !== hub.name &&
            mentioned.some(
              (other) =>
                ACCOUNT_HUB_TYPES.has(other.type) &&
                [other.name, ...other.aliases].some(
                  (label) => label.toLowerCase() === name.toLowerCase(),
                ),
            )
          ) &&
          textMentionsAnyValue(
            mentioned.reduce((text, other) => {
              if (other.id === hub.id || other.type !== hub.type) return text;
              for (const label of [other.name, ...other.aliases]) {
                if (label.length <= name.length || !textMentionsAnyValue(label, [name])) continue;
                const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                text = text.replace(
                  new RegExp(`(^|[^a-z0-9])${escaped}(?=$|[^a-z0-9])`, 'gi'),
                  '$1 ',
                );
              }
              return text;
            }, args.text),
            [name],
          ),
      ),
    ),
  );
  const explicitProjects = explicitlyNamed.filter((hub) => hub.type === 'project');
  return {
    mentioned,
    explicitlyNamed,
    uniqueProject: uniqueHubOfType(
      explicitProjects.length ? explicitProjects : mentioned,
      'project',
    ),
    uniqueCompany: uniqueAccountHub(mentioned),
  };
}

/** An explicitly named provider container can route otherwise unscoped work. */
/** A channel or chat whose own name says it is not about one piece of work. */
const NON_DEDICATED_CONTAINER_LABEL =
  /\b(?:standalone|independent|unrelated|general|random|misc|miscellaneous|ignore)\b/i;

/** The conversation itself says the work stands apart from the container. */
const STANDALONE_WORK =
  /\b(?:as |a )?(?:standalone|independent|separate|unrelated|one-off)(?: piece of)? (?:work|task|item|thing|request|job)\b/i;
/** “It is probably for X”: an uncertain association is not a routing signal. */
const HEDGED_ASSOCIATION =
  /\b(?:maybe|probably|perhaps|possibly|might be|could be) (?:for|part of|under|related to|belongs? to)\b/i;
const TARGET_PHRASE =
  /\b(?:for|under|within|belongs to|part of) (?:the )?([\p{L}\p{N}][\p{L}\p{N}'’-]*(?: [\p{L}\p{N}][\p{L}\p{N}'’-]*){0,3})/giu;
/** Words after “for” that name a time, a person or a purpose rather than a work target. */
const NON_TARGET_HEADS = new Set([
  'a',
  'afternoon',
  'all',
  'an',
  'any',
  'anyone',
  'approval',
  'each',
  'end',
  'eod',
  'eow',
  'evening',
  'every',
  'everybody',
  'everyone',
  'feedback',
  'friday',
  'her',
  'him',
  'it',
  'later',
  'me',
  'monday',
  'month',
  'morning',
  'next',
  'noon',
  'now',
  'once',
  'qa',
  'review',
  'saturday',
  'someone',
  'soon',
  'sunday',
  'sure',
  'team',
  'testing',
  'that',
  'them',
  'these',
  'this',
  'those',
  'thursday',
  'today',
  'tomorrow',
  'tonight',
  'tuesday',
  'us',
  'wednesday',
  'week',
  'weekend',
  'you',
]);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Route a conversation's new tasks to the project or company its dedicated
 * channel/chat is named after. Ordinary words (“if”, “not”, “could”) do not
 * disable routing; it yields only when the conversation names a different
 * project or company, or explicitly says the work is not part of the
 * container's record.
 */
export function qualifyWorkspaceContainerHubs(args: {
  hubs: readonly WorkspaceHub[];
  sourceMetadata: unknown;
  conversationText: string;
}): QualifiedWorkspaceHubs | undefined {
  const labels = containerLabelsFromMetadata(args.sourceMetadata).filter((label) =>
    /^[\p{L}\p{N}][\p{L}\p{N} _-]*$/u.test(label),
  );
  const text = labels.join('\n').replace(/[-_]+/g, ' ');
  if (!text || NON_DEDICATED_CONTAINER_LABEL.test(text)) return undefined;
  const qualified = qualifyWorkspaceHubs({ hubs: args.hubs, text });
  const named = (hub: WorkspaceHub | null) =>
    qualified.explicitlyNamed?.some((candidate) => candidate.id === hub?.id) ? hub : null;
  const uniqueProject = named(qualified.uniqueProject);
  const uniqueCompany = named(qualified.uniqueCompany);
  const container = [uniqueProject, uniqueCompany].filter(
    (hub): hub is WorkspaceHub => hub !== null,
  );
  if (!container.length) return undefined;

  const containerIds = new Set(container.map((hub) => hub.id));
  const competing = qualifyWorkspaceHubs({
    hubs: args.hubs,
    text: args.conversationText,
  }).mentioned.some(
    (hub) =>
      (hub.type === 'project' || ACCOUNT_HUB_TYPES.has(hub.type)) && !containerIds.has(hub.id),
  );
  if (competing) return undefined;

  const containerNames = container.flatMap((hub) => [hub.name, ...hub.aliases]);
  const containerPattern = containerNames
    .filter((name) => name.trim().length >= MIN_FULL_NAME_LENGTH)
    .map((name) => escapeRegExp(name.trim()))
    .join('|');
  const negated =
    /\b(?:unrelated to|not related to|outside(?: of)?|separate from|independent of|nothing to do with|not part of|not for) (?:this|the) (?:channel|chat|group|project|account|client|customer|deal|vendor)\b/i.test(
      args.conversationText,
    ) ||
    (containerPattern.length > 0 &&
      new RegExp(
        `\\b(?:not (?:for|part of|about|under|related to)|unrelated to|outside(?: of)?|separate from|independent of|nothing to do with) (?:the )?(?:${containerPattern})\\b`,
        'iu',
      ).test(args.conversationText));
  const standaloneOrHedged =
    STANDALONE_WORK.test(args.conversationText) || HEDGED_ASSOCIATION.test(args.conversationText);
  // “For orion portal” or “for the Zephyr project” names another target, even
  // when it is not a record yet; “for Friday” or “for review” does not.
  const namesContainer = (phrase: string) =>
    containerNames.some((name) => {
      const candidate = name.trim().toLowerCase();
      return candidate.length > 0 && (phrase === candidate || phrase.startsWith(`${candidate} `));
    });
  const otherNamedTarget = [...args.conversationText.matchAll(TARGET_PHRASE)].some((match) => {
    const original = (match[1] ?? '').trim().toLowerCase();
    // “For Our World” may be the container itself; otherwise “for our orion
    // portal” names Orion, and the possessive is not the target.
    if (namesContainer(original)) return false;
    const phrase = original.replace(/^(?:my|our|your|their|his|her|its) (?=\S)/u, '');
    const head = phrase.split(/\s+/u)[0] ?? '';
    if (!head || NON_TARGET_HEADS.has(head) || /^\d/u.test(head)) return false;
    return !namesContainer(phrase);
  });
  if (negated || standaloneOrHedged || otherNamedTarget) return undefined;
  return { ...qualified, uniqueProject, uniqueCompany };
}

export function selectPromptObjects<T extends { id: string }>(args: {
  mentioned: readonly T[];
  related?: readonly T[];
  recent: readonly T[];
  limit: number;
}): T[] {
  const selected: T[] = [];
  const seen = new Set<string>();
  for (const row of [...args.mentioned, ...(args.related ?? []), ...args.recent]) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    selected.push(row);
    if (selected.length >= args.limit) break;
  }
  return selected;
}

function extractWorkTokens(value: string): string[] {
  const tokens: string[] = [];
  for (const raw of value.match(/[\p{L}\p{N}]+/gu) ?? []) {
    const token = raw.toLocaleLowerCase('en-US');
    if (token.length < MIN_TOKEN_LENGTH) continue;
    if (GENERIC_HUB_TOKENS.has(token) || GENERIC_WORK_TOKENS.has(token)) continue;
    tokens.push(token);
  }
  return tokens;
}

function workTokensOverlap(left: readonly string[], right: readonly string[]): boolean {
  for (const a of left) {
    for (const b of right) {
      if (a === b) return true;
      const min = Math.min(a.length, b.length);
      if (min >= MIN_TOKEN_LENGTH && (a.startsWith(b) || b.startsWith(a))) return true;
    }
  }
  return false;
}

/** True when the text shares a distinctive (non-generic) word with any label. */
export function sharesDistinctiveWords(text: string, labels: readonly string[]): boolean {
  const tokens = extractWorkTokens(text);
  return labels.some((label) => workTokensOverlap(tokens, extractWorkTokens(label)));
}

function aliasStrings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

const CLOSED_LIFECYCLE_STATUSES = new Set(['done', 'shipped', 'complete', 'completed']);

/**
 * Recall open tasks/follow-ups whose distinctive title tokens overlap the
 * evidence. This fills the suggestion prompt so a week-old branding task can
 * be updated to done when later captures show the deliverable. It is not a
 * write join: two overlaps stay listed, and qualify strips a guessed `done`.
 */
export function recallRelatedOpenWork<
  T extends {
    id: string;
    type: string;
    name: string;
    aliases?: unknown;
    status?: string | null;
  },
>(args: { objects: readonly T[]; text: string; limit?: number }): T[] {
  const evidenceTokens = extractWorkTokens(args.text);
  if (evidenceTokens.length === 0) return [];
  const matches: T[] = [];
  for (const row of args.objects) {
    if (!OPEN_WORK_TYPES.has(row.type)) continue;
    if (CLOSED_WORK_STATUSES.has((row.status ?? '').toLowerCase())) continue;
    const objectTokens = [row.name, ...aliasStrings(row.aliases)].flatMap(extractWorkTokens);
    if (objectTokens.length === 0) continue;
    if (workTokensOverlap(objectTokens, evidenceTokens)) matches.push(row);
  }
  return matches.slice(0, args.limit ?? 12);
}

const REPLACEABLE_DECISION_STATUSES = new Set(['accepted', 'proposed']);

/**
 * Recall standing decisions whose distinctive words overlap the evidence, so
 * a later reversal can supersede the decision it replaces instead of adding a
 * contradicting sibling. Recall only fills the prompt; it never qualifies a write.
 */
export function recallRelatedDecisions<
  T extends {
    id: string;
    type: string;
    name: string;
    aliases?: unknown;
    status?: string | null;
  },
>(args: { objects: readonly T[]; text: string; limit?: number }): T[] {
  const evidenceTokens = extractWorkTokens(args.text);
  if (evidenceTokens.length === 0) return [];
  const matches: T[] = [];
  for (const row of args.objects) {
    if (row.type !== 'decision') continue;
    if (!REPLACEABLE_DECISION_STATUSES.has((row.status ?? '').toLowerCase())) continue;
    const objectTokens = [row.name, ...aliasStrings(row.aliases)].flatMap(extractWorkTokens);
    if (objectTokens.length === 0) continue;
    if (workTokensOverlap(objectTokens, evidenceTokens)) matches.push(row);
  }
  return matches.slice(0, args.limit ?? 8);
}

function localRefSlug(value: string): string {
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/[^a-z0-9]+$/, '')
    .slice(0, 80)
    .replace(/[^a-z0-9]+$/, '');
  return normalized.length > 0 ? normalized : 'task';
}

function ensureTaskLocalRef(
  payload: Record<string, unknown>,
  title: string,
  used: Set<string>,
): string {
  const existing =
    typeof payload.localRef === 'string' ? payload.localRef.trim().toLowerCase() : '';
  if (existing.length > 0) {
    used.add(existing);
    payload.localRef = existing;
    return existing;
  }
  const canonical =
    typeof payload.canonicalName === 'string' && payload.canonicalName.trim().length > 0
      ? payload.canonicalName
      : title;
  let slug = localRefSlug(canonical);
  let suffix = 2;
  while (used.has(slug)) {
    slug = `${localRefSlug(canonical).slice(0, 70)}-${String(suffix)}`;
    suffix += 1;
  }
  used.add(slug);
  payload.localRef = slug;
  return slug;
}

function itemCreateType(item: HubAttachableItem): string | null {
  if (item.operation !== 'create') return null;
  if (item.targetKind === 'task') return 'task';
  if (item.targetKind !== 'object') return null;
  return typeof item.proposedPayload.type === 'string' ? item.proposedPayload.type : null;
}

function relationshipTargetsCompany(
  item: HubAttachableItem,
  companyId: string,
  fromRef: string | null,
): boolean {
  if (item.targetKind !== 'object_relationship') return false;
  const payload = item.proposedPayload;
  if (payload.kind !== 'related') return false;
  const toId = typeof payload.toEntityId === 'string' ? payload.toEntityId : null;
  const fromId = typeof payload.fromEntityId === 'string' ? payload.fromEntityId : null;
  const itemFromRef =
    typeof payload.fromRef === 'string' ? payload.fromRef.trim().toLowerCase() : null;
  const itemToRef = typeof payload.toRef === 'string' ? payload.toRef.trim().toLowerCase() : null;
  const mentionsCompany = toId === companyId || fromId === companyId;
  if (!mentionsCompany) return false;
  if (!fromRef) return true;
  return itemFromRef === fromRef || itemToRef === fromRef;
}

function attachUniqueHubsToTaskItem<T extends HubAttachableItem>(
  item: T,
  qualified: QualifiedWorkspaceHubs,
  siblings: readonly HubAttachableItem[],
  usedRefs: Set<string>,
): { item: T; relationship: T | null } {
  if (itemCreateType(item) !== 'task') return { item, relationship: null };
  const payload = { ...item.proposedPayload };
  let changed = false;

  if (qualified.uniqueProject) {
    if (payload.parentObjectId !== qualified.uniqueProject.id) {
      payload.parentObjectId = qualified.uniqueProject.id;
      payload.projectName = qualified.uniqueProject.name;
      delete payload.createProjectName;
      changed = true;
    }
  } else if (typeof payload.parentObjectId === 'string' && payload.parentObjectId) {
    // A multi-project message can route each task explicitly. Global ambiguity
    // must not erase a per-item project that is actually named in the evidence.
    const explicitProject = (qualified.explicitlyNamed ?? []).find(
      (hub) =>
        hub.type === 'project' &&
        hub.id === payload.parentObjectId &&
        typeof payload.projectName === 'string' &&
        [hub.name, ...hub.aliases].some(
          (name) => name.toLowerCase() === String(payload.projectName).toLowerCase(),
        ),
    );
    if (!explicitProject) {
      delete payload.parentObjectId;
      delete payload.projectName;
      changed = true;
    }
  }

  let relationship: T | null = null;
  const uniqueCompany = qualified.uniqueCompany;
  if (uniqueCompany && siblings.length < MAX_BUNDLE_ITEMS_AFTER_ATTACH) {
    const fromRef = ensureTaskLocalRef(payload, item.title, usedRefs);
    const alreadyRelated = siblings.some((candidate) =>
      relationshipTargetsCompany(candidate, uniqueCompany.id, fromRef),
    );
    if (!alreadyRelated) {
      relationship = {
        ...item,
        auditId: undefined,
        operation: 'create',
        targetKind: 'object_relationship',
        title: `Relate ${item.title} to ${uniqueCompany.name}`,
        description: `The evidence uniquely names existing ${uniqueCompany.type} "${uniqueCompany.name}".`,
        proposedPayload: {
          kind: 'related',
          fromRef,
          toEntityId: uniqueCompany.id,
        },
      };
      changed = true;
    }
  } else if (uniqueCompany) {
    ensureTaskLocalRef(payload, item.title, usedRefs);
  }

  return {
    item: changed ? { ...item, proposedPayload: payload } : item,
    relationship,
  };
}

export function attachUniqueHubsToBundles<T extends HubAttachableItem>(args: {
  bundles: HubAttachableBundle<T>[];
  qualified: QualifiedWorkspaceHubs;
}): HubAttachableBundle<T>[] {
  return args.bundles.map((bundle) => {
    const usedRefs = new Set<string>();
    for (const item of bundle.items) {
      const ref =
        typeof item.proposedPayload.localRef === 'string'
          ? item.proposedPayload.localRef.trim().toLowerCase()
          : '';
      if (ref) usedRefs.add(ref);
    }
    const items: T[] = [];
    for (const item of bundle.items) {
      const attached = attachUniqueHubsToTaskItem(
        item,
        args.qualified,
        [...bundle.items, ...items],
        usedRefs,
      );
      items.push(attached.item);
      if (attached.relationship && items.length < MAX_BUNDLE_ITEMS_AFTER_ATTACH) {
        items.push(attached.relationship);
      }
    }
    return { ...bundle, items };
  });
}

interface LifecycleEvidenceSource {
  id?: string;
  contentText: string;
  occurredAt?: Date | undefined;
  source?: string | undefined;
}

export function chronologicalLifecycleEvidence(
  sources: readonly LifecycleEvidenceSource[],
): LifecycleEvidenceSource[] {
  return sources
    .flatMap((event) => {
      if (event.source !== 'email') return [event];
      const { intro, forwarded } = splitStoredEmailContent(event.contentText);
      const envelopeTime = event.occurredAt?.getTime();
      let enclosingTime = envelopeTime;
      const nested = forwarded.flatMap((message) => {
        const sentAt = message.date ? Date.parse(message.date) : Number.NaN;
        if (Number.isFinite(sentAt)) enclosingTime = Math.min(sentAt, envelopeTime ?? sentAt);
        return message.body
          ? [
              {
                ...event,
                contentText: message.body,
                occurredAt: enclosingTime === undefined ? undefined : new Date(enclosingTime),
              },
            ]
          : [];
      });
      return [...nested.reverse(), { ...event, contentText: intro }];
    })
    .sort(
      (first, second) => (first.occurredAt?.getTime() ?? 0) - (second.occurredAt?.getTime() ?? 0),
    );
}

const EXPLICIT_STATES: Record<string, string> = {
  done: 'done',
  complete: 'done',
  completed: 'done',
  finished: 'done',
  shipped: 'done',
  delivered: 'done',
  'verified fixed': 'done',
  'verified resolved': 'done',
  blocked: 'blocked',
  started: 'doing',
  'working on it': 'doing',
  'working on': 'doing',
  'in progress': 'doing',
  open: 'todo',
  pending: 'todo',
  reopened: 'todo',
  restarted: 'todo',
  unblocked: 'todo',
  cancelled: 'cancelled',
  canceled: 'cancelled',
  archived: 'cancelled',
};

export function explicitArchiveInstruction(text: string, name: string): boolean {
  const assertion = text.trim().replace(/[.!]$/, '').toLowerCase();
  const target = name.trim().toLowerCase();
  if (!target || /[?\r\n]/u.test(assertion)) return false;
  return [
    /^(?:please )?archive (.+)$/u,
    /^we decided to archive (.+)$/u,
    /^(?:please )?move (.+) to the archive$/u,
    /^(?:please )?mark (.+) as archived$/u,
  ].some((pattern) => pattern.exec(assertion)?.[1]?.trim() === target);
}

export function explicitArchiveRetraction(text: string, name: string): boolean {
  const negative = /^(?:please )?(?:do not|don['’]t|never) (.+)$/iu.exec(text.trim());
  return Boolean(negative?.[1] && explicitArchiveInstruction(negative[1], name));
}

export function explicitLifecycleState(sentence: string):
  | {
      subject: string;
      status: string;
      affirmative: boolean;
    }
  | undefined {
  if (
    /[?]|\b(?:if|unless|maybe|perhaps|might|could|(?:I|we|they|he|she) (?:think|guess|suspect|believe)s?)\b/i.test(
      sentence,
    )
  )
    return undefined;
  const command = /^(?:please )?(reopen|restart|unblock|cancel|archive) (.+?)[.!]?$/i.exec(
    sentence.trim(),
  );
  if (command?.[1] && command[2] && !/\b(?:not|never|unless)\b/i.test(command[2])) {
    return {
      subject: command[2],
      status: /^(?:cancel|archive)$/i.test(command[1]) ? 'cancelled' : 'todo',
      affirmative: true,
    };
  }
  const outcome =
    /^(.+?)\s+(?:(?:has|have|had)\s+)?(?:(?:already|now|just|finally)\s+)?(completed|finished|shipped|delivered|started|blocked|reopened|restarted|unblocked|cancelled|canceled|archived|(?:am|is|are|was|were) working on)\s+(.+?)[.!]?$/iu.exec(
      sentence.trim(),
    );
  if (
    outcome?.[1] &&
    outcome[2] &&
    outcome[3] &&
    !/\b(?:no|nobody|none|nothing|neither|not|never|hardly|rarely|who|whether|probably|possibly|potentially|likely|apparently|allegedly|reportedly|supposedly|tentatively|provisionally|said|reported|claimed)\b/i.test(
      outcome[1],
    ) &&
    outcome[1]
      .split(/\s+and\s+|\s*&\s*/i)
      .every(
        (actor) =>
          /^(?:i|we|they|he|she|you|(?:the|our) (?:team|client|customer))$/i.test(actor) ||
          /^\p{Lu}[\p{L}\p{M}'’.-]*(?:\s+\p{Lu}[\p{L}\p{M}'’.-]*){0,3}$/u.test(actor),
      )
  ) {
    const predicate = outcome[2].toLowerCase();
    const status = EXPLICIT_STATES[predicate.endsWith(' working on') ? 'working on' : predicate];
    if (status) return { subject: outcome[3], status, affirmative: true };
  }
  const spanish =
    /^(.*?)\s+(?:(no|nunca|jamás)\s+)?(?:está|estaba|ha sido|fue)\s+(terminad[oa]|completad[oa]|cancelad[oa]|empezad[oa])[.!]?$/iu.exec(
      sentence.trim(),
    );
  if (spanish?.[1] && spanish[3]) {
    const predicate = spanish[3].toLowerCase();
    return {
      subject: spanish[1],
      status: predicate.startsWith('cancel')
        ? 'cancelled'
        : predicate.startsWith('empez')
          ? 'doing'
          : 'done',
      affirmative: !spanish[2],
    };
  }
  const german =
    /^(.*?)\s+(?:ist|war|wurde)\s+(?:(nicht)\s+)?(abgeschlossen|abgesagt|begonnen)[.!]?$/iu.exec(
      sentence.trim(),
    );
  if (german?.[1] && german[3]) {
    const predicate = german[3].toLowerCase();
    return {
      subject: german[1],
      status: predicate === 'abgesagt' ? 'cancelled' : predicate === 'begonnen' ? 'doing' : 'done',
      affirmative: !german[2],
    };
  }
  const finnish = /^(.*?)\s+(on|oli|ei ole|ei ollut)\s+valmis[.!]?$/iu.exec(sentence.trim());
  if (finnish?.[1] && finnish[2]) {
    return { subject: finnish[1], status: 'done', affirmative: !/^ei\b/i.test(finnish[2]) };
  }
  const assertion =
    /^(.*?)\s+(is|was|has been|isn[’']t|wasn[’']t|hasn[’']t been)\s+((?:(?:still|now|already|not|yet|never|no longer|almost|nearly|being|partly|partially|half|only|in the process of) )*)(done|complete|completed|finished|shipped|delivered|verified fixed|verified resolved|open|pending|blocked|in progress|working on it|started|reopened|restarted|unblocked|cancelled|canceled)(?:\s+(yet|already|now|anymore))?[.!]?$/i.exec(
      sentence.trim(),
    );
  if (!assertion?.[1] || !assertion[2] || !assertion[4]) return undefined;
  const status = EXPLICIT_STATES[assertion[4].toLowerCase()];
  return status
    ? {
        subject: assertion[1],
        status,
        affirmative:
          /^(?:is|was|has been)$/i.test(assertion[2]) &&
          /^(?:(?:still|now|already) )*$/i.test(assertion[3] ?? '') &&
          !/^(?:yet|anymore)$/i.test(assertion[5] ?? ''),
      }
    : undefined;
}

/**
 * When related-token recall lists two or more open tasks, a guessed
 * completion is not a unique write. Strip `status: done|shipped|complete`
 * from updates targeting those ids and drop the item if nothing else remains.
 */
export function stripAmbiguousLifecycleUpdates<T extends HubAttachableItem>(args: {
  bundles: HubAttachableBundle<T>[];
  relatedOpenWorkIds: readonly string[];
  relatedOpenWork?: readonly { id: string; name: string }[];
  sourceEvidence?: readonly { contentText: string; occurredAt: Date; source?: string }[];
  evidenceText?: string;
  /** Runtime audit IDs whose lifecycle writes survived independent grounding, never model flags. */
  verifiedLifecycleAuditIds?: readonly string[];
}): HubAttachableBundle<T>[] {
  if (args.relatedOpenWorkIds.length < 2) return args.bundles;
  const ambiguous = new Set(args.relatedOpenWorkIds);
  const verified = new Set(args.verifiedLifecycleAuditIds ?? []);
  // Full title tokens in an affirmative completion sentence distinguish explicit
  // completion from the loose token recall that assembled the candidate list.
  const titleTokens = (text: string) =>
    text
      .toLowerCase()
      .replace(/^the\s+/, '')
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  const explicit = new Set<string>();
  const evidence = args.sourceEvidence
    ? chronologicalLifecycleEvidence(args.sourceEvidence)
        .map((event) => event.contentText)
        .join('\n')
    : (args.evidenceText ?? '');
  for (const sentence of evidence.split(/(?<=[.!?])\s+|\n+/u)) {
    const state = explicitLifecycleState(sentence);
    if (!state) continue;
    const tokens = titleTokens(state.subject);
    const matches = (args.relatedOpenWork ?? []).filter((work) => {
      const words = titleTokens(work.name);
      return (
        words.length >= 2 &&
        tokens.length === words.length &&
        words.every((word, index) => tokens[index] === word)
      );
    });
    if (matches.length !== 1 || !matches[0]) continue;
    if (state.status === 'done' && state.affirmative) explicit.add(matches[0].id);
    else explicit.delete(matches[0].id);
  }
  return args.bundles.flatMap((bundle) => {
    const items: T[] = [];
    for (const item of bundle.items) {
      if (item.operation !== 'update') {
        items.push(item);
        continue;
      }
      const targetId = item.targetId;
      if (
        typeof targetId !== 'string' ||
        !ambiguous.has(targetId) ||
        explicit.has(targetId) ||
        (item.auditId && verified.has(item.auditId))
      ) {
        items.push(item);
        continue;
      }
      const status = item.proposedPayload.status;
      if (typeof status !== 'string' || !CLOSED_LIFECYCLE_STATUSES.has(status.toLowerCase())) {
        items.push(item);
        continue;
      }
      const proposedPayload = { ...item.proposedPayload };
      delete proposedPayload.status;
      if (Object.keys(proposedPayload).length === 0) continue;
      items.push({ ...item, proposedPayload });
    }
    return items.length > 0 ? [{ ...bundle, items }] : [];
  });
}

export function hubsChanged(
  before: readonly HubAttachableItem[],
  after: readonly HubAttachableItem[],
): boolean {
  if (before.length !== after.length) return true;
  return before.some((item, index) => {
    const next = after[index];
    if (!next) return true;
    return (
      item.targetKind !== next.targetKind ||
      item.title !== next.title ||
      JSON.stringify(item.proposedPayload) !== JSON.stringify(next.proposedPayload)
    );
  });
}
