import {
  type Db,
  integrations,
  integrationSelections,
  integrationSyncState,
  rawEvents,
} from '@timeline/db';
import { and, eq, desc, or, sql } from 'drizzle-orm';
import { z } from 'zod';

import { suggestionDedupeKey } from '#src/suggestions/dedupe-key.js';
import type { withTeam } from '#src/team-scope.js';
import { dateOnlyEventRange, localDateFromInstant } from '#src/time/index.js';

const dateValue = z.union([z.iso.date(), z.iso.datetime({ offset: true })]);
const witnessedChange = z.object({
  provider: z.literal('notion'),
  integration_id: z.uuid(),
  notion: z.object({
    page_id: z.uuid(),
    launch_date: dateValue,
    launch_date_changed: z.literal(true),
  }),
});

/** Only a witnessed change on a team-visible, explicitly linked page can propose a date. */
export async function proposeNotionProjectDate(
  scope: ReturnType<typeof withTeam>,
  rawEventId: string,
) {
  const row = await scope.timeline.getEvent(rawEventId);
  if (row?.source !== 'integration' || row.visibility !== 'team') return;
  const parsed = witnessedChange.safeParse(row.sourceMetadata);
  if (!parsed.success) return;
  const { integration_id: integrationId, notion } = parsed.data;
  const selection = (await scope.integrations.listSelections(integrationId)).find(
    (source) => source.selectionKind === 'notion.page' && source.externalId === notion.page_id,
  );
  if (!selection?.linkedObjectId) return;
  const project = await scope.objects.getObjectRecord(selection.linkedObjectId);
  if (project?.type !== 'project' || project.archivedAt) return;
  const dateOnly = notion.launch_date.length === 10;
  const timezone = dateOnly ? (await scope.calendar.getCalendarSettings()).defaultTimezone : null;
  if (
    timezone &&
    project.dueAt &&
    localDateFromInstant(project.dueAt.toISOString(), timezone) === notion.launch_date
  )
    return;
  const due = timezone
    ? dateOnlyEventRange(notion.launch_date, timezone).startAt
    : new Date(notion.launch_date);
  if (project.dueAt?.getTime() === due.getTime()) return;
  const quote = row.contentText
    ?.split('\n')
    .find(
      (line) => line.trim().toLowerCase() === 'launch date: ' + notion.launch_date.toLowerCase(),
    );
  if (!quote) return;
  const key = suggestionDedupeKey({
    kind: 'notion_launch_date',
    projectId: project.id,
    rawEventId,
  });
  const title = ('Update the launch date for ' + project.canonicalName).slice(0, 200);
  await scope.suggestions.createOrMergeSuggestionBundle({
    source: 'background',
    title,
    summary: 'The linked Notion page changed its launch date to ' + notion.launch_date + '.',
    reason: 'The new date differs from the linked project’s due date.',
    confidence: 'high',
    visibility: 'team',
    dedupeKey: key,
    evidence: [{ rawEventId, quote }],
    metadata: {
      kind: 'notion_launch_date',
      integration_id: integrationId,
      page_id: notion.page_id,
      launch_date: notion.launch_date,
    },
    items: [
      {
        operation: 'update',
        targetKind: 'object',
        targetId: project.id,
        title,
        dedupeKey: key + ':date',
        proposedPayload: { dueAt: due.toISOString() },
        evidenceRawEventIds: [rawEventId],
        taskFieldEvidence: {
          dueAt: { rawEventId, assertedAt: row.occurredAt.toISOString(), value: due.toISOString() },
        },
      },
    ],
  });
}

// Called within the scoped suggestion acceptance transaction. Lock the same source
// and selection as capture before checking the latest observed field and its link.
export async function notionDateIsCurrent(
  db: Db,
  teamId: string,
  targetId: string | null,
  metadata: Record<string, unknown>,
) {
  const recorded = z
    .object({ integration_id: z.uuid(), page_id: z.uuid(), launch_date: dateValue })
    .safeParse(metadata);
  if (!recorded.success || !targetId) return false;
  const { integration_id: id, page_id: pageId, launch_date: date } = recorded.data;
  const [connection] = await db
    .select({ id: integrations.id })
    .from(integrations)
    .where(
      and(
        eq(integrations.id, id),
        eq(integrations.teamId, teamId),
        eq(integrations.provider, 'notion'),
        eq(integrations.enabled, true),
      ),
    )
    .for('share')
    .limit(1);
  if (!connection) return false;
  const [link] = await db
    .select({ id: integrationSelections.id })
    .from(integrationSelections)
    .where(
      and(
        eq(integrationSelections.integrationId, id),
        eq(integrationSelections.selectionKind, 'notion.page'),
        eq(integrationSelections.externalId, pageId),
        eq(integrationSelections.linkedObjectId, targetId),
      ),
    )
    .for('share')
    .limit(1);
  if (!link) return false;
  // A selected parent can disappear without a page deletion notification for each child.
  const [pageState] = await db
    .select({ parent: sql<string | null>`${integrationSyncState.cursor}->>'dataSourceId'` })
    .from(integrationSyncState)
    .where(
      and(
        eq(integrationSyncState.integrationId, id),
        eq(integrationSyncState.resourceType, 'notion.snapshot:' + pageId),
      ),
    )
    .limit(1);
  // Restricted or deleted latest evidence can invalidate an approval but may never supply its value.
  const [latest] = await db
    .select({
      matches: sql<boolean>`(${rawEvents.visibility}='team'
    AND coalesce(${rawEvents.sourceMetadata}->>'deleted','false') <> 'true'
    AND ${rawEvents.sourceMetadata}->'notion'->>'launch_date' = ${date})`,
    })
    .from(rawEvents)
    .where(
      and(
        eq(rawEvents.teamId, teamId),
        eq(rawEvents.source, 'integration'),
        sql`${rawEvents.sourceMetadata}->>'provider'='notion'`,
        sql`${rawEvents.sourceMetadata}->>'integration_id' = ${id}`,
        or(
          and(
            sql`${rawEvents.sourceMetadata}->>'event_type' IN ('page.snapshot','page.unavailable')`,
            sql`${rawEvents.sourceMetadata}->'notion'->>'page_id' = ${pageId}`,
          ),
          pageState?.parent
            ? and(
                sql`${rawEvents.sourceMetadata}->>'event_type' = 'data_source.unavailable'`,
                sql`${rawEvents.sourceMetadata}->'notion'->>'data_source_id' = ${pageState.parent}`,
              )
            : undefined,
        ),
      ),
    )
    .orderBy(desc(rawEvents.createdAt), desc(rawEvents.id))
    .limit(1);
  return latest?.matches === true;
}
