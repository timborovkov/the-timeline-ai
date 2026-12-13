import { type Db, entities, factEntities, facts, rawEvents } from '@timeline/db';
import type { EventVisibility } from '@timeline/db/contracts/workspace-access';
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  lte,
  ne,
  notInArray,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';

import { UUID_RE } from '#src/identifiers.js';

export const CONVERSATION_REVIEW_DEBOUNCE_MS = 10 * 60 * 1000;
export const CONVERSATION_WINDOW_DAYS = 2;
export const CONVERSATION_WINDOW_LIMIT = 24;
export const LINKED_CONTEXT_LIMIT = 8;

type Metadata = Record<string, unknown>;

export interface ConversationIdentity {
  key: string;
  source: 'telegram' | 'slack' | 'email';
  kind: 'telegram_chat' | 'slack_thread' | 'slack_conversation' | 'email_thread';
}

export interface ConversationRawEvent {
  id: string;
  teamId: string;
  source: string;
  contentText: string | null;
  occurredAt: Date;
  visibility: EventVisibility;
  visibilityOwnerUserId: string | null;
  visibilityUserIds: string[] | null;
  sourceMetadata: unknown;
}

export interface ConversationEvidenceEvent {
  id: string;
  occurredAt: Date;
  authorUserId: string | null;
  contentText: string;
  sourceMetadata: unknown;
}

export interface ConversationLinkedContextEvent extends ConversationEvidenceEvent {
  source: string;
  linkedObjects: { id: string; name: string; type: string }[];
}

export interface SlackThreadInfo {
  workspaceId: string;
  channelId: string;
  threadTs: string;
}

function metadataObject(value: unknown): Metadata {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Metadata) : {};
}

function metadataString(meta: Metadata, key: string): string | null {
  const value = meta[key];
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value).trim();
  return text.length > 0 ? text : null;
}

export function conversationIdentityForRawEvent(
  row: Pick<ConversationRawEvent, 'teamId' | 'source' | 'sourceMetadata'>,
): ConversationIdentity | null {
  const meta = metadataObject(row.sourceMetadata);
  if (row.source === 'email') {
    const root = metadataString(meta, 'thread_root_id');
    if (!root || !UUID_RE.test(root)) return null;
    return { key: `email:${row.teamId}:thread:${root}`, source: 'email', kind: 'email_thread' };
  }
  if (row.source === 'telegram') {
    const chatId = metadataString(meta, 'tg_chat_id');
    if (!chatId) return null;
    return {
      key: `telegram:${row.teamId}:chat:${chatId}`,
      source: 'telegram',
      kind: 'telegram_chat',
    };
  }
  if (row.source === 'slack') {
    const workspaceId = metadataString(meta, 'slack_workspace_id');
    const channelId = metadataString(meta, 'slack_channel_id');
    if (!workspaceId || !channelId) return null;
    const threadTs = metadataString(meta, 'slack_thread_ts');
    if (threadTs) {
      return {
        key: `slack:${row.teamId}:${workspaceId}:${channelId}:thread:${threadTs}`,
        source: 'slack',
        kind: 'slack_thread',
      };
    }
    return {
      key: `slack:${row.teamId}:${workspaceId}:${channelId}`,
      source: 'slack',
      kind: 'slack_conversation',
    };
  }
  return null;
}

export function slackThreadInfoForRawEvent(
  row: Pick<ConversationRawEvent, 'source' | 'sourceMetadata'>,
): SlackThreadInfo | null {
  if (row.source !== 'slack') return null;
  const meta = metadataObject(row.sourceMetadata);
  const workspaceId = metadataString(meta, 'slack_workspace_id');
  const channelId = metadataString(meta, 'slack_channel_id');
  const threadTs = metadataString(meta, 'slack_thread_ts');
  const messageTs = metadataString(meta, 'slack_message_ts');
  if (!workspaceId || !channelId || !threadTs || threadTs === messageTs) return null;
  return { workspaceId, channelId, threadTs };
}

export function slackChannelConversationKey(args: {
  teamId: string;
  workspaceId: string;
  channelId: string;
}): string {
  return `slack:${args.teamId}:${args.workspaceId}:${args.channelId}`;
}

