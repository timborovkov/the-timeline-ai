import { Readable } from 'node:stream';

import {
  auditLog,
  calendarEvents,
  documentVersions,
  documents,
  entities,
  entityRelationships,
  facts,
  folders,
  integrationAuditLog,
  integrationSelections,
  integrationSyncState,
  integrations,
  mcpOutboundKeys,
  meetingTranscriptChunks,
  meetings,
  objectChanges,
  objectNotes,
  rawEvents,
  taskCategoryAssignments,
  type Db,
} from '@timeline/db';
import {
  and,
  asc,
  count,
  eq,
  inArray,
  isNull,
  ne,
  notInArray,
  or,
  sql,
  type InferSelectModel,
  type SQL,
} from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';

import { zipStream, type ZipEntry } from '#src/team-exports/zip-stream.js';
import { rawEventHiddenFromUser, rawEventVisibleToUser } from '#src/visibility.js';

const EXPORT_TTL_SEC = 24 * 60 * 60;
const EXPORT_PAGE_SIZE = 500;
const EXPORT_ID_PAGE_SIZE = 50_000;

export interface ExportBuckets {
  attachments: string;
  audio: string;
  documents: string;
}

export interface SignedFileUrlInput {
  bucket: string;
  key: string;
  ttlSec: number;
}

export interface BuildTeamExportArchiveInput {
  db: Db;
  teamExportId: string;
  teamId: string;
  requestedByUserId: string;
  buckets: ExportBuckets;
  signFileUrl: (input: SignedFileUrlInput) => Promise<string>;
  /** Consumes the archive as it is produced; nothing holds the whole file. */
  writeArchive: (body: AsyncIterable<Uint8Array>) => Promise<void>;
  now?: Date;
}

export interface BuildTeamExportArchiveResult {
  manifest: TeamExportManifest;
  omissions: TeamExportOmissions;
  signedFileCount: number;
}

export interface TeamExportManifest {
  export_id: string;
  team_id: string;
  requested_by_user_id: string;
  generated_at: string;
  expires_at: string;
  format_version: 1;
  files: Record<string, { rows?: number; bytes?: number }>;
  omissions: TeamExportOmissions;
}

export interface TeamExportOmissions {
  raw_events: number;
  facts: number;
  folders: number;
  documents: number;
  document_versions: number;
  meetings: number;
  calendar_events: number;
  files: number;
  integration_secrets: number;
}

type JsonRow = Record<string, unknown>;

function visibleRawEventFilter(teamId: string, userId: string) {
  return and(
    eq(rawEvents.teamId, teamId),
    sql`COALESCE(${rawEvents.sourceMetadata} ->> 'deleted', 'false') <> 'true'`,
    rawEventVisibleToUser(userId),
  );
}

function hiddenRawEventFilter(teamId: string, userId: string) {
  return and(
    eq(rawEvents.teamId, teamId),
    sql`COALESCE(${rawEvents.sourceMetadata} ->> 'deleted', 'false') <> 'true'`,
    rawEventHiddenFromUser(userId),
  );
}

function visibleDocumentFilter(teamId: string, userId: string) {
  return and(
    eq(documents.teamId, teamId),
    isNull(documents.deletedAt),
    or(
      eq(documents.visibility, 'team'),
      and(eq(documents.visibility, 'private'), eq(documents.ownerUserId, userId)),
      and(
        eq(documents.visibility, 'specific_users'),
        sql`${userId}::uuid = ANY(${documents.visibilityUserIds})`,
      ),
    ),
  );
}

function hiddenDocumentFilter(teamId: string, userId: string) {
  return and(
    eq(documents.teamId, teamId),
    isNull(documents.deletedAt),
    or(
      and(
        eq(documents.visibility, 'private'),
        sql`${documents.ownerUserId} IS DISTINCT FROM ${userId}::uuid`,
      ),
      and(
        eq(documents.visibility, 'specific_users'),
        sql`NOT (${userId}::uuid = ANY(COALESCE(${documents.visibilityUserIds}, ARRAY[]::uuid[])))`,
      ),
    ),
  );
}

function visibleFolderFilter(teamId: string, userId: string) {
  return and(
    eq(folders.teamId, teamId),
    isNull(folders.deletedAt),
    or(
      eq(folders.visibility, 'team'),
      and(eq(folders.visibility, 'private'), eq(folders.ownerUserId, userId)),
      and(
        eq(folders.visibility, 'specific_users'),
        sql`${userId}::uuid = ANY(${folders.visibilityUserIds})`,
      ),
    ),
  );
}

