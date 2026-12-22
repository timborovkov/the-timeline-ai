import { rawEvents } from '@timeline/db';
import { type queue, suggestions, withTeam } from '@timeline/shared';
import { isBillingAdmissionError } from '@timeline/shared/billing';
import { and, desc, eq, sql } from 'drizzle-orm';

import {
  log,
  makeModelVersion,
  PSEUDO_USER,
  suggestionModelId,
} from '#src/workers/suggestions/common.js';
import type { SuggestionDeps, SuggestionJobState } from '#src/workers/suggestions/deps.js';
import { runSuggestionExtraction } from '#src/workers/suggestions/extraction.js';
import { documentChunkSource } from '#src/workers/suggestions/sources/document.js';

export async function processDocumentSuggestions(
  deps: SuggestionDeps,
  data: queue.SuggestionDocumentJobData,
  state: SuggestionJobState,
) {
  const scope = withTeam(deps.db, data.teamId, PSEUDO_USER, { skipMembershipCheck: true });
  const version = await scope.documents.getDocumentVersion(data.documentVersionId);
  if (!version?.sourceEventId || !['chunked', 'embedded'].includes(version.processingStatus))
    return;
  const document = await scope.documents.getDocument(version.documentId);
  if (document?.visibility !== 'team' || document.currentVersionId !== version.id) return;
  const [uploadSource] = await deps.db
    .select()
    .from(rawEvents)
    .where(and(eq(rawEvents.teamId, data.teamId), eq(rawEvents.id, version.sourceEventId)))
    .limit(1);
  const sourceMeta = (uploadSource?.sourceMetadata ?? {}) as Record<string, unknown>;
  if (!uploadSource || (sourceMeta.object_suggestions_enabled === false && !data.explicitRequest))
    return;
  const chunks = await scope.documents.listDocumentVersionChunks(version.id);
  if (!chunks.length) return;
  const modelId = suggestionModelId(deps.models, 'documents');
  // Re-extraction replaces immutable chunk rows even when the uploaded version
  // stays the same. A completed run only covers that exact chunk generation.
  const chunkGeneration = suggestions.suggestionDedupeKey(chunks.map((chunk) => chunk.id).sort());
  const policy = `document:${version.id}:${makeModelVersion(modelId)}:${chunkGeneration}`;
  const previous = await scope.engineMaintenance.latestRuns();
  if (previous.some((run) => run.kind === policy && run.status === 'completed')) return;
  const run = await scope.engineMaintenance.beginCleanup(policy);
  if (run.status === 'completed') return;
  const lease = await scope.engineMaintenance.claimRun(run.id);
  if (!lease) return;
  const checkpoint = (input: Parameters<typeof scope.engineMaintenance.checkpoint>[1]) =>
    scope.engineMaintenance.checkpoint(run.id, input, lease);
  const leaseHeartbeat = setInterval(() => {
    void scope.engineMaintenance.renewRun(run.id, lease).catch(() => {
      log.warn({ runId: run.id }, 'maintenance lease renewal failed');
    });
  }, 60_000);
  const start = run.cursor ? chunks.findIndex((chunk) => chunk.id === run.cursor) + 1 : 0;
  let examined = run.examined;
  try {
    let source = uploadSource;
    if (source.visibility !== 'team') {
      // Sharing the document leaves its historical private upload untouched.
      // Reuse the real sharing event as the public lifecycle anchor; citations
      // still point to the immutable chunk under current document authority.
      const [authority] = await deps.db
        .select()
        .from(rawEvents)
        .where(
          and(
            eq(rawEvents.teamId, data.teamId),
            eq(rawEvents.source, 'document'),
            eq(rawEvents.visibility, 'team'),
            sql`${rawEvents.sourceMetadata}->>'document_id' = ${document.id}`,
            sql`${rawEvents.sourceMetadata}->>'action' = 'visibility_change'`,
            sql`COALESCE(${rawEvents.sourceMetadata}->>'deleted', 'false') <> 'true'`,
          ),
        )
        .orderBy(desc(rawEvents.occurredAt), desc(rawEvents.id))
        .limit(1);
      if (!authority)
        throw new Error('Document sharing evidence unavailable; retry after sharing the document');
      source = authority;
    }
    for (const chunk of chunks.slice(start)) {
      const current = await scope.documents.getDocument(document.id);
      if (current?.currentVersionId !== version.id || current.visibility !== 'team') {
        await checkpoint({
          status: 'paused',
          metadata: { reason: 'source_superseded_or_restricted' },
        });
        return;
      }
      await runSuggestionExtraction(
        deps,
        documentChunkSource(
          {
            anchor: { ...source, contentText: chunk.text },
            teamId: data.teamId,
            modelId,
            modelVersion: makeModelVersion(modelId),
          },
          {
            id: document.id,
            versionId: version.id,
            chunkId: chunk.id,
            chunkIndex: chunk.chunkIndex,
          },
        ),
        { ...state, maintenanceLease: { id: run.id, token: lease } },
      );
      examined++;
      await checkpoint({ cursor: chunk.id, examined, status: 'running' });
    }
    await checkpoint({ status: 'completed', examined });
  } catch (error) {
    await checkpoint({
      status: isBillingAdmissionError(error) ? 'paused' : 'failed',
      metadata: { reason: 'document_proposal_failed' },
    });
    throw error;
  } finally {
    clearInterval(leaseHeartbeat);
    await scope.engineMaintenance.releaseRun(run.id, lease);
  }
}
