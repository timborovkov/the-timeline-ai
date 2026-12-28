import {
  type Db,
  documentChunks,
  documentExtractionAttempts,
  documents,
  documentVersions,
} from '@timeline/db';
import type { ExtractedRepresentationKind as RepresentationKind } from '@timeline/db/contracts/document-kinds';
import {
  childLogger,
  chunkText,
  deleteObject,
  getDocumentsBucket,
  getEnv,
  getObjectBuffer,
  getS3Client,
  isLikelyGeneratedDocumentName,
  llm,
  normalizeSuggestedTitle,
  putObject,
  queue,
} from '@timeline/shared';
import {
  assertTeamWriteCapacity,
  isBillingAdmissionError,
  VISION_BUDGET_DEFERRED,
  VisionBudgetDeferredError,
} from '@timeline/shared/billing';
import {
  type DocumentSummaryInput,
  type DocumentSummaryResult,
  EXTRACTION_ATTEMPT_STALE_MS,
  generateDocumentSummary,
} from '@timeline/shared/documents';
import * as extractProtocol from '@timeline/shared/integrations/drive-extract-protocol';
import { planDriveSync } from '@timeline/shared/integrations/google-drive-scheduling';
import { UnrecoverableError, type Worker } from 'bullmq';
import { and, asc, eq, lt, or, sql } from 'drizzle-orm';

import {
  ANYDOC_SANDBOX_MODEL,
  completeSandboxPageImages,
  extractOfficeForDocument,
  extractPdfForDocument,
  resolveAnydocFormatHint,
  shouldAcceptSandboxPdfText,
  type SandboxPdfExtractResult,
} from '#src/document-ingestion/pdf-extraction.js';
import { isDaytonaNotConfiguredError } from '#src/document-ingestion/types.js';
import { startQueueWorker } from '#src/job-runner.js';

export {
  ANYDOC_SANDBOX_MODEL,
  completeSandboxPageImages,
  shouldAcceptSandboxPdfText,
  type SandboxPdfExtractResult,
} from '#src/document-ingestion/pdf-extraction.js';

const log = childLogger('worker:document-extract');

interface DocumentExtractWorkerDeps {
  db: Db;
}

/**
 * Injectable IO surface for the document-extract handler. Production wires
 * the real S3 client + BullMQ queue (see `defaultProcessDeps`); tests pass
 * fakes that record what the handler would have done without touching
 * RustFS or Redis.
 */
export interface DocumentExtractIO {
  /** Fetch the blob from object storage. Defaults to RustFS via S3 SDK. */
  fetchBlob: (
    objectKey: string,
    maxBytes: number,
  ) => Promise<{ body: Buffer; contentType?: string }>;
  /** Enqueue one embed job per chunk. Defaults to the real BullMQ queue. */
  enqueueEmbed: (data: queue.EmbedJobData) => Promise<void>;
  enqueueSuggestions?: (data: queue.SuggestionJobData) => Promise<unknown>;
  /**
   * Gate for vision/OpenRouter. Called only when a route needs
   * `extractFromMedia` (images, sparse PDFs). Text, office anydoc, and
   * accepted sandbox PDFs must succeed without OpenRouter.
   */
  requireEnv: () => void;
  /**
   * Run vision-based OCR / transcription on a binary document. Defaults
   * to `llm.extractTextFromMedia` (OpenRouter vision model). Tests inject
   * a fake so they can exercise the routing without hitting OpenRouter.
   */
  extractFromMedia: (input: {
    body: Buffer;
    mediaType: string;
    filename: string;
    pageImages?: Buffer[];
  }) => Promise<{
    text: string;
    suggestedTitle?: string;
    visualDescription?: string;
    truncated?: true;
    model: string;
  }>;
  /**
   * Office text extraction (docx/pptx/xlsx/…). Production uses Daytona
   * anydoc; in-process mammoth is only for DOCUMENT_EXTRACT_ALLOW_INPROCESS
   * on DOCX.
   */
  extractOffice: (body: Buffer, formatHint: string) => Promise<{ text: string; model?: string }>;
  /**
   * Isolated PDF text extract (Daytona anydoc + optional page PNGs).
   * Tests inject fakes to assert accept/reject routing.
   */
  extractPdfSandbox: (body: Buffer) => Promise<SandboxPdfExtractResult>;
  /** Persist Drive transient extract JSON (success or visible failure). */
  writeDriveTransientResult: (objectKey: string, body: Buffer) => Promise<void>;
  /**
   * Read a previously persisted Drive transient extract JSON, or `null`
   * when the object is missing. Retries reuse this instead of re-fetching
   * source bytes that may already have been deleted.
   */
  readDriveTransientResult: (objectKey: string) => Promise<Buffer | null>;
  /** Resume `drive.file` after a transient extract result is durable. */
  resumeDriveFile: (input: {
    teamId: string;
    integrationId: string;
    fileId: string;
    extractId: string;
  }) => Promise<void>;
  /** Delete the uploaded Drive source bytes after resume is accepted. */
  deleteBlob: (objectKey: string) => Promise<void>;
  /**
   * Describe an uploaded version's extracted text for the Documents library.
   * Optional and best-effort: extraction succeeds without it.
   */
  summarizeDocument?: (input: DocumentSummaryInput) => Promise<DocumentSummaryResult | null>;
}

/** 25 MiB in-memory cap; matches the transcribe worker. */
const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024;
const DRIVE_TRANSIENT_RESULT_MAX_BYTES = extractProtocol.DRIVE_TRANSIENT_RESULT_MAX_BYTES;

