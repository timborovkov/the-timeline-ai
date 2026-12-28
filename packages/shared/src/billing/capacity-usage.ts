import {
  billingUsageReservations,
  documentChunks,
  documents,
  meetings,
  teamInvites,
  teamMembers,
  type Db,
} from '@timeline/db';
import { and, eq, gte, inArray, isNull, sql } from 'drizzle-orm';

import {
  CAPACITY_BY_PLAN,
  PLAN_CATALOG,
  storageGbFromBytes,
  type BillingPlanId,
} from '#src/billing/catalog.js';
import { FULL_MEMBER_ROLES } from '#src/billing/membership.js';
import { askTurnCountsTowardAllowance } from '#src/billing/reservations.js';
import type { PlanCapacityUsageRow } from '#src/billing/status.js';
import { sumTeamStoredBytes } from '#src/billing/stored-bytes.js';

function utcMonthStart(date = new Date()): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

function countOrZero(row: { n?: number } | undefined): number {
  return row?.n ?? 0;
}

/**
 * Live used/limit for stock the product actually gates. Does not invent Polar
 * meters, and omits catalog fields that stay on Redis burst buckets (webhook /
 * search) or billed native meters (inbound email, accepted sources, Recall minutes).
 */
export async function getTeamCapacityUsage(input: {
  db: Db;
  teamId: string;
  planId: BillingPlanId;
}): Promise<PlanCapacityUsageRow[]> {
  const cap = CAPACITY_BY_PLAN[input.planId];
  const maxMembers = PLAN_CATALOG[input.planId].maxActiveMembers;
  const periodStart = utcMonthStart();
  const [documentRow, storedBytes, chunkRow, memberRow, inviteRow, recallRow, turnRow] =
    await Promise.all([
      input.db
        .select({ n: sql<number>`count(*)::int` })
        .from(documents)
        .where(and(eq(documents.teamId, input.teamId), isNull(documents.deletedAt)))
        .then((rows) => rows[0]),
      sumTeamStoredBytes(input.db, input.teamId),
      input.db
        .select({ n: sql<number>`count(*)::int` })
        .from(documentChunks)
        .innerJoin(documents, eq(documents.id, documentChunks.documentId))
        .where(and(eq(documentChunks.teamId, input.teamId), isNull(documents.deletedAt)))
        .then((rows) => rows[0]),
      input.db
        .select({ n: sql<number>`count(*)::int` })
        .from(teamMembers)
        .where(
          and(
            eq(teamMembers.teamId, input.teamId),
            isNull(teamMembers.removedAt),
            inArray(teamMembers.role, FULL_MEMBER_ROLES),
          ),
        )
        .then((rows) => rows[0]),
      input.db
        .select({ n: sql<number>`count(*)::int` })
        .from(teamInvites)
        .where(
          and(
            eq(teamInvites.teamId, input.teamId),
            inArray(teamInvites.role, FULL_MEMBER_ROLES),
            isNull(teamInvites.acceptedAt),
            isNull(teamInvites.revokedAt),
            sql`${teamInvites.expiresAt} > now()`,
          ),
        )
        .then((rows) => rows[0]),
      input.db
        .select({ n: sql<number>`count(*)::int` })
        .from(meetings)
        .where(
          and(eq(meetings.teamId, input.teamId), inArray(meetings.status, ['joining', 'active'])),
        )
        .then((rows) => rows[0]),
      input.db
        .select({ n: sql<number>`count(*)::int` })
        .from(billingUsageReservations)
        .where(
          and(
            eq(billingUsageReservations.teamId, input.teamId),
            askTurnCountsTowardAllowance(),
            gte(billingUsageReservations.createdAt, periodStart),
          ),
        )
        .then((rows) => rows[0]),
    ]);

  const storageGbUsed = storageGbFromBytes(storedBytes);
  const memberSeatsUsed = countOrZero(memberRow) + countOrZero(inviteRow);

  return [
    {
      kind: 'agent_turns',
      label: 'Ask turns',
      used: countOrZero(turnRow),
      limit: cap.agentTurnsPerMonth,
    },
    {
      kind: 'concurrent_recall_bots',
      label: 'Concurrent meeting notetakers',
      used: countOrZero(recallRow),
      limit: cap.concurrentRecallBots,
    },
    {
      kind: 'documents',
      label: 'Documents',
      used: countOrZero(documentRow),
      limit: cap.documents,
    },
    {
      kind: 'storage_gb',
      label: 'Storage',
      used: storageGbUsed,
      limit: cap.storageGb,
    },
    {
      kind: 'indexed_chunks',
      label: 'Indexed chunks',
      used: countOrZero(chunkRow),
      limit: cap.indexedChunks,
    },
    {
      kind: 'active_members',
      label: 'Active members',
      used: memberSeatsUsed,
      limit: maxMembers,
    },
  ];
}
