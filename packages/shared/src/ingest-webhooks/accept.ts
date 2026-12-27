import { createHash } from 'node:crypto';

import { type Db, rawEvents } from '@timeline/db';
import type { EventVisibility } from '@timeline/db/contracts/workspace-access';
import { and, eq, sql } from 'drizzle-orm';

import { admitAcceptedSourceEnrichment } from '#src/billing/runtime.js';
import { sourceMetadataWithConversationArtifacts } from '#src/conversational/contact-artifacts.js';
import { reconcileLinkArtifactsForRawEvent } from '#src/conversational/link-artifacts.js';
import { type TimelineEventClass } from '#src/event-class.js';
import { childLogger } from '#src/logger.js';
import { enqueueEmbedJob, enqueueExtractJob, enqueueSuggestionJob } from '#src/queue/queues.js';
import {
  enqueueRawEventEnrichment,
  markEnrichmentEnqueueFailure,
} from '#src/raw-events/enrichment-enqueue.js';
import { normalizeRawEventsToEvidenceBestEffort } from '#src/reconciliation/normalization.js';
import { inlineSourceSnapshotMetadata } from '#src/reconciliation/source-snapshot.js';
import { AGENT_MEMORY_WEBHOOK_NAME, agentCaptureFromEvent } from '#src/timeline/agent-capture.js';

const log = childLogger('ingest-webhooks');
const INGEST_WEBHOOK_SOURCE_SNAPSHOT_VERSION = 'ingest-webhook-source-snapshot-2026-07';

export type IngestEvidenceVisibility = EventVisibility;

export interface IngestEvidenceEnqueue {
  enqueueExtractJob: typeof enqueueExtractJob;
  enqueueEmbedJob: typeof enqueueEmbedJob;
  enqueueSuggestionJob: typeof enqueueSuggestionJob;
}

export interface AcceptIngestWebhookEvidenceInput {
  db: Db;
  teamId: string;
  webhookId: string;
  webhookName: string;
  credentialId: string | null;
  contentType: string;
  body: string;
  /** Readable text for the event; defaults to the webhook envelope around `body`. */
  contentText?: string;
  eventClass: TimelineEventClass;
  visibility: IngestEvidenceVisibility;
  visibilityOwnerUserId: string | null;
  authorUserId: string | null;
  proposalGenerationEnabled: boolean;
  receivedAt?: Date;
  requestHeaders?: Record<string, string>;
  extraMetadata?: Record<string, unknown>;
  enqueue?: IngestEvidenceEnqueue;
  /** When Redis/queue setup failed before enqueue, stamp `queue` failure and skip jobs. */
  queueUnavailable?: unknown;
}

export interface AcceptIngestWebhookEvidenceResult {
  status: 'accepted' | 'duplicate';
  rawEventId: string | null;
  evidenceIds: string[];
  billingDeferred: boolean;
  proposalsEnqueued: boolean;
}

function defaultEnqueue(): IngestEvidenceEnqueue {
  return { enqueueExtractJob, enqueueEmbedJob, enqueueSuggestionJob };
}

export function ingestWebhookDedupKey(
  webhookId: string,
  bodyHash: string,
  receivedAt: Date,
): string {
  return `${webhookId}:${receivedAt.toISOString().slice(0, 10)}:${bodyHash}`;
}

export function renderIngestWebhookContent(input: {
  webhookName: string;
  contentType: string;
  body: string;
}): string {
  return [
    `Ingest webhook: ${input.webhookName}`,
    `Content-Type: ${input.contentType}`,
    '',
    input.body.length > 0 ? input.body : '[empty payload]',
  ].join('\n');
}

/** Stored beside the payload so reads that skip the body can still name the agent. */
function declaredAgentMetadata(webhookName: string, body: string): Record<string, unknown> {
  if (webhookName !== AGENT_MEMORY_WEBHOOK_NAME) return {};
  const agent = agentCaptureFromEvent({
    source: 'ingest_webhook',
    sourceMetadata: { ingest_webhook_name: webhookName, source_snapshot: { body } },
  });
  return agent ? { agent: agent.identity } : {};
}

export function hashIngestWebhookBody(body: string): string {
  return createHash('sha256').update(body).digest('hex');
}

/**
 * Persist generic ingest-webhook evidence, normalize it, and enqueue the same
 * extract/embed/suggestion jobs as POST /api/webhooks/ingest. Callers must
 * already have authenticated a team (webhook credential or withTeam). This
 * never updates canonical workspace records.
 */