function hiddenFolderFilter(teamId: string, userId: string) {
  return and(
    eq(folders.teamId, teamId),
    isNull(folders.deletedAt),
    or(
      and(
        eq(folders.visibility, 'private'),
        sql`${folders.ownerUserId} IS DISTINCT FROM ${userId}::uuid`,
      ),
      and(
        eq(folders.visibility, 'specific_users'),
        sql`NOT (${userId}::uuid = ANY(COALESCE(${folders.visibilityUserIds}, ARRAY[]::uuid[])))`,
      ),
    ),
  );
}

function visibleMeetingFilter(teamId: string, userId: string) {
  return and(
    eq(meetings.teamId, teamId),
    or(
      eq(meetings.defaultVisibility, 'team'),
      and(eq(meetings.defaultVisibility, 'private'), eq(meetings.createdByUserId, userId)),
      and(
        eq(meetings.defaultVisibility, 'specific_users'),
        sql`${userId}::uuid = ANY(${meetings.visibilityUserIds})`,
      ),
    ),
  );
}

function hiddenMeetingFilter(teamId: string, userId: string) {
  return and(
    eq(meetings.teamId, teamId),
    or(
      and(
        eq(meetings.defaultVisibility, 'private'),
        sql`${meetings.createdByUserId} IS DISTINCT FROM ${userId}::uuid`,
      ),
      and(
        eq(meetings.defaultVisibility, 'specific_users'),
        sql`NOT (${userId}::uuid = ANY(COALESCE(${meetings.visibilityUserIds}, ARRAY[]::uuid[])))`,
      ),
    ),
  );
}

function visibleCalendarEventFilter(teamId: string, userId: string) {
  return and(
    eq(calendarEvents.teamId, teamId),
    isNull(calendarEvents.deletedAt),
    or(
      eq(calendarEvents.visibility, 'team'),
      and(eq(calendarEvents.visibility, 'private'), eq(calendarEvents.createdByUserId, userId)),
      and(
        eq(calendarEvents.visibility, 'specific_users'),
        sql`${userId}::uuid = ANY(${calendarEvents.visibilityUserIds})`,
      ),
    ),
  );
}

function hiddenCalendarEventFilter(teamId: string, userId: string) {
  return and(
    eq(calendarEvents.teamId, teamId),
    isNull(calendarEvents.deletedAt),
    or(
      and(
        eq(calendarEvents.visibility, 'private'),
        sql`${calendarEvents.createdByUserId} IS DISTINCT FROM ${userId}::uuid`,
      ),
      and(
        eq(calendarEvents.visibility, 'specific_users'),
        sql`NOT (${userId}::uuid = ANY(COALESCE(${calendarEvents.visibilityUserIds}, ARRAY[]::uuid[])))`,
      ),
    ),
  );
}

function jsonl(rows: unknown[]): string {
  if (rows.length === 0) return '';
  return `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`;
}

function omitKeys(row: Record<string, unknown>, keys: string[]): JsonRow {
  const out: JsonRow = {};
  for (const [key, value] of Object.entries(row)) {
    if (!keys.includes(key)) out[key] = value;
  }
  return out;
}

/**
 * Reads a table in stable order, one page at a time. Row ids are listed in far
 * larger steps than rows are read, because each step repeats the whole filter
 * and sort. The position is carried as text because a JS Date drops the
 * microseconds Postgres sorts by.
 */
async function* pagedRows<T extends PgTable & { id: PgColumn }>(
  db: Db,
  table: T,
  orderedBy: PgColumn,
  where: SQL | undefined,
): AsyncGenerator<InferSelectModel<T>[]> {
  const source: PgTable = table;
  let after: { at: string; id: string } | null = null;
  for (;;) {
    const listed: { at: string; id: string }[] = await db
      .select({ at: sql<string>`${orderedBy}::text`, id: sql<string>`${table.id}` })
      .from(source)
      .where(
        and(
          where,
          after
            ? sql`(${orderedBy}, ${table.id}) > (${after.at}::timestamptz, ${after.id}::uuid)`
            : undefined,
        ),
      )
      .orderBy(asc(orderedBy), asc(table.id))
      .limit(EXPORT_ID_PAGE_SIZE);
    for (let start = 0; start < listed.length; start += EXPORT_PAGE_SIZE) {
      const ids = listed.slice(start, start + EXPORT_PAGE_SIZE).map((entry) => entry.id);
      const rows = await db
        .select()
        .from(source)
        .where(and(where, inArray(table.id, ids)))
        .orderBy(asc(orderedBy), asc(table.id));
      yield rows as InferSelectModel<T>[];
    }
    after = listed.at(-1) ?? null;
    if (!after || listed.length < EXPORT_ID_PAGE_SIZE) return;
  }
}

