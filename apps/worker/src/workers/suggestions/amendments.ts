import {
  agentSuggestionEvidence,
  agentSuggestionItems,
  agentSuggestions,
  type Db,
} from '@timeline/db';
import { suggestions, type withTeam } from '@timeline/shared';
import { documentProposalEvidenceIsCurrent } from '@timeline/shared/documents';
import { and, eq, inArray } from 'drizzle-orm';

import { recordFromUnknown } from '#src/workers/suggestions/common.js';
import {
  filterExistingRelationshipItems,
  type RelationshipDedupeContext,
} from '#src/workers/suggestions/relationships.js';
import type { SuggestionBundleOutput } from '#src/workers/suggestions/schemas.js';

interface PendingTaskAmendment {
  id: string;
  proposal: Parameters<
    ReturnType<typeof withTeam>['suggestions']['createOrMergeSuggestionBundle']
  >[0];
}

export async function preparePendingTaskAmendments(args: {
  db: Db;
  teamId: string;
  scope: ReturnType<typeof withTeam>;
  qualified: suggestions.QualifiedWorkspaceHubs;
  relationshipDedupe: RelationshipDedupeContext;
  evidenceEventIds: string[];
  quoteByEventId: Map<string, string>;
  evidenceText: string;
}): Promise<PendingTaskAmendment[]> {
  if (
    !args.qualified.uniqueProject &&
    !args.qualified.uniqueCompany &&
    !suggestions.uniqueWorkItemAliasesFromText(args.evidenceText)
  ) {
    return [];
  }
  if (args.evidenceEventIds.length === 0) return [];

  const queryCandidates = (onlyOverlapping: boolean) =>
    args.db
      .select({
        suggestionId: agentSuggestions.id,
        suggestionDedupeKey: agentSuggestions.dedupeKey,
        suggestionTitle: agentSuggestions.title,
        suggestionSummary: agentSuggestions.summary,
        suggestionReason: agentSuggestions.reason,
        suggestionConfidence: agentSuggestions.confidence,
        itemId: agentSuggestionItems.id,
        itemTitle: agentSuggestionItems.title,
        itemPayload: agentSuggestionItems.proposedPayload,
        evidenceId: agentSuggestionEvidence.rawEventId,
        itemDedupeKey: agentSuggestionItems.dedupeKey,
        itemMetadata: agentSuggestionItems.metadata,
      })
      .from(agentSuggestionItems)
      .innerJoin(agentSuggestions, eq(agentSuggestions.id, agentSuggestionItems.suggestionId))
      .innerJoin(
        agentSuggestionEvidence,
        eq(agentSuggestionEvidence.suggestionId, agentSuggestions.id),
      )
      .where(
        and(
          eq(agentSuggestionItems.teamId, args.teamId),
          eq(agentSuggestions.teamId, args.teamId),
          eq(agentSuggestionItems.status, 'pending'),
          inArray(agentSuggestions.status, ['pending', 'partially_resolved']),
          eq(agentSuggestionItems.operation, 'create'),
          inArray(agentSuggestionItems.targetKind, ['task', 'object']),
          eq(agentSuggestions.visibility, 'team'),
          documentProposalEvidenceIsCurrent(args.teamId, agentSuggestions.metadata),
          onlyOverlapping
            ? inArray(agentSuggestionEvidence.rawEventId, args.evidenceEventIds)
            : undefined,
        ),
      )
      .limit(onlyOverlapping ? 50 : 201);
  const [evidenceMatches, candidates] = await Promise.all([
    queryCandidates(true),
    queryCandidates(false),
  ]);
  const normalizeMention = (value: string) =>
    value
      .toLocaleLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .replace(/\b(?:the|a|an)\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  const normalizedEvidence = ` ${normalizeMention(args.evidenceText)} `;
  const projectName = args.qualified.uniqueProject
    ? normalizeMention(args.qualified.uniqueProject.name)
    : null;
  const mentioned = candidates.filter((row) => {
    const payload = recordFromUnknown(row.itemPayload);
    if (payload.type && payload.type !== 'task') return false;
    const name = typeof payload.canonicalName === 'string' ? payload.canonicalName : row.itemTitle;
    const normalized = normalizeMention(name);
    return normalized.split(' ').length >= 3 && normalizedEvidence.includes(` ${normalized} `);
  });
  const named = mentioned[0];
  const taskName = named
    ? normalizeMention(
        typeof recordFromUnknown(named.itemPayload).canonicalName === 'string'
          ? String(recordFromUnknown(named.itemPayload).canonicalName)
          : named.itemTitle,
      )
    : null;
  const sentences = args.evidenceText.split(/(?<=[.!?])\s+|\n+/u);
  const explicitLink =
    taskName &&
    projectName &&
    sentences.some((sentence, index) => {
      const next = sentences[index + 1] ?? '';
      const assertion = normalizeMention(sentence);
      const following = normalizeMention(next);
      if (
        /[?]/.test(sentence) ||
        /\b(?:if|unless|whether|could|would|should|maybe|perhaps|not|never)\b/i.test(sentence)
      )
        return false;
      const subject = assertion.replace(/^please /, '');
      if (
        ['for', 'is for', 'belongs to', 'is part of'].some(
          (relation) => subject === `${taskName} ${relation} ${projectName}`,
        )
      )
        return true;
      // Accept the direct continuation "[task]. It is for [project]." only.
      return subject === taskName && !/[?]/.test(next) && following === `it is for ${projectName}`;
    });
  // Overflow disables cross-source matching, never the indexed overlap path.
  // A name and a project elsewhere in the same message are not a relation.
  const uniqueMention =
    candidates.length < 201 &&
    explicitLink &&
    !/\b(?:not|never|unrelated|maybe|perhaps|uncertain)\b/i.test(args.evidenceText) &&
    new Set(mentioned.map((row) => row.itemId)).size === 1
      ? named?.itemId
      : undefined;
  const overlapping = [
    ...evidenceMatches,
    ...candidates.filter((row) => row.itemId === uniqueMention),
  ];
  const suggestionIds = [...new Set(overlapping.map((row) => row.suggestionId))];
  if (suggestionIds.length === 0) return [];

  const itemRows = await args.db
    .select({
      suggestionId: agentSuggestionItems.suggestionId,
      operation: agentSuggestionItems.operation,
      targetKind: agentSuggestionItems.targetKind,
      targetId: agentSuggestionItems.targetId,
      title: agentSuggestionItems.title,
      description: agentSuggestionItems.description,
      dedupeKey: agentSuggestionItems.dedupeKey,
      payload: agentSuggestionItems.proposedPayload,
      metadata: agentSuggestionItems.metadata,
      status: agentSuggestionItems.status,
    })
    .from(agentSuggestionItems)
    .where(
      and(
        eq(agentSuggestionItems.teamId, args.teamId),
        inArray(agentSuggestionItems.suggestionId, suggestionIds),
        inArray(agentSuggestionItems.status, ['pending', 'failed']),
      ),
    );

  const itemsBySuggestion = new Map<string, typeof itemRows>();
  for (const row of itemRows) {
    const items = itemsBySuggestion.get(row.suggestionId) ?? [];
    items.push(row);
    itemsBySuggestion.set(row.suggestionId, items);
  }

  const prepared: PendingTaskAmendment[] = [];
  for (const suggestionId of suggestionIds) {
    const header = overlapping.find((row) => row.suggestionId === suggestionId);
    const rows = itemsBySuggestion.get(suggestionId) ?? [];
    if (!header || rows.length === 0) continue;
    if (
      rows.some((row) =>
        Object.hasOwn(recordFromUnknown(row.metadata), 'proposal_edited_by_user_id'),
      )
    ) {
      continue;
    }
    if (
      !overlapping.some(
        (row) =>
          row.suggestionId === suggestionId && args.evidenceEventIds.includes(row.evidenceId),
      ) &&
      rows.filter(
        (row) =>
          row.operation === 'create' && (row.targetKind === 'task' || row.targetKind === 'object'),
      ).length !== 1
    )
      continue;
    const before = rows.map((row) => ({
      operation: row.operation,
      targetKind: row.targetKind,
      title: row.title,
      description: row.description,
      proposedPayload:
        row.payload && typeof row.payload === 'object' && !Array.isArray(row.payload)
          ? (row.payload as Record<string, unknown>)
          : {},
    }));
    const [attached] = suggestions.stampUniqueWorkItemAliasesOntoBundles({
      bundles: suggestions.attachUniqueHubsToBundles({
        bundles: [{ items: before }],
        qualified: evidenceMatches.some((row) => row.suggestionId === suggestionId)
          ? args.qualified
          : { ...args.qualified, uniqueCompany: null },
      }),
      text: args.evidenceText,
    });
    const filtered = attached
      ? filterExistingRelationshipItems(attached as SuggestionBundleOutput, args.relationshipDedupe)
      : null;
    if (!filtered || !suggestions.hubsChanged(before, filtered.items)) continue;
    const usedItemDedupeKeys = new Set<string>();
    prepared.push({
      id: suggestionId,
      proposal: {
        source: 'background',
        title: header.suggestionTitle,
        summary: header.suggestionSummary,
        reason:
          header.suggestionReason ??
          'Later evidence uniquely names the client or project this pending task belongs to.',
        confidence:
          header.suggestionConfidence === 'low' ||
          header.suggestionConfidence === 'medium' ||
          header.suggestionConfidence === 'high'
            ? header.suggestionConfidence
            : 'medium',
        dedupeKey: header.suggestionDedupeKey,
        visibility: 'team',
        evidence: args.evidenceEventIds.map((rawEventId) => ({
          rawEventId,
          quote: args.quoteByEventId.get(rawEventId) ?? null,
          metadata: { kind: 'mentioned_hub_amend' },
        })),
        metadata: { mentioned_hub_amend: true },
        items: filtered.items.map((item, index) => {
          const proposedPayload = item.proposedPayload;
          const existing = rows.find((row) => {
            if (usedItemDedupeKeys.has(row.dedupeKey)) return false;
            if (row.operation !== item.operation || row.targetKind !== item.targetKind)
              return false;
            if (item.targetKind === 'object_relationship') {
              const payload = recordFromUnknown(row.payload);
              return (
                payload.toEntityId === proposedPayload.toEntityId &&
                payload.fromRef === proposedPayload.fromRef
              );
            }
            return row.title === item.title;
          });
          if (existing) usedItemDedupeKeys.add(existing.dedupeKey);
          return {
            operation: item.operation,
            targetKind: item.targetKind,
            targetId: existing?.targetId ?? null,
            title: item.title,
            description: item.description ?? null,
            dedupeKey:
              existing?.dedupeKey ??
              suggestions.suggestionDedupeKey({
                kind: 'mentioned_hub_relationship',
                suggestionId,
                index,
                targetKind: item.targetKind,
                title: item.title,
                proposedPayload,
              }),
            proposedPayload,
          };
        }),
      },
    });
  }
  return prepared;
}
