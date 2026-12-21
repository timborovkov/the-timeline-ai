import { randomUUID } from 'node:crypto';

import type { PGlite } from '@electric-sql/pglite';
import {
  type Db,
  documentChunks,
  documents,
  documentVersions,
  rawEvents,
  teams,
} from '@timeline/db';
import { email, integrations, withTeam, type queue as queueNS } from '@timeline/shared';
import { VisionBudgetDeferredError } from '@timeline/shared/billing';
import { EXTRACTION_ATTEMPT_STALE_MS } from '@timeline/shared/documents';
import {
  createResettablePGliteTestDb,
  type ResettablePGliteTestDb,
} from '@timeline/shared/test/pglite';
import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterAll, beforeAll, beforeEach, describe, it } from 'bun:test';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';

import { DaytonaNotConfiguredError } from '#src/document-ingestion/types.js';
import {
  type DocumentExtractIO,
  type SandboxPdfExtractResult,
  completeSandboxPageImages,
  ANYDOC_SANDBOX_MODEL,
  finalizeDriveTransientExtractFailure,
  processDocumentExtractJob,
  shouldAcceptSandboxPdfText,
} from '#src/workers/documentExtract.js';

/**
 * Real-DB integration tests for the documentExtract worker handler.
 * Uses pglite for Postgres + injected fakes for S3 and the embed queue
 * so no Redis or RustFS connection is required.
 *
 * What these prove that mocks-only tests cannot:
 *   - Status transitions land in actual rows (pending → extracting →
 *     chunked, or → failed with an error message).
 *   - Chunks are inserted with monotonic indices and the
 *     (document_version_id, chunk_index) unique index works.
 *   - Re-running on an already-chunked version is a no-op (idempotency).
 *   - One embed job is enqueued per chunk, carrying the right
 *     documentChunkId + the document's source_event_id as rawEventId.
 *   - Soft-deleted documents are skipped without touching status.
 *   - Unsupported content-types stamp `processing_status='failed'` with
 *     a clear message and throw UnrecoverableError.
 *   - Private visibility documents still chunk; retrieval enforces the privacy
 *     filter with vector payload metadata.
 */

type AnyDb = Db;

const TEAM_ID = '11111111-1111-1111-1111-111111111111';
const USER_A = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
let testDb: ResettablePGliteTestDb;
let db: AnyDb;

async function seedTeam(pg: PGlite): Promise<void> {
  await pg.exec(
    `INSERT INTO teams (id, slug, name, inbound_sender_whitelist_enabled) VALUES ('${TEAM_ID}', 't', 'Test Team', false);`,
  );
  await pg.exec(`INSERT INTO users (id, email) VALUES ('${USER_A}', 'a@test.local');`);
  await pg.exec(
    `INSERT INTO team_members (team_id, user_id, role) VALUES ('${TEAM_ID}', '${USER_A}', 'owner');`,
  );
}

interface Harness {
  pg: PGlite;
  db: AnyDb;
  fetchBlob: ReturnType<typeof vi.fn>;
  enqueueEmbed: ReturnType<typeof vi.fn>;
  enqueueSuggestions: ReturnType<typeof vi.fn>;
  extractFromMedia: ReturnType<typeof vi.fn>;
  extractOffice: ReturnType<typeof vi.fn>;
  extractPdfSandbox: ReturnType<typeof vi.fn>;
  requireEnv: ReturnType<typeof vi.fn>;
  writeDriveTransientResult: ReturnType<typeof vi.fn>;
  readDriveTransientResult: ReturnType<typeof vi.fn>;
  resumeDriveFile: ReturnType<typeof vi.fn>;
  deleteBlob: ReturnType<typeof vi.fn>;
  io: DocumentExtractIO;
}

/** Default mock is sparse so existing PDF→vision cases stay stable. */
const DEFAULT_SANDBOX_PDF_SPARSE: SandboxPdfExtractResult = {
  text: '',
  method: 'render',
  pageCount: 1,
  sparse: true,
  pageImages: [Buffer.from('fake-png')],
};

function makeHarness(
  blobBody: string | Buffer,
  opts: {
    visionResponse?: string;
    officeResponse?: string;
    officeThrows?: Error;
    visionModel?: string;
    sandboxPdf?: SandboxPdfExtractResult | (() => SandboxPdfExtractResult);
    sandboxPdfThrows?: Error;
  } = {},
): Promise<Harness> {
  const pg = testDb.pg;
  // vi.fn signatures kept sync — eslint flags `async` without `await` as
  // useless. Wrap in Promise.resolve so the surface matches the interface
  // (which returns a Promise) without an empty async function.
  const body = typeof blobBody === 'string' ? Buffer.from(blobBody, 'utf-8') : blobBody;
  const fetchBlob = vi.fn(() => Promise.resolve({ body }));
  const enqueueSuggestions = vi.fn((_data: queueNS.SuggestionJobData) => Promise.resolve());
  const enqueueEmbed = vi.fn((_data: queueNS.EmbedJobData) => Promise.resolve(undefined));
  const extractFromMedia = vi.fn(
    (_input: { body: Buffer; mediaType: string; filename: string; pageImages?: Buffer[] }) =>
      Promise.resolve({
        text: opts.visionResponse ?? 'mock vision output',
        suggestedTitle: 'Suggested media title',
        model: opts.visionModel ?? 'openai/gpt-4o-mini',
      }),
  );
  const extractOffice = vi.fn((_body: Buffer, _formatHint: string) => {
    if (opts.officeThrows) {
      return Promise.reject(opts.officeThrows);
    }
    return Promise.resolve({
      text: opts.officeResponse ?? 'mock office content',
      model: 'daytona-anydoc@1+anydoc',
    });
  });
  const extractPdfSandbox = vi.fn((_body: Buffer) => {
    if (opts.sandboxPdfThrows) {
      return Promise.reject(opts.sandboxPdfThrows);
    }
    const result =
      typeof opts.sandboxPdf === 'function'
        ? opts.sandboxPdf()
        : (opts.sandboxPdf ?? DEFAULT_SANDBOX_PDF_SPARSE);
    return Promise.resolve(result);
  });
  const requireEnv = vi.fn(() => undefined);
  const writeDriveTransientResult = vi.fn((_key: string, _body: Buffer) => Promise.resolve());
  const readDriveTransientResult = vi.fn((_key: string) => Promise.resolve(null));
  const resumeDriveFile = vi.fn(
    (_input: { teamId: string; integrationId: string; fileId: string; extractId: string }) =>
      Promise.resolve(),
  );
  const deleteBlob = vi.fn((_key: string) => Promise.resolve());
  const io: DocumentExtractIO = {
    fetchBlob,
    enqueueEmbed,
    enqueueSuggestions,
    requireEnv,
    extractFromMedia,
    extractOffice,
    extractPdfSandbox,
    writeDriveTransientResult,
    readDriveTransientResult,
    resumeDriveFile,
    deleteBlob,
  };
  return Promise.resolve({
    pg,
    db,
    fetchBlob,
    enqueueEmbed,
    enqueueSuggestions,
    extractFromMedia,
    extractOffice,
    extractPdfSandbox,
    requireEnv,
    writeDriveTransientResult,
    readDriveTransientResult,
    resumeDriveFile,
    deleteBlob,
    io,
  });
}

/**
 * Helper: create a document via the scope, finalize the upload event,
 * and return the version row. Mirrors what the web finalize action
 * would do.
 */
async function createFinalisedDocument(
  db: AnyDb,
  opts: {
    name: string;
    contentType: string;
    visibility?: 'team' | 'private' | 'specific_users';
    /** Override the upload filename. Defaults to `opts.name` for back-compat
     *  with existing tests that pass an extension-bearing display name. */
    filename?: string;
  },
): Promise<{ documentId: string; versionId: string }> {
  const scope = withTeam(db, TEAM_ID, USER_A);
  const created = await scope.documents.createDocument({
    name: opts.name,
    folderId: null,
    filename: opts.filename ?? opts.name,
    contentType: opts.contentType,
    visibility: opts.visibility ?? 'team',
  });
  const finalised = await scope.documents.finalizeDocumentVersion({
    versionId: created.version.id,
    byteSize: 1024,
    contentType: opts.contentType,
  });
  return { documentId: created.document.id, versionId: finalised.version.id };
}

async function createFinalisedCapturedFile(
  pg: PGlite,
  opts: {
    name: string;
    contentType: string;
    byteSize?: number;
    visibility?: 'team' | 'private' | 'specific_users';
  },
): Promise<{ documentId: string; versionId: string; sourceEventId: string }> {
  const sourceEventId = randomUUID();
  const documentId = randomUUID();
  const versionId = randomUUID();
  const visibility = opts.visibility ?? 'team';
  await pg.query(
    `INSERT INTO raw_events (id, team_id, author_user_id, source, content_text, visibility, visibility_owner_user_id, source_metadata)
     VALUES ($1, $2, $3, 'telegram', 'Telegram attachment', $4, $3, '{}'::jsonb)`,
    [sourceEventId, TEAM_ID, USER_A, visibility],
  );
  await pg.query(
    `INSERT INTO documents (id, team_id, file_kind, folder_id, name, owner_user_id, visibility, source_raw_event_id, metadata)
     VALUES ($1, $2, 'captured', null, $3, $4, $5, $6, '{}'::jsonb)`,
    [documentId, TEAM_ID, opts.name, USER_A, visibility, sourceEventId],
  );
  await pg.query(
    `INSERT INTO document_versions (id, team_id, document_id, version, object_key, byte_size, content_type, uploaded_by_user_id, source_event_id, processing_status)
     VALUES ($1, $2, $3, 1, $4, $5, $6, $7, $8, 'pending')`,
    [
      versionId,
      TEAM_ID,
      documentId,
      `${TEAM_ID}/${documentId}/v1/${opts.name}`,
      opts.byteSize ?? 1024,
      opts.contentType,
      USER_A,
      sourceEventId,
    ],
  );
  await pg.query(`UPDATE documents SET current_version_id = $1 WHERE id = $2`, [
    versionId,
    documentId,
  ]);
  return { documentId, versionId, sourceEventId };
}