function isMissingObjectError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = 'name' in err && typeof err.name === 'string' ? err.name : '';
  const code = 'Code' in err && typeof err.Code === 'string' ? err.Code : '';
  const status =
    '$metadata' in err &&
    err.$metadata &&
    typeof err.$metadata === 'object' &&
    'httpStatusCode' in err.$metadata
      ? err.$metadata.httpStatusCode
      : undefined;
  return name === 'NoSuchKey' || name === 'NotFound' || code === 'NoSuchKey' || status === 404;
}

function defaultIO(): DocumentExtractIO {
  return {
    async fetchBlob(objectKey, maxBytes) {
      return getObjectBuffer(getS3Client(), getDocumentsBucket(), objectKey, maxBytes);
    },
    enqueueSuggestions: queue.enqueueSuggestionJob,
    enqueueEmbed: queue.enqueueEmbedJob,
    async summarizeDocument(input) {
      if (!getEnv().OPENROUTER_API_KEY) return null;
      return generateDocumentSummary(input);
    },
    requireEnv() {
      const env = getEnv();
      if (!env.OPENROUTER_API_KEY) {
        throw new UnrecoverableError('document-extract: OPENROUTER_API_KEY not configured');
      }
    },
    async extractFromMedia(input) {
      return llm.extractTextFromMedia({
        body: input.body,
        mediaType: input.mediaType,
        filename: input.filename,
        ...(input.pageImages && input.pageImages.length > 0
          ? { pageImages: input.pageImages }
          : {}),
      });
    },
    async extractOffice(body, formatHint) {
      const result = await extractOfficeForDocument(body, formatHint);
      return { text: result.text, model: `${ANYDOC_SANDBOX_MODEL}+${result.method}` };
    },
    extractPdfSandbox(body) {
      return extractPdfForDocument(body);
    },
    async writeDriveTransientResult(objectKey, body) {
      await putObject(getS3Client(), {
        bucket: getDocumentsBucket(),
        key: objectKey,
        body,
        contentType: 'application/json',
      });
    },
    async readDriveTransientResult(objectKey) {
      try {
        const fetched = await getObjectBuffer(
          getS3Client(),
          getDocumentsBucket(),
          objectKey,
          DRIVE_TRANSIENT_RESULT_MAX_BYTES,
        );
        return fetched.body;
      } catch (err: unknown) {
        if (isMissingObjectError(err)) return null;
        throw err;
      }
    },
    async resumeDriveFile(input) {
      const scheduled = planDriveSync(input, {
        kind: 'extract_resume',
        fileId: input.fileId,
        extractId: input.extractId,
        triggeredBy: 'drive_extract',
      });
      await queue.enqueueIntegrationSyncJob({ kind: 'targeted', ...scheduled.task });
    },
    async deleteBlob(objectKey) {
      await deleteObject(getS3Client(), getDocumentsBucket(), objectKey);
    },
  };
}

// Code-version tag stamped on every successful extraction so the
// `redocument-extract` script can re-drive jobs whose chunking policy
// predates a change.
const EXTRACT_CODE_VERSION = '2026-08-c';

/**
 * Phase 9 document extract worker. One job per `document_versions.id`:
 *   1. Advisory-lock by version id (cross-process serialisation).
 *   2. Load version + document; bail unrecoverably on mismatch / missing.
 *   3. Download the blob from RustFS (or defer oversized versions).
 *   4. Route by content type → text:
 *        text/* → UTF-8; office → Daytona anydoc; PDF → Daytona anydoc
 *        (sparse → vision on page PNGs); images → vision.
 *   5. chunkText() to a uniform ~800/120 budget.
 *   6. Insert document_chunks rows + enqueue an embed job per chunk.
 *   7. Stamp version status = 'chunked' (embed promotes to 'embedded').
 *
 * Idempotency: the advisory lock + (document_version_id, chunk_index)
 * unique index together mean a duplicate enqueue is safe (the second
 * pass either finds the version past 'chunked' and exits or hits the
 * unique constraint and rolls back).
 */
interface DocumentExtractResult {
  documentVersionId?: string;
  chunkCount?: number;
  skipped?: boolean;
  reason?: string;
  driveFileId?: string;
}

interface ExtractedRepresentation {
  kind: RepresentationKind;
  text: string;
}

function metadataPreviewText(input: {
  label: 'Captured file' | 'Document';
  name: string;
  contentType: string | null;
  byteSize: number | null;
  reason: string;
}): string {
  return [
    `${input.label}: ${input.name}`,
    input.contentType ? `Content type: ${input.contentType}` : null,
    input.byteSize !== null ? `Size: ${String(input.byteSize)} bytes` : null,
    input.reason,
  ]
    .filter((line): line is string => Boolean(line))
    .join('\n');
}

/**
 * Pure-ish job handler. Called by the BullMQ Worker (production) and
 * directly by tests with injected IO. Side effects:
 *   - DB writes (status, chunks)
 *   - blob read via `io.fetchBlob`
 *   - embed enqueue via `io.enqueueEmbed`
 * No direct Redis/S3 references; both go through `io`.
 */
async function persistDriveTransientResult(
  io: DocumentExtractIO,
  data: queue.DriveTransientExtractJobData,
  payload: extractProtocol.DriveTransientExtractResultPayload,
): Promise<extractProtocol.DriveTransientExtractResultPayload> {
  const body = extractProtocol.driveTransientExtractResultBody(payload);
  await io.writeDriveTransientResult(data.resultObjectKey, body);
  return extractProtocol.parseDriveTransientExtractResult(body);
}

