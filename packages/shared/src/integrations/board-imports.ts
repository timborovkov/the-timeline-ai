import { createHash } from 'node:crypto';

import {
  agentSuggestionItems,
  agentSuggestions,
  boardImportEffects,
  boardImportLinks,
  boardImportRules,
  boardItems,
  boardLanes,
  boards,
  entities,
  integrationSyncState,
  integrations,
  rawEvents,
  teamMembers,
  type Db,
} from '@timeline/db';
import { boardImportDefinition } from '@timeline/db/integration-providers';
import { and, arrayOverlaps, desc, eq, exists, inArray, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';

import { createBoardScope } from '#src/boards/index.js';
import { assertBoardObjectType, boardAcceptsObjectType } from '#src/boards/qualification-policy.js';
import { recordsForImport, type ImportRecord } from '#src/integrations/import-records.js';
import {
  boardImportSources,
  isBoardImportSource,
  lockBoardImports,
  readableImportSource,
  visibleImportSources,
} from '#src/integrations/import-sources.js';
import { githubClosingIssueKeys } from '#src/integrations/providers/github.js';
import { adminDecryptIntegrationTokens } from '#src/integrations/scope.js';
import { createObjectScope } from '#src/objects/index.js';
import type { TeamScopeCore } from '#src/team-scope-core.js';
import { rawEventIsActive } from '#src/visibility.js';

export const boardImportConfig = z.object({
  integrationId: z.uuid(),
  resource: z.string().min(1).max(400),
  boardId: z.uuid(),
  projectId: z.uuid().nullable().default(null),
  issues: z.boolean().default(false),
  merges: z.boolean().default(false),
  history: z.boolean().default(false),
  matchSearch: z.record(z.string().max(400), z.string().trim().min(2).max(100)).optional(),
  stageLanes: z.record(z.string(), z.uuid()).default({}),
});
type Config = z.output<typeof boardImportConfig>;
type Rule = typeof boardImportRules.$inferSelect;
type Link = typeof boardImportLinks.$inferSelect;
interface Candidate {
  id: string;
  name: string;
  status?: string;
}
export interface BoardImportPreviewRow {
  key: string;
  title: string;
  kind: string;
  action: 'Create' | 'Link to existing' | 'Review possible matches' | 'Skipped';
  reason: string;
  candidates: Candidate[];
  target: string | null;
  matched?: Candidate;
  nextStatus?: string;
  searchAvailable?: boolean;
  createOption?: 'separate' | 'completed';
  eventId: string;
}
function eligible(
  record: ImportRecord,
  rule: Pick<Rule, 'importIssues' | 'mergedPrs' | 'mergesSince'>,
) {
  if (record.kind === 'issue') return rule.importIssues;
  if (record.kind === 'pr')
    return rule.mergedPrs && record.mergedAt && record.mergedAt >= rule.mergesSince;
  return true;
}

export function createBoardImportScope(db: Db, core: TeamScopeCore) {
  const { teamId, userId } = core;
  async function source(query: Db, config: Config) {
    const selected = (
      await boardImportSources(query, teamId, { integrationId: config.integrationId })
    ).find((s) => s.resource === config.resource && isBoardImportSource(s));
    if (!selected?.account) throw new Error('Select an active team-visible source.');
    return { ...selected, account: selected.account };
  }
  async function context(query: Db, config: Config) {
    const s = await source(query, config);
    const [board] = await query
      .select()
      .from(boards)
      .where(
        and(
          eq(boards.teamId, teamId),
          eq(boards.id, config.boardId),
          isNull(boards.archivedAt),
          or(eq(boards.isShared, true), eq(boards.createdBy, userId)),
        ),
      )
      .for('share');
    if (board)
      assertBoardObjectType(
        board,
        boardImportDefinition(s.provider)?.flow === 'pipeline' ? 'deal' : 'task',
      );
    if (!board) throw new Error('Destination board is unavailable.');
    const lanes = await query
      .select()
      .from(boardLanes)
      .where(
        and(
          eq(boardLanes.teamId, teamId),
          eq(boardLanes.boardId, board.id),
          isNull(boardLanes.archivedAt),
        ),
      );
    if (
      s.provider === 'github' &&
      ((!config.issues && !config.merges) || (config.merges && !config.projectId))
    )
      throw new Error('Select a GitHub import option and a project for merged work.');
    if (
      boardImportDefinition(s.provider)?.flow === 'pipeline' &&
      (config.issues || config.merges || config.projectId)
    )
      throw new Error('Invalid pipeline options.');
    if (
      s.provider === 'linear' &&
      (config.merges || config.projectId || config.history || Object.keys(config.stageLanes).length)
    )
      throw new Error('Linear team imports sync issue status only.');
    if (config.projectId) {
      const [project] = await query
        .select({ id: entities.id })
        .from(entities)
        .where(
          and(
            eq(entities.teamId, teamId),
            eq(entities.id, config.projectId),
            eq(entities.type, 'project'),
            isNull(entities.archivedAt),
            isNull(entities.mergedIntoId),
          ),
        )
        .for('share');
      if (!project) throw new Error('Destination project is unavailable.');
    }
    const condition = and(
      eq(boardImportRules.teamId, teamId),
      isNull(boardImportRules.retiredAt),
      eq(boardImportRules.provider, s.provider),
      eq(boardImportRules.externalAccountId, s.account),
      eq(boardImportRules.resourceId, s.resource),
    );

    const [existing] = await query.select().from(boardImportRules).where(condition);
    if (existing && existing.boardId !== board.id)
      throw new Error('This source already syncs to another board.');
    return { s, board, lanes, existing };
  }
  async function observations(
    query: Db,
    config: { integrationId: string; resource?: string },
    provider: string,
    issueIds?: string[],
  ) {
    if (issueIds && !issueIds.length) return [];
    const metadata = rawEvents.sourceMetadata;
    const rows = await query
      .selectDistinctOn([sql`${metadata}->>'external_object_id'`], {
        id: rawEvents.id,
        occurredAt: rawEvents.occurredAt,
        sourceMetadata: metadata,
      })
      .from(rawEvents)
      .where(
        and(
          eq(rawEvents.teamId, teamId),
          eq(rawEvents.source, 'integration'),
          eq(rawEvents.visibility, 'team'),
          rawEventIsActive(),
          sql`${metadata}->>'provider'=${provider} and ${metadata}->>'integration_id'=${config.integrationId}`,
          issueIds ? inArray(sql<string>`${metadata}->>'external_object_id'`, issueIds) : undefined,
          provider === 'github'
            ? sql`${metadata}->'github'->>'repo'=${config.resource} and ${metadata}->>'event_type' in ('pr.merged','issue.reopened','issue.closed','issue.updated')`
            : provider === 'linear'
              ? sql`${metadata} #>> '{linear,kind}'='issue'`
              : sql`${metadata}->${provider}::text->>'pipeline_id'=${config.resource}`,
        ),
      )
      .orderBy(
        sql`${metadata}->>'external_object_id'`,
        desc(rawEvents.occurredAt),
        desc(rawEvents.createdAt),
        desc(rawEvents.id),
      );
    const records = new Map<string, ImportRecord>();
    for (const record of rows.flatMap(recordsForImport)) {
      // Linear issues can move between teams. Choose the latest observation across the
      // connection before filtering by team so an old team cannot import a departed issue.
      if (config.resource !== undefined && record.resource !== config.resource) continue;
      const old = records.get(record.key);
      if (!old || old.sourceAt < record.sourceAt) records.set(record.key, record);
    }
    return [...records.values()].sort(
      (a, b) =>
        Number(a.kind !== 'company') - Number(b.kind !== 'company') ||
        Number(a.kind === 'pr') - Number(b.kind === 'pr') ||
        a.key.localeCompare(b.key),
    );
  }
  async function resolveMergedWork(
    query: Db,
    integrationId: string,
    records: ImportRecord[],
    links: Link[],
  ) {
    const prs = records.filter(
      (r) => r.kind === 'pr' && !r.closingIssues && !links.some((l) => l.recordKey === r.key),
    );
    if (!prs.length) return;
    const [integration] = await query
      .select()
      .from(integrations)
      .where(
        and(
          eq(integrations.teamId, teamId),
          eq(integrations.id, integrationId),
          eq(integrations.provider, 'github'),
          eq(integrations.enabled, true),
        ),
      );
    if (!integration) return;
    const tokens = await adminDecryptIntegrationTokens(query, integration);
    if (!tokens) return;
    for (const record of prs) {
      const number = Number(record.aliases[0]?.split('#').at(-1));
      if (Number.isSafeInteger(number) && number > 0) {
        try {
          record.closingIssues = await githubClosingIssueKeys(tokens, record.resource, number);
        } catch {
          /* Leave this PR pending until its closing references can be verified. */
        }
      }
    }
  }
  async function previewRows(
    query: Db,
    records: ImportRecord[],
    rule: Pick<Rule, 'stageLanes' | 'provider' | 'externalAccountId' | 'importIssues'>,
    links: Link[],
  ) {
    const rows: BoardImportPreviewRow[] = [];
    for (const record of records) {
      const own = links.find((l) => l.recordKey === record.key);
      const entry: BoardImportPreviewRow = {
        key: record.key,
        title: record.title,
        kind: record.kind,
        action: 'Create',
        reason: '',
        target: null,
        eventId: record.eventId,
        candidates: [],
      };
      rows.push(entry);
      if (own) {
        entry.target = own.entityId;
        entry.action = own.state === 'unlinked' ? 'Skipped' : 'Link to existing';
        entry.reason =
          own.state === 'unlinked'
            ? 'Sync stopped'
            : !record.active && record.kind === 'issue'
              ? 'Issue removed from Linear'
              : 'Previously linked';
      } else if (!record.active) {
        entry.action = 'Skipped';
        entry.reason =
          record.kind === 'issue' ? 'Issue removed from Linear' : 'Outside the selected pipeline';
      }
      if (entry.action === 'Skipped') continue;
      if (record.stage && !rule.stageLanes[record.stage]) {
        entry.action = 'Review possible matches';
        entry.reason = 'Map the source stage to a lane';
        continue;
      }
      if (own) continue;
      if (record.kind === 'pr' && !record.closingIssues) {
        entry.action = 'Review possible matches';
        entry.reason = 'Awaiting confirmed issue links from GitHub';
        continue;
      }
      if (record.kind === 'pr' && record.closingIssues?.length) {
        const linked = links.filter(
          (link) => link.state !== 'unlinked' && record.closingIssues?.includes(link.recordKey),
        );
        const hits = linked.length
          ? await query
              .select({ entityId: entities.id })
              .from(boardImportLinks)
              .innerJoin(rawEvents, eq(rawEvents.id, boardImportLinks.sourceEventId))
              .innerJoin(entities, eq(entities.id, boardImportLinks.entityId))
              .where(
                and(
                  eq(boardImportLinks.teamId, teamId),
                  eq(rawEvents.teamId, teamId),
                  eq(rawEvents.visibility, 'team'),
                  rawEventIsActive(),
                  eq(entities.teamId, teamId),
                  isNull(entities.mergedIntoId),
                  isNull(entities.archivedAt),
                  inArray(
                    boardImportLinks.id,
                    linked.map((link) => link.id),
                  ),
                ),
              )
          : [];
        if (
          hits.length === record.closingIssues.length &&
          new Set(hits.map((l) => l.entityId)).size === 1 &&
          hits[0]
        ) {
          entry.target = hits[0].entityId;
          entry.action = 'Link to existing';
          entry.reason = 'Linked GitHub issue';
        } else {
          entry.action = 'Review possible matches';
          entry.reason = 'Review linked issues';
          if (!hits.length && !rule.importIssues) {
            entry.reason = 'No linked task for the closing issues';
            entry.createOption = 'completed';
          }
          if (hits.length)
            entry.candidates = await query
              .select({ id: entities.id, name: entities.canonicalName })
              .from(entities)
              .where(
                and(
                  eq(entities.teamId, teamId),
                  inArray(
                    entities.id,
                    hits.map((l) => l.entityId),
                  ),
                  isNull(entities.archivedAt),
                  isNull(entities.mergedIntoId),
                ),
              );
        }
        continue;
      }
      if (record.type === 'company' || record.type === 'deal') {
        const identities = await query
          .selectDistinct({ id: entities.id, name: entities.canonicalName })
          .from(boardImportLinks)
          .innerJoin(boardImportRules, eq(boardImportRules.id, boardImportLinks.ruleId))
          .innerJoin(boards, eq(boards.id, boardImportRules.boardId))
          .innerJoin(entities, eq(entities.id, boardImportLinks.entityId))
          .innerJoin(rawEvents, eq(rawEvents.id, boardImportLinks.sourceEventId))
          .where(
            and(
              eq(boardImportLinks.teamId, teamId),
              eq(boardImportRules.provider, rule.provider),
              eq(boardImportRules.externalAccountId, rule.externalAccountId),
              eq(boardImportLinks.recordKey, record.key),
              inArray(boardImportLinks.state, ['active', 'paused']),
              eq(rawEvents.visibility, 'team'),
              rawEventIsActive(),
              or(eq(boards.isShared, true), eq(boards.createdBy, userId)),
              isNull(entities.archivedAt),
              isNull(entities.mergedIntoId),
            ),
          );
        if (identities.length === 1 && identities[0]) {
          entry.action = 'Link to existing';
          entry.reason = 'Previously matched in this account';
          entry.target = identities[0].id;
          continue;
        }
        if (identities.length) {
          entry.action = 'Review possible matches';
          entry.candidates = identities;
          entry.reason = 'Choose the existing record';
          continue;
        }
      }
      if (record.linearIssueId) {
        const matches = await query
          .select({
            id: entities.id,
            name: entities.canonicalName,
            archivedAt: entities.archivedAt,
          })
          .from(entities)
          .where(
            and(
              eq(entities.teamId, teamId),
              eq(entities.type, 'task'),
              isNull(entities.mergedIntoId),
              or(
                sql`${entities.metadata}->>'integration_provider'='linear' and ${entities.metadata}->>'integration_external_id'=${record.linearIssueId}`,
                exists(
                  query
                    .select({ id: boardImportLinks.id })
                    .from(boardImportLinks)
                    .innerJoin(boardImportRules, eq(boardImportRules.id, boardImportLinks.ruleId))
                    .innerJoin(boards, eq(boards.id, boardImportRules.boardId))
                    .innerJoin(rawEvents, eq(rawEvents.id, boardImportLinks.sourceEventId))
                    .where(
                      and(
                        eq(boardImportLinks.entityId, entities.id),
                        eq(boardImportLinks.teamId, teamId),
                        eq(boardImportRules.provider, rule.provider),
                        eq(boardImportRules.externalAccountId, rule.externalAccountId),
                        eq(boardImportLinks.recordKey, record.key),
                        readableImportSource(userId),
                      ),
                    ),
                ),
              ),
            ),
          )
          .orderBy(entities.id);
        if (matches.length) {
          entry.candidates = matches
            .filter((m) => !m.archivedAt)
            .map(({ id, name }) => ({ id, name }));
          if (!entry.candidates.length) {
            entry.action = 'Skipped';
            entry.reason = 'Restore the archived Linear task to link it';
          } else if (entry.candidates.length === 1 && entry.candidates[0]) {
            entry.action = 'Link to existing';
            entry.reason = 'Same Linear issue ID';
            entry.target = entry.candidates[0].id;
            entry.candidates = [];
          } else {
            entry.action = 'Review possible matches';
            entry.reason = 'Choose the task linked to this Linear issue';
          }
          continue;
        }
      }
      const needles = [
        ...new Set([record.title, ...record.aliases].map((name) => name.toLowerCase())),
      ];
      const aliases = sql.join(
        needles.map((n) => sql`${n}`),
        sql`,`,
      );

      const candidates = await query
        .select({ id: entities.id, name: entities.canonicalName })
        .from(entities)
        .where(
          and(
            eq(entities.teamId, teamId),
            eq(entities.type, record.type),
            isNull(entities.archivedAt),
            isNull(entities.mergedIntoId),
            or(
              inArray(sql<string>`lower(${entities.canonicalName})`, needles),
              sql`${entities.metadata}->>'integration_provider'=${rule.provider} and lower(${entities.metadata}->>'integration_external_id') in (${aliases})`,
              sql`exists (select 1 from jsonb_array_elements_text(${entities.aliases}) a where lower(a) in (${sql.join(
                needles.map((n) => sql`${n}`),
                sql`,`,
              )}))`,
            ),
          ),
        )
        .orderBy(entities.id)
        .limit(20);
      const [pending] =
        record.type === 'task'
          ? await query
              .select({ id: agentSuggestionItems.id })
              .from(agentSuggestionItems)
              .innerJoin(
                agentSuggestions,
                eq(agentSuggestionItems.suggestionId, agentSuggestions.id),
              )
              .where(
                and(
                  eq(agentSuggestions.teamId, teamId),
                  eq(agentSuggestions.visibility, 'team'),
                  eq(agentSuggestionItems.teamId, teamId),
                  eq(agentSuggestionItems.operation, 'create'),
                  eq(agentSuggestionItems.targetKind, 'task'),
                  eq(agentSuggestionItems.status, 'pending'),
                  or(
                    inArray(
                      sql<string>`lower(coalesce(${agentSuggestionItems.proposedPayload}->>'canonicalName',${agentSuggestionItems.title}))`,
                      needles,
                    ),
                    sql`exists (select 1 from jsonb_array_elements_text(case when jsonb_typeof(${agentSuggestionItems.proposedPayload}->'aliases')='array' then ${agentSuggestionItems.proposedPayload}->'aliases' else '[]'::jsonb end) a where lower(a) in (${aliases}))`,
                  ),
                ),
              )
              .limit(1)
          : [];
      if (candidates.length || pending) {
        entry.action = 'Review possible matches';
        entry.candidates = candidates;
        if (!pending) entry.createOption = 'separate';
        entry.reason = pending ? 'A task is awaiting approval' : 'Confirm the matching record';
      } else if (
        await query
          .select({ id: entities.id })
          .from(entities)
          .where(
            and(
              eq(entities.teamId, teamId),
              eq(entities.type, record.type),
              isNull(entities.mergedIntoId),
              sql`${entities.archivedAt} is not null and lower(${entities.canonicalName})=lower(${record.title})`,
            ),
          )
          .limit(1)
          .then((rows) => rows.length > 0)
      ) {
        entry.action = 'Skipped';
        entry.reason = 'An archived record uses this name. Restore it to link it.';
      } else if (
        rows.some(
          (other) =>
            other !== entry &&
            other.kind === entry.kind &&
            other.title.toLowerCase() === entry.title.toLowerCase() &&
            other.action === 'Create',
        )
      ) {
        entry.action = 'Review possible matches';
        entry.reason = 'Review after the other record with this name has been imported';
      }
    }
    return rows;
  }
  async function prepare(query: Db, config: Config) {
    const ctx = await context(query, config);
    const { existing } = ctx;
    const rule = {
      provider: ctx.s.provider,
      externalAccountId: ctx.s.account,
      importIssues: ctx.s.provider === 'linear' || config.issues,
      mergedPrs: config.merges,
      mergesSince: config.history
        ? new Date(0)
        : existing?.mergedPrs && existing.mergesSince.getTime() > 0
          ? existing.mergesSince
          : new Date(),
      stageLanes: config.stageLanes,
    };
    const all = await observations(query, config, ctx.s.provider);
    const records = all.filter((record) => eligible(record, rule));
    const links = existing
      ? await query
          .select()
          .from(boardImportLinks)
          .where(and(eq(boardImportLinks.ruleId, existing.id), eq(boardImportLinks.teamId, teamId)))
      : [];
    await resolveMergedWork(query, config.integrationId, records, links);
    const rows = await previewRows(query, records, rule, links);
    const targetIds = rows.flatMap((row) =>
      row.action === 'Skipped'
        ? []
        : [...(row.target ? [row.target] : []), ...row.candidates.map((candidate) => candidate.id)],
    );
    const matches = targetIds.length
      ? await query
          .select({ id: entities.id, name: entities.canonicalName, status: entities.status })
          .from(entities)
          .where(
            and(
              eq(entities.teamId, teamId),
              inArray(entities.id, targetIds),
              isNull(entities.archivedAt),
              isNull(entities.mergedIntoId),
            ),
          )
      : [];
    const owners = targetIds.length
      ? await query
          .select({
            id: boardImportLinks.id,
            field: boardImportLinks.field,
            entityId: boardImportLinks.entityId,
          })
          .from(boardImportLinks)
          .innerJoin(boardImportRules, eq(boardImportRules.id, boardImportLinks.ruleId))
          .where(
            and(
              eq(boardImportLinks.teamId, teamId),
              eq(boardImportLinks.state, 'active'),
              inArray(boardImportLinks.entityId, targetIds),
              or(
                eq(boardImportLinks.field, 'status'),
                and(
                  eq(boardImportLinks.field, 'lane'),
                  eq(boardImportRules.boardId, config.boardId),
                ),
              ),
            ),
          )
      : [];
    const byId = new Map(matches.map((match) => [match.id, match]));
    for (const [i, record] of records.entries()) {
      const row = rows[i];
      if (!row) continue;
      const field =
        record.kind === 'deal'
          ? 'lane'
          : record.kind === 'issue' || (record.kind === 'pr' && !record.closingIssues?.length)
            ? 'status'
            : null;
      const own = links.find((link) => link.recordKey === record.key);
      const occupied = new Set(
        owners
          .filter((owner) => owner.field === field && owner.id !== own?.id)
          .map((owner) => owner.entityId),
      );
      if (record.active && own?.state === 'paused' && occupied.has(own.entityId)) {
        row.action = 'Review possible matches';
        row.reason = 'Paused · another source controls this field';
        row.candidates = [];
        continue;
      }
      if (
        row.action !== 'Skipped' &&
        !own &&
        (occupied.has(row.target ?? '') || row.candidates.some((c) => occupied.has(c.id)))
      ) {
        const fieldName = field === 'lane' ? 'lane' : 'status';
        const occupiedMatch = [row.target, ...row.candidates.map((candidate) => candidate.id)].find(
          (id) => id && occupied.has(id),
        );
        const name = occupiedMatch ? byId.get(occupiedMatch)?.name : undefined;
        row.reason = (name ?? 'A matching record') + ' already has a synced ' + fieldName;
        row.candidates = row.candidates.filter((c) => !occupied.has(c.id));
        row.target = null;
        row.action = 'Review possible matches';
        row.createOption = 'separate';
        row.searchAvailable = true;
        const search = config.matchSearch?.[row.key];
        if (search) {
          row.candidates = await query
            .select({ id: entities.id, name: entities.canonicalName, status: entities.status })
            .from(entities)
            .where(
              and(
                eq(entities.teamId, teamId),
                eq(entities.type, record.type),
                isNull(entities.archivedAt),
                isNull(entities.mergedIntoId),
                sql`strpos(lower(${entities.canonicalName}), lower(${search})) > 0`,
                sql`not ${exists(
                  query
                    .select({ id: boardImportLinks.id })
                    .from(boardImportLinks)
                    .innerJoin(boardImportRules, eq(boardImportRules.id, boardImportLinks.ruleId))
                    .where(
                      and(
                        eq(boardImportLinks.teamId, teamId),
                        eq(boardImportLinks.entityId, entities.id),
                        eq(boardImportLinks.state, 'active'),
                        field === 'lane'
                          ? and(
                              eq(boardImportLinks.field, 'lane'),
                              eq(boardImportRules.boardId, config.boardId),
                            )
                          : eq(boardImportLinks.field, 'status'),
                      ),
                    ),
                )}`,
              ),
            )
            .orderBy(entities.canonicalName, entities.id)
            .limit(20);
        }
      }
      const match = row.target ? byId.get(row.target) : undefined;
      if (match && row.action !== 'Skipped') row.matched = match;
      row.candidates = row.candidates.flatMap((candidate) =>
        candidate.status ? candidate : (byId.get(candidate.id) ?? []),
      );
      if (
        row.action !== 'Skipped' &&
        record.active &&
        record.status &&
        (record.kind === 'issue' ||
          (record.kind === 'pr' &&
            (!record.closingIssues?.length || row.createOption === 'completed') &&
            !links.some((link) => link.recordKey === record.key)))
      )
        row.nextStatus = record.status;
      if (
        record.kind === 'pr' &&
        record.closingIssues?.length === 1 &&
        row.reason === 'Review linked issues' &&
        records.some((r) => r.key === record.closingIssues?.[0])
      ) {
        row.reason = 'Uses the linked issue’s task once its match is resolved';
      } else if (
        record.kind === 'deal' &&
        row.action === 'Create' &&
        rows.some(
          (other) =>
            record.companies.includes(other.key) && other.action === 'Review possible matches',
        )
      ) {
        row.reason = 'Created after the associated company is matched';
      }
    }
    const [syncState] =
      boardImportDefinition(ctx.s.provider)?.flow === 'pipeline'
        ? await query
            .select({ cursor: integrationSyncState.cursor })
            .from(integrationSyncState)
            .where(
              and(
                eq(integrationSyncState.integrationId, config.integrationId),
                eq(integrationSyncState.resourceType, ctx.s.kind + ':' + config.resource),
              ),
            )
        : [];
    const catalog = z
      .object({ stages: z.record(z.string(), z.string()) })
      .safeParse(syncState?.cursor);
    const stages = catalog.success
      ? catalog.data.stages
      : Object.fromEntries(
          all.flatMap((r) => (r.stage ? [[r.stage, r.stageLabel ?? r.stage]] : [])),
        );
    const revision = createHash('sha256')
      .update(JSON.stringify([config, existing?.id, rows, stages]))
      .digest('hex');
    return { ...ctx, rule, records, links, rows, revision, stages };
  }
  async function applyRecord(
    query: Db,
    txCore: TeamScopeCore,
    rule: Rule,
    record: ImportRecord,
    entry: BoardImportPreviewRow,
    links: Link[],
    choice?: string,
  ) {
    const own = links.find((l) => l.recordKey === record.key);
    if (own && (own.state === 'unlinked' || own.sourceAt > record.sourceAt)) return;
    if (
      own?.sourceAt.getTime() === record.sourceAt.getTime() &&
      own.sourceEventId !== record.eventId
    ) {
      const [latest] = await query
        .select({ id: rawEvents.id })
        .from(rawEvents)
        .where(
          and(
            eq(rawEvents.teamId, teamId),
            inArray(rawEvents.id, [own.sourceEventId, record.eventId]),
          ),
        )
        .orderBy(desc(rawEvents.createdAt), desc(rawEvents.id))
        .limit(1);
      if (latest?.id !== record.eventId) return;
    }
    if (own?.state === 'active' && own.sourceEventId === record.eventId && record.kind !== 'deal')
      return;
    if (entry.action === 'Skipped') return;
    if (!record.active) {
      if (own) {
        const patch = { state: 'paused', sourceAt: record.sourceAt, sourceEventId: record.eventId };
        await query.update(boardImportLinks).set(patch).where(eq(boardImportLinks.id, own.id));
        Object.assign(own, patch);
      }
      return;
    }
    const matchedCompanies: Link[] = [];
    const missingCompanies: string[] = [];
    for (const key of record.companies) {
      const company = links.find((l) => l.recordKey === key && l.state === 'active');
      if (company) matchedCompanies.push(company);
      else missingCompanies.push(key);
    }
    if (!own && missingCompanies.length) return missingCompanies;
    if (
      entry.action === 'Review possible matches' &&
      !entry.candidates.some((c) => c.id === choice) &&
      !(entry.createOption && choice === 'create')
    )
      return;
    const objectScope = createObjectScope(query, txCore);
    const boardScope = createBoardScope({ db: query, scope: txCore, objects: objectScope });
    const actor = { kind: 'system' as const, userId };
    const existingId = entry.target ?? entry.candidates.find((c) => c.id === choice)?.id;
    let canonicalName =
      choice === 'create' && entry.createOption !== 'completed'
        ? record.title + ' (' + rule.provider + ' ' + record.key + ')'
        : record.title;
    if (
      existingId &&
      (record.kind === 'issue' ||
        (record.kind === 'pr' && !record.closingIssues?.length) ||
        record.kind === 'deal')
    ) {
      const [other] = await query
        .select({ id: boardImportLinks.id })
        .from(boardImportLinks)
        .innerJoin(boardImportRules, eq(boardImportRules.id, boardImportLinks.ruleId))
        .where(
          and(
            eq(boardImportLinks.teamId, teamId),
            eq(boardImportLinks.entityId, existingId),
            eq(boardImportLinks.state, 'active'),
            record.kind === 'deal'
              ? and(eq(boardImportRules.boardId, rule.boardId), eq(boardImportLinks.field, 'lane'))
              : eq(boardImportLinks.field, 'status'),
          ),
        );
      if (other && other.id !== own?.id) return;
    }
    if (!existingId) {
      const [collision] = await query
        .select({ id: entities.id })
        .from(entities)
        .where(
          and(
            eq(entities.teamId, teamId),
            eq(entities.type, record.type),
            isNull(entities.mergedIntoId),
            sql`lower(${entities.canonicalName})=lower(${canonicalName})`,
          ),
        )
        .limit(1);
      if (collision && entry.createOption === 'completed' && choice === 'create') {
        canonicalName += ' (' + rule.provider + ' ' + record.key + ')';
        const duplicate = await query
          .select({ id: entities.id })
          .from(entities)
          .where(
            and(
              eq(entities.teamId, teamId),
              eq(entities.type, record.type),
              isNull(entities.mergedIntoId),
              sql`lower(${entities.canonicalName})=lower(${canonicalName})`,
            ),
          )
          .limit(1);
        if (duplicate.length) return;
      } else if (collision) return;
    }
    const entity = existingId
      ? (
          await query
            .select({
              id: entities.id,
              type: entities.type,
              status: entities.status,
              archivedAt: entities.archivedAt,
            })
            .from(entities)
            .where(
              and(
                eq(entities.teamId, teamId),
                eq(entities.id, existingId),
                isNull(entities.mergedIntoId),
              ),
            )
            .for('update')
        )[0]
      : await objectScope.createObject({
          type: record.type,
          canonicalName,
          ...(record.status ? { status: record.status } : {}),
          aliases: record.aliases,
          ...(record.type === 'task' && rule.projectId ? { parentObjectId: rule.projectId } : {}),
          actor,
        });
    if (entity?.type !== record.type || entity.archivedAt) return;
    let itemId = own?.itemId ?? null;
    const lane = record.stage ? rule.stageLanes[record.stage] : undefined;
    if (record.type !== 'company' && (!itemId || record.kind === 'deal')) {
      const [existing] = await query
        .select({ id: boardItems.id })
        .from(boardItems)
        .where(
          and(
            eq(boardItems.teamId, teamId),
            eq(boardItems.boardId, rule.boardId),
            eq(boardItems.entityId, entity.id),
            isNull(boardItems.archivedAt),
          ),
        )
        .for('update');
      // Removing a card leaves the object intact. Resume its lane sync on the
      // live replacement, without recreating a card the user removed.
      if (own?.itemId && !existing) {
        await query
          .update(boardImportLinks)
          .set({ state: 'paused' })
          .where(eq(boardImportLinks.id, own.id));
        own.state = 'paused';
        return;
      }
      itemId =
        existing?.id ??
        (
          await boardScope.addBoardItem(rule.boardId, {
            entityId: entity.id,
            ...(lane ? { laneId: lane } : {}),
            actor,
          })
        ).id;
    }
    const field =
      record.kind === 'issue' ? 'status' : record.kind === 'deal' ? 'lane' : 'reference';
    let link = own;
    if (!link) {
      [link] = await query
        .insert(boardImportLinks)
        .values({
          teamId,
          ruleId: rule.id,
          recordKey: record.key,
          field,
          entityId: entity.id,
          itemId,
          sourceAt: record.sourceAt,
          sourceEventId: record.eventId,
          sourceUrl: record.url,
          state: 'active',
        })
        .returning();
      if (!link) throw new Error('Could not link imported record');
      links.push(link);
    }
    if (link.itemId !== itemId) {
      await query.update(boardImportLinks).set({ itemId }).where(eq(boardImportLinks.id, link.id));
      link.itemId = itemId;
    }
    await query.execute(sql`select set_config('timeline.import_link',${link.id},true)`);
    if (
      (record.kind === 'issue' ||
        (record.kind === 'pr' && !own && !record.closingIssues?.length)) &&
      record.status &&
      entity.status !== record.status
    )
      await objectScope.updateObject(entity.id, { status: record.status }, actor);
    if (itemId && lane) {
      const [item] = await query
        .select({ lane: boardItems.laneId })
        .from(boardItems)
        .where(
          and(
            eq(boardItems.teamId, teamId),
            eq(boardItems.id, itemId),
            isNull(boardItems.archivedAt),
          ),
        );
      if (item && item.lane !== lane)
        await boardScope.updateBoardItem(itemId, { laneId: lane }, actor);
    }
    for (const company of matchedCompanies) {
      await objectScope.addRelationship({
        fromEntityId: entity.id,
        toEntityId: company.entityId,
        kind: 'related',
        actorUserId: userId,
        actor,
      });
    }
    const patch = {
      state: 'active',
      sourceEventId: record.eventId,
      sourceAt: record.sourceAt,
      sourceUrl: record.url,
    };
    await query.update(boardImportLinks).set(patch).where(eq(boardImportLinks.id, link.id));
    Object.assign(link, patch);
    return missingCompanies;
  }

  async function apply(
    query: Db,
    txCore: TeamScopeCore,
    rule: Rule,
    record: ImportRecord,
    entry: BoardImportPreviewRow,
    links: Link[],
    choice?: string,
  ) {
    const missingCompanies = await applyRecord(query, txCore, rule, record, entry, links, choice);
    const link = links.find((l) => l.recordKey === record.key);
    const state =
      link?.state === 'unlinked' ||
      entry.action === 'Skipped' ||
      (link && link.sourceAt > record.sourceAt)
        ? 'skipped'
        : link?.sourceEventId === record.eventId &&
            (link.state === 'active' || !record.active) &&
            !missingCompanies?.length
          ? 'applied'
          : 'waiting';
    const values = {
      state,
      entityId: link?.entityId ?? null,
      waitingOn:
        state === 'waiting'
          ? [...(record.closingIssues ?? []), ...(missingCompanies ?? record.companies)]
          : [],
    };
    await query
      .insert(boardImportEffects)
      .values({
        teamId,
        ruleId: rule.id,
        recordKey: record.key,
        sourceEventId: record.eventId,
        ...values,
      })
      .onConflictDoUpdate({
        target: [
          boardImportEffects.ruleId,
          boardImportEffects.recordKey,
          boardImportEffects.sourceEventId,
        ],
        set: values,
        setWhere: eq(boardImportEffects.state, 'waiting'),
      });
    return state;
  }
  async function transaction<T>(work: (query: Db, txCore: TeamScopeCore) => Promise<T>) {
    const effects: NonNullable<TeamScopeCore['postCommitEffects']> = [];
    const authorizedRole = await core.requireMembership('admin');
    if (authorizedRole !== 'owner' && authorizedRole !== 'admin')
      throw new Error('An active team admin is required.');
    const result = await db.transaction(async (tx) => {
      const query = tx as unknown as Db;
      await lockBoardImports(query, teamId);
      const [role] = await tx
        .select({ role: teamMembers.role })
        .from(teamMembers)
        .where(
          and(
            eq(teamMembers.teamId, teamId),
            eq(teamMembers.userId, userId),
            isNull(teamMembers.removedAt),
            inArray(teamMembers.role, ['owner', 'admin']),
          ),
        )
        .for('share');
      if (!role) throw new Error('An active team admin is required.');
      return work(query, {
        ...core,
        requireMembership: (minRole) => {
          if (minRole === 'owner' && role.role !== 'owner') throw new Error('Owner role required');
          return Promise.resolve(role.role);
        },
        postCommitEffects: effects,
        postCommitDb: db,
      });
    });
    for (const effect of effects) await effect();
    return result;
  }
  async function activeIntegration(query: Db, integrationId: string) {
    const [integration] = await query
      .select()
      .from(integrations)
      .where(
        and(
          eq(integrations.teamId, teamId),
          eq(integrations.id, integrationId),
          eq(integrations.enabled, true),
        ),
      )
      .for('share');
    return integration?.externalAccountId
      ? { ...integration, externalAccountId: integration.externalAccountId }
      : null;
  }
  async function destinationReady(query: Db, rule: Rule, lock?: 'share') {
    const boardQuery = query
      .select()
      .from(boards)
      .where(
        and(
          eq(boards.teamId, teamId),
          eq(boards.id, rule.boardId),
          isNull(boards.archivedAt),
          or(eq(boards.isShared, true), eq(boards.createdBy, userId)),
        ),
      );
    const [destination] = await (lock ? boardQuery.for(lock) : boardQuery);
    if (!destination) return false;
    const allowedType = boardImportDefinition(rule.provider)?.flow === 'pipeline' ? 'deal' : 'task';
    if (!boardAcceptsObjectType(destination, allowedType)) return false;
    if (!rule.projectId) return true;
    const projectQuery = query
      .select({ id: entities.id })
      .from(entities)
      .where(
        and(
          eq(entities.teamId, teamId),
          eq(entities.id, rule.projectId),
          eq(entities.type, 'project'),
          isNull(entities.archivedAt),
          isNull(entities.mergedIntoId),
        ),
      );
    const [project] = await (lock ? projectQuery.for(lock) : projectQuery);
    return Boolean(project);
  }
  // GitHub is asked for closing references before any transaction opens, so a slow
  // response never holds the board import locks. Results are keyed by record.
  async function fetchClosingIssues(
    integrationId: string,
    ruleId: string,
    records: ImportRecord[],
  ) {
    const prs = records.filter((r) => r.kind === 'pr' && !r.closingIssues);
    const resolved = new Map<ImportRecord, string[]>();
    if (!prs.length) return resolved;
    const links = await db
      .select()
      .from(boardImportLinks)
      .where(
        and(
          eq(boardImportLinks.teamId, teamId),
          eq(boardImportLinks.ruleId, ruleId),
          inArray(
            boardImportLinks.recordKey,
            prs.map((r) => r.key),
          ),
        ),
      );
    const copies = prs.map((record) => ({ ...record }));
    await resolveMergedWork(db, integrationId, copies, links);
    copies.forEach((copy, i) => {
      const record = prs[i];
      if (record && copy.closingIssues) resolved.set(record, copy.closingIssues);
    });
    return resolved;
  }
  return {
    async handledEvents(eventIds: string[]) {
      await core.requireMembership();
      if (!eventIds.length) return [];
      const rows = await db
        .selectDistinct({ id: boardImportEffects.sourceEventId })
        .from(boardImportEffects)
        .innerJoin(rawEvents, eq(rawEvents.id, boardImportEffects.sourceEventId))
        .where(
          and(
            eq(boardImportEffects.teamId, teamId),
            eq(rawEvents.visibility, 'team'),
            rawEventIsActive(),
            inArray(boardImportEffects.sourceEventId, eventIds),
          ),
        );
      return rows.map((row) => row.id);
    },
    async authorizedWorkers(provider: string, account: string) {
      await core.requireMembership();
      const rows = await db
        .selectDistinct({ actor: boardImportRules.authorizedBy })
        .from(boardImportRules)
        .innerJoin(
          teamMembers,
          and(
            eq(teamMembers.teamId, teamId),
            eq(teamMembers.userId, boardImportRules.authorizedBy),
            isNull(teamMembers.removedAt),
            inArray(teamMembers.role, ['admin', 'owner']),
          ),
        )
        .where(
          and(
            eq(boardImportRules.teamId, teamId),
            isNull(boardImportRules.retiredAt),
            eq(boardImportRules.provider, provider),
            eq(boardImportRules.externalAccountId, account),
          ),
        );
      return rows.map((row) => row.actor);
    },
    async ownership(target: { entityId?: string; itemId?: string }) {
      const role = await core.requireMembership();
      const id = target.itemId ?? target.entityId;
      return id
        ? visibleImportSources(db, teamId, userId, role, target.itemId ? 'item' : 'entity', [id])
        : [];
    },
    async options() {
      await core.requireMembership('admin');
      const boardScope = createBoardScope({
        db,
        scope: core,
        objects: createObjectScope(db, core),
      });
      const available = await boardImportSources(db, teamId);
      const projects = await db
        .select({ id: entities.id, name: entities.canonicalName })
        .from(entities)
        .where(
          and(
            eq(entities.teamId, teamId),
            eq(entities.type, 'project'),
            isNull(entities.archivedAt),
            isNull(entities.mergedIntoId),
          ),
        );
      const visibleBoards = await boardScope.listBoards();
      const rules = visibleBoards.length
        ? await db
            .select()
            .from(boardImportRules)
            .where(
              and(
                eq(boardImportRules.teamId, teamId),
                isNull(boardImportRules.retiredAt),
                inArray(
                  boardImportRules.boardId,
                  visibleBoards.map((b) => b.id),
                ),
              ),
            )
        : [];
      return {
        sources: available.filter(isBoardImportSource).map((s) => {
          const rule = rules.find(
            (r) =>
              r.externalAccountId === s.account &&
              r.provider === s.provider &&
              r.resourceId === s.resource,
          );
          return {
            ...s,
            settings: rule
              ? {
                  boardId: rule.boardId,
                  projectId: rule.projectId,
                  issues: rule.importIssues,
                  merges: rule.mergedPrs,
                  history: rule.mergesSince.getTime() === 0,
                  stageLanes: rule.stageLanes,
                }
              : null,
          };
        }),
        boards: visibleBoards.map((board) => ({
          ...board,
          acceptsTasks: boardAcceptsObjectType(board, 'task'),
          acceptsDeals: boardAcceptsObjectType(board, 'deal'),
        })),
        projects,
      };
    },
    async preview(config: Config) {
      await core.requireMembership('admin');
      const { rows, revision, stages, lanes } = await prepare(db, config);
      return { rows, revision, stages, lanes: lanes.map((l) => ({ id: l.id, name: l.name })) };
    },
    async confirm(config: Config, revision: string, choices: Record<string, string>) {
      return transaction(async (query, txCore) => {
        const prepared = await prepare(query, config);
        if (prepared.revision !== revision)
          throw new Error('The preview changed. Review it again.');
        if (boardImportDefinition(prepared.s.provider)?.flow === 'pipeline') {
          const stages = Object.keys(prepared.stages);
          if (
            !stages.length ||
            stages.some(
              (stage) => !prepared.lanes.some((lane) => lane.id === config.stageLanes[stage]),
            )
          )
            throw new Error('Map each pipeline stage before confirming.');
          prepared.rule.stageLanes = Object.fromEntries(
            Object.entries(config.stageLanes).filter(([, id]) =>
              prepared.lanes.some((lane) => lane.id === id),
            ),
          );
        }
        const values = {
          authorizedBy: userId,
          boardId: config.boardId,
          projectId: config.projectId,
          ...prepared.rule,
        };
        const [rule] = prepared.existing
          ? await query
              .update(boardImportRules)
              .set(values)
              .where(eq(boardImportRules.id, prepared.existing.id))
              .returning()
          : await query
              .insert(boardImportRules)
              .values({ teamId, resourceId: config.resource, ...values })
              .returning();
        if (!rule) throw new Error('Could not save import.');
        if (!rule.importIssues && rule.provider === 'github') {
          await query
            .update(boardImportLinks)
            .set({ state: 'paused' })
            .where(
              and(
                eq(boardImportLinks.teamId, teamId),
                eq(boardImportLinks.ruleId, rule.id),
                eq(boardImportLinks.field, 'status'),
                eq(boardImportLinks.state, 'active'),
              ),
            );
        }
        let waiting = 0;
        for (const [i, record] of prepared.records.entries()) {
          const entry =
            record.kind === 'pr' && record.closingIssues?.length
              ? (await previewRows(query, [record], rule, prepared.links))[0]
              : prepared.rows[i];
          if (!entry) throw new Error('The preview changed. Review it again.');
          const state = await apply(
            query,
            txCore,
            rule,
            record,
            entry,
            prepared.links,
            choices[record.key],
          );
          if (state === 'waiting') waiting++;
        }
        return { id: rule.id, waiting };
      });
    },
    async applyEvents(integrationId: string, eventIds: string[]): Promise<string[]> {
      if (!eventIds.length) return [];
      // Discover rule owners before entering each authorized transaction. Worker calls this
      // with the rule author's real principal and never inherits the connection owner's role.
      const planned = await transaction(async (query) => {
        const integration = await activeIntegration(query, integrationId);
        if (!integration) return null;
        const rules = await query
          .select()
          .from(boardImportRules)
          .where(
            and(
              eq(boardImportRules.teamId, teamId),
              isNull(boardImportRules.retiredAt),
              eq(boardImportRules.authorizedBy, userId),
              eq(boardImportRules.externalAccountId, integration.externalAccountId),
              eq(boardImportRules.provider, integration.provider),
            ),
          );
        const events = await query
          .select({
            id: rawEvents.id,
            occurredAt: rawEvents.occurredAt,
            sourceMetadata: rawEvents.sourceMetadata,
          })
          .from(rawEvents)
          .where(
            and(
              eq(rawEvents.teamId, teamId),
              eq(rawEvents.source, 'integration'),
              eq(rawEvents.visibility, 'team'),
              rawEventIsActive(),
              inArray(rawEvents.id, eventIds),
              sql`${rawEvents.sourceMetadata}->>'integration_id'=${integrationId} and ${rawEvents.sourceMetadata}->>'provider'=${integration.provider}`,
            ),
          )
          .orderBy(rawEvents.occurredAt);
        const managed = new Set<string>();
        const authorized = rules.length
          ? await boardImportSources(query, teamId, { integrationId })
          : [];
        const delivered = events.flatMap(recordsForImport);
        const current =
          integration.provider === 'linear' && rules.length
            ? await observations(
                query,
                { integrationId },
                'linear',
                delivered.flatMap((r) => (r.linearIssueId ? [r.linearIssueId] : [])),
              )
            : delivered;
        // A transfer ends the former team's ownership even when its rule was
        // authorized by another admin. Destination writes still run as their own author.
        const selectedTeams = authorized.filter(isBoardImportSource).map((s) => s.resource);
        if (integration.provider === 'linear' && selectedTeams.length) {
          for (const record of current) {
            await query
              .update(boardImportLinks)
              .set({ state: 'paused', sourceAt: record.sourceAt })
              .where(
                and(
                  eq(boardImportLinks.teamId, teamId),
                  eq(boardImportLinks.recordKey, record.key),
                  eq(boardImportLinks.state, 'active'),
                  eq(boardImportLinks.field, 'status'),
                  sql`${boardImportLinks.sourceAt} <= ${record.sourceAt.toISOString()}::timestamptz`,
                  inArray(
                    boardImportLinks.ruleId,
                    query
                      .select({ id: boardImportRules.id })
                      .from(boardImportRules)
                      .where(
                        and(
                          eq(boardImportRules.teamId, teamId),
                          isNull(boardImportRules.retiredAt),
                          eq(boardImportRules.provider, 'linear'),
                          eq(boardImportRules.externalAccountId, integration.externalAccountId),
                          inArray(boardImportRules.resourceId, selectedTeams),
                          sql`${boardImportRules.resourceId} <> ${record.resource}`,
                        ),
                      ),
                  ),
                ),
              );
          }
        }
        const work: { rule: Rule; records: ImportRecord[] }[] = [];
        for (const rule of rules) {
          if (!authorized.some((s) => s.resource === rule.resourceId && isBoardImportSource(s)))
            continue;
          if (!(await destinationReady(query, rule))) continue;
          if (integration.provider === 'linear') {
            for (const record of delivered) {
              if (record.resource === rule.resourceId) managed.add(record.eventId);
            }
          }
          const availableKeys = current
            .filter(
              (r) => r.resource === rule.resourceId && (r.kind === 'issue' || r.kind === 'company'),
            )
            .map((r) => r.key);
          const pending = availableKeys.length
            ? await query
                .selectDistinct({
                  id: rawEvents.id,
                  occurredAt: rawEvents.occurredAt,
                  sourceMetadata: rawEvents.sourceMetadata,
                })
                .from(boardImportEffects)
                .innerJoin(rawEvents, eq(rawEvents.id, boardImportEffects.sourceEventId))
                .where(
                  and(
                    eq(boardImportEffects.teamId, teamId),
                    eq(boardImportEffects.ruleId, rule.id),
                    eq(boardImportEffects.state, 'waiting'),
                    arrayOverlaps(boardImportEffects.waitingOn, availableKeys),
                    eq(rawEvents.visibility, 'team'),
                    rawEventIsActive(),
                    sql`${rawEvents.sourceMetadata}->>'integration_id'=${integrationId}`,
                  ),
                )
            : [];
          const records = [...current, ...pending.flatMap(recordsForImport)].filter(
            (record) => record.resource === rule.resourceId && eligible(record, rule),
          );
          records.sort(
            (a, b) =>
              Number(a.kind === 'pr' || a.kind === 'deal') -
                Number(b.kind === 'pr' || b.kind === 'deal') ||
              a.sourceAt.getTime() - b.sourceAt.getTime(),
          );
          for (const record of records) managed.add(record.eventId);
          if (records.length) work.push({ rule, records });
        }
        return { managed, work };
      });
      if (!planned) return [];
      // Each record commits on its own. A sync batch can touch many cards, and one
      // transaction for all of them held the destination project and every card it
      // created locked until the last record finished, stalling suggestion acceptance.
      for (const { rule, records } of planned.work) {
        const closingIssues = await fetchClosingIssues(integrationId, rule.id, records);
        for (const record of records) {
          await transaction(async (query, txCore) => {
            const integration = await activeIntegration(query, integrationId);
            if (!integration) return;
            const [current] = await query
              .select()
              .from(boardImportRules)
              .where(
                and(
                  eq(boardImportRules.teamId, teamId),
                  eq(boardImportRules.id, rule.id),
                  isNull(boardImportRules.retiredAt),
                  eq(boardImportRules.authorizedBy, userId),
                  eq(boardImportRules.externalAccountId, integration.externalAccountId),
                  eq(boardImportRules.provider, integration.provider),
                ),
              )
              .for('update');
            if (!current || !eligible(record, current)) return;
            const sources = await boardImportSources(query, teamId, { integrationId });
            if (!sources.some((s) => s.resource === current.resourceId && isBoardImportSource(s)))
              return;
            if (!(await destinationReady(query, current, 'share'))) return;
            const [event] = await query
              .select({ id: rawEvents.id })
              .from(rawEvents)
              .where(
                and(
                  eq(rawEvents.teamId, teamId),
                  eq(rawEvents.id, record.eventId),
                  eq(rawEvents.visibility, 'team'),
                  rawEventIsActive(),
                ),
              )
              .for('share');
            if (!event) return;
            const lanes = await query
              .select({ id: boardLanes.id })
              .from(boardLanes)
              .where(
                and(
                  eq(boardLanes.teamId, teamId),
                  eq(boardLanes.boardId, current.boardId),
                  isNull(boardLanes.archivedAt),
                ),
              );
            const activeLanes = new Set(lanes.map((l) => l.id));
            current.stageLanes = Object.fromEntries(
              Object.entries(current.stageLanes).filter(([, lane]) => activeLanes.has(lane)),
            );
            const resolved = closingIssues.get(record);
            const keys = [
              record.key,
              ...record.companies,
              ...(resolved ?? record.closingIssues ?? []),
            ];
            // Preview and apply only look links up by these record keys.
            const links = await query
              .select()
              .from(boardImportLinks)
              .where(
                and(
                  eq(boardImportLinks.teamId, teamId),
                  eq(boardImportLinks.ruleId, current.id),
                  inArray(boardImportLinks.recordKey, keys),
                ),
              )
              .for('update');
            // GitHub is only asked about PRs that have no link yet.
            const pr =
              resolved && !links.some((l) => l.recordKey === record.key)
                ? { ...record, closingIssues: resolved }
                : record;
            const [entry] = await previewRows(query, [pr], current, links);
            if (entry) await apply(query, txCore, current, pr, entry, links);
          });
        }
      }
      return [...planned.managed];
    },
    async unlink(id: string) {
      await transaction(async (query) => {
        const [link] = await query
          .select({ id: boardImportLinks.id })
          .from(boardImportLinks)
          .innerJoin(boardImportRules, eq(boardImportRules.id, boardImportLinks.ruleId))
          .innerJoin(boards, eq(boards.id, boardImportRules.boardId))
          .where(
            and(
              eq(boardImportLinks.teamId, teamId),
              eq(boardImportLinks.id, id),
              or(eq(boards.isShared, true), eq(boards.createdBy, userId)),
            ),
          )
          .for('update');
        if (!link) throw new Error('Link unavailable.');
        await query
          .update(boardImportLinks)
          .set({ state: 'unlinked' })
          .where(eq(boardImportLinks.id, id));
      });
    },
  };
}
