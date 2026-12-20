import {
  type Db,
  integrationSelections,
  integrationSyncState,
  integrations,
  rawEvents,
  slackConversationBindings,
  slackWorkspaces,
  telegramChatBindings,
  timelineMomentEvents,
  timelineMomentRefreshQueue,
  timelineMoments,
  timelineSourceFacetGenerations,
} from '@timeline/db';
import { and, count, desc, eq, gte, inArray, lt, notInArray, or, sql, type SQL } from 'drizzle-orm';

import { cachedJson, cacheKey } from '#src/cache.js';
import { calendarCreatorRawEventAccess } from '#src/calendar/visibility.js';
import { childLogger } from '#src/logger.js';
import { decodeCursor, encodeCursor, pageWindow } from '#src/pagination.js';
import { likePattern } from '#src/sql-like.js';
import type {
  EventListFilters,
  ListIntegrationSearchEventIdsInput,
  IntegrationSearchEventIds,
  PaginatedResult,
  TimelineOriginFilter,
  TimelineSourceFacet,
} from '#src/timeline/types.js';
import type { TimelineMomentHeaderRow } from '#src/timeline-moments/header.js';
import { timelineEventMatchesGroup } from '#src/timeline-moments/index.js';
import type { TimelineMomentLookupPlan } from '#src/timeline-moments/index.js';
import {
  materializeTeamTimelineMoments,
  RESET_MARKER_GENERATION,
} from '#src/timeline-moments/materialize.js';
import { resolveMomentPublicIds } from '#src/timeline-moments/public-ids.js';
import {
  rawEventIsActive,
  rawEventVisibleToUser,
  visibilityEnvelopeVisibleToUser,
} from '#src/visibility.js';
import { obsoleteWebsiteEventIds } from '#src/websites/retrieval.js';

const RECENT_SOURCE_FACET_EVENT_LIMIT = 2_000;
/** A read drains at most this much queued work before serving the projection. */
const READ_DRAIN_BATCHES = 4;
const READ_DRAIN_BATCH_SIZE = 500;
const READ_DRAIN_WAIT_MS = 1_000;
const log = childLogger('timeline-moments');

export interface TimelineMomentListFilters extends EventListFilters {
  /** Restrict to moments containing one of these events. */
  rawEventIds?: string[];
}

export interface TimelineMomentHeaderPage {
  items: TimelineMomentHeaderRow[];
  nextCursor: string | null;
}
const SOURCE_FACET_CACHE_TTL_SECONDS = 60;

type DbTx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * Drop every viewer's cached source facets after an audience change. Call it
 * inside the transaction that changes the audience: the generation commits
 * with the change, so no cache failure can leave a stale facet behind.
 */
export async function invalidateTimelineSourceFacets(tx: Db | DbTx, teamId: string): Promise<void> {
  await tx
    .insert(timelineSourceFacetGenerations)
    .values({ teamId, generation: 1 })
    .onConflictDoUpdate({
      target: timelineSourceFacetGenerations.teamId,
      set: { generation: sql`${timelineSourceFacetGenerations.generation} + 1` },
    });
}

interface TimelineReadScopeDeps {
  db: Db;
  teamId: string;
  userId: string;
  ensureMember: () => Promise<unknown>;
  senderFilterCondition: (
    filters: Pick<EventListFilters, 'personObjectId' | 'senderHandle' | 'senderSource'>,
  ) => Promise<SQL | null | undefined>;
}