async function resumeAndCleanupDriveTransientExtract(
  io: DocumentExtractIO,
  data: queue.DriveTransientExtractJobData,
): Promise<void> {
  await io.resumeDriveFile({
    teamId: data.teamId,
    integrationId: data.integrationId,
    fileId: data.fileId,
    extractId: data.extractId,
  });
  try {
    await io.deleteBlob(data.objectKey);
  } catch (err) {
    log.warn({ err, objectKey: data.objectKey }, 'failed to delete Drive transient source blob');
  }
}

async function loadPersistedDriveTransientResult(
  io: DocumentExtractIO,
  resultObjectKey: string,
): Promise<extractProtocol.DriveTransientExtractResultPayload | null> {
  const body = await io.readDriveTransientResult(resultObjectKey);
  if (!body) return null;
  try {
    return extractProtocol.parseDriveTransientExtractResult(body);
  } catch (err) {
    log.warn({ err, resultObjectKey }, 'ignoring unreadable Drive transient extract result');
    return null;
  }
}

async function handoffPersistedDriveTransientResult(
  io: DocumentExtractIO,
  data: queue.DriveTransientExtractJobData,
  payload: extractProtocol.DriveTransientExtractResultPayload,
): Promise<DocumentExtractResult> {
  const stored = await persistDriveTransientResult(io, data, payload);
  await resumeAndCleanupDriveTransientExtract(io, data);
  if (stored.ok) {
    return { driveFileId: data.fileId, reason: 'drive_transient_ready' };
  }
  return { driveFileId: data.fileId, skipped: true, reason: 'drive_transient_failed' };
}

/**
 * Last-attempt failure path. Reuses a durable result (including a prior
 * success whose resume threw) instead of overwriting it with `{ ok: false }`.
 */
export async function finalizeDriveTransientExtractFailure(
  io: DocumentExtractIO,
  data: queue.DriveTransientExtractJobData,
  err: unknown,
): Promise<void> {
  const persisted = await loadPersistedDriveTransientResult(io, data.resultObjectKey);
  if (!persisted) {
    const message = err instanceof Error ? err.message : String(err);
    await persistDriveTransientResult(io, data, { ok: false, error: message.slice(0, 500) });
  }
  await resumeAndCleanupDriveTransientExtract(io, data);
}

async function processDriveTransientExtract(
  data: queue.DriveTransientExtractJobData,
  io: DocumentExtractIO,
): Promise<DocumentExtractResult> {
  // Credential-thin: no withTeam / integration_sync_state. Cursor handoff
  // stays on the main worker's team-scoped integrations module.
  const persisted = await loadPersistedDriveTransientResult(io, data.resultObjectKey);
  if (persisted) {
    await resumeAndCleanupDriveTransientExtract(io, data);
    return persisted.ok
      ? { driveFileId: data.fileId, reason: 'drive_transient_ready' }
      : { driveFileId: data.fileId, skipped: true, reason: 'drive_transient_failed' };
  }

  let body: Buffer;
  try {
    const fetched = await io.fetchBlob(data.objectKey, MAX_DOCUMENT_BYTES);
    body = fetched.body;
  } catch (err: unknown) {
    if (extractProtocol.isRetryableDriveExtractStorageError(err)) throw err;
    await handoffPersistedDriveTransientResult(io, data, {
      ok: false,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 500),
    });
    return { driveFileId: data.fileId, skipped: true, reason: 'drive_transient_fetch_failed' };
  }

  let routed: RouteResult;
  try {
    routed = await routeContentToText(
      { contentType: data.contentType, body, name: data.filename },
      io,
    );
  } catch (err: unknown) {
    if (err instanceof VisionBudgetDeferredError) {
      // Do not persist a terminal failure or delete source bytes. Leaving the
      // extract pending lets a later budget window (or stale-pending reschedule)
      // retry the same revision.
      await io.resumeDriveFile({
        teamId: data.teamId,
        integrationId: data.integrationId,
        fileId: data.fileId,
        extractId: data.extractId,
      });
      return { driveFileId: data.fileId, skipped: true, reason: 'deferred_budget' };
    }
    if (isDaytonaNotConfiguredError(err) || err instanceof UnrecoverableError) {
      await handoffPersistedDriveTransientResult(io, data, {
        ok: false,
        error: err.message.slice(0, 500),
      });
      return { driveFileId: data.fileId, skipped: true, reason: 'drive_transient_failed' };
    }
    throw err;
  }

  if ('failure' in routed) {
    await handoffPersistedDriveTransientResult(io, data, {
      ok: false,
      error: routed.failure.slice(0, 500),
    });
    return { driveFileId: data.fileId, skipped: true, reason: 'drive_transient_failed' };
  }

  const text = routed.representations
    .map((representation) => representation.text.trim())
    .filter((line) => line.length > 0)
    .join('\n\n');
  if (!text) {
    await handoffPersistedDriveTransientResult(io, data, { ok: false, error: 'no text extracted' });
    return { driveFileId: data.fileId, skipped: true, reason: 'drive_transient_empty' };
  }

  return handoffPersistedDriveTransientResult(io, data, { ok: true, text });
}