function attachmentRecords(event: { id: string; sourceMetadata: unknown }): JsonRow[] {
  const metadata = event.sourceMetadata;
  if (!metadata || typeof metadata !== 'object' || !('attachments' in metadata)) return [];
  const attachments = (metadata as { attachments?: unknown }).attachments;
  if (!Array.isArray(attachments)) return [];
  return attachments.flatMap((attachment) => {
    if (!attachment || typeof attachment !== 'object') return [];
    const record = attachment as Record<string, unknown>;
    if (record.upload_failed === true || typeof record.key !== 'string') return [];
    if (record.bucket !== 'attachments' && record.bucket !== 'audio') return [];
    return [{ ...record, raw_event_id: event.id }];
  });
}

export async function buildTeamExportArchive(
  input: BuildTeamExportArchiveInput,
): Promise<BuildTeamExportArchiveResult> {
  const { db, teamId, requestedByUserId: userId } = input;
  const now = input.now ?? new Date();
  const expiresAt = new Date(now.getTime() + EXPORT_TTL_SEC * 1000);
  const entries: ZipEntry[] = [];
  const files: TeamExportManifest['files'] = {};

  // Entries are read strictly in order, and none starts before the last ends.
  const addFile = (name: string, body: AsyncIterable<Uint8Array>) => {
    entries.push({ name, body });
  };
  const addJsonl = (name: string, pages: AsyncIterable<unknown[]>) => {
    const written = { rows: 0, bytes: 0 };
    files[name] = written;
    addFile(
      name,
      (async function* () {
        for await (const page of pages) {
          const body = Buffer.from(jsonl(page));
          written.rows += page.length;
          written.bytes += body.byteLength;
          yield body;
        }
      })(),
    );
  };

  const visibleEvents = visibleRawEventFilter(teamId, userId);
  const visibleVersions = and(
    eq(documentVersions.teamId, teamId),
    inArray(
      documentVersions.documentId,
      db.select({ id: documents.id }).from(documents).where(visibleDocumentFilter(teamId, userId)),
    ),
  );
  const taskTypes = ['task', 'follow_up'] as const;

  addJsonl('raw_events.jsonl', pagedRows(db, rawEvents, rawEvents.occurredAt, visibleEvents));
  addJsonl(
    'facts.jsonl',
    pagedRows(
      db,
      facts,
      facts.extractedAt,
      and(
        eq(facts.teamId, teamId),
        inArray(
          facts.rawEventId,
          db.select({ id: rawEvents.id }).from(rawEvents).where(visibleEvents),
        ),
      ),
    ),
  );
  addJsonl(
    'objects.jsonl',
    pagedRows(
      db,
      entities,
      entities.createdAt,
      and(eq(entities.teamId, teamId), notInArray(entities.type, [...taskTypes])),
    ),
  );
  addJsonl(
    'tasks.jsonl',
    pagedRows(
      db,
      entities,
      entities.createdAt,
      and(eq(entities.teamId, teamId), inArray(entities.type, [...taskTypes])),
    ),
  );
  addJsonl(
    'object_notes.jsonl',
    pagedRows(
      db,
      objectNotes,
      objectNotes.createdAt,
      and(eq(objectNotes.teamId, teamId), isNull(objectNotes.deletedAt)),
    ),
  );
  addJsonl(
    'object_changes.jsonl',
    pagedRows(db, objectChanges, objectChanges.changedAt, eq(objectChanges.teamId, teamId)),
  );
  addJsonl(
    'task_category_assignments.jsonl',
    pagedRows(
      db,
      taskCategoryAssignments,
      taskCategoryAssignments.createdAt,
      eq(taskCategoryAssignments.teamId, teamId),
    ),
  );
  addJsonl(
    'entity_relationships.jsonl',
    pagedRows(
      db,
      entityRelationships,
      entityRelationships.createdAt,
      eq(entityRelationships.teamId, teamId),
    ),
  );
  addJsonl(
    'documents.jsonl',
    pagedRows(db, documents, documents.createdAt, visibleDocumentFilter(teamId, userId)),
  );
  addJsonl(
    'folders.jsonl',
    pagedRows(db, folders, folders.createdAt, visibleFolderFilter(teamId, userId)),
  );
  addJsonl(
    'document_versions.jsonl',
    pagedRows(db, documentVersions, documentVersions.createdAt, visibleVersions),
  );
  addJsonl(
    'meetings.jsonl',
    pagedRows(db, meetings, meetings.createdAt, visibleMeetingFilter(teamId, userId)),
  );
  addJsonl(
    'meeting_transcript_chunks.jsonl',
    pagedRows(
      db,
      meetingTranscriptChunks,
      meetingTranscriptChunks.createdAt,
      and(
        eq(meetingTranscriptChunks.teamId, teamId),
        inArray(
          meetingTranscriptChunks.meetingId,
          db.select({ id: meetings.id }).from(meetings).where(visibleMeetingFilter(teamId, userId)),
        ),
      ),
    ),
  );
  addJsonl(
    'calendar_events.jsonl',
    pagedRows(
      db,
      calendarEvents,
      calendarEvents.createdAt,
      visibleCalendarEventFilter(teamId, userId),
    ),
  );

  let integrationSecrets = 0;
  addJsonl(
    'integrations.jsonl',
    (async function* () {
      const connected = and(eq(integrations.teamId, teamId), ne(integrations.provider, 'mcp'));
      const connectedIds = db.select({ id: integrations.id }).from(integrations).where(connected);
      const integrationRows = await db
        .select()
        .from(integrations)
        .where(connected)
        .orderBy(asc(integrations.createdAt), asc(integrations.id));
      integrationSecrets += integrationRows.filter((row) => row.authSecretCiphertext).length;
      yield integrationRows.map((row) => ({
        kind: 'integration',
        ...omitKeys(row, ['authSecretCiphertext', 'authSecretIv', 'authSecretTag']),
        secrets_omitted: Boolean(row.authSecretCiphertext),
      }));
      const syncRows = await db
        .select()
        .from(integrationSyncState)
        .where(inArray(integrationSyncState.integrationId, connectedIds));
      yield syncRows.map((row) => ({ kind: 'integration_sync_state', ...row }));
      const selectionRows = await db
        .select()
        .from(integrationSelections)
        .where(inArray(integrationSelections.integrationId, connectedIds));
      yield selectionRows.map((row) => ({ kind: 'integration_selection', ...row }));
      const outboundKeyRows = await db
        .select()
        .from(mcpOutboundKeys)
        .where(eq(mcpOutboundKeys.teamId, teamId))
        .orderBy(asc(mcpOutboundKeys.createdAt), asc(mcpOutboundKeys.id));
      integrationSecrets += outboundKeyRows.length;
      yield outboundKeyRows.map((row) => ({
        kind: 'mcp_outbound_key',
        ...omitKeys(row, ['keyHash']),
        key_hash_omitted: true,
      }));
    })(),
  );

  addJsonl(
    'audit_log.jsonl',
    (async function* () {
      for await (const page of pagedRows(
        db,
        auditLog,
        auditLog.createdAt,
        eq(auditLog.teamId, teamId),
      ))
        yield page.map((row) => ({ kind: 'trust_audit', ...row }));
      for await (const page of pagedRows(
        db,
        integrationAuditLog,
        integrationAuditLog.createdAt,
        eq(integrationAuditLog.teamId, teamId),
      ))
        yield page.map((row) => ({
          kind: 'integration_audit',
          integration_audit_kind: row.kind,
          ...omitKeys(row, ['kind']),
        }));
    })(),
  );

  let signedFileCount = 0;
  const signedUrl = async (bucket: string, key: string) => {
    signedFileCount += 1;
    return input.signFileUrl({ bucket, key, ttlSec: EXPORT_TTL_SEC });
  };
  addJsonl(
    'files.jsonl',
    (async function* () {
      for await (const page of pagedRows(
        db,
        documentVersions,
        documentVersions.createdAt,
        visibleVersions,
      )) {
        const rows: JsonRow[] = [];
        for (const version of page) {
          rows.push({
            kind: 'document_version',
            document_id: version.documentId,
            document_version_id: version.id,
            bucket: input.buckets.documents,
            key: version.objectKey,
            url: await signedUrl(input.buckets.documents, version.objectKey),
            expires_at: expiresAt.toISOString(),
          });
        }
        yield rows;
      }
      for await (const page of pagedRows(
        db,
        rawEvents,
        rawEvents.occurredAt,
        and(visibleEvents, hasStoredFile),
      )) {
        const rows: JsonRow[] = [];
        for (const event of page) {
          if (event.contentAudioUrl) {
            rows.push({
              kind: 'raw_event_audio',
              raw_event_id: event.id,
              bucket: input.buckets.audio,
              key: event.contentAudioUrl,
              url: await signedUrl(input.buckets.audio, event.contentAudioUrl),
              expires_at: expiresAt.toISOString(),
            });
          }
          for (const attachment of attachmentRecords(event)) {
            const bucket =
              attachment.bucket === 'audio' ? input.buckets.audio : input.buckets.attachments;
            rows.push({
              ...attachment,
              kind: 'email_attachment',
              bucket,
              url: await signedUrl(bucket, String(attachment.key)),
              expires_at: expiresAt.toISOString(),
            });
          }
        }
        yield rows;
      }
    })(),
  );

  const readme = [
    'The Timeline team export',
    '',
    'This archive contains JSON/JSONL data visible to the admin who requested it.',
    'Private or restricted records the requester could not already see are omitted.',
    'Binary files are not embedded. files.jsonl contains signed URLs that expire after 24 hours.',
    'Integration OAuth tokens, bearer keys, auth headers, and encrypted secrets are never exported in plaintext.',
    '',
  ].join('\n');
  const readmeBody = Buffer.from(readme);
  addFile('README.txt', Readable.from([readmeBody]));
  files['README.txt'] = { bytes: readmeBody.byteLength };

  const manifest: TeamExportManifest = {
    export_id: input.teamExportId,
    team_id: teamId,
    requested_by_user_id: userId,
    generated_at: now.toISOString(),
    expires_at: expiresAt.toISOString(),
    format_version: 1,
    files,
    omissions: await countOmissions(db, teamId, userId),
  };
  // Last entry: the row, byte and secret counts are only final once the rest is written.
  addFile(
    'manifest.json',
    Readable.from(
      (function* () {
        manifest.omissions.integration_secrets = integrationSecrets;
        const body = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
        yield body;
        files['manifest.json'] = { bytes: body.byteLength };
      })(),
    ),
  );

  await input.writeArchive(zipStream(entries, now));
  return { manifest, omissions: manifest.omissions, signedFileCount };
}