export async function acceptIngestWebhookEvidence(
  input: AcceptIngestWebhookEvidenceInput,
): Promise<AcceptIngestWebhookEvidenceResult> {
  const receivedAt = input.receivedAt ?? new Date();
  const bodyHash = hashIngestWebhookBody(input.body);
  const dedupKey = ingestWebhookDedupKey(input.webhookId, bodyHash, receivedAt);
  const contentText =
    input.contentText ??
    renderIngestWebhookContent({
      webhookName: input.webhookName,
      contentType: input.contentType,
      body: input.body,
    });
  const requestHeaders = input.requestHeaders ?? {};
  const sourceMetadata = sourceMetadataWithConversationArtifacts(
    {
      ingest_webhook_id: input.webhookId,
      ingest_webhook_credential_id: input.credentialId,
      ingest_webhook_name: input.webhookName,
      ingest_webhook_body_sha256: bodyHash,
      ingest_webhook_dedup_key: dedupKey,
      content_type: input.contentType,
      method: 'POST',
      received_at: receivedAt.toISOString(),
      request_headers: requestHeaders,
      proposal_generation_enabled: input.proposalGenerationEnabled,
      ...ingestWebhookSourcePayloadMetadata({
        webhookId: input.webhookId,
        credentialId: input.credentialId,
        webhookName: input.webhookName,
        contentType: input.contentType,
        method: 'POST',
        receivedAt,
        body: input.body,
        bodyHash,
        dedupKey,
        requestHeaders,
        proposalGenerationEnabled: input.proposalGenerationEnabled,
      }),
      event_class: input.eventClass,
      ...declaredAgentMetadata(input.webhookName, input.body),
      ...(input.extraMetadata ?? {}),
    },
    contentText,
  );

  const rows = await input.db
    .insert(rawEvents)
    .values({
      teamId: input.teamId,
      authorUserId: input.authorUserId,
      visibilityOwnerUserId: input.visibilityOwnerUserId,
      source: 'ingest_webhook',
      contentText,
      occurredAt: receivedAt,
      visibility: input.visibility,
      sourceMetadata,
    })
    .onConflictDoNothing()
    .returning({ id: rawEvents.id, teamId: rawEvents.teamId });
  const event = rows[0];
  if (!event) {
    const duplicate = await findDedupedEvent(input.db, input.teamId, dedupKey);
    if (duplicate) {
      const followUp = await processAcceptedIngestEvent({
        db: input.db,
        event: duplicate,
        contentText,
        receivedAt,
        proposalGenerationEnabled: input.proposalGenerationEnabled,
        authorUserId: input.authorUserId,
        ...(input.enqueue ? { enqueue: input.enqueue } : {}),
        ...(input.queueUnavailable !== undefined
          ? { queueUnavailable: input.queueUnavailable }
          : {}),
      });
      return {
        status: 'duplicate',
        rawEventId: duplicate.id,
        evidenceIds: followUp.evidenceIds,
        billingDeferred: followUp.billingDeferred,
        proposalsEnqueued: followUp.proposalsEnqueued,
      };
    }
    return {
      status: 'duplicate',
      rawEventId: null,
      evidenceIds: [],
      billingDeferred: false,
      proposalsEnqueued: false,
    };
  }

  const followUp = await processAcceptedIngestEvent({
    db: input.db,
    event,
    contentText,
    receivedAt,
    proposalGenerationEnabled: input.proposalGenerationEnabled,
    authorUserId: input.authorUserId,
    ...(input.enqueue ? { enqueue: input.enqueue } : {}),
    ...(input.queueUnavailable !== undefined ? { queueUnavailable: input.queueUnavailable } : {}),
  });
  return {
    status: 'accepted',
    rawEventId: event.id,
    evidenceIds: followUp.evidenceIds,
    billingDeferred: followUp.billingDeferred,
    proposalsEnqueued: followUp.proposalsEnqueued,
  };
}

function ingestWebhookSourcePayloadMetadata(input: {
  webhookId: string;
  credentialId: string | null;
  webhookName: string;
  contentType: string;
  method: string;
  receivedAt: Date;
  body: string;
  bodyHash: string;
  dedupKey: string;
  requestHeaders: Record<string, string>;
  proposalGenerationEnabled: boolean;
}): Record<string, unknown> {
  const snapshot = {
    provider: 'ingest_webhook',
    webhook_id: input.webhookId,
    credential_id: input.credentialId,
    webhook_name: input.webhookName,
    content_type: input.contentType,
    method: input.method,
    received_at: input.receivedAt.toISOString(),
    body_sha256: input.bodyHash,
    body: input.body,
    dedup_key: input.dedupKey,
    request_headers: input.requestHeaders,
    proposal_generation_enabled: input.proposalGenerationEnabled,
  };
  return inlineSourceSnapshotMetadata({
    snapshot,
    kind: 'ingest_webhook_payload',
    version: INGEST_WEBHOOK_SOURCE_SNAPSHOT_VERSION,
    ref: () => `inline://timeline/ingest-webhook/${input.webhookId}/${input.bodyHash}`,
  });
}