export async function processDocumentExtractJob(
  deps: DocumentExtractWorkerDeps,
  data: queue.DocumentExtractJobData,
  io: DocumentExtractIO = defaultIO(),
): Promise<DocumentExtractResult> {
  if (queue.isDriveTransientExtractJob(data)) {
    return processDriveTransientExtract(data, io);
  }
  if (queue.isDocumentSummaryJob(data)) {
    return processDocumentSummaryJob(deps, data, io);
  }
  const { documentVersionId, teamId, targetCollection, correctionAttemptId } = data;
  // OpenRouter is gated lazily inside routeContentToText only when a
  // vision path is taken. Text / DOCX / accepted sandbox PDFs work without it.

  const lockKey = sql`hashtextextended(${documentVersionId}, 0)`;

  const rows = await deps.db
    .select({
      version: documentVersions,
      document: documents,
    })
    .from(documentVersions)
    .innerJoin(documents, eq(documents.id, documentVersions.documentId))
    .where(and(eq(documentVersions.id, documentVersionId), eq(documentVersions.teamId, teamId)))
    .limit(1);
  const hit = rows[0];
  if (!hit) {
    throw new UnrecoverableError(`document version ${documentVersionId} not found`);
  }
  const version = hit.version;
  const document = hit.document;

  if (document.deletedAt) {
    // Document was deleted between enqueue and process. Don't error;
    // the doc-chunks for this version will be cleaned up via the
    // separate deletePoints path when the delete action ran.
    return { documentVersionId, skipped: true, reason: 'document_deleted' };
  }

  if (correctionAttemptId) {
    const attemptFilter = and(
      eq(documentExtractionAttempts.id, correctionAttemptId),
      eq(documentExtractionAttempts.teamId, teamId),
      eq(documentExtractionAttempts.versionId, documentVersionId),
    );
    const staleBefore = new Date(Date.now() - EXTRACTION_ATTEMPT_STALE_MS);
    const [attempt] = await deps.db
      .update(documentExtractionAttempts)
      .set({ status: 'extracting', updatedAt: new Date() })
      .where(
        and(
          attemptFilter,
          or(
            eq(documentExtractionAttempts.status, 'pending'),
            and(
              eq(documentExtractionAttempts.status, 'extracting'),
              lt(documentExtractionAttempts.updatedAt, staleBefore),
            ),
          ),
        ),
      )
      .returning();
    if (!attempt) return { documentVersionId, skipped: true, reason: 'already_processed' };
    try {
      const fetched = await io.fetchBlob(version.objectKey, MAX_DOCUMENT_BYTES);
      const routed = await routeContentToText(
        {
          body: fetched.body,
          contentType: (version.contentType ?? '').toLowerCase(),
          name: version.objectKey.split('/').pop() ?? document.name,
        },
        io,
      );
      if ('failure' in routed || !routed.representations.some((entry) => entry.text.trim())) {
        await deps.db
          .update(documentExtractionAttempts)
          .set({ status: 'failed', updatedAt: new Date() })
          .where(attemptFilter);
        return { documentVersionId, skipped: true, reason: 'correction_empty' };
      }
      await deps.db
        .update(documentExtractionAttempts)
        .set({
          status: 'ready',
          model: routed.model ?? EXTRACT_CODE_VERSION,
          representations: routed.representations,
          updatedAt: new Date(),
        })
        .where(attemptFilter);
      return { documentVersionId, chunkCount: 0 };
    } catch (error) {
      const deferred = error instanceof VisionBudgetDeferredError;
      await deps.db
        .update(documentExtractionAttempts)
        .set({
          status: deferred
            ? 'deferred'
            : error instanceof UnrecoverableError
              ? 'failed'
              : 'pending',
          updatedAt: new Date(),
        })
        .where(attemptFilter);
      if (!deferred) throw error;
      return { documentVersionId, skipped: true, reason: 'deferred_budget' };
    }
  }

  // Race-safe ownership claim: take the advisory lock, re-read the
  // status under the lock, and only flip pending → extracting if no
  // other worker beat us to it. Without the under-lock re-read, two
  // concurrent jobs for the same versionId both pass the idempotency
  // check (each sees the stale 'pending' from before the lock) and
  // both burn through the vision LLM. The lock + re-read makes the
  // second worker bail cheap.
  const claim = await deps.db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${lockKey})`);
    const fresh = await tx
      .select({ status: documentVersions.processingStatus })
      .from(documentVersions)
      .where(eq(documentVersions.id, version.id))
      .limit(1);
    const status = fresh[0]?.status;
    if (status === 'chunked' || status === 'embedded' || status === 'extracting') {
      // Either a sibling worker is in flight (extracting) or already
      // finished (chunked/embedded). Replays from the
      // redocument-extract script intentionally re-enter here; the
      // operator must reset the status to 'pending' first if they
      // want a true re-extract.
      return { skipped: true, reason: 'already_processed' as const };
    }
    await tx
      .update(documentVersions)
      .set({ processingStatus: 'extracting', processingError: null })
      .where(eq(documentVersions.id, version.id));
    return { skipped: false };
  });
  if (claim.skipped) {
    if (
      claim.reason === 'already_processed' &&
      ['chunked', 'embedded'].includes(version.processingStatus) &&
      document.fileKind === 'document'
    ) {
      await io.enqueueSuggestions?.({ scope: 'document', teamId, documentVersionId });
    }
    return {
      documentVersionId,
      skipped: true,
      reason: claim.reason ?? 'already_processed',
    };
  }

  if (version.byteSize !== null && version.byteSize > MAX_DOCUMENT_BYTES) {
    const preview =
      document.fileKind === 'captured'
        ? metadataPreviewText({
            label: 'Captured file',
            name: document.name,
            contentType: version.contentType,
            byteSize: version.byteSize,
            reason: 'Deep extraction deferred until promotion or targeted inspection.',
          })
        : metadataPreviewText({
            label: 'Document',
            name: document.name,
            contentType: version.contentType,
            byteSize: version.byteSize,
            reason: 'Deep extraction deferred because the file exceeds the current extraction cap.',
          });
    try {
      await assertTeamWriteCapacity({
        db: deps.db,
        teamId,
        additionalChunks: 1,
        excludeDocumentVersionId: version.id,
      });
    } catch (err: unknown) {
      if (isBillingAdmissionError(err)) {
        await deps.db
          .update(documentVersions)
          .set({
            processingStatus: 'failed',
            processingError: err.message.slice(0, 500),
          })
          .where(eq(documentVersions.id, version.id));
      }
      throw err;
    }
    let insertedIds: string[];
    try {
      insertedIds = await deps.db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${teamId}, 2))`);
        await assertTeamWriteCapacity({
          db: tx as unknown as Db,
          teamId,
          additionalChunks: 1,
          excludeDocumentVersionId: version.id,
        });
        await tx.delete(documentChunks).where(eq(documentChunks.documentVersionId, version.id));
        const inserted = await tx
          .insert(documentChunks)
          .values({
            teamId,
            documentId: document.id,
            documentVersionId: version.id,
            chunkIndex: 0,
            representationKind: 'metadata_preview',
            text: preview,
            tokenCount: chunkText(preview)[0]?.tokenCount ?? Math.ceil(preview.length / 4),
          })
          .returning({ id: documentChunks.id });
        await tx
          .update(documentVersions)
          .set({
            processingStatus: 'deferred',
            processingError:
              document.fileKind === 'captured'
                ? 'deep extraction deferred by captured-file budget'
                : 'deep extraction deferred by document extraction cap',
            extractionModelVersion: EXTRACT_CODE_VERSION,
          })
          .where(eq(documentVersions.id, version.id));
        return inserted.map((row) => row.id);
      });
    } catch (err: unknown) {
      if (isBillingAdmissionError(err)) {
        await deps.db
          .update(documentVersions)
          .set({
            processingStatus: 'failed',
            processingError: err.message.slice(0, 500),
          })
          .where(eq(documentVersions.id, version.id));
      }
      throw err;
    }
    for (const chunkId of insertedIds) {
      await io.enqueueEmbed({
        scope: 'doc_chunk',
        teamId,
        documentChunkId: chunkId,
        ...(targetCollection ? { targetCollection } : {}),
      });
    }
    return { documentVersionId, chunkCount: 1, skipped: true, reason: 'deferred_budget' };
  }

  // Bounds-check before reading the body. RustFS HEAD is cheap and
  // surfaces oversize uploads without consuming bandwidth.
  let body: Buffer;
  try {
    const fetched = await io.fetchBlob(version.objectKey, MAX_DOCUMENT_BYTES);
    body = fetched.body;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    await deps.db
      .update(documentVersions)
      .set({ processingStatus: 'failed', processingError: message.slice(0, 500) })
      .where(eq(documentVersions.id, version.id));
    throw err;
  }

  const contentType = (version.contentType ?? '').toLowerCase();
  // Extension fallback for routing must use the ORIGINAL uploaded
  // filename, not document.name — the latter is the user-facing display
  // (e.g. "Acme MSA") and frequently has no extension. The sanitised
  // upload filename is the last segment of the versioned object key
  // (see buildDocumentObjectKey: `<team>/<doc>/v<n>/<filename>`). Fall
  // back to document.name only if the key shape is unexpected.
  // `||` not `??` here — pop()?.trim() can return an empty string,
  // which is meaningless for extension routing. Empty-string and
  // undefined both fall through to document.name.
  const objectKeyTail = version.objectKey.split('/').pop()?.trim();
  const filenameForRouting =
    objectKeyTail && objectKeyTail.length > 0 ? objectKeyTail : document.name;
  let representations: ExtractedRepresentation[];
  let extractionModel: string = EXTRACT_CODE_VERSION;
  let suggestedTitle: string | null = null;
  try {
    const routed = await routeContentToText({ contentType, body, name: filenameForRouting }, io);
    if ('failure' in routed) {
      // Honest reason — routeContentToText distinguishes "unsupported
      // mediaType" from "binary content masquerading as text" so the
      // operator sees the actual diagnosis on the version row, not a
      // confusing "text/plain not supported".
      await deps.db
        .update(documentVersions)
        .set({ processingStatus: 'failed', processingError: routed.failure })
        .where(eq(documentVersions.id, version.id));
      // Don't retry — adding an extractor or fixing the upload changes
      // the input, not the policy. UnrecoverableError stops the BullMQ
      // retry loop.
      throw new UnrecoverableError(routed.failure);
    }
    representations = routed.representations;
    if (routed.model) extractionModel = routed.model;
    suggestedTitle = normalizeSuggestedTitle(routed.suggestedTitle);
  } catch (err: unknown) {
    if (err instanceof VisionBudgetDeferredError) {
      await deps.db
        .update(documentVersions)
        .set({
          processingStatus: 'deferred',
          processingError: VISION_BUDGET_DEFERRED,
        })
        .where(eq(documentVersions.id, version.id));
      return { documentVersionId, skipped: true, reason: 'deferred_budget' };
    }
    // Always stamp failed before rethrowing — including UnrecoverableError
    // from missing OPENROUTER_API_KEY after the version was claimed as
    // extracting. Skipping the stamp left rows stuck in extracting forever
    // because later jobs treat that status as already_processed.
    // (The routed-failure branch above may have already stamped; rewriting
    // the same failed status/error is idempotent.)
    const message = err instanceof Error ? err.message : String(err);
    await deps.db
      .update(documentVersions)
      .set({ processingStatus: 'failed', processingError: message.slice(0, 500) })
      .where(eq(documentVersions.id, version.id));
    // UnrecoverableError stops BullMQ retries (unsupported MIME, missing
    // vision key, Daytona misconfiguration). Transient LLM / sandbox errors
    // still retry.
    throw err;
  }

  const nonEmptyRepresentations = representations
    .map((representation) => ({ ...representation, text: representation.text.trim() }))
    .filter((representation) => representation.text.length > 0);
  if (nonEmptyRepresentations.length === 0) {
    const reason = 'no text extracted';
    await deps.db
      .update(documentVersions)
      .set({ processingStatus: 'failed', processingError: reason })
      .where(eq(documentVersions.id, version.id));
    throw new UnrecoverableError(reason);
  }

  const chunks = nonEmptyRepresentations
    .flatMap((representation) =>
      chunkText(representation.text).map((chunk) => ({ ...chunk, kind: representation.kind })),
    )
    .map((chunk, index) => ({ ...chunk, index }));
  if (chunks.length === 0) {
    const reason = 'chunker produced no chunks';
    await deps.db
      .update(documentVersions)
      .set({ processingStatus: 'failed', processingError: reason })
      .where(eq(documentVersions.id, version.id));
    throw new UnrecoverableError(reason);
  }

  let insertedIds: string[];
  try {
    insertedIds = await deps.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${teamId}, 2))`);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${lockKey})`);
      await assertTeamWriteCapacity({
        db: tx as unknown as Db,
        teamId,
        additionalChunks: chunks.length,
        excludeDocumentVersionId: version.id,
      });
      await tx.delete(documentChunks).where(eq(documentChunks.documentVersionId, version.id));
      const inserted = await tx
        .insert(documentChunks)
        .values(
          chunks.map((c) => ({
            teamId,
            documentId: document.id,
            documentVersionId: version.id,
            chunkIndex: c.index,
            representationKind: c.kind,
            text: c.text,
            tokenCount: c.tokenCount,
          })),
        )
        .returning({ id: documentChunks.id });
      if (suggestedTitle && isLikelyGeneratedDocumentName(document.name)) {
        await tx
          .update(documents)
          .set({
            metadata: sql`${documents.metadata} || ${JSON.stringify({
              suggested_title: suggestedTitle,
              suggested_title_source: 'document_extract',
              suggested_title_model: extractionModel,
              suggested_title_generated_at: new Date().toISOString(),
            })}::jsonb`,
          })
          .where(eq(documents.id, document.id));
      }
      await tx
        .update(documentVersions)
        .set({
          processingStatus: 'chunked',
          processingError: null,
          summary: null,
          summaryModel: null,
          summaryGeneratedAt: null,
          // Stamp both the code-rev tag AND the model id (when vision was
          // used) so the redocument-extract script can re-pick versions
          // whose extractor changed without forcing a full re-extract of
          // text-only documents.
          extractionModelVersion:
            extractionModel === EXTRACT_CODE_VERSION
              ? EXTRACT_CODE_VERSION
              : `${EXTRACT_CODE_VERSION}+${extractionModel}`,
        })
        .where(eq(documentVersions.id, version.id));
      return inserted.map((r) => r.id);
    });
  } catch (err: unknown) {
    if (isBillingAdmissionError(err)) {
      await deps.db
        .update(documentVersions)
        .set({
          processingStatus: 'failed',
          processingError: err.message.slice(0, 500),
        })
        .where(eq(documentVersions.id, version.id));
    }
    throw err;
  }

  // Fan out embed jobs. Each chunk's embed point id is deterministic
  // (sha256 of scope + chunkId + model), so duplicate enqueues are safe.
  // Uses the doc_chunk variant of the post-Phase-8 discriminated union.
  for (const chunkId of insertedIds) {
    await io.enqueueEmbed({
      scope: 'doc_chunk',
      teamId,
      documentChunkId: chunkId,
      ...(targetCollection ? { targetCollection } : {}),
    });
  }

  log.info(
    {
      documentVersionId,
      chunkCount: chunks.length,
      tokenTotal: chunks.reduce((sum, c) => sum + c.tokenCount, 0),
    },
    'document chunked',
  );
  if (document.fileKind === 'document') {
    await storeDocumentSummary(deps.db, io, {
      documentVersionId: version.id,
      name: document.name,
      chunks,
    });
    await io.enqueueSuggestions?.({ scope: 'document', teamId, documentVersionId });
  }
  return { documentVersionId, chunkCount: chunks.length };
}