export function createTimelineReadScope({
  db,
  teamId,
  userId,
  ensureMember,
  senderFilterCondition,
}: TimelineReadScopeDeps) {
  const visibilityFilter = rawEventVisibleToUser(userId);
  const activeRawEventFilter = rawEventIsActive();
  const calendarCreatorFilter = calendarCreatorRawEventAccess(teamId, userId);

  // Row-value comparison seeks `raw_events_team_occurred_id_idx` directly;
  // matches the `(occurred_at DESC, id DESC)` page order.
  function rawEventKeysetBefore(cursor: { at: string; id: string }): SQL {
    return sql`(${rawEvents.occurredAt}, ${rawEvents.id}) < (${new Date(cursor.at).toISOString()}::timestamptz, ${cursor.id}::uuid)`;
  }

  async function getEventsByIdsImpl(ids: string[]) {
    if (ids.length === 0) return [];
    await ensureMember();
    return db
      .select()
      .from(rawEvents)
      .where(
        and(
          inArray(rawEvents.id, ids),
          eq(rawEvents.teamId, teamId),
          or(visibilityFilter, calendarCreatorFilter),
          activeRawEventFilter,
        ),
      );
  }

  async function listIntegrationSearchEventIdsImpl(
    input: ListIntegrationSearchEventIdsInput,
  ): Promise<IntegrationSearchEventIds> {
    await ensureMember();
    const mondaySelectionConditions = [
      input.mondayBoardIds && input.mondayBoardIds.length > 0
        ? inArray(
            sql<string>`COALESCE(${rawEvents.sourceMetadata} ->> 'monday_parent_board_id', ${rawEvents.sourceMetadata} ->> 'monday_board_id')`,
            input.mondayBoardIds,
          )
        : undefined,
      input.mondayDocIds && input.mondayDocIds.length > 0
        ? inArray(sql<string>`${rawEvents.sourceMetadata} ->> 'monday_doc_id'`, input.mondayDocIds)
        : undefined,
    ].filter((condition): condition is NonNullable<typeof condition> => Boolean(condition));
    const mondaySelectionCondition =
      mondaySelectionConditions.length > 0 ? or(...mondaySelectionConditions) : undefined;
    const conditions = [
      eq(rawEvents.teamId, teamId),
      visibilityFilter,
      activeRawEventFilter,
      eq(rawEvents.source, 'integration'),
    ];
    if (input.provider === 'monday') {
      if (!mondaySelectionCondition) return { eventIds: [], truncated: false };
      conditions.push(
        sql`${rawEvents.sourceMetadata} ->> 'provider' = 'monday'`,
        mondaySelectionCondition,
      );
    } else if (input.provider) {
      conditions.push(sql`${rawEvents.sourceMetadata} ->> 'provider' = ${input.provider}`);
    } else if (mondaySelectionCondition) {
      conditions.push(
        sql`(${rawEvents.sourceMetadata} ->> 'provider' IS DISTINCT FROM 'monday' OR (${rawEvents.sourceMetadata} ->> 'provider' = 'monday' AND ${mondaySelectionCondition}))`,
      );
    } else {
      conditions.push(sql`${rawEvents.sourceMetadata} ->> 'provider' IS DISTINCT FROM 'monday'`);
    }

    const rows = await db
      .select({ id: rawEvents.id })
      .from(rawEvents)
      .where(and(...conditions))
      .orderBy(desc(rawEvents.occurredAt), desc(rawEvents.id))
      .limit(input.limit + 1);
    return {
      eventIds: rows.slice(0, input.limit).map((row) => row.id),
      truncated: rows.length > input.limit,
    };
  }

  async function listEventsPage(
    filters: EventListFilters = {},
  ): Promise<PaginatedResult<typeof rawEvents.$inferSelect>> {
    const limit = Math.min(Math.max(filters.limit ?? 30, 1), 100);
    const rows = await listEvents({ ...filters, limit: limit + 1 });
    return pageWindow(rows, limit, (row) => ({
      at: row.occurredAt.toISOString(),
      id: row.id,
    }));
  }

  async function listAllEventsInWindow(filters: {
    from: Date;
    to: Date;
    limit?: number;
  }): Promise<(typeof rawEvents.$inferSelect)[]> {
    const all: (typeof rawEvents.$inferSelect)[] = [];
    let cursor: string | null = null;
    do {
      const rows = await listEventsArrivedInWindow({
        from: filters.from,
        to: filters.to,
        limit: 101,
        ...(cursor ? { cursor } : {}),
      });
      const page = rows.slice(0, 100);
      all.push(...page);
      const last = page.at(-1);
      cursor =
        rows.length > 100 && last
          ? encodeCursor({ at: last.occurredAt.toISOString(), id: last.id })
          : null;
    } while (cursor && (filters.limit === undefined || all.length < filters.limit));
    return filters.limit === undefined ? all : all.slice(0, filters.limit);
  }

  async function getEvent(id: string) {
    await ensureMember();
    const rows = await db
      .select()
      .from(rawEvents)
      .where(
        and(
          eq(rawEvents.id, id),
          eq(rawEvents.teamId, teamId),
          visibilityFilter,
          activeRawEventFilter,
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  /** Event-level filters shared by the event list and the moment list. */
  async function eventFilterConditions(filters: EventListFilters): Promise<(SQL | undefined)[]> {
    const conditions: (SQL | undefined)[] = [];
    const authorUserId = filters.authorUserId;
    if (Array.isArray(authorUserId) && authorUserId.length > 0) {
      conditions.push(inArray(rawEvents.authorUserId, authorUserId));
    } else if (typeof authorUserId === 'string') {
      conditions.push(eq(rawEvents.authorUserId, authorUserId));
    }
    const senderCondition = await senderFilterCondition(filters);
    if (senderCondition) conditions.push(senderCondition);
    if (filters.from) conditions.push(gte(rawEvents.occurredAt, filters.from));
    if (filters.to) conditions.push(lt(rawEvents.occurredAt, filters.to));
    if (filters.capturedFrom) conditions.push(gte(rawEvents.createdAt, filters.capturedFrom));
    if (filters.capturedBefore) conditions.push(lt(rawEvents.createdAt, filters.capturedBefore));
    if (Array.isArray(filters.source) && filters.source.length > 0) {
      conditions.push(
        inArray(rawEvents.source, filters.source as (typeof rawEvents.source.enumValues)[number][]),
      );
    } else if (filters.source) {
      conditions.push(
        eq(rawEvents.source, filters.source as (typeof rawEvents.source.enumValues)[number]),
      );
    }
    if (filters.externalObjectId) {
      conditions.push(
        sql`${rawEvents.sourceMetadata} ->> 'external_object_id' = ${filters.externalObjectId}`,
      );
    }
    if (filters.keyword !== undefined && !filters.from && !filters.to) {
      const obsolete = await obsoleteWebsiteEventIds(db, teamId);
      if (obsolete.length > 0) conditions.push(notInArray(rawEvents.id, obsolete));
    }
    const keyword = filters.keyword?.trim().toLowerCase();
    if (keyword) {
      const needle = likePattern(keyword);
      conditions.push(sql`(
        lower(concat_ws(' ', ${rawEvents.contentText}, ${rawEvents.sourceMetadata} ->> 'title',
          ${rawEvents.sourceMetadata} ->> 'subject')) LIKE ${needle} ESCAPE '\\'
        OR ${rawEvents.id}::text = ${keyword}
        OR ${keyword} IN (
          lower(${rawEvents.sourceMetadata} ->> 'external_object_id'),
          lower(${rawEvents.sourceMetadata} ->> 'external_event_id'),
          lower(${rawEvents.sourceMetadata} ->> 'message_id'),
          lower(${rawEvents.sourceMetadata} ->> 'identifier')
        )
      )`);
    }
    const originCondition = timelineOriginFilterCondition(filters.origins);
    if (originCondition) conditions.push(originCondition);
    return conditions;
  }

  async function listEvents(
    filters: EventListFilters = {},
  ): Promise<(typeof rawEvents.$inferSelect)[]> {
    await ensureMember();
    const conditions = [
      eq(rawEvents.teamId, teamId),
      visibilityFilter,
      activeRawEventFilter,
      ...(await eventFilterConditions(filters)),
    ];
    const cursor = decodeCursor(filters.cursor);
    if (filters.cursor && !cursor) throw new Error('Invalid cursor');
    if (cursor) conditions.push(rawEventKeysetBefore(cursor));
    return db
      .select()
      .from(rawEvents)
      .where(and(...conditions))
      .orderBy(desc(rawEvents.occurredAt), desc(rawEvents.id))
      .limit(filters.limit ?? 200);
  }

  async function listEventsArrivedInWindow(filters: {
    from: Date;
    to: Date;
    limit: number;
    cursor?: string | null;
  }): Promise<(typeof rawEvents.$inferSelect)[]> {
    await ensureMember();
    const conditions = [
      eq(rawEvents.teamId, teamId),
      visibilityFilter,
      activeRawEventFilter,
      or(
        and(gte(rawEvents.occurredAt, filters.from), lt(rawEvents.occurredAt, filters.to)),
        and(gte(rawEvents.createdAt, filters.from), lt(rawEvents.createdAt, filters.to)),
      ),
    ];
    const cursor = decodeCursor(filters.cursor);
    if (filters.cursor && !cursor) throw new Error('Invalid cursor');
    if (cursor) conditions.push(rawEventKeysetBefore(cursor));
    return db
      .select()
      .from(rawEvents)
      .where(and(...conditions))
      .orderBy(desc(rawEvents.occurredAt), desc(rawEvents.id))
      .limit(filters.limit);
  }

  function timelineOriginFilterCondition(origins: TimelineOriginFilter[] | undefined) {
    if (!origins?.length) return undefined;
    const predicates = origins.map((origin) => {
      switch (origin.kind) {
        case 'provider':
          return and(
            eq(rawEvents.source, 'integration'),
            sql`${rawEvents.sourceMetadata} ->> 'provider' = ${origin.provider}`,
          );
        case 'monday_board':
          return and(
            eq(rawEvents.source, 'integration'),
            sql`${rawEvents.sourceMetadata} ->> 'provider' = 'monday'`,
            sql`${rawEvents.sourceMetadata} ->> 'monday_board_id' = ${origin.boardId}`,
          );
        case 'github_repo':
          return and(
            eq(rawEvents.source, 'integration'),
            sql`${rawEvents.sourceMetadata} ->> 'provider' = 'github'`,
            sql`${rawEvents.sourceMetadata} #>> '{github,repo}' = ${origin.repo}`,
          );
        case 'slack_channel': {
          const workspaceCondition = origin.workspaceId
            ? sql`COALESCE(${rawEvents.sourceMetadata} ->> 'slack_workspace_id', ${rawEvents.sourceMetadata} ->> 'slack_team_id') = ${origin.workspaceId}`
            : undefined;
          return and(
            or(
              eq(rawEvents.source, 'slack'),
              and(
                eq(rawEvents.source, 'integration'),
                sql`${rawEvents.sourceMetadata} ->> 'provider' = 'slack'`,
              ),
            ),
            sql`${rawEvents.sourceMetadata} ->> 'slack_channel_id' = ${origin.channelId}`,
            workspaceCondition,
          );
        }
        case 'telegram_chat':
          return and(
            eq(rawEvents.source, 'telegram'),
            sql`${rawEvents.sourceMetadata} ->> 'tg_chat_id' = ${origin.chatId}`,
          );
      }
    });
    return or(...predicates);
  }

  function addTimelineSourceFacetFromEvent(
    add: (key: string, facet: TimelineSourceFacet, hasDisplayLabel: boolean) => void,
    row: {
      source: (typeof rawEvents.$inferSelect)['source'];
      provider: string | null;
      mondayBoardId: string | null;
      mondayBoardName: string | null;
      githubRepo: string | null;
      slackWorkspaceId: string | null;
      slackChannelId: string | null;
      slackChannelName: string | null;
      telegramChatId: string | null;
      telegramChatTitle: string | null;
    },
  ): void {
    if (row.source === 'integration' && row.provider) {
      add(
        `provider:${row.provider}`,
        {
          filter: { kind: 'provider', provider: row.provider },
          label: row.provider,
          eventCount: 1,
        },
        true,
      );
    }
    if (row.provider === 'monday' && row.mondayBoardId) {
      add(
        `monday:${row.mondayBoardId}`,
        {
          filter: { kind: 'monday_board', boardId: row.mondayBoardId },
          label: row.mondayBoardName ?? row.mondayBoardId,
          eventCount: 1,
        },
        Boolean(row.mondayBoardName),
      );
    }
    if (row.provider === 'github' && row.githubRepo) {
      add(
        `github:${row.githubRepo}`,
        {
          filter: { kind: 'github_repo', repo: row.githubRepo },
          label: row.githubRepo,
          eventCount: 1,
        },
        true,
      );
    }
    if ((row.source === 'slack' || row.provider === 'slack') && row.slackChannelId) {
      add(
        `slack:${row.slackWorkspaceId ?? ''}:${row.slackChannelId}`,
        {
          filter: {
            kind: 'slack_channel',
            channelId: row.slackChannelId,
            ...(row.slackWorkspaceId ? { workspaceId: row.slackWorkspaceId } : {}),
          },
          label: slackChannelDisplayLabel(row.slackChannelName),
          eventCount: 1,
        },
        Boolean(row.slackChannelName),
      );
    }
    if (row.source === 'telegram' && row.telegramChatId) {
      add(
        `telegram:${row.telegramChatId}`,
        {
          filter: { kind: 'telegram_chat', chatId: row.telegramChatId },
          label: row.telegramChatTitle ?? row.telegramChatId,
          eventCount: 1,
        },
        Boolean(row.telegramChatTitle),
      );
    }
  }

  function slackChannelDisplayLabel(label: string | null): string {
    const normalized = label?.trim().replace(/^#/, '');
    return normalized ? `#${normalized}` : 'Unnamed channel';
  }

  async function listSourceFacets(): Promise<TimelineSourceFacet[]> {
    await ensureMember();
    // Facets depend on per-viewer visibility, so the key carries the user. The
    // team generation, committed with each audience change, drops every
    // viewer's copy.
    const [row] = await db
      .select({ generation: timelineSourceFacetGenerations.generation })
      .from(timelineSourceFacetGenerations)
      .where(eq(timelineSourceFacetGenerations.teamId, teamId))
      .limit(1);
    const generation = row?.generation ?? 0;
    return cachedJson(
      cacheKey(['timeline-source-facets', teamId, generation, userId]),
      SOURCE_FACET_CACHE_TTL_SECONDS,
      loadSourceFacets,
    );
  }

  async function loadSourceFacets(): Promise<TimelineSourceFacet[]> {
    const facets = new Map<string, TimelineSourceFacet>();
    function add(key: string, facet: TimelineSourceFacet, replaceLabel = true): void {
      const current = facets.get(key);
      facets.set(key, {
        ...(current ?? facet),
        ...(replaceLabel ? facet : {}),
        eventCount: facet.eventCount + (current?.eventCount ?? 0),
      });
    }

    const integrationVisibility = or(
      eq(integrations.visibilityDefault, 'team'),
      eq(integrations.connectedByUserId, userId),
      and(
        eq(integrations.visibilityDefault, 'specific_users'),
        sql`${userId} = ANY(COALESCE(${integrations.visibilityDefaultUserIds}, ARRAY[]::uuid[]))`,
      ),
    );
    const provider = sql<string | null>`${rawEvents.sourceMetadata} ->> 'provider'`;
    const mondayBoardId = sql<string | null>`${rawEvents.sourceMetadata} ->> 'monday_board_id'`;
    const mondayBoardName = sql<string | null>`${rawEvents.sourceMetadata} ->> 'monday_board_name'`;
    const githubRepo = sql<string | null>`${rawEvents.sourceMetadata} #>> '{github,repo}'`;
    const slackWorkspaceId = sql<
      string | null
    >`COALESCE(${rawEvents.sourceMetadata} ->> 'slack_workspace_id', ${rawEvents.sourceMetadata} ->> 'slack_team_id')`;
    const slackChannelId = sql<string | null>`${rawEvents.sourceMetadata} ->> 'slack_channel_id'`;
    const slackChannelName = sql<
      string | null
    >`${rawEvents.sourceMetadata} ->> 'slack_channel_name'`;
    const telegramChatId = sql<string | null>`${rawEvents.sourceMetadata} ->> 'tg_chat_id'`;
    const telegramChatTitle = sql<string | null>`${rawEvents.sourceMetadata} ->> 'tg_chat_title'`;
    // Aggregate the recent-event window in SQL: one row per distinct facet
    // shape instead of up to RECENT_SOURCE_FACET_EVENT_LIMIT raw rows.
    const recentFacetEvents = db
      .select({
        source: rawEvents.source,
        provider: provider.as('provider'),
        mondayBoardId: mondayBoardId.as('monday_board_id'),
        mondayBoardName: mondayBoardName.as('monday_board_name'),
        githubRepo: githubRepo.as('github_repo'),
        slackWorkspaceId: slackWorkspaceId.as('slack_workspace_id'),
        slackChannelId: slackChannelId.as('slack_channel_id'),
        slackChannelName: slackChannelName.as('slack_channel_name'),
        telegramChatId: telegramChatId.as('tg_chat_id'),
        telegramChatTitle: telegramChatTitle.as('tg_chat_title'),
        recency:
          sql<number>`row_number() OVER (ORDER BY ${rawEvents.occurredAt} DESC, ${rawEvents.id} DESC)`.as(
            'recency',
          ),
      })
      .from(rawEvents)
      .where(
        and(
          eq(rawEvents.teamId, teamId),
          visibilityFilter,
          activeRawEventFilter,
          inArray(rawEvents.source, ['integration', 'slack', 'telegram']),
        ),
      )
      .orderBy(desc(rawEvents.occurredAt), desc(rawEvents.id))
      .limit(RECENT_SOURCE_FACET_EVENT_LIMIT)
      .as('recent_facet_events');
    const sourceFacetRows = await Promise.all([
      db
        .select({
          provider: integrations.provider,
          externalAccountId: integrations.externalAccountId,
          selectionKind: integrationSelections.selectionKind,
          externalId: integrationSelections.externalId,
          externalLabel: integrationSelections.externalLabel,
        })
        .from(integrations)
        .leftJoin(integrationSelections, eq(integrationSelections.integrationId, integrations.id))
        .where(and(eq(integrations.teamId, teamId), integrationVisibility)),
      db
        .select({ cursor: integrationSyncState.cursor })
        .from(integrations)
        .innerJoin(
          integrationSelections,
          and(
            eq(integrationSelections.integrationId, integrations.id),
            eq(integrationSelections.selectionKind, 'github.org'),
          ),
        )
        .innerJoin(
          integrationSyncState,
          and(
            eq(integrationSyncState.integrationId, integrations.id),
            sql`${integrationSyncState.resourceType} = 'github.org:' || ${integrationSelections.externalId} || ':repos'`,
          ),
        )
        .where(
          and(
            eq(integrations.teamId, teamId),
            eq(integrations.provider, 'github'),
            integrationVisibility,
          ),
        ),
      db
        .select({
          chatId: telegramChatBindings.tgChatId,
          label: telegramChatBindings.title,
        })
        .from(telegramChatBindings)
        .where(eq(telegramChatBindings.teamId, teamId)),
      db
        .select({
          workspaceId: slackWorkspaces.slackTeamId,
          channelId: slackConversationBindings.slackConversationId,
          label: slackConversationBindings.title,
        })
        .from(slackConversationBindings)
        .innerJoin(slackWorkspaces, eq(slackConversationBindings.workspaceId, slackWorkspaces.id))
        .where(
          and(
            eq(slackConversationBindings.teamId, teamId),
            eq(slackConversationBindings.enabled, true),
            or(
              eq(slackConversationBindings.visibilityDefault, 'team'),
              eq(slackConversationBindings.boundByUserId, userId),
            ),
          ),
        ),
      db
        .select({
          source: recentFacetEvents.source,
          provider: recentFacetEvents.provider,
          mondayBoardId: recentFacetEvents.mondayBoardId,
          mondayBoardName: recentFacetEvents.mondayBoardName,
          githubRepo: recentFacetEvents.githubRepo,
          slackWorkspaceId: recentFacetEvents.slackWorkspaceId,
          slackChannelId: recentFacetEvents.slackChannelId,
          slackChannelName: recentFacetEvents.slackChannelName,
          telegramChatId: recentFacetEvents.telegramChatId,
          telegramChatTitle: recentFacetEvents.telegramChatTitle,
          eventCount: sql<number>`count(*)::int`.mapWith(Number),
        })
        .from(recentFacetEvents)
        .groupBy(
          recentFacetEvents.source,
          recentFacetEvents.provider,
          recentFacetEvents.mondayBoardId,
          recentFacetEvents.mondayBoardName,
          recentFacetEvents.githubRepo,
          recentFacetEvents.slackWorkspaceId,
          recentFacetEvents.slackChannelId,
          recentFacetEvents.slackChannelName,
          recentFacetEvents.telegramChatId,
          recentFacetEvents.telegramChatTitle,
        )
        // Groups in the order their most recent event appeared, so the first
        // display label seen per facet is still the newest one.
        .orderBy(sql`min(${recentFacetEvents.recency})`),
    ]);
    const [integrationRows, githubOrgExpansions, telegramBindings, slackBindings, recentEvents] =
      sourceFacetRows;

    for (const row of integrationRows) {
      add(`provider:${row.provider}`, {
        filter: { kind: 'provider', provider: row.provider },
        label: row.provider,
        eventCount: 0,
      });
      if (!row.selectionKind || !row.externalId) continue;
      if (row.provider === 'monday' && row.selectionKind === 'monday.board') {
        add(`monday:${row.externalId}`, {
          filter: { kind: 'monday_board', boardId: row.externalId },
          label: row.externalLabel ?? row.externalId,
          eventCount: 0,
        });
      } else if (row.provider === 'github' && row.selectionKind === 'github.repo') {
        add(`github:${row.externalId}`, {
          filter: { kind: 'github_repo', repo: row.externalId },
          label: row.externalLabel ?? row.externalId,
          eventCount: 0,
        });
      } else if (row.provider === 'slack' && row.selectionKind === 'slack.channel') {
        const workspaceId = row.externalAccountId ?? undefined;
        add(`slack:${workspaceId ?? ''}:${row.externalId}`, {
          filter: {
            kind: 'slack_channel',
            channelId: row.externalId,
            ...(workspaceId ? { workspaceId } : {}),
          },
          label: slackChannelDisplayLabel(row.externalLabel),
          eventCount: 0,
        });
      }
    }
    for (const row of githubOrgExpansions) {
      const repos =
        typeof row.cursor === 'object' &&
        row.cursor !== null &&
        'repos' in row.cursor &&
        Array.isArray(row.cursor.repos)
          ? row.cursor.repos
          : [];
      for (const repo of repos) {
        if (typeof repo !== 'string' || repo.length === 0) continue;
        add(`github:${repo}`, {
          filter: { kind: 'github_repo', repo },
          label: repo,
          eventCount: 0,
        });
      }
    }
    for (const row of slackBindings) {
      add(`slack:${row.workspaceId}:${row.channelId}`, {
        filter: {
          kind: 'slack_channel',
          workspaceId: row.workspaceId,
          channelId: row.channelId,
        },
        label: slackChannelDisplayLabel(row.label),
        eventCount: 0,
      });
    }
    for (const row of telegramBindings) {
      const chatId = String(row.chatId);
      add(`telegram:${chatId}`, {
        filter: { kind: 'telegram_chat', chatId },
        label: row.label ?? chatId,
        eventCount: 0,
      });
    }
    const eventLabelsSeen = new Set<string>();
    for (const row of recentEvents) {
      addTimelineSourceFacetFromEvent((key, facet, hasDisplayLabel) => {
        add(
          key,
          { ...facet, eventCount: row.eventCount },
          hasDisplayLabel && !eventLabelsSeen.has(key),
        );
        if (hasDisplayLabel) eventLabelsSeen.add(key);
      }, row);
    }

    return [...facets.values()].sort(
      (a, b) => b.eventCount - a.eventCount || a.label.localeCompare(b.label),
    );
  }

  function metadataPredicateCondition(
    predicate: NonNullable<TimelineMomentLookupPlan['metadataPredicates']>[number],
  ) {
    const value = predicate.equals;
    switch (predicate.path.join('.')) {
      case 'provider':
        return sql`${rawEvents.sourceMetadata} ->> 'provider' = ${value}`;
      case 'event_type':
        return sql`${rawEvents.sourceMetadata} ->> 'event_type' = ${value}`;
      case 'external_object_id':
        return sql`${rawEvents.sourceMetadata} ->> 'external_object_id' = ${value}`;
      case 'external_event_id':
        return sql`${rawEvents.sourceMetadata} ->> 'external_event_id' = ${value}`;
      case 'meeting_id':
        return sql`${rawEvents.sourceMetadata} ->> 'meeting_id' = ${value}`;
      case 'thread_root_id':
        return sql`${rawEvents.sourceMetadata} ->> 'thread_root_id' = ${value}`;
      case 'calendar_event_id':
        return sql`${rawEvents.sourceMetadata} ->> 'calendar_event_id' = ${value}`;
      case 'websiteScanId':
        return sql`${rawEvents.sourceMetadata} ->> 'websiteScanId' = ${value}`;
      case 'document_id':
        return sql`COALESCE(${rawEvents.sourceMetadata} ->> 'document_id', ${rawEvents.sourceMetadata} ->> 'documentId') = ${value}`;
      case 'action':
        return sql`${rawEvents.sourceMetadata} ->> 'action' = ${value}`;
      case 'tg_chat_id':
        return sql`${rawEvents.sourceMetadata} ->> 'tg_chat_id' = ${value}`;
      case 'tg_chat_title':
        return sql`${rawEvents.sourceMetadata} ->> 'tg_chat_title' = ${value}`;
      case 'ingest_webhook_id':
        return sql`${rawEvents.sourceMetadata} ->> 'ingest_webhook_id' = ${value}`;
      case 'slack_channel_id':
        return sql`${rawEvents.sourceMetadata} ->> 'slack_channel_id' = ${value}`;
      case 'slack_channel_name':
        return sql`${rawEvents.sourceMetadata} ->> 'slack_channel_name' = ${value}`;
      case 'slack_thread_ts':
        return sql`${rawEvents.sourceMetadata} ->> 'slack_thread_ts' = ${value}`;
      case 'slack_message_ts':
        return sql`${rawEvents.sourceMetadata} ->> 'slack_message_ts' = ${value}`;
      case 'workflow_name':
        return sql`${rawEvents.sourceMetadata} ->> 'workflow_name' = ${value}`;
      case 'content.github_workflow_name':
        return sql`POSITION(${`GitHub workflow "${value}"`} IN COALESCE(${rawEvents.contentText}, '')) > 0`;
      case 'github.type':
        return sql`${rawEvents.sourceMetadata} #>> '{github,type}' = ${value}`;
      case 'github.repo':
        return sql`${rawEvents.sourceMetadata} #>> '{github,repo}' = ${value}`;
      case 'github.head_branch':
        return sql`${rawEvents.sourceMetadata} #>> '{github,head_branch}' = ${value}`;
      case 'github.workflow_name':
        return sql`${rawEvents.sourceMetadata} #>> '{github,workflow_name}' = ${value}`;
      case 'github.pr_number':
        return sql`COALESCE(${rawEvents.sourceMetadata} #>> '{github,pr_number}', ${rawEvents.sourceMetadata} #>> '{github,number}') = ${value}`;
      case 'github.number':
        return sql`COALESCE(${rawEvents.sourceMetadata} #>> '{github,number}', ${rawEvents.sourceMetadata} #>> '{github,pr_number}') = ${value}`;
      case 'github.sha':
        return sql`COALESCE(${rawEvents.sourceMetadata} #>> '{github,sha}', ${rawEvents.sourceMetadata} #>> '{github,head_sha}') = ${value}`;
      case 'github.head_sha':
        return sql`COALESCE(${rawEvents.sourceMetadata} #>> '{github,head_sha}', ${rawEvents.sourceMetadata} #>> '{github,sha}') = ${value}`;
      case 'github.tag':
        return sql`${rawEvents.sourceMetadata} #>> '{github,tag}' = ${value}`;
      default:
        throw new Error(
          `Unsupported timeline moment metadata predicate: ${predicate.path.join('.')}`,
        );
    }
  }

  async function listEventsForMomentLookupBase(
    plan: TimelineMomentLookupPlan,
    includeUserVisibility: boolean,
  ): Promise<(typeof rawEvents.$inferSelect)[]> {
    const { preferredGroupKey, ...fallbackPlan } = plan;
    if (preferredGroupKey) {
      // A legacy calendar ID can also be the current occurrence ID. Fetch that
      // canonical group before capped notice history so every caller resolves it.
      const [canonical, fallback] = await Promise.all([
        listEventsForMomentLookupBase(
          {
            ...fallbackPlan,
            matchingGroupKey: preferredGroupKey,
            matchGroupAliases: false,
            limit: 1,
          },
          includeUserVisibility,
        ),
        listEventsForMomentLookupBase(fallbackPlan, includeUserVisibility),
      ]);
      return [...new Map([...canonical, ...fallback].map((row) => [row.id, row])).values()].slice(
        0,
        plan.limit,
      );
    }
    const conditions = [
      eq(rawEvents.teamId, teamId),
      activeRawEventFilter,
      eq(rawEvents.source, plan.source),
    ];
    if (includeUserVisibility && visibilityFilter) conditions.push(visibilityFilter);
    if (plan.from) conditions.push(gte(rawEvents.occurredAt, plan.from));
    if (plan.to) conditions.push(lt(rawEvents.occurredAt, plan.to));
    for (const predicate of plan.metadataPredicates ?? []) {
      conditions.push(metadataPredicateCondition(predicate));
    }
    for (const group of plan.metadataPredicateGroups ?? []) {
      const groupConditions = group.map(metadataPredicateCondition);
      if (groupConditions.length === 1) {
        const condition = groupConditions[0];
        if (condition) conditions.push(condition);
      } else if (groupConditions.length > 1) {
        const condition = or(...groupConditions);
        if (condition) conditions.push(condition);
      }
    }
    if (plan.matchingGroupKey) {
      const matches: (typeof rawEvents.$inferSelect)[] = [];
      let cursor: typeof rawEvents.$inferSelect | undefined;
      for (;;) {
        const rows: (typeof rawEvents.$inferSelect)[] = await db
          .select()
          .from(rawEvents)
          .where(
            and(
              ...conditions,
              // Compare with the stored cursor row: a JS Date is not a SQL parameter and drops
              // microseconds, which would skip rows sharing the boundary millisecond.
              cursor
                ? sql`(${rawEvents.occurredAt}, ${rawEvents.id}) < (
                    SELECT cursor_event.occurred_at, cursor_event.id FROM raw_events AS cursor_event
                    WHERE cursor_event.team_id = ${teamId}::uuid AND cursor_event.id = ${cursor.id}::uuid
                  )`
                : undefined,
            ),
          )
          .orderBy(desc(rawEvents.occurredAt), desc(rawEvents.id))
          .limit(300);
        matches.push(
          ...rows.filter((event) =>
            timelineEventMatchesGroup(event, plan.matchingGroupKey ?? '', plan.matchGroupAliases),
          ),
        );
        if (matches.length >= plan.limit || rows.length < 300) return matches.slice(0, plan.limit);
        cursor = rows.at(-1);
      }
    }
    return db
      .select()
      .from(rawEvents)
      .where(and(...conditions))
      .orderBy(desc(rawEvents.occurredAt), desc(rawEvents.id))
      .limit(plan.limit);
  }

  async function listEventsForMomentLookups(
    plans: TimelineMomentLookupPlan[],
  ): Promise<(typeof rawEvents.$inferSelect)[]> {
    await ensureMember();
    if (plans.length === 0) return [];
    if (plans.some((plan) => plan.matchingGroupKey ?? plan.preferredGroupKey)) {
      const rows = await Promise.all(
        plans.map((plan) => listEventsForMomentLookupBase(plan, true)),
      );
      return [...new Map(rows.flat().map((row) => [row.id, row])).values()];
    }
    const planConditions = plans.map((plan) => {
      const conditions = [eq(rawEvents.source, plan.source)];
      if (plan.from) conditions.push(gte(rawEvents.occurredAt, plan.from));
      if (plan.to) conditions.push(lt(rawEvents.occurredAt, plan.to));
      for (const predicate of plan.metadataPredicates ?? []) {
        conditions.push(metadataPredicateCondition(predicate));
      }
      for (const group of plan.metadataPredicateGroups ?? []) {
        const groupConditions = group.map(metadataPredicateCondition);
        if (groupConditions.length === 1) {
          const condition = groupConditions[0];
          if (condition) conditions.push(condition);
        } else if (groupConditions.length > 1) {
          const condition = or(...groupConditions);
          if (condition) conditions.push(condition);
        }
      }
      return and(...conditions);
    });
    const combinedPlanCondition = or(
      ...planConditions.filter((condition) => condition !== undefined),
    );
    if (!combinedPlanCondition) return [];
    return db
      .select()
      .from(rawEvents)
      .where(
        and(
          eq(rawEvents.teamId, teamId),
          visibilityFilter,
          activeRawEventFilter,
          combinedPlanCondition,
        ),
      )
      .orderBy(desc(rawEvents.occurredAt), desc(rawEvents.id))
      .limit(
        Math.min(
          plans.reduce((sum, plan) => sum + plan.limit, 0),
          5_000,
        ),
      );
  }

  async function listEventsForMomentLookup(
    plan: TimelineMomentLookupPlan,
  ): Promise<(typeof rawEvents.$inferSelect)[]> {
    await ensureMember();
    return listEventsForMomentLookupBase(plan, true);
  }

  async function listTeamEventsForMomentLookup(
    plan: TimelineMomentLookupPlan,
  ): Promise<(typeof rawEvents.$inferSelect)[]> {
    return listEventsForMomentLookupBase(plan, false);
  }

  const momentVisibilityFilter = visibilityEnvelopeVisibleToUser(
    {
      visibility: timelineMoments.visibility,
      visibilityOwnerUserId: timelineMoments.visibilityOwnerUserId,
      visibilityUserIds: timelineMoments.visibilityUserIds,
    },
    userId,
    timelineMoments.visibilityAuthorUserId,
  );

  /**
   * Hides a header while a change to one of its members is still queued: an
   * edit, deletion or narrowed audience must not stay readable through the
   * stored title until a drain catches up. Rebuild rows (generation 0) and new
   * events change no existing member, so they never hide anything. While a
   * reset is pending every header is hidden: after an application rollback,
   * stored text may predate edits that were never queued.
   */
  const momentSettledFilter = sql`NOT EXISTS (
    SELECT 1 FROM ${timelineMomentRefreshQueue} AS marker
    WHERE marker.team_id = ${teamId}::uuid AND marker.generation = ${RESET_MARKER_GENERATION}
  ) AND ${timelineMoments.id} NOT IN (
    SELECT pending.moment_id FROM ${timelineMomentRefreshQueue} AS pending
    WHERE pending.team_id = ${teamId}::uuid AND pending.moment_id IS NOT NULL
    UNION ALL
    SELECT member.moment_id FROM ${timelineMomentRefreshQueue} AS pending
    INNER JOIN ${timelineMomentEvents} AS member
      ON member.team_id = pending.team_id AND member.raw_event_id = pending.raw_event_id
    WHERE pending.team_id = ${teamId}::uuid AND pending.generation > 0
  )`;
  const momentReadableFilter = and(momentVisibilityFilter, momentSettledFilter);

  const momentHeaderColumns = {
    id: timelineMoments.id,
    momentKey: timelineMoments.momentKey,
    kind: timelineMoments.kind,
    eventClass: timelineMoments.eventClass,
    visualWeight: timelineMoments.visualWeight,
    source: timelineMoments.source,
    sourceLabel: timelineMoments.sourceLabel,
    actorLabel: timelineMoments.actorLabel,
    contextLabel: timelineMoments.contextLabel,
    deterministicTitle: timelineMoments.deterministicTitle,
    deterministicSubtitle: timelineMoments.deterministicSubtitle,
    deterministicPreview: timelineMoments.deterministicPreview,
    aiTitle: timelineMoments.aiTitle,
    aiSummary: timelineMoments.aiSummary,
    startedAt: timelineMoments.startedAt,
    endedAt: timelineMoments.endedAt,
    eventCount: timelineMoments.eventCount,
    metadata: timelineMoments.metadata,
  };

  /**
   * Catch the projection up before a read. The trigger queues every write, so
   * a read never misses an event. A busy lock means a drain is already running,
   * often the worker's on the write this reader just made, so the read waits
   * briefly for it before serving the last projection.
   */
  async function drainMomentQueue(): Promise<void> {
    try {
      for (let batch = 0; batch < READ_DRAIN_BATCHES; batch++) {
        const result = await materializeTeamTimelineMoments(db, teamId, {
          limit: READ_DRAIN_BATCH_SIZE,
          ...(batch === 0 ? { waitMs: READ_DRAIN_WAIT_MS } : {}),
        });
        if (!result.locked || !result.remaining) return;
      }
    } catch (err) {
      log.warn({ err, teamId }, 'timeline moment drain failed; serving the last projection');
    }
  }

  async function momentFilterConditions(
    filters: TimelineMomentListFilters,
  ): Promise<(SQL | undefined)[]> {
    const { from, to, rawEventIds, cursor: _cursor, limit: _limit, ...eventFilters } = filters;
    const conditions: (SQL | undefined)[] = [
      eq(timelineMoments.teamId, teamId),
      momentReadableFilter,
      // A moment spans a window when its activity overlaps it.
      from ? gte(timelineMoments.endedAt, from) : undefined,
      to ? lt(timelineMoments.startedAt, to) : undefined,
    ];
    const memberConditions = (await eventFilterConditions(eventFilters)).filter(
      (condition): condition is SQL => condition !== undefined,
    );
    if (rawEventIds) {
      if (rawEventIds.length === 0) return [sql`false`];
      memberConditions.push(inArray(timelineMomentEvents.rawEventId, rawEventIds));
    }
    if (memberConditions.length > 0) {
      conditions.push(sql`EXISTS (
        SELECT 1 FROM ${timelineMomentEvents}
        INNER JOIN ${rawEvents} ON ${rawEvents.id} = ${timelineMomentEvents.rawEventId}
        WHERE ${timelineMomentEvents.momentId} = ${timelineMoments.id}
          AND ${and(...memberConditions)}
      )`);
    }
    return conditions;
  }

  /** Newest moments first, keyset-paged on `(ended_at, id)`. */
  async function listMomentsPage(
    filters: TimelineMomentListFilters = {},
  ): Promise<TimelineMomentHeaderPage> {
    await ensureMember();
    await drainMomentQueue();
    const limit = Math.min(Math.max(filters.limit ?? 30, 1), 100);
    const cursor = decodeCursor(filters.cursor);
    if (filters.cursor && !cursor) throw new Error('Invalid cursor');
    const conditions = await momentFilterConditions(filters);
    if (cursor) {
      conditions.push(
        sql`(${timelineMoments.endedAt}, ${timelineMoments.id}) < (${cursor.at}::timestamptz, ${cursor.id}::uuid)`,
      );
    }
    const rows = await db
      .select({
        ...momentHeaderColumns,
        // Microsecond cursor: a JS Date would drop precision and skip rows.
        cursorAt: sql<string>`to_char(${timelineMoments.endedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      })
      .from(timelineMoments)
      .where(and(...conditions))
      .orderBy(desc(timelineMoments.endedAt), desc(timelineMoments.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      items: page.map(({ cursorAt: _cursorAt, ...row }) => row),
      nextCursor:
        rows.length > limit && last ? encodeCursor({ at: last.cursorAt, id: last.id }) : null,
    };
  }

  /** The visible moment a public id addresses, resolved as pins resolve it. */
  async function getMomentByPublicId(
    publicId: string,
  ): Promise<(TimelineMomentHeaderRow & { legacyKeys: string[] }) | null> {
    const moments = await getMomentsByPublicIds([publicId]);
    return resolveMomentPublicIds([publicId], moments).get(publicId) ?? null;
  }

  /** Visible moments addressed by public id, including legacy aliases. */
  async function getMomentsByPublicIds(
    publicIds: string[],
  ): Promise<(TimelineMomentHeaderRow & { legacyKeys: string[] })[]> {
    const ids = [...new Set(publicIds.filter((id) => id.startsWith('moment:')))];
    if (ids.length === 0) return [];
    await ensureMember();
    await drainMomentQueue();
    return db
      .select({ ...momentHeaderColumns, legacyKeys: timelineMoments.legacyKeys })
      .from(timelineMoments)
      .where(
        and(
          eq(timelineMoments.teamId, teamId),
          momentReadableFilter,
          or(
            inArray(
              timelineMoments.momentKey,
              ids.map((id) => id.slice('moment:'.length)),
            ),
            sql`${timelineMoments.legacyKeys} && ${sql.param(ids)}::text[]`,
          ),
        ),
      )
      .orderBy(desc(timelineMoments.endedAt), desc(timelineMoments.id));
  }

  /** Whether every active event is projected; until then a missing moment proves nothing. */
  async function momentProjectionComplete(tx: DbTx): Promise<boolean> {
    const [pending] = await tx
      .select({ id: timelineMomentRefreshQueue.id })
      .from(timelineMomentRefreshQueue)
      .where(eq(timelineMomentRefreshQueue.teamId, teamId))
      .limit(1);
    if (pending) return false;
    const [projected] = await tx
      .select({ total: count() })
      .from(timelineMomentEvents)
      .where(eq(timelineMomentEvents.teamId, teamId));
    const [active] = await tx
      .select({ total: count() })
      .from(rawEvents)
      .where(and(eq(rawEvents.teamId, teamId), activeRawEventFilter));
    return (projected?.total ?? 0) === (active?.total ?? 0);
  }

  /**
   * Team-wide existence check for pin cleanup; distinguishes deleted from
   * hidden. Null while the projection is incomplete (before a backfill, or
   * with refreshes queued), when absence cannot mean deletion. One snapshot
   * covers both checks, so a reset committing between them cannot read as
   * a complete projection with its moments gone.
   */
  async function teamMomentPublicIdsExisting(publicIds: string[]): Promise<Set<string> | null> {
    const ids = [...new Set(publicIds.filter((id) => id.startsWith('moment:')))];
    if (ids.length === 0) return new Set();
    await drainMomentQueue();
    const rows = await db.transaction(
      async (tx) => {
        if (!(await momentProjectionComplete(tx))) return null;
        return tx
          .select({ momentKey: timelineMoments.momentKey, legacyKeys: timelineMoments.legacyKeys })
          .from(timelineMoments)
          .where(
            and(
              eq(timelineMoments.teamId, teamId),
              or(
                inArray(
                  timelineMoments.momentKey,
                  ids.map((id) => id.slice('moment:'.length)),
                ),
                sql`${timelineMoments.legacyKeys} && ${sql.param(ids)}::text[]`,
              ),
            ),
          );
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
    if (!rows) return null;
    const existing = new Set<string>();
    for (const row of rows) {
      existing.add(`moment:${row.momentKey}`);
      for (const key of row.legacyKeys) existing.add(key);
    }
    return new Set(ids.filter((id) => existing.has(id)));
  }

  async function getMoment(momentId: string): Promise<TimelineMomentHeaderRow | null> {
    await ensureMember();
    const [row] = await db
      .select(momentHeaderColumns)
      .from(timelineMoments)
      .where(
        and(
          eq(timelineMoments.teamId, teamId),
          eq(timelineMoments.id, momentId),
          momentReadableFilter,
        ),
      )
      .limit(1);
    return row ?? null;
  }

  async function momentVisible(momentId: string): Promise<boolean> {
    await ensureMember();
    const [row] = await db
      .select({ id: timelineMoments.id })
      .from(timelineMoments)
      .where(
        and(
          eq(timelineMoments.teamId, teamId),
          eq(timelineMoments.id, momentId),
          momentVisibilityFilter,
        ),
      )
      .limit(1);
    return !!row;
  }

  /** The visible moment that holds a visible event. */
  async function getMomentForEvent(eventId: string): Promise<TimelineMomentHeaderRow | null> {
    await ensureMember();
    await drainMomentQueue();
    const [row] = await db
      .select(momentHeaderColumns)
      .from(timelineMomentEvents)
      .innerJoin(timelineMoments, eq(timelineMoments.id, timelineMomentEvents.momentId))
      .where(
        and(
          eq(timelineMomentEvents.teamId, teamId),
          eq(timelineMomentEvents.rawEventId, eventId),
          momentReadableFilter,
        ),
      )
      .limit(1);
    return row ?? null;
  }

  /**
   * A visible moment's member events, oldest first. The event audience check
   * repeats the moment's: membership never widens what a viewer can read.
   */
  async function listMomentEvents(
    momentId: string,
    options: { limit?: number } = {},
  ): Promise<(typeof rawEvents.$inferSelect)[] | null> {
    // Members are filtered live, so they stay listable while the header is held back.
    if (!(await momentVisible(momentId))) return null;
    const limit = Math.min(Math.max(options.limit ?? 200, 1), 500);
    const rows = await db
      .select({ event: rawEvents })
      .from(timelineMomentEvents)
      .innerJoin(rawEvents, eq(rawEvents.id, timelineMomentEvents.rawEventId))
      .where(
        and(
          eq(timelineMomentEvents.teamId, teamId),
          eq(timelineMomentEvents.momentId, momentId),
          eq(rawEvents.teamId, teamId),
          visibilityFilter,
          activeRawEventFilter,
        ),
      )
      .orderBy(desc(timelineMomentEvents.occurredAt), desc(timelineMomentEvents.rawEventId))
      .limit(limit);
    return rows.map((row) => row.event).reverse();
  }

  /** Visible member event ids per visible moment, for filters that need member facts. */
  async function listMomentEventIds(momentIds: string[]): Promise<Record<string, string[]>> {
    const ids = [...new Set(momentIds)];
    if (ids.length === 0) return {};
    await ensureMember();
    const rows = await db
      .select({
        momentId: timelineMomentEvents.momentId,
        rawEventId: timelineMomentEvents.rawEventId,
      })
      .from(timelineMomentEvents)
      .innerJoin(timelineMoments, eq(timelineMoments.id, timelineMomentEvents.momentId))
      .innerJoin(rawEvents, eq(rawEvents.id, timelineMomentEvents.rawEventId))
      .where(
        and(
          eq(timelineMomentEvents.teamId, teamId),
          inArray(timelineMomentEvents.momentId, ids),
          momentVisibilityFilter,
          eq(rawEvents.teamId, teamId),
          visibilityFilter,
          activeRawEventFilter,
        ),
      );
    const out: Record<string, string[]> = {};
    for (const row of rows) (out[row.momentId] ??= []).push(row.rawEventId);
    return out;
  }

  /** Which visible moment each visible event belongs to. */
  async function listMomentsForEvents(eventIds: string[]): Promise<{
    moments: TimelineMomentHeaderRow[];
    momentIdByEventId: Record<string, string>;
  }> {
    const ids = [...new Set(eventIds)];
    if (ids.length === 0) return { moments: [], momentIdByEventId: {} };
    await ensureMember();
    await drainMomentQueue();
    const rows = await db
      .select({ ...momentHeaderColumns, rawEventId: timelineMomentEvents.rawEventId })
      .from(timelineMomentEvents)
      .innerJoin(timelineMoments, eq(timelineMoments.id, timelineMomentEvents.momentId))
      .where(
        and(
          eq(timelineMomentEvents.teamId, teamId),
          inArray(timelineMomentEvents.rawEventId, ids),
          momentReadableFilter,
        ),
      );
    const moments = new Map<string, TimelineMomentHeaderRow>();
    const momentIdByEventId: Record<string, string> = {};
    for (const { rawEventId, ...row } of rows) {
      moments.set(row.id, row);
      momentIdByEventId[rawEventId] = row.id;
    }
    return {
      moments: [...moments.values()].sort(
        (a, b) => b.endedAt.getTime() - a.endedAt.getTime() || b.id.localeCompare(a.id),
      ),
      momentIdByEventId,
    };
  }

  return {
    listEventsPage,
    listAllEventsInWindow,
    listEventsArrivedInWindow,
    getEvent,
    getEventsByIds: getEventsByIdsImpl,
    listIntegrationSearchEventIds: listIntegrationSearchEventIdsImpl,
    listEvents,
    listSourceFacets,
    listEventsForMomentLookup,
    listEventsForMomentLookups,
    // Pin cleanup must distinguish deleted moments from moments hidden from the current user.
    listTeamEventsForMomentLookup,
    listMomentsPage,
    getMomentsByPublicIds,
    getMomentByPublicId,
    teamMomentPublicIdsExisting,
    getMoment,
    getMomentForEvent,
    listMomentEvents,
    listMomentEventIds,
    listMomentsForEvents,
  };
}
