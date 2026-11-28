import {
  boards,
  boardImportLinks,
  boardImportRules,
  boardItems,
  entities,
  rawEvents,
  type Db,
} from '@timeline/db';
import { and, desc, eq, inArray, isNull, ne, or, sql, type SQL } from 'drizzle-orm';

import { readableImportSource } from '#src/integrations/import-sources.js';
import { rawEventIsActive, rawEventVisibleToUser } from '#src/visibility.js';

// Only native work records can define an identity. Any visible capture can mention one.
const meta = rawEvents.sourceMetadata;
const provider = sql<string>`${meta}->>'provider'`;
const nativeUrl = sql<string | null>`case
  when ${provider}='github' and ${meta}#>>'{github,type}' in ('pull_request','issue') then ${meta}#>>'{github,url}'
  when ${provider}='linear' and ${meta}#>>'{linear,kind}'='issue' then ${meta}#>>'{linear,url}'
  when ${provider}='sentry' and ${meta}->>'sentry_issue_id' is not null then ${meta}->>'external_url' end`;
const shortId = sql<string | null>`case
  when ${provider}='linear' and ${meta}#>>'{linear,kind}'='issue' then ${meta}#>>'{linear,identifier}'
  when ${provider}='sentry' and ${meta}->>'sentry_issue_id' is not null then ${meta}->>'sentry_short_id' end`;
const fields = {
  id: rawEvents.id,
  source: rawEvents.source,
  contentText: rawEvents.contentText,
  occurredAt: rawEvents.occurredAt,
  nativeUrl,
  shortId,
  provider,
  visibility: rawEvents.visibility,
  externalId: sql<string | null>`${meta}->>'external_object_id'`,
};
interface WorkEvent {
  id: string;
  source: string;
  contentText: string | null;
  occurredAt: Date;
  nativeUrl: string | null;
  shortId: string | null;
  provider: string | null;
  externalId: string | null;
  visibility: string;
}

function sourceUrl(value: string | null) {
  if (!value || value.length > 500) return null;
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    if (
      (u.hostname === 'github.com' &&
        /^\/[\w.-]+\/[\w.-]+\/(?:pull|issues)\/\d+\/?$/.test(u.pathname)) ||
      (u.hostname === 'linear.app' &&
        /^\/[\w-]+\/issue\/[\w-]+(?:\/[\w-]+)?\/?$/i.test(u.pathname)) ||
      (/^(?:[\w-]+\.)?sentry\.io$/.test(u.hostname) && /\/issues\/\d+\/?$/.test(u.pathname))
    )
      return u.origin + u.pathname.replace(/\/$/, '');
  } catch {
    /* The captured text can contain an incomplete URL. */
  }
  return null;
}
function identities(event: WorkEvent) {
  if (event.source !== 'integration' || !event.externalId) return [];
  const url = sourceUrl(event.nativeUrl);
  return [
    url,
    event.shortId && /^[A-Z][A-Z0-9-]{0,39}-\d{1,16}$/.test(event.shortId) ? event.shortId : null,
  ].filter((key): key is string => Boolean(key));
}
function mentions(content: string | null) {
  const refs = new Set<string>();
  const text = (content ?? '').replace(/https?:\/\/[^\s<>"']+/gi, (match) => {
    const url = sourceUrl(match.replace(/[.,;:!)\]}]+$/, ''));
    if (url) refs.add(url);
    return ' ';
  });
  for (const match of text.matchAll(/(?<![\w-])[A-Z][A-Z0-9-]{0,39}-\d{1,16}(?![\w-])/g))
    refs.add(match[0]);
  return [...refs].slice(0, 32);
}

