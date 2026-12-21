import { randomUUID } from 'node:crypto';

import {
  type Db,
  auditLog,
  documentChunks,
  documentExtractionAttempts,
  documents,
  documentVersions,
  folders,
  rawEvents,
  websitePages,
} from '@timeline/db';
import type {
  DocumentProcessingStatus,
  ExtractedRepresentationKind,
} from '@timeline/db/contracts/document-kinds';
import type { EventVisibility as Visibility } from '@timeline/db/contracts/workspace-access';
import {
  type SQL,
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
} from 'drizzle-orm';

import { assertTeamWriteCapacity } from '#src/billing/capacity.js';
import { isBillingAdmissionError } from '#src/billing/errors.js';
import { VISION_BUDGET_DEFERRED } from '#src/billing/vision-budget.js';
import { chunkText } from '#src/chunk.js';
import { sourceMetadataWithConversationArtifacts } from '#src/conversational/contact-artifacts.js';
import { reconcileLinkArtifactsForRawEvent } from '#src/conversational/link-artifacts.js';
import { buildDocumentObjectKey, sanitiseFilename } from '#src/documents/object-key.js';
import { documentPresentation } from '#src/documents/presentation.js';
import { documentVisibleToUser } from '#src/documents/visibility.js';
import { UUID_RE } from '#src/identifiers.js';
import type { EmbedResult } from '#src/llm/embed.js';
import { childLogger } from '#src/logger.js';
import { decodeCursor, pageWindow } from '#src/pagination.js';
import { operatorContext, recordScopedReadAudit } from '#src/platform-admin/runtime.js';
import type { SearchHit, SearchOpts } from '#src/qdrant/client.js';
import type { QdrantOperationContext } from '#src/qdrant/operation.js';
import { createSemanticSearch, type QdrantSearchFn } from '#src/qdrant/search.js';
import { normalizeRawEventsToEvidence } from '#src/reconciliation/normalization.js';
import {
  payloadDigestFromMetadata,
  sourcePayloadRefFromMetadata,
} from '#src/reconciliation/source-snapshot.js';
import { stableSha256Digest } from '#src/reconciliation/stable-digest.js';
import {
  eventEvidenceDate,
  rankingSummary,
  balancedRanking,
  compareEvidence,
  evidenceRanking,
  FRESHNESS_CANDIDATE_LIMIT,
  type RankingInput,
  type RankingMetadata,
} from '#src/retrieval/ranking.js';
import { getDocumentsBucket, getS3Client } from '#src/s3/client.js';
import { deleteObject } from '#src/s3/objects.js';
import { escapeLike } from '#src/sql-like.js';
import { rawEventVisibleToUser, validateVisibilityUserIds } from '#src/visibility.js';
import { obsoleteWebsiteEventIds } from '#src/websites/retrieval.js';

// drizzle's transaction callback gives a PgTransaction that has the same
// fluent methods we use here (`insert`, `select`, `update`) but is not
// assignable to the top-level Db type. Extract it so `writeDocumentEvent`
// can accept either.
type DbTx = Parameters<Parameters<Db['transaction']>[0]>[0];
type DbOrTx = Db | DbTx;

/** Document state changes and their timeline events commit together so search,
 * notifications, and agent activity reads cannot observe an unaudited change. */
type FileKind = 'captured' | 'document';
type RepresentationKind = ExtractedRepresentationKind;
const log = childLogger('documents:scope');
const DOCUMENT_UPLOAD_SOURCE_SNAPSHOT_VERSION = 'document-upload-source-snapshot-2026-07';
const DOCUMENT_LIFECYCLE_SOURCE_SNAPSHOT_VERSION = 'document-lifecycle-source-snapshot-2026-07';
/** Qdrant `match.any` batches for name-scoped doc_chunk search. */
const DOCUMENT_ID_SEARCH_BATCH = 100;

/** Interrupted correction attempts older than this may be reclaimed or re-requested. */
export const EXTRACTION_ATTEMPT_STALE_MS = 20 * 60_000;

export function isStaleExtractionAttempt(
  attempt: { status: string; updatedAt: Date },
  now = Date.now(),
): boolean {
  return (
    attempt.status === 'extracting' &&
    attempt.updatedAt.getTime() < now - EXTRACTION_ATTEMPT_STALE_MS
  );
}

export interface DocumentScopeDeps {
  db: Db;
  teamId: string;
  userId: string;
  ensureMember: () => Promise<unknown>;
  requireTeamMember: (otherUserId: string) => Promise<void>;
  embed?: (input: { text: string }) => Promise<EmbedResult>;
  qdrantSearch?: QdrantSearchFn;
}

export type DocumentAction =
  'upload' | 'new_version' | 'rename' | 'move' | 'delete' | 'restore' | 'visibility_change';

