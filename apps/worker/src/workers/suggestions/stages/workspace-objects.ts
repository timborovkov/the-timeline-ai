import {
  type Db,
  entities,
  facts as factsTable,
  objectNotes,
  teamMembers,
  users,
} from '@timeline/db';
import { textMentionsAnyValue } from '@timeline/shared/sql-like';
import { and, desc, eq, isNull, notInArray, or, sql } from 'drizzle-orm';

import type { RawEventRow } from '#src/workers/suggestions/common.js';
import { aliasesForRow } from '#src/workers/suggestions/payload.js';
import type { ConversationEvidence } from '#src/workers/suggestions/sources/types.js';

export const OBJECT_PROMPT_LIMIT = 40;

/** Named records recalled from the conversation text beyond the recency window. */
const MENTION_RECALL_LIMIT = 100;
const MENTION_RECALL_MAX_CHARS = 200_000;
const MENTION_RECALL_PAGE_SIZE = 300;
const MENTION_RECALL_MAX_PAGES = 5;
const OBJECT_MATCHING_LIMIT = 500;

/**
 * Loads the workspace records, members and facts an extraction reasons over.
 * Returns null when the source's focus object no longer exists.
 */
export async function loadWorkspaceObjects(
  db: Db,
  input: {
    teamId: string;
    row: RawEventRow;
    text: string;
    conversation: ConversationEvidence | null;
    focusObjectId: string | null;
  },
) {
  const { teamId, row, text } = input;
  const rawEventId = row.id;
  const factRows = await db
    .select({ statement: factsTable.statement })
    .from(factsTable)
    .where(eq(factsTable.rawEventId, rawEventId))
    .limit(20);

  const entityRows = await db
    .select({
      id: entities.id,
      teamId: entities.teamId,
      type: entities.type,
      name: entities.canonicalName,
      aliases: entities.aliases,
      metadata: entities.metadata,
      status: entities.status,
      plannedDate: entities.plannedDate,
      updatedAt: entities.updatedAt,
    })
    .from(entities)
    .where(
      and(eq(entities.teamId, teamId), isNull(entities.mergedIntoId), isNull(entities.archivedAt)),
    )
    .orderBy(desc(entities.updatedAt))
    .limit(OBJECT_PROMPT_LIMIT);

  const matchingColumns = {
    id: entities.id,
    teamId: entities.teamId,
    type: entities.type,
    name: entities.canonicalName,
    aliases: entities.aliases,
    metadata: entities.metadata,
    status: entities.status,
    plannedDate: entities.plannedDate,
    updatedAt: entities.updatedAt,
  };
  const liveEntity = and(
    eq(entities.teamId, teamId),
    isNull(entities.mergedIntoId),
    isNull(entities.archivedAt),
  );
  const recentEntityRows = await db
    .select(matchingColumns)
    .from(entities)
    .where(liveEntity)
    .orderBy(desc(entities.updatedAt))
    .limit(OBJECT_MATCHING_LIMIT);
  // Recency alone misses older active records the conversation names explicitly.
  const mentionText = [
    text,
    ...(input.conversation?.window ?? []).map((event) => event.contentText),
  ]
    .join('\n')
    .toLowerCase()
    .slice(0, MENTION_RECALL_MAX_CHARS);
  const recentIds = recentEntityRows.map((entity) => entity.id);
  const mentionCandidates = and(
    liveEntity,
    recentIds.length ? notInArray(entities.id, recentIds) : undefined,
    or(
      sql`length(${entities.canonicalName}) >= 3 AND strpos(${mentionText}, lower(${entities.canonicalName})) > 0`,
      sql`EXISTS (SELECT 1 FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(${entities.aliases}) = 'array' THEN ${entities.aliases} ELSE '[]'::jsonb END) AS alias(value) WHERE length(alias.value) >= 3 AND strpos(${mentionText}, lower(alias.value)) > 0)`,
    ),
  );
  // SQL finds substring candidates; whole-word mentions are confirmed here, so
  // short aliases inside longer words cannot crowd out a named record.
  const recalledEntityRows: typeof recentEntityRows = [];
  for (
    let page = 0;
    page < MENTION_RECALL_MAX_PAGES && recalledEntityRows.length < MENTION_RECALL_LIMIT;
    page++
  ) {
    const candidates = await db
      .select(matchingColumns)
      .from(entities)
      .where(mentionCandidates)
      .orderBy(desc(entities.updatedAt), entities.id)
      .limit(MENTION_RECALL_PAGE_SIZE)
      .offset(page * MENTION_RECALL_PAGE_SIZE);
    recalledEntityRows.push(
      ...candidates.filter((entity) =>
        textMentionsAnyValue(mentionText, [entity.name, ...aliasesForRow(entity)]),
      ),
    );
    if (candidates.length < MENTION_RECALL_PAGE_SIZE) break;
  }
  recalledEntityRows.splice(MENTION_RECALL_LIMIT);
  const matchingEntityRows = [...recentEntityRows, ...recalledEntityRows];

  let focusObject: (typeof matchingEntityRows)[number] | undefined;
  if (input.focusObjectId) {
    const [target] = await db
      .select()
      .from(entities)
      .where(
        and(
          eq(entities.teamId, teamId),
          eq(entities.id, input.focusObjectId),
          isNull(entities.mergedIntoId),
          isNull(entities.archivedAt),
        ),
      )
      .limit(1);
    if (!target) return null;
    focusObject = { ...target, name: target.canonicalName };
    // The selected target is mandatory context, independent of recency retrieval.
    for (const rows of [entityRows, matchingEntityRows]) {
      if (!rows.some((entity) => entity.id === target.id)) rows.unshift(focusObject);
    }
  }

  const qnaNoteRows = await db
    .select({
      id: objectNotes.id,
      entityId: objectNotes.entityId,
      body: objectNotes.body,
      updatedAt: objectNotes.updatedAt,
      entityType: entities.type,
      entityName: entities.canonicalName,
    })
    .from(objectNotes)
    .innerJoin(entities, eq(entities.id, objectNotes.entityId))
    .where(
      and(
        eq(objectNotes.teamId, teamId),
        isNull(objectNotes.deletedAt),
        isNull(entities.mergedIntoId),
        isNull(entities.archivedAt),
        or(sql`${objectNotes.body} ilike 'Q:%'`, sql`${objectNotes.body} ilike ${'%\nA:%'}`),
      ),
    )
    .orderBy(desc(objectNotes.updatedAt))
    .limit(15);

  const memberRows = await db
    .select({ userId: teamMembers.userId, name: users.name, email: users.email })
    .from(teamMembers)
    .innerJoin(users, eq(users.id, teamMembers.userId))
    .where(and(eq(teamMembers.teamId, teamId), isNull(teamMembers.removedAt)))
    .limit(50);
  const memberById = new Map(memberRows.map((member) => [member.userId, member]));
  // Integration rows are authored by the connector, not the speaker, and the
  // provider actor is not a verified member, so they have no speaker to own a
  // first-person commitment.
  const activeAuthorUserId =
    row.source !== 'integration' && memberRows.some((member) => member.userId === row.authorUserId)
      ? row.authorUserId
      : null;

  return {
    factRows,
    entityRows,
    recalledEntityRows,
    matchingEntityRows,
    focusObject,
    qnaNoteRows,
    memberRows,
    memberById,
    activeAuthorUserId,
  };
}

export type WorkspaceObjects = NonNullable<Awaited<ReturnType<typeof loadWorkspaceObjects>>>;