/** Correlated on `raw_events`: the outer top-level message has a team-visible reply. */
function teamVisibleSlackReplyExists(
  workspaceId: string | undefined,
  channelId: string | undefined,
): SQL {
  return sql`EXISTS (
    SELECT 1
    FROM raw_events AS reply
    WHERE reply.team_id = ${rawEvents.teamId}
      AND reply.source = 'slack'
      AND reply.visibility = 'team'
      -- Only a reply that schedules its own thread review takes the root:
      -- textless and billing-deferred replies never reach extraction.
      -- \S, not trim(): trim() strips only spaces, while the dispatcher's
      -- text.trim() also drops newline/tab-only text.
      AND reply.content_text ~ '\\S'
      AND coalesce(reply.source_metadata ->> 'billing_enrichment_deferred', '') <> 'true'
      AND reply.occurred_at >= ${rawEvents.occurredAt}
      AND reply.source_metadata ->> 'slack_workspace_id' = ${workspaceId}
      AND reply.source_metadata ->> 'slack_channel_id' = ${channelId}
      AND reply.source_metadata ->> 'slack_thread_ts' = ${rawEvents.sourceMetadata} ->> 'slack_message_ts'
      AND reply.source_metadata ->> 'slack_message_ts' IS DISTINCT FROM reply.source_metadata ->> 'slack_thread_ts'
  )`;
}

/**
 * Whether a top-level Slack message has a team-visible thread reply. Its
 * thread review owns such a root, so a channel review never extracts from it.
 */
export async function isSlackThreadOwnedRoot(
  db: Db,
  row: Pick<ConversationRawEvent, 'id' | 'teamId' | 'source' | 'sourceMetadata'>,
): Promise<boolean> {
  if (row.source !== 'slack') return false;
  const meta = metadataObject(row.sourceMetadata);
  if (metadataString(meta, 'slack_thread_ts')) return false;
  const [owned] = await db
    .select({ id: rawEvents.id })
    .from(rawEvents)
    .where(
      and(
        eq(rawEvents.id, row.id),
        eq(rawEvents.teamId, row.teamId),
        teamVisibleSlackReplyExists(
          metadataString(meta, 'slack_workspace_id') ?? undefined,
          metadataString(meta, 'slack_channel_id') ?? undefined,
        ),
      ),
    )
    .limit(1);
  return Boolean(owned);
}

function conversationCondition(identity: ConversationIdentity) {
  if (identity.source === 'email') {
    const root = identity.key.split(':').at(-1);
    return and(
      eq(rawEvents.source, 'email'),
      sql`${rawEvents.sourceMetadata} ->> 'thread_root_id' = ${root}`,
    );
  }
  if (identity.source === 'telegram') {
    const chatId = identity.key.split(':').at(-1);
    return and(
      eq(rawEvents.source, 'telegram'),
      sql`${rawEvents.sourceMetadata} ->> 'tg_chat_id' = ${chatId}`,
    );
  }
  const parts = identity.key.split(':');
  const workspaceId = parts[2];
  const channelId = parts[3];
  const threadTs = identity.kind === 'slack_thread' ? parts.at(-1) : null;
  const base = [
    eq(rawEvents.source, 'slack'),
    sql`${rawEvents.sourceMetadata} ->> 'slack_workspace_id' = ${workspaceId}`,
    sql`${rawEvents.sourceMetadata} ->> 'slack_channel_id' = ${channelId}`,
  ];
  if (threadTs) {
    const threadCondition = or(
      sql`${rawEvents.sourceMetadata} ->> 'slack_thread_ts' = ${threadTs}`,
      sql`${rawEvents.sourceMetadata} ->> 'slack_message_ts' = ${threadTs}`,
    );
    if (threadCondition) base.push(threadCondition);
  } else {
    base.push(sql`${rawEvents.sourceMetadata} ->> 'slack_thread_ts' IS NULL`);
    // A team-visible reply schedules a thread review that owns its root along
    // with the replies. Without those replies (a correction or cancellation),
    // the channel review would misread the root, so it leaves the root out.
    base.push(sql`NOT ${teamVisibleSlackReplyExists(workspaceId, channelId)}`);
  }
  return and(...base);
}

export function quietUntilFor(date = new Date()): Date {
  return new Date(date.getTime() + CONVERSATION_REVIEW_DEBOUNCE_MS);
}

