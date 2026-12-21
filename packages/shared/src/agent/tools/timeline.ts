import { eventSource } from '@timeline/db';
import { z } from 'zod';

import { fenceExternalContent } from '#src/agent/external-content.js';
import {
  buildPresentedTimelineMoments,
  hydrateCompleteMomentEvents,
  serializeTimelineMomentBase,
  serializeTimelineMomentEvidenceBase,
  timelineMomentEventFromScopeRow,
  type SearchHitForMoment,
} from '#src/agent/read-serialization.js';
import { RETRIEVAL_RANKING_MODES } from '#src/agent/retrieval-contract.js';
import { retrieveWorkspaceContextInput } from '#src/agent/retrieval-contract.js';
import { retrieveWorkspaceContext } from '#src/agent/retrieval.js';
import { defineAgentTool } from '#src/agent/tools/define.js';
import { getAppGuideRoute, searchAppGuide } from '#src/app-guide.js';
import { artifactRefCitation } from '#src/citation.js';
import { UUID_RE } from '#src/identifiers.js';
import { enrichEvidenceContext } from '#src/retrieval/context.js';
import { type SearchRankingSummary } from '#src/retrieval/ranking.js';
import { type TeamScope } from '#src/team-scope.js';
import { timelineMomentLookupPlan, type TimelineMomentEvent } from '#src/timeline-moments/index.js';

const sourceKindSchema = z.enum([
  'raw_event',
  'fact',
  'object',
  'object_note',
  'object_change',
  'entity',
  'integration_event',
  'calendar_event',
]);

const eventSourceSchema = z.enum(eventSource.enumValues);
const searchTimelineInput = z.object({
  ranking: z.enum(RETRIEVAL_RANKING_MODES).optional(),
  query: z.string().trim().min(1).max(500),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  source: eventSourceSchema.optional(),
  entityIds: z.array(z.string().regex(UUID_RE)).max(20).optional(),
  /**
   * Narrow vector search to a subset of source kinds. Defaults to all kinds
   * on the Qdrant side, but the timeline hydration only resolves event-
   * anchored kinds (raw_event, fact). Workspace-graph kinds are filterable
   * but currently surface via the entity / object tools, not this one.
   */
  sourceKind: z.union([sourceKindSchema, z.array(sourceKindSchema).max(7)]).optional(),
  personObjectId: z.string().regex(UUID_RE).optional(),
  senderHandle: z.string().trim().min(1).max(200).optional(),
  senderSource: z.enum(['telegram', 'slack', 'email']).optional(),
  limit: z.number().int().min(1).max(20).optional(),
});

type TimelineSearchInput = z.infer<typeof searchTimelineInput>;

const listEventsInput = z.object({
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  authorUserId: z.string().regex(UUID_RE).optional(),
  personObjectId: z.string().regex(UUID_RE).optional(),
  senderHandle: z.string().trim().min(1).max(200).optional(),
  senderSource: z.enum(['telegram', 'slack', 'email']).optional(),
  source: eventSourceSchema.optional(),
  limit: z.number().int().min(1).max(50).optional(),
});

const getEventInput = z.object({
  id: z.string().regex(UUID_RE),
});

const getTimelineMomentInput = z.object({
  momentId: z.string().trim().min(1).max(500).optional(),
  rawEventIds: z.array(z.string().regex(UUID_RE)).min(1).max(50).optional(),
});

const getAppRouteInput = z.object({
  routeId: z.string().trim().min(1).max(100),
});

const searchAppGuideInput = z.object({
  query: z.string().trim().min(1).max(300),
  limit: z.number().int().min(1).max(10).optional(),
});

function searchArgsFromTimelineInput(
  input: TimelineSearchInput,
): Parameters<TeamScope['timeline']['searchEvents']>[0] {
  const args: Parameters<TeamScope['timeline']['searchEvents']>[0] = { query: input.query };
  if (input.ranking) args.ranking = input.ranking;
  if (input.from) args.from = new Date(input.from);
  if (input.to) args.to = new Date(input.to);
  if (input.source) args.source = input.source;
  if (input.entityIds) args.entityIds = input.entityIds;
  if (input.sourceKind) args.sourceKind = input.sourceKind;
  if (input.personObjectId) args.personObjectId = input.personObjectId;
  if (input.senderHandle) args.senderHandle = input.senderHandle;
  if (input.senderSource) args.senderSource = input.senderSource;
  if (input.limit) args.limit = input.limit;
  return args;
}