const hasStoredFile = sql`(${rawEvents.contentAudioUrl} IS NOT NULL OR ${rawEvents.sourceMetadata} -> 'attachments' IS NOT NULL)`;

async function countOmissions(
  db: Db,
  teamId: string,
  userId: string,
): Promise<TeamExportOmissions> {
  const hiddenEvents = hiddenRawEventFilter(teamId, userId);
  const hiddenDocuments = hiddenDocumentFilter(teamId, userId);
  const total = async (query: PromiseLike<{ value: number }[]>) => (await query)[0]?.value ?? 0;
  const [
    rawEventCount,
    factCount,
    folderCount,
    documentCount,
    versionCount,
    meetingCount,
    calendarCount,
  ] = await Promise.all([
    total(db.select({ value: count() }).from(rawEvents).where(hiddenEvents)),
    total(
      db
        .select({ value: count() })
        .from(facts)
        .innerJoin(rawEvents, eq(facts.rawEventId, rawEvents.id))
        .where(hiddenEvents),
    ),
    total(db.select({ value: count() }).from(folders).where(hiddenFolderFilter(teamId, userId))),
    total(db.select({ value: count() }).from(documents).where(hiddenDocuments)),
    total(
      db
        .select({ value: count() })
        .from(documentVersions)
        .innerJoin(documents, eq(documentVersions.documentId, documents.id))
        .where(hiddenDocuments),
    ),
    total(db.select({ value: count() }).from(meetings).where(hiddenMeetingFilter(teamId, userId))),
    total(
      db
        .select({ value: count() })
        .from(calendarEvents)
        .where(hiddenCalendarEventFilter(teamId, userId)),
    ),
  ]);
  let hiddenFiles = versionCount;
  for await (const page of pagedRows(
    db,
    rawEvents,
    rawEvents.occurredAt,
    and(hiddenEvents, hasStoredFile),
  ))
    for (const event of page)
      hiddenFiles += (event.contentAudioUrl ? 1 : 0) + attachmentRecords(event).length;
  return {
    raw_events: rawEventCount,
    facts: factCount,
    folders: folderCount,
    documents: documentCount,
    document_versions: versionCount,
    meetings: meetingCount,
    calendar_events: calendarCount,
    files: hiddenFiles,
    integration_secrets: 0,
  };
}

export function buildTeamExportObjectKey(teamId: string, teamExportId: string): string {
  return `team-exports/${teamId}/${teamExportId}.zip`;
}