async function uniqueWorkIdentities(
  db: Pick<Db, 'selectDistinctOn'>,
  visible: SQL | undefined,
  keys: string[],
) {
  const external = fields.externalId;
  // Keep each distinct native identity. If the lookup overflows, decline the expansion
  // rather than treating a truncated set of colliding short IDs as unique.
  const definitions = await db
    .selectDistinctOn([provider, external, nativeUrl, shortId], fields)
    .from(rawEvents)
    .where(
      and(
        visible,
        eq(rawEvents.source, 'integration'),
        or(inArray(sql<string>`rtrim(${nativeUrl},'/')`, keys), inArray(shortId, keys)),
      ),
    )
    .orderBy(provider, external, nativeUrl, shortId, desc(rawEvents.occurredAt), desc(rawEvents.id))
    .limit(129);
  if (definitions.length > 128) return new Map<string, WorkEvent | null>();
  const unique = new Map<string, WorkEvent | null>();
  for (const event of definitions) {
    for (const key of identities(event)) {
      if (!keys.includes(key)) continue;
      const prev = unique.get(key);
      if (prev === undefined) unique.set(key, event);
      else if (prev && (prev.provider !== event.provider || prev.externalId !== event.externalId))
        unique.set(key, null);
    }
  }
  return unique;
}

export async function referencedSentryIssues(
  db: Pick<Db, 'selectDistinctOn'>,
  teamId: string,
  text: string,
) {
  const keys = mentions(text).filter((key) => !key.startsWith('https://'));
  if (!keys.length) return [];
  const unique = await uniqueWorkIdentities(
    db,
    and(eq(rawEvents.teamId, teamId), eq(rawEvents.visibility, 'team'), rawEventIsActive()),
    keys,
  );
  return keys.filter((key) => unique.get(key)?.provider === 'sentry');
}

export async function relatedWorkReferences(
  db: Pick<Db, 'select' | 'selectDistinctOn'>,
  scope: { teamId: string; userId: string },
  anchorIds: string[],
  sharedOnly: boolean,
) {
  const visible = and(
    eq(rawEvents.teamId, scope.teamId),
    rawEventIsActive(),
    ne(rawEvents.source, 'system'),
    sharedOnly ? eq(rawEvents.visibility, 'team') : rawEventVisibleToUser(scope.userId),
  );
  const seeds = [...new Set(anchorIds)].slice(0, 24);
  let frontier: WorkEvent[] = seeds.length
    ? await db
        .select(fields)
        .from(rawEvents)
        .where(and(visible, inArray(rawEvents.id, seeds)))
        .orderBy(desc(rawEvents.occurredAt), rawEvents.id)
    : [];
  const visited = new Set(seeds);
  const related = new Map<string, { event: WorkEvent; reason: string }>();
  for (let depth = 0; depth < 2 && frontier.length; depth++) {
    const keys = [
      ...new Set(
        frontier.flatMap((event) => [...identities(event), ...mentions(event.contentText)]),
      ),
    ].slice(0, 64);
    if (!keys.length) break;
    const unique = await uniqueWorkIdentities(db, visible, keys);
    const add = (event: WorkEvent, reason: string) => {
      if (visited.has(event.id) || related.size >= 48) return;
      visited.add(event.id);
      related.set(event.id, { event, reason });
      // Keep a private intermediate out of a relationship between two shared records.
      if (event.visibility === 'team' && identities(event).length) next.push(event);
    };
    const next: WorkEvent[] = [];
    const inbound = new Set<string>();
    for (const anchor of frontier) {
      for (const key of identities(anchor)) if (unique.get(key)) inbound.add(key);
      for (const key of mentions(anchor.contentText)) {
        const event = unique.get(key);
        if (event && !identities(anchor).includes(key))
          add(
            event,
            'Referenced by ' +
              (anchor.source === 'integration' &&
              anchor.provider &&
              ['sentry', 'github', 'linear'].includes(anchor.provider)
                ? anchor.provider
                : anchor.source) +
              ' via ' +
              key,
          );
      }
    }
    if (inbound.size) {
      const rows = await db
        .select(fields)
        .from(rawEvents)
        .where(
          and(
            visible,
            or(...[...inbound].map((key) => sql`strpos(${rawEvents.contentText}, ${key}) > 0`)),
          ),
        )
        .orderBy(desc(rawEvents.occurredAt), desc(rawEvents.id))
        .limit(96);
      for (const event of rows) {
        const key = mentions(event.contentText).find(
          (ref) => inbound.has(ref) && !identities(event).includes(ref),
        );
        if (key) add(event, 'References ' + key);
      }
    }
    frontier = next;
  }
  return [...related.values()];
}

