import { chatMessages, chatSessions, entities, type Db } from '@timeline/db';
import { and, desc, eq, isNotNull, isNull, ne, sql } from 'drizzle-orm';

import {
  chatContextTrailEqual,
  mergeChatContextTrail,
  parseChatContextTrail,
  pinnedObjectIdFromContext,
  type ChatContextRef,
} from '#src/chat-context.js';
import { resetSurfaceSessionByIdInTransaction } from '#src/conversation-surfaces/scope.js';
import { uniqueChatTitle } from '#src/conversation-surfaces/titles.js';
import { UUID_RE } from '#src/identifiers.js';
import { cursorCondition } from '#src/keyset.js';
import type { TeamScopeCore } from '#src/team-scope-core.js';

export interface ChatSessionRow {
  id: string;
  surface: string;
  title: string | null;
  pinnedEntityId: string | null;
  contextTrail: ChatContextRef[];
  createdAt: Date;
  updatedAt: Date;
}

function chatSessionRowFromRecord(r: {
  id: string;
  surface: string;
  title: string | null;
  pinnedEntityId: string | null;
  contextTrail: unknown;
  createdAt: Date;
  updatedAt: Date;
}): ChatSessionRow {
  return {
    id: r.id,
    surface: r.surface,
    title: r.title,
    pinnedEntityId: r.pinnedEntityId,
    contextTrail: parseChatContextTrail(r.contextTrail),
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

export interface ChatMessageRow {
  id: string;
  role: 'user' | 'assistant' | 'tool' | 'system';
  authorUserId: string | null;
  content: unknown;
  createdAt: Date;
}

export async function hasCompletedChatAnswer(db: Db, scope: TeamScopeCore): Promise<boolean> {
  await scope.requireMembership();
  const rows = await db
    .select({ id: chatMessages.id })
    .from(chatMessages)
    .innerJoin(chatSessions, eq(chatMessages.sessionId, chatSessions.id))
    .where(
      and(
        eq(chatMessages.teamId, scope.teamId),
        eq(chatSessions.teamId, scope.teamId),
        eq(chatSessions.createdBy, scope.userId),
        isNull(chatSessions.archivedAt),
        eq(chatMessages.role, 'assistant'),
        sql`length(trim(coalesce(${chatMessages.content}->>'text', ''))) > 0`,
      ),
    )
    .limit(1);
  return rows.length > 0;
}

export async function listChatSessions(
  db: Db,
  scope: TeamScopeCore,
  filter: {
    pinnedEntityId?: string;
    limit?: number;
    cursor?: string | null;
    includeArchived?: boolean;
  } = {},
): Promise<ChatSessionRow[]> {
  await scope.requireMembership();
  // Chat sessions are private to their creator within a team. Without
  // the createdBy filter, every team member would see every other
  // member's AI conversations in the sidebar and be able to read/write
  // them. `createdBy` is set to `scope.userId` at session creation
  // (see `createChatSession`) — every chat helper below mirrors this
  // (createdBy + teamId) pair.
  const conds = [eq(chatSessions.teamId, scope.teamId), eq(chatSessions.createdBy, scope.userId)];
  if (!filter.includeArchived) conds.push(isNull(chatSessions.archivedAt));
  if (filter.pinnedEntityId && UUID_RE.test(filter.pinnedEntityId)) {
    conds.push(eq(chatSessions.pinnedEntityId, filter.pinnedEntityId));
  }
  const cursorSql = cursorCondition(filter.cursor, chatSessions.updatedAt, chatSessions.id);
  if (cursorSql) conds.push(cursorSql);
  const rows = await db
    .select()
    .from(chatSessions)
    .where(and(...conds))
    .orderBy(desc(chatSessions.updatedAt), desc(chatSessions.id))
    .limit(Math.min(Math.max(filter.limit ?? 50, 1), 200));
  return rows.map((r) => chatSessionRowFromRecord(r));
}

export async function createChatSession(
  db: Db,
  scope: TeamScopeCore,
  input: {
    title?: string | null;
    pinnedEntityId?: string | null;
    surface?: string;
    contextTrail?: ChatContextRef[];
  } = {},
): Promise<ChatSessionRow> {
  await scope.requireMembership();
  const contextTrail = parseChatContextTrail(input.contextTrail);
  const pinnedEntityId = input.pinnedEntityId ?? pinnedObjectIdFromContext(contextTrail) ?? null;
  // If pinnedEntityId is given, verify team membership of that object.
  if (pinnedEntityId) {
    if (!UUID_RE.test(pinnedEntityId)) throw new Error('Invalid pinnedEntityId');
    const ent = await db
      .select({ id: entities.id })
      .from(entities)
      .where(and(eq(entities.id, pinnedEntityId), eq(entities.teamId, scope.teamId)))
      .limit(1);
    if (!ent[0]) throw new Error('Pinned object not in this team');
  }
  const rows = await db
    .insert(chatSessions)
    .values({
      teamId: scope.teamId,
      createdBy: scope.userId,
      surface: input.surface ?? 'web',
      title: input.title ?? null,
      pinnedEntityId,
      contextTrail,
    })
    .returning();
  const r = rows[0];
  if (!r) throw new Error('Failed to create chat session');
  return chatSessionRowFromRecord(r);
}

/**
 * Lightweight existence + team-scope check. Use this instead of
 * `getChatSession` when you only need to validate that a session id is
 * legal for the current team — `getChatSession` also loads every message,
 * which grows unbounded over the life of a conversation and turns into
 * wasted bandwidth on every /api/chat turn.
 */
export async function chatSessionExists(
  db: Db,
  scope: TeamScopeCore,
  sessionId: string,
): Promise<boolean> {
  await scope.requireMembership();
  if (!UUID_RE.test(sessionId)) return false;
  // Archived sessions must not accept new persisted turns. Without this
  // filter, `/api/chat` would happily route appendChatMessages into a
  // session the user has archived from the sidebar — confusing because
  // the chat appears "gone" from the UI but still grows in the DB.
  const rows = await db
    .select({ id: chatSessions.id })
    .from(chatSessions)
    .where(
      and(
        eq(chatSessions.id, sessionId),
        eq(chatSessions.teamId, scope.teamId),
        // See listChatSessions — sessions are per-user within a team.
        eq(chatSessions.createdBy, scope.userId),
        isNull(chatSessions.archivedAt),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

export async function chatSessionTitleStatus(
  db: Db,
  scope: TeamScopeCore,
  sessionId: string,
): Promise<{ exists: boolean; needsTitle: boolean }> {
  await scope.requireMembership();
  if (!UUID_RE.test(sessionId)) return { exists: false, needsTitle: false };
  const rows = await db
    .select({ title: chatSessions.title })
    .from(chatSessions)
    .where(
      and(
        eq(chatSessions.id, sessionId),
        eq(chatSessions.teamId, scope.teamId),
        eq(chatSessions.createdBy, scope.userId),
        isNull(chatSessions.archivedAt),
      ),
    )
    .limit(1);
  const row = rows[0];
  return { exists: Boolean(row), needsTitle: row?.title === null };
}

export async function getChatSession(
  db: Db,
  scope: TeamScopeCore,
  sessionId: string,
): Promise<{ session: ChatSessionRow; messages: ChatMessageRow[] } | null> {
  await scope.requireMembership();
  if (!UUID_RE.test(sessionId)) return null;
  // Archived sessions are also hidden from hydration. The chat page
  // would otherwise render an archived transcript that the route then
  // refuses to write to (chatSessionExists + appendChatMessages both
  // filter archived), so the user sees old messages but every new turn
  // returns session_not_found. Returning null here makes the page
  // resolve activeSessionId to null and behave like a fresh chat.
  const sessionRows = await db
    .select()
    .from(chatSessions)
    .where(
      and(
        eq(chatSessions.id, sessionId),
        eq(chatSessions.teamId, scope.teamId),
        // See listChatSessions — sessions are per-user within a team.
        eq(chatSessions.createdBy, scope.userId),
        isNull(chatSessions.archivedAt),
      ),
    )
    .limit(1);
  const s = sessionRows[0];
  if (!s) return null;
  const msgs = await db
    .select()
    .from(chatMessages)
    .where(and(eq(chatMessages.sessionId, sessionId), eq(chatMessages.teamId, scope.teamId)))
    .orderBy(chatMessages.sequence);
  return {
    session: chatSessionRowFromRecord(s),
    messages: msgs.map((m) => ({
      id: m.id,
      role: m.role,
      authorUserId: m.authorUserId,
      content: m.content,
      createdAt: m.createdAt,
    })),
  };
}

export interface AppendChatMessageInput {
  role: 'user' | 'assistant' | 'tool' | 'system';
  content: unknown;
  authorUserId?: string | null;
}

export async function appendChatMessages(
  db: Db,
  scope: TeamScopeCore,
  sessionId: string,
  messages: AppendChatMessageInput[],
): Promise<void> {
  await scope.requireMembership();
  if (!UUID_RE.test(sessionId)) throw new Error('Invalid sessionId');
  if (messages.length === 0) return;
  await db.transaction(async (tx) => {
    // Reject archived sessions: belt-and-braces with `chatSessionExists`
    // in the route. A session archived between the route's existence
    // check and this append would otherwise grow under the user's nose.
    const sessionRows = await tx
      .select({ id: chatSessions.id })
      .from(chatSessions)
      .where(
        and(
          eq(chatSessions.id, sessionId),
          eq(chatSessions.teamId, scope.teamId),
          // See listChatSessions — sessions are per-user within a team.
          // Without this, /api/chat could write a teammate's message into
          // someone else's transcript.
          eq(chatSessions.createdBy, scope.userId),
          isNull(chatSessions.archivedAt),
        ),
      )
      .limit(1);
    if (!sessionRows[0]) throw new Error('Session not found');
    await tx.insert(chatMessages).values(
      messages.map((m) => ({
        teamId: scope.teamId,
        sessionId,
        role: m.role,
        authorUserId: m.authorUserId ?? null,
        content: m.content as never,
      })),
    );
    await tx
      .update(chatSessions)
      .set({ updatedAt: new Date() })
      .where(eq(chatSessions.id, sessionId));
  });
}

export async function setChatSessionTitle(
  db: Db,
  scope: TeamScopeCore,
  sessionId: string,
  title: string,
  options: { touchUpdatedAt?: boolean } = {},
): Promise<void> {
  await scope.requireMembership();
  if (!UUID_RE.test(sessionId)) return;
  await db
    .update(chatSessions)
    .set(options.touchUpdatedAt === false ? { title } : { title, updatedAt: new Date() })
    .where(
      and(
        eq(chatSessions.id, sessionId),
        eq(chatSessions.teamId, scope.teamId),
        // See listChatSessions — sessions are per-user within a team.
        eq(chatSessions.createdBy, scope.userId),
      ),
    );
}

export async function setUniqueChatSessionTitle(
  db: Db,
  scope: TeamScopeCore,
  sessionId: string,
  title: string,
  options: { touchUpdatedAt?: boolean } = {},
): Promise<void> {
  await scope.requireMembership();
  if (!UUID_RE.test(sessionId)) return;
  await db.transaction(async (tx) => {
    const lockKey = `${scope.teamId}:${scope.userId}:chat-title`;
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`);

    const targetRows = await tx
      .select({ id: chatSessions.id, title: chatSessions.title })
      .from(chatSessions)
      .where(
        and(
          eq(chatSessions.id, sessionId),
          eq(chatSessions.teamId, scope.teamId),
          eq(chatSessions.createdBy, scope.userId),
          isNull(chatSessions.archivedAt),
        ),
      )
      .limit(1);
    const target = targetRows[0];
    if (target?.title !== null) return;

    const existingRows = await tx
      .select({ title: chatSessions.title })
      .from(chatSessions)
      .where(
        and(
          eq(chatSessions.teamId, scope.teamId),
          eq(chatSessions.createdBy, scope.userId),
          ne(chatSessions.id, sessionId),
          isNull(chatSessions.archivedAt),
          isNotNull(chatSessions.title),
        ),
      );
    const uniqueTitle = uniqueChatTitle(
      title,
      existingRows.map((row) => row.title).filter((value): value is string => value !== null),
    );
    await tx
      .update(chatSessions)
      .set(
        options.touchUpdatedAt === false
          ? { title: uniqueTitle }
          : { title: uniqueTitle, updatedAt: new Date() },
      )
      .where(eq(chatSessions.id, sessionId));
  });
}

export async function linkChatSessionToObject(
  db: Db,
  scope: TeamScopeCore,
  sessionId: string,
  entityId: string | null,
): Promise<void> {
  await scope.requireMembership();
  if (!UUID_RE.test(sessionId)) return;
  if (entityId !== null && !UUID_RE.test(entityId)) return;
  // Verify the entity belongs to this team before pinning. The WHERE on
  // chat_sessions only checks the session's team; without this re-select a
  // caller could pin a session to another team's entity UUID, and the
  // session page would render an object id that resolves to nothing (or
  // worse — to that entity, if a future tool walks the pinned id without
  // its own team check). Mirror the guard from `createChatSession`.
  if (entityId !== null) {
    const ent = await db
      .select({ id: entities.id })
      .from(entities)
      .where(and(eq(entities.id, entityId), eq(entities.teamId, scope.teamId)))
      .limit(1);
    if (!ent[0]) throw new Error('Pinned object not in this team');
  }
  await db
    .update(chatSessions)
    .set({ pinnedEntityId: entityId, updatedAt: new Date() })
    .where(
      and(
        eq(chatSessions.id, sessionId),
        eq(chatSessions.teamId, scope.teamId),
        // See listChatSessions — sessions are per-user within a team.
        eq(chatSessions.createdBy, scope.userId),
      ),
    );
}

export async function mergeChatSessionContextTrail(
  db: Db,
  scope: TeamScopeCore,
  sessionId: string,
  incoming: ChatContextRef[],
): Promise<ChatContextRef[]> {
  await scope.requireMembership();
  if (!UUID_RE.test(sessionId)) return [];
  const nextTrail = parseChatContextTrail(incoming);
  if (nextTrail.length === 0) {
    const existing = await db
      .select({ contextTrail: chatSessions.contextTrail })
      .from(chatSessions)
      .where(
        and(
          eq(chatSessions.id, sessionId),
          eq(chatSessions.teamId, scope.teamId),
          eq(chatSessions.createdBy, scope.userId),
          isNull(chatSessions.archivedAt),
        ),
      )
      .limit(1);
    return parseChatContextTrail(existing[0]?.contextTrail);
  }

  const rows = await db
    .select({ contextTrail: chatSessions.contextTrail })
    .from(chatSessions)
    .where(
      and(
        eq(chatSessions.id, sessionId),
        eq(chatSessions.teamId, scope.teamId),
        eq(chatSessions.createdBy, scope.userId),
        isNull(chatSessions.archivedAt),
      ),
    )
    .limit(1);
  if (!rows[0]) return [];
  const existing = parseChatContextTrail(rows[0].contextTrail);
  const merged = mergeChatContextTrail(existing, nextTrail);
  if (chatContextTrailEqual(existing, merged)) return existing;
  await db
    .update(chatSessions)
    .set({ contextTrail: merged })
    .where(
      and(
        eq(chatSessions.id, sessionId),
        eq(chatSessions.teamId, scope.teamId),
        eq(chatSessions.createdBy, scope.userId),
        isNull(chatSessions.archivedAt),
      ),
    );
  return merged;
}

export async function archiveChatSession(
  db: Db,
  scope: TeamScopeCore,
  sessionId: string,
): Promise<void> {
  await scope.requireMembership();
  if (!UUID_RE.test(sessionId)) return;
  await db.transaction(async (tx) => {
    const archived = await tx
      .update(chatSessions)
      .set({ archivedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(chatSessions.id, sessionId),
          eq(chatSessions.teamId, scope.teamId),
          // See listChatSessions — sessions are per-user within a team.
          eq(chatSessions.createdBy, scope.userId),
        ),
      )
      .returning({ id: chatSessions.id });
    if (!archived[0]) return;
    await resetSurfaceSessionByIdInTransaction(tx, {
      sessionId,
      teamId: scope.teamId,
      userId: scope.userId,
    });
  });
}
