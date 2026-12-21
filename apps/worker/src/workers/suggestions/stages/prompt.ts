import type { Db } from '@timeline/db';
import { suggestions } from '@timeline/shared';

import type { RawEventRow } from '#src/workers/suggestions/common.js';
import { recordFromUnknown } from '#src/workers/suggestions/common.js';
import { stampEvidencePackFailure } from '#src/workers/suggestions/evidence.js';
import { aliasesForRow } from '#src/workers/suggestions/payload.js';
import {
  assembleSuggestionPrompt,
  buildPromptParts,
  evidencePackPrompt,
  SUGGESTION_PROMPT_MAX_INPUT_TOKENS,
} from '#src/workers/suggestions/prompt.js';
import type { SourceProfile } from '#src/workers/suggestions/sources/profile.js';
import type { ConversationEvidence } from '#src/workers/suggestions/sources/types.js';
import type { SourceEvidencePack } from '#src/workers/suggestions/stages/evidence-pack.js';
import type { PlanningContext } from '#src/workers/suggestions/stages/planning-context.js';
import {
  OBJECT_PROMPT_LIMIT,
  type WorkspaceObjects,
} from '#src/workers/suggestions/stages/workspace-objects.js';

/** Assembles the extraction prompt within its input budget; an overflow is recorded on the source event. */
export async function buildSourcePrompt(
  db: Db,
  input: {
    row: RawEventRow;
    text: string;
    profile: SourceProfile;
    conversation: ConversationEvidence | null;
    objects: WorkspaceObjects;
    pack: SourceEvidencePack;
    planning: PlanningContext;
  },
): Promise<string> {
  const { row, text, profile, conversation } = input;
  const rawEventId = row.id;
  const {
    factRows,
    entityRows,
    recalledEntityRows,
    matchingEntityRows,
    qnaNoteRows,
    memberRows,
    memberById,
  } = input.objects;
  const { evidencePack, importTargets, targetIds } = input.pack;
  const {
    workspaceTime,
    calendarRows,
    pendingCalendarRows,
    pendingTaskRows,
    boardDetails,
    qualifiedHubs,
    mentionedHubIds,
    relatedOpenWork,
    relatedDecisions,
    referenceDocuments,
  } = input.planning;
  const promptParts = buildPromptParts({
    text,
    sourceEventId: row.id,
    occurredAt: row.occurredAt,
    workspaceTime,
    facts: factRows.map((f) => f.statement),
    members: memberRows,
    objects: suggestions
      .selectPromptObjects({
        mentioned: [
          ...(input.objects.focusObject ? [input.objects.focusObject] : []),
          ...matchingEntityRows.filter((entity) => targetIds.includes(entity.id)),
          ...matchingEntityRows.filter((entity) => mentionedHubIds.has(entity.id)),
        ],
        // Older records the conversation names, so the model can cite their IDs.
        related: [...relatedOpenWork, ...relatedDecisions, ...recalledEntityRows],
        recent: entityRows,
        limit: OBJECT_PROMPT_LIMIT,
      })
      .map((e) => ({
        id: e.id,
        type: e.type,
        name: e.name,
        aliases: aliasesForRow({ aliases: e.aliases }),
        status: e.status,
        plannedDate: e.plannedDate,
      })),
    mentionedHubs: qualifiedHubs.mentioned.map((hub) => ({
      id: hub.id,
      type: hub.type,
      name: hub.name,
      aliases: hub.aliases,
      status: hub.status,
    })),
    relatedOpenWork: relatedOpenWork.map((work) => ({
      id: work.id,
      type: work.type,
      name: work.name,
      aliases: aliasesForRow({ aliases: work.aliases }),
      status: work.status,
    })),
    relatedDecisions: relatedDecisions.map((decision) => ({
      id: decision.id,
      name: decision.name,
      aliases: aliasesForRow({ aliases: decision.aliases }),
      status: decision.status,
    })),
    projects: suggestions
      .selectPromptObjects({
        mentioned: matchingEntityRows.filter(
          (entity) => entity.type === 'project' && mentionedHubIds.has(entity.id),
        ),
        recent: matchingEntityRows.filter((entity) => entity.type === 'project'),
        limit: 40,
      })
      .map((project) => ({
        id: project.id,
        name: project.name,
        aliases: aliasesForRow({ aliases: project.aliases }),
        status: project.status,
      })),
    qnaNotes: qnaNoteRows.map((note) => ({
      id: note.id,
      entityId: note.entityId,
      entityType: note.entityType,
      entityName: note.entityName,
      body: note.body,
    })),
    calendar: calendarRows
      .filter((ev) => ev.visibility === 'team')
      .map((ev) => ({
        id: ev.id,
        title: ev.title,
        description: ev.description,
        startAt: ev.startAt.toISOString(),
        endAt: ev.endAt.toISOString(),
        timezone: ev.timezone,
        allDay: ev.allDay,
        location: ev.location,
        showAs: ev.showAs,
        rrule: ev.rrule,
        recurringParentId: ev.recurringParentId,
        originalStartAt: ev.originalStartAt?.toISOString() ?? null,
        isException: ev.isException,
        metadata: ev.metadata,
      })),
    pendingCalendar: pendingCalendarRows.map((item) => ({
      id: item.id,
      operation: item.operation,
      targetId: item.targetId,
      title: item.title,
      suggestionTitle: item.suggestionTitle,
      payload:
        item.payload && typeof item.payload === 'object' && !Array.isArray(item.payload)
          ? (item.payload as Record<string, unknown>)
          : {},
    })),
    pendingTasks: pendingTaskRows.map((item) => ({
      id: item.id,
      humanEdited: Object.hasOwn(recordFromUnknown(item.metadata), 'proposal_edited_by_user_id'),
      operation: item.operation,
      targetKind: item.targetKind,
      title: item.title,
      suggestionTitle: item.suggestionTitle,
      payload:
        item.payload && typeof item.payload === 'object' && !Array.isArray(item.payload)
          ? (item.payload as Record<string, unknown>)
          : {},
    })),
    boards: boardDetails.map((board) => ({
      id: board.id,
      name: board.name,
      purpose: board.purpose,
      templateKind: board.templateKind,
      lanes: board.lanes
        .filter((lane) => !lane.archivedAt)
        .slice(0, 10)
        .map((lane) => ({ id: lane.id, name: lane.name })),
      items: board.items.slice(0, 10).map((item) => ({
        id: item.id,
        objectId: item.entityId,
        objectType: item.object.type,
        objectName: item.object.canonicalName,
        laneId: item.laneId,
        responsibleUserId: item.responsibleUserId,
        responsibleName: item.responsibleUserId
          ? (memberById.get(item.responsibleUserId)?.name ?? null)
          : null,
        priority: item.priority,
        dueAt: item.dueAt?.toISOString() ?? null,
        nextStep: item.nextStep,
      })),
    })),
    source: row.source,
    sourceMetadata: row.sourceMetadata,
    authorUserId: profile.meetingTranscript ? null : row.authorUserId,
    conversationWindow: conversation?.window ?? null,
    completeEmailIds: conversation?.completeEmailIds,
    reviewedLaterEmailIds: conversation?.reviewedLaterEmailIds,
    emailChronologyLookahead: conversation?.emailChronologyLookahead,
    evidencePack: [
      evidencePackPrompt(evidencePack, memberRows),
      ...importTargets.map(
        (target) =>
          `Source event ${target.eventId} links to existing object ${target.entityId} on board ${target.boardId}${target.itemId ? ' (card ' + target.itemId + ')' : ''}. Import field: ${target.field} (${target.state}).`,
      ),
    ].join('\n'),
    referenceDocuments,
  });
  let prompt: string;
  try {
    prompt = assembleSuggestionPrompt(promptParts, SUGGESTION_PROMPT_MAX_INPUT_TOKENS);
  } catch (error) {
    await stampEvidencePackFailure(db, rawEventId, 'prompt_budget', evidencePack);
    throw error;
  }
  return prompt;
}
