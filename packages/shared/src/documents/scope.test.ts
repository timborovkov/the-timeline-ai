import { randomUUID } from 'node:crypto';

import { PGlite } from '@electric-sql/pglite';
import type { Db } from '@timeline/db';
import { expect, vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';
import { eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';

import { NIL_UUID } from '#src/identifiers.js';
import type { EmbedResult } from '#src/llm/embed.js';
import type { SearchHit, SearchOpts } from '#src/qdrant/client.js';
import type * as S3Client from '#src/s3/client.js';
import type * as S3Objects from '#src/s3/objects.js';

const s3Fakes = vi.hoisted(() => ({
  deleteObject: vi.fn().mockResolvedValue(undefined),
}));

await vi.mock(
  import.meta.resolve('#src/s3/objects.js'),
  async (importOriginal) => ({
    ...(await importOriginal<typeof S3Objects>()),
    putObject: () => Promise.resolve(undefined),
    deleteObject: async (...args: unknown[]) => {
      await s3Fakes.deleteObject(...args);
    },
  }),
  () => import('#src/s3/objects.js'),
);
await vi.mock(
  import.meta.resolve('#src/s3/client.js'),
  async (importOriginal) => ({
    ...(await importOriginal<typeof S3Client>()),
    getS3Client: () => ({}),
    getDocumentsBucket: () => 'timeline-documents',
  }),
  () => import('#src/s3/client.js'),
);

const {
  documentChunks,
  documentVersions,
  documents,
  reconciliationEvidence,
  reconciliationEvidenceAnchors,
} = await import('@timeline/db');
const { BYTES_PER_MIB, CAPACITY_BY_PLAN, FREE_STORAGE_MIB } =
  await import('#src/billing/catalog.js');
const { BillingAdmissionError } = await import('#src/billing/errors.js');
const { withTeam } = await import('#src/team-scope.js');
const { applyDbMigrations } = await import('#src/test/pglite.js');

/**
 * Real-DB integration tests for the Phase 9 document scope. Uses pglite
 * (in-process Postgres in WASM) so we can exercise the actual SQL —
 * including the partial unique indexes, the visibility predicate, and
 * the raw_events transaction — without standing up Docker.
 *
 * What these tests prove that mock-only tests can't:
 *   - `finalizeDocumentVersion` is idempotent on `source_event_id` (P1 fix).
 *   - Visibility predicate blocks cross-user `private` documents.
 *   - `softDeleteDocument` drops a document from `listDocuments` and
 *     `searchDocumentChunks` while keeping the audit row.
 *   - `moveFolder` refuses to move a folder into its own subtree.
 *   - The folder-name uniqueness COALESCE trick works for the null-root
 *     case (two "Contracts" at team root collide; one in a subfolder
 *     doesn't).
 *   - Every mutating method writes the corresponding raw_events row in
 *     the SAME transaction, so a thrown error rolls back both halves.
 */

// drizzle/pglite returns a structurally-similar but nominally-different
// type from drizzle/postgres-js (which Db points at). The withTeam
// helper only uses members both adapters expose. Cast at the test boundary.
type AnyDb = Db;

const TEAM_ID = '11111111-1111-1111-1111-111111111111';
const USER_A = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const USER_B = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

async function seedTeamAndMembers(pg: PGlite): Promise<void> {
  // Two members so we can exercise visibility filters across users.
  await pg.exec(`INSERT INTO teams (id, slug, name) VALUES ('${TEAM_ID}', 't', 'Test Team');`);
  await pg.exec(`INSERT INTO users (id, email) VALUES ('${USER_A}', 'a@test.local');`);
  await pg.exec(`INSERT INTO users (id, email) VALUES ('${USER_B}', 'b@test.local');`);
  await pg.exec(
    `INSERT INTO team_members (team_id, user_id, role) VALUES ('${TEAM_ID}', '${USER_A}', 'owner');`,
  );
  await pg.exec(
    `INSERT INTO team_members (team_id, user_id, role) VALUES ('${TEAM_ID}', '${USER_B}', 'member');`,
  );
}

let pg: PGlite;
let db: AnyDb;

beforeEach(async () => {
  s3Fakes.deleteObject.mockClear();
  pg = new PGlite();
  await applyDbMigrations(pg);
  await seedTeamAndMembers(pg);
  db = drizzle(pg) as unknown as AnyDb;
});

afterEach(async () => {
  await pg.close();
});

describe('document scope — finalizeDocumentVersion idempotency (P1 fix)', () => {
  it('reuses a capture upload reservation if the prepare response was lost', async () => {
    const scope = withTeam(db, TEAM_ID, USER_A).documents;
    const input = {
      name: 'launch.pdf',
      filename: 'launch.pdf',
      contentType: 'application/pdf',
      captureId: '3e172bad-89c0-40e4-a417-171c782f2a60',
    };
    const first = await scope.createDocument(input);
    const retried = await scope.createDocument(input);

    expect(retried.document.id).toBe(first.document.id);
    expect(retried.version.id).toBe(first.version.id);
    expect(retried.version.objectKey).toBe(first.version.objectKey);
    await expect(scope.createDocument({ ...input, visibility: 'private' })).rejects.toThrow(
      'This upload can no longer be resumed.',
    );
  });

  it('finalize called twice for the same version writes exactly ONE raw_events row', async () => {
    // This is the P1 regression: a UI double-click or replayed server
    // action would previously write two "Uploaded foo.pdf" timeline
    // rows. The fix short-circuits on existing source_event_id.
    const scope = withTeam(db, TEAM_ID, USER_A).documents;
    const created = await scope.createDocument({
      name: 'contract.pdf',
      folderId: null,
      filename: 'contract.pdf',
      contentType: 'application/pdf',
    });
    const first = await scope.finalizeDocumentVersion({
      versionId: created.version.id,
      byteSize: 1024,
      contentType: 'application/pdf',
      checksumSha256: 'document-upload-digest',
    });
    const second = await scope.finalizeDocumentVersion({
      versionId: created.version.id,
      byteSize: 1024,
      contentType: 'application/pdf',
    });
    expect(second.eventId).toBe(first.eventId);
    expect(second.action).toBe(first.action);
    const events = await pg.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM raw_events WHERE source = 'document' AND source_metadata->>'document_id' = $1`,
      [created.document.id],
    );
    expect(events.rows[0]?.count).toBe('1');
    const sourceEvents = await pg.query<{ source_metadata: Record<string, unknown> }>(
      `SELECT source_metadata FROM raw_events WHERE id = $1`,
      [first.eventId],
    );
    const metadata = sourceEvents.rows[0]?.source_metadata;
    expect(metadata).toMatchObject({
      source_payload_ref: `s3://documents/${created.version.objectKey}`,
      payload_digest: 'sha256:document-upload-digest',
      source_snapshot_kind: 'document_upload',
      source_snapshot_version: 'document-upload-source-snapshot-2026-07',
      source_snapshot: {
        action: 'upload',
        document_id: created.document.id,
        document_version_id: created.version.id,
        object_key: created.version.objectKey,
        byte_size: 1024,
        content_type: 'application/pdf',
      },
    });
    const evidence = await db
      .select()
      .from(reconciliationEvidence)
      .where(eq(reconciliationEvidence.rawEventId, first.eventId));
    expect(evidence).toHaveLength(1);
    expect(evidence[0]?.source).toBe('document');
    expect(evidence[0]?.externalObjectId).toBe(created.version.id);
    expect(evidence[0]?.sourcePayloadRef).toBe(`s3://documents/${created.version.objectKey}`);
    expect(evidence[0]?.payloadDigest).toBe('sha256:document-upload-digest');
    expect(evidence[0]?.replayState).toBe('full');
  });

  it('finalize canonicalizes caller-supplied replay ref and digest aliases', async () => {
    const scope = withTeam(db, TEAM_ID, USER_A).documents;
    const created = await scope.createDocument({
      name: 'aliased-upload.txt',
      folderId: null,
      filename: 'aliased-upload.txt',
      contentType: 'text/plain',
    });

    const finalized = await scope.finalizeDocumentVersion({
      versionId: created.version.id,
      byteSize: 64,
      contentType: 'text/plain',
      checksumSha256: 'checksum-should-not-win',
      sourceMetadata: {
        sourcePayloadRef: '  s3://timeline-test/documents/original-provider-body.txt  ',
        source_payload_digest: '  sha256:original-provider-body  ',
        provider_note: 'kept',
      },
    });

    const sourceEvents = await pg.query<{ source_metadata: Record<string, unknown> }>(
      `SELECT source_metadata FROM raw_events WHERE id = $1`,
      [finalized.eventId],
    );
    const metadata = sourceEvents.rows[0]?.source_metadata;
    expect(metadata).toMatchObject({
      source_payload_ref: 's3://timeline-test/documents/original-provider-body.txt',
      payload_digest: 'sha256:original-provider-body',
      provider_note: 'kept',
      source_snapshot_kind: 'document_upload',
    });
    expect(metadata).not.toHaveProperty('sourcePayloadRef');
    expect(metadata).not.toHaveProperty('source_payload_digest');

    const evidence = await db
      .select()
      .from(reconciliationEvidence)
      .where(eq(reconciliationEvidence.rawEventId, finalized.eventId));
    expect(evidence[0]).toMatchObject({
      sourcePayloadRef: 's3://timeline-test/documents/original-provider-body.txt',
      payloadDigest: 'sha256:original-provider-body',
      replayState: 'full',
    });
  });

  it('finalize is idempotent across separate scope instances (replay across requests)', async () => {
    // Server actions are stateless — a retried action creates a fresh
    // withTeam call. The idempotency check lives in SQL, not in scope
    // memory, so it must hold across instances.
    const A = withTeam(db, TEAM_ID, USER_A).documents;
    const created = await A.createDocument({
      name: 'doc.txt',
      folderId: null,
      filename: 'doc.txt',
      contentType: 'text/plain',
    });
    await A.finalizeDocumentVersion({
      versionId: created.version.id,
      byteSize: 100,
      contentType: 'text/plain',
    });
    const B = withTeam(db, TEAM_ID, USER_A).documents;
    const replay = await B.finalizeDocumentVersion({
      versionId: created.version.id,
      byteSize: 100,
      contentType: 'text/plain',
    });
    expect(replay.eventId).toBeTruthy();
    const events = await pg.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM raw_events WHERE source = 'document'`,
    );
    expect(events.rows[0]?.count).toBe('1');
  });

  it('does not finalize a version after the document was deleted', async () => {
    const scope = withTeam(db, TEAM_ID, USER_A).documents;
    const created = await scope.createDocument({
      name: 'interrupted.txt',
      folderId: null,
      filename: 'interrupted.txt',
      contentType: 'text/plain',
    });

    await scope.softDeleteDocument(created.document.id);

    await expect(
      scope.finalizeDocumentVersion({
        versionId: created.version.id,
        byteSize: 100,
        contentType: 'text/plain',
      }),
    ).rejects.toThrow('Document not found for version');

    const docs = await pg.query<{ current_version_id: string | null }>(
      `SELECT current_version_id FROM documents WHERE id = $1`,
      [created.document.id],
    );
    expect(docs.rows[0]?.current_version_id).toBeNull();
    const events = await pg.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM raw_events WHERE source = 'document' AND source_metadata->>'document_id' = $1`,
      [created.document.id],
    );
    expect(events.rows[0]?.count).toBe('1');
  });
});

