import { type Db, rawEvents } from '@timeline/db';
import { eq, sql } from 'drizzle-orm';

import { admitAcceptedSourceEnrichment } from '#src/billing/runtime.js';
import { getEnv } from '#src/env.js';
import { childLogger } from '#src/logger.js';

const log = childLogger('raw-event-enrichment');

export interface RawEventRef {
  rawEventId: string;
  teamId: string;
}

/** Injected so surfaces hand off to workers without depending on BullMQ directly. */
export interface ExtractEnqueueDeps {
  enqueueExtract(input: RawEventRef): Promise<void>;
}

/** Event-body embedding; extraction still embeds facts when this is not wired. */
export interface EmbedEnqueueDeps {
  enqueueEmbed(input: RawEventRef): Promise<void>;
}

export interface SuggestionEnqueueDeps {
  enqueueSuggestion(input: RawEventRef & { awaitExtraction?: boolean }): Promise<void>;
}

export interface RawEventEnrichmentDeps {
  db: Db;
  extract?: ExtractEnqueueDeps;
  embed?: EmbedEnqueueDeps;
  suggestions?: SuggestionEnqueueDeps;
}

export type EnrichmentStage = 'queue' | 'extraction' | 'embedding' | 'suggestions';
export type EnrichmentEnqueueOutcome = 'enqueued' | 'failed' | 'not_configured';

/**
 * Stamps `<stage>_failed_at` and `<stage>_error` on the raw event. Job recovery
 * reports these as failed work and the timeline shows the stage as unavailable;
 * without the stamp an enqueue outage leaves no durable signal.
 */
export async function markEnrichmentEnqueueFailure(
  db: Db,
  rawEventId: string,
  stage: EnrichmentStage,
  err: unknown,
): Promise<void> {
  log.error({ err, rawEventId, stage }, 'raw event enrichment enqueue failed');
  const patch = JSON.stringify({
    [`${stage}_failed_at`]: new Date().toISOString(),
    [`${stage}_error`]: `enqueue failed: ${
      err instanceof Error ? err.message.slice(0, 480) : 'unknown'
    }`,
  });
  await db
    .update(rawEvents)
    .set({
      sourceMetadata: sql`COALESCE(${rawEvents.sourceMetadata}, '{}'::jsonb) || ${patch}::jsonb`,
    })
    .where(eq(rawEvents.id, rawEventId))
    .catch((markErr: unknown) => {
      log.error({ err: markErr, rawEventId, stage }, 'failed to mark enrichment enqueue failure');
    });
}

/** Enqueues one stage. A failure is stamped on the event instead of thrown: the text is already durable. */
export async function enqueueEnrichmentStage(
  db: Db,
  ref: RawEventRef,
  stage: Exclude<EnrichmentStage, 'queue'>,
  enqueue: ((input: RawEventRef) => Promise<void>) | undefined,
): Promise<EnrichmentEnqueueOutcome> {
  if (!enqueue) return 'not_configured';
  try {
    await enqueue({ rawEventId: ref.rawEventId, teamId: ref.teamId });
    return 'enqueued';
  } catch (err) {
    await markEnrichmentEnqueueFailure(db, ref.rawEventId, stage, err);
    return 'failed';
  }
}

/**
 * Enqueues extraction, embedding and (optionally) suggestions independently:
 * the workers consume separate queues, so one failed enqueue never blocks another.
 */
export async function enqueueRawEventEnrichment(
  deps: RawEventEnrichmentDeps,
  ref: RawEventRef,
  options: { suggestions?: boolean } = {},
): Promise<Record<Exclude<EnrichmentStage, 'queue'>, EnrichmentEnqueueOutcome>> {
  const { extract, embed } = deps;
  const suggest = options.suggestions === false ? undefined : deps.suggestions;
  const [extraction, embedding, suggestions] = await Promise.all([
    enqueueEnrichmentStage(
      deps.db,
      ref,
      'extraction',
      extract && ((i) => extract.enqueueExtract(i)),
    ),
    enqueueEnrichmentStage(deps.db, ref, 'embedding', embed && ((i) => embed.enqueueEmbed(i))),
    enqueueEnrichmentStage(
      deps.db,
      ref,
      'suggestions',
      suggest && ((i) => suggest.enqueueSuggestion({ ...i, awaitExtraction: Boolean(extract) })),
    ),
  ]);
  return { extraction, embedding, suggestions };
}

/** Billing admission, then enrichment. Returns false when enrichment was deferred. */
export async function admitAndEnqueueRawEventEnrichment(
  deps: RawEventEnrichmentDeps,
  row: { id: string; teamId: string; authorUserId?: string | null },
): Promise<boolean> {
  const admitted = await admitAcceptedSourceEnrichment({
    db: deps.db,
    teamId: row.teamId,
    ...(row.authorUserId ? { userId: row.authorUserId } : {}),
    rawEventId: row.id,
  });
  if (!admitted) return false;
  await enqueueRawEventEnrichment(deps, { rawEventId: row.id, teamId: row.teamId });
  return true;
}

/** Queue-backed enrichment deps for runtimes that share the process queue client. */
export function queueEnrichmentDeps(): Omit<RawEventEnrichmentDeps, 'db'> {
  if (!getEnv().REDIS_URL) return {};
  return {
    extract: {
      async enqueueExtract(input) {
        const queue = await import('#src/queue/index.js');
        await queue.enqueueExtractJob(input);
      },
    },
    embed: {
      async enqueueEmbed(input) {
        const queue = await import('#src/queue/index.js');
        await queue.enqueueEmbedJob(input);
      },
    },
    suggestions: {
      async enqueueSuggestion(input) {
        const queue = await import('#src/queue/index.js');
        await queue.enqueueSuggestionJob(input);
      },
    },
  };
}