/**
 * Backfill path for versions extracted before summaries existed. Only the
 * current version of a live uploaded document is described, and a version
 * that already has a summary is left alone, so replays cost nothing.
 */
async function processDocumentSummaryJob(
  deps: DocumentExtractWorkerDeps,
  data: queue.DocumentSummaryJobData,
  io: DocumentExtractIO,
): Promise<DocumentExtractResult> {
  const { documentVersionId, teamId } = data;
  const [hit] = await deps.db
    .select({ version: documentVersions, document: documents })
    .from(documentVersions)
    .innerJoin(documents, eq(documents.id, documentVersions.documentId))
    .where(and(eq(documentVersions.id, documentVersionId), eq(documentVersions.teamId, teamId)))
    .limit(1);
  if (!hit) return { documentVersionId, skipped: true, reason: 'not_found' };
  const { version, document } = hit;
  if (
    document.deletedAt ||
    document.fileKind !== 'document' ||
    document.currentVersionId !== version.id ||
    !['chunked', 'embedded'].includes(version.processingStatus) ||
    version.summary !== null
  ) {
    return { documentVersionId, skipped: true, reason: 'not_eligible' };
  }
  const chunks = await deps.db
    .select({ text: documentChunks.text })
    .from(documentChunks)
    .where(eq(documentChunks.documentVersionId, version.id))
    .orderBy(asc(documentChunks.chunkIndex));
  // Unlike the extract path, a provider failure throws here so the queue's
  // retries apply; the summary check above keeps a retry from paying twice.
  const result = await io.summarizeDocument?.({
    documentVersionId: version.id,
    name: document.name,
    chunks,
  });
  if (result) await writeDocumentSummary(deps.db, version.id, result);
  return { documentVersionId, chunkCount: chunks.length };
}