describe('document scope — list descriptions', () => {
  async function uploadWithChunks(
    visibility: 'team' | 'private',
    chunks: { text: string; summary?: string }[],
  ): Promise<string> {
    const created = await withTeam(db, TEAM_ID, USER_A).documents.createDocument({
      name: `${visibility}-${randomUUID()}.txt`,
      folderId: null,
      filename: `${visibility}.txt`,
      contentType: 'text/plain',
      visibility,
    });
    const versionId = created.version.id;
    await db.insert(documentChunks).values(
      chunks.map((chunk, index) => ({
        teamId: TEAM_ID,
        documentId: created.document.id,
        documentVersionId: versionId,
        chunkIndex: index,
        text: chunk.text,
        summary: chunk.summary ?? null,
        tokenCount: 4,
      })),
    );
    return versionId;
  }

  it('prefers the version summary and never falls back to raw chunk text', async () => {
    const summarized = await uploadWithChunks('team', [{ text: '# Raw heading' }]);
    await db
      .update(documentVersions)
      .set({ summary: 'Consulting agreement between Acme and Northwind.' })
      .where(eq(documentVersions.id, summarized));
    const chunkSummarized = await uploadWithChunks('team', [
      { text: '# Raw heading' },
      { text: 'Body', summary: 'Chunk-level description.' },
    ]);
    const rawOnly = await uploadWithChunks('team', [{ text: '# Raw heading <u>x</u>' }]);

    const previews = await withTeam(db, TEAM_ID, USER_B).documents.listDocumentVersionChunkPreviews(
      [summarized, chunkSummarized, rawOnly],
    );
    expect(previews).toEqual({
      [summarized]: 'Consulting agreement between Acme and Northwind.',
      [chunkSummarized]: 'Chunk-level description.',
    });
  });

  it("does not reveal a private document's summary to another member", async () => {
    const versionId = await uploadWithChunks('private', [{ text: 'Secret' }]);
    await db
      .update(documentVersions)
      .set({ summary: 'Private compensation notes.' })
      .where(eq(documentVersions.id, versionId));

    expect(
      await withTeam(db, TEAM_ID, USER_B).documents.listDocumentVersionChunkPreviews([versionId]),
    ).toEqual({});
    expect(
      await withTeam(db, TEAM_ID, USER_A).documents.listDocumentVersionChunkPreviews([versionId]),
    ).toEqual({ [versionId]: 'Private compensation notes.' });
  });
});

describe('document scope — summary backfill candidates', () => {
  async function chunkedUpload(visibility: 'team' | 'private'): Promise<{
    documentId: string;
    versionId: string;
  }> {
    const created = await withTeam(db, TEAM_ID, USER_A).documents.createDocument({
      name: `backfill-${randomUUID()}.txt`,
      folderId: null,
      filename: 'backfill.txt',
      contentType: 'text/plain',
      visibility,
    });
    await db
      .update(documentVersions)
      .set({ processingStatus: 'chunked' })
      .where(eq(documentVersions.id, created.version.id));
    // Finalize makes the upload current before extraction runs.
    await db
      .update(documents)
      .set({ currentVersionId: created.version.id })
      .where(eq(documents.id, created.document.id));
    return { documentId: created.document.id, versionId: created.version.id };
  }

  it('lists only current, live, finished versions that have no summary', async () => {
    const teamDoc = await chunkedUpload('team');
    const privateDoc = await chunkedUpload('private');
    const summarized = await chunkedUpload('team');
    await db
      .update(documentVersions)
      .set({ summary: 'Already described.' })
      .where(eq(documentVersions.id, summarized.versionId));
    const pending = await chunkedUpload('team');
    await db
      .update(documentVersions)
      .set({ processingStatus: 'pending' })
      .where(eq(documentVersions.id, pending.versionId));
    const deleted = await chunkedUpload('team');
    await db
      .update(documents)
      .set({ deletedAt: new Date() })
      .where(eq(documents.id, deleted.documentId));

    const candidates = await withTeam(db, TEAM_ID, NIL_UUID, {
      skipMembershipCheck: true,
    }).documents.listVersionsMissingSummary(1_000);
    expect(candidates).toEqual(expect.arrayContaining([teamDoc.versionId, privateDoc.versionId]));
    for (const excluded of [summarized, pending, deleted]) {
      expect(candidates).not.toContain(excluded.versionId);
    }
  });
});

