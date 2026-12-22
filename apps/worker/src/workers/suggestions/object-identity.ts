import { agentSuggestionItems, agentSuggestions, type Db, entities, rawEvents } from '@timeline/db';
import { extract } from '@timeline/shared';
import { likeMentionCondition } from '@timeline/shared/sql-like';
import { and, desc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';

import type { CleanupObjectRow, EntityType } from '#src/workers/suggestions/common.js';
import { aliasesForRow } from '#src/workers/suggestions/payload.js';
import { keyText } from '#src/workers/suggestions/relationships.js';

interface ProviderRelatedMatch {
  reason: string;
  confidence: 'medium' | 'high';
  signal: 'same_provider_title' | 'same_url';
}

export const CLEANUP_MERGE_TYPES = new Set<EntityType>([
  'person',
  'company',
  'project',
  'topic',
  'deal',
  'vendor',
  'incident',
  'document',
  'decision',
  'hiring_loop',
  'other',
]);

export const REPAIR_RELATIONSHIP_TYPES = new Set<EntityType>([
  'person',
  'company',
  'project',
  'deal',
  'vendor',
  'incident',
  'decision',
  'hiring_loop',
]);

export const CONNECTED_WORK_RELATIONSHIP_TYPES = new Set<EntityType>([
  'task',
  'follow_up',
  'decision',
]);

export function cleanupCompatible(a: CleanupObjectRow, b: CleanupObjectRow): boolean {
  return (
    a.type === b.type ||
    ((a.type === 'company' || a.type === 'vendor') && (b.type === 'company' || b.type === 'vendor'))
  );
}

function cleanupMetadata(row: CleanupObjectRow): Record<string, unknown> {
  return row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
    ? (row.metadata as Record<string, unknown>)
    : {};
}

function cleanupMetadataText(row: CleanupObjectRow, key: string): string | null {
  const value = cleanupMetadata(row)[key];
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value).trim();
  return text.length > 0 ? text : null;
}

function providerIdentity(row: CleanupObjectRow): { provider: string; externalId: string } | null {
  const provider = cleanupMetadataText(row, 'integration_provider');
  const externalId = cleanupMetadataText(row, 'integration_external_id');
  return provider && externalId ? { provider, externalId } : null;
}

export function isProviderManagedObject(row: CleanupObjectRow): boolean {
  return providerIdentity(row) !== null;
}

function normalizedUrlForCleanup(row: CleanupObjectRow): string | null {
  const value = cleanupMetadataText(row, 'url') ?? cleanupMetadataText(row, 'external_url');
  if (!value) return null;
  try {
    const url = new URL(value);
    url.hash = '';
    const params = [...url.searchParams.entries()].filter(
      ([key]) => !key.toLowerCase().startsWith('utm_'),
    );
    url.search = '';
    for (const [key, paramValue] of params) url.searchParams.append(key, paramValue);
    return url.toString().replace(/\/$/, '');
  } catch {
    return value.trim().replace(/\/$/, '');
  }
}

export function hardIdentityMatch(a: CleanupObjectRow, b: CleanupObjectRow): boolean {
  const left = providerIdentity(a);
  const right = providerIdentity(b);
  if (
    left?.provider !== undefined &&
    left.provider === right?.provider &&
    left.externalId === right.externalId
  ) {
    return true;
  }
  const leftUrl = normalizedUrlForCleanup(a);
  const rightUrl = normalizedUrlForCleanup(b);
  if (!leftUrl || !rightUrl || leftUrl !== rightUrl) return false;

  // Same URL is a merge signal for manual/provider duplicates or same-provider
  // duplicate mappings. Cross-provider records can point at the same external
  // work while still remaining distinct provider objects, so link them instead.
  return !left || !right || left.provider === right.provider;
}

function providerContextKey(row: CleanupObjectRow): string | null {
  const provider = providerIdentity(row)?.provider;
  if (!provider) return null;
  if (provider === 'sentry') {
    const org = cleanupMetadataText(row, 'sentry_org_slug');
    const project = cleanupMetadataText(row, 'sentry_project_slug');
    return org && project ? `sentry:${org}:${project}` : null;
  }
  if (provider === 'monday') {
    const boardId = cleanupMetadataText(row, 'monday_board_id');
    return boardId ? `monday:${boardId}` : null;
  }
  const repo = cleanupMetadataText(row, 'repo') ?? cleanupMetadataText(row, 'github_repo');
  if (provider === 'github' && repo) return `github:${repo}`;
  return null;
}