async function writeDocumentSummary(
  db: Db,
  documentVersionId: string,
  result: DocumentSummaryResult,
): Promise<void> {
  await db
    .update(documentVersions)
    .set({
      summary: result.summary,
      summaryModel: result.model,
      summaryGeneratedAt: new Date(),
    })
    .where(eq(documentVersions.id, documentVersionId));
}

/**
 * Uploaded documents get a model-written description once their chunks are
 * committed. A failure leaves the summary empty; the version stays searchable.
 */
async function storeDocumentSummary(
  db: Db,
  io: DocumentExtractIO,
  input: DocumentSummaryInput,
): Promise<void> {
  if (!io.summarizeDocument) return;
  try {
    const result = await io.summarizeDocument(input);
    if (result) await writeDocumentSummary(db, input.documentVersionId, result);
  } catch (err: unknown) {
    log.warn(
      {
        documentVersionId: input.documentVersionId,
        err: err instanceof Error ? err.name : 'unknown',
      },
      'document summary skipped',
    );
  }
}

export function startDocumentExtractWorker(
  deps: DocumentExtractWorkerDeps,
): Worker<queue.DocumentExtractJobData> {
  const io = defaultIO();
  return startQueueWorker<queue.DocumentExtractJobData, unknown>({
    queue: queue.QUEUE_NAMES.documentExtract,
    db: deps.db,
    // PDF and vision extraction are CPU- or LLM-bound.
    concurrency: 2,
    billing: { operationClass: 'document_extract', teamId: (data) => data.teamId },
    process: (job) => processDocumentExtractJob(deps, job.data, io),
    onTerminalFailure: async (job, err) => {
      // Finalize only once attempts run out: billing admission rejections arrive as
      // UnrecoverableError, and the extract must stay pending for a later budget window.
      if (job.attemptsMade < (job.opts.attempts ?? 1)) return;
      if (queue.isDriveTransientExtractJob(job.data))
        await finalizeDriveTransientExtractFailure(io, job.data, err);
    },
    logCompleted: true,
  });
}