async function buildAgentTimelineMoments(
  scope: TeamScope,
  hits: SearchHitForMoment[],
  events: TimelineMomentEvent[],
) {
  const hitByEventId = new Map(hits.map((hit) => [hit.eventId, hit]));
  const senderMap = await scope.timeline.resolveEventSenders(events);
  const moments = await buildPresentedTimelineMoments(scope, events);
  return moments
    .map((moment) => {
      const sorted = moment.rawEvents;
      const entityIds = [
        ...new Set(sorted.flatMap((event) => hitByEventId.get(event.id)?.entityIds ?? [])),
      ];
      const factIds = [
        ...new Set(sorted.flatMap((event) => hitByEventId.get(event.id)?.factIds ?? [])),
      ];
      return {
        ...serializeTimelineMomentBase(moment, hitByEventId),
        rankingScore: Math.max(
          ...sorted.map(
            (event) =>
              hitByEventId.get(event.id)?.ranking?.rankingScore ??
              hitByEventId.get(event.id)?.score ??
              0,
          ),
        ),
        entity_ids: entityIds,
        fact_ids: factIds,
        evidence: sorted.map((event) => {
          const senderInfo = senderMap.get(event.id);
          return {
            ...serializeTimelineMomentEvidenceBase(
              event,
              hitByEventId,
              (text, attrs) => fenceExternalContent(text, attrs) ?? '',
            ),
            sender: senderInfo?.sender ?? null,
            resolved_sender_object: senderInfo?.resolvedSenderObject ?? null,
            sender_resolution_status: senderInfo?.senderResolutionStatus ?? 'unresolved',
          };
        }),
      };
    })
    .sort(
      (a, b) =>
        b.rankingScore - a.rankingScore ||
        String(b.occurred_at).localeCompare(String(a.occurred_at)),
    );
}

