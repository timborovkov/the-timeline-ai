import {
  boardImportLinks,
  boardImportRules,
  boards,
  integrationSelections,
  integrations,
  teamProviderResourceShares,
  rawEvents,
  type Db,
} from '@timeline/db';
import {
  BOARD_IMPORT_PROVIDERS,
  isBoardImportProvider,
  type BoardImportProvider,
} from '@timeline/db/integration-providers';
import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';

import { rawEventIsActive } from '#src/visibility.js';

// Acquire before reading or changing an import target or its source visibility.
export function lockBoardImports(db: Pick<Db, 'execute'>, teamId: string) {
  return db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${'board-import:' + teamId},0))`,
  );
}

const sourceUrlPrefixes = {
  github: 'https://github.com/',
  hubspot: 'https://app.hubspot.com/',
  linear: 'https://linear.app/',
} satisfies Record<BoardImportProvider, string>;

export interface ImportSource {
  id: string;
  field: string;
  state: string;
  provider: string;
  url: string | null;
  canManage: boolean;
}
async function readImportSources(
  db: Pick<Db, 'select'>,
  teamId: string,
  userId: string,
  role: string,
  target: 'item' | 'entity' | 'status',
  ids: string[],
) {
  if (!ids.length) return [];
  const readable = readableImportSource(userId);
  const rows = await db
    .select({
      readable: sql<boolean>`${readable}`,
      id: boardImportLinks.id,
      field: boardImportLinks.field,
      state: boardImportLinks.state,
      provider: boardImportRules.provider,
      url: boardImportLinks.sourceUrl,
      eventId: boardImportLinks.sourceEventId,
      itemId: boardImportLinks.itemId,
      entityId: boardImportLinks.entityId,
    })
    .from(boardImportLinks)
    .innerJoin(boardImportRules, eq(boardImportRules.id, boardImportLinks.ruleId))
    .innerJoin(boards, eq(boards.id, boardImportRules.boardId))
    .innerJoin(rawEvents, eq(rawEvents.id, boardImportLinks.sourceEventId))
    .where(
      and(
        eq(boardImportLinks.teamId, teamId),
        eq(rawEvents.teamId, teamId),
        target === 'status'
          ? and(eq(boardImportLinks.field, 'status'), eq(boardImportLinks.state, 'active'))
          : and(readable, inArray(boardImportLinks.state, ['active', 'paused'])),
        inArray(target === 'item' ? boardImportLinks.itemId : boardImportLinks.entityId, ids),
      ),
    )
    .orderBy(
      desc(sql`${boardImportLinks.state}='active'`),
      desc(sql`${boardImportLinks.field}<>'reference'`),
      boardImportLinks.id,
    );
  return rows.map((row) => ({
    ...row,
    canManage: role === 'owner' || role === 'admin',
    url:
      isBoardImportProvider(row.provider) && row.url?.startsWith(sourceUrlPrefixes[row.provider])
        ? row.url
        : null,
  }));
}

export function readableImportSource(userId: string) {
  return and(
    eq(rawEvents.visibility, 'team'),
    rawEventIsActive(),
    or(eq(boards.isShared, true), eq(boards.createdBy, userId)),
  );
}

export function visibleImportSources(
  db: Pick<Db, 'select'>,
  teamId: string,
  userId: string,
  role: string,
  target: 'item' | 'entity',
  ids: string[],
) {
  return readImportSources(db, teamId, userId, role, target, ids);
}

export async function taskStatusSources(
  db: Pick<Db, 'select'>,
  teamId: string,
  userId: string,
  role: string,
  ids: string[],
) {
  const rows = await readImportSources(db, teamId, userId, role, 'status', ids);
  return new Map(rows.map((row) => [row.entityId, row.readable ? row : ('locked' as const)]));
}

const sourceKind = {
  github: 'github.repo',
  linear: 'linear.team',
  hubspot: 'hubspot.pipeline',
} as const satisfies Record<BoardImportProvider, string>;
export function isBoardImportSource(source: { provider: string; kind: string }) {
  return isBoardImportProvider(source.provider) && source.kind === sourceKind[source.provider];
}

export async function boardImportSources(
  query: Pick<Db, 'select' | 'selectDistinct'>,
  teamId: string,
  filter: { integrationId?: string; account?: string; provider?: BoardImportProvider } = {},
) {
  const selections = await query
    .select({
      id: integrations.id,
      provider: integrations.provider,
      account: integrations.externalAccountId,
      kind: integrationSelections.selectionKind,
      resource: integrationSelections.externalId,
      label: integrationSelections.externalLabel,
    })
    .from(integrations)
    .innerJoin(integrationSelections, eq(integrationSelections.integrationId, integrations.id))
    .leftJoin(
      teamProviderResourceShares,
      eq(integrationSelections.resourceShareId, teamProviderResourceShares.id),
    )
    .where(
      and(
        eq(integrations.teamId, teamId),
        eq(integrations.enabled, true),
        eq(integrations.visibilityDefault, 'team'),
        eq(integrationSelections.visibility, 'team'),
        inArray(integrations.provider, [...BOARD_IMPORT_PROVIDERS]),
        filter.integrationId ? eq(integrations.id, filter.integrationId) : undefined,
        filter.provider ? eq(integrations.provider, filter.provider) : undefined,
        filter.account ? eq(integrations.externalAccountId, filter.account) : undefined,
        or(
          isNull(integrations.providerConnectionId),
          and(
            eq(teamProviderResourceShares.teamId, teamId),
            eq(teamProviderResourceShares.providerConnectionId, integrations.providerConnectionId),
            eq(teamProviderResourceShares.resourceKind, integrationSelections.selectionKind),
            eq(teamProviderResourceShares.externalId, integrationSelections.externalId),
            isNull(teamProviderResourceShares.revokedAt),
          ),
        ),
      ),
    );
  const repositories = selections.filter((s) => s.provider === 'github' && s.kind === 'github.org');
  for (const org of repositories) {
    const repo = sql<string>`${rawEvents.sourceMetadata}->'github'->>'repo'`;
    const captured = await query
      .selectDistinct({ repo })
      .from(rawEvents)
      .where(
        and(
          eq(rawEvents.teamId, teamId),
          eq(rawEvents.source, 'integration'),
          eq(rawEvents.visibility, 'team'),
          rawEventIsActive(),
          sql`${rawEvents.sourceMetadata}->>'integration_id'=${org.id} and lower(split_part(${repo},'/',1))=lower(${org.resource})`,
        ),
      );
    for (const row of captured)
      if (
        row.repo &&
        !selections.some(
          (s) => s.id === org.id && s.kind === 'github.repo' && s.resource === row.repo,
        )
      )
        selections.push({ ...org, kind: 'github.repo', resource: row.repo, label: row.repo });
  }
  return selections;
}

// Called under the import lock after changing the source paths for this provider.
export async function pauseUnavailableImports(
  query: Pick<Db, 'select' | 'selectDistinct' | 'update'>,
  teamId: string,
  provider: string,
  account: string | null,
) {
  if (!isBoardImportProvider(provider) || !account) return;
  const rules = await query
    .select({
      id: boardImportRules.id,
      resource: boardImportRules.resourceId,
    })
    .from(boardImportRules)
    .where(
      and(
        eq(boardImportRules.teamId, teamId),
        eq(boardImportRules.provider, provider),
        eq(boardImportRules.externalAccountId, account),
        isNull(boardImportRules.retiredAt),
      ),
    );
  if (!rules.length) return;
  const available = (await boardImportSources(query, teamId, { provider, account })).filter(
    isBoardImportSource,
  );
  const resources = new Set(available.map((source) => source.resource));
  const paused = rules.filter((rule) => !resources.has(rule.resource));
  if (paused.length)
    await query
      .update(boardImportLinks)
      .set({ state: 'paused' })
      .where(
        and(
          eq(boardImportLinks.teamId, teamId),
          inArray(
            boardImportLinks.ruleId,
            paused.map((r) => r.id),
          ),
          eq(boardImportLinks.state, 'active'),
        ),
      );
}