/**
 * Route a document body to plain text. Returns `{ failure }` when no
 * extractor matches — the caller stamps the version row 'failed' and
 * the operator can revisit.
 *
 * Routes:
 *   - text/*, json, xml, recognised text-ish extensions → utf-8 read +
 *     NUL-byte heuristic against accidentally treating binary as text.
 *   - Office (doc/docx/pptx/xlsx/odt/rtf/epub/…) → `io.extractOffice`
 *     (Daytona anydoc). No vision fallback.
 *   - application/pdf → Daytona anydoc when text is dense; otherwise
 *     vision OCR on rendered page PNGs (or full PDF).
 *   - image/* → `io.extractFromMedia` (vision LLM via OpenRouter).
 *   - Anything else → `{ failure }` with an honest reason string. Two
 *     failure modes the caller must distinguish:
 *       * "content_type=… not supported" — no extractor for the MIME
 *       * "binary content detected in text-declared upload" — file
 *         claimed text/* but has NUL bytes in the head (operator
 *         likely uploaded a binary with the wrong Content-Type)
 */
type RouteResult =
  | { representations: ExtractedRepresentation[]; model?: string; suggestedTitle?: string }
  | { failure: string };

async function extractViaVision(
  io: DocumentExtractIO,
  input: { body: Buffer; mediaType: string; filename: string; pageImages?: Buffer[] },
): Promise<RouteResult> {
  io.requireEnv();
  const result = await io.extractFromMedia(input);
  if (result.truncated) {
    log.warn(
      { mediaType: input.mediaType, byteSize: input.body.byteLength },
      'vision extraction stopped before the end of the document',
    );
  }
  return mediaRepresentations(result, true);
}