export const timelineTools = [
  defineAgentTool({
    name: 'retrieve_workspace_context',
    capability: 'read',
    description:
      'Read-only retrieval planner/fusion tool. Use first for broad questions like "what do we know about X?", object/person/company profiles, task/board/calendar/document context, or when current route context implies a target object. Returns a compact context packet with typed citations across objects, notes, timeline events, tasks, boards, calendar, documents, and route guides. If adapterFailures is non-empty, disclose those unavailable sources and do not imply the packet is complete.',
    inputSchema: retrieveWorkspaceContextInput,
    groups: ['core'],
    run: async ({ scope, currentDate }, input) => {
      return retrieveWorkspaceContext(scope, input, { currentDate });
    },
  }),
  defineAgentTool({
    name: 'search_timeline',
    capability: 'read',
    description:
      "Semantic search across the current team's timeline. Returns ranked events with event_id (use for [ev:<id>] citations), fact statements, and entity_ids. Use this for 'what was discussed about X' or 'find anything mentioning Y'.",
    inputSchema: searchTimelineInput,
    groups: ['core'],
    run: async ({ scope, currentDate }, input) => {
      const args = searchArgsFromTimelineInput(input);
      let retrieval: SearchRankingSummary | null = null;
      const results = await scope.timeline.searchEvents({
        ...args,
        rankingNow: currentDate,
        onRanking: (value) => {
          retrieval = value;
        },
      });
      // Fence the snippet so a malicious search hit cannot smuggle a
      // prompt-injection past the Rule 8 framing.
      const fenced = results.map((r) => ({
        ...r,
        citation: artifactRefCitation({ kind: 'timeline_event', id: r.eventId }),
        snippet: fenceExternalContent(r.snippet, { source: r.source, eventId: r.eventId }) ?? '',
      }));
      return {
        count: fenced.length,
        results: fenced,
        retrieval,
        context: await enrichEvidenceContext(scope, {
          eventIds: results.map((hit) => hit.eventId),
        }),
      };
    },
  }),
  defineAgentTool({
    name: 'search_timeline_moments',
    capability: 'read',
    description:
      "Semantic search across the team's timeline, returned as bundled moments with raw event citations and sender identity on each evidence item. Use this first for normal 'what happened', integration-heavy, meeting/chat recap, and timeline-summary questions; use search_timeline or get_event only when you need raw event-level detail.",
    inputSchema: searchTimelineInput,
    groups: ['core'],
    run: async ({ scope, currentDate }, input) => {
      let retrieval: SearchRankingSummary | null = null;
      const hits = await scope.timeline.searchEvents({
        ...searchArgsFromTimelineInput(input),
        rankingNow: currentDate,
        onRanking: (value) => {
          retrieval = value;
        },
      });
      const eventIds = hits.map((hit) => hit.eventId);
      const rows = await scope.timeline.getEventsByIds(eventIds);
      const events = await hydrateCompleteMomentEvents(
        scope,
        rows.map(timelineMomentEventFromScopeRow),
      );
      const moments = await buildAgentTimelineMoments(scope, hits, events);
      return {
        count: moments.length,
        moments,
        retrieval,
        context: await enrichEvidenceContext(scope, { eventIds }),
      };
    },
  }),
  defineAgentTool({
    name: 'get_timeline_moment',
    capability: 'read',
    description:
      'Expand a timeline moment returned by search_timeline_moments. Prefer passing raw_event_ids from that result; supported deterministic moment_id values can also be expanded directly through a bounded visible-event lookup. Returns moment metadata plus fenced source evidence with sender identity on each item.',
    inputSchema: getTimelineMomentInput,
    groups: ['core'],
    run: async ({ scope }, input) => {
      let events = (
        input.rawEventIds && input.rawEventIds.length > 0
          ? await scope.timeline.getEventsByIds(input.rawEventIds)
          : []
      ).map(timelineMomentEventFromScopeRow);
      if (events.length === 0 && input.momentId) {
        const plan = timelineMomentLookupPlan(input.momentId);
        if (!plan) {
          return {
            found: false,
            reason: 'raw_event_ids_required',
            visible_raw_event_count: 0,
          };
        }
        events = (await scope.timeline.listEventsForMomentLookup(plan)).map(
          timelineMomentEventFromScopeRow,
        );
      } else if (events.length > 0) {
        events = await hydrateCompleteMomentEvents(scope, events);
      }
      const hits = events.map((event) => ({
        eventId: event.id,
        factIds: [],
        score: 1,
        occurredAt:
          event.occurredAt instanceof Date ? event.occurredAt.toISOString() : event.occurredAt,
        source: event.source,
        entityIds: [],
        snippet: event.contentText ?? '',
      }));
      const moments = await buildAgentTimelineMoments(scope, hits, events);
      const expanded = input.momentId
        ? (moments.find((moment) => moment.moment_id === input.momentId) ??
          moments.find((moment) =>
            Boolean(input.momentId && moment.legacy_moment_ids.includes(input.momentId)),
          ))
        : moments[0];
      if (!expanded) {
        return {
          found: false,
          reason: input.momentId ? 'moment_id_not_visible' : 'no_visible_events',
          visible_raw_event_count: events.length,
        };
      }
      return {
        found: true,
        moment: expanded,
        related_moments: moments.filter((moment) => moment.moment_id !== expanded.moment_id),
      };
    },
  }),
  defineAgentTool({
    name: 'list_events',
    capability: 'read',
    description:
      "List raw events in reverse-chronological order. Filterable by ISO datetime range (from inclusive, to exclusive), author UUID, and source. Use this for 'what happened on <date>' or 'what did <person> post'. Returns events with event_id, occurred_at, source, author_user_id, and content_text.",
    inputSchema: listEventsInput,
    groups: ['core'],
    run: async ({ scope }, input) => {
      const filters: Parameters<typeof scope.timeline.listEvents>[0] = {};
      if (input.from) filters.from = new Date(input.from);
      if (input.to) filters.to = new Date(input.to);
      if (input.authorUserId) filters.authorUserId = input.authorUserId;
      if (input.personObjectId) filters.personObjectId = input.personObjectId;
      if (input.senderHandle) filters.senderHandle = input.senderHandle;
      if (input.senderSource) filters.senderSource = input.senderSource;
      if (input.limit) filters.limit = input.limit;
      if (input.source) filters.source = input.source;
      const filtered = await scope.timeline.listEvents(filters);
      const senderMap = await scope.timeline.resolveEventSenders(filtered);
      return {
        count: filtered.length,
        events: filtered.map((e) => {
          const senderInfo = senderMap.get(e.id);
          return {
            event_id: e.id,
            citation: artifactRefCitation({ kind: 'timeline_event', id: e.id }),
            occurred_at: e.occurredAt.toISOString(),
            source: e.source,
            author_user_id: e.authorUserId,
            sender: senderInfo?.sender ?? null,
            resolved_sender_object: senderInfo?.resolvedSenderObject ?? null,
            sender_resolution_status: senderInfo?.senderResolutionStatus ?? 'unresolved',
            content_text: fenceExternalContent(e.contentText, {
              source: e.source,
              eventId: e.id,
            }),
            has_audio: Boolean(e.contentAudioUrl),
          };
        }),
      };
    },
  }),
  defineAgentTool({
    name: 'get_event',
    capability: 'read',
    description:
      "Fetch one raw event by id, including its linked facts and entities. Use this to verify a citation or drill into a specific event_id you've already received from another tool. Returns null if the id isn't in this team or isn't visible to you.",
    inputSchema: getEventInput,
    groups: ['core'],
    run: async ({ scope }, { id }) => {
      const result = await scope.timeline.getEventWithFacts(id);
      if (!result) return { found: false };
      return {
        found: true,
        event_id: result.event.id,
        citation: artifactRefCitation({ kind: 'timeline_event', id: result.event.id }),
        occurred_at: result.event.occurredAt.toISOString(),
        source: result.event.source,
        author_user_id: result.event.authorUserId,
        sender: result.event.sender,
        resolved_sender_object: result.event.resolvedSenderObject,
        sender_resolution_status: result.event.senderResolutionStatus,
        content_text: fenceExternalContent(result.event.contentText, {
          source: result.event.source,
          eventId: result.event.id,
        }),
        has_audio: Boolean(result.event.contentAudioUrl),
        facts: result.facts.map((f) => ({
          fact_id: f.id,
          statement: f.statement,
          confidence: f.confidence,
        })),
        entities: result.entities.map((e) => ({
          entity_id: e.id,
          name: e.canonicalName,
          type: e.type,
        })),
      };
    },
  }),
  defineAgentTool({
    name: 'get_app_route',
    capability: 'read',
    description:
      'Read-only lookup for a known dashboard/help route id. Use when you already have a route id and need title, href, required role, guide text, and [route:<id>] citation. Does not read workspace data.',
    inputSchema: getAppRouteInput,
    groups: ['guide'],
    run: (_ctx, { routeId }) => {
      const route = getAppGuideRoute(routeId);
      if (!route) return Promise.resolve({ found: false });
      return Promise.resolve({
        found: true,
        route_id: route.id,
        citation: artifactRefCitation({ kind: 'route', id: route.id }),
        title: route.title,
        description: route.description,
        href: route.href,
        group: route.group,
        minimum_role: route.minRole,
        intents: route.intents,
        guide: route.guide,
        related_route_ids: route.relatedRouteIds ?? [],
      });
    },
  }),
  defineAgentTool({
    name: 'search_app_guide',
    capability: 'read',
    description:
      'Read-only search over Timeline dashboard routes and product guide snippets. Use for navigation/help questions like "where do I invite teammates?", "how do boards work?", or "where are integrations?". Returns route ids, hrefs, required role, guide snippets, and [route:<id>] citations. Does not search timeline data.',
    inputSchema: searchAppGuideInput,
    groups: ['guide'],
    run: (_ctx, input) => {
      const results = searchAppGuide(input.query, input.limit ?? 5);
      return Promise.resolve({
        count: results.length,
        results: results.map((route) => ({
          route_id: route.id,
          citation: route.citation,
          title: route.title,
          description: route.description,
          href: route.href,
          group: route.group,
          minimum_role: route.minRole,
          intents: route.intents,
          guide: route.guide,
          related_route_ids: route.relatedRouteIds ?? [],
          score: route.score,
        })),
      });
    },
  }),
];
