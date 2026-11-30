import { timingSafeEqual } from 'node:crypto';

import { googleCalendarImports } from '@timeline/db';
import { calendarNotification } from '@timeline/shared/calendar';
import { getGoogleCalendarQueue } from '@timeline/shared/queue';
import { withTeam } from '@timeline/shared/team-scope';
import { eq } from 'drizzle-orm';

import { db } from '@/lib/db';

export const runtime = 'nodejs';

export async function POST(request: Request): Promise<Response> {
  const notification = calendarNotification(request.headers);
  if (!notification) return new Response(null, { status: 400 });
  try {
    // Google echoes our random channel token instead of signing notifications.
    // This lookup authenticates routing; scoped admission rechecks the current actor.
    const [owner] = await db
      .select({
        teamId: googleCalendarImports.teamId,
        userId: googleCalendarImports.userId,
        tokenHash: googleCalendarImports.watchTokenHash,
      })
      .from(googleCalendarImports)
      .where(eq(googleCalendarImports.watchChannelId, notification.channelId));
    if (
      owner?.tokenHash?.length !== notification.tokenHash.length ||
      !timingSafeEqual(Buffer.from(owner.tokenHash), Buffer.from(notification.tokenHash))
    )
      return new Response(null, { status: 204 });
    const accepted = await withTeam(db, owner.teamId, owner.userId).calendar.google.notify(
      notification,
    );
    if (accepted) {
      // The committed due marker survives Redis failure and is swept by maintenance.
      await getGoogleCalendarQueue()
        .add('notification', {})
        .catch(() => undefined);
    }
    return new Response(null, { status: 204 });
  } catch {
    return new Response(null, { status: 503 });
  }
}