function displayTitleForCleanup(row: CleanupObjectRow): string {
  const displayTitle = cleanupMetadataText(row, 'display_title');
  if (displayTitle) return displayTitle;
  return row.canonicalName.replace(/^[^:]{2,80}:\s+/, '');
}

function normalizedProviderTitle(row: CleanupObjectRow): string {
  return normalizeCleanupName(displayTitleForCleanup(row));
}

export function providerRelatedMatch(
  a: CleanupObjectRow,
  b: CleanupObjectRow,
): ProviderRelatedMatch | null {
  const left = providerIdentity(a);
  const right = providerIdentity(b);
  if (!left && !right) return null;
  if (!cleanupCompatible(a, b)) return null;
  if (hardIdentityMatch(a, b)) return null;

  const leftUrl = normalizedUrlForCleanup(a);
  const rightUrl = normalizedUrlForCleanup(b);
  if (leftUrl && rightUrl && leftUrl === rightUrl) {
    return {
      reason:
        'Provider records point at the same canonical URL and should stay linked as related records.',
      confidence: 'high',
      signal: 'same_url',
    };
  }

  const leftTitle = normalizedProviderTitle(a);
  const rightTitle = normalizedProviderTitle(b);
  if (leftTitle.length < 12 || leftTitle !== rightTitle) return null;

  const leftContext = providerContextKey(a);
  const rightContext = providerContextKey(b);
  if (
    left?.provider !== undefined &&
    left.provider === right?.provider &&
    leftContext !== null &&
    leftContext === rightContext
  ) {
    return {
      reason:
        'Provider records have the same title in the same provider context, but different external identities.',
      confidence: 'medium',
      signal: 'same_provider_title',
    };
  }
  return null;
}

export const normalizeCleanupName = extract.normalizeObjectName;

function normalizePersonHandle(value: string): string {
  return normalizeCleanupName(value).replace(/0/g, 'o');
}

export function rawCleanupNames(
  row: Pick<CleanupObjectRow, 'canonicalName' | 'aliases'>,
): string[] {
  const aliases = Array.isArray(row.aliases)
    ? row.aliases.filter((v): v is string => typeof v === 'string')
    : [];
  return [row.canonicalName, ...aliases];
}

function cleanupNames(row: CleanupObjectRow): string[] {
  const rawNames = rawCleanupNames(row);
  const names = rawNames.map(normalizeCleanupName);
  if (row.type === 'person') names.push(...rawNames.map(normalizePersonHandle));
  return Array.from(new Set(names.filter((name) => name.length >= 2)));
}

function acronymForName(value: string): string {
  return value
    .toLowerCase()
    .replace(/\b(inc|llc|ltd|oy|corp|corporation|company|co|gmbh|plc)\b/g, '')
    .split(/[^a-z0-9]+/g)
    .map((part) => part[0] ?? '')
    .join('');
}

export function objectNamesForRepair(
  row: Pick<CleanupObjectRow, 'canonicalName' | 'aliases'>,
): string[] {
  return Array.from(new Set([row.canonicalName, ...aliasesForRow(row)].map((name) => name.trim())))
    .filter((name) => name.length >= 2)
    .slice(0, 8);
}

function duplicatePartnerSearchNames(row: CleanupObjectRow): string[] {
  const names = new Set(objectNamesForRepair(row));
  for (const rawName of rawCleanupNames(row)) {
    const firstToken = rawName.trim().split(/[^A-Za-z0-9]+/)[0];
    if (firstToken && firstToken.length >= 2 && firstToken.length <= 4) names.add(firstToken);
    const acronym = acronymForName(rawName);
    if (acronym.length >= 2 && acronym.length <= 4) names.add(acronym);
  }
  return Array.from(names).slice(0, 16);
}

export function activeConnectedWorkCondition() {
  return or(
    eq(entities.type, 'decision'),
    and(
      inArray(entities.type, ['task', 'follow_up']),
      sql`COALESCE(${entities.status}, '') NOT IN ('done', 'cancelled')`,
    ),
  );
}

