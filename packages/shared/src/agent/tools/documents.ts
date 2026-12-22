import { z } from 'zod';

import { fenceExternalContent } from '#src/agent/external-content.js';
import {
  listDocumentChanges,
  listDocumentChangesInput,
  searchDocumentsStructured,
  searchDocumentsStructuredInput,
} from '#src/agent/read-serialization.js';
import { RETRIEVAL_RANKING_MODES } from '#src/agent/retrieval-contract.js';
import { defineAgentTool } from '#src/agent/tools/define.js';
import { artifactRefCitation } from '#src/citation.js';
import { UUID_RE } from '#src/identifiers.js';
import { enrichEvidenceContext } from '#src/retrieval/context.js';
import { type SearchRankingSummary } from '#src/retrieval/ranking.js';

const searchDocumentsInput = z.object({
  ranking: z.enum(RETRIEVAL_RANKING_MODES).optional(),
  query: z.string().trim().min(1).max(500),
  documentId: z.string().regex(UUID_RE).optional(),
  folderIds: z.array(z.string().regex(UUID_RE)).max(20).optional(),
  limit: z.number().int().min(1).max(20).optional(),
});

const getDocumentInput = z.object({
  id: z.string().regex(UUID_RE),
});

const getDocumentChunkInput = z.object({
  id: z.string().regex(UUID_RE),
});

export const documentsTools = [
  defineAgentTool({
    name: 'search_documents_structured',
    capability: 'read',
    description:
      'Deterministic structured search/list over document records by name substring, folder id, file kind, deleted state, and limit. Use this when the user asks to find a file/document by name or browse document metadata. Use search_documents for semantic chunk/text search.',
    inputSchema: searchDocumentsStructuredInput,
    groups: ['documents'],
    run: async ({ scope }, input) => searchDocumentsStructured(scope, input),
  }),
  defineAgentTool({
    name: 'search_documents',
    capability: 'read',
    description:
      "Semantic search across the team's document drive. Returns ranked chunks with document_id, version, chunk_id, page_number, and snippet. Use this when the answer might live in an uploaded contract, deal doc, policy, onboarding guide, or customer note. Cite hits with [doc:<documentId>#v<version>:chunk:<chunkId>].",
    inputSchema: searchDocumentsInput,
    groups: ['documents'],
    run: async ({ scope, currentDate }, input) => {
      const args: Parameters<typeof scope.documents.searchDocumentChunks>[0] = {
        query: input.query,
      };
      args.rankingNow = currentDate;
      if (input.ranking) args.ranking = input.ranking;
      if (input.documentId) args.documentId = input.documentId;
      if (input.folderIds) args.folderIds = input.folderIds;
      if (input.limit) args.limit = input.limit;
      let retrieval: SearchRankingSummary | null = null;
      const hits = await scope.documents.searchDocumentChunks({
        ...args,
        onRanking: (value) => {
          retrieval = value;
        },
      });
      const selectedDocument = input.documentId
        ? await scope.documents.getDocument(input.documentId)
        : null;
      const version = selectedDocument
        ? (await scope.documents.listDocumentVersions(selectedDocument.id)).find(
            (entry) => entry.id === selectedDocument.currentVersionId,
          )
        : null;
      // Fence the chunk text so a prompt-injection embedded in an
      // uploaded document cannot escape into the agent's instructions.
      // Use the chunk id as the fence event_id attribute so the marker
      // is unique per piece of returned content.
      const fenced = hits.map((h) => ({
        document_id: h.documentId,
        pin_target: { kind: 'document' as const, key: h.documentId },
        document_version_id: h.documentVersionId,
        document_chunk_id: h.documentChunkId,
        citation: artifactRefCitation({
          kind: 'document_chunk',
          id: h.documentChunkId,
          documentId: h.documentId,
          version: h.version,
          chunkId: h.documentChunkId,
        }),
        file_kind: h.fileKind,
        representation_kind: h.representationKind,
        version: h.version,
        chunk_index: h.chunkIndex,
        page_number: h.pageNumber,
        document_name: h.documentName,
        folder_id: h.folderId,
        source_raw_event_id: h.sourceRawEventId,
        score: h.score,
        ranking: h.ranking,
        snippet:
          fenceExternalContent(h.summary ?? h.text.slice(0, 800), {
            source: 'document',
            eventId: h.documentChunkId,
          }) ?? '',
      }));
      return {
        count: fenced.length,
        ...(version && {
          current_version: {
            version: version.version,
            processing_status: version.processingStatus,
            ranking: { dateBasis: 'uploaded', evidenceDate: version.createdAt.toISOString() },
          },
        }),
        results: fenced,
        retrieval,
        context: await enrichEvidenceContext(scope, {
          eventIds: hits.flatMap((hit) =>
            [hit.sourceEvidenceEventId].filter((id): id is string => Boolean(id)),
          ),
        }),
      };
    },
  }),
  defineAgentTool({
    name: 'get_document',
    capability: 'read',
    description:
      'Fetch a document by id: metadata, owner, visibility, folder, current version, and full version history. Use this to verify a [doc:...] citation or to drill into a hit returned by search_documents.',
    inputSchema: getDocumentInput,
    groups: ['documents'],
    run: async ({ scope }, { id }) => {
      const document = await scope.documents.getDocument(id);
      if (!document) return { found: false };
      const versions = await scope.documents.listDocumentVersions(document.id);
      const folderPath = await scope.documents.folderPath(document.folderId);
      return {
        found: true,
        document_id: document.id,
        name: document.name,
        folder_id: document.folderId,
        folder_path: folderPath,
        owner_user_id: document.ownerUserId,
        visibility: document.visibility,
        current_version_id: document.currentVersionId,
        created_at: document.createdAt.toISOString(),
        updated_at: document.updatedAt.toISOString(),
        versions: versions.map((v) => ({
          version_id: v.id,
          version: v.version,
          byte_size: v.byteSize,
          content_type: v.contentType,
          uploaded_by_user_id: v.uploadedByUserId,
          processing_status: v.processingStatus,
          created_at: v.createdAt.toISOString(),
        })),
      };
    },
  }),
  defineAgentTool({
    name: 'get_document_chunk',
    capability: 'read',
    description:
      "Fetch the full text of a single document chunk by chunk_id. Use this to expand a citation when the snippet returned by search_documents isn't enough. Returns the chunk text fenced as external content.",
    inputSchema: getDocumentChunkInput,
    groups: ['documents'],
    run: async ({ scope }, { id }) => {
      const chunk = await scope.documents.getDocumentChunk(id);
      if (!chunk) return { found: false };
      return {
        found: true,
        document_chunk_id: chunk.id,
        document_id: chunk.documentId,
        document_version_id: chunk.documentVersionId,
        chunk_index: chunk.chunkIndex,
        representation_kind: chunk.representationKind,
        page_number: chunk.pageNumber,
        token_count: chunk.tokenCount,
        text:
          fenceExternalContent(chunk.text, {
            source: 'document',
            eventId: chunk.id,
          }) ?? '',
      };
    },
  }),
  defineAgentTool({
    name: 'list_recent_document_changes',
    capability: 'read',
    description:
      "List recent document drive activity (uploads, new versions, renames, moves, deletes, restores, visibility changes). Use this for 'what's new in the docs', 'what did someone change recently', or to enumerate documents touched since a given time. Each entry links to a raw_events id for [ev:...] citation.",
    inputSchema: listDocumentChangesInput,
    groups: ['documents'],
    run: async ({ scope }, input) => listDocumentChanges(scope, input),
  }),
];
