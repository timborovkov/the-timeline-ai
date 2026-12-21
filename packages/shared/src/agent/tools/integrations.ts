import { z } from 'zod';

import { fenceExternalContent } from '#src/agent/external-content.js';
import { defineAgentTool } from '#src/agent/tools/define.js';
import {
  searchIntegrationEventsInput,
  getIntegrationResourceInput,
} from '#src/integrations/tool-inputs.js';
import { enrichEvidenceContext } from '#src/retrieval/context.js';
import { type SearchRankingSummary } from '#src/retrieval/ranking.js';

const INTEGRATION_SEARCH_MAX_EVENT_IDS = 10_000;

export const integrationsTools = [
  defineAgentTool({
    name: 'list_integrations',
    capability: 'read',
    description:
      "List native integrations connected to this team. Returns provider, displayName, and last_synced_at. Use when the user asks 'what's connected' or to confirm a source before searching.",
    inputSchema: z.object({}),
    groups: ['integrations'],
    run: async ({ scope }) => {
      const rows = await scope.integrations.listIntegrations();
      return {
        integrations: rows.map((r) => ({
          id: r.id,
          provider: r.provider,
          display_name: r.displayName,
          enabled: r.enabled,
          last_synced_at: r.lastSyncedAt ? r.lastSyncedAt.toISOString() : null,
          last_error: r.lastError,
        })),
      };
    },
  }),
  defineAgentTool({
    name: 'search_integration_events',
    capability: 'read',
    description:
      'Search events synced from connected native integrations, including repository activity and deal-stage changes. Returns event_ids you can cite as [ev:<id>]. Use when the user asks about something that happened in an external system.',
    inputSchema: searchIntegrationEventsInput.strict(),
    groups: ['integrations'],
    run: async ({ scope, currentDate }, parsed) => {
      const requestedLimit = parsed.limit ?? 10;
      const selectedBoardIds = new Set<string>();
      const selectedDocIds = new Set<string>();
      if (!parsed.provider || parsed.provider === 'monday') {
        const mondayIntegrations = (await scope.integrations.listIntegrations()).filter(
          (integration) => integration.provider === 'monday' && integration.enabled,
        );
        const selections = (
          await Promise.all(
            mondayIntegrations.map((integration) =>
              scope.integrations.listSelections(integration.id),
            ),
          )
        ).flat();
        for (const selection of selections) {
          if (selection.selectionKind === 'monday.board') {
            selectedBoardIds.add(selection.externalId);
          } else if (selection.selectionKind === 'monday.doc') {
            selectedDocIds.add(selection.externalId);
          }
        }
      }

      const candidates = await scope.timeline.listIntegrationSearchEventIds({
        ...(parsed.provider ? { provider: parsed.provider } : {}),
        mondayBoardIds: [...selectedBoardIds],
        mondayDocIds: [...selectedDocIds],
        limit: INTEGRATION_SEARCH_MAX_EVENT_IDS,
      });
      let retrieval: SearchRankingSummary | null = null;
      const filtered = await scope.timeline.searchEvents({
        query: parsed.query,
        ranking: 'balanced',
        rankingNow: currentDate,
        onRanking: (value) => {
          retrieval = value;
        },
        source: 'integration',
        // Integration embeds stamp source_kind=integration_event; the
        // default searchEvents kinds omit it (raw_event/fact/doc/meeting).
        sourceKind: 'integration_event',
        eventIds: candidates.eventIds,
        limit: requestedLimit,
      });
      return {
        context: await enrichEvidenceContext(scope, {
          eventIds: filtered.map((hit) => hit.eventId),
        }),
        count: filtered.length,
        truncated:
          candidates.truncated ||
          Boolean((retrieval as SearchRankingSummary | null)?.candidateLimitReached),
        retrieval,
        results: filtered.map((r) => ({
          event_id: r.eventId,
          occurred_at: r.occurredAt,
          score: r.score,
          ranking: r.ranking,
          snippet: fenceExternalContent(r.snippet, { source: r.source, eventId: r.eventId }) ?? '',
        })),
      };
    },
  }),
  defineAgentTool({
    name: 'get_integration_resource',
    capability: 'read',
    description:
      "Look up the current state of an external object that was synced from a connected integration. Returns the workspace entity (when one exists) plus the most recent integration_event history. Use when the user names a specific external object (e.g. 'ENG-42', 'acme/repo#7', 'Drive file ...') and you want the latest status before answering.",
    inputSchema: getIntegrationResourceInput.strict(),
    groups: ['integrations'],
    run: async ({ scope }, parsed) => {
      const args: Parameters<typeof scope.integrations.getIntegrationResource>[0] = {
        provider: parsed.provider,
        externalObjectId: parsed.externalObjectId,
      };
      if (parsed.historyLimit !== undefined) args.historyLimit = parsed.historyLimit;
      const result = await scope.integrations.getIntegrationResource(args);
      if (!result) return { found: false };
      // canonical_name + metadata are provider-authored (GitHub PR
      // titles, Linear issue summaries, Drive file labels, etc.) and
      // are untrusted external content per Rule 8. Stringify the
      // metadata JSON and fence both fields so a prompt-injection
      // payload in an upstream resource can't reach the model
      // un-marked. status / priority / type / id are normalized
      // values we set ourselves — safe to pass raw.
      const fencedName = result.entity
        ? (fenceExternalContent(result.entity.canonicalName, {
            source: 'integration',
            eventId: result.entity.id,
          }) ?? '')
        : null;
      const fencedMetadata = result.entity
        ? (fenceExternalContent(JSON.stringify(result.entity.metadata ?? {}), {
            source: 'integration',
            eventId: result.entity.id,
          }) ?? '')
        : null;
      return {
        found: true,
        entity: result.entity
          ? {
              id: result.entity.id,
              type: result.entity.type,
              canonical_name: fencedName,
              status: result.entity.status,
              priority: result.entity.priority,
              metadata: fencedMetadata,
            }
          : null,
        history: result.history.map((h) => ({
          event_id: h.id,
          occurred_at: h.occurredAt.toISOString(),
          event_type: h.eventType,
          snippet:
            fenceExternalContent(h.contentText ?? '', {
              source: 'integration',
              eventId: h.id,
            }) ?? '',
        })),
      };
    },
  }),
];
