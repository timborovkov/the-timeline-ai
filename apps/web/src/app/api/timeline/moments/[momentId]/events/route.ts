import { users } from '@timeline/db';
import { UUID_RE } from '@timeline/shared/identifiers';
import { withTeam } from '@timeline/shared/team-scope';
import { inArray } from 'drizzle-orm';

import { resolveActiveTeam } from '@/lib/active-team';
import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { signTimelineAudioUrls } from '@/lib/timeline-audio';
import { listTimelineCapturedFilesByEventId } from '@/lib/timeline-captured-files';
import { serializeTimelineEvent } from '@/lib/timeline-page';
import type { TimelineMomentEventsPayload } from '@/lib/timeline-types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** An expanded row shows at most this many of a moment's newest events. */
const MOMENT_EVENT_LIMIT = 200;

interface Props {
  params: Promise<{ momentId: string }>;
}

export async function GET(_req: Request, { params }: Props): Promise<Response> {
  const session = await auth();
  if (!session?.user) return Response.json({ error: 'unauthenticated' }, { status: 401 });
  const { active } = await resolveActiveTeam(session.user.id);
  if (!active) return Response.json({ error: 'no_active_team' }, { status: 400 });

  const { momentId } = await params;
  if (!UUID_RE.test(momentId)) return Response.json({ error: 'not_found' }, { status: 404 });

  const scope = withTeam(db, active.teamId, session.user.id);
  await scope.requireMembership();
  const moment = await scope.timeline.getMoment(momentId);
  // A moment outside the viewer's audience reads as missing, never as forbidden.
  if (!moment) return Response.json({ error: 'not_found' }, { status: 404 });
  const rows = await scope.timeline.listMomentEvents(momentId, { limit: MOMENT_EVENT_LIMIT });
  if (!rows) return Response.json({ error: 'not_found' }, { status: 404 });

  const items = rows.map((row) =>
    serializeTimelineEvent({
      id: row.id,
      teamId: row.teamId,
      authorUserId: row.authorUserId,
      source: row.source,
      contentText: row.contentText,
      contentAudioUrl: row.contentAudioUrl,
      occurredAt: row.occurredAt,
      createdAt: row.createdAt,
      visibility: row.visibility,
      visibilityUserIds: row.visibilityUserIds,
      visibilityOwnerUserId: row.visibilityOwnerUserId,
      sourceMetadata: row.sourceMetadata,
    }),
  );
  const eventIds = items.map((item) => item.id);
  const authorIds = [
    ...new Set(items.map((item) => item.authorUserId).filter((id): id is string => id !== null)),
  ];
  const [authorRows, impactItems, artifactClusters, capturedFiles, audioUrls] = await Promise.all([
    authorIds.length > 0
      ? db
          .select({ id: users.id, name: users.name, email: users.email })
          .from(users)
          .where(inArray(users.id, authorIds))
      : Promise.resolve([]),
    scope.timeline.listImpactItems(eventIds),
    scope.timeline.listArtifactClusters(eventIds),
    listTimelineCapturedFilesByEventId(scope, eventIds),
    signTimelineAudioUrls(items),
  ]);

  const payload: TimelineMomentEventsPayload = {
    momentId,
    items,
    truncated: moment.eventCount > items.length,
    authors: Object.fromEntries(authorRows.map((row) => [row.id, row])),
    audioUrls,
    impactItems,
    artifactClusters,
    capturedFiles,
  };
  // Signed audio URLs expire; the browser must not reuse this response.
  return Response.json(payload, { headers: { 'Cache-Control': 'private, no-store' } });
}
