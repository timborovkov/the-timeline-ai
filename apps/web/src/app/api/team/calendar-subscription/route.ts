import { teamCalendarSubscriptions } from '@timeline/db';
import { mintCalendarSubscriptionToken } from '@timeline/shared/calendar';
import { childLogger } from '@timeline/shared/logger';
import { and, eq } from 'drizzle-orm';
import { NextResponse } from 'next/server';

import { withRouteScope } from '@/lib/route-scope';
import { db } from '@/lib/db';
import { reportCaughtError } from '@/lib/sentry-report';
import { appUrl } from '@/lib/site-url';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const log = childLogger('web:calendar-subscription');

function feedUrl(token: string): string {
  return appUrl(`/api/calendar/feed/${token}.ics`).toString();
}

export async function GET(): Promise<Response> {
  const got = await withRouteScope({ role: 'member' });
  if (got instanceof Response) return got;

  const rows = await db
    .select({
      tokenPrefix: teamCalendarSubscriptions.tokenPrefix,
      lastUsedAt: teamCalendarSubscriptions.lastUsedAt,
      createdAt: teamCalendarSubscriptions.createdAt,
      updatedAt: teamCalendarSubscriptions.updatedAt,
    })
    .from(teamCalendarSubscriptions)
    .where(
      and(
        eq(teamCalendarSubscriptions.teamId, got.teamId),
        eq(teamCalendarSubscriptions.userId, got.userId),
      ),
    )
    .limit(1);

  const row = rows[0];
  return NextResponse.json({
    subscription: row
      ? {
          prefix: row.tokenPrefix,
          lastUsedAt: row.lastUsedAt,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
        }
      : null,
  });
}

export async function POST(_req: Request): Promise<Response> {
  const got = await withRouteScope({ role: 'member' });
  if (got instanceof Response) return got;

  const minted = mintCalendarSubscriptionToken();
  const now = new Date();
  try {
    const url = feedUrl(minted.plaintext);
    const [row] = await db
      .insert(teamCalendarSubscriptions)
      .values({
        teamId: got.teamId,
        userId: got.userId,
        tokenHash: minted.hash,
        tokenPrefix: minted.prefix,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [teamCalendarSubscriptions.teamId, teamCalendarSubscriptions.userId],
        set: {
          tokenHash: minted.hash,
          tokenPrefix: minted.prefix,
          lastUsedAt: null,
          updatedAt: now,
        },
      })
      .returning();

    if (!row) throw new Error('calendar_subscription_upsert_failed');
    return NextResponse.json({
      subscription: {
        prefix: row.tokenPrefix,
        lastUsedAt: row.lastUsedAt,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      },
      url,
    });
  } catch (err) {
    log.error(
      { err, teamId: got.teamId, userId: got.userId },
      'calendar subscription upsert failed',
    );
    reportCaughtError(err, { surface: 'api', operation: 'calendar_subscription_upsert' });
    return NextResponse.json({ error: 'create_failed' }, { status: 500 });
  }
}

export async function DELETE(): Promise<Response> {
  const got = await withRouteScope({ role: 'member' });
  if (got instanceof Response) return got;

  await db
    .delete(teamCalendarSubscriptions)
    .where(
      and(
        eq(teamCalendarSubscriptions.teamId, got.teamId),
        eq(teamCalendarSubscriptions.userId, got.userId),
      ),
    );

  return NextResponse.json({ ok: true });
}