function inboundEmailPayload(messageId: string) {
  return {
    providerId: `resend-${messageId}`,
    sentAt: '2026-05-27T09:00:00Z',
    subject: 'Customer attachment',
    from: 'customer@example.net',
    fromName: 'Customer',
    fromAddress: { email: 'customer@example.net', name: 'Customer' },

    toAddresses: [{ email: 't@inbound.test', name: 'Test Team' }],

    ccAddresses: [],

    bccAddresses: [],

    text: 'Please review the attached implementation notes.',
    html: '',

    headers: [{ name: 'Message-ID', value: `<${messageId}@example.net>` }],
    attachments: [
      {
        name: 'implementation-notes.pdf',
        content: Buffer.from('%PDF-1.7 customer notes'),
        contentType: 'application/pdf',
        size: Buffer.byteLength('%PDF-1.7 customer notes'),
        contentId: '',
      },
    ],
  };
}

// `h` is assigned at the top of every `it`. We declare it as `Harness`
// (not `| undefined`) so individual tests don't need to narrow it on each
// access.
let h: Harness = undefined as unknown as Harness;

beforeAll(async () => {
  testDb = await createResettablePGliteTestDb(seedTeam);
  db = drizzle(testDb.pg) as unknown as AnyDb;
}, 240_000);

beforeEach(async () => {
  await testDb.reset();
});

afterAll(async () => {
  await testDb.close();
});

describe('processDocumentExtractJob — happy path', () => {
  it('chunks a text document, inserts chunks, enqueues one embed per chunk', async () => {
    h = await makeHarness('Hello world. This is a small text doc.');
    const { documentId, versionId } = await createFinalisedDocument(h.db, {
      name: 'notes.txt',
      contentType: 'text/plain',
    });
    const result = await processDocumentExtractJob(
      { db: h.db },
      { documentVersionId: versionId, teamId: TEAM_ID },
      h.io,
    );
    expect(result.chunkCount).toBeGreaterThanOrEqual(1);
    expect(h.enqueueSuggestions).toHaveBeenCalledWith({
      scope: 'document',
      teamId: TEAM_ID,
      documentVersionId: versionId,
    });
    // Status promoted to 'chunked'.
    const status = await h.pg.query<{ processing_status: string }>(
      `SELECT processing_status FROM document_versions WHERE id = $1`,
      [versionId],
    );
    expect(status.rows[0]?.processing_status).toBe('chunked');
    // Chunks landed with monotonic indices.
    const chunks = await h.pg.query<{ chunk_index: number }>(
      `SELECT chunk_index FROM document_chunks WHERE document_version_id = $1 ORDER BY chunk_index`,
      [versionId],
    );
    expect(chunks.rows.length).toBe(result.chunkCount);
    chunks.rows.forEach((r, i) => {
      expect(r.chunk_index).toBe(i);
    });
    // One embed job per chunk, each carrying the documentChunkId on the
    // doc_chunk variant of the discriminated EmbedJobData union.
    expect(h.enqueueEmbed).toHaveBeenCalledTimes(result.chunkCount ?? 0);
    const enqueued = h.enqueueEmbed.mock.calls.map((c) => c[0] as queueNS.EmbedJobData);
    for (const job of enqueued) {
      expect(job.teamId).toBe(TEAM_ID);
      // Narrow via the discriminator before reading per-variant fields.
      expect('scope' in job && job.scope === 'doc_chunk').toBe(true);
      if ('scope' in job && job.scope === 'doc_chunk') {
        expect(job.documentChunkId).toBeTruthy();
      }
    }
    // documentId loaded for cross-checking the upload event source id.
    expect(documentId).toBeTruthy();
  });

  it('threads targetCollection through every embed job', async () => {
    h = await makeHarness('content');
    const { versionId } = await createFinalisedDocument(h.db, {
      name: 'a.txt',
      contentType: 'text/plain',
    });
    await processDocumentExtractJob(
      { db: h.db },
      { documentVersionId: versionId, teamId: TEAM_ID, targetCollection: 'docs_v2' },
      h.io,
    );
    for (const call of h.enqueueEmbed.mock.calls) {
      expect((call[0] as queueNS.EmbedJobData).targetCollection).toBe('docs_v2');
    }
  });
});

describe('processDocumentExtractJob — summaries', () => {
  async function summaryRow(versionId: string) {
    const rows = await h.pg.query<{
      processing_status: string;
      summary: string | null;
      summary_model: string | null;
    }>(`SELECT processing_status, summary, summary_model FROM document_versions WHERE id = $1`, [
      versionId,
    ]);
    return rows.rows[0];
  }

  it('stores a model-written summary for an uploaded document', async () => {
    h = await makeHarness('Consulting agreement between Acme and Northwind for Q3 onboarding.');
    const summarizeDocument = vi.fn(
      (input: { name: string; chunks: readonly { text: string }[] }) =>
        Promise.resolve({
          summary: `Agreement covering ${String(input.chunks.length)} section of ${input.name}.`,
          model: 'test/summary-model',
        }),
    );
    const { versionId } = await createFinalisedDocument(h.db, {
      name: 'agreement.txt',
      contentType: 'text/plain',
    });
    await processDocumentExtractJob(
      { db: h.db },
      { documentVersionId: versionId, teamId: TEAM_ID },
      { ...h.io, summarizeDocument },
    );
    expect(summarizeDocument).toHaveBeenCalledTimes(1);
    expect(await summaryRow(versionId)).toEqual({
      processing_status: 'chunked',
      summary: 'Agreement covering 1 section of agreement.txt.',
      summary_model: 'test/summary-model',
    });
  });

  it('keeps the version searchable when the summary call fails', async () => {
    h = await makeHarness('Quarterly plan.');
    const summarizeDocument = vi.fn(() => Promise.reject(new Error('provider unavailable')));
    const { versionId } = await createFinalisedDocument(h.db, {
      name: 'plan.txt',
      contentType: 'text/plain',
    });
    const result = await processDocumentExtractJob(
      { db: h.db },
      { documentVersionId: versionId, teamId: TEAM_ID },
      { ...h.io, summarizeDocument },
    );
    expect(result.chunkCount).toBeGreaterThanOrEqual(1);
    expect(h.enqueueEmbed).toHaveBeenCalled();
    expect(h.enqueueSuggestions).toHaveBeenCalled();
    expect(await summaryRow(versionId)).toEqual({
      processing_status: 'chunked',
      summary: null,
      summary_model: null,
    });
  });

  it('does not summarize captured files', async () => {
    h = await makeHarness('Telegram attachment text.');
    const summarizeDocument = vi.fn(() =>
      Promise.resolve({ summary: 'Should not be stored.', model: 'test/summary-model' }),
    );
    const { versionId } = await createFinalisedCapturedFile(h.pg, {
      name: 'attachment.txt',
      contentType: 'text/plain',
    });
    await processDocumentExtractJob(
      { db: h.db },
      { documentVersionId: versionId, teamId: TEAM_ID },
      { ...h.io, summarizeDocument },
    );
    expect(summarizeDocument).not.toHaveBeenCalled();
    expect((await summaryRow(versionId))?.summary).toBeNull();
  });

  it('backfills a summary for a version chunked before summaries existed', async () => {
    h = await makeHarness('Supplier handbook covering delivery windows and returns.');
    const { versionId } = await createFinalisedDocument(h.db, {
      name: 'handbook.txt',
      contentType: 'text/plain',
    });
    await processDocumentExtractJob(
      { db: h.db },
      { documentVersionId: versionId, teamId: TEAM_ID },
      h.io,
    );
    expect((await summaryRow(versionId))?.summary).toBeNull();

    const summarizeDocument = vi.fn((input: { chunks: readonly { text: string }[] }) =>
      Promise.resolve({
        summary: `Handbook: ${input.chunks.map((chunk) => chunk.text).join(' ')}`,
        model: 'test/summary-model',
      }),
    );
    const job = {
      kind: 'document_summary',
      documentVersionId: versionId,
      teamId: TEAM_ID,
    } as const;
    await processDocumentExtractJob({ db: h.db }, job, { ...h.io, summarizeDocument });
    expect(await summaryRow(versionId)).toEqual({
      processing_status: 'chunked',
      summary: 'Handbook: Supplier handbook covering delivery windows and returns.',
      summary_model: 'test/summary-model',
    });

    // A replay finds the summary already written and makes no second call.
    const result = await processDocumentExtractJob({ db: h.db }, job, {
      ...h.io,
      summarizeDocument,
    });
    expect(result).toMatchObject({ skipped: true, reason: 'not_eligible' });
    expect(summarizeDocument).toHaveBeenCalledTimes(1);
    expect(h.enqueueEmbed).toHaveBeenCalledTimes(1);
  });

  it('lets the queue retry a backfill whose summary call fails', async () => {
    h = await makeHarness('Release checklist.');
    const { versionId } = await createFinalisedDocument(h.db, {
      name: 'checklist.txt',
      contentType: 'text/plain',
    });
    await processDocumentExtractJob(
      { db: h.db },
      { documentVersionId: versionId, teamId: TEAM_ID },
      h.io,
    );
    const summarizeDocument = vi.fn(() => Promise.reject(new Error('provider unavailable')));
    await expect(
      processDocumentExtractJob(
        { db: h.db },
        { kind: 'document_summary', documentVersionId: versionId, teamId: TEAM_ID },
        { ...h.io, summarizeDocument },
      ),
    ).rejects.toThrow('provider unavailable');
    expect((await summaryRow(versionId))?.summary).toBeNull();
  });

  it('does not backfill captured files or deleted documents', async () => {
    h = await makeHarness('Attachment text.');
    const summarizeDocument = vi.fn(() =>
      Promise.resolve({ summary: 'Should not be stored.', model: 'test/summary-model' }),
    );
    const captured = await createFinalisedCapturedFile(h.pg, {
      name: 'attachment.txt',
      contentType: 'text/plain',
    });
    const uploaded = await createFinalisedDocument(h.db, {
      name: 'removed.txt',
      contentType: 'text/plain',
    });
    for (const { versionId } of [captured, uploaded]) {
      await processDocumentExtractJob(
        { db: h.db },
        { documentVersionId: versionId, teamId: TEAM_ID },
        h.io,
      );
    }
    await h.pg.query(`UPDATE documents SET deleted_at = now() WHERE id = $1`, [
      uploaded.documentId,
    ]);
    for (const { versionId } of [captured, uploaded]) {
      const result = await processDocumentExtractJob(
        { db: h.db },
        { kind: 'document_summary', documentVersionId: versionId, teamId: TEAM_ID },
        { ...h.io, summarizeDocument },
      );
      expect(result).toMatchObject({ skipped: true, reason: 'not_eligible' });
    }
    expect(summarizeDocument).not.toHaveBeenCalled();
  });
});