export function teamVisibleRawEventCondition(teamId: string) {
  return and(
    eq(rawEvents.teamId, teamId),
    eq(rawEvents.visibility, 'team'),
    sql`COALESCE(${rawEvents.sourceMetadata} ->> 'deleted', 'false') <> 'true'`,
  );
}

export function objectPairKey(leftId: string, rightId: string): string {
  return [leftId, rightId].sort().join('|');
}

export async function pendingObjectCreateKeysForTeam(db: Db, teamId: string): Promise<Set<string>> {
  const rows = await db
    .select({ payload: agentSuggestionItems.proposedPayload })
    .from(agentSuggestionItems)
    .innerJoin(agentSuggestions, eq(agentSuggestions.id, agentSuggestionItems.suggestionId))
    .where(
      and(
        eq(agentSuggestionItems.teamId, teamId),
        eq(agentSuggestionItems.operation, 'create'),
        eq(agentSuggestionItems.targetKind, 'object'),
        inArray(agentSuggestionItems.status, ['pending', 'failed', 'rejected']),
        inArray(agentSuggestions.status, ['pending', 'partially_resolved', 'rejected']),
      ),
    );
  const keys = new Set<string>();
  for (const row of rows) {
    const payload =
      row.payload && typeof row.payload === 'object' && !Array.isArray(row.payload)
        ? (row.payload as Record<string, unknown>)
        : {};
    const type = keyText(payload.type);
    const name = keyText(payload.canonicalName);
    if (type && name) keys.add(`${type}:${normalizeCleanupName(name)}`);
  }
  return keys;
}

export async function objectScopedMergeCandidates(
  db: Db,
  teamId: string,
  rows: CleanupObjectRow[],
  repairObjectId: string | null,
): Promise<CleanupObjectRow[]> {
  const mergeCandidatesById = new Map(
    rows
      .filter(
        (row) =>
          CLEANUP_MERGE_TYPES.has(row.type) && (!repairObjectId || row.id === repairObjectId),
      )
      .map((row) => [row.id, row]),
  );
  if (!repairObjectId) return Array.from(mergeCandidatesById.values());
  const repairObject = rows.find((row) => row.id === repairObjectId);
  if (!repairObject || !CLEANUP_MERGE_TYPES.has(repairObject.type)) {
    return Array.from(mergeCandidatesById.values());
  }
  const names = duplicatePartnerSearchNames(repairObject);
  const displayTitle = cleanupMetadataText(repairObject, 'display_title');
  const nameMatchConditions = [
    ...(displayTitle
      ? [sql`lower(${entities.metadata}->>'display_title') = ${displayTitle.toLowerCase()}`]
      : []),
    ...(cleanupMetadataText(repairObject, 'url')
      ? [sql`${entities.metadata}->>'url' = ${cleanupMetadataText(repairObject, 'url')}`]
      : []),
    ...cleanupNames(repairObject).map(
      (name) =>
        sql`regexp_replace(lower(${entities.canonicalName}),'[^[:alnum:]]','','g') = ${name}`,
    ),
    likeMentionCondition(entities.canonicalName, names),
    likeMentionCondition(sql`${entities.aliases}::text`, names),
  ].filter((condition): condition is NonNullable<typeof condition> => Boolean(condition));
  const nameMatch = nameMatchConditions.length > 0 ? or(...nameMatchConditions) : undefined;
  if (!nameMatch) return Array.from(mergeCandidatesById.values());
  const partnerRows = await db
    .select({
      id: entities.id,
      teamId: entities.teamId,
      type: entities.type,
      canonicalName: entities.canonicalName,
      aliases: entities.aliases,
      metadata: entities.metadata,
      status: entities.status,
      updatedAt: entities.updatedAt,
      archivedAt: entities.archivedAt,
    })
    .from(entities)
    .where(
      and(
        eq(entities.teamId, teamId),
        inArray(entities.type, Array.from(CLEANUP_MERGE_TYPES)),
        isNull(entities.mergedIntoId),
        ne(entities.id, repairObjectId),
        nameMatch,
      ),
    )
    .orderBy(desc(entities.updatedAt), desc(entities.id))
    .limit(200);
  for (const row of partnerRows) {
    mergeCandidatesById.set(row.id, row);
  }
  return Array.from(mergeCandidatesById.values());
}