async function processAcceptedIngestEvent(input: {
  db: Db;
  event: { id: string; teamId: string };
  contentText: string;
  receivedAt: Date;
  proposalGenerationEnabled: boolean;
  authorUserId: string | null;
  enqueue?: IngestEvidenceEnqueue;
  queueUnavailable?: unknown;
}): Promise<{ evidenceIds: string[]; billingDeferred: boolean; proposalsEnqueued: boolean }> {
  const evidenceIds = await normalizeRawEventsToEvidenceBestEffort({
    db: input.db,
    teamId: input.event.teamId,
    rawEventIds: [input.event.id],
    source: 'ingest_webhook',
  });
  await reconcileIngestWebhookLinks(input.db, input.event, input.contentText, input.receivedAt);
  const processing = await enqueueIngestProcessing({
    db: input.db,
    event: input.event,
    proposalGenerationEnabled: input.proposalGenerationEnabled,
    authorUserId: input.authorUserId,
    ...(input.enqueue ? { enqueue: input.enqueue } : {}),
    ...(input.queueUnavailable !== undefined ? { queueUnavailable: input.queueUnavailable } : {}),
  });
  return { evidenceIds, ...processing };
}

async function reconcileIngestWebhookLinks(
  db: Db,
  event: { id: string; teamId: string },
  contentText: string,
  occurredAt: Date,
): Promise<void> {
  await reconcileLinkArtifactsForRawEvent(db, {
    teamId: event.teamId,
    rawEventId: event.id,
    text: contentText,
    occurredAt,
  }).catch((err: unknown) => {
    log.error({ err, rawEventId: event.id }, 'ingest webhook link artifact reconciliation failed');
  });
}

async function findDedupedEvent(
  db: Db,
  teamId: string,
  dedupKey: string,
): Promise<{ id: string; teamId: string } | null> {
  const rows = await db
    .select({ id: rawEvents.id, teamId: rawEvents.teamId })
    .from(rawEvents)
    .where(
      and(
        eq(rawEvents.teamId, teamId),
        eq(rawEvents.source, 'ingest_webhook'),
        // Restates the predicate of the partial unique index so Postgres can use it.
        sql`${rawEvents.sourceMetadata} ? 'ingest_webhook_dedup_key'`,
        sql`${rawEvents.sourceMetadata} ->> 'ingest_webhook_dedup_key' = ${dedupKey}`,
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

async function enqueueIngestProcessing(input: {
  db: Db;
  event: { id: string; teamId: string };
  proposalGenerationEnabled: boolean;
  authorUserId: string | null;
  enqueue?: IngestEvidenceEnqueue;
  queueUnavailable?: unknown;
}): Promise<{ billingDeferred: boolean; proposalsEnqueued: boolean }> {
  const admitted = await admitAcceptedSourceEnrichment({
    db: input.db,
    teamId: input.event.teamId,
    ...(input.authorUserId ? { userId: input.authorUserId } : {}),
    rawEventId: input.event.id,
  });
  if (!admitted) return { billingDeferred: true, proposalsEnqueued: false };
  if (input.queueUnavailable !== undefined) {
    await markEnrichmentEnqueueFailure(input.db, input.event.id, 'queue', input.queueUnavailable);
    return { billingDeferred: false, proposalsEnqueued: false };
  }

  let enqueue = input.enqueue;
  if (!enqueue) {
    try {
      enqueue = defaultEnqueue();
    } catch (err) {
      await markEnrichmentEnqueueFailure(input.db, input.event.id, 'queue', err);
      return { billingDeferred: false, proposalsEnqueued: false };
    }
  }

  const queue = enqueue;
  const outcomes = await enqueueRawEventEnrichment(
    {
      db: input.db,
      extract: { enqueueExtract: (ref) => queue.enqueueExtractJob(ref) },
      embed: { enqueueEmbed: (ref) => queue.enqueueEmbedJob(ref) },
      suggestions: {
        async enqueueSuggestion(ref) {
          await queue.enqueueSuggestionJob(ref);
        },
      },
    },
    { rawEventId: input.event.id, teamId: input.event.teamId },
    { suggestions: input.proposalGenerationEnabled },
  );
  return { billingDeferred: false, proposalsEnqueued: outcomes.suggestions === 'enqueued' };
}
