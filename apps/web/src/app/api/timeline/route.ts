import { users } from '@timeline/db';
import { cacheKey, cachedJson } from '@timeline/shared/cache';
import { UUID_RE } from '@timeline/shared/identifiers';
import { withTeam } from '@timeline/shared/team-scope';
import { inArray } from 'drizzle-orm';

import { resolveActiveTeam } from '@/lib/active-team';
import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { signTimelineAudioUrls } from '@/lib/timeline-audio';
import { listTimelineCapturedFilesByEventId } from '@/lib/timeline-captured-files';
import {
  parseTimelineImpacts,
  parseTimelineOrigins,
  parseTimelineSources,
  resolveTimelineDateWindow,
  timelineOriginValue,
  timelineSourceValues,
} from '@/lib/timeline-controls';
import { collectTimelineMomentHeaderPage } from '@/lib/timeline-moment-header-page';
import { collectTimelinePage, serializeTimelineEvent } from '@/lib/timeline-page';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function parseTimelineMode(input: string | null): 'moments' | 'events' {
  return input === 'events' ? 'events' : 'moments';
}

function parseMomentId(input: string | null): string | null {
  if (!input || input.length > 500) return null;
  return input.startsWith('moment:') ? input : null;
}

function parseUuids(input: string | null): string[] {
  if (!input) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of input.split(',')) {
    const part = raw.trim();
    if (UUID_RE.test(part) && !seen.has(part)) {
      seen.add(part);
      out.push(part);
    }
  }
  return out;
}

