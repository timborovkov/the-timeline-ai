import { agentSuggestionItems, agentSuggestions, type Db } from '@timeline/db';
import {
  listRelatedCuratedDocumentChunks,
  namesMentionedInText,
  relatedDocumentChunkCitation,
  suggestions,
  time,
  type withTeam,
} from '@timeline/shared';
import { documentProposalEvidenceIsCurrent } from '@timeline/shared/documents';
import { and, desc, eq, inArray } from 'drizzle-orm';

import type { CleanupObjectRow, RawEventRow } from '#src/workers/suggestions/common.js';
import { aliasesForRow } from '#src/workers/suggestions/payload.js';
import type { ConversationEvidence } from '#src/workers/suggestions/sources/types.js';
import type { WorkspaceObjects } from '#src/workers/suggestions/stages/workspace-objects.js';

const CALENDAR_CONTEXT_PAST_DAYS = 30;
const CALENDAR_CONTEXT_FUTURE_DAYS = 180;

function calendarContextRange(occurredAt: Date): { from: Date; to: Date } {
  const from = new Date(occurredAt);
  from.setUTCDate(from.getUTCDate() - CALENDAR_CONTEXT_PAST_DAYS);
  const to = new Date(occurredAt);
  to.setUTCDate(to.getUTCDate() + CALENDAR_CONTEXT_FUTURE_DAYS);
  return { from, to };
}

/**
 * Loads the planning context around the source: calendar, pending proposals,
 * boards, the workspace hubs and open work the evidence names, and related
 * curated documents.
 */
export async function loadPlanningContext(
  db: Db,
  scope: ReturnType<typeof withTeam>,
  input: {
    teamId: string;
    row: RawEventRow;
    text: string;
    conversation: ConversationEvidence | null;
    objects: WorkspaceObjects;
  },
) {
  const { teamId, row, text } = input;
  const { matchingEntityRows } = input.objects;
  const settings = await scope.calendar.getCalendarSettings();
  const workspaceTime = time.workspaceTimeContext(settings.defaultTimezone, row.occurredAt);

  const calendarRows = await scope.calendar.listCalendarEvents({
    ...calendarContextRange(row.occurredAt),
    limit: 20,
  });
  const pendingCalendarRows = await db
    .select({
      id: agentSuggestionItems.id,
      operation: agentSuggestionItems.operation,
      targetId: agentSuggestionItems.targetId,
      title: agentSuggestionItems.title,
      payload: agentSuggestionItems.proposedPayload,
      suggestionTitle: agentSuggestions.title,
    })
    .from(agentSuggestionItems)
    .innerJoin(agentSuggestions, eq(agentSuggestions.id, agentSuggestionItems.suggestionId))
    .where(
      and(
        eq(agentSuggestionItems.teamId, teamId),
        eq(agentSuggestionItems.targetKind, 'calendar_event'),
        eq(agentSuggestions.visibility, 'team'),
        eq(agentSuggestions.teamId, teamId),
        documentProposalEvidenceIsCurrent(teamId, agentSuggestions.metadata),
        inArray(agentSuggestionItems.status, ['pending', 'failed']),
        inArray(agentSuggestions.status, ['pending', 'partially_resolved']),
      ),
    )
    .orderBy(desc(agentSuggestionItems.createdAt))
    .limit(20);
  const pendingTaskRows = await db
    .select({
      id: agentSuggestionItems.id,
      operation: agentSuggestionItems.operation,
      targetKind: agentSuggestionItems.targetKind,
      title: agentSuggestionItems.title,
      payload: agentSuggestionItems.proposedPayload,
      metadata: agentSuggestionItems.metadata,
      suggestionTitle: agentSuggestions.title,
    })
    .from(agentSuggestionItems)
    .innerJoin(agentSuggestions, eq(agentSuggestions.id, agentSuggestionItems.suggestionId))
    .where(
      and(
        eq(agentSuggestionItems.teamId, teamId),
        inArray(agentSuggestionItems.targetKind, ['task', 'object']),
        eq(agentSuggestionItems.operation, 'create'),
        eq(agentSuggestions.visibility, 'team'),
        eq(agentSuggestions.teamId, teamId),
        documentProposalEvidenceIsCurrent(teamId, agentSuggestions.metadata),
        inArray(agentSuggestionItems.status, ['pending', 'failed']),
        inArray(agentSuggestions.status, ['pending', 'partially_resolved']),
      ),
    )
    .orderBy(desc(agentSuggestionItems.createdAt))
    .limit(20);
  const boardDetails = (
    await Promise.all(
      (await scope.boards.listBoards())
        .slice(0, 4)
        .map((board) => scope.boards.getBoard(board.id, { itemLimit: 10 })),
    )
  ).filter((board) => board !== null);

  const objectRowsForMatching: CleanupObjectRow[] = matchingEntityRows.map((entity) => ({
    id: entity.id,
    teamId: entity.teamId,
    type: entity.type,
    canonicalName: entity.name,
    aliases: entity.aliases,
    metadata: entity.metadata,
    status: entity.status,
    updatedAt: entity.updatedAt,
  }));

  const hubRows: suggestions.WorkspaceHub[] = matchingEntityRows
    .filter((entity) =>
      (suggestions.WORKSPACE_HUB_TYPES as readonly string[]).includes(entity.type),
    )
    .map((entity) => ({
      id: entity.id,
      type: entity.type,
      name: entity.name,
      aliases: aliasesForRow({ aliases: entity.aliases }),
      status: entity.status,
    }));
  const evidenceText = suggestions.hubEvidenceText({
    text,
    sourceMetadata: row.sourceMetadata,
    window: input.conversation?.window ?? [],
    linkedContext: input.conversation?.linkedContext ?? [],
  });
  const mentionedHubs = suggestions.qualifyWorkspaceHubs({ hubs: hubRows, text: evidenceText });
  const linkedHubs = await suggestions.loadLinkedWorkspaceHubsForRawEvent({
    db: db,
    teamId,
    sourceMetadata: row.sourceMetadata,
  });
  const qualifiedHubs = suggestions.mergeInheritedLinkedHubs({
    qualified: mentionedHubs,
    linked: linkedHubs,
  });
  const mentionedHubIds = new Set(qualifiedHubs.mentioned.map((hub) => hub.id));
  const relatedOpenWork = suggestions.recallRelatedOpenWork({
    objects: matchingEntityRows,

    text: evidenceText,
    limit: 12,
  });
  const relatedDecisions = suggestions.recallRelatedDecisions({
    objects: matchingEntityRows,
    text: evidenceText,
    limit: 8,
  });
  const mentionedNames = namesMentionedInText(
    evidenceText,
    matchingEntityRows.flatMap((entity) => [
      entity.name,
      ...aliasesForRow({ aliases: entity.aliases }),
    ]),
  );
  const relatedDocuments = await listRelatedCuratedDocumentChunks({
    db: db,
    teamId,
    names: mentionedNames,
    limit: 6,
  });
  const referenceDocuments = relatedDocuments.map((doc) => ({
    citation: relatedDocumentChunkCitation(doc),
    documentName: doc.documentName,
    text: doc.text,
  }));

  return {
    settings,
    workspaceTime,
    calendarRows,
    pendingCalendarRows,
    pendingTaskRows,
    boardDetails,
    objectRowsForMatching,
    hubRows,
    evidenceText,
    qualifiedHubs,
    mentionedHubIds,
    relatedOpenWork,
    relatedDecisions,
    referenceDocuments,
  };
}

export type PlanningContext = Awaited<ReturnType<typeof loadPlanningContext>>;
