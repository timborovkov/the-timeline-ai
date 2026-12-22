import { evidencePacks, suggestions, type withTeam } from '@timeline/shared';

import {
  groundCommunicationBundles,
  type GroundedRelationship,
} from '#src/workers/communication-grounding.js';
import type { CleanupObjectRow, RawEventRow } from '#src/workers/suggestions/common.js';
import { aliasesForRow } from '#src/workers/suggestions/payload.js';
import { sourceContextForPrompt } from '#src/workers/suggestions/prompt.js';
import type { SourceProfile } from '#src/workers/suggestions/sources/profile.js';
import type { ConversationEvidence } from '#src/workers/suggestions/sources/types.js';
import type { SourceEvidencePack } from '#src/workers/suggestions/stages/evidence-pack.js';
import type { PlanningContext } from '#src/workers/suggestions/stages/planning-context.js';
import type { WorkspaceObjects } from '#src/workers/suggestions/stages/workspace-objects.js';

type GroundableItem = Parameters<
  typeof groundCommunicationBundles
>[0]['bundles'][number]['items'][number];
type GroundableBundle<T extends GroundableItem> = Parameters<
  typeof groundCommunicationBundles<T>
>[0]['bundles'][number];

/** Claims the grounding check verified against the source, keyed by proposal audit id. */
export interface GroundingClaims {
  lifecycleAuditIds: Set<string>;
  plannedDates: Map<string, NonNullable<suggestions.SuggestionItemInput['plannedDateEvidence']>>;
  relationships: Map<string, GroundedRelationship>;
  taskClaims: Map<string, NonNullable<suggestions.SuggestionItemInput['taskFieldEvidence']>>;
}

export function emptyGroundingClaims(): GroundingClaims {
  return {
    lifecycleAuditIds: new Set(),
    plannedDates: new Map(),
    relationships: new Map(),
    taskClaims: new Map(),
  };
}

/**
 * Source grounding for audited communication proposals, bound to one
 * extraction's sources, members and workspace objects.
 */
export interface ProposalGrounding {
  /** Grounds drafts without keeping claims; the audit uses it to find draft fields the sources do not support. */
  preview<T extends GroundableItem>(
    objects: CleanupObjectRow[],
    bundles: GroundableBundle<T>[],
  ): GroundableBundle<T>[];
  /** Grounds normalized proposals and returns the claims it verified. */
  ground<T extends GroundableItem>(
    objects: CleanupObjectRow[],
    bundles: GroundableBundle<T>[],
  ): { bundles: GroundableBundle<T>[]; claims: GroundingClaims };
}

export async function prepareProposalGrounding(
  scope: ReturnType<typeof withTeam>,
  input: {
    row: RawEventRow;
    text: string;
    profile: SourceProfile;
    prompt: string;
    conversation: ConversationEvidence | null;
    objects: WorkspaceObjects;
    pack: SourceEvidencePack;
    planning: PlanningContext;
  },
): Promise<ProposalGrounding> {
  const { row, text, prompt, conversation } = input;
  const { memberRows } = input.objects;
  const { packSources } = input.pack;
  const { workspaceTime, calendarRows, pendingTaskRows } = input.planning;
  const { meetingTranscript, audited: auditedSource } = input.profile;
  const conversationEventIds = conversation?.window.map((event) => event.id);
  const conversationTaskEvidence =
    auditedSource && conversationEventIds?.length && input.profile.humanCommunication
      ? await scope.suggestions.acceptedConversationTaskEvidence(conversationEventIds)
      : undefined;
  const groundingContext = (objects: CleanupObjectRow[]) => ({
    conversationEventIds,
    conversationTaskEvidence,
    reviewedLaterEmailIds: conversation?.reviewedLaterEmailIds,
    emailChronologyLookahead: conversation?.emailChronologyLookahead,
    packet: prompt,
    source: row.source,
    timezone: workspaceTime.timezone,
    members: memberRows,
    hubs: objects
      .filter((object) =>
        (suggestions.WORKSPACE_HUB_TYPES as readonly string[]).includes(object.type),
      )
      .map((object) => ({
        id: object.id,
        type: object.type,
        name: object.canonicalName,
        aliases: aliasesForRow(object),
      })),
    objects: objects.map((object) => ({
      ...object,
      name: object.canonicalName,
      aliases: Array.isArray(object.aliases)
        ? object.aliases.filter((alias): alias is string => typeof alias === 'string')
        : [],
    })),
    calendarTargets: calendarRows
      .filter((event) => event.visibility === 'team')
      .map(({ id, title }) => ({ id, title })),
    pendingNames: pendingTaskRows
      .filter((item) => item.operation === 'create')
      .map((item) => item.title),
    sources: [
      ...packSources.map((item) => ({
        id: item.rawEventId,
        source: item.source,
        text: item.contentText,
        occurredAt: item.occurredAt,
        authorUserId: item.authorUserId,
        emailEnvelopeSender:
          item.source === 'email'
            ? evidencePacks.emailEvidenceSender(item.sourceMetadata).envelopeEmail
            : undefined,
        speakerContext: sourceContextForPrompt(
          item.source,
          item.sourceMetadata,
          item.authorUserId,
          memberRows,
          item.rawEventId,
        ),
      })),
      ...(conversation?.window ?? []).map((event) => ({
        id: event.id,
        source: row.source,
        text: event.contentText,
        occurredAt: event.occurredAt,
        authorUserId: event.authorUserId,
        emailEnvelopeSender:
          row.source === 'email'
            ? evidencePacks.emailEvidenceSender(event.sourceMetadata).envelopeEmail
            : undefined,
        speakerContext: sourceContextForPrompt(
          row.source,
          event.sourceMetadata,
          event.authorUserId,
          memberRows,
          event.id,
        ),
      })),
      {
        id: row.id,
        source: row.source,
        text,
        occurredAt: row.occurredAt,
        authorUserId: meetingTranscript ? null : row.authorUserId,
        emailEnvelopeSender:
          row.source === 'email'
            ? evidencePacks.emailEvidenceSender(row.sourceMetadata).envelopeEmail
            : undefined,
        speakerContext: sourceContextForPrompt(
          row.source,
          row.sourceMetadata,
          meetingTranscript ? null : row.authorUserId,
          memberRows,
          row.id,
        ),
      },
    ],
  });
  return {
    preview: (objects, bundles) =>
      groundCommunicationBundles({ ...groundingContext(objects), bundles }),
    ground: (objects, bundles) => {
      const claims = emptyGroundingClaims();
      return {
        bundles: groundCommunicationBundles({
          verifiedLifecycleAuditIds: claims.lifecycleAuditIds,
          verifiedPlannedDates: claims.plannedDates,
          verifiedRelationships: claims.relationships,
          verifiedTaskClaims: claims.taskClaims,
          ...groundingContext(objects),
          bundles,
        }),
        claims,
      };
    },
  };
}