describe('processDocumentExtractJob — short-circuits', () => {
  it('skips a soft-deleted document without touching status or chunks', async () => {
    h = await makeHarness('content');
    const { documentId, versionId } = await createFinalisedDocument(h.db, {
      name: 'gone.txt',
      contentType: 'text/plain',
    });
    await withTeam(h.db, TEAM_ID, USER_A).documents.softDeleteDocument(documentId);
    const result = await processDocumentExtractJob(
      { db: h.db },
      { documentVersionId: versionId, teamId: TEAM_ID },
      h.io,
    );
    expect(result.skipped).toBe(true);
    expect(result.reason).toBe('document_deleted');
    expect(h.enqueueEmbed).not.toHaveBeenCalled();
    // Status stays at 'pending' — the worker did not stamp.
    const status = await h.pg.query<{ processing_status: string }>(
      `SELECT processing_status FROM document_versions WHERE id = $1`,
      [versionId],
    );
    expect(status.rows[0]?.processing_status).toBe('pending');
  });

  it('is idempotent: a second run on an already-chunked version is a no-op', async () => {
    h = await makeHarness('idempotent content here');
    const { versionId } = await createFinalisedDocument(h.db, {
      name: 'idem.txt',
      contentType: 'text/plain',
    });
    await processDocumentExtractJob(
      { db: h.db },
      { documentVersionId: versionId, teamId: TEAM_ID },
      h.io,
    );
    const callsAfterFirst = h.enqueueEmbed.mock.calls.length;
    const chunksAfterFirst = await h.pg.query(
      `SELECT count(*)::text AS c FROM document_chunks WHERE document_version_id = $1`,
      [versionId],
    );
    // Second run.
    const second = await processDocumentExtractJob(
      { db: h.db },
      { documentVersionId: versionId, teamId: TEAM_ID },
      h.io,
    );
    expect(second.skipped).toBe(true);
    expect(second.reason).toBe('already_processed');
    // A retry repairs an enqueue failure without re-extracting the immutable version.
    expect(h.enqueueSuggestions).toHaveBeenCalledTimes(2);
    // No additional embed enqueues.
    expect(h.enqueueEmbed.mock.calls.length).toBe(callsAfterFirst);
    // Chunk count unchanged (no duplicate inserts).
    const chunksAfterSecond = await h.pg.query(
      `SELECT count(*)::text AS c FROM document_chunks WHERE document_version_id = $1`,
      [versionId],
    );
    expect((chunksAfterSecond.rows[0] as { c: string }).c).toBe(
      (chunksAfterFirst.rows[0] as { c: string }).c,
    );
  });

  it('two concurrent workers race the same version: only one extracts (bugbot #3298476406)', async () => {
    // Simulates a sibling worker that already flipped status to
    // 'extracting' before our handler took the lock. Without the
    // under-lock re-read of status, both workers pass the pre-lock
    // idempotency check, both fetch the blob, both pay the LLM cost.
    // After the fix the second worker observes 'extracting' inside the
    // lock and bails without calling fetchBlob or the vision model.
    h = await makeHarness('race content');
    const { versionId } = await createFinalisedDocument(h.db, {
      name: 'race.txt',
      contentType: 'text/plain',
    });
    // Set status to 'extracting' BEFORE the handler runs — mimics a
    // sibling worker that already grabbed the lock and released it
    // (lock is xact-scoped). Our handler must observe this and skip.
    await h.pg.exec(
      `UPDATE document_versions SET processing_status = 'extracting' WHERE id = '${versionId}'`,
    );
    const result = await processDocumentExtractJob(
      { db: h.db },
      { documentVersionId: versionId, teamId: TEAM_ID },
      h.io,
    );
    expect(result.skipped).toBe(true);
    expect(result.reason).toBe('already_processed');
    // Critical: the blob fetch + embed enqueue must NOT have happened.
    // Pre-fix, both rip through the full LLM extraction.
    expect(h.fetchBlob).not.toHaveBeenCalled();
    expect(h.enqueueEmbed).not.toHaveBeenCalled();
  });

  it('throws UnrecoverableError for non-existent version (does not enqueue)', async () => {
    h = await makeHarness('content');
    const FAKE = 'ffffffff-ffff-ffff-ffff-ffffffffffff';
    await expect(
      processDocumentExtractJob({ db: h.db }, { documentVersionId: FAKE, teamId: TEAM_ID }, h.io),
    ).rejects.toThrow(/not found/);
    expect(h.enqueueEmbed).not.toHaveBeenCalled();
  });
});

describe('processDocumentExtractJob — privacy payloads', () => {
  it('chunks private documents so vector retrieval can enforce visibility filters', async () => {
    h = await makeHarness('private content');
    const { versionId } = await createFinalisedDocument(h.db, {
      name: 'private.txt',
      contentType: 'text/plain',
      visibility: 'private',
    });
    const result = await processDocumentExtractJob(
      { db: h.db },
      { documentVersionId: versionId, teamId: TEAM_ID },
      h.io,
    );
    expect(result.skipped).toBeUndefined();
    expect(result.chunkCount).toBeGreaterThanOrEqual(1);
    const row = await h.pg.query<{ processing_status: string }>(
      `SELECT processing_status FROM document_versions WHERE id = $1`,
      [versionId],
    );
    expect(row.rows[0]?.processing_status).toBe('chunked');
    expect(h.fetchBlob).toHaveBeenCalledOnce();
    expect(h.enqueueEmbed).toHaveBeenCalledTimes(result.chunkCount ?? 0);
  });
});