async function loadConversationThreadRoot(
  db: Db,
  args: {
    teamId: string;
    identity: ConversationIdentity;
    anchorOccurredAt: Date;
  },
): Promise<ConversationEvidenceEvent | null> {
  if (args.identity.kind !== 'slack_thread' && args.identity.kind !== 'email_thread') return null;
  const threadTs = args.identity.key.split(':').at(-1);
  if (!threadTs) return null;
  const parts = args.identity.key.split(':');
  const workspaceId = parts[2];
  const channelId = parts[3];
  const [row] = await db
    .select({
      id: rawEvents.id,
      occurredAt: rawEvents.occurredAt,
      authorUserId: rawEvents.authorUserId,
      contentText: rawEvents.contentText,
      sourceMetadata: rawEvents.sourceMetadata,
    })
    .from(rawEvents)
    .where(
      and(
        eq(rawEvents.teamId, args.teamId),
        eq(rawEvents.source, args.identity.source),
        eq(rawEvents.visibility, 'team'),
        isNotNull(rawEvents.contentText),
        lte(rawEvents.occurredAt, args.anchorOccurredAt),
        sql`COALESCE(${rawEvents.sourceMetadata} ->> 'deleted', 'false') <> 'true'`,
        args.identity.kind === 'email_thread'
          ? eq(rawEvents.id, threadTs)
          : and(
              sql`${rawEvents.sourceMetadata} ->> 'slack_workspace_id' = ${workspaceId}`,
              sql`${rawEvents.sourceMetadata} ->> 'slack_channel_id' = ${channelId}`,
              sql`${rawEvents.sourceMetadata} ->> 'slack_message_ts' = ${threadTs}`,
            ),
      ),
    )
    .orderBy(desc(rawEvents.occurredAt), desc(rawEvents.id))
    .limit(1);
  if (!row?.contentText?.trim()) return null;
  return {
    ...row,
    contentText: row.contentText.trim(),
  };
}

export async function buildConversationEvidenceWindow(
  db: Db,
  args: {
    teamId: string;
    identity: ConversationIdentity;
    anchorOccurredAt: Date;
    limit?: number;
  },
): Promise<ConversationEvidenceEvent[]> {
  const from = new Date(args.anchorOccurredAt);
  from.setUTCDate(from.getUTCDate() - CONVERSATION_WINDOW_DAYS);
  const limit = args.limit ?? CONVERSATION_WINDOW_LIMIT;
  const reservedRoot = await loadConversationThreadRoot(db, args);
  const historyLimit = reservedRoot ? Math.max(0, limit - 1) : limit;
  const historyConditions = [
    eq(rawEvents.teamId, args.teamId),
    eq(rawEvents.visibility, 'team'),
    isNotNull(rawEvents.contentText),
    gte(rawEvents.occurredAt, from),
    lte(rawEvents.occurredAt, args.anchorOccurredAt),
    sql`COALESCE(${rawEvents.sourceMetadata} ->> 'deleted', 'false') <> 'true'`,
    conversationCondition(args.identity),
  ];
  if (reservedRoot) historyConditions.push(ne(rawEvents.id, reservedRoot.id));
  const rows = await db
    .select({
      id: rawEvents.id,
      occurredAt: rawEvents.occurredAt,
      authorUserId: rawEvents.authorUserId,
      contentText: rawEvents.contentText,
      sourceMetadata: rawEvents.sourceMetadata,
    })
    .from(rawEvents)
    .where(and(...historyConditions))
    .orderBy(desc(rawEvents.occurredAt), desc(rawEvents.id))
    .limit(historyLimit);

  const history = rows
    .reverse()
    .map((row) => ({
      ...row,
      contentText: row.contentText?.trim() ?? '',
    }))
    .filter((row) => row.contentText.length > 0);

  if (!reservedRoot) return history;
  if (history.some((row) => row.id === reservedRoot.id)) return history;
  return [reservedRoot, ...history];
}