describe('document scope — visibility filter', () => {
  it("user B cannot see user A's private document", async () => {
    const A = withTeam(db, TEAM_ID, USER_A).documents;
    const created = await A.createDocument({
      name: 'secret.txt',
      folderId: null,
      filename: 'secret.txt',
      contentType: 'text/plain',
      visibility: 'private',
    });
    // A sees it.
    const listedByA = await A.listDocuments({ folderId: null });
    expect(listedByA.map((d) => d.id)).toContain(created.document.id);
    expect(await A.getDocument(created.document.id)).not.toBeNull();
    // B does NOT.
    const B = withTeam(db, TEAM_ID, USER_B).documents;
    const listedByB = await B.listDocuments({ folderId: null });
    expect(listedByB.map((d) => d.id)).not.toContain(created.document.id);
    expect(await B.getDocument(created.document.id)).toBeNull();
  });

  it('team-visibility documents are visible to all team members', async () => {
    const A = withTeam(db, TEAM_ID, USER_A).documents;
    const created = await A.createDocument({
      name: 'shared.txt',
      folderId: null,
      filename: 'shared.txt',
      contentType: 'text/plain',
      visibility: 'team',
    });
    const B = withTeam(db, TEAM_ID, USER_B).documents;
    expect(await B.getDocument(created.document.id)).not.toBeNull();
  });

  it('defaults document listings to promoted documents while captured files use their own listing', async () => {
    const sourceEvent = await pg.query<{ id: string }>(
      `INSERT INTO raw_events (team_id, author_user_id, source, content_text, visibility, source_metadata)
       VALUES ($1, $2, 'telegram', 'Image-only Telegram capture', 'team', '{}'::jsonb)
       RETURNING id`,
      [TEAM_ID, USER_A],
    );
    const captured = await pg.query<{ id: string }>(
      `INSERT INTO documents (team_id, file_kind, folder_id, name, owner_user_id, visibility, source_raw_event_id, metadata)
       VALUES ($1, 'captured', null, 'receipt.png', $2, 'team', $3, '{}'::jsonb)
       RETURNING id`,
      [TEAM_ID, USER_A, sourceEvent.rows[0]?.id],
    );
    const version = await pg.query<{ id: string }>(
      `INSERT INTO document_versions (team_id, document_id, version, object_key, byte_size, content_type, uploaded_by_user_id, source_event_id, processing_status)
       VALUES ($1, $2, 1, 'team/captured/v1/receipt.png', 2048, 'image/png', $3, $4, 'chunked')
       RETURNING id`,
      [TEAM_ID, captured.rows[0]?.id, USER_A, sourceEvent.rows[0]?.id],
    );
    await pg.query(`UPDATE documents SET current_version_id = $1 WHERE id = $2`, [
      version.rows[0]?.id,
      captured.rows[0]?.id,
    ]);

    const scope = withTeam(db, TEAM_ID, USER_A).documents;
    const documentsOnly = await scope.listDocuments({ folderId: null });
    expect(documentsOnly.map((document) => document.id)).not.toContain(captured.rows[0]?.id);

    const capturedPage = await scope.listCapturedFilesPage({ limit: 10 });
    expect(capturedPage.items.map((document) => document.id)).toContain(captured.rows[0]?.id);
    expect(capturedPage.items[0]?.fileKind).toBe('captured');
  });

  it('lists captured files for timeline events only where the viewer can see them', async () => {
    const sourceEvent = await pg.query<{ id: string }>(
      `INSERT INTO raw_events (team_id, author_user_id, source, content_text, visibility, source_metadata)
       VALUES ($1, $2, 'telegram', 'Photo capture', 'team', '{}'::jsonb)
       RETURNING id`,
      [TEAM_ID, USER_A],
    );
    const eventId = sourceEvent.rows[0]?.id ?? '';
    const files = await pg.query<{ id: string; visibility: string }>(
      `INSERT INTO documents (team_id, file_kind, folder_id, name, owner_user_id, visibility, source_raw_event_id, metadata)
       VALUES ($1, 'captured', null, 'team.png', $2, 'team', $3, '{}'::jsonb),
              ($1, 'captured', null, 'mine.png', $2, 'private', $3, '{}'::jsonb)
       RETURNING id, visibility`,
      [TEAM_ID, USER_A, eventId],
    );
    const teamFile = files.rows.find((row) => row.visibility === 'team')?.id;

    const forA = await withTeam(db, TEAM_ID, USER_A).documents.listCapturedFilesForRawEvents([
      eventId,
      'not-a-uuid',
    ]);
    expect(forA).toHaveLength(2);
    const forB = await withTeam(db, TEAM_ID, USER_B).documents.listCapturedFilesForRawEvents([
      eventId,
    ]);
    expect(forB.map((row) => row.documentId)).toEqual([teamFile]);
    await expect(
      withTeam(db, TEAM_ID, randomUUID()).documents.listCapturedFilesForRawEvents([eventId]),
    ).rejects.toThrow();
  });

  it('rejects captured files with folders at the database boundary', async () => {
    const scope = withTeam(db, TEAM_ID, USER_A).documents;
    const folder = await scope.createFolder({ name: 'Captures', parentFolderId: null });
    const sourceEvent = await pg.query<{ id: string }>(
      `INSERT INTO raw_events (team_id, author_user_id, source, content_text, visibility, source_metadata)
       VALUES ($1, $2, 'telegram', 'Foldered capture attempt', 'team', '{}'::jsonb)
       RETURNING id`,
      [TEAM_ID, USER_A],
    );

    await expect(
      pg.query(
        `INSERT INTO documents (team_id, file_kind, folder_id, name, owner_user_id, visibility, source_raw_event_id, metadata)
         VALUES ($1, 'captured', $2, 'bad-capture.png', $3, 'team', $4, '{}'::jsonb)`,
        [TEAM_ID, folder.id, USER_A, sourceEvent.rows[0]?.id],
      ),
    ).rejects.toThrow(/documents_captured_folder_null_chk/);
  });

  it('filters semantic chunk search by document version date', async () => {
    const oldDoc = await pg.query<{ id: string }>(
      `INSERT INTO documents (team_id, file_kind, folder_id, name, owner_user_id, visibility, metadata)
       VALUES ($1, 'document', null, 'Old launch notes', $2, 'team', '{}'::jsonb)
       RETURNING id`,
      [TEAM_ID, USER_A],
    );
    const newDoc = await pg.query<{ id: string }>(
      `INSERT INTO documents (team_id, file_kind, folder_id, name, owner_user_id, visibility, metadata)
       VALUES ($1, 'document', null, 'June launch notes', $2, 'team', '{}'::jsonb)
       RETURNING id`,
      [TEAM_ID, USER_A],
    );
    const oldVersion = await pg.query<{ id: string }>(
      `INSERT INTO document_versions (
         team_id, document_id, version, object_key, byte_size, content_type, uploaded_by_user_id, processing_status, created_at
       )
       VALUES ($1, $2, 1, 'team/docs/old.txt', 128, 'text/plain', $3, 'chunked', '2026-05-01T00:00:00.000Z')
       RETURNING id`,
      [TEAM_ID, oldDoc.rows[0]?.id, USER_A],
    );
    const newVersion = await pg.query<{ id: string }>(
      `INSERT INTO document_versions (
         team_id, document_id, version, object_key, byte_size, content_type, uploaded_by_user_id, processing_status, created_at
       )
       VALUES ($1, $2, 1, 'team/docs/june.txt', 128, 'text/plain', $3, 'chunked', '2026-06-12T00:00:00.000Z')
       RETURNING id`,
      [TEAM_ID, newDoc.rows[0]?.id, USER_A],
    );
    const oldChunk = await pg.query<{ id: string }>(
      `INSERT INTO document_chunks (team_id, document_id, document_version_id, chunk_index, representation_kind, text, token_count)
       VALUES ($1, $2, $3, 0, 'source_text', 'Old launch plan', 3)
       RETURNING id`,
      [TEAM_ID, oldDoc.rows[0]?.id, oldVersion.rows[0]?.id],
    );
    const newChunk = await pg.query<{ id: string }>(
      `INSERT INTO document_chunks (team_id, document_id, document_version_id, chunk_index, representation_kind, text, token_count)
       VALUES ($1, $2, $3, 0, 'source_text', 'June launch plan', 3)
       RETURNING id`,
      [TEAM_ID, newDoc.rows[0]?.id, newVersion.rows[0]?.id],
    );
    await pg.query(`UPDATE documents SET current_version_id = $1 WHERE id = $2`, [
      oldVersion.rows[0]?.id,
      oldDoc.rows[0]?.id,
    ]);
    await pg.query(`UPDATE documents SET current_version_id = $1 WHERE id = $2`, [
      newVersion.rows[0]?.id,
      newDoc.rows[0]?.id,
    ]);

    const hits = [oldChunk.rows[0]?.id, newChunk.rows[0]?.id].map(
      (chunkId, index): SearchHit =>
        ({
          id: `point-${index}`,
          score: 0.9 - index / 10,
          payload: {
            team_id: TEAM_ID,
            source_kind: 'doc_chunk',
            document_chunk_id: chunkId,
          },
        }) as SearchHit,
    );
    const seen: SearchOpts[] = [];
    const scope = withTeam(db, TEAM_ID, USER_A, {
      embed: ({ text }): Promise<EmbedResult> =>
        Promise.resolve({ vector: [text.length], model: 'test-embedding-model' }),
      qdrantSearch: (_teamId: string, _userId: string, _vector: number[], opts: SearchOpts) => {
        seen.push(opts);
        return Promise.resolve(hits);
      },
    }).documents;

    const page = await scope.searchDocumentChunksPage({
      query: 'launch plan',
      from: new Date('2026-06-01T00:00:00.000Z'),
      to: new Date('2026-07-01T00:00:00.000Z'),
      limit: 10,
    });

    expect(seen.at(-1)).toMatchObject({
      from: new Date('2026-06-01T00:00:00.000Z'),
      to: new Date('2026-07-01T00:00:00.000Z'),
    });
    expect(page.items.map((item) => item.documentName)).toEqual(['June launch notes']);
    expect(page.items[0]?.createdAt).toEqual(new Date('2026-06-12T00:00:00.000Z'));
  });

  it('returns each captured version’s event rather than the document’s original event', async () => {
    const documentId = randomUUID();
    const versions = [1, 2].map((version) => ({
      version,
      eventId: randomUUID(),
      versionId: randomUUID(),
      chunkId: randomUUID(),
    }));
    for (const row of versions) {
      await pg.query(
        `INSERT INTO raw_events (id, team_id, author_user_id, source, content_text, visibility)
         VALUES ($1, $2, $3, 'web', $4, 'team')`,
        [row.eventId, TEAM_ID, USER_A, `Website capture ${String(row.version)}`],
      );
    }
    await pg.query(
      `INSERT INTO documents (id, team_id, file_kind, name, owner_user_id, visibility, source_raw_event_id)
       VALUES ($1, $2, 'captured', 'Website.md', $3, 'team', $4)`,
      [documentId, TEAM_ID, USER_A, versions[0]?.eventId],
    );
    for (const row of versions) {
      await pg.query(
        `INSERT INTO document_versions (id, team_id, document_id, version, object_key, source_event_id, processing_status)
         VALUES ($1, $2, $3, $4, $5, $6, 'embedded')`,
        [
          row.versionId,
          TEAM_ID,
          documentId,
          row.version,
          `page-${String(row.version)}`,
          row.eventId,
        ],
      );
      await pg.query(
        `INSERT INTO document_chunks (id, team_id, document_id, document_version_id, chunk_index, text, token_count)
         VALUES ($1, $2, $3, $4, 0, $5, 3)`,
        [row.chunkId, TEAM_ID, documentId, row.versionId, `Website capture ${String(row.version)}`],
      );
    }
    const scope = withTeam(db, TEAM_ID, USER_A, {
      embed: () => Promise.resolve({ vector: [1], model: 'test-embedding-model' }),
      qdrantSearch: () =>
        Promise.resolve(
          versions.map(
            (row) =>
              ({
                id: row.chunkId,
                score: 0.9,
                payload: {
                  team_id: TEAM_ID,
                  source_kind: 'doc_chunk',
                  document_chunk_id: row.chunkId,
                  event_id: row.eventId,
                },
              }) as SearchHit,
          ),
        ),
    }).documents;
    const results = await scope.searchDocumentChunks({
      query: 'Website capture',
      fileKinds: ['captured'],
    });
    expect(
      results
        .map((row) => ({ version: row.version, eventId: row.sourceRawEventId }))
        .sort((a, b) => a.version - b.version),
    ).toEqual(versions.map((row) => ({ version: row.version, eventId: row.eventId })));
    const [document] = await db.select().from(documents).where(eq(documents.id, documentId));
    expect(document?.sourceRawEventId).toBe(versions[0]?.eventId);
    const parentId = randomUUID();
    await pg.query(
      `INSERT INTO raw_events(id,team_id,author_user_id,source,content_text,visibility,occurred_at) VALUES ($1,$2,$3,'telegram','Old attachment source','team','2026-01-01')`,
      [parentId, TEAM_ID, USER_A],
    );
    await pg.query(
      `UPDATE raw_events SET source='document', occurred_at='2026-11-11', source_metadata=jsonb_build_object('parent_raw_event_id',$1::text) WHERE id=$2`,
      [parentId, versions[0]?.eventId],
    );
    const backed = await scope.searchDocumentChunks({
      query: 'capture',
      fileKinds: ['captured'],
      rankingNow: new Date('2026-11-11'),
    });
    const backedVersion = backed.find((row) => row.version === 1);
    if (!backedVersion) throw new Error('Missing backed version');
    expect(backedVersion.sourceEvidenceEventId).toBe(parentId);
    expect(backedVersion.ranking?.evidenceDate).toBe('2026-01-01T00:00:00.000Z');
    expect(backedVersion.ranking?.freshnessBoost).toBeLessThan(0.001);
    await pg.query(
      `UPDATE raw_events SET visibility='private', visibility_owner_user_id=$1, author_user_id=$1 WHERE id=$2`,
      [USER_B, parentId],
    );
    const hidden = await scope.searchDocumentChunks({
      query: 'capture',
      fileKinds: ['captured'],
      rankingNow: new Date('2026-11-11'),
    });
    const hiddenVersion = hidden.find((row) => row.version === 1);
    if (!hiddenVersion) throw new Error('Missing hidden version');
    expect(hiddenVersion.sourceEvidenceEventId).not.toBe(parentId);
    expect(hiddenVersion.ranking?.dateBasis).toBe('uploaded');
    expect(hiddenVersion.ranking?.freshnessBoost).toBe(0.01);
    // Promotion retains document metadata, but a later manual version has its own provenance.
    await pg.query(`UPDATE raw_events SET visibility='team' WHERE id=$1`, [parentId]);
    await pg.query(
      `UPDATE documents SET file_kind='document', metadata=jsonb_build_object('parent_raw_event_id',$1::text) WHERE id=$2`,
      [parentId, documentId],
    );
    await pg.query(
      `UPDATE raw_events SET source='document',occurred_at='2026-11-11',source_metadata='{}' WHERE id=$1`,
      [versions[1]?.eventId],
    );
    const promoted = await scope.searchDocumentChunks({
      query: 'capture',
      rankingNow: new Date('2026-11-11'),
    });
    expect(promoted.find((row) => row.version === 1)?.sourceEvidenceEventId).toBe(parentId);
    expect(promoted.find((row) => row.version === 2)?.sourceEvidenceEventId).toBe(
      versions[1]?.eventId,
    );
    expect(promoted.find((row) => row.version === 2)?.ranking?.dateBasis).toBe('uploaded');
    expect(promoted.find((row) => row.version === 2)?.ranking?.freshnessBoost).toBe(0.01);
  });

  it('keeps a promoted website version searchable after a newer crawl supersedes its source event', async () => {
    const { rawEvents, documentChunks, websites, websitePages } = await import('@timeline/db');
    const websiteId = randomUUID();
    await db.insert(websites).values({
      id: websiteId,
      teamId: TEAM_ID,
      url: 'https://example.com/',
      hostname: 'example.com',
      subject: 'own_team',
      createdBy: USER_A,
    });
    async function capture(name: string) {
      const eventId = randomUUID();
      const documentId = randomUUID();
      const versionId = randomUUID();
      const chunkId = randomUUID();
      await db.insert(rawEvents).values({
        id: eventId,
        teamId: TEAM_ID,
        authorUserId: USER_A,
        source: 'web',
        visibility: 'team',
        contentText: name,
        sourceMetadata: { websiteId, pageUrl: 'https://example.com/' },
      });
      await db.insert(documents).values({
        id: documentId,
        teamId: TEAM_ID,
        fileKind: 'captured',
        name,
        ownerUserId: USER_A,
        visibility: 'team',
        sourceRawEventId: eventId,
      });
      await db.insert(documentVersions).values({
        id: versionId,
        teamId: TEAM_ID,
        documentId,
        version: 1,
        objectKey: name,
        sourceEventId: eventId,
        processingStatus: 'embedded',
      });
      await db.insert(documentChunks).values({
        id: chunkId,
        teamId: TEAM_ID,
        documentId,
        documentVersionId: versionId,
        chunkIndex: 0,
        text: name,
        tokenCount: 3,
      });
      await db
        .update(documents)
        .set({ currentVersionId: versionId })
        .where(eq(documents.id, documentId));
      return { documentId, eventId, versionId, chunkId, name };
    }
    const old = await capture('Saved website research');
    const stale = await capture('Old managed capture');
    const current = await capture('Current managed capture');
    await withTeam(db, TEAM_ID, USER_A).documents.promoteCapturedFile({ id: old.documentId });
    await db.insert(websitePages).values({
      teamId: TEAM_ID,
      websiteId,
      url: 'https://example.com/',
      documentId: current.documentId,
      currentEventId: current.eventId,
      currentVersionId: current.versionId,
      contentHash: 'current',
    });
    // Promotion reindexes the same version as a drive document; no upload replaces its provenance.
    const hits = [stale, old, current].map(
      (row, index) =>
        ({
          id: row.chunkId,
          score: 1 - index / 10,
          payload: {
            team_id: TEAM_ID,
            source_kind: 'doc_chunk',
            file_kind: row === old ? 'document' : 'captured',
            document_id: row.documentId,
            document_chunk_id: row.chunkId,
            event_id: row.eventId,
          },
        }) as SearchHit,
    );
    const seen: SearchOpts[] = [];
    const scope = withTeam(db, TEAM_ID, USER_A, {
      embed: () => Promise.resolve({ vector: [1], model: 'test-embedding-model' }),
      qdrantSearch: (_teamId, _userId, _vector, opts) => {
        seen.push(opts);
        return Promise.resolve(
          hits
            .filter((hit) => {
              if (opts.documentId && hit.payload.document_id !== opts.documentId) return false;
              if (
                opts.fileKinds?.length &&
                (!hit.payload.file_kind || !opts.fileKinds.includes(hit.payload.file_kind))
              )
                return false;
              return (
                hit.payload.file_kind === 'document' ||
                !opts.obsoleteWebsiteEventIds?.includes(hit.payload.event_id ?? '')
              );
            })
            .slice(0, opts.limit ?? 10),
        );
      },
    }).documents;
    for (const selection of [{}, { documentId: old.documentId }, { name: old.name }]) {
      const found = await scope.searchDocumentChunks({ query: 'research', ...selection, limit: 1 });
      expect(found.map((row) => row.documentId)).toEqual([old.documentId]);
      expect(found[0]?.sourceRawEventId).toBe(old.eventId);
      expect(found[0]?.documentVersionId).toBe(old.versionId);
      expect(seen.at(-1)?.obsoleteWebsiteEventIds).toBeUndefined();
    }
    const mixed = await scope.searchDocumentChunks({
      query: 'research',
      fileKinds: ['document', 'captured'],
      limit: 1,
    });
    expect(seen.at(-1)?.obsoleteWebsiteEventIds).toContain(old.eventId);
    expect(seen.at(-1)?.obsoleteWebsiteEventIds).toContain(stale.eventId);
    expect(seen.at(-1)?.obsoleteWebsiteEventIds).not.toContain(current.eventId);
    expect(mixed.map((row) => row.documentId)).toEqual([old.documentId]);
    const managed = await scope.searchDocumentChunks({
      query: 'research',
      fileKinds: ['captured'],
      limit: 1,
    });
    expect(managed.map((row) => row.documentId)).toEqual([current.documentId]);
    const historical = await scope.searchDocumentChunks({
      query: 'research',
      fileKinds: ['captured'],
      from: new Date('2000-01-01'),
      limit: 1,
    });
    expect(seen.at(-1)?.obsoleteWebsiteEventIds).toBeUndefined();
    expect(historical.map((row) => row.documentId)).toEqual([stale.documentId]);
    expect((await scope.getDocumentVersion(old.versionId))?.sourceEventId).toBe(old.eventId);
  });

  it('applies version date bounds in Qdrant before the semantic limit', async () => {
    const inRangeDoc = await pg.query<{ id: string }>(
      `INSERT INTO documents (team_id, file_kind, folder_id, name, owner_user_id, visibility, metadata)
       VALUES ($1, 'document', null, 'June launch notes', $2, 'team', '{}'::jsonb)
       RETURNING id`,
      [TEAM_ID, USER_A],
    );
    const inRangeVersion = await pg.query<{ id: string }>(
      `INSERT INTO document_versions (
         team_id, document_id, version, object_key, byte_size, content_type, uploaded_by_user_id, processing_status, created_at
       )
       VALUES ($1, $2, 1, 'team/docs/june.txt', 128, 'text/plain', $3, 'chunked', '2026-06-12T00:00:00.000Z')
       RETURNING id`,
      [TEAM_ID, inRangeDoc.rows[0]?.id, USER_A],
    );
    const inRangeChunk = await pg.query<{ id: string }>(
      `INSERT INTO document_chunks (team_id, document_id, document_version_id, chunk_index, representation_kind, text, token_count)
       VALUES ($1, $2, $3, 0, 'source_text', 'June launch plan', 3)
       RETURNING id`,
      [TEAM_ID, inRangeDoc.rows[0]?.id, inRangeVersion.rows[0]?.id],
    );
    await pg.query(`UPDATE documents SET current_version_id = $1 WHERE id = $2`, [
      inRangeVersion.rows[0]?.id,
      inRangeDoc.rows[0]?.id,
    ]);

    const inRangeHit = {
      id: 'in-range',
      score: 0.01,
      payload: {
        team_id: TEAM_ID,
        source_kind: 'doc_chunk',
        document_chunk_id: inRangeChunk.rows[0]?.id,
        occurred_at: '2026-06-12T00:00:00.000Z',
      },
    } as SearchHit;
    const distractors = Array.from({ length: 50 }, (_, index) => {
      return {
        id: `stale-${index}`,
        score: 1 - index / 100,
        payload: {
          team_id: TEAM_ID,
          source_kind: 'doc_chunk',
          document_chunk_id: randomUUID(),
          occurred_at: '2026-05-03T10:00:00.000Z',
        },
      } as SearchHit;
    });
    const ranked = [...distractors, inRangeHit];
    const seen: SearchOpts[] = [];
    const scope = withTeam(db, TEAM_ID, USER_A, {
      embed: ({ text }): Promise<EmbedResult> =>
        Promise.resolve({ vector: [text.length], model: 'test-embedding-model' }),
      qdrantSearch: (_teamId, _userId, _vector, opts) => {
        seen.push(opts);
        return Promise.resolve(
          ranked
            .filter((hit) => {
              const occurred = new Date(hit.payload.occurred_at);
              if (opts.from && occurred < opts.from) return false;
              if (opts.to && occurred >= opts.to) return false;
              return true;
            })
            .slice(0, opts.limit ?? 10),
        );
      },
    }).documents;

    const page = await scope.searchDocumentChunksPage({
      query: 'launch plan',
      from: new Date('2026-06-01T00:00:00.000Z'),
      to: new Date('2026-07-01T00:00:00.000Z'),
      limit: 10,
    });

    expect(seen.at(-1)?.from).toEqual(new Date('2026-06-01T00:00:00.000Z'));
    expect(seen.at(-1)?.to).toEqual(new Date('2026-07-01T00:00:00.000Z'));
    expect(page.items.map((item) => item.documentName)).toEqual(['June launch notes']);
  });

  it('restricts semantic chunk search to named and root-folder documents before the limit', async () => {
    const folder = await withTeam(db, TEAM_ID, USER_A).documents.createFolder({
      name: 'Specs',
      parentFolderId: null,
    });
    const folderDoc = await pg.query<{ id: string }>(
      `INSERT INTO documents (team_id, file_kind, folder_id, name, owner_user_id, visibility, metadata)
       VALUES ($1, 'document', $2, 'Alpha spec.pdf', $3, 'team', '{}'::jsonb)
       RETURNING id`,
      [TEAM_ID, folder.id, USER_A],
    );
    const rootDoc = await pg.query<{ id: string }>(
      `INSERT INTO documents (team_id, file_kind, folder_id, name, owner_user_id, visibility, metadata)
       VALUES ($1, 'document', null, 'Beta notes.pdf', $2, 'team', '{}'::jsonb)
       RETURNING id`,
      [TEAM_ID, USER_A],
    );
    const seen: SearchOpts[] = [];
    const scope = withTeam(db, TEAM_ID, USER_A, {
      embed: ({ text }): Promise<EmbedResult> =>
        Promise.resolve({ vector: [text.length], model: 'test-embedding-model' }),
      qdrantSearch: (_teamId, _userId, _vector, opts) => {
        seen.push(opts);
        return Promise.resolve([]);
      },
    }).documents;

    await scope.searchDocumentChunks({ query: 'runway', name: 'Beta notes' });
    expect(seen.at(-1)).toMatchObject({ documentId: rootDoc.rows[0]?.id });

    seen.length = 0;
    await scope.searchDocumentChunks({ query: 'runway', rootFolder: true });
    expect(seen.at(-1)).toMatchObject({ rootFolder: true });
    expect(seen.at(-1)?.folderIds).toBeUndefined();

    seen.length = 0;
    await scope.searchDocumentChunks({
      query: 'runway',
      name: 'Alpha spec',
      folderIds: [folder.id],
    });
    expect(seen.at(-1)).toMatchObject({ documentId: folderDoc.rows[0]?.id });

    seen.length = 0;
    const empty = await scope.searchDocumentChunks({ query: 'runway', name: 'Missing title' });
    expect(empty).toEqual([]);
    expect(seen).toEqual([]);
  });

  it('includes every name-matching document in semantic search, not only the 100 newest', async () => {
    const docs = Array.from({ length: 101 }, (_, index) => ({
      id: randomUUID(),
      name: `Stale notes ${String(index).padStart(3, '0')}.pdf`,
      updatedAt:
        index === 0
          ? '2020-01-01T00:00:00.000Z'
          : new Date(Date.UTC(2026, 5, 1) + index * 1000).toISOString(),
    }));
    const values = docs
      .map(
        (doc) =>
          `('${doc.id}', '${TEAM_ID}', 'document', null, '${doc.name}', '${USER_A}', 'team', '{}'::jsonb, '${doc.updatedAt}')`,
      )
      .join(',\n');
    await pg.exec(`
      INSERT INTO documents (id, team_id, file_kind, folder_id, name, owner_user_id, visibility, metadata, updated_at)
      VALUES
        ${values};
    `);
    const oldestId = docs[0]?.id;
    const seen: SearchOpts[] = [];
    const scope = withTeam(db, TEAM_ID, USER_A, {
      embed: ({ text }): Promise<EmbedResult> =>
        Promise.resolve({ vector: [text.length], model: 'test-embedding-model' }),
      qdrantSearch: (_teamId, _userId, _vector, opts) => {
        seen.push(opts);
        return Promise.resolve([]);
      },
    }).documents;

    const empty = await scope.searchDocumentChunks({ query: 'notes', name: 'Stale notes' });
    const requested = new Set(
      seen.flatMap((opts) => [
        ...(opts.documentId ? [opts.documentId] : []),
        ...(opts.documentIds ?? []),
      ]),
    );

    expect(empty).toEqual([]);
    expect(requested.size).toBe(101);
    expect(requested.has(oldestId ?? '')).toBe(true);
    expect(seen.length).toBeGreaterThan(1);
  });

  it('promotes an existing captured file without losing source provenance', async () => {
    const sourceEvent = await pg.query<{ id: string }>(
      `INSERT INTO raw_events (team_id, author_user_id, source, content_text, visibility, source_metadata)
       VALUES ($1, $2, 'slack', 'Slack file attachment', 'team', '{}'::jsonb)
       RETURNING id`,
      [TEAM_ID, USER_A],
    );
    const captured = await pg.query<{ id: string }>(
      `INSERT INTO documents (team_id, file_kind, folder_id, name, owner_user_id, visibility, source_raw_event_id, metadata)
       VALUES ($1, 'captured', null, 'F123.pdf', $2, 'team', $3, '{}'::jsonb)
       RETURNING id`,
      [TEAM_ID, USER_A, sourceEvent.rows[0]?.id],
    );

    const scope = withTeam(db, TEAM_ID, USER_A).documents;
    const result = await scope.promoteCapturedFile({
      id: captured.rows[0]?.id ?? '',
      name: 'Runbook.pdf',
      folderId: null,
      visibility: 'team',
    });
    const promoted = result.document;

    expect(promoted.fileKind).toBe('document');
    expect(promoted.name).toBe('Runbook.pdf');
    expect(promoted.sourceRawEventId).toBe(sourceEvent.rows[0]?.id);
    expect(promoted.promotedAt).toBeInstanceOf(Date);
    expect(promoted.promotedByUserId).toBe(USER_A);
    expect((await scope.listCapturedFilesPage({ limit: 10 })).items).toHaveLength(0);
    expect((await scope.listDocuments({ folderId: null })).map((d) => d.id)).toContain(promoted.id);
  });

  it('resets deferred current versions when captured files are promoted', async () => {
    const sourceEvent = await pg.query<{ id: string }>(
      `INSERT INTO raw_events (team_id, author_user_id, source, content_text, visibility, source_metadata)
       VALUES ($1, $2, 'telegram', 'Large captured PDF', 'team', '{}'::jsonb)
       RETURNING id`,
      [TEAM_ID, USER_A],
    );
    const captured = await pg.query<{ id: string }>(
      `INSERT INTO documents (team_id, file_kind, folder_id, name, owner_user_id, visibility, source_raw_event_id, metadata)
       VALUES ($1, 'captured', null, 'large.pdf', $2, 'team', $3, '{}'::jsonb)
       RETURNING id`,
      [TEAM_ID, USER_A, sourceEvent.rows[0]?.id],
    );
    const version = await pg.query<{ id: string }>(
      `INSERT INTO document_versions (
         team_id,
         document_id,
         version,
         object_key,
         byte_size,
         content_type,
         uploaded_by_user_id,
         source_event_id,
         processing_status,
         processing_error,
         extraction_model_version
       )
       VALUES (
         $1,
         $2,
         1,
         'team/captured/v1/large.pdf',
         52428800,
         'application/pdf',
         $3,
         $4,
         'deferred',
         'deep extraction deferred by captured-file budget',
         'document-extract-v1'
       )
       RETURNING id`,
      [TEAM_ID, captured.rows[0]?.id, USER_A, sourceEvent.rows[0]?.id],
    );
    await pg.query(`UPDATE documents SET current_version_id = $1 WHERE id = $2`, [
      version.rows[0]?.id,
      captured.rows[0]?.id,
    ]);

    const scope = withTeam(db, TEAM_ID, USER_A).documents;
    const result = await scope.promoteCapturedFile({
      id: captured.rows[0]?.id ?? '',
      name: 'Large Runbook.pdf',
      folderId: null,
      visibility: 'team',
    });

    expect(result.reprocessVersionId).toBe(version.rows[0]?.id);
    const rows = await pg.query<{
      processing_status: string;
      processing_error: string | null;
      extraction_model_version: string | null;
    }>(
      `SELECT processing_status, processing_error, extraction_model_version
       FROM document_versions
       WHERE id = $1`,
      [version.rows[0]?.id],
    );
    expect(rows.rows[0]).toEqual({
      processing_status: 'pending',
      processing_error: null,
      extraction_model_version: null,
    });
  });

  it('resets already embedded current versions when captured files are promoted', async () => {
    const sourceEvent = await pg.query<{ id: string }>(
      `INSERT INTO raw_events (team_id, author_user_id, source, content_text, visibility, source_metadata)
       VALUES ($1, $2, 'telegram', 'Processed captured PDF', 'team', '{}'::jsonb)
       RETURNING id`,
      [TEAM_ID, USER_A],
    );
    const captured = await pg.query<{ id: string }>(
      `INSERT INTO documents (team_id, file_kind, folder_id, name, owner_user_id, visibility, source_raw_event_id, metadata)
       VALUES ($1, 'captured', null, 'processed.pdf', $2, 'team', $3, '{}'::jsonb)
       RETURNING id`,
      [TEAM_ID, USER_A, sourceEvent.rows[0]?.id],
    );
    const version = await pg.query<{ id: string }>(
      `INSERT INTO document_versions (
         team_id,
         document_id,
         version,
         object_key,
         byte_size,
         content_type,
         uploaded_by_user_id,
         source_event_id,
         processing_status,
         embedding_model_version
       )
       VALUES ($1, $2, 1, 'team/captured/v1/processed.pdf', 2048, 'application/pdf', $3, $4, 'embedded', 'text-embedding-3-small')
       RETURNING id`,
      [TEAM_ID, captured.rows[0]?.id, USER_A, sourceEvent.rows[0]?.id],
    );
    await pg.query(`UPDATE documents SET current_version_id = $1 WHERE id = $2`, [
      version.rows[0]?.id,
      captured.rows[0]?.id,
    ]);

    const scope = withTeam(db, TEAM_ID, USER_A).documents;
    const result = await scope.promoteCapturedFile({
      id: captured.rows[0]?.id ?? '',
      name: 'Processed Runbook.pdf',
      folderId: null,
      visibility: 'team',
    });

    expect(result.reprocessVersionId).toBe(version.rows[0]?.id);
    const rows = await pg.query<{
      processing_status: string;
      processing_error: string | null;
      extraction_model_version: string | null;
    }>(
      `SELECT processing_status, processing_error, extraction_model_version
       FROM document_versions
       WHERE id = $1`,
      [version.rows[0]?.id],
    );
    expect(rows.rows[0]).toEqual({
      processing_status: 'pending',
      processing_error: null,
      extraction_model_version: null,
    });
  });

  it('resets failed current versions when captured files are promoted', async () => {
    const sourceEvent = await pg.query<{ id: string }>(
      `INSERT INTO raw_events (team_id, author_user_id, source, content_text, visibility, source_metadata)
       VALUES ($1, $2, 'telegram', 'Failed captured PDF', 'team', '{}'::jsonb)
       RETURNING id`,
      [TEAM_ID, USER_A],
    );
    const captured = await pg.query<{ id: string }>(
      `INSERT INTO documents (team_id, file_kind, folder_id, name, owner_user_id, visibility, source_raw_event_id, metadata)
       VALUES ($1, 'captured', null, 'failed.pdf', $2, 'team', $3, '{}'::jsonb)
       RETURNING id`,
      [TEAM_ID, USER_A, sourceEvent.rows[0]?.id],
    );
    const version = await pg.query<{ id: string }>(
      `INSERT INTO document_versions (
         team_id,
         document_id,
         version,
         object_key,
         byte_size,
         content_type,
         uploaded_by_user_id,
         source_event_id,
         processing_status,
         processing_error,
         extraction_model_version
       )
       VALUES ($1, $2, 1, 'team/captured/v1/failed.pdf', 2048, 'application/pdf', $3, $4, 'failed', 'vision timeout', 'document-extract-v1')
       RETURNING id`,
      [TEAM_ID, captured.rows[0]?.id, USER_A, sourceEvent.rows[0]?.id],
    );
    await pg.query(`UPDATE documents SET current_version_id = $1 WHERE id = $2`, [
      version.rows[0]?.id,
      captured.rows[0]?.id,
    ]);

    const scope = withTeam(db, TEAM_ID, USER_A).documents;
    const result = await scope.promoteCapturedFile({
      id: captured.rows[0]?.id ?? '',
      name: 'Failed Runbook.pdf',
      folderId: null,
      visibility: 'team',
    });

    expect(result.reprocessVersionId).toBe(version.rows[0]?.id);
    const rows = await pg.query<{
      processing_status: string;
      processing_error: string | null;
      extraction_model_version: string | null;
    }>(
      `SELECT processing_status, processing_error, extraction_model_version
       FROM document_versions
       WHERE id = $1`,
      [version.rows[0]?.id],
    );
    expect(rows.rows[0]).toEqual({
      processing_status: 'pending',
      processing_error: null,
      extraction_model_version: null,
    });
  });

  it('listDocumentsWithProvenancePage does not leak hidden raw-event provenance', async () => {
    const A = withTeam(db, TEAM_ID, USER_A).documents;
    const created = await A.createDocument({
      name: 'telegram-image.png',
      folderId: null,
      filename: 'telegram-image.png',
      contentType: 'image/png',
      visibility: 'team',
    });
    const finalized = await A.finalizeDocumentVersion({
      versionId: created.version.id,
      byteSize: 2048,
      contentType: 'image/png',
    });
    await pg.query(
      `UPDATE raw_events
       SET visibility = 'private',
           visibility_owner_user_id = $1,
           author_user_id = $1,
           content_text = 'Hidden Telegram upload',
           source_metadata = jsonb_build_object(
             'source', 'telegram',
             'parent_raw_event_id', 'cccccccc-cccc-cccc-cccc-cccccccccccc'
           )
       WHERE id = $2`,
      [USER_A, finalized.eventId],
    );

    const B = withTeam(db, TEAM_ID, USER_B).documents;
    const page = await B.listDocumentsWithProvenancePage({ folderId: null });
    const visibleDocument = page.items.find((document) => document.id === created.document.id);

    expect(visibleDocument).toBeTruthy();
    expect(visibleDocument?.currentVersion?.sourceEventId).toBeNull();
    expect(visibleDocument?.provenance.sourceEventId).toBeNull();
    expect(visibleDocument?.provenance.parentEventId).toBeNull();
    expect(visibleDocument?.provenance.summary).toBeNull();
    expect(visibleDocument?.provenance.metadata).not.toHaveProperty('parent_raw_event_id');
  });

  it('listDocumentsWithProvenancePage ignores deleted parent timeline events', async () => {
    const parent = await pg.query<{ id: string }>(
      `INSERT INTO raw_events (
         team_id,
         author_user_id,
         source,
         content_text,
         visibility,
         source_metadata
       )
       VALUES (
         $1,
         $2,
         'telegram',
         'Deleted parent message',
         'team',
         jsonb_build_object('deleted', 'true')
       )
      RETURNING id`,
      [TEAM_ID, USER_A],
    );
    const parentId = parent.rows[0]?.id;
    if (!parentId) throw new Error('deleted_parent_insert_failed');
    const A = withTeam(db, TEAM_ID, USER_A).documents;
    const created = await A.createDocument({
      name: 'telegram-parent.png',
      folderId: null,
      filename: 'telegram-parent.png',
      contentType: 'image/png',
      visibility: 'team',
      metadata: {
        source: 'telegram',
        parent_raw_event_id: parentId,
      },
    });
    await A.finalizeDocumentVersion({
      versionId: created.version.id,
      byteSize: 2048,
      contentType: 'image/png',
    });

    const page = await A.listDocumentsWithProvenancePage({ folderId: null });
    const visibleDocument = page.items.find((document) => document.id === created.document.id);

    expect(visibleDocument).toBeTruthy();
    expect(visibleDocument?.provenance.parentEventId).toBeNull();
    expect(visibleDocument?.provenance.metadata).not.toHaveProperty('parent_raw_event_id');
  });

  it('listDocumentsWithProvenancePage can target one document outside the first page', async () => {
    await pg.exec(`
      INSERT INTO team_billing_accounts (team_id, plan_id, billing_state, spend_cap_cents, shadow_billing)
      VALUES ('${TEAM_ID}', 'team', 'team_active', 2500, true);
    `);
    const A = withTeam(db, TEAM_ID, USER_A).documents;
    const target = await A.createDocument({
      name: 'older-target.pdf',
      folderId: null,
      filename: 'older-target.pdf',
      contentType: 'application/pdf',
      visibility: 'team',
    });
    await pg.query(`UPDATE documents SET updated_at = '2026-01-01T00:00:00Z' WHERE id = $1`, [
      target.document.id,
    ]);
    for (let i = 0; i < 105; i++) {
      await A.createDocument({
        name: `newer-${String(i)}.pdf`,
        folderId: null,
        filename: `newer-${String(i)}.pdf`,
        contentType: 'application/pdf',
        visibility: 'team',
      });
    }

    const firstPage = await A.listDocumentsWithProvenancePage({ folderId: null, limit: 100 });
    expect(firstPage.items.find((document) => document.id === target.document.id)).toBeUndefined();

    const targeted = await A.listDocumentsWithProvenancePage({
      documentId: target.document.id,
      fileKind: 'document',
      limit: 1,
    });
    expect(targeted.items).toHaveLength(1);
    expect(targeted.items[0]?.id).toBe(target.document.id);
  });

  it('refuses the next document after the Free cap', async () => {
    await pg.exec(`
      INSERT INTO documents (team_id, name)
      SELECT '${TEAM_ID}', 'cap-' || g FROM generate_series(1, ${CAPACITY_BY_PLAN.free.documents}) AS g;
    `);
    const scope = withTeam(db, TEAM_ID, USER_A).documents;
    await expect(
      scope.createDocument({
        name: 'one-too-many.pdf',
        folderId: null,
        filename: 'one-too-many.pdf',
        contentType: 'application/pdf',
      }),
    ).rejects.toBeInstanceOf(BillingAdmissionError);
  });

  it('serializes document capacity so a concurrent create above the Free cap cannot both succeed', async () => {
    await pg.exec(`
      INSERT INTO documents (team_id, name)
      SELECT '${TEAM_ID}', 'cap-' || g FROM generate_series(1, ${(CAPACITY_BY_PLAN.free.documents ?? 0) - 1}) AS g;
    `);
    const scope = withTeam(db, TEAM_ID, USER_A).documents;
    const results = await Promise.allSettled([
      scope.createDocument({
        name: 'hundred.pdf',
        folderId: null,
        filename: 'hundred.pdf',
        contentType: 'application/pdf',
      }),
      scope.createDocument({
        name: 'hundred-one.pdf',
        folderId: null,
        filename: 'hundred-one.pdf',
        contentType: 'application/pdf',
      }),
    ]);
    const succeeded = results.filter((row) => row.status === 'fulfilled');
    const failed = results.filter((row) => row.status === 'rejected');
    expect(succeeded).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect(failed[0]?.status === 'rejected' ? failed[0].reason : undefined).toBeInstanceOf(
      BillingAdmissionError,
    );
  });

  it('does not stamp byte_size when storage-cap finalization rejects an upload', async () => {
    const scope = withTeam(db, TEAM_ID, USER_A).documents;
    const original = await scope.createDocument({
      name: 'full.bin',
      folderId: null,
      filename: 'full.bin',
      contentType: 'application/octet-stream',
    });
    await scope.finalizeDocumentVersion({
      versionId: original.version.id,
      byteSize: FREE_STORAGE_MIB * BYTES_PER_MIB,
      contentType: 'application/octet-stream',
    });
    const extra = await scope.createDocument({
      name: 'extra.bin',
      folderId: null,
      filename: 'extra.bin',
      contentType: 'application/octet-stream',
    });
    await expect(
      scope.finalizeDocumentVersion({
        versionId: extra.version.id,
        byteSize: 1,
        contentType: 'application/octet-stream',
      }),
    ).rejects.toBeInstanceOf(BillingAdmissionError);
    const [version] = await db
      .select()
      .from(documentVersions)
      .where(eq(documentVersions.id, extra.version.id));
    expect(version?.byteSize).toBeNull();
    expect(s3Fakes.deleteObject).toHaveBeenCalledWith(
      expect.anything(),
      'timeline-documents',
      extra.version.objectKey,
    );
  });

  it('specific_users visibility honors the visibility_user_ids array', async () => {
    const A = withTeam(db, TEAM_ID, USER_A).documents;
    const created = await A.createDocument({
      name: 'targeted.txt',
      folderId: null,
      filename: 'targeted.txt',
      contentType: 'text/plain',
      visibility: 'specific_users',
      visibilityUserIds: [USER_B],
    });
    // B is in the allowlist.
    const B = withTeam(db, TEAM_ID, USER_B).documents;
    expect(await B.getDocument(created.document.id)).not.toBeNull();
    // Add a third user NOT in the allowlist — they shouldn't see it.
    const USER_C = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
    await pg.exec(`INSERT INTO users (id, email) VALUES ('${USER_C}', 'c@test.local');`);
    await pg.exec(
      `INSERT INTO team_members (team_id, user_id, role) VALUES ('${TEAM_ID}', '${USER_C}', 'member');`,
    );
    const C = withTeam(db, TEAM_ID, USER_C).documents;
    expect(await C.getDocument(created.document.id)).toBeNull();
  });

  it('rejects specific_users documents and folders without an allowlist', async () => {
    const scope = withTeam(db, TEAM_ID, USER_A).documents;
    await expect(
      scope.createDocument({
        name: 'empty-allowlist.txt',
        folderId: null,
        filename: 'empty-allowlist.txt',
        contentType: 'text/plain',
        visibility: 'specific_users',
        visibilityUserIds: [],
      }),
    ).rejects.toThrow('specific_users visibility requires at least one user');
    await expect(
      scope.createFolder({
        name: 'empty allowlist',
        visibility: 'specific_users',
        visibilityUserIds: [],
      }),
    ).rejects.toThrow('specific_users visibility requires at least one user');
  });
});