describe('processDocumentExtractJob — content-type routing', () => {
  it('extracts Resend email attachments from captured documents with email provenance', async () => {
    h = await makeHarness('%PDF-1.7 customer notes', {
      visionResponse: 'Implementation notes: Acme rollout owner is Ada.',
    });
    await h.db
      .update(teams)
      .set({
        inboundEmail: 't@inbound.test',
        inboundSenderWhitelistEnabled: false,
      })
      .where(eq(teams.id, TEAM_ID));
    const attachmentUpload = vi.fn().mockResolvedValue(undefined);
    const documentUpload = vi.fn().mockResolvedValue(undefined);
    const documentEnqueue = vi.fn().mockResolvedValue(undefined);

    await email.handleInbound(
      {
        db: h.db,
        inboundDomain: 'inbound.test',
        attachments: {
          uploadAttachment: attachmentUpload,
          uploadAudio: vi.fn().mockResolvedValue(undefined),
          enqueueTranscribe: vi.fn().mockResolvedValue(undefined),
          buildAttachmentKey: ({ teamId, messageId, filename }) =>
            `attachments/${teamId}/${messageId}/${filename}`,
          buildAudioKey: ({ teamId, messageId, filename }) =>
            `audio/${teamId}/${messageId}/${filename}`,
        },
        documents: {
          upload: documentUpload,
          enqueueExtract: documentEnqueue,
        },
      },
      inboundEmailPayload('email-attachment-doc'),
    );

    const [parent] = await h.db.select().from(rawEvents).where(eq(rawEvents.source, 'email'));
    const [document] = await h.db.select().from(documents).where(eq(documents.teamId, TEAM_ID));
    if (!document) throw new Error('captured document not created');
    const [version] = await h.db
      .select()
      .from(documentVersions)
      .where(eq(documentVersions.documentId, document.id));
    if (!version) throw new Error('captured document version not created');
    expect(parent?.contentText).toBe('Please review the attached implementation notes.');
    expect(document).toMatchObject({
      fileKind: 'captured',
      name: 'implementation-notes.pdf',
      sourceRawEventId: parent?.id,
    });
    expect(document.metadata).toMatchObject({
      source: 'email',
      email_message_id: 'email-attachment-doc@example.net',
      parent_raw_event_id: parent?.id,
    });
    expect(version.sourceEventId).toBe(parent?.id);
    expect(documentUpload).toHaveBeenCalledWith({
      key: version.objectKey,
      body: Buffer.from('%PDF-1.7 customer notes'),
      contentType: 'application/pdf',
    });
    expect(documentEnqueue).toHaveBeenCalledWith({
      documentVersionId: version.id,
      teamId: TEAM_ID,
    });

    const result = await processDocumentExtractJob(
      { db: h.db },
      { documentVersionId: version.id, teamId: TEAM_ID },
      h.io,
    );

    expect(result.chunkCount).toBeGreaterThanOrEqual(1);
    expect(h.fetchBlob).toHaveBeenCalledWith(version.objectKey, expect.any(Number));
    expect(h.extractFromMedia).toHaveBeenCalledWith({
      body: Buffer.from('%PDF-1.7 customer notes'),
      mediaType: 'application/pdf',
      filename: 'implementation-notes.pdf',
      pageImages: [Buffer.from('fake-png')],
    });
    const chunks = await h.db
      .select()
      .from(documentChunks)
      .where(eq(documentChunks.documentVersionId, version.id));
    expect(chunks[0]?.text).toContain('Acme rollout owner is Ada');
    expect(h.enqueueEmbed).toHaveBeenCalledWith({
      scope: 'doc_chunk',
      teamId: TEAM_ID,
      documentChunkId: chunks[0]?.id,
    });
  }, 30_000);

  it('routes sparse application/pdf through the vision extractor (LLM OCR)', async () => {
    h = await makeHarness('%PDF-1.4 fake pdf bytes', {
      visionResponse: '# Contract\n\nParties: Acme and Beta.\n\nTerms: ...',
      visionModel: 'anthropic/claude-3-5-sonnet',
      sandboxPdf: {
        text: 'tiny',
        method: 'anydoc+render',
        pageCount: 2,
        sparse: true,
        pageImages: [Buffer.from('png1'), Buffer.from('png2')],
      },
    });
    const { versionId } = await createFinalisedDocument(h.db, {
      name: 'contract.pdf',
      contentType: 'application/pdf',
    });
    const result = await processDocumentExtractJob(
      { db: h.db },
      { documentVersionId: versionId, teamId: TEAM_ID },
      h.io,
    );
    expect(result.chunkCount).toBeGreaterThanOrEqual(1);
    // Sandbox ran first, then vision for the sparse PDF.
    expect(h.extractPdfSandbox).toHaveBeenCalledOnce();
    expect(h.extractFromMedia).toHaveBeenCalledOnce();
    expect(h.requireEnv).toHaveBeenCalledOnce();
    const call = h.extractFromMedia.mock.calls[0]?.[0] as {
      mediaType: string;
      filename: string;
      pageImages?: Buffer[];
    };
    expect(call.mediaType).toBe('application/pdf');
    expect(call.filename).toBe('contract.pdf');
    expect(call.pageImages).toHaveLength(2);
    // DOCX path must NOT have been touched.
    expect(h.extractOffice).not.toHaveBeenCalled();
    // Version row records the vision model id so reprocess scripts can
    // re-pick rows when the model changes.
    const row = await h.pg.query<{ extraction_model_version: string }>(
      `SELECT extraction_model_version FROM document_versions WHERE id = $1`,
      [versionId],
    );
    expect(row.rows[0]?.extraction_model_version).toContain('anthropic/claude-3-5-sonnet');
  });

  it('routes dense sandbox PDFs through Daytona text, not vision', async () => {
    h = await makeHarness('%PDF-1.4 text pdf', {
      sandboxPdf: {
        text: '# Native Contract\n\nParties: Acme and Beta.',
        method: 'anydoc',
        pageCount: 1,
        sparse: false,
        pageImages: [],
      },
    });
    const { versionId } = await createFinalisedDocument(h.db, {
      name: 'native-contract.pdf',
      contentType: 'application/pdf',
    });
    const result = await processDocumentExtractJob(
      { db: h.db },
      { documentVersionId: versionId, teamId: TEAM_ID },
      h.io,
    );
    expect(result.chunkCount).toBeGreaterThanOrEqual(1);
    expect(h.extractPdfSandbox).toHaveBeenCalledOnce();
    expect(h.extractFromMedia).not.toHaveBeenCalled();
    expect(h.requireEnv).not.toHaveBeenCalled();

    const chunks = await h.pg.query<{ text: string; representation_kind: string }>(
      `SELECT text, representation_kind FROM document_chunks WHERE document_version_id = $1 ORDER BY chunk_index`,
      [versionId],
    );
    expect(chunks.rows).toHaveLength(1);
    expect(chunks.rows[0]?.representation_kind).toBe('source_text');
    expect(chunks.rows[0]?.text).toContain('Native Contract');
    expect(chunks.rows.map((row) => row.representation_kind)).not.toContain('visual_description');

    const row = await h.pg.query<{ extraction_model_version: string }>(
      `SELECT extraction_model_version FROM document_versions WHERE id = $1`,
      [versionId],
    );
    expect(row.rows[0]?.extraction_model_version).toBe(`2026-08-c+${ANYDOC_SANDBOX_MODEL}+anydoc`);
  });

  it('accepts non-sparse sandbox text via shouldAcceptSandboxPdfText', async () => {
    const denseText = 'Quarterly report body with enough words for the plausibility gate.';
    expect(
      shouldAcceptSandboxPdfText({
        text: denseText,
        sparse: false,
      }),
    ).toBe(true);

    h = await makeHarness('%PDF text', {
      sandboxPdf: {
        text: denseText,
        method: 'anydoc',
        pageCount: 1,
        sparse: false,
        pageImages: [],
      },
    });
    const { versionId } = await createFinalisedDocument(h.db, {
      name: 'dummy.pdf',
      contentType: 'application/pdf',
    });
    await processDocumentExtractJob(
      { db: h.db },
      { documentVersionId: versionId, teamId: TEAM_ID },
      h.io,
    );
    expect(h.extractFromMedia).not.toHaveBeenCalled();
  });

  it('falls back to vision for dense but garbled sandbox PDF text', async () => {
    const garbage = Array.from({ length: 40 }, () => '§§@@##$$%%^^&&').join(' ');
    h = await makeHarness('%PDF bytes', {
      visionResponse: 'vision recovered garbled pdf',
      sandboxPdf: {
        text: garbage,
        method: 'pypdfium2',
        pageCount: 1,
        sparse: false,
        pageImages: [],
      },
    });
    const { versionId } = await createFinalisedDocument(h.db, {
      name: 'garbled.pdf',
      contentType: 'application/pdf',
    });
    await processDocumentExtractJob(
      { db: h.db },
      { documentVersionId: versionId, teamId: TEAM_ID },
      h.io,
    );
    expect(h.extractFromMedia).toHaveBeenCalledOnce();
  });

  it('fails closed when Daytona is not configured for PDF (no vision fallback)', async () => {
    h = await makeHarness('%PDF bytes', {
      sandboxPdfThrows: new DaytonaNotConfiguredError('PDF'),
    });
    const { versionId } = await createFinalisedDocument(h.db, {
      name: 'no-daytona.pdf',
      contentType: 'application/pdf',
    });
    await expect(
      processDocumentExtractJob(
        { db: h.db },
        { documentVersionId: versionId, teamId: TEAM_ID },
        h.io,
      ),
    ).rejects.toThrow(/Daytona is not configured/);
    expect(h.extractFromMedia).not.toHaveBeenCalled();
    const row = await h.pg.query<{ processing_status: string; processing_error: string }>(
      `SELECT processing_status, processing_error FROM document_versions WHERE id = $1`,
      [versionId],
    );
    expect(row.rows[0]?.processing_status).toBe('failed');
    expect(row.rows[0]?.processing_error).toMatch(/Daytona is not configured/);
  });

  it('stores PDF metadata titles from dense sandbox extracts', async () => {
    h = await makeHarness('%PDF text', {
      sandboxPdf: {
        text: 'Master services agreement body with enough words for dense acceptance.',
        method: 'anydoc',
        pageCount: 1,
        sparse: false,
        pageImages: [],
        title: 'Master Services Agreement',
      },
    });
    const { documentId, versionId } = await createFinalisedCapturedFile(h.pg, {
      name: 'AgACAgQSyntheticTelegramAttachmentForDisplayTestsFixture000002.pdf',
      contentType: 'application/pdf',
    });
    await processDocumentExtractJob(
      { db: h.db },
      { documentVersionId: versionId, teamId: TEAM_ID },
      h.io,
    );
    expect(h.extractFromMedia).not.toHaveBeenCalled();
    const row = await h.pg.query<{ metadata: Record<string, unknown> }>(
      `SELECT metadata FROM documents WHERE id = $1`,
      [documentId],
    );
    expect(row.rows[0]?.metadata).toMatchObject({
      suggested_title: 'Master Services Agreement',
      suggested_title_source: 'document_extract',
    });
  });

  it('falls back to vision for sparse / empty sandbox PDF results', async () => {
    const rejectCases: SandboxPdfExtractResult[] = [
      {
        text: 'partial',
        method: 'anydoc',
        pageCount: 3,
        sparse: true,
        pageImages: [Buffer.from('p')],
      },
      {
        text: '',
        method: 'render',
        pageCount: 1,
        sparse: true,
        pageImages: [Buffer.from('p')],
      },
      {
        text: '   ',
        method: 'pypdfium2',
        pageCount: 1,
        sparse: false,
        pageImages: [],
      },
    ];
    for (const [index, sandboxPdf] of rejectCases.entries()) {
      if (index > 0) {
        await testDb.reset();
      }
      h = await makeHarness('%PDF bytes', {
        visionResponse: `vision for ${sandboxPdf.method}`,
        sandboxPdf,
      });
      const { versionId } = await createFinalisedDocument(h.db, {
        name: `case-${sandboxPdf.method}-${String(index)}.pdf`,
        contentType: 'application/pdf',
      });
      await processDocumentExtractJob(
        { db: h.db },
        { documentVersionId: versionId, teamId: TEAM_ID },
        h.io,
      );
      expect(h.extractPdfSandbox).toHaveBeenCalledOnce();
      expect(h.extractFromMedia).toHaveBeenCalledOnce();
    }
  });

  it('omits truncated sandbox pageImages so vision OCRs the full PDF', async () => {
    expect(
      completeSandboxPageImages({
        text: '',
        method: 'render',
        pageCount: 50,
        sparse: true,
        pageImages: [Buffer.from('p1'), Buffer.from('p2')],
      }),
    ).toBeUndefined();
    expect(
      completeSandboxPageImages({
        text: '',
        method: 'render',
        pageCount: 2,
        sparse: true,
        pageImages: [Buffer.from('p1'), Buffer.from('p2')],
      }),
    ).toHaveLength(2);

    h = await makeHarness('%PDF bytes', {
      visionResponse: 'full pdf ocr',
      sandboxPdf: {
        text: '',
        method: 'render',
        pageCount: 50,
        sparse: true,
        pageImages: Array.from({ length: 20 }, (_, i) => Buffer.from(`p${String(i)}`)),
      },
    });
    const { versionId } = await createFinalisedDocument(h.db, {
      name: 'long-scan.pdf',
      contentType: 'application/pdf',
    });
    await processDocumentExtractJob(
      { db: h.db },
      { documentVersionId: versionId, teamId: TEAM_ID },
      h.io,
    );
    expect(h.extractFromMedia).toHaveBeenCalledOnce();
    const call = h.extractFromMedia.mock.calls[0]?.[0] as {
      pageImages?: Buffer[];
      mediaType: string;
    };
    expect(call.pageImages).toBeUndefined();
    expect(call.mediaType).toBe('application/pdf');
  });

  it('rethrows transient PDF sandbox failures so BullMQ can retry', async () => {
    h = await makeHarness('%PDF bytes', {
      visionResponse: 'should not run',
      sandboxPdfThrows: new Error('sandbox create timeout'),
    });
    const { versionId } = await createFinalisedDocument(h.db, {
      name: 'flaky-sandbox.pdf',
      contentType: 'application/pdf',
    });
    await expect(
      processDocumentExtractJob(
        { db: h.db },
        { documentVersionId: versionId, teamId: TEAM_ID },
        h.io,
      ),
    ).rejects.toThrow(/sandbox create timeout/);
    expect(h.extractPdfSandbox).toHaveBeenCalledOnce();
    expect(h.extractFromMedia).not.toHaveBeenCalled();
  });

  it('stores suggested titles from vision OCR on sparse PDFs', async () => {
    h = await makeHarness('%PDF text', {
      visionResponse: 'Body of the MSA.',
      sandboxPdf: {
        text: '',
        method: 'render',
        pageCount: 1,
        sparse: true,
        pageImages: [Buffer.from('png')],
      },
    });
    const { documentId, versionId } = await createFinalisedCapturedFile(h.pg, {
      name: 'AgACAgQSyntheticTelegramAttachmentForDisplayTestsFixture000002.pdf',
      contentType: 'application/pdf',
    });
    await processDocumentExtractJob(
      { db: h.db },
      { documentVersionId: versionId, teamId: TEAM_ID },
      h.io,
    );
    const row = await h.pg.query<{ metadata: Record<string, unknown> }>(
      `SELECT metadata FROM documents WHERE id = $1`,
      [documentId],
    );
    expect(row.rows[0]?.metadata).toMatchObject({
      suggested_title: 'Suggested media title',
      suggested_title_source: 'document_extract',
      suggested_title_model: 'openai/gpt-4o-mini',
    });
  });

  it('succeeds for dense sandbox PDFs without calling requireEnv (no OpenRouter)', async () => {
    h = await makeHarness('%PDF text', {
      sandboxPdf: {
        text: 'offline extract ok',
        method: 'anydoc',
        pageCount: 1,
        sparse: false,
        pageImages: [],
      },
    });
    h.requireEnv.mockImplementation(() => {
      throw new Error('OPENROUTER_API_KEY not configured');
    });
    const { versionId } = await createFinalisedDocument(h.db, {
      name: 'offline.pdf',
      contentType: 'application/pdf',
    });
    const result = await processDocumentExtractJob(
      { db: h.db },
      { documentVersionId: versionId, teamId: TEAM_ID },
      h.io,
    );
    expect(result.chunkCount).toBeGreaterThanOrEqual(1);
    expect(h.requireEnv).not.toHaveBeenCalled();
  });

  it('requires OpenRouter when falling back to vision for sparse PDFs', async () => {
    h = await makeHarness('%PDF scanned', {
      sandboxPdf: DEFAULT_SANDBOX_PDF_SPARSE,
    });
    h.requireEnv.mockImplementation(() => {
      throw new Error('document-extract: OPENROUTER_API_KEY not configured');
    });
    const { versionId } = await createFinalisedDocument(h.db, {
      name: 'scan.pdf',
      contentType: 'application/pdf',
    });
    await expect(
      processDocumentExtractJob(
        { db: h.db },
        { documentVersionId: versionId, teamId: TEAM_ID },
        h.io,
      ),
    ).rejects.toThrow(/OPENROUTER_API_KEY not configured/);
    expect(h.extractFromMedia).not.toHaveBeenCalled();
  });

  it('stamps failed when missing OpenRouter throws UnrecoverableError after claim', async () => {
    // Regression for Codex P1: requireEnv threw UnrecoverableError after the
    // version was claimed as extracting; the catch rethrew without stamping
    // failed, so later jobs skipped the row as already_processed forever.
    const { UnrecoverableError } = await import('bullmq');
    h = await makeHarness('%PDF scanned', {
      visionResponse: 'recovered after key configured',
      sandboxPdf: DEFAULT_SANDBOX_PDF_SPARSE,
    });
    h.requireEnv.mockImplementation(() => {
      throw new UnrecoverableError('document-extract: OPENROUTER_API_KEY not configured');
    });
    const { versionId } = await createFinalisedDocument(h.db, {
      name: 'stuck-scan.pdf',
      contentType: 'application/pdf',
    });
    await expect(
      processDocumentExtractJob(
        { db: h.db },
        { documentVersionId: versionId, teamId: TEAM_ID },
        h.io,
      ),
    ).rejects.toThrow(/OPENROUTER_API_KEY not configured/);

    const row = await h.pg.query<{ processing_status: string; processing_error: string }>(
      `SELECT processing_status, processing_error FROM document_versions WHERE id = $1`,
      [versionId],
    );
    expect(row.rows[0]?.processing_status).toBe('failed');
    expect(row.rows[0]?.processing_status).not.toBe('extracting');
    expect(row.rows[0]?.processing_error).toContain('OPENROUTER_API_KEY not configured');

    // After the key is available, a follow-up job must be able to reclaim
    // the failed row (it must not be stuck as extracting/already_processed).
    h.requireEnv.mockImplementation(() => undefined);
    const retry = await processDocumentExtractJob(
      { db: h.db },
      { documentVersionId: versionId, teamId: TEAM_ID },
      h.io,
    );
    expect(retry.skipped).toBeUndefined();
    expect(retry.chunkCount).toBeGreaterThanOrEqual(1);
    expect(h.requireEnv).toHaveBeenCalledTimes(2);
  });

  it('routes image/* through the vision extractor', async () => {
    h = await makeHarness('\xff\xd8\xff image bytes');
    h.extractFromMedia.mockResolvedValueOnce({
      text: 'whiteboard says: Q3 OKRs',
      visualDescription: 'A photo of a whiteboard with planning notes.',
      model: 'openai/gpt-4o-mini',
    });
    const { versionId } = await createFinalisedDocument(h.db, {
      name: 'whiteboard.jpg',
      contentType: 'image/jpeg',
    });
    const result = await processDocumentExtractJob(
      { db: h.db },
      { documentVersionId: versionId, teamId: TEAM_ID },
      h.io,
    );
    expect(result.chunkCount).toBeGreaterThanOrEqual(1);
    expect(h.extractFromMedia).toHaveBeenCalledOnce();
    const call = h.extractFromMedia.mock.calls[0]?.[0] as {
      mediaType: string;
      filename: string;
    };
    expect(call.mediaType).toBe('image/jpeg');
    expect(call.filename).toBe('whiteboard.jpg');
    // The chunk text must come from the vision response, not the blob.
    const chunk = await h.pg.query<{ text: string; representation_kind: string }>(
      `SELECT text, representation_kind FROM document_chunks WHERE document_version_id = $1 ORDER BY chunk_index`,
      [versionId],
    );
    expect(chunk.rows[0]?.text).toContain('Q3 OKRs');
    expect(chunk.rows.map((row) => row.representation_kind)).toContain('source_text');
    expect(chunk.rows.map((row) => row.representation_kind)).toContain('visual_description');
    expect(chunk.rows.some((row) => row.text.includes('whiteboard with planning notes'))).toBe(
      true,
    );
  });

  it('stores suggested titles for generated media filenames', async () => {
    h = await makeHarness('\xff\xd8\xff image bytes');
    h.extractFromMedia.mockResolvedValueOnce({
      text: 'invoice total: $48.00',
      suggestedTitle: 'Coffee receipt photo',
      visualDescription: 'A photo of a small printed cafe receipt.',
      model: 'openai/gpt-4o-mini',
    });
    const { documentId, versionId } = await createFinalisedCapturedFile(h.pg, {
      name: 'AgACAgQSyntheticTelegramAttachmentForDisplayTestsFixture000002.jpg',
      contentType: 'image/jpeg',
    });

    await processDocumentExtractJob(
      { db: h.db },
      { documentVersionId: versionId, teamId: TEAM_ID },
      h.io,
    );

    const row = await h.pg.query<{ metadata: Record<string, unknown> }>(
      `SELECT metadata FROM documents WHERE id = $1`,
      [documentId],
    );
    expect(row.rows[0]?.metadata).toMatchObject({
      suggested_title: 'Coffee receipt photo',
      suggested_title_source: 'document_extract',
      suggested_title_model: 'openai/gpt-4o-mini',
    });
  });

  it('defers oversized captured files with a metadata preview instead of failing', async () => {
    h = await makeHarness('%PDF massive bytes');
    const { versionId } = await createFinalisedCapturedFile(h.pg, {
      name: 'huge-thread-dump.pdf',
      contentType: 'application/pdf',
      byteSize: 26 * 1024 * 1024,
    });
    const result = await processDocumentExtractJob(
      { db: h.db },
      { documentVersionId: versionId, teamId: TEAM_ID },
      h.io,
    );
    expect(result.skipped).toBe(true);
    expect(result.reason).toBe('deferred_budget');
    expect(h.fetchBlob).not.toHaveBeenCalled();
    expect(h.enqueueEmbed).toHaveBeenCalledOnce();

    const version = await h.pg.query<{ processing_status: string; processing_error: string }>(
      `SELECT processing_status, processing_error FROM document_versions WHERE id = $1`,
      [versionId],
    );
    expect(version.rows[0]?.processing_status).toBe('deferred');
    expect(version.rows[0]?.processing_error).toContain('deferred');

    const chunk = await h.pg.query<{ representation_kind: string; text: string }>(
      `SELECT representation_kind, text FROM document_chunks WHERE document_version_id = $1`,
      [versionId],
    );
    expect(chunk.rows).toHaveLength(1);
    expect(chunk.rows[0]?.representation_kind).toBe('metadata_preview');
    expect(chunk.rows[0]?.text).toContain('Deep extraction deferred');
    const embedJob = h.enqueueEmbed.mock.calls[0]?.[0] as queueNS.EmbedJobData | undefined;
    expect(embedJob).toMatchObject({ scope: 'doc_chunk', teamId: TEAM_ID });
    expect(embedJob && 'documentChunkId' in embedJob ? embedJob.documentChunkId : null).toEqual(
      expect.any(String),
    );
  });

  it('keeps promoted oversized captures deferred and embeds their document metadata preview', async () => {
    h = await makeHarness('%PDF massive bytes');
    const { documentId, versionId } = await createFinalisedCapturedFile(h.pg, {
      name: 'large-promoted.pdf',
      contentType: 'application/pdf',
      byteSize: 50 * 1024 * 1024,
    });
    await h.pg.query(`UPDATE documents SET file_kind = 'document' WHERE id = $1`, [documentId]);
    const result = await processDocumentExtractJob(
      { db: h.db },
      { documentVersionId: versionId, teamId: TEAM_ID },
      h.io,
    );
    expect(result.skipped).toBe(true);
    expect(result.reason).toBe('deferred_budget');
    expect(h.fetchBlob).not.toHaveBeenCalled();
    expect(h.enqueueEmbed).toHaveBeenCalledOnce();

    const version = await h.pg.query<{ processing_status: string; processing_error: string }>(
      `SELECT processing_status, processing_error FROM document_versions WHERE id = $1`,
      [versionId],
    );
    expect(version.rows[0]?.processing_status).toBe('deferred');
    expect(version.rows[0]?.processing_error).toContain('document extraction cap');

    const chunk = await h.pg.query<{ representation_kind: string; text: string }>(
      `SELECT representation_kind, text FROM document_chunks WHERE document_version_id = $1`,
      [versionId],
    );
    expect(chunk.rows).toHaveLength(1);
    expect(chunk.rows[0]?.representation_kind).toBe('metadata_preview');
    expect(chunk.rows[0]?.text).toContain('Document: large-promoted.pdf');
  });

  it('routes DOCX through the sandbox extractor, not the vision LLM', async () => {
    // DOCX has no vision fallback; routing must stay on the sandbox path.
    h = await makeHarness('PK fake docx bytes', {
      officeResponse: 'Section 1\n\nThis is the contract body extracted from XML.',
    });
    const { versionId } = await createFinalisedDocument(h.db, {
      name: 'agreement.docx',
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    const result = await processDocumentExtractJob(
      { db: h.db },
      { documentVersionId: versionId, teamId: TEAM_ID },
      h.io,
    );
    expect(result.chunkCount).toBeGreaterThanOrEqual(1);
    expect(h.extractOffice).toHaveBeenCalledOnce();
    expect(h.extractOffice.mock.calls[0]?.[1]).toBe('docx');
    // Vision must NOT have run.
    expect(h.extractFromMedia).not.toHaveBeenCalled();
  });

  it('routes PPTX and XLSX through anydoc office extract', async () => {
    h = await makeHarness('PK fake pptx', {
      officeResponse: '# Slide\n\nTimeline anydoc slide fixture',
    });
    const pptx = await createFinalisedDocument(h.db, {
      name: 'deck.pptx',
      contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    });
    await processDocumentExtractJob(
      { db: h.db },
      { documentVersionId: pptx.versionId, teamId: TEAM_ID },
      h.io,
    );
    expect(h.extractOffice).toHaveBeenCalledWith(expect.any(Buffer), 'pptx');
    expect(h.extractFromMedia).not.toHaveBeenCalled();

    h = await makeHarness('PK fake xlsx', {
      officeResponse: '| A |\n| --- |\n| value |',
    });
    const xlsx = await createFinalisedDocument(h.db, {
      name: 'sheet.xlsx',
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    await processDocumentExtractJob(
      { db: h.db },
      { documentVersionId: xlsx.versionId, teamId: TEAM_ID },
      h.io,
    );
    expect(h.extractOffice).toHaveBeenCalledWith(expect.any(Buffer), 'xlsx');
  });

  it('keeps CSV on the UTF-8 path (not Daytona anydoc)', async () => {
    h = await makeHarness('name,value\nalpha,1\n');
    const { versionId } = await createFinalisedDocument(h.db, {
      name: 'rows.csv',
      contentType: 'text/csv',
    });
    await processDocumentExtractJob(
      { db: h.db },
      { documentVersionId: versionId, teamId: TEAM_ID },
      h.io,
    );
    expect(h.extractOffice).not.toHaveBeenCalled();
    expect(h.extractPdfSandbox).not.toHaveBeenCalled();
    expect(h.extractFromMedia).not.toHaveBeenCalled();
  });

  it('fails closed for DOCX when Daytona is not configured', async () => {
    h = await makeHarness('PK fake docx bytes', {
      officeThrows: new DaytonaNotConfiguredError('DOCX'),
    });
    const { versionId } = await createFinalisedDocument(h.db, {
      name: 'agreement.docx',
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    await expect(
      processDocumentExtractJob(
        { db: h.db },
        { documentVersionId: versionId, teamId: TEAM_ID },
        h.io,
      ),
    ).rejects.toThrow(/Daytona is not configured/);
    expect(h.extractFromMedia).not.toHaveBeenCalled();
    const row = await h.pg.query<{ processing_status: string }>(
      `SELECT processing_status FROM document_versions WHERE id = $1`,
      [versionId],
    );
    expect(row.rows[0]?.processing_status).toBe('failed');
  });

  it('rethrows transient DOCX sandbox failures so BullMQ can retry', async () => {
    h = await makeHarness('PK fake docx bytes', {
      officeThrows: new Error('sandbox create timeout'),
    });
    const { versionId } = await createFinalisedDocument(h.db, {
      name: 'flaky.docx',
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    await expect(
      processDocumentExtractJob(
        { db: h.db },
        { documentVersionId: versionId, teamId: TEAM_ID },
        h.io,
      ),
    ).rejects.toThrow(/sandbox create timeout/);
    // Not UnrecoverableError — BullMQ retries. Claim logic re-accepts failed.
    expect(h.extractFromMedia).not.toHaveBeenCalled();
  });

  it('falls back to filename extension when content-type is application/octet-stream', async () => {
    // RustFS sometimes loses the explicit content-Type on PUT and the
    // version row stores application/octet-stream. The extension fallback
    // is what keeps a PDF uploaded with no MIME from stamping failed.
    h = await makeHarness('%PDF bytes', {
      visionResponse: 'fallback works',
      sandboxPdf: {
        text: 'octet-stream sandbox path with enough words for acceptance',
        method: 'anydoc',
        pageCount: 1,
        sparse: false,
        pageImages: [],
      },
    });
    const { versionId } = await createFinalisedDocument(h.db, {
      name: 'noheader.pdf',
      contentType: 'application/octet-stream',
    });
    await processDocumentExtractJob(
      { db: h.db },
      { documentVersionId: versionId, teamId: TEAM_ID },
      h.io,
    );
    // Sandbox router runs first for .pdf even when MIME is lost.
    expect(h.extractPdfSandbox).toHaveBeenCalledOnce();
    expect(h.extractFromMedia).not.toHaveBeenCalled();
  });

  it('extension fallback reads the upload filename, not the display name (bugbot #3298769081)', async () => {
    // The real-world case: users name their document something
    // human-readable like "Acme MSA" (no extension) while uploading
    // "msa.pdf". Pre-fix the worker read document.name for the
    // extension regex and stamped the doc as unsupported. Post-fix the
    // worker derives the filename from version.objectKey.
    h = await makeHarness('%PDF bytes', {
      visionResponse: 'derived from filename',
      sandboxPdf: DEFAULT_SANDBOX_PDF_SPARSE,
    });
    const { versionId } = await createFinalisedDocument(h.db, {
      name: 'Acme MSA', // display name — no extension
      filename: 'msa.pdf', // upload filename — extension lives here
      contentType: 'application/octet-stream',
    });
    const result = await processDocumentExtractJob(
      { db: h.db },
      { documentVersionId: versionId, teamId: TEAM_ID },
      h.io,
    );
    // .pdf extension routed to the PDF router (sandbox first, then vision).
    expect(h.extractPdfSandbox).toHaveBeenCalledOnce();
    expect(h.extractFromMedia).toHaveBeenCalledOnce();
    expect(result.chunkCount).toBeGreaterThanOrEqual(1);
  });

  it('extension fallback also covers images when content-Type is lost (bugbot #3299101843)', async () => {
    // The PDF/DOCX fallback above had a sibling gap: images uploaded
    // without a content-Type were rejected as unsupported because the
    // image branch only checked `ct.startsWith('image/')` with no
    // extension fallback. Now `.jpg/.png/.webp/...` extensions on an
    // octet-stream upload route to vision with a derived image MIME.
    h = await makeHarness('\xff\xd8\xff image bytes', { visionResponse: 'whiteboard text' });
    const { versionId } = await createFinalisedDocument(h.db, {
      name: 'whiteboard scan',
      filename: 'whiteboard.jpg',
      contentType: 'application/octet-stream',
    });
    const result = await processDocumentExtractJob(
      { db: h.db },
      { documentVersionId: versionId, teamId: TEAM_ID },
      h.io,
    );
    expect(result.chunkCount).toBeGreaterThanOrEqual(1);
    expect(h.extractFromMedia).toHaveBeenCalledOnce();
    // ai-sdk needs a real image MIME on the content part — verify we
    // derived 'image/jpeg' from the .jpg extension rather than passing
    // octet-stream through.
    const firstCall = h.extractFromMedia.mock.calls[0];
    expect(firstCall).toBeDefined();
    const call = firstCall?.[0] as { mediaType: string; filename: string };
    expect(call.mediaType).toBe('image/jpeg');
    expect(call.filename).toBe('whiteboard.jpg');
  });

  it('still rejects truly unsupported content types (e.g. audio)', async () => {
    h = await makeHarness('binary audio');
    const { versionId } = await createFinalisedDocument(h.db, {
      name: 'voice.mp3',
      contentType: 'audio/mpeg',
    });
    await expect(
      processDocumentExtractJob(
        { db: h.db },
        { documentVersionId: versionId, teamId: TEAM_ID },
        h.io,
      ),
    ).rejects.toThrow(/content_type=audio\/mpeg not supported/);
    const row = await h.pg.query<{ processing_status: string }>(
      `SELECT processing_status FROM document_versions WHERE id = $1`,
      [versionId],
    );
    expect(row.rows[0]?.processing_status).toBe('failed');
    // Critically: neither extractor was called — the worker exited cleanly.
    expect(h.extractFromMedia).not.toHaveBeenCalled();
    expect(h.extractOffice).not.toHaveBeenCalled();
    expect(h.extractPdfSandbox).not.toHaveBeenCalled();
  });

  it('stamps failed when vision LLM throws (lets BullMQ retry)', async () => {
    h = await makeHarness('%PDF bytes', {
      sandboxPdf: DEFAULT_SANDBOX_PDF_SPARSE,
    });
    h.extractFromMedia.mockRejectedValueOnce(new Error('OpenRouter 429'));
    const { versionId } = await createFinalisedDocument(h.db, {
      name: 'doc.pdf',
      contentType: 'application/pdf',
    });
    await expect(
      processDocumentExtractJob(
        { db: h.db },
        { documentVersionId: versionId, teamId: TEAM_ID },
        h.io,
      ),
    ).rejects.toThrow(/OpenRouter 429/);
    const row = await h.pg.query<{ processing_status: string; processing_error: string }>(
      `SELECT processing_status, processing_error FROM document_versions WHERE id = $1`,
      [versionId],
    );
    expect(row.rows[0]?.processing_status).toBe('failed');
    expect(row.rows[0]?.processing_error).toContain('OpenRouter 429');
  });

  it('falls back to extension routing when content type is unset', async () => {
    h = await makeHarness('# Markdown\n\nHello world.');
    // Pass empty contentType — the router should still accept .md via
    // the filename extension fallback.
    const scope = withTeam(h.db, TEAM_ID, USER_A);
    const created = await scope.documents.createDocument({
      name: 'README.md',
      folderId: null,
      filename: 'README.md',
      contentType: 'application/octet-stream',
    });
    const finalised = await scope.documents.finalizeDocumentVersion({
      versionId: created.version.id,
      byteSize: 25,
      contentType: 'application/octet-stream',
    });
    const result = await processDocumentExtractJob(
      { db: h.db },
      { documentVersionId: finalised.version.id, teamId: TEAM_ID },
      h.io,
    );
    expect(result.chunkCount).toBeGreaterThanOrEqual(1);
  });

  it('refuses obvious binary content even when extension looks text-ish, with an honest reason', async () => {
    // 20 NUL bytes in the head — the heuristic should reject. The
    // error must say "binary content detected", not "text/plain not
    // supported" (which is misleading — text/plain IS supported; the
    // actual file just isn't text).
    h = await makeHarness('\0'.repeat(20) + 'rest');
    const { versionId } = await createFinalisedDocument(h.db, {
      name: 'fake.txt',
      contentType: 'text/plain',
    });
    await expect(
      processDocumentExtractJob(
        { db: h.db },
        { documentVersionId: versionId, teamId: TEAM_ID },
        h.io,
      ),
    ).rejects.toThrow(/binary content detected/);
    const row = await h.pg.query<{ processing_status: string; processing_error: string }>(
      `SELECT processing_status, processing_error FROM document_versions WHERE id = $1`,
      [versionId],
    );
    expect(row.rows[0]?.processing_status).toBe('failed');
    expect(row.rows[0]?.processing_error).toContain('binary content detected');
    // Must NOT say the MIME is unsupported — that diagnosis would
    // mislead the operator.
    expect(row.rows[0]?.processing_error).not.toContain('not supported');
  });
});

describe('processDocumentExtractJob — fetchBlob failure', () => {
  it('stamps failed and rethrows when the blob fetch errors (lets BullMQ retry)', async () => {
    h = await makeHarness('content');
    const { versionId } = await createFinalisedDocument(h.db, {
      name: 'a.txt',
      contentType: 'text/plain',
    });
    h.fetchBlob.mockRejectedValueOnce(new Error('S3 timeout'));
    await expect(
      processDocumentExtractJob(
        { db: h.db },
        { documentVersionId: versionId, teamId: TEAM_ID },
        h.io,
      ),
    ).rejects.toThrow(/S3 timeout/);
    const row = await h.pg.query<{ processing_status: string; processing_error: string }>(
      `SELECT processing_status, processing_error FROM document_versions WHERE id = $1`,
      [versionId],
    );
    expect(row.rows[0]?.processing_status).toBe('failed');
    expect(row.rows[0]?.processing_error).toContain('S3 timeout');
  });
});

describe('processDocumentExtractJob — Drive transient extract', () => {
  const TEAM = TEAM_ID;
  const INTEGRATION_ID = '22222222-2222-4222-8222-222222222222';
  const driveJob = {
    kind: 'drive_transient' as const,
    teamId: TEAM,
    integrationId: INTEGRATION_ID,
    fileId: 'file-1',
    extractId: 'extract-1',
    objectKey: 'drive-transient/source',
    resultObjectKey: 'drive-transient/result.json',
    contentType: 'application/pdf',
    filename: 'Notes.pdf',
  };

  it('writes extracted text and resumes drive.file without creating document chunks', async () => {
    h = await makeHarness(Buffer.from('%PDF-1.4'), {
      sandboxPdf: {
        text: 'Contract amount is forty eight thousand dollars.',
        method: 'anydoc',
        pageCount: 1,
        sparse: false,
        pageImages: [],
      },
    });
    const result = await processDocumentExtractJob({ db: h.db }, driveJob, h.io);
    expect(result).toMatchObject({
      driveFileId: 'file-1',
      reason: 'drive_transient_ready',
    });
    expect(h.writeDriveTransientResult).toHaveBeenCalledOnce();
    const written = JSON.parse(
      (h.writeDriveTransientResult.mock.calls[0]?.[1] as Buffer).toString('utf8'),
    ) as { ok: boolean; text?: string };
    expect(written).toEqual({
      ok: true,
      text: 'Contract amount is forty eight thousand dollars.',
    });
    expect(h.resumeDriveFile).toHaveBeenCalledWith({
      teamId: TEAM,
      integrationId: INTEGRATION_ID,
      fileId: 'file-1',
      extractId: 'extract-1',
    });
    expect(h.deleteBlob).toHaveBeenCalledWith('drive-transient/source');
    expect(h.enqueueEmbed).not.toHaveBeenCalled();
  });

  it('reuses a persisted result and only retries the drive.file handoff', async () => {
    const results = new Map<string, Buffer>();
    h = await makeHarness(Buffer.from('%PDF-1.4'), {
      sandboxPdf: {
        text: 'Kept extract text.',
        method: 'anydoc',
        pageCount: 1,
        sparse: false,
        pageImages: [],
      },
    });
    h.readDriveTransientResult.mockImplementation((key: string) =>
      Promise.resolve(results.get(key) ?? null),
    );
    h.writeDriveTransientResult.mockImplementation((key: string, body: Buffer) => {
      results.set(key, body);
      return Promise.resolve();
    });
    h.resumeDriveFile.mockRejectedValueOnce(new Error('redis down'));

    await expect(processDocumentExtractJob({ db: h.db }, driveJob, h.io)).rejects.toThrow(
      'redis down',
    );
    expect(h.extractPdfSandbox).toHaveBeenCalledOnce();
    expect(h.deleteBlob).not.toHaveBeenCalled();
    const written = JSON.parse(
      (h.writeDriveTransientResult.mock.calls[0]?.[1] as Buffer).toString('utf8'),
    ) as { ok: boolean; text?: string };
    expect(written).toEqual({ ok: true, text: 'Kept extract text.' });

    h.fetchBlob.mockRejectedValue(new Error('NoSuchKey'));
    h.resumeDriveFile.mockResolvedValue(undefined);
    const retried = await processDocumentExtractJob({ db: h.db }, driveJob, h.io);
    expect(retried).toMatchObject({
      driveFileId: 'file-1',
      reason: 'drive_transient_ready',
    });
    expect(h.extractPdfSandbox).toHaveBeenCalledOnce();
    expect(h.writeDriveTransientResult).toHaveBeenCalledOnce();
    expect(h.resumeDriveFile).toHaveBeenCalledTimes(2);
    expect(h.deleteBlob).toHaveBeenCalledWith('drive-transient/source');
  });

  it('does not overwrite a durable success from the last-attempt failure handler', async () => {
    h = await makeHarness(Buffer.from('%PDF-1.4'));
    h.readDriveTransientResult.mockResolvedValue(
      Buffer.from(JSON.stringify({ ok: true, text: 'Kept extract text.' })),
    );

    await finalizeDriveTransientExtractFailure(h.io, driveJob, new Error('resume failed'));

    expect(h.writeDriveTransientResult).not.toHaveBeenCalled();
    expect(h.resumeDriveFile).toHaveBeenCalledWith({
      teamId: TEAM,
      integrationId: INTEGRATION_ID,
      fileId: 'file-1',
      extractId: 'extract-1',
    });
    expect(h.deleteBlob).toHaveBeenCalledWith('drive-transient/source');
    expect(h.fetchBlob).not.toHaveBeenCalled();
  });

  it('rethrows retryable source-blob S3 timeouts so BullMQ retries without burning the extract', async () => {
    h = await makeHarness(Buffer.from('%PDF-1.4'));
    h.fetchBlob.mockRejectedValueOnce(new Error('S3 timeout'));
    await expect(processDocumentExtractJob({ db: h.db }, driveJob, h.io)).rejects.toThrow(
      /S3 timeout/,
    );
    expect(h.writeDriveTransientResult).not.toHaveBeenCalled();
    expect(h.resumeDriveFile).not.toHaveBeenCalled();
    expect(h.deleteBlob).not.toHaveBeenCalled();
  });

  it('records a terminal Drive source-blob miss without retrying', async () => {
    h = await makeHarness(Buffer.from('%PDF-1.4'));
    const missing = Object.assign(new Error('The specified key does not exist.'), {
      name: 'NoSuchKey',
    });
    h.fetchBlob.mockRejectedValueOnce(missing);
    const result = await processDocumentExtractJob({ db: h.db }, driveJob, h.io);
    expect(result).toMatchObject({
      driveFileId: 'file-1',
      skipped: true,
      reason: 'drive_transient_fetch_failed',
    });
    const written = JSON.parse(
      (h.writeDriveTransientResult.mock.calls[0]?.[1] as Buffer).toString('utf8'),
    ) as { ok: boolean; error?: string };
    expect(written.ok).toBe(false);
    expect(written.error).toContain('specified key does not exist');
    expect(h.resumeDriveFile).toHaveBeenCalledOnce();
    expect(h.deleteBlob).toHaveBeenCalledWith('drive-transient/source');
  });

  it('persists a visible Daytona misconfiguration instead of returning empty text', async () => {
    h = await makeHarness(Buffer.from('%PDF-1.4'), {
      sandboxPdfThrows: new DaytonaNotConfiguredError('PDF'),
    });
    const result = await processDocumentExtractJob({ db: h.db }, driveJob, h.io);
    expect(result).toMatchObject({
      driveFileId: 'file-1',
      skipped: true,
      reason: 'drive_transient_failed',
    });
    const written = JSON.parse(
      (h.writeDriveTransientResult.mock.calls[0]?.[1] as Buffer).toString('utf8'),
    ) as { ok: boolean; error?: string };
    expect(written.ok).toBe(false);
    expect(written.error).toContain('Daytona is not configured');
    expect(h.resumeDriveFile).toHaveBeenCalledOnce();
    expect(h.enqueueEmbed).not.toHaveBeenCalled();
  });

  it('persists a terminal too-large result instead of an unreadable blob', async () => {
    h = await makeHarness(Buffer.from('%PDF-1.4'), {
      sandboxPdf: {
        text: 'Northstar contract. '.repeat(
          Math.ceil(integrations.DRIVE_TRANSIENT_RESULT_MAX_BYTES / 20),
        ),
        method: 'anydoc',
        pageCount: 1,
        sparse: false,
        pageImages: [],
      },
    });
    const result = await processDocumentExtractJob({ db: h.db }, driveJob, h.io);
    expect(result).toMatchObject({
      driveFileId: 'file-1',
      skipped: true,
      reason: 'drive_transient_failed',
    });
    const written = JSON.parse(
      (h.writeDriveTransientResult.mock.calls[0]?.[1] as Buffer).toString('utf8'),
    ) as { ok: boolean; error?: string };
    expect(written).toEqual({ ok: false, error: integrations.DRIVE_TRANSIENT_RESULT_TOO_LARGE });
    expect((h.writeDriveTransientResult.mock.calls[0]?.[1] as Buffer).length).toBeLessThan(
      integrations.DRIVE_TRANSIENT_RESULT_MAX_BYTES,
    );
    expect(h.resumeDriveFile).toHaveBeenCalledOnce();
    expect(h.enqueueEmbed).not.toHaveBeenCalled();
  });

  it('defers OCR budget exhaustion without a terminal failure or source delete', async () => {
    h = await makeHarness(Buffer.from('%PDF-1.4'), {
      sandboxPdfThrows: new VisionBudgetDeferredError(),
    });
    const result = await processDocumentExtractJob({ db: h.db }, driveJob, h.io);
    expect(result).toMatchObject({
      driveFileId: 'file-1',
      skipped: true,
      reason: 'deferred_budget',
    });
    expect(h.writeDriveTransientResult).not.toHaveBeenCalled();
    expect(h.deleteBlob).not.toHaveBeenCalled();
    expect(h.resumeDriveFile).toHaveBeenCalledWith({
      teamId: TEAM,
      integrationId: INTEGRATION_ID,
      fileId: 'file-1',
      extractId: 'extract-1',
    });
  });
});

describe('processDocumentExtractJob — correction attempt reclaim', () => {
  it('reclaims a stale extracting correction after a worker crash', async () => {
    h = await makeHarness('Recovered correction text that is long enough.');
    const { versionId } = await createFinalisedDocument(h.db, {
      name: 'notes.txt',
      contentType: 'text/plain',
    });
    await h.pg.exec(
      `UPDATE document_versions SET processing_status = 'chunked' WHERE id = '${versionId}'`,
    );
    const attemptId = randomUUID();
    const staleAt = new Date(Date.now() - EXTRACTION_ATTEMPT_STALE_MS - 60_000);
    await h.pg.query(
      `INSERT INTO document_extraction_attempts
        (id, team_id, version_id, requested_by, status, created_at, updated_at)
       VALUES ($1, $2, $3, $4, 'extracting', $5, $5)`,
      [attemptId, TEAM_ID, versionId, USER_A, staleAt],
    );
    const result = await processDocumentExtractJob(
      { db: h.db },
      {
        documentVersionId: versionId,
        teamId: TEAM_ID,
        correctionAttemptId: attemptId,
      },
      h.io,
    );
    expect(result).toMatchObject({ documentVersionId: versionId, chunkCount: 0 });
    const attempt = await h.pg.query<{ status: string }>(
      `SELECT status FROM document_extraction_attempts WHERE id = $1`,
      [attemptId],
    );
    expect(attempt.rows[0]?.status).toBe('ready');
    expect(h.fetchBlob).toHaveBeenCalled();
  });

  it('does not reclaim a fresh extracting correction', async () => {
    h = await makeHarness('Should not run.');
    const { versionId } = await createFinalisedDocument(h.db, {
      name: 'notes.txt',
      contentType: 'text/plain',
    });
    await h.pg.exec(
      `UPDATE document_versions SET processing_status = 'chunked' WHERE id = '${versionId}'`,
    );
    const attemptId = randomUUID();
    await h.pg.query(
      `INSERT INTO document_extraction_attempts
        (id, team_id, version_id, requested_by, status, created_at, updated_at)
       VALUES ($1, $2, $3, $4, 'extracting', now(), now())`,
      [attemptId, TEAM_ID, versionId, USER_A],
    );
    const result = await processDocumentExtractJob(
      { db: h.db },
      {
        documentVersionId: versionId,
        teamId: TEAM_ID,
        correctionAttemptId: attemptId,
      },
      h.io,
    );
    expect(result).toMatchObject({ skipped: true, reason: 'already_processed' });
    expect(h.fetchBlob).not.toHaveBeenCalled();
  });
});