/** Read one authorized email page through an exact review anchor. */
export async function listEmailThreadEvents(
  db: Db,
  args: {
    teamId: string;
    identity: ConversationIdentity;
    through: { id: string; occurredAt: Date };
    after?: { id: string; occurredAt: Date };
    unreviewedBy?: string;
  },
): Promise<(typeof rawEvents.$inferSelect)[]> {
  return db
    .select()
    .from(rawEvents)
    .where(
      and(
        eq(rawEvents.teamId, args.teamId),
        eq(rawEvents.visibility, 'team'),
        conversationCondition(args.identity),
        sql`length(btrim(${rawEvents.contentText})) > 0`,
        sql`COALESCE(${rawEvents.sourceMetadata} ->> 'deleted', 'false') <> 'true'`,
        sql`(${rawEvents.occurredAt}, ${rawEvents.id}) <= (${args.through.occurredAt.toISOString()}::timestamptz, ${args.through.id}::uuid)`,
        args.after
          ? sql`(${rawEvents.occurredAt}, ${rawEvents.id}) > (${args.after.occurredAt.toISOString()}::timestamptz, ${args.after.id}::uuid)`
          : undefined,
        args.unreviewedBy
          ? sql`(${rawEvents.sourceMetadata} ->> 'email_thread_review_id') IS DISTINCT FROM ${args.unreviewedBy}`
          : undefined,
      ),
    )
    .orderBy(asc(rawEvents.occurredAt), asc(rawEvents.id))
    .limit(CONVERSATION_WINDOW_LIMIT);
}

export async function buildLinkedContextWindow(
  db: Db,
  args: {
    teamId: string;
    identity: ConversationIdentity;
    evidenceWindow: ConversationEvidenceEvent[];
    limit?: number;
  },
): Promise<ConversationLinkedContextEvent[]> {
  const evidenceIds = args.evidenceWindow.map((event) => event.id);
  if (evidenceIds.length === 0) return [];

  const linkedEntityRows = await db
    .selectDistinct({ entityId: factEntities.entityId })
    .from(factEntities)
    .innerJoin(facts, eq(facts.id, factEntities.factId))
    .where(and(eq(facts.teamId, args.teamId), inArray(facts.rawEventId, evidenceIds)));
  const entityIds = linkedEntityRows.map((row) => row.entityId);
  if (entityIds.length === 0) return [];

  const rows = await db
    .select({
      id: rawEvents.id,
      occurredAt: rawEvents.occurredAt,
      authorUserId: rawEvents.authorUserId,
      source: rawEvents.source,
      contentText: rawEvents.contentText,
      sourceMetadata: rawEvents.sourceMetadata,
      entityId: entities.id,
      entityName: entities.canonicalName,
      entityType: entities.type,
    })
    .from(factEntities)
    .innerJoin(facts, eq(facts.id, factEntities.factId))
    .innerJoin(rawEvents, eq(rawEvents.id, facts.rawEventId))
    .innerJoin(entities, eq(entities.id, factEntities.entityId))
    .where(
      and(
        eq(facts.teamId, args.teamId),
        eq(rawEvents.teamId, args.teamId),
        eq(rawEvents.visibility, 'team'),
        ne(rawEvents.source, args.identity.source),
        isNotNull(rawEvents.contentText),
        inArray(factEntities.entityId, entityIds),
        notInArray(rawEvents.id, evidenceIds),
        sql`COALESCE(${rawEvents.sourceMetadata} ->> 'deleted', 'false') <> 'true'`,
      ),
    )
    .orderBy(desc(rawEvents.occurredAt), desc(rawEvents.id))
    .limit(args.limit ?? LINKED_CONTEXT_LIMIT * 3);

  const byEvent = new Map<string, ConversationLinkedContextEvent>();
  for (const row of rows) {
    const contentText = row.contentText?.trim();
    if (!contentText) continue;
    const existing = byEvent.get(row.id);
    if (existing) {
      if (!existing.linkedObjects.some((object) => object.id === row.entityId)) {
        existing.linkedObjects.push({
          id: row.entityId,
          name: row.entityName,
          type: row.entityType,
        });
      }
      continue;
    }
    byEvent.set(row.id, {
      id: row.id,
      occurredAt: row.occurredAt,
      authorUserId: row.authorUserId,
      source: row.source,
      contentText,
      sourceMetadata: row.sourceMetadata,
      linkedObjects: [{ id: row.entityId, name: row.entityName, type: row.entityType }],
    });
  }

  return Array.from(byEvent.values())
    .slice(0, args.limit ?? LINKED_CONTEXT_LIMIT)
    .reverse();
}