describe('document scope — folder constraints', () => {
  it('refuses to move a folder into its own subtree (cycle prevention)', async () => {
    const scope = withTeam(db, TEAM_ID, USER_A).documents;
    const parent = await scope.createFolder({ name: 'parent' });
    const child = await scope.createFolder({ name: 'child', parentFolderId: parent.id });
    await expect(scope.moveFolder({ id: parent.id, parentFolderId: child.id })).rejects.toThrow(
      /subtree/,
    );
  });

  it('rejects duplicate folder names within the same parent (COALESCE-null-root unique)', async () => {
    const scope = withTeam(db, TEAM_ID, USER_A).documents;
    await scope.createFolder({ name: 'Contracts' });
    await expect(scope.createFolder({ name: 'Contracts' })).rejects.toThrow();
  });

  it('allows the same folder name in different parents', async () => {
    const scope = withTeam(db, TEAM_ID, USER_A).documents;
    const a = await scope.createFolder({ name: 'A' });
    const b = await scope.createFolder({ name: 'B' });
    // "Reports" in folder A and "Reports" in folder B both succeed.
    await scope.createFolder({ name: 'Reports', parentFolderId: a.id });
    await expect(
      scope.createFolder({ name: 'Reports', parentFolderId: b.id }),
    ).resolves.toBeTruthy();
  });
});

