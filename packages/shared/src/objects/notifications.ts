import { notifications, type Db } from '@timeline/db';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';

import { UUID_RE } from '#src/identifiers.js';
import type { TeamScopeCore } from '#src/team-scope-core.js';

const NOTIFICATION_QUERY_LIMIT_MAX = 50_000;

export interface NotificationRow {
  id: string;
  kind:
    | 'object_changed'
    | 'task_due'
    | 'board_item_due'
    | 'task_overdue'
    | 'follow_up_overdue'
    | 'mention'
    | 'agent_suggestion'
    | 'connection_attention'
    | 'calendar_reminder';
  entityId: string | null;
  objectChangeId: string | null;
  agentSuggestionId: string | null;
  summary: string;
  payload: Record<string, unknown>;
  createdAt: Date;
  readAt: Date | null;
}

export async function listNotifications(
  db: Db,
  scope: TeamScopeCore,
  filter: {
    unreadOnly?: boolean;
    limit?: number;
    offset?: number;
  } = {},
): Promise<NotificationRow[]> {
  await scope.requireMembership();
  const conds = [eq(notifications.teamId, scope.teamId), eq(notifications.userId, scope.userId)];
  if (filter.unreadOnly) conds.push(isNull(notifications.readAt));
  const limit = Math.min(Math.max(filter.limit ?? 100, 1), NOTIFICATION_QUERY_LIMIT_MAX);
  const offset = Math.max(filter.offset ?? 0, 0);
  const rows = await db
    .select()
    .from(notifications)
    .where(and(...conds))
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(limit)
    .offset(offset);
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    entityId: r.entityId,
    objectChangeId: r.objectChangeId,
    agentSuggestionId: r.agentSuggestionId,
    summary: r.summary,
    payload: (r.payload ?? {}) as Record<string, unknown>,
    createdAt: r.createdAt,
    readAt: r.readAt,
  }));
}

export async function notificationCount(
  db: Db,
  scope: TeamScopeCore,
  filter: { unreadOnly?: boolean } = {},
): Promise<number> {
  await scope.requireMembership();
  const conds = [eq(notifications.teamId, scope.teamId), eq(notifications.userId, scope.userId)];
  if (filter.unreadOnly) conds.push(isNull(notifications.readAt));
  const rows = await db
    .select({ c: sql<number>`COUNT(*)::int` })
    .from(notifications)
    .where(and(...conds));
  return rows[0]?.c ?? 0;
}

export async function unreadNotificationCount(db: Db, scope: TeamScopeCore): Promise<number> {
  await scope.requireMembership();
  const rows = await db
    .select({ c: sql<number>`COUNT(*)::int` })
    .from(notifications)
    .where(
      and(
        eq(notifications.teamId, scope.teamId),
        eq(notifications.userId, scope.userId),
        isNull(notifications.readAt),
      ),
    );
  return rows[0]?.c ?? 0;
}

export async function markNotificationRead(
  db: Db,
  scope: TeamScopeCore,
  notificationId: string,
): Promise<boolean> {
  await scope.requireMembership();
  if (!UUID_RE.test(notificationId)) return false;
  const result = await db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(
      and(
        eq(notifications.id, notificationId),
        eq(notifications.teamId, scope.teamId),
        eq(notifications.userId, scope.userId),
        isNull(notifications.readAt),
      ),
    )
    .returning({ id: notifications.id });
  return result.length > 0;
}

export async function markAllNotificationsRead(db: Db, scope: TeamScopeCore): Promise<number> {
  await scope.requireMembership();
  const result = await db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(
      and(
        eq(notifications.teamId, scope.teamId),
        eq(notifications.userId, scope.userId),
        isNull(notifications.readAt),
      ),
    )
    .returning({ id: notifications.id });
  return result.length;
}