export async function GET(req: Request): Promise<Response> {
  const session = await auth();
  if (!session?.user) return Response.json({ error: 'unauthenticated' }, { status: 401 });
  const { active } = await resolveActiveTeam(session.user.id);
  if (!active) return Response.json({ error: 'no_active_team' }, { status: 400 });

  const url = new URL(req.url);
  const authorUserIds = parseUuids(url.searchParams.get('author'));
  const authorUserId = authorUserIds.length > 0 ? authorUserIds : undefined;
  const cursor = url.searchParams.get('cursor');
  const source = parseTimelineSources(url.searchParams.get('source') ?? undefined);
  const sourceValue = source.join(',');
  const origins = parseTimelineOrigins(url.searchParams.get('origin') ?? undefined);
  const originValue = origins.map(timelineOriginValue).join(',');
  const sourceValues = origins.length > 0 ? undefined : timelineSourceValues(source);
  const impact = parseTimelineImpacts(url.searchParams.get('impact') ?? undefined);
  const impactValue = impact.join(',');
  const event = url.searchParams.get('event');
  const focusEventId = event && UUID_RE.test(event) ? event : null;
  const focusMomentId = parseMomentId(url.searchParams.get('moment'));
  const mode = parseTimelineMode(url.searchParams.get('mode'));
  const includeMomentDiagnostics =
    url.searchParams.get('debug') === 'moment_diagnostics' ||
    url.searchParams.get('diagnostics') === 'moments';

  const scope = withTeam(db, active.teamId, session.user.id);
  await scope.requireMembership();
  const settings = await scope.calendar.getCalendarSettings();
  const timezone = settings.defaultTimezone;
  const dateWindow = resolveTimelineDateWindow(
    { from: url.searchParams.get('from'), to: url.searchParams.get('to') },
    timezone,
  );
  const from = dateWindow.from;
  const to = dateWindow.to;

  const key = cacheKey([
    'timeline-page.v2',
    active.teamId,
    session.user.id,
    authorUserIds.join(','),
    from?.toISOString(),
    dateWindow.effectiveToInput ? to.toISOString() : 'through-now',
    sourceValue,
    originValue,
    impactValue,
    focusEventId,
    focusMomentId,
    mode,
    timezone,
    cursor,
    includeMomentDiagnostics,
  ]);
  if (mode === 'moments') {
    // Not cached: headers are stored rows, and a cached page would keep
    // serving a header after its evidence was withdrawn.
    const page = await (async () => {
      const result = await collectTimelineMomentHeaderPage({
        cursor,
        impact,
        focusEventId,
        focusMomentId,
        timezone,
        fetchMoments: ({ cursor: pageCursor, limit }) =>
          scope.timeline.listMomentsPage({
            authorUserId,
            from,
            to,
            source: sourceValues,
            origins,
            cursor: pageCursor ?? undefined,
            limit,
          }),
        fetchMomentEventIds: (momentIds) => scope.timeline.listMomentEventIds(momentIds),
        hydrateImpact: (eventIds) => scope.timeline.listImpactItems(eventIds),
        fetchMomentByPublicId: async (publicId) =>
          (await scope.timeline.getMomentsByPublicIds([publicId]))[0] ?? null,
        fetchMomentForEvent: (eventId) => scope.timeline.getMomentForEvent(eventId),
      });
      const pinState: Record<string, boolean> =
        result.headers.length > 0
          ? await scope.pins.isPinnedMany(
              result.headers.map((header) => ({
                kind: 'timeline_moment' as const,
                key: header.id,
              })),
            )
          : {};
      return {
        version: 'timeline_moments_page.v1' as const,
        groupingVersion: 'timeline_grouping.v1' as const,
        mode,
        headers: result.headers,
        focusedMomentId: result.focusedMomentId,
        pinnedMomentIds: result.headers.flatMap((header) =>
          pinState[`timeline_moment:${header.id}`] ? [header.id] : [],
        ),
        items: [],
        nextCursor: result.nextCursor,
        authors: {},
        audioUrls: {},
        impactItems: {},
        artifactClusters: {},
        capturedFiles: {},
      };
    })();
    return Response.json(page);
  }

  const page = await cachedJson(key, 30, async () => {
    const result = await collectTimelinePage({
      cursor,
      impact,
      focusEventId,
      timezone,
      includeProviderMetadataDiagnostics: includeMomentDiagnostics,
      fetchPage: async ({ cursor: pageCursor, limit }) => {
        const eventsPage = await scope.timeline.listEventsPage({
          authorUserId,
          from,
          to,
          source: sourceValues,
          origins,
          cursor: pageCursor ?? undefined,
          limit,
        });
        return {
          items: eventsPage.items.map(serializeTimelineEvent),
          nextCursor: eventsPage.nextCursor,
        };
      },
      fetchEventsByIds: async (eventIds) =>
        (await scope.timeline.getEventsByIds(eventIds)).map(serializeTimelineEvent),
      hydrateImpact: (eventIds) => scope.timeline.listImpactItems(eventIds),
    });
    const authorIds = Array.from(
      new Set(result.items.map((e) => e.authorUserId).filter((v): v is string => v !== null)),
    );
    const authorRows =
      authorIds.length > 0
        ? await db
            .select({ id: users.id, name: users.name, email: users.email })
            .from(users)
            .where(inArray(users.id, authorIds))
        : [];
    const eventIds = result.items.map((eventItem) => eventItem.id);
    const [artifactClusters, capturedFiles] = await Promise.all([
      scope.timeline.listArtifactClusters(eventIds),
      listTimelineCapturedFilesByEventId(scope, eventIds),
    ]);
    return {
      version: 'timeline_moments_page.v1' as const,
      groupingVersion: 'timeline_grouping.v1' as const,
      mode,
      ...(includeMomentDiagnostics ? { diagnostics: result.diagnostics } : {}),
      items: result.items,
      nextCursor: result.nextCursor,
      authors: Object.fromEntries(authorRows.map((row) => [row.id, row])),
      impactItems: result.impactItems,
      artifactClusters,
      capturedFiles,
    };
  });

  return Response.json({
    ...page,
    audioUrls: await signTimelineAudioUrls(page.items),
  });
}