export interface FolderRow {
  id: string;
  teamId: string;
  parentFolderId: string | null;
  name: string;
  ownerUserId: string | null;
  visibility: Visibility;
  visibilityUserIds: string[] | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

export interface DocumentRow {
  id: string;
  teamId: string;
  fileKind: FileKind;
  folderId: string | null;
  name: string;
  currentVersionId: string | null;
  ownerUserId: string | null;
  visibility: Visibility;
  visibilityUserIds: string[] | null;
  metadata: Record<string, unknown>;
  sourceRawEventId: string | null;
  promotedAt: Date | null;
  promotedByUserId: string | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

export interface DocumentListEntry extends DocumentRow {
  currentVersion: {
    id: string;
    version: number;
    byteSize: number | null;
    contentType: string | null;
    processingStatus: DocumentVersionRow['processingStatus'];
    processingError?: string | null;
    sourceEventId: string | null;
    createdAt: Date;
  } | null;
  provenance: {
    source: string;
    sender?: string | null;
    sourceEventId: string | null;
    parentEventId: string | null;
    occurredAt: Date | null;
    summary: string | null;
    metadata: Record<string, unknown>;
  };
  description: string | null;
  presentation: {
    displayTitle: string;
    storedName: string;
    suggestedTitle: string | null;
    isGeneratedName: boolean;
    fallbackTitle: string;
  };
}

export interface DocumentListArgs {
  documentId?: string;
  folderId?: string | null;
  includeDeleted?: boolean;
  fileKind?: FileKind;
  sources?: string[];
  sender?: string;
  limit?: number;
  cursor?: string | null;
}

export interface DocumentVersionRow {
  id: string;
  teamId: string;
  documentId: string;
  version: number;
  objectKey: string;
  byteSize: number | null;
  contentType: string | null;
  checksumSha256: string | null;
  uploadedByUserId: string | null;
  sourceEventId: string | null;
  processingStatus: DocumentProcessingStatus;
  processingError: string | null;
  extractionModelVersion: string | null;
  embeddingModelVersion: string | null;
  summary: string | null;
  summaryModel: string | null;
  summaryGeneratedAt: Date | null;
  createdAt: Date;
}

export interface DocumentChunkRow {
  id: string;
  teamId: string;
  documentId: string;
  documentVersionId: string;
  chunkIndex: number;
  representationKind: RepresentationKind;
  text: string;
  tokenCount: number;
  pageNumber: number | null;
  summary: string | null;
  createdAt: Date;
}

export interface CreateFolderInput {
  name: string;
  parentFolderId?: string | null;
  visibility?: Visibility;
  visibilityUserIds?: string[] | null;
}

export interface CreateDocumentInput {
  name: string;
  folderId?: string | null;
  filename: string;
  /** MIME type the browser will PUT with. Used for the presigned URL contract
   *  AND stored on the version row for routing in the extract worker. */
  contentType: string;
  visibility?: Visibility;
  visibilityUserIds?: string[] | null;
  /** Phase 11: free-form provenance for integration harvest. Persisted on
   *  the documents.metadata jsonb so the next sync can update-in-place. */
  metadata?: Record<string, unknown>;
  /** Stable identifier supplied by the capture form for an upload retry. */
  captureId?: string;
}

export interface CreateDocumentResult {
  document: DocumentRow;
  version: DocumentVersionRow;
}

export interface AddVersionInput {
  documentId: string;
  filename: string;
  contentType: string;
}

export interface FinalizeVersionInput {
  versionId: string;
  byteSize: number;
  contentType: string;
  checksumSha256?: string | null;
  sourceMetadata?: Record<string, unknown>;
}

export interface SetVisibilityInput {
  id: string;
  visibility: Visibility;
  visibilityUserIds?: string[] | null;
}

export interface PromoteCapturedFileInput {
  id: string;
  name?: string;
  folderId?: string | null;
  visibility?: Visibility;
  visibilityUserIds?: string[] | null;
}

export interface PromoteCapturedFileResult {
  document: DocumentRow;
  reprocessVersionId: string | null;
}

export interface SearchDocumentChunksInput extends RankingInput {
  operation?: QdrantOperationContext;
  query: string;
  documentId?: string;
  folderIds?: string[];
  rootFolder?: boolean;
  name?: string;
  fileKinds?: FileKind[];
  from?: Date;
  to?: Date;
  limit?: number;
  offset?: number;
  maxOffset?: number;
}

export interface DocumentChunkSearchHit {
  sourceEvidenceEventId?: string | null;
  ranking?: RankingMetadata;
  documentId: string;
  documentVersionId: string;
  documentChunkId: string;
  fileKind: FileKind;
  representationKind: RepresentationKind;
  version: number;
  chunkIndex: number;
  pageNumber: number | null;
  text: string;
  summary: string | null;
  documentDisplayTitle: string;
  documentName: string;
  folderId: string | null;
  sourceRawEventId: string | null;
  createdAt: Date;
  score: number;
}

export interface DocumentChunkSearchPage {
  retrieval?: ReturnType<typeof rankingSummary>;
  items: DocumentChunkSearchHit[];
  nextOffset: number | null;
}

function searchOptsForDocumentIds(base: SearchOpts, ids: string[]): SearchOpts {
  if (ids.length === 1) {
    const [documentId] = ids;
    return documentId ? { ...base, documentId } : base;
  }
  return { ...base, documentIds: ids };
}

function mergeRankedSearchHits(pages: SearchHit[][], take: number): SearchHit[] {
  const merged: SearchHit[] = [];
  const seen = new Set<string>();
  for (const page of pages) {
    for (const hit of page) {
      const chunkId = hit.payload.document_chunk_id;
      const key = typeof chunkId === 'string' && chunkId.length > 0 ? chunkId : hit.id;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(hit);
    }
  }
  merged.sort((left, right) => {
    if (right.score !== left.score) return right.score - left.score;
    return left.id.localeCompare(right.id);
  });
  return merged.slice(0, take);
}

export function createDocumentScope(deps: DocumentScopeDeps) {
  const { db, teamId, userId, ensureMember, requireTeamMember } = deps;
  const activeRawEventFilter = sql`COALESCE(${rawEvents.sourceMetadata} ->> 'deleted', 'false') <> 'true'`;

  // Visibility predicates per-table — same shape as raw_events' visibility
  // filter. Documents/folders carry their own visibility columns so we
  // don't pivot through raw_events here.
  const folderVisibility = or(
    eq(folders.visibility, 'team'),
    and(eq(folders.visibility, 'private'), eq(folders.ownerUserId, userId)),
    and(
      eq(folders.visibility, 'specific_users'),
      sql`${userId}::uuid = ANY(${folders.visibilityUserIds})`,
    ),
  );
  const documentVisibility = documentVisibleToUser(userId);

  async function normalizeDocumentVisibilityUserIds(input: {
    visibility: Visibility;
    visibilityUserIds?: string[] | null;
  }): Promise<string[] | null> {
    return validateVisibilityUserIds(
      input.visibility,
      input.visibilityUserIds ?? null,
      requireTeamMember,
    );
  }

  function pathSegment(row: { name: string }): string {
    return row.name.replace(/\//g, '_');
  }

  /**
   * Walk a folder's ancestor chain (deepest → root). Returns structured
   * `{id, name}[]` so callers can build either a path string or a
   * breadcrumb UI from one shared walk; previously the web layer
   * duplicated this loop with its own `breadcrumbsFor` helper.
   *
   * Filters applied per row: team, deletedAt IS NULL, AND the same
   * folderVisibility predicate the rest of the scope uses. The
   * visibility check matters: a team-visible folder can be nested
   * inside a private folder owned by another user, and without
   * filtering at each step, the breadcrumb chain would leak the
   * private parent's name to anyone who can see the team-visible
   * child. The walk stops as soon as it hits an invisible ancestor —
   * the visible descendant still renders, but the path string and
   * breadcrumb truncate cleanly.
   *
   * Walk depth is capped at 32 to bound a misconfigured cycle. Insert
   * guards already prevent that (parent_folder_id must be a real folder;
   * moveFolder validates descent), but defense in depth.
   */
  async function folderAncestry(folderId: string | null): Promise<{ id: string; name: string }[]> {
    if (!folderId) return [];
    const chain: { id: string; name: string }[] = [];
    let cursor: string | null = folderId;
    for (let i = 0; i < 32; i++) {
      if (!cursor) break;
      const current: string = cursor;
      const rows = await db
        .select({ id: folders.id, name: folders.name, parent: folders.parentFolderId })
        .from(folders)
        .where(
          and(
            eq(folders.id, current),
            eq(folders.teamId, teamId),
            isNull(folders.deletedAt),
            folderVisibility,
          ),
        )
        .limit(1);
      const row = rows[0];
      if (!row) break;
      chain.unshift({ id: row.id, name: row.name });
      cursor = row.parent ?? null;
    }
    return chain;
  }

  async function folderPath(folderId: string | null): Promise<string> {
    if (!folderId) return '/';
    const chain = await folderAncestry(folderId);
    return '/' + chain.map((c) => pathSegment(c)).join('/');
  }

  async function getFolderRaw(id: string): Promise<FolderRow | null> {
    if (!UUID_RE.test(id)) return null;
    // Filters soft-deleted folders in addition to team + visibility.
    // Without this a user could navigate to /app/documents?folder=<id>
    // of a deleted folder and see it rendered as the current folder.
    // `restoreFolder` runs its own direct query that bypasses this
    // helper because it needs to operate on deleted rows.
    const rows = await db
      .select()
      .from(folders)
      .where(
        and(
          eq(folders.id, id),
          eq(folders.teamId, teamId),
          folderVisibility,
          isNull(folders.deletedAt),
        ),
      )
      .limit(1);
    return (rows[0] as FolderRow | undefined) ?? null;
  }

  async function getDocumentRaw(id: string): Promise<DocumentRow | null> {
    if (!UUID_RE.test(id)) return null;
    // Filters soft-deleted documents in addition to team + visibility.
    // Soft-deleted rows must NOT surface via `getDocument` — that would
    // make them readable through the detail page, the agent's
    // `get_document` tool, and `getDocumentDownloadUrlAction`. Restore
    // / hard-purge paths use a direct query that bypasses this helper
    // because they need to operate on deleted rows.
    const rows = await db
      .select()
      .from(documents)
      .where(
        and(
          eq(documents.id, id),
          eq(documents.teamId, teamId),
          documentVisibility,
          isNull(documents.deletedAt),
        ),
      )
      .limit(1);
    return (rows[0] as DocumentRow | undefined) ?? null;
  }

  async function writeDocumentEvent(
    tx: DbOrTx,
    args: {
      action: DocumentAction;
      summary: string;
      documentId: string | null;
      documentVersionId?: string | null;
      folderId?: string | null;
      visibility: Visibility;
      visibilityUserIds: string[] | null;
      previous?: Record<string, unknown>;
      sourceMetadata?: Record<string, unknown>;
    },
  ): Promise<string> {
    const rawEventId = randomUUID();
    const meta: Record<string, unknown> = {
      ...(args.sourceMetadata ?? {}),
      action: args.action,
    };
    if (args.documentId) meta.document_id = args.documentId;
    if (args.documentVersionId) meta.document_version_id = args.documentVersionId;
    if (args.folderId !== undefined) meta.folder_id = args.folderId;
    if (args.previous) meta.previous = args.previous;
    if (!sourcePayloadRefFromMetadata(meta)) {
      Object.assign(
        meta,
        documentLifecycleSourceMetadata({
          rawEventId,
          action: args.action,
          summary: args.summary,
          documentId: args.documentId,
          documentVersionId: args.documentVersionId ?? null,
          folderId: args.folderId ?? null,
          visibility: args.visibility,
          visibilityUserIds: args.visibilityUserIds,
          previous: args.previous ?? null,
        }),
      );
    }
    const inserted = await tx
      .insert(rawEvents)
      .values({
        id: rawEventId,
        teamId,
        authorUserId: userId,
        source: 'document',
        contentText: args.summary,
        occurredAt: new Date(),
        visibility: args.visibility,
        visibilityUserIds: args.visibilityUserIds,
        visibilityOwnerUserId: userId,
        sourceMetadata: sourceMetadataWithConversationArtifacts(meta, args.summary),
      })
      .returning({ id: rawEvents.id });
    const row = inserted[0];
    if (!row) throw new Error('Failed to write document timeline event');
    try {
      await normalizeRawEventsToEvidence({ db: tx, teamId, rawEventIds: [row.id] });
    } catch (err) {
      log.warn(
        { err, teamId, rawEventId: row.id, documentId: args.documentId },
        'document reconciliation evidence normalization failed',
      );
    }
    await reconcileLinkArtifactsForRawEvent(tx, {
      teamId,
      rawEventId: row.id,
      text: args.summary,
    });
    return row.id;
  }

  async function listDocuments(args: DocumentListArgs = {}): Promise<DocumentRow[]> {
    await ensureMember();
    const conditions = documentListConditions(args);
    const cursor = decodeCursor(args.cursor);
    if (args.cursor && !cursor) throw new Error('Invalid cursor');
    if (cursor) {
      const cursorDate = new Date(cursor.at);
      const cursorCondition = or(
        lt(documents.updatedAt, cursorDate),
        and(eq(documents.updatedAt, cursorDate), lt(documents.id, cursor.id)),
      );
      if (cursorCondition) conditions.push(cursorCondition);
    }
    const rows = await db
      .select()
      .from(documents)
      .where(and(...conditions))
      .orderBy(desc(documents.updatedAt), desc(documents.id))
      .limit(args.limit ?? 200);
    return rows.map(normalizeDocumentRow);
  }

  function documentListConditions(args: DocumentListArgs): SQL[] {
    const fileKind = args.fileKind ?? 'document';
    const conditions: SQL[] = [eq(documents.teamId, teamId), eq(documents.fileKind, fileKind)];
    if (documentVisibility) conditions.push(documentVisibility);
    if (!args.includeDeleted) conditions.push(isNull(documents.deletedAt));
    if (args.documentId) {
      conditions.push(eq(documents.id, args.documentId));
    } else if (fileKind === 'document') {
      if (args.folderId === null || args.folderId === undefined) {
        conditions.push(isNull(documents.folderId));
      } else {
        conditions.push(eq(documents.folderId, args.folderId));
      }
    }
    return conditions;
  }

  function metadataRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  }

  function absenceIntervals(value: unknown): { startedAt: string; endedAt: string }[] {
    if (!Array.isArray(value)) return [];
    const intervals: { startedAt: string; endedAt: string }[] = [];
    for (const entry of value) {
      if (!entry || typeof entry !== 'object') continue;
      const row = entry as Record<string, unknown>;
      if (typeof row.startedAt !== 'string' || typeof row.endedAt !== 'string') continue;
      intervals.push({ startedAt: row.startedAt, endedAt: row.endedAt });
    }
    return intervals;
  }

  function normalizeDocumentRow(row: typeof documents.$inferSelect): DocumentRow {
    return { ...row, metadata: metadataRecord(row.metadata) };
  }

  function documentUploadSourceMetadata(input: {
    action: 'upload' | 'new_version';
    document: DocumentRow;
    version: DocumentVersionRow;
    byteSize: number;
    contentType: string;
    checksumSha256: string | null | undefined;
    sourceMetadata: Record<string, unknown> | undefined;
  }): Record<string, unknown> {
    const digest = input.checksumSha256?.trim();
    const checksumDigest = digest
      ? digest.startsWith('sha256:')
        ? digest
        : `sha256:${digest}`
      : null;
    const sourceMetadata = withoutReplayMetadataAliases(input.sourceMetadata ?? {});
    const sourcePayloadRef =
      sourcePayloadRefFromMetadata(input.sourceMetadata) ??
      `s3://documents/${input.version.objectKey}`;
    const payloadDigest = payloadDigestFromMetadata(input.sourceMetadata) ?? checksumDigest;
    return {
      ...sourceMetadata,
      source_payload_ref: sourcePayloadRef,
      ...(payloadDigest ? { payload_digest: payloadDigest } : {}),
      source_snapshot_kind: sourceMetadata.source_snapshot_kind ?? 'document_upload',
      source_snapshot_version:
        sourceMetadata.source_snapshot_version ?? DOCUMENT_UPLOAD_SOURCE_SNAPSHOT_VERSION,
      source_snapshot: sourceMetadata.source_snapshot ?? {
        action: input.action,
        document_id: input.document.id,
        document_version_id: input.version.id,
        object_key: input.version.objectKey,
        byte_size: input.byteSize,
        content_type: input.contentType,
      },
    };
  }

  function withoutReplayMetadataAliases(
    metadata: Record<string, unknown>,
  ): Record<string, unknown> {
    const result = { ...metadata };
    delete result.source_payload_ref;
    delete result.sourcePayloadRef;
    delete result.payload_ref;
    delete result.raw_payload_ref;
    delete result.source_snapshot_ref;
    delete result.payload_digest;
    delete result.source_payload_digest;
    delete result.raw_payload_digest;
    return result;
  }

  function documentLifecycleSourceMetadata(input: {
    rawEventId: string;
    action: DocumentAction;
    summary: string;
    documentId: string | null;
    documentVersionId: string | null;
    folderId: string | null;
    visibility: Visibility;
    visibilityUserIds: string[] | null;
    previous: Record<string, unknown> | null;
  }): Record<string, unknown> {
    const snapshot = {
      provider: 'document',
      action: input.action,
      raw_event_id: input.rawEventId,
      document_id: input.documentId,
      document_version_id: input.documentVersionId,
      folder_id: input.folderId,
      visibility: input.visibility,
      visibility_user_ids: input.visibilityUserIds,
      previous: input.previous,
      summary: input.summary,
    };
    const digest = stableSha256Digest(snapshot);
    const sourceTarget = input.documentId
      ? `document/${input.documentId}`
      : `folder/${input.folderId ?? input.rawEventId}`;
    return {
      source_payload_ref: `inline://timeline/${sourceTarget}/${input.action}/${input.rawEventId}`,
      payload_digest: digest,
      source_snapshot_kind: 'document_lifecycle_event',
      source_snapshot_version: DOCUMENT_LIFECYCLE_SOURCE_SNAPSHOT_VERSION,
      source_snapshot: snapshot,
    };
  }

  async function listDocumentsWithProvenance(
    args: DocumentListArgs = {},
  ): Promise<DocumentListEntry[]> {
    await ensureMember();
    const conditions = documentListConditions(args);
    if (args.fileKind === 'captured') conditions.push(sql`${rawEvents.id} IS NOT NULL`);
    const sourceExpression = sql<string>`coalesce(${documents.metadata}->>'source', ${rawEvents.sourceMetadata}->>'source', ${documents.metadata}->>'integration_provider', 'manual')`;
    const senderExpression = sql<string | null>`coalesce(
      ${rawEvents.sourceMetadata}->>'sender_name', ${rawEvents.sourceMetadata}->>'slack_sender_name',
      ${rawEvents.sourceMetadata}->>'tg_sender_name', ${rawEvents.sourceMetadata}->>'tg_username',
      ${rawEvents.sourceMetadata}->>'from', ${rawEvents.sourceMetadata}->>'sender_email',
      ${documents.metadata}->>'sender_name', ${documents.metadata}->>'sender_email'
    )`;
    if (args.sources?.length) conditions.push(inArray(sourceExpression, args.sources));
    if (args.sender?.trim()) {
      conditions.push(sql`strpos(lower(${senderExpression}), lower(${args.sender.trim()})) > 0`);
    }

    const cursor = decodeCursor(args.cursor);
    if (args.cursor && !cursor) throw new Error('Invalid cursor');
    if (cursor) {
      const cursorDate = new Date(cursor.at);
      const cursorCondition = or(
        lt(documents.updatedAt, cursorDate),
        and(eq(documents.updatedAt, cursorDate), lt(documents.id, cursor.id)),
      );
      if (cursorCondition) conditions.push(cursorCondition);
    }
    const rows = await db
      .select({
        document: documents,
        sender: senderExpression,
        version: {
          id: documentVersions.id,
          version: documentVersions.version,
          byteSize: documentVersions.byteSize,
          contentType: documentVersions.contentType,
          processingStatus: documentVersions.processingStatus,
          processingError: documentVersions.processingError,
          sourceEventId: documentVersions.sourceEventId,
          createdAt: documentVersions.createdAt,
        },
        sourceEvent: {
          id: rawEvents.id,
          occurredAt: rawEvents.occurredAt,
          contentText: rawEvents.contentText,
          metadata: rawEvents.sourceMetadata,
        },
      })
      .from(documents)
      .leftJoin(documentVersions, eq(documentVersions.id, documents.currentVersionId))
      .leftJoin(
        rawEvents,
        and(
          eq(rawEvents.id, documentVersions.sourceEventId),
          eq(rawEvents.teamId, teamId),
          rawEventVisibleToUser(userId),
          activeRawEventFilter,
        ),
      )
      .where(and(...conditions))
      .orderBy(desc(documents.updatedAt), desc(documents.id))
      .limit(args.limit ?? 200);
    const mapped = rows.map((row) => {
      const documentMetadata = metadataRecord(row.document.metadata);
      const sourceEventMetadata = metadataRecord(row.sourceEvent?.metadata);
      const source =
        stringMetadata(documentMetadata, 'source') ??
        stringMetadata(sourceEventMetadata, 'source') ??
        stringMetadata(documentMetadata, 'integration_provider') ??
        'manual';
      const parentEventCandidate =
        stringMetadata(documentMetadata, 'parent_raw_event_id') ??
        stringMetadata(sourceEventMetadata, 'parent_raw_event_id');
      return {
        document: normalizeDocumentRow(row.document),
        version: row.version?.id
          ? {
              id: row.version.id,
              version: row.version.version,
              byteSize: row.version.byteSize,
              contentType: row.version.contentType,
              processingStatus: row.version.processingStatus,
              processingError: row.version.processingError,
              sourceEventId: row.sourceEvent?.id ?? null,
              createdAt: row.version.createdAt,
            }
          : null,
        provenance: {
          source,
          sender: row.sender,
          sourceEventId: row.sourceEvent?.id ?? null,
          parentEventCandidate,
          occurredAt: row.sourceEvent?.occurredAt ?? null,
          summary: row.sourceEvent?.contentText ?? null,
          metadata: { ...documentMetadata, ...sourceEventMetadata },
        },
      };
    });
    const parentEventCandidates = [
      ...new Set(
        mapped
          .map((row) => row.provenance.parentEventCandidate)
          .filter((id): id is string => typeof id === 'string' && UUID_RE.test(id)),
      ),
    ];
    const visibleParentEventIds =
      parentEventCandidates.length > 0
        ? new Set(
            (
              await db
                .select({ id: rawEvents.id })
                .from(rawEvents)
                .where(
                  and(
                    eq(rawEvents.teamId, teamId),
                    inArray(rawEvents.id, parentEventCandidates),
                    rawEventVisibleToUser(userId),
                    activeRawEventFilter,
                  ),
                )
            ).map((event) => event.id),
          )
        : new Set<string>();
    const descriptionByVersionId = await listDocumentVersionChunkPreviewsRaw(
      mapped.map((row) => row.version?.id).filter((id): id is string => Boolean(id)),
    );
    return mapped.map((row) => {
      const parentEventId =
        row.provenance.parentEventCandidate &&
        visibleParentEventIds.has(row.provenance.parentEventCandidate)
          ? row.provenance.parentEventCandidate
          : null;
      const metadata = { ...row.provenance.metadata };
      if (!parentEventId) delete metadata.parent_raw_event_id;
      return {
        ...row.document,
        currentVersion: row.version,
        description: row.version ? (descriptionByVersionId.get(row.version.id) ?? null) : null,
        presentation: documentPresentation({
          name: row.document.name,
          contentType: row.version?.contentType ?? null,
          metadata: row.document.metadata,
          fileKind: row.document.fileKind,
        }),
        provenance: {
          source: row.provenance.source,
          sender: row.provenance.sender,
          sourceEventId: row.provenance.sourceEventId,
          parentEventId,
          occurredAt: row.provenance.occurredAt,
          summary: row.provenance.summary,
          metadata,
        },
      };
    });
  }

  async function listDocumentVersionChunkPreviewsRaw(
    versionIds: string[],
  ): Promise<Map<string, string>> {
    if (versionIds.length === 0) return new Map();
    const previews = new Map<string, string>();
    const versionSummaries = await db
      .select({ versionId: documentVersions.id, summary: documentVersions.summary })
      .from(documentVersions)
      .innerJoin(documents, eq(documents.id, documentVersions.documentId))
      .where(
        and(
          eq(documentVersions.teamId, teamId),
          inArray(documentVersions.id, versionIds),
          isNotNull(documentVersions.summary),
          documentVisibility,
          isNull(documents.deletedAt),
        ),
      );
    for (const row of versionSummaries) {
      const text = row.summary?.trim().replace(/\s+/g, ' ');
      if (text) previews.set(row.versionId, text);
    }
    const undescribed = versionIds.filter((id) => !previews.has(id));
    if (undescribed.length === 0) return previews;
    const rows = await db
      .select({
        versionId: documentChunks.documentVersionId,
        representationKind: documentChunks.representationKind,
        text: documentChunks.text,
        summary: documentChunks.summary,
        chunkIndex: documentChunks.chunkIndex,
      })
      .from(documentChunks)
      .innerJoin(documents, eq(documents.id, documentChunks.documentId))
      .where(
        and(
          eq(documentChunks.teamId, teamId),
          inArray(documentChunks.documentVersionId, undescribed),
          documentVisibility,
          isNull(documents.deletedAt),
        ),
      )
      .orderBy(asc(documentChunks.documentVersionId), asc(documentChunks.chunkIndex));
    const byVersion = new Map<string, typeof rows>();
    for (const row of rows) {
      const existing = byVersion.get(row.versionId);
      if (existing) existing.push(row);
      else byVersion.set(row.versionId, [row]);
    }
    for (const [versionId, versionRows] of byVersion) {
      // Only model-written prose describes a document. Raw extracted text is
      // the document's opening lines (headings, markup, contact blocks), not
      // a description, so it is left for the detail page's excerpts.
      const described =
        versionRows.find((row) => row.summary?.trim()) ??
        versionRows.find((row) => row.representationKind === 'visual_description');
      const text = (described?.summary ?? described?.text ?? '').trim().replace(/\s+/g, ' ');
      if (text) previews.set(versionId, text.slice(0, 260));
    }
    return previews;
  }

  function stringMetadata(record: Record<string, unknown>, key: string): string | null {
    const value = record[key];
    return typeof value === 'string' && value.length > 0 ? value : null;
  }

  const semanticSearch = createSemanticSearch({ db, teamId, userId }, deps);

  async function matchingDocumentIds(input: SearchDocumentChunksInput): Promise<string[]> {
    const name = input.name?.trim();
    if (!name) return [];
    const needle = `%${escapeLike(name.toLowerCase())}%`;
    const fileKinds = input.fileKinds ?? ['document'];
    const conditions: SQL[] = [
      eq(documents.teamId, teamId),
      isNull(documents.deletedAt),
      inArray(documents.fileKind, fileKinds),
      sql`lower(${documents.name}) LIKE ${needle} ESCAPE '\\'`,
    ];
    if (documentVisibility) conditions.push(documentVisibility);
    if (input.rootFolder) conditions.push(isNull(documents.folderId));
    else if (input.folderIds?.length) conditions.push(inArray(documents.folderId, input.folderIds));
    if (input.documentId) conditions.push(eq(documents.id, input.documentId));
    const rows = await db
      .select({ id: documents.id })
      .from(documents)
      .where(and(...conditions));
    return rows.map((row) => row.id);
  }

  async function searchDocumentNames(input: {
    query: string;
    from?: Date;
    to?: Date;
    limit: number;
  }) {
    await ensureMember();
    const keyword = input.query.trim().toLowerCase();
    const fileName = sql<string>`split_part(${documentVersions.objectKey}, '/', -1)`;
    const safeFilename = sanitiseFilename(keyword);
    const needle = '%' + escapeLike(keyword) + '%';
    const matches = keyword
      ? sql`(
          lower(${documents.name}) LIKE ${needle} ESCAPE '\\'
          OR lower(${fileName}) LIKE ${needle} ESCAPE '\\'
          OR ${safeFilename !== 'file'} AND lower(${fileName}) = ${safeFilename}
          OR ${documents.id}::text = ${keyword}
          OR ${documentVersions.id}::text = ${keyword}
          OR lower(${documents.metadata} ->> 'integration_external_id') = ${keyword}
        )`
      : undefined;

    const matchingVersions = db
      .selectDistinctOn([documents.id], {
        documentId: documents.id,
        name: documents.name,
        version: documentVersions.version,
        filename: fileName.as('filename'),
        createdAt: documentVersions.createdAt,
      })
      .from(documents)
      .innerJoin(
        documentVersions,
        and(eq(documentVersions.teamId, teamId), eq(documentVersions.documentId, documents.id)),
      )
      .where(
        and(
          eq(documents.teamId, teamId),
          eq(documents.fileKind, 'document'),
          isNull(documents.deletedAt),
          documentVisibility,
          sql`(${documentVersions.byteSize} IS NOT NULL
            OR ${documentVersions.id} = ${documents.currentVersionId})`,
          input.from ? gte(documentVersions.createdAt, input.from) : undefined,
          input.to ? lt(documentVersions.createdAt, input.to) : undefined,
          matches,
        ),
      )
      .orderBy(documents.id, desc(documentVersions.version))
      .as('matching_versions');

    return db
      .select()
      .from(matchingVersions)
      .orderBy(desc(matchingVersions.createdAt), matchingVersions.documentId)
      .limit(input.limit);
  }

  async function searchDocumentChunksPage(
    input: SearchDocumentChunksInput,
  ): Promise<DocumentChunkSearchPage> {
    await ensureMember();
    const searchFn = semanticSearch.search;

    async function searchNamedDocumentChunks(
      ids: string[],
      vector: number[],
      opts: SearchOpts,
    ): Promise<SearchHit[]> {
      const take = opts.limit ?? 12;
      if (ids.length <= DOCUMENT_ID_SEARCH_BATCH) {
        return searchFn(teamId, userId, vector, searchOptsForDocumentIds(opts, ids));
      }
      const batches: string[][] = [];
      for (let start = 0; start < ids.length; start += DOCUMENT_ID_SEARCH_BATCH) {
        batches.push(ids.slice(start, start + DOCUMENT_ID_SEARCH_BATCH));
      }
      const pages = await Promise.all(
        batches.map((batch) =>
          searchFn(teamId, userId, vector, searchOptsForDocumentIds(opts, batch)),
        ),
      );
      return mergeRankedSearchHits(pages, take);
    }

    const balanced = balancedRanking(input, Boolean(input.documentId));
    const rankingNow = input.rankingNow ?? new Date();
    const limit = input.limit ?? 12;
    const offset = input.offset ?? 0;
    const namedIds = input.name ? await matchingDocumentIds(input) : null;
    if (namedIds?.length === 0) return { items: [], nextOffset: null };
    const vector = await semanticSearch.embedQuery(input.query);
    const searchOpts: SearchOpts = {
      operation: input.operation ?? {},
      limit: balanced ? FRESHNESS_CANDIDATE_LIMIT : offset + limit + 1,
      sourceKind: 'doc_chunk',
    };
    if (!input.from && !input.to && input.fileKinds?.includes('captured'))
      searchOpts.obsoleteWebsiteEventIds = await obsoleteWebsiteEventIds(db, teamId);
    if (input.from) searchOpts.from = input.from;
    if (input.to) searchOpts.to = input.to;
    if (input.rootFolder) searchOpts.rootFolder = true;
    else if (input.folderIds) searchOpts.folderIds = input.folderIds;
    searchOpts.fileKinds = input.fileKinds ?? ['document'];

    const hits = namedIds
      ? await searchNamedDocumentChunks(namedIds, vector, searchOpts)
      : await searchFn(
          teamId,
          userId,
          vector,
          input.documentId ? { ...searchOpts, documentId: input.documentId } : searchOpts,
        );
    input.onRanking?.(rankingSummary(balanced, hits.length));
    if (hits.length === 0)
      return { items: [], nextOffset: null, retrieval: rankingSummary(balanced, 0) };
    const uncappedNextOffset = offset + limit;
    let nextOffset =
      hits.length > uncappedNextOffset &&
      (input.maxOffset === undefined || uncappedNextOffset <= input.maxOffset)
        ? uncappedNextOffset
        : null;
    const pageHits = balanced
      ? [
          ...new Map(
            [...hits]
              .filter((hit) => hit.payload.team_id === teamId)
              .sort((a, b) => a.score - b.score)
              .map((hit) => [hit.payload.document_chunk_id, hit]),
          ).values(),
        ]
      : hits.slice(offset, offset + limit);

    const chunkIds = pageHits
      .map((h) => h.payload.document_chunk_id)
      .filter((id): id is string => typeof id === 'string');
    if (chunkIds.length === 0) {
      return { items: [], nextOffset };
    }

    const rows = await db
      .select({
        chunkId: documentChunks.id,
        documentId: documentChunks.documentId,
        documentVersionId: documentChunks.documentVersionId,
        chunkIndex: documentChunks.chunkIndex,
        representationKind: documentChunks.representationKind,
        pageNumber: documentChunks.pageNumber,
        text: documentChunks.text,
        summary: documentChunks.summary,
        version: documentVersions.version,
        contentType: documentVersions.contentType,
        fileKind: documents.fileKind,
        documentName: documents.name,
        documentMetadata: documents.metadata,
        originalSourceEventId: documents.sourceRawEventId,
        folderId: documents.folderId,
        sourceRawEventId: documentVersions.sourceEventId,
        createdAt: documentVersions.createdAt,
        sourceOccurredAt: rawEvents.occurredAt,
        sourceType: rawEvents.source,
        sourceMetadata: rawEvents.sourceMetadata,
      })
      .from(documentChunks)
      .innerJoin(documents, eq(documents.id, documentChunks.documentId))
      .innerJoin(documentVersions, eq(documentVersions.id, documentChunks.documentVersionId))
      .leftJoin(
        rawEvents,
        and(
          eq(rawEvents.id, documentVersions.sourceEventId),
          eq(rawEvents.teamId, teamId),
          rawEventVisibleToUser(userId),
          activeRawEventFilter,
        ),
      )
      .where(
        and(
          inArray(documentChunks.id, chunkIds),
          eq(documentChunks.teamId, teamId),
          documentVisibility,
          isNull(documents.deletedAt),
          or(eq(documents.fileKind, 'document'), sql`${rawEvents.id} IS NOT NULL`),
          input.fileKinds && input.fileKinds.length > 0
            ? inArray(documents.fileKind, input.fileKinds)
            : eq(documents.fileKind, 'document'),
          input.from ? gte(documentVersions.createdAt, input.from) : undefined,
          input.to ? lt(documentVersions.createdAt, input.to) : undefined,
        ),
      );
    const parentIdFor = (row: (typeof rows)[number]): string | null => {
      const candidate =
        stringMetadata(metadataRecord(row.sourceMetadata), 'parent_raw_event_id') ??
        (row.sourceOccurredAt && row.sourceRawEventId === row.originalSourceEventId
          ? stringMetadata(metadataRecord(row.documentMetadata), 'parent_raw_event_id')
          : null);
      return candidate && UUID_RE.test(candidate) ? candidate : null;
    };
    const parentIds = [
      ...new Set(
        rows.flatMap((row) => {
          const id = parentIdFor(row);
          return id ? [id] : [];
        }),
      ),
    ];
    const parents = parentIds.length
      ? await db
          .select({
            id: rawEvents.id,
            source: rawEvents.source,
            occurredAt: rawEvents.occurredAt,
            metadata: rawEvents.sourceMetadata,
          })
          .from(rawEvents)
          .where(
            and(
              inArray(rawEvents.id, parentIds),
              eq(rawEvents.teamId, teamId),
              rawEventVisibleToUser(userId),
              activeRawEventFilter,
            ),
          )
      : [];
    const parentById = new Map(parents.map((parent) => [parent.id, parent]));
    const byId = new Map(rows.map((r) => [r.chunkId, r]));

    const items: DocumentChunkSearchHit[] = [];
    for (const hit of pageHits) {
      if (hit.payload.team_id !== teamId) continue;
      const cid = hit.payload.document_chunk_id;
      if (!cid) continue;
      const row = byId.get(cid);
      if (!row) continue;
      const parent = parentById.get(parentIdFor(row) ?? '');
      const evidenceDate = parent
        ? eventEvidenceDate(parent.source, parent.occurredAt, parent.metadata)
        : row.sourceOccurredAt
          ? eventEvidenceDate(
              row.sourceType ?? 'document',
              row.sourceOccurredAt,
              row.sourceMetadata,
            )
          : { date: row.createdAt, basis: 'uploaded' as const };
      items.push({
        documentId: row.documentId,
        documentVersionId: row.documentVersionId,
        documentChunkId: row.chunkId,
        fileKind: row.fileKind,
        representationKind: row.representationKind,
        version: row.version,
        chunkIndex: row.chunkIndex,
        pageNumber: row.pageNumber,
        text: row.text,
        summary: row.summary,
        documentDisplayTitle: documentPresentation({
          name: row.documentName,
          contentType: row.contentType,
          metadata: metadataRecord(row.documentMetadata),
          fileKind: row.fileKind,
        }).displayTitle,
        documentName: row.documentName,
        folderId: row.folderId,
        sourceRawEventId: row.sourceRawEventId,
        sourceEvidenceEventId: parent?.id ?? (row.sourceOccurredAt ? row.sourceRawEventId : null),
        createdAt: row.createdAt,
        score: hit.score,
        ranking: evidenceRanking(
          hit.score,
          evidenceDate.date,
          evidenceDate.basis,
          rankingNow,
          balanced,
          balanced && hits.length >= FRESHNESS_CANDIDATE_LIMIT,
        ),
      });
    }

    if (balanced) {
      items.sort((a, b) =>
        compareEvidence(
          { ...a, id: a.documentChunkId, ranking: a.ranking },
          { ...b, id: b.documentChunkId, ranking: b.ranking },
        ),
      );
      nextOffset =
        items.length > offset + limit &&
        (input.maxOffset === undefined || offset + limit <= input.maxOffset)
          ? offset + limit
          : null;
    }
    return {
      retrieval: rankingSummary(balanced, hits.length),
      items: balanced ? items.slice(offset, offset + limit) : items,
      nextOffset,
    };
  }

  async function assertFolderInTeam(folderId: string): Promise<FolderRow> {
    const folder = await getFolderRaw(folderId);
    if (!folder) throw new Error('Folder not found or not visible');
    if (folder.deletedAt) throw new Error('Folder is deleted');
    return folder;
  }

  async function assertNotDescendant(folderId: string, potentialAncestorId: string): Promise<void> {
    // Walks parent chain of `folderId` and refuses if `potentialAncestorId`
    // appears — prevents moving a folder into its own subtree.
    let cursor: string | null = folderId;
    for (let i = 0; i < 64 && cursor; i++) {
      if (cursor === potentialAncestorId) {
        throw new Error('Cannot move a folder into its own subtree');
      }
      const rows = await db
        .select({ parent: folders.parentFolderId })
        .from(folders)
        .where(and(eq(folders.id, cursor), eq(folders.teamId, teamId)))
        .limit(1);
      cursor = rows[0]?.parent ?? null;
    }
  }

  return {
    /** Visible captured files whose source is one of these raw events, with their current version. */
    async listCapturedFilesForRawEvents(rawEventIds: string[]) {
      const ids = [...new Set(rawEventIds.filter((id) => UUID_RE.test(id)))];
      if (ids.length === 0) return [];
      await ensureMember();
      return db
        .select({
          sourceRawEventId: documents.sourceRawEventId,
          documentId: documents.id,
          documentName: documents.name,
          documentMetadata: documents.metadata,
          fileKind: documents.fileKind,
          versionId: documentVersions.id,
          version: documentVersions.version,
          contentType: documentVersions.contentType,
          processingStatus: documentVersions.processingStatus,
        })
        .from(documents)
        .leftJoin(documentVersions, eq(documentVersions.id, documents.currentVersionId))
        .where(
          and(
            eq(documents.teamId, teamId),
            eq(documents.fileKind, 'captured'),
            inArray(documents.sourceRawEventId, ids),
            isNull(documents.deletedAt),
            documentVisibility,
          ),
        );
    },

    async listFolders(
      args: { parentFolderId?: string | null; includeDeleted?: boolean } = {},
    ): Promise<FolderRow[]> {
      await ensureMember();
      const conditions = [eq(folders.teamId, teamId), folderVisibility];
      if (!args.includeDeleted) conditions.push(isNull(folders.deletedAt));
      if (args.parentFolderId === null || args.parentFolderId === undefined) {
        conditions.push(isNull(folders.parentFolderId));
      } else {
        conditions.push(eq(folders.parentFolderId, args.parentFolderId));
      }
      const rows = await db
        .select()
        .from(folders)
        .where(and(...conditions))
        .orderBy(asc(folders.name));
      return rows;
    },

    async getFolder(id: string): Promise<FolderRow | null> {
      await ensureMember();
      return getFolderRaw(id);
    },

    async folderPath(folderId: string | null): Promise<string> {
      await ensureMember();
      return folderPath(folderId);
    },

    /**
     * Ancestor chain of a folder as structured `{id, name}` segments,
     * shallowest → deepest. Returns `[]` for the team root. Use this
     * instead of `folderPath` when you need to render breadcrumbs or
     * any other UI that links each segment — `folderPath` collapses to
     * a slash-joined string that loses the ids.
     */
    async folderAncestry(folderId: string | null): Promise<{ id: string; name: string }[]> {
      await ensureMember();
      return folderAncestry(folderId);
    },

    async createFolder(input: CreateFolderInput): Promise<FolderRow> {
      await ensureMember();
      if (input.parentFolderId) await assertFolderInTeam(input.parentFolderId);
      const visibility = input.visibility ?? 'team';
      const visibilityUserIds = await normalizeDocumentVisibilityUserIds({
        visibility,
        visibilityUserIds: input.visibilityUserIds ?? null,
      });
      const rows = await db
        .insert(folders)
        .values({
          teamId,
          parentFolderId: input.parentFolderId ?? null,
          name: input.name.trim(),
          ownerUserId: userId,
          visibility,
          visibilityUserIds,
        })
        .returning();
      const row = rows[0];
      if (!row) throw new Error('Failed to create folder');
      return row;
    },

    async renameFolder(args: { id: string; name: string }): Promise<FolderRow> {
      await ensureMember();
      const existing = await getFolderRaw(args.id);
      if (!existing) throw new Error('Folder not found');
      const newName = args.name.trim();
      return db.transaction(async (tx) => {
        const rows = await tx
          .update(folders)
          .set({ name: newName, updatedAt: new Date() })
          .where(and(eq(folders.id, args.id), eq(folders.teamId, teamId)))
          .returning();
        const row = rows[0];
        if (!row) throw new Error('Failed to rename folder');
        await writeDocumentEvent(tx, {
          action: 'rename',
          summary: `Renamed folder ${existing.name} → ${newName}`,
          documentId: null,
          folderId: row.id,
          visibility: row.visibility,
          visibilityUserIds: row.visibilityUserIds,
          previous: { name: existing.name },
        });
        return row;
      });
    },

    async moveFolder(args: { id: string; parentFolderId: string | null }): Promise<FolderRow> {
      await ensureMember();
      const existing = await getFolderRaw(args.id);
      if (!existing) throw new Error('Folder not found');
      if (args.parentFolderId) {
        await assertFolderInTeam(args.parentFolderId);
        await assertNotDescendant(args.parentFolderId, args.id);
      }
      return db.transaction(async (tx) => {
        const rows = await tx
          .update(folders)
          .set({ parentFolderId: args.parentFolderId, updatedAt: new Date() })
          .where(and(eq(folders.id, args.id), eq(folders.teamId, teamId)))
          .returning();
        const row = rows[0];
        if (!row) throw new Error('Failed to move folder');
        await writeDocumentEvent(tx, {
          action: 'move',
          summary: `Moved folder ${row.name}`,
          documentId: null,
          folderId: row.id,
          visibility: row.visibility,
          visibilityUserIds: row.visibilityUserIds,
          previous: { parentFolderId: existing.parentFolderId },
        });
        return row;
      });
    },

    async softDeleteFolder(id: string): Promise<void> {
      await ensureMember();
      const existing = await getFolderRaw(id);
      if (!existing) throw new Error('Folder not found');
      // Soft-delete only this folder row. We do NOT cascade soft-deletes
      // into descendants — a restore should rebuild the tree as it was.
      // The folder tree UI hides folders whose nearest non-deleted ancestor
      // is missing; the search API filters by deletedAt directly per row.
      await db.transaction(async (tx) => {
        await tx
          .update(folders)
          .set({ deletedAt: new Date(), updatedAt: new Date() })
          .where(and(eq(folders.id, id), eq(folders.teamId, teamId)));
        await writeDocumentEvent(tx, {
          action: 'delete',
          summary: `Deleted folder ${existing.name}`,
          documentId: null,
          folderId: existing.id,
          visibility: existing.visibility,
          visibilityUserIds: existing.visibilityUserIds,
        });
      });
    },

    async restoreFolder(id: string): Promise<void> {
      await ensureMember();
      const existing = await db
        .select()
        .from(folders)
        .where(and(eq(folders.id, id), eq(folders.teamId, teamId)))
        .limit(1);
      const folder = existing[0] as FolderRow | undefined;
      if (!folder) throw new Error('Folder not found');
      await db.transaction(async (tx) => {
        await tx
          .update(folders)
          .set({ deletedAt: null, updatedAt: new Date() })
          .where(and(eq(folders.id, id), eq(folders.teamId, teamId)));
        await writeDocumentEvent(tx, {
          action: 'restore',
          summary: `Restored folder ${folder.name}`,
          documentId: null,
          folderId: folder.id,
          visibility: folder.visibility,
          visibilityUserIds: folder.visibilityUserIds,
        });
      });
    },

    listDocuments,

    async listDocumentsPage(
      args: {
        folderId?: string | null;
        includeDeleted?: boolean;
        limit?: number;
        cursor?: string | null;
      } = {},
    ): Promise<{ items: DocumentRow[]; nextCursor: string | null }> {
      const limit = Math.min(Math.max(args.limit ?? 30, 1), 100);
      const rows = await listDocuments({ ...args, limit: limit + 1 });
      return pageWindow(rows, limit, (row) => ({ at: row.updatedAt.toISOString(), id: row.id }));
    },

    async listDocumentsWithProvenancePage(
      args: {
        documentId?: string;
        folderId?: string | null;
        includeDeleted?: boolean;
        fileKind?: FileKind;
        limit?: number;
        cursor?: string | null;
      } = {},
    ): Promise<{ items: DocumentListEntry[]; nextCursor: string | null }> {
      const limit = Math.min(Math.max(args.limit ?? 30, 1), 100);
      const rows = await listDocumentsWithProvenance({ ...args, limit: limit + 1 });
      return pageWindow(rows, limit, (row) => ({ at: row.updatedAt.toISOString(), id: row.id }));
    },

    async listCapturedFilesPage(
      args: {
        includeDeleted?: boolean;
        sources?: string[];
        sender?: string;
        limit?: number;
        cursor?: string | null;
      } = {},
    ): Promise<{ items: DocumentListEntry[]; nextCursor: string | null }> {
      const limit = Math.min(Math.max(args.limit ?? 30, 1), 100);
      const rows = await listDocumentsWithProvenance({
        ...args,
        fileKind: 'captured',
        limit: limit + 1,
      });
      return pageWindow(rows, limit, (row) => ({ at: row.updatedAt.toISOString(), id: row.id }));
    },

    async listExtractionCorrections(id: string) {
      await ensureMember();
      const document = await getDocumentRaw(id);
      if (!document?.currentVersionId) return [];
      return db
        .select()
        .from(documentExtractionAttempts)
        .where(
          and(
            eq(documentExtractionAttempts.teamId, teamId),
            eq(documentExtractionAttempts.versionId, document.currentVersionId),
          ),
        )
        .orderBy(desc(documentExtractionAttempts.createdAt))
        .limit(20);
    },

    /**
     * Maintenance read for the summary backfill: current versions of live
     * uploaded documents that finished extraction without a summary. It
     * returns identifiers only and so does not apply per-user visibility.
     */
    async listVersionsMissingSummary(limit: number): Promise<string[]> {
      await ensureMember();
      const rows = await db
        .select({ id: documentVersions.id })
        .from(documents)
        .innerJoin(
          documentVersions,
          and(
            eq(documentVersions.teamId, documents.teamId),
            eq(documentVersions.id, documents.currentVersionId),
          ),
        )
        .where(
          and(
            eq(documents.teamId, teamId),
            eq(documents.fileKind, 'document'),
            isNull(documents.deletedAt),
            inArray(documentVersions.processingStatus, ['chunked', 'embedded']),
            isNull(documentVersions.summary),
          ),
        )
        .orderBy(asc(documentVersions.createdAt), asc(documentVersions.id))
        .limit(limit);
      return rows.map((row) => row.id);
    },

    async getDeferredVisionVersion(id: string) {
      await ensureMember();
      const document = await getDocumentRaw(id);
      if (!document?.currentVersionId) return null;
      const [row] = await db
        .select({ id: documentVersions.id })
        .from(documentVersions)
        .where(
          and(
            eq(documentVersions.teamId, teamId),
            eq(documentVersions.id, document.currentVersionId),
            eq(documentVersions.processingStatus, 'deferred'),
            eq(documentVersions.processingError, VISION_BUDGET_DEFERRED),
          ),
        );
      return row?.id ?? null;
    },

    async requestExtractionCorrection(id: string) {
      await ensureMember();
      const document = await getDocumentRaw(id);
      if (!document?.currentVersionId) return null;
      const versionId = document.currentVersionId;
      return db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${versionId}, 0))`);
        const [version] = await tx
          .select()
          .from(documentVersions)
          .where(and(eq(documentVersions.teamId, teamId), eq(documentVersions.id, versionId)));
        if (!version || ['pending', 'extracting'].includes(version.processingStatus)) return null;
        const [existing] = await tx
          .select()
          .from(documentExtractionAttempts)
          .where(
            and(
              eq(documentExtractionAttempts.teamId, teamId),
              eq(documentExtractionAttempts.versionId, versionId),
              inArray(documentExtractionAttempts.status, [
                'pending',
                'extracting',
                'ready',
                'deferred',
              ]),
            ),
          )
          .orderBy(desc(documentExtractionAttempts.createdAt))
          .limit(1);
        if (existing) {
          if (existing.status === 'deferred' || isStaleExtractionAttempt(existing)) {
            await tx
              .update(documentExtractionAttempts)
              .set({ status: 'pending', updatedAt: new Date() })
              .where(
                and(
                  eq(documentExtractionAttempts.id, existing.id),
                  eq(documentExtractionAttempts.status, existing.status),
                ),
              );
          }
          return { attemptId: existing.id, versionId };
        }
        const [attempt] = await tx
          .insert(documentExtractionAttempts)
          .values({ versionId, teamId, requestedBy: userId })
          .returning({ id: documentExtractionAttempts.id });
        return attempt ? { attemptId: attempt.id, versionId } : null;
      });
    },

    async applyExtractionCorrection(id: string, attemptId: string) {
      await ensureMember();
      const document = await getDocumentRaw(id);
      if (!document?.currentVersionId) return null;
      const versionId = document.currentVersionId;
      return db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${versionId}, 0))`);
        const [version] = await tx
          .select()
          .from(documentVersions)
          .where(and(eq(documentVersions.teamId, teamId), eq(documentVersions.id, versionId)))
          .for('update');
        if (!version || ['pending', 'extracting'].includes(version.processingStatus)) return null;
        const [attempt] = await tx
          .select()
          .from(documentExtractionAttempts)
          .where(
            and(
              eq(documentExtractionAttempts.teamId, teamId),
              eq(documentExtractionAttempts.id, attemptId),
              eq(documentExtractionAttempts.versionId, versionId),
            ),
          );
        const [current] = await tx
          .select({ id: documents.id })
          .from(documents)
          .where(
            and(
              eq(documents.teamId, teamId),
              eq(documents.id, id),
              eq(documents.currentVersionId, versionId),
              isNull(documents.deletedAt),
              documentVisibility,
            ),
          )
          .for('update');
        if (!current || !attempt?.representations || !['ready', 'applied'].includes(attempt.status))
          return null;
        const previous = await tx
          .select({
            id: documentChunks.id,
            kind: documentChunks.representationKind,
            chunkIndex: documentChunks.chunkIndex,
            text: documentChunks.text,
          })
          .from(documentChunks)
          .where(
            and(eq(documentChunks.teamId, teamId), eq(documentChunks.documentVersionId, versionId)),
          )
          .orderBy(asc(documentChunks.chunkIndex));
        if (attempt.status === 'applied')
          return {
            chunkIds: previous.map((chunk) => chunk.id),
            replacedIds: (attempt.previous ?? []).map((chunk) => chunk.id),
          };
        const chunks = attempt.representations.flatMap((representation) =>
          chunkText(representation.text).map((chunk) => ({
            ...chunk,
            representationKind: representation.kind,
          })),
        );
        if (chunks.length === 0) return null;
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${teamId}, 2))`);
        await assertTeamWriteCapacity({
          db: tx as unknown as Db,
          teamId,
          additionalChunks: chunks.length,
          excludeDocumentVersionId: versionId,
        });
        await tx
          .delete(documentChunks)
          .where(
            and(eq(documentChunks.teamId, teamId), eq(documentChunks.documentVersionId, versionId)),
          );
        const newChunks = await tx
          .insert(documentChunks)
          .values(
            chunks.map((chunk, chunkIndex) => ({
              teamId,
              documentId: id,
              documentVersionId: versionId,
              chunkIndex,
              representationKind: chunk.representationKind,
              text: chunk.text,
              tokenCount: chunk.tokenCount,
            })),
          )
          .returning({ id: documentChunks.id });
        const now = new Date();
        await tx
          .update(documentVersions)
          .set({
            processingStatus: 'chunked',
            processingError: null,
            extractionModelVersion: attempt.model,
            embeddingModelVersion: null,
          })
          .where(eq(documentVersions.id, versionId));
        await tx
          .update(documentExtractionAttempts)
          .set({
            previous,
            status: 'applied',
            appliedAt: now,
            appliedBy: userId,
            updatedAt: now,
          })
          .where(eq(documentExtractionAttempts.id, attempt.id));
        return {
          chunkIds: newChunks.map((chunk) => chunk.id),
          replacedIds: previous.map((chunk) => chunk.id),
        };
      });
    },

    async confirmExtractionCorrectionIndex(attemptId: string) {
      await ensureMember();
      await db
        .update(documentExtractionAttempts)
        .set({ indexQueuedAt: new Date() })
        .from(documentVersions)
        .innerJoin(documents, eq(documents.id, documentVersions.documentId))
        .where(
          and(
            eq(documentExtractionAttempts.id, attemptId),
            eq(documentExtractionAttempts.status, 'applied'),
            eq(documentExtractionAttempts.teamId, teamId),
            eq(documentExtractionAttempts.versionId, documentVersions.id),
            eq(documents.teamId, teamId),
            isNull(documents.deletedAt),
            documentVisibility,
          ),
        );
    },

    async getDocument(
      id: string,
      options: { auditDetailRead?: boolean } = {},
    ): Promise<DocumentRow | null> {
      await ensureMember();
      const document = await getDocumentRaw(id);
      if (document && document.visibility !== 'team' && options.auditDetailRead !== false) {
        await recordScopedReadAudit(db, {
          teamId,
          actorUserId: userId,
          action: 'document.detail_read',
          targetType: 'document',
          targetId: document.id,
          targetVisibility: document.visibility,
          targetOwnerUserId: document.ownerUserId,
          targetVisibilityUserIds: document.visibilityUserIds,
          metadata: {},
        });
      }
      return document;
    },

    /**
     * Create a document row and allocate version 1. Returns both so the
     * caller can build the presigned PUT URL with the version's
     * `objectKey`. The raw_events upload row is NOT written here — wait
     * until `finalizeDocumentVersion` confirms the bytes landed in RustFS
     * so the timeline only records actual uploads, not abandoned attempts.
     */
    async createDocument(input: CreateDocumentInput): Promise<CreateDocumentResult> {
      await ensureMember();
      if (input.folderId) await assertFolderInTeam(input.folderId);
      const visibility = input.visibility ?? 'team';
      const visibilityUserIds = await normalizeDocumentVisibilityUserIds({
        visibility,
        visibilityUserIds: input.visibilityUserIds ?? null,
      });
      const digest = input.captureId
        ? stableSha256Digest(['capture_document', teamId, userId, input.captureId]).slice(
            'sha256:'.length,
          )
        : null;
      const reservedId = digest
        ? [
            digest.slice(0, 8),
            digest.slice(8, 12),
            '5' + digest.slice(13, 16),
            'a' + digest.slice(17, 20),
            digest.slice(20, 32),
          ].join('-')
        : undefined;
      return db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${teamId}, 1))`);
        if (reservedId) {
          const [existing] = await tx
            .select({ document: documents, version: documentVersions })
            .from(documents)
            .innerJoin(
              documentVersions,
              and(
                eq(documentVersions.teamId, teamId),
                eq(documentVersions.documentId, documents.id),
                eq(documentVersions.version, 1),
              ),
            )
            .where(
              and(
                eq(documents.id, reservedId),
                eq(documents.teamId, teamId),
                eq(documents.ownerUserId, userId),
              ),
            )
            .limit(1);
          if (existing) {
            if (
              existing.document.deletedAt ||
              existing.document.visibility !== visibility ||
              existing.version.sourceEventId ||
              existing.version.byteSize !== null ||
              existing.version.contentType !== input.contentType ||
              existing.version.objectKey !==
                buildDocumentObjectKey({
                  teamId,
                  documentId: existing.document.id,
                  version: 1,
                  filename: input.filename,
                })
            ) {
              throw new Error('This upload can no longer be resumed.');
            }
            return { document: normalizeDocumentRow(existing.document), version: existing.version };
          }
        }
        await assertTeamWriteCapacity({
          db: tx as unknown as Db,
          teamId,
          additionalDocuments: 1,
        });
        const docRows = await tx
          .insert(documents)
          .values({
            id: reservedId,
            teamId,
            fileKind: 'document',
            folderId: input.folderId ?? null,
            name: input.name.trim(),
            ownerUserId: userId,
            visibility,
            visibilityUserIds,
            metadata: input.metadata ?? {},
          })
          .returning();
        const document = docRows[0] as DocumentRow | undefined;
        if (!document) throw new Error('Failed to create document');
        const versionRows = await tx
          .insert(documentVersions)
          .values({
            teamId,
            documentId: document.id,
            version: 1,
            objectKey: buildDocumentObjectKey({
              teamId,
              documentId: document.id,
              version: 1,
              filename: input.filename,
            }),
            contentType: input.contentType,
            uploadedByUserId: userId,
          })
          .returning();
        const version = versionRows[0] as DocumentVersionRow | undefined;
        if (!version) throw new Error('Failed to create document version');
        return { document, version };
      });
    },

    /**
     * Allocate a new version row for an existing document. Returns the
     * version with its `objectKey` so the caller can issue a presigned PUT.
     * Version numbers are monotonic per document (unique index on
     * (document_id, version)) so two concurrent uploads race on the same
     * version=N+1 slot — losing the race surfaces as a 23505 violation and
     * the caller retries.
     */
    async addDocumentVersion(input: AddVersionInput): Promise<DocumentVersionRow> {
      await ensureMember();
      const document = await getDocumentRaw(input.documentId);
      if (!document) throw new Error('Document not found');
      if (document.deletedAt) throw new Error('Document is deleted');
      if (document.fileKind !== 'document') throw new Error('Captured file must be promoted first');
      // Pick next version number under the row lock from documents.
      return db.transaction(async (tx) => {
        const latest = await tx
          .select({ v: documentVersions.version })
          .from(documentVersions)
          .where(eq(documentVersions.documentId, document.id))
          .orderBy(desc(documentVersions.version))
          .limit(1);
        const nextVersion = (latest[0]?.v ?? 0) + 1;
        const rows = await tx
          .insert(documentVersions)
          .values({
            teamId,
            documentId: document.id,
            version: nextVersion,
            objectKey: buildDocumentObjectKey({
              teamId,
              documentId: document.id,
              version: nextVersion,
              filename: input.filename,
            }),
            contentType: input.contentType,
            uploadedByUserId: userId,
          })
          .returning();
        const row = rows[0];
        if (!row) throw new Error('Failed to create document version');
        return row;
      });
    },

    async promoteCapturedFile(input: PromoteCapturedFileInput): Promise<PromoteCapturedFileResult> {
      await ensureMember();
      const existing = await getDocumentRaw(input.id);
      if (!existing) throw new Error('Captured file not found');
      if (existing.fileKind !== 'captured') throw new Error('File is already a document');
      if (input.folderId) await assertFolderInTeam(input.folderId);
      const visibility = input.visibility ?? existing.visibility;
      const visibilityUserIds = await normalizeDocumentVisibilityUserIds({
        visibility,
        visibilityUserIds:
          input.visibility === undefined
            ? existing.visibilityUserIds
            : (input.visibilityUserIds ?? null),
      });
      return db.transaction(async (tx) => {
        const now = new Date();
        let reprocessVersionId: string | null = null;
        const rows = await tx
          .update(documents)
          .set({
            fileKind: 'document',
            name: input.name?.trim() ?? existing.name,
            folderId: input.folderId ?? null,
            visibility,
            visibilityUserIds,
            promotedAt: now,
            promotedByUserId: userId,
            updatedAt: now,
          })
          .where(and(eq(documents.id, existing.id), eq(documents.teamId, teamId)))
          .returning();
        const row = rows[0] as DocumentRow | undefined;
        if (!row) throw new Error('Failed to promote captured file');
        // Promotion transfers editing to the document drive. Future crawls must own
        // a fresh capture; historical page/version pointers remain valid evidence.
        await tx
          .update(websitePages)
          .set({ documentId: null })
          .where(and(eq(websitePages.teamId, teamId), eq(websitePages.documentId, row.id)));
        if (row.currentVersionId) {
          const currentVersions = await tx
            .select({
              id: documentVersions.id,
              processingStatus: documentVersions.processingStatus,
            })
            .from(documentVersions)
            .where(
              and(
                eq(documentVersions.id, row.currentVersionId),
                eq(documentVersions.teamId, teamId),
                inArray(documentVersions.processingStatus, [
                  'chunked',
                  'embedded',
                  'deferred',
                  'failed',
                ]),
              ),
            )
            .limit(1);
          const currentVersion = currentVersions[0];
          if (currentVersion) {
            await tx
              .update(documentVersions)
              .set({
                processingStatus: 'pending',
                processingError: null,
                extractionModelVersion: null,
              })
              .where(eq(documentVersions.id, currentVersion.id));
            reprocessVersionId = currentVersion.id;
          }
        }
        await writeDocumentEvent(tx, {
          action: 'upload',
          summary: `Promoted ${row.name} to document drive`,
          documentId: row.id,
          documentVersionId: row.currentVersionId,
          folderId: row.folderId,
          visibility: row.visibility,
          visibilityUserIds: row.visibilityUserIds,
          previous: { fileKind: existing.fileKind, sourceRawEventId: existing.sourceRawEventId },
        });
        await tx.insert(auditLog).values({
          teamId,
          actorUserId: userId,
          action: 'document.promote_captured_file',
          targetType: 'document',
          targetId: row.id,
          targetVisibility: row.visibility,
          targetOwnerUserId: row.ownerUserId,
          targetVisibilityUserIds: row.visibilityUserIds,
          metadata: {
            source_raw_event_id: row.sourceRawEventId,
            previous_visibility: existing.visibility,
            visibility: row.visibility,
          },
        });
        return { document: normalizeDocumentRow(row), reprocessVersionId };
      });
    },

    async getDocumentVersion(id: string): Promise<DocumentVersionRow | null> {
      await ensureMember();
      if (!UUID_RE.test(id)) return null;
      const rows = await db
        .select()
        .from(documentVersions)
        .where(and(eq(documentVersions.id, id), eq(documentVersions.teamId, teamId)))
        .limit(1);
      return (rows[0] as DocumentVersionRow | undefined) ?? null;
    },

    async listDocumentVersions(documentId: string): Promise<DocumentVersionRow[]> {
      await ensureMember();
      const document = await getDocumentRaw(documentId);
      if (!document) return [];
      const rows = await db
        .select()
        .from(documentVersions)
        .where(eq(documentVersions.documentId, document.id))
        .orderBy(desc(documentVersions.version));
      return rows;
    },

    async listDocumentVersionChunks(versionId: string): Promise<DocumentChunkRow[]> {
      await ensureMember();
      if (!UUID_RE.test(versionId)) return [];
      const rows = await db
        .select({
          id: documentChunks.id,
          teamId: documentChunks.teamId,
          documentId: documentChunks.documentId,
          documentVersionId: documentChunks.documentVersionId,
          chunkIndex: documentChunks.chunkIndex,
          representationKind: documentChunks.representationKind,
          text: documentChunks.text,
          tokenCount: documentChunks.tokenCount,
          pageNumber: documentChunks.pageNumber,
          summary: documentChunks.summary,
          createdAt: documentChunks.createdAt,
        })
        .from(documentChunks)
        .innerJoin(documents, eq(documents.id, documentChunks.documentId))
        .where(
          and(
            eq(documentChunks.documentVersionId, versionId),
            eq(documentChunks.teamId, teamId),
            documentVisibility,
            isNull(documents.deletedAt),
          ),
        )
        .orderBy(asc(documentChunks.chunkIndex));
      return rows;
    },

    async listDocumentVersionChunkPreviews(versionIds: string[]): Promise<Record<string, string>> {
      await ensureMember();
      const uniqueIds = [...new Set(versionIds.filter((id) => UUID_RE.test(id)))];
      const previews = await listDocumentVersionChunkPreviewsRaw(uniqueIds);
      return Object.fromEntries(previews);
    },

    /**
     * Confirm an upload completed: stamp byte_size / content_type, write
     * the raw_events upload row in the same transaction, set
     * documents.current_version_id, and return the event id so the caller
     * can enqueue the documentExtract job keyed on (versionId, eventId).
     */
    async finalizeDocumentVersion(input: FinalizeVersionInput): Promise<{
      document: DocumentRow;
      version: DocumentVersionRow;
      eventId: string;
      action: 'upload' | 'new_version';
    }> {
      await ensureMember();
      const operator = await operatorContext();
      const peekedRows = await db
        .select()
        .from(documentVersions)
        .where(and(eq(documentVersions.id, input.versionId), eq(documentVersions.teamId, teamId)))
        .limit(1);
      const peeked = peekedRows[0] as DocumentVersionRow | undefined;
      if (!peeked) throw new Error('Document version not found');
      try {
        return await db.transaction(async (tx) => {
          await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${teamId}, 1))`);
          const vrows = await tx
            .select()
            .from(documentVersions)
            .where(
              and(eq(documentVersions.id, input.versionId), eq(documentVersions.teamId, teamId)),
            )
            .limit(1);
          const version = vrows[0] as DocumentVersionRow | undefined;
          if (!version) throw new Error('Document version not found');
          if (!version.sourceEventId) {
            await assertTeamWriteCapacity({
              db: tx as unknown as Db,
              teamId,
              additionalBytes: input.byteSize,
            });
          }

          const drows = await tx
            .select()
            .from(documents)
            .where(
              and(
                eq(documents.id, version.documentId),
                eq(documents.teamId, teamId),
                isNull(documents.deletedAt),
              ),
            )
            .limit(1);
          const document = drows[0] as DocumentRow | undefined;
          if (!document) throw new Error('Document not found for version');

          // Idempotent finalize: if this version already has a source_event_id,
          // the upload was already finalised. Return the existing state rather
          // than writing a second "Uploaded foo" raw_events row. Guards
          // against UI double-clicks, retried server actions, and Next.js's
          // automatic action replay after a transient error.
          if (version.sourceEventId) {
            const action: 'upload' | 'new_version' =
              version.version === 1 ? 'upload' : 'new_version';
            return { document, version, eventId: version.sourceEventId, action };
          }

          const action: 'upload' | 'new_version' = version.version === 1 ? 'upload' : 'new_version';
          const summary =
            action === 'upload'
              ? `Uploaded ${document.name}`
              : `Uploaded new version (v${String(version.version)}) of ${document.name}`;

          const eventId = await writeDocumentEvent(tx, {
            action,
            summary,
            documentId: document.id,
            documentVersionId: version.id,
            folderId: document.folderId,
            visibility: document.visibility,
            visibilityUserIds: document.visibilityUserIds,
            sourceMetadata: {
              ...documentUploadSourceMetadata({
                action,
                document,
                version,
                byteSize: input.byteSize,
                contentType: input.contentType,
                checksumSha256: input.checksumSha256,
                sourceMetadata: input.sourceMetadata,
              }),
              platformOperatorSessionId: operator?.sessionId ?? null,
            },
          });

          const vUpdated = await tx
            .update(documentVersions)
            .set({
              byteSize: input.byteSize,
              contentType: input.contentType,
              checksumSha256: input.checksumSha256 ?? null,
              sourceEventId: eventId,
              processingStatus: 'pending',
            })
            .where(eq(documentVersions.id, version.id))
            .returning();
          const updatedVersion = vUpdated[0] as DocumentVersionRow | undefined;
          if (!updatedVersion) throw new Error('Failed to finalize version');

          const dUpdated = await tx
            .update(documents)
            .set({ currentVersionId: version.id, updatedAt: new Date(), fileKind: 'document' })
            .where(and(eq(documents.id, document.id), isNull(documents.deletedAt)))
            .returning();
          const updatedDocument = dUpdated[0] as DocumentRow | undefined;
          if (!updatedDocument) throw new Error('Failed to update document');

          return { document: updatedDocument, version: updatedVersion, eventId, action };
        });
      } catch (err) {
        if (isBillingAdmissionError(err) && peeked.objectKey) {
          try {
            await deleteObject(getS3Client(), getDocumentsBucket(), peeked.objectKey);
          } catch (deleteErr) {
            log.warn(
              { err: deleteErr, objectKey: peeked.objectKey },
              'failed to delete rejected upload',
            );
          }
        }
        throw err;
      }
    },

    async renameDocument(args: { id: string; name: string }): Promise<DocumentRow> {
      await ensureMember();
      const existing = await getDocumentRaw(args.id);
      if (!existing) throw new Error('Document not found');
      const newName = args.name.trim();
      return db.transaction(async (tx) => {
        const rows = await tx
          .update(documents)
          .set({ name: newName, updatedAt: new Date() })
          .where(and(eq(documents.id, existing.id), eq(documents.teamId, teamId)))
          .returning();
        const row = rows[0] as DocumentRow | undefined;
        if (!row) throw new Error('Failed to rename document');
        await writeDocumentEvent(tx, {
          action: 'rename',
          summary: `Renamed ${existing.name} → ${newName}`,
          documentId: row.id,
          folderId: row.folderId,
          visibility: row.visibility,
          visibilityUserIds: row.visibilityUserIds,
          previous: { name: existing.name },
        });
        return row;
      });
    },

    async moveDocument(args: { id: string; folderId: string | null }): Promise<DocumentRow> {
      await ensureMember();
      const existing = await getDocumentRaw(args.id);
      if (!existing) throw new Error('Document not found');
      if (args.folderId) await assertFolderInTeam(args.folderId);
      return db.transaction(async (tx) => {
        const rows = await tx
          .update(documents)
          .set({ folderId: args.folderId, updatedAt: new Date() })
          .where(and(eq(documents.id, existing.id), eq(documents.teamId, teamId)))
          .returning();
        const row = rows[0] as DocumentRow | undefined;
        if (!row) throw new Error('Failed to move document');
        await writeDocumentEvent(tx, {
          action: 'move',
          summary: `Moved ${row.name}`,
          documentId: row.id,
          folderId: args.folderId,
          visibility: row.visibility,
          visibilityUserIds: row.visibilityUserIds,
          previous: { folderId: existing.folderId },
        });
        return row;
      });
    },

    async softDeleteDocument(id: string): Promise<void> {
      await ensureMember();
      const existing = await getDocumentRaw(id);
      if (!existing) throw new Error('Document not found');
      await db.transaction(async (tx) => {
        await tx
          .update(documents)
          .set({ deletedAt: new Date(), updatedAt: new Date() })
          .where(and(eq(documents.id, id), eq(documents.teamId, teamId)));
        await writeDocumentEvent(tx, {
          action: 'delete',
          summary: `Deleted ${existing.name}`,
          documentId: existing.id,
          folderId: existing.folderId,
          visibility: existing.visibility,
          visibilityUserIds: existing.visibilityUserIds,
        });
      });
    },

    async restoreDocument(id: string): Promise<void> {
      await ensureMember();
      await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${teamId}, 1))`);
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${teamId}, 2))`);
        const existing = await tx
          .select()
          .from(documents)
          .where(and(eq(documents.id, id), eq(documents.teamId, teamId)))
          .limit(1);
        const document = existing[0] as DocumentRow | undefined;
        if (!document) throw new Error('Document not found');
        if (!document.deletedAt) return;
        const [bytesRow] = await tx
          .select({
            bytes: sql<string | number>`COALESCE(SUM(${documentVersions.byteSize})::bigint, 0)`,
          })
          .from(documentVersions)
          .where(eq(documentVersions.documentId, document.id));
        const [chunkRow] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(documentChunks)
          .where(eq(documentChunks.documentId, document.id));
        await assertTeamWriteCapacity({
          db: tx as unknown as Db,
          teamId,
          additionalDocuments: 1,
          additionalBytes: Number(bytesRow?.bytes ?? 0),
          additionalChunks: chunkRow?.n ?? 0,
        });
        const restoredAt = new Date();
        const metadata = metadataRecord(document.metadata);
        const existingIntervals = absenceIntervals(metadata.absence_intervals);
        await tx
          .update(documents)
          .set({
            deletedAt: null,
            updatedAt: restoredAt,
            metadata: {
              ...metadata,
              absence_intervals: [
                ...existingIntervals,
                {
                  startedAt: document.deletedAt.toISOString(),
                  endedAt: restoredAt.toISOString(),
                },
              ],
            },
          })
          .where(
            and(
              eq(documents.id, id),
              eq(documents.teamId, teamId),
              sql`${documents.deletedAt} IS NOT NULL`,
            ),
          );
        await writeDocumentEvent(tx, {
          action: 'restore',
          summary: `Restored ${document.name}`,
          documentId: document.id,
          folderId: document.folderId,
          visibility: document.visibility,
          visibilityUserIds: document.visibilityUserIds,
        });
      });
    },

    async setDocumentVisibility(input: SetVisibilityInput): Promise<DocumentRow> {
      await ensureMember();
      const existing = await getDocumentRaw(input.id);
      if (!existing) throw new Error('Document not found');
      const visibilityUserIds = await normalizeDocumentVisibilityUserIds(input);
      return db.transaction(async (tx) => {
        const rows = await tx
          .update(documents)
          .set({
            visibility: input.visibility,
            visibilityUserIds,
            updatedAt: new Date(),
          })
          .where(and(eq(documents.id, existing.id), eq(documents.teamId, teamId)))
          .returning();
        const row = rows[0] as DocumentRow | undefined;
        if (!row) throw new Error('Failed to update visibility');
        await writeDocumentEvent(tx, {
          action: 'visibility_change',
          summary: `Changed visibility of ${row.name} to ${input.visibility}`,
          documentId: row.id,
          folderId: row.folderId,
          visibility: row.visibility,
          visibilityUserIds: row.visibilityUserIds,
          previous: {
            visibility: existing.visibility,
            visibilityUserIds: existing.visibilityUserIds,
          },
        });
        await tx.insert(auditLog).values({
          teamId,
          actorUserId: userId,
          action: 'document.visibility_change',
          targetType: 'document',
          targetId: row.id,
          targetVisibility: row.visibility,
          targetOwnerUserId: row.ownerUserId,
          targetVisibilityUserIds: row.visibilityUserIds,
          metadata: {
            from: existing.visibility,
            to: row.visibility,
            previous_visibility_user_count: existing.visibilityUserIds?.length ?? 0,
            visibility_user_count: row.visibilityUserIds?.length ?? 0,
          },
        });
        return row;
      });
    },

    async getHistoricalDocumentChunk(documentId: string, versionId: string, chunkId: string) {
      await ensureMember();
      const document = await getDocumentRaw(documentId);
      if (!document) return null;
      const [attempt] = await db
        .select({
          previous: documentExtractionAttempts.previous,
          appliedAt: documentExtractionAttempts.appliedAt,
        })
        .from(documentExtractionAttempts)
        .innerJoin(documentVersions, eq(documentVersions.id, documentExtractionAttempts.versionId))
        .where(
          and(
            eq(documentExtractionAttempts.teamId, teamId),
            eq(documentExtractionAttempts.versionId, versionId),
            eq(documentVersions.documentId, documentId),
            sql`${documentExtractionAttempts.previous} @> ${JSON.stringify([{ id: chunkId }])}::jsonb`,
          ),
        )
        .limit(1);
      const chunk = attempt?.previous?.find((item) => item.id === chunkId);
      return chunk
        ? {
            ...chunk,
            documentId,
            documentVersionId: versionId,
            representationKind: chunk.kind,
            pageNumber: null,
            tokenCount: Math.ceil(chunk.text.length / 4),
            summary: null,
            createdAt: attempt?.appliedAt ?? document.createdAt,
          }
        : null;
    },

    async getDocumentChunk(id: string): Promise<DocumentChunkRow | null> {
      await ensureMember();
      if (!UUID_RE.test(id)) return null;
      // Visibility is enforced via the parent document row — chunks don't
      // carry their own visibility column, so a chunk is reachable iff its
      // document is reachable.
      const rows = await db
        .select({
          id: documentChunks.id,
          teamId: documentChunks.teamId,
          documentId: documentChunks.documentId,
          documentVersionId: documentChunks.documentVersionId,
          chunkIndex: documentChunks.chunkIndex,
          representationKind: documentChunks.representationKind,
          text: documentChunks.text,
          tokenCount: documentChunks.tokenCount,
          pageNumber: documentChunks.pageNumber,
          summary: documentChunks.summary,
          createdAt: documentChunks.createdAt,
        })
        .from(documentChunks)
        .innerJoin(documents, eq(documents.id, documentChunks.documentId))
        .where(
          and(
            eq(documentChunks.id, id),
            eq(documentChunks.teamId, teamId),
            documentVisibility,
            isNull(documents.deletedAt),
          ),
        )
        .limit(1);
      return (rows[0] as DocumentChunkRow | undefined) ?? null;
    },

    /**
     * Semantic search over document chunks. Mirrors `searchEvents` but
     * pinned to `kind = 'doc-chunk'`. The Qdrant payload carries the same
     * visibility fields, so the wrapper's per-user filter is the
     * authoritative gate; this method then hydrates from Postgres and
     * re-checks `documents.visibility` server-side as defense in depth.
     */
    async searchDocumentChunks(
      input: SearchDocumentChunksInput,
    ): Promise<DocumentChunkSearchHit[]> {
      return (await searchDocumentChunksPage(input)).items;
    },

    searchDocumentChunksPage,
    searchDocumentNames,

    /**
     * Recent document-related raw_events for this team (visibility-filtered
     * by the existing rawEvents predicate via a sub-query is unnecessary —
     * we filter source='document' AND visibility predicate inline).
     */
    async listRecentDocumentChanges(
      args: {
        since?: Date;
        limit?: number;
      } = {},
    ): Promise<
      {
        id: string;
        occurredAt: Date;
        authorUserId: string | null;
        action: DocumentAction;
        documentId: string | null;
        documentVersionId: string | null;
        folderId: string | null;
        summary: string | null;
      }[]
    > {
      await ensureMember();
      const conditions = [
        eq(rawEvents.teamId, teamId),
        eq(rawEvents.source, 'document'),
        rawEventVisibleToUser(userId),
      ];
      if (args.since) conditions.push(gte(rawEvents.occurredAt, args.since));
      const rows = await db
        .select({
          id: rawEvents.id,
          occurredAt: rawEvents.occurredAt,
          authorUserId: rawEvents.authorUserId,
          contentText: rawEvents.contentText,
          metadata: rawEvents.sourceMetadata,
        })
        .from(rawEvents)
        .where(and(...conditions))
        .orderBy(desc(rawEvents.occurredAt))
        .limit(args.limit ?? 50);
      return rows.map((r) => {
        const meta = (r.metadata ?? {}) as Record<string, unknown>;
        const action = typeof meta.action === 'string' ? (meta.action as DocumentAction) : 'upload';
        return {
          id: r.id,
          occurredAt: r.occurredAt,
          authorUserId: r.authorUserId,
          action,
          documentId: typeof meta.document_id === 'string' ? meta.document_id : null,
          documentVersionId:
            typeof meta.document_version_id === 'string' ? meta.document_version_id : null,
          folderId: typeof meta.folder_id === 'string' ? meta.folder_id : null,
          summary: r.contentText,
        };
      });
    },

    /**
     * Worker-facing helper: fetch a version's full context for processing
     * (document name + visibility, plus the version row). Skips the
     * visibility filter — workers run with system trust. UI callers must
     * use `getDocument` / `getDocumentVersion` instead, which filter.
     */
    async _internalLoadVersionForProcessing(
      versionId: string,
    ): Promise<{ document: DocumentRow; version: DocumentVersionRow } | null> {
      if (!UUID_RE.test(versionId)) return null;
      const rows = await db
        .select({
          version: documentVersions,
          document: documents,
        })
        .from(documentVersions)
        .innerJoin(documents, eq(documents.id, documentVersions.documentId))
        .where(and(eq(documentVersions.id, versionId), eq(documentVersions.teamId, teamId)))
        .limit(1);
      const r = rows[0];
      if (!r) return null;
      return {
        document: normalizeDocumentRow(r.document),
        version: r.version,
      };
    },
  };
}

export type DocumentScope = ReturnType<typeof createDocumentScope>;

// Useful for callers that want the input/output shapes without depending on
// the implementation file.
export {
  documentChunks as _documentChunksTable,
  documents as _documentsTable,
  documentVersions as _documentVersionsTable,
  folders as _foldersTable,
};