export async function importedWorkEvents(
  db: Pick<Db, 'select'>,
  scope: { teamId: string; userId: string },
  entityId: string,
  sharedOnly = false,
) {
  const rows = await db
    .select({ id: rawEvents.id })
    .from(boardImportLinks)
    .innerJoin(boardImportRules, eq(boardImportRules.id, boardImportLinks.ruleId))
    .innerJoin(boards, eq(boards.id, boardImportRules.boardId))
    .innerJoin(rawEvents, eq(rawEvents.id, boardImportLinks.sourceEventId))
    .where(
      and(
        eq(boardImportLinks.teamId, scope.teamId),
        eq(rawEvents.teamId, scope.teamId),
        eq(boardImportLinks.entityId, entityId),
        inArray(boardImportLinks.state, ['active', 'paused']),
        readableImportSource(scope.userId),
        sharedOnly ? eq(boards.isShared, true) : undefined,
      ),
    )
    .orderBy(desc(rawEvents.occurredAt), rawEvents.id)
    .limit(24);
  // Older mapped objects carry the native identity on the entity itself.
  const legacy = await db
    .select({ id: rawEvents.id })
    .from(entities)
    .innerJoin(
      rawEvents,
      and(
        eq(rawEvents.teamId, scope.teamId),
        eq(rawEvents.source, 'integration'),
        sql`${provider} = ${entities.metadata}->>'integration_provider'`,
        sql`${fields.externalId} = ${entities.metadata}->>'integration_external_id'`,
      ),
    )
    .where(
      and(
        eq(entities.id, entityId),
        eq(entities.teamId, scope.teamId),
        isNull(entities.mergedIntoId),
        rawEventIsActive(),
        sharedOnly ? eq(rawEvents.visibility, 'team') : rawEventVisibleToUser(scope.userId),
      ),
    )
    .orderBy(desc(rawEvents.occurredAt), rawEvents.id)
    .limit(1);
  return [...new Set([...rows, ...legacy].map((row) => row.id))];
}

export async function importTargetsForEvents(
  db: Pick<Db, 'select'>,
  scope: { teamId: string; userId: string },
  ids: string[],
  sharedOnly: boolean,
) {
  if (!ids.length) return [];
  return db
    .select({
      eventId: rawEvents.id,
      entityId: entities.id,
      boardId: boards.id,
      itemId: boardItems.id,
      field: boardImportLinks.field,
      state: boardImportLinks.state,
    })
    .from(boardImportLinks)
    .innerJoin(boardImportRules, eq(boardImportRules.id, boardImportLinks.ruleId))
    .innerJoin(boards, eq(boards.id, boardImportRules.boardId))
    .innerJoin(entities, eq(entities.id, boardImportLinks.entityId))
    .innerJoin(rawEvents, eq(rawEvents.id, boardImportLinks.sourceEventId))
    .leftJoin(
      boardItems,
      and(eq(boardItems.id, boardImportLinks.itemId), isNull(boardItems.archivedAt)),
    )
    .where(
      and(
        eq(boardImportLinks.teamId, scope.teamId),
        eq(entities.teamId, scope.teamId),
        eq(rawEvents.teamId, scope.teamId),
        inArray(rawEvents.id, ids.slice(0, 80)),
        inArray(boardImportLinks.state, ['active', 'paused']),
        isNull(boards.archivedAt),
        isNull(entities.archivedAt),
        isNull(entities.mergedIntoId),
        readableImportSource(scope.userId),
        sharedOnly ? eq(boards.isShared, true) : undefined,
      ),
    )
    .orderBy(desc(rawEvents.occurredAt), boardImportLinks.id)
    .limit(48);
}
