import { type Db, type entities, rawEvents } from '@timeline/db';
import {
  childLogger,
  type evidencePacks,
  type getEnv,
  integrations,
  llm,
  type queue,
} from '@timeline/shared';
import { NIL_UUID } from '@timeline/shared/identifiers';
import type * as taskCategories from '@timeline/shared/task-categories';
import { eq, sql } from 'drizzle-orm';

export const log = childLogger('worker:suggestions');
export const PSEUDO_USER = NIL_UUID;

const SUGGESTION_CODE_VERSION = '2026-11-engine-v4-evidence';

export interface SuggestionWorkerDeps {
  db: Db;
}

export interface SuggestionWorkerIO {
  maintenanceLease?: { id: string; token: string };
  dispatchGlobalCleanup?: boolean;
  recordMaintenanceCandidates?: Set<string>;
  getEnv?: typeof getEnv;
  chatStructured?: typeof llm.chatStructured;
  auditCommunication?: typeof llm.chatStructured;
  reviewProposalEvidence?: typeof llm.chatStructured;
  modelId?: string;
  enqueueSuggestionJob?: typeof queue.enqueueSuggestionJob;
  classifyTaskCategories?: typeof taskCategories.classifyTaskCategories;
  classifyTaskCategory?: typeof taskCategories.classifyTaskCategory;
  buildEvidencePack?: typeof evidencePacks.buildEvidencePack;
  takeIngestProcessingSlot?: typeof integrations.takeConnectionIngestSlot;
  /** Test seam for object-cleanup identity re-extract evidence. */
  identityEvidence?: (
    objectIds: string[],
  ) => Promise<{ objectId: string; rawEventId: string; text: string }[]>;
}

/** Keep only concrete raw-event ids so postgres.js never sees undefined bindings. */
export function usableRawEventIds(ids: Iterable<unknown>): string[] {
  return [
    ...new Set(
      [...ids].filter((id): id is string => typeof id === 'string' && id.trim().length > 0),
    ),
  ];
}

export type RawEventRow = typeof rawEvents.$inferSelect;

export type EntityType = (typeof entities.$inferSelect)['type'];

export function makeModelVersion(modelId: string): string {
  return `${modelId}@${SUGGESTION_CODE_VERSION}`;
}

/**
 * Events and conversation reviews run on the suggestions model. Documents and
 * cleanup repairs stay on extraction: their stored model version decides
 * reprocessing, so moving them would rerun every document and repair.
 */
export function suggestionModelId(
  io: SuggestionWorkerIO,
  path: 'events' | 'documents' | 'cleanup',
) {
  return (
    io.modelId ??
    (path === 'events' ? llm.TIMELINE_MODELS.suggestions.id : llm.TIMELINE_MODELS.extraction.id)
  );
}

export function truncate(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

export function extractionSettled(meta: Record<string, unknown>): boolean {
  return (
    typeof meta.extraction_model_version === 'string' ||
    typeof meta.extracted_at === 'string' ||
    typeof meta.extraction_skipped_at === 'string' ||
    typeof meta.extraction_failed_at === 'string'
  );
}

export async function stampSuggestionMetadata(
  db: Db,
  rawEventId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  await db
    .update(rawEvents)
    .set({
      sourceMetadata: sql`COALESCE(${rawEvents.sourceMetadata}, '{}'::jsonb) || ${JSON.stringify(
        patch,
      )}::jsonb`,
    })
    .where(eq(rawEvents.id, rawEventId));
}

/**
 * Integration rows reach the LLM proposal path only when the writer stamped
 * them `signal_class=communication` (Granola notes, Notion pages, judged Drive
 * diffs, synced Slack). Rows without a stored class stay on the structured
 * path: the resolver's legacy fallback is `communication`, which would
 * silently widen proposal origination for already-ingested provider rows.
 */
export function isCommunicationIntegrationEvent(
  row: Pick<RawEventRow, 'source' | 'sourceMetadata'>,
): boolean {
  if (row.source !== 'integration') return false;
  const metadata = recordFromUnknown(row.sourceMetadata);
  // A billing-deferred row has no accepted-source admission, so it must not
  // reach inference even when a replay enqueues it.
  const billingDeferred =
    metadata.billing_enrichment_deferred === true ||
    metadata.billing_enrichment_deferred === 'true';
  return (
    metadata.signal_class === 'communication' &&
    !billingDeferred &&
    integrations.integrationExtractSkipReason({ sourceMetadata: row.sourceMetadata }) === null
  );
}

export type CleanupObjectRow = Pick<
  typeof entities.$inferSelect,
  'id' | 'teamId' | 'type' | 'canonicalName' | 'aliases' | 'metadata' | 'status' | 'updatedAt'
> & { archivedAt?: Date | null };

export function recordFromUnknown(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