async function routePdfContent(
  input: { body: Buffer; name: string },
  io: DocumentExtractIO,
): Promise<RouteResult> {
  const sparseChars = getEnv().DOCUMENT_EXTRACT_SPARSE_TEXT_CHARS;
  let sandbox: SandboxPdfExtractResult;
  try {
    sandbox = await io.extractPdfSandbox(input.body);
  } catch (err: unknown) {
    // Missing Daytona is permanent. Transient Daytona/infra failures must
    // rethrow for BullMQ retry — do not permanently OCR via vision and mark
    // the version chunked on a sandbox blip.
    if (isDaytonaNotConfiguredError(err)) {
      return { failure: err.message };
    }
    throw err;
  }
  if (shouldAcceptSandboxPdfText(sandbox, sparseChars)) {
    return {
      representations: [{ kind: 'source_text', text: sandbox.text.trim() }],
      model: `${ANYDOC_SANDBOX_MODEL}+${sandbox.method}`,
      ...(sandbox.title ? { suggestedTitle: sandbox.title } : {}),
    };
  }
  // Only pass page PNGs when they cover the whole document. A capped prefix
  // (DOCUMENT_EXTRACT_MAX_VISION_PAGES < pageCount) would OCR a truncated
  // subset and mark the version chunked — fall back to full-PDF vision.
  const pageImagesForVision = completeSandboxPageImages(sandbox);
  return extractViaVision(io, {
    body: input.body,
    mediaType: 'application/pdf',
    filename: input.name,
    ...(pageImagesForVision ? { pageImages: pageImagesForVision } : {}),
  });
}

async function routeContentToText(
  input: { contentType: string; body: Buffer; name: string },
  io: DocumentExtractIO,
): Promise<RouteResult> {
  const ct = input.contentType;
  // Text-ish routes first. These are cheapest and zero LLM cost.
  if (
    ct.startsWith('text/') ||
    ct === 'application/json' ||
    ct === 'application/xml' ||
    /\.(md|markdown|txt|csv|tsv|json|yaml|yml|log|html?)$/i.test(input.name)
  ) {
    const text = input.body.toString('utf-8');
    // Quick guard against accidentally treating a binary file as text
    // (would have garbled tokens). Reject if the first 1 KB contains
    // many NUL bytes — a heuristic, not a guarantee. The failure
    // reason names what's actually wrong (binary content) rather than
    // claiming the MIME isn't supported.
    const head = text.slice(0, 1024);
    let nul = 0;
    for (let i = 0; i < head.length; i++) {
      if (head.charCodeAt(i) === 0) nul++;
      if (nul > 8) {
        return {
          failure: `binary content detected in text-declared upload (content_type=${ct || 'unknown'})`,
        };
      }
    }
    return { representations: [{ kind: 'source_text', text }] };
  }
  // PDF first so the sparse → vision path stays dedicated.
  if (ct === 'application/pdf' || /\.pdf$/i.test(input.name)) {
    return routePdfContent(input, io);
  }
  // Office / anydoc formats (docx, pptx, xlsx, odt, rtf, epub, legacy .doc, …).
  // No vision fallback. CSV stays on the UTF-8 branch above.
  const anydocFormat = resolveAnydocFormatHint(ct, input.name);
  if (anydocFormat && anydocFormat !== 'pdf') {
    try {
      const { text, model } = await io.extractOffice(input.body, anydocFormat);
      if (!text.trim()) {
        return { failure: `anydoc produced empty text for format=${anydocFormat}` };
      }
      return {
        representations: [{ kind: 'source_text', text }],
        ...(model ? { model } : {}),
      };
    } catch (err: unknown) {
      // Misconfiguration is permanent. Sandbox/infra failures must rethrow
      // so BullMQ can retry (claim logic re-accepts `failed` → extracting).
      if (isDaytonaNotConfiguredError(err)) {
        return { failure: err.message };
      }
      throw err;
    }
  }
  // Image extension fallback matches the PDF/DOCX behaviour above: when
  // RustFS loses the explicit Content-Type on PUT we still route the
  // upload through vision via the filename extension. ai-sdk's vision
  // content-part `mediaType` needs a real MIME, so derive one from the
  // extension rather than passing octet-stream through.
  const IMAGE_EXT_TO_MIME: Record<string, string> = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    gif: 'image/gif',
    webp: 'image/webp',
    bmp: 'image/bmp',
    tif: 'image/tiff',
    tiff: 'image/tiff',
    heic: 'image/heic',
    heif: 'image/heif',
    avif: 'image/avif',
  };
  const extMatch = /\.([a-z0-9]+)$/i.exec(input.name);
  const extLower = extMatch?.[1]?.toLowerCase();
  const fallbackImageMime = extLower ? IMAGE_EXT_TO_MIME[extLower] : undefined;
  if (ct.startsWith('image/') || fallbackImageMime) {
    return extractViaVision(io, {
      body: input.body,
      mediaType: ct.startsWith('image/') ? ct : (fallbackImageMime ?? 'image/png'),
      filename: input.name,
    });
  }
  // audio/video and anything else: out of scope for the extract worker.
  // Audio goes through the transcribe worker; video has no route yet.
  return {
    failure: `content_type=${ct || 'unknown'} not supported`,
  };
}

function mediaRepresentations(
  result: { text: string; suggestedTitle?: string; visualDescription?: string; model: string },
  includeVisualDescription: boolean,
): RouteResult {
  const representations: ExtractedRepresentation[] = [];
  if (result.text.trim()) {
    representations.push({ kind: 'source_text', text: result.text });
  }
  if (includeVisualDescription && result.visualDescription?.trim()) {
    representations.push({ kind: 'visual_description', text: result.visualDescription });
  }
  return {
    representations,
    model: result.model,
    ...(result.suggestedTitle ? { suggestedTitle: result.suggestedTitle } : {}),
  };
}