describe('document scope — soft delete + audit trail', () => {
  it('soft-deleted documents disappear from listDocuments but the audit row stays', async () => {
    const scope = withTeam(db, TEAM_ID, USER_A).documents;
    const created = await scope.createDocument({
      name: 'oops.txt',
      folderId: null,
      filename: 'oops.txt',
      contentType: 'text/plain',
    });
    await scope.finalizeDocumentVersion({
      versionId: created.version.id,
      byteSize: 10,
      contentType: 'text/plain',
    });
    await scope.softDeleteDocument(created.document.id);
    const remaining = await scope.listDocuments({ folderId: null });
    expect(remaining.map((d) => d.id)).not.toContain(created.document.id);
    // Audit: 1 upload event + 1 delete event in raw_events.
    const events = await pg.query<{ action: string }>(
      `SELECT source_metadata->>'action' AS action FROM raw_events WHERE source = 'document' ORDER BY occurred_at`,
    );
    expect(events.rows.map((r) => r.action)).toEqual(['upload', 'delete']);
  });

  it('restoreDocument brings the doc back into listDocuments', async () => {
    const scope = withTeam(db, TEAM_ID, USER_A).documents;
    const created = await scope.createDocument({
      name: 'restoreme.txt',
      folderId: null,
      filename: 'restoreme.txt',
      contentType: 'text/plain',
    });
    await scope.softDeleteDocument(created.document.id);
    await scope.restoreDocument(created.document.id);
    const remaining = await scope.listDocuments({ folderId: null });
    expect(remaining.map((d) => d.id)).toContain(created.document.id);
    const [row] = await db.select().from(documents).where(eq(documents.id, created.document.id));
    expect(row?.deletedAt).toBeNull();
    const metadata: Record<string, unknown> =
      row?.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
        ? (row.metadata as Record<string, unknown>)
        : {};
    const intervals = metadata.absence_intervals;
    expect(Array.isArray(intervals)).toBe(true);
    if (!Array.isArray(intervals)) return;
    expect(intervals).toHaveLength(1);
    const interval = intervals[0] as { startedAt?: string; endedAt?: string };
    expect(Date.parse(interval.startedAt ?? '')).toBeLessThan(Date.parse(interval.endedAt ?? ''));
  });

  it('refuses restore when the restored bytes would exceed Free storage', async () => {
    const full = FREE_STORAGE_MIB * BYTES_PER_MIB;
    const scope = withTeam(db, TEAM_ID, USER_A).documents;
    const original = await scope.createDocument({
      name: 'full.bin',
      folderId: null,
      filename: 'full.bin',
      contentType: 'application/octet-stream',
    });
    await scope.finalizeDocumentVersion({
      versionId: original.version.id,
      byteSize: full,
      contentType: 'application/octet-stream',
    });
    await scope.softDeleteDocument(original.document.id);
    const replacement = await scope.createDocument({
      name: 'new.bin',
      folderId: null,
      filename: 'new.bin',
      contentType: 'application/octet-stream',
    });
    await scope.finalizeDocumentVersion({
      versionId: replacement.version.id,
      byteSize: 1,
      contentType: 'application/octet-stream',
    });
    await expect(scope.restoreDocument(original.document.id)).rejects.toBeInstanceOf(
      BillingAdmissionError,
    );
    const remaining = await scope.listDocuments({ folderId: null });
    expect(remaining.map((d) => d.id)).toContain(replacement.document.id);
    expect(remaining.map((d) => d.id)).not.toContain(original.document.id);
  });

  it('refuses restore when restored chunks would exceed Free indexed-chunk capacity', async () => {
    const scope = withTeam(db, TEAM_ID, USER_A).documents;
    const live = await scope.createDocument({
      name: 'live.txt',
      folderId: null,
      filename: 'live.txt',
      contentType: 'text/plain',
    });
    const deleted = await scope.createDocument({
      name: 'gone.txt',
      folderId: null,
      filename: 'gone.txt',
      contentType: 'text/plain',
    });
    await pg.exec(`
      INSERT INTO document_chunks (team_id, document_id, document_version_id, chunk_index, representation_kind, text, token_count)
      SELECT '${TEAM_ID}', '${live.document.id}', '${live.version.id}', g, 'source_text', 'chunk', 1
      FROM generate_series(1, ${CAPACITY_BY_PLAN.free.indexedChunks}) AS g;
      INSERT INTO document_chunks (team_id, document_id, document_version_id, chunk_index, representation_kind, text, token_count)
      VALUES (
        '${TEAM_ID}',
        '${deleted.document.id}',
        '${deleted.version.id}',
        0,
        'source_text',
        'gone chunk',
        1
      );
    `);
    await scope.softDeleteDocument(deleted.document.id);
    await expect(scope.restoreDocument(deleted.document.id)).rejects.toBeInstanceOf(
      BillingAdmissionError,
    );
  });

  it('soft-deleted folders are NOT reachable via getFolder (bugbot #3298903330)', async () => {
    // Same contract as documents: a direct-by-id lookup of a soft-
    // deleted folder must return null so the detail page, breadcrumbs,
    // and ancestry helper all hide it. restoreFolder bypasses
    // getFolderRaw so undelete still finds the row.
    const scope = withTeam(db, TEAM_ID, USER_A).documents;
    const folder = await scope.createFolder({ name: 'Drafts' });
    expect(await scope.getFolder(folder.id)).not.toBeNull();
    await scope.softDeleteFolder(folder.id);
    expect(await scope.getFolder(folder.id)).toBeNull();
    // folderPath + folderAncestry must also hide the deleted ancestor.
    expect(await scope.folderPath(folder.id)).toBe('/');
    expect(await scope.folderAncestry(folder.id)).toEqual([]);
    await scope.restoreFolder(folder.id);
    expect(await scope.getFolder(folder.id)).not.toBeNull();
  });

  it('folderAncestry hides ancestors invisible to the caller (no name leak)', async () => {
    // Reachable scenario: user A creates a private "Secret" folder,
    // then a team-visible "Public" child inside it. User B can see
    // Public via listFolders (it filters by the folder's OWN
    // visibility, not its parent's). Pre-fix the breadcrumb walk
    // returned `[Secret, Public]` for user B because folderAncestry
    // didn't apply the visibility predicate at each step. The fix
    // adds folderVisibility to the per-row where-clause; the walk
    // stops at the invisible ancestor so the breadcrumb truncates.
    const A = withTeam(db, TEAM_ID, USER_A).documents;
    const secret = await A.createFolder({
      name: 'Secret',
      visibility: 'private',
    });
    const pub = await A.createFolder({
      name: 'Public',
      parentFolderId: secret.id,
      visibility: 'team',
    });
    // User A sees the full chain.
    expect(await A.folderAncestry(pub.id)).toEqual([
      { id: secret.id, name: 'Secret' },
      { id: pub.id, name: 'Public' },
    ]);
    // User B sees only the team-visible leaf; "Secret" is not exposed.
    const B = withTeam(db, TEAM_ID, USER_B).documents;
    expect(await B.folderAncestry(pub.id)).toEqual([{ id: pub.id, name: 'Public' }]);
    // folderPath inherits the same protection.
    expect(await B.folderPath(pub.id)).toBe('/Public');
  });

  it('folderAncestry returns ancestors shallowest-first (replaces page breadcrumb walker)', async () => {
    // Pins the contract the page's breadcrumb code relies on after the
    // duplicated walker was removed.
    const scope = withTeam(db, TEAM_ID, USER_A).documents;
    const a = await scope.createFolder({ name: 'A' });
    const b = await scope.createFolder({ name: 'B', parentFolderId: a.id });
    const c = await scope.createFolder({ name: 'C', parentFolderId: b.id });
    expect(await scope.folderAncestry(c.id)).toEqual([
      { id: a.id, name: 'A' },
      { id: b.id, name: 'B' },
      { id: c.id, name: 'C' },
    ]);
    expect(await scope.folderAncestry(null)).toEqual([]);
  });

  it('soft-deleted documents are NOT reachable via getDocument (bugbot #3298769085)', async () => {
    // Pre-fix, a direct-by-id lookup still returned the row, so the
    // detail page, the agent's get_document tool, and the download
    // action all leaked content of "deleted" docs. The fix filters
    // by isNull(deletedAt) in getDocumentRaw.
    const scope = withTeam(db, TEAM_ID, USER_A).documents;
    const created = await scope.createDocument({
      name: 'gone.txt',
      folderId: null,
      filename: 'gone.txt',
      contentType: 'text/plain',
    });
    // Before delete: getDocument finds it.
    expect(await scope.getDocument(created.document.id)).not.toBeNull();
    await scope.softDeleteDocument(created.document.id);
    // After delete: getDocument returns null even though the row
    // physically exists (soft delete preserves the audit trail).
    expect(await scope.getDocument(created.document.id)).toBeNull();
    // restoreDocument deliberately bypasses getDocumentRaw so it can
    // still find the soft-deleted row to undelete it.
    await scope.restoreDocument(created.document.id);
    expect(await scope.getDocument(created.document.id)).not.toBeNull();
  });
});

