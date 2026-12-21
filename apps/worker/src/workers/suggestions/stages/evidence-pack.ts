import { entities } from '@timeline/db';
import { evidencePacks, type withTeam } from '@timeline/shared';
import { and, eq, inArray, isNull } from 'drizzle-orm';

import type { SuggestionDeps } from '#src/workers/suggestions/deps.js';
import { buildProposalEvidencePack } from '#src/workers/suggestions/evidence.js';
import type { ExtractionSource } from '#src/workers/suggestions/sources/types.js';
import type { WorkspaceObjects } from '#src/workers/suggestions/stages/workspace-objects.js';

/**
 * Builds the cross-source evidence pack for the source and adds the existing
 * objects its imported rows link to into the matching set.
 */
export async function buildSourceEvidencePack(
  deps: Pick<SuggestionDeps, 'db' | 'evidence'>,
  scope: ReturnType<typeof withTeam>,
  input: { source: ExtractionSource; text: string; objects: WorkspaceObjects },
) {
  const { source, text } = input;
  const { teamId } = source;
  const rawEventId = source.anchor.id;
  const { matchingEntityRows } = input.objects;
  // An email page can exceed the pack's core limit: keep its unreviewed emails, then the
  // newest context, in window order.
  const window = source.conversation?.window ?? [];
  const pending = (event: { id: string }) => source.conversation?.completeEmailIds?.has(event.id);
  const preferred = [...window.filter(pending), ...window.filter((e) => !pending(e)).reverse()];
  const kept = new Set(
    [...new Set([rawEventId, ...preferred.map((event) => event.id)])].slice(
      0,
      evidencePacks.EVIDENCE_PACK_POLICIES.proposal.maxCoreEvents,
    ),
  );
  const evidencePack = await buildProposalEvidencePack(
    deps.db,
    scope,
    deps.evidence.buildPack,
    rawEventId,
    {
      coreRawEventIds: window.filter((event) => kept.has(event.id)).map((event) => event.id),
      ...source.packInput(text),
    },
  );
  // Pack rows are clipped for the prompt, which carries the full anchor and window
  // text elsewhere; checks against a cited row read that full text.
  const fullText = new Map([
    ...window.map((event) => [event.id, event.contentText] as const),
    [source.anchorPackId, text],
  ]);
  const packSources = evidencePack.items.map((item) => ({
    ...item,
    contentText: fullText.get(item.id) ?? item.contentText,
  }));
  const importTargets = await scope.timeline.importTargets(
    evidencePack.items
      .filter((item) => item.source === 'integration')
      .map((item) => item.rawEventId),
    true,
  );
  const targetIds = [...new Set(importTargets.map((target) => target.entityId))];
  if (targetIds.length) {
    const imported = await deps.db
      .select()
      .from(entities)
      .where(
        and(
          eq(entities.teamId, teamId),
          inArray(entities.id, targetIds),
          isNull(entities.mergedIntoId),
          isNull(entities.archivedAt),
        ),
      );
    for (const entity of imported)
      if (!matchingEntityRows.some((row) => row.id === entity.id))
        matchingEntityRows.push({ ...entity, name: entity.canonicalName });
  }
  return { evidencePack, packSources, importTargets, targetIds };
}

export type SourceEvidencePack = Awaited<ReturnType<typeof buildSourceEvidencePack>>;