describe('document scope — transactional invariant', () => {
  it('renameDocument writes exactly one rename raw_event per call', async () => {
    const scope = withTeam(db, TEAM_ID, USER_A).documents;
    const created = await scope.createDocument({
      name: 'first.txt',
      folderId: null,
      filename: 'first.txt',
      contentType: 'text/plain',
    });
    await scope.renameDocument({ id: created.document.id, name: 'second.txt' });
    await scope.renameDocument({ id: created.document.id, name: 'third.txt' });
    const events = await pg.query<{ action: string; summary: string }>(
      `SELECT source_metadata->>'action' AS action, content_text AS summary FROM raw_events WHERE source = 'document' AND source_metadata->>'action' = 'rename' ORDER BY occurred_at`,
    );
    expect(events.rows).toHaveLength(2);
    expect(events.rows[0]?.summary).toContain('first.txt');
    expect(events.rows[0]?.summary).toContain('second.txt');
    expect(events.rows[1]?.summary).toContain('third.txt');
  });

  it('previous values and replay metadata are captured in the rename audit row', async () => {
    const scope = withTeam(db, TEAM_ID, USER_A).documents;
    const created = await scope.createDocument({
      name: 'before.txt',
      folderId: null,
      filename: 'before.txt',
      contentType: 'text/plain',
    });
    await scope.renameDocument({ id: created.document.id, name: 'after.txt' });
    const events = await pg.query<{
      id: string;
      previous: string | null;
      source_metadata: Record<string, unknown>;
    }>(
      `SELECT id, source_metadata->'previous'->>'name' AS previous, source_metadata FROM raw_events WHERE source_metadata->>'action' = 'rename'`,
    );
    const event = events.rows[0];
    expect(event).toBeDefined();
    if (!event) throw new Error('Expected rename raw event');
    expect(events.rows[0]?.previous).toBe('before.txt');
    const metadata = event.source_metadata;
    const sourcePayloadRef = metadata.source_payload_ref;
    const payloadDigest = metadata.payload_digest;
    expect(typeof sourcePayloadRef).toBe('string');
    expect(typeof payloadDigest).toBe('string');
    if (typeof sourcePayloadRef !== 'string') throw new Error('Expected source payload ref');
    if (typeof payloadDigest !== 'string') throw new Error('Expected payload digest');
    expect(sourcePayloadRef).toMatch(
      new RegExp(`^inline://timeline/document/${created.document.id}/rename/`),
    );
    expect(payloadDigest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(metadata).toMatchObject({
      source_snapshot_kind: 'document_lifecycle_event',
      source_snapshot_version: 'document-lifecycle-source-snapshot-2026-07',
      source_snapshot: {
        provider: 'document',
        action: 'rename',
        document_id: created.document.id,
        document_version_id: null,
        folder_id: null,
        visibility: 'team',
        visibility_user_ids: null,
        previous: { name: 'before.txt' },
      },
    });
    const snapshot = metadata.source_snapshot;
    expect(snapshot).toBeTruthy();
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
      throw new Error('Expected document lifecycle source snapshot');
    }
    const snapshotRecord = snapshot as Record<string, unknown>;
    expect(snapshotRecord.raw_event_id).toBe(event.id);
    expect(snapshotRecord.summary).toContain('Renamed before.txt');

    const evidence = await db
      .select()
      .from(reconciliationEvidence)
      .where(eq(reconciliationEvidence.rawEventId, event.id));
    expect(evidence).toHaveLength(1);
    expect(evidence[0]?.source).toBe('document');
    expect(evidence[0]?.provider).toBe('document');
    expect(evidence[0]?.sourcePayloadRef).toBe(sourcePayloadRef);
    expect(evidence[0]?.payloadDigest).toBe(payloadDigest);
    expect(evidence[0]?.replayState).toBe('full');
  });

  it('folder lifecycle changes write replayable evidence and folder anchors', async () => {
    const scope = withTeam(db, TEAM_ID, USER_A).documents;
    const parent = await scope.createFolder({ name: 'Parent', parentFolderId: null });
    const folder = await scope.createFolder({ name: 'Drafts', parentFolderId: parent.id });

    await scope.renameFolder({ id: folder.id, name: 'Customer drafts' });
    await scope.moveFolder({ id: folder.id, parentFolderId: null });
    await scope.softDeleteFolder(folder.id);
    await scope.restoreFolder(folder.id);

    const events = await pg.query<{
      id: string;
      action: string;
      source_metadata: Record<string, unknown>;
    }>(
      `SELECT id, source_metadata->>'action' AS action, source_metadata
	       FROM raw_events
	       WHERE source = 'document' AND source_metadata->>'folder_id' = $1
	       ORDER BY occurred_at, id`,
      [folder.id],
    );
    expect(events.rows.map((row) => row.action).sort()).toEqual([
      'delete',
      'move',
      'rename',
      'restore',
    ]);

    for (const event of events.rows) {
      const metadata = event.source_metadata;
      expect(metadata.document_id).toBeUndefined();
      expect(metadata.folder_id).toBe(folder.id);
      expect(metadata.source_payload_ref).toEqual(
        expect.stringMatching(
          new RegExp(`^inline://timeline/folder/${folder.id}/${event.action}/`),
        ),
      );
      expect(metadata.payload_digest).toEqual(expect.stringMatching(/^sha256:[0-9a-f]{64}$/));
      expect(metadata.source_snapshot_kind).toBe('document_lifecycle_event');
      expect(metadata.source_snapshot_version).toBe('document-lifecycle-source-snapshot-2026-07');
      expect(metadata.source_snapshot).toMatchObject({
        provider: 'document',
        action: event.action,
        raw_event_id: event.id,
        document_id: null,
        folder_id: folder.id,
        visibility: 'team',
      });
    }

    const evidence = await db
      .select()
      .from(reconciliationEvidence)
      .where(
        inArray(
          reconciliationEvidence.rawEventId,
          events.rows.map((row) => row.id),
        ),
      );
    expect(evidence).toHaveLength(4);
    const eventMetadataById = new Map(
      events.rows.map((event) => [event.id, event.source_metadata]),
    );
    for (const row of evidence) {
      const metadata = eventMetadataById.get(row.rawEventId);
      expect(metadata).toBeDefined();
      expect(row).toMatchObject({
        provider: 'document',
        externalObjectId: folder.id,
        sourcePayloadRef: metadata?.source_payload_ref,
        payloadDigest: metadata?.payload_digest,
        replayState: 'full',
      });
    }

    const anchors = await db
      .select()
      .from(reconciliationEvidenceAnchors)
      .where(
        inArray(
          reconciliationEvidenceAnchors.evidenceId,
          evidence.map((row) => row.id),
        ),
      );
    for (const row of evidence) {
      expect(anchors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            evidenceId: row.id,
            anchorType: 'document_folder',
            anchorValue: folder.id,
            strength: 'provider',
          }),
        ]),
      );
    }
  });
});
