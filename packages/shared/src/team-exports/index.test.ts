import { PGlite } from '@electric-sql/pglite';
import { type Db } from '@timeline/db';
import { expect } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';
import { drizzle } from 'drizzle-orm/pglite';
import JSZip from 'jszip';

import { buildTeamExportArchive } from '#src/team-exports/index.js';
import { applyDbMigrations } from '#src/test/pglite.js';
type AnyDb = Db;

const TEAM_ID = '11111111-1111-1111-1111-111111111111';
const OWNER_ID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const OTHER_ID = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const TEAM_EVENT_ID = '22222222-2222-2222-2222-222222222222';
const PRIVATE_EVENT_ID = '33333333-3333-3333-3333-333333333333';
const SOURCE_OWNED_EVENT_ID = '33333333-3333-3333-3333-333333333334';
const OWNERLESS_PRIVATE_EVENT_ID = '33333333-3333-3333-3333-333333333335';
const DOC_ID = '44444444-4444-4444-4444-444444444444';
const PRIVATE_DOC_ID = '55555555-5555-5555-5555-555555555555';
const FOLDER_ID = '77777777-7777-7777-7777-777777777777';
const PRIVATE_FOLDER_ID = '88888888-8888-8888-8888-888888888888';
const MEETING_ID = '99999999-0000-0000-0000-000000000001';
const PRIVATE_MEETING_ID = '99999999-0000-0000-0000-000000000002';
const CALENDAR_EVENT_ID = 'aaaaaaaa-0000-0000-0000-000000000001';
const PRIVATE_CALENDAR_EVENT_ID = 'aaaaaaaa-0000-0000-0000-000000000002';
const PROJECT_ID = 'cccccccc-0000-4000-8000-000000000001';
const TASK_ID = 'cccccccc-0000-4000-8000-000000000002';

async function seed(pg: PGlite): Promise<void> {
  await pg.exec(`
    INSERT INTO teams (id, slug, name) VALUES ('${TEAM_ID}', 't', 'Test Team');
    INSERT INTO users (id, email) VALUES
      ('${OWNER_ID}', 'owner@test.local'),
      ('${OTHER_ID}', 'other@test.local');
    INSERT INTO team_members (team_id, user_id, role) VALUES
      ('${TEAM_ID}', '${OWNER_ID}', 'owner'),
      ('${TEAM_ID}', '${OTHER_ID}', 'member');
    INSERT INTO entities (id, team_id, type, canonical_name, status) VALUES
      ('${PROJECT_ID}', '${TEAM_ID}', 'project', 'Export project', 'active'),
      ('${TASK_ID}', '${TEAM_ID}', 'task', 'Export task', 'todo');
    INSERT INTO entity_relationships (team_id, from_entity_id, to_entity_id, kind)
      VALUES ('${TEAM_ID}', '${TASK_ID}', '${PROJECT_ID}', 'child');

    INSERT INTO raw_events (
      id, team_id, author_user_id, visibility_owner_user_id, source, content_text,
      content_audio_url, visibility, source_metadata
    ) VALUES
      (
        '${TEAM_EVENT_ID}', '${TEAM_ID}', '${OWNER_ID}', '${OWNER_ID}', 'email', 'visible event',
        'audio/team.ogg', 'team',
        '{"attachments":[{"kind":"metadata_kind","filename":"deck.pdf","bucket":"attachments","key":"email/deck.pdf","size_bytes":10,"content_type":"application/pdf"}]}'::jsonb
      ),
      (
        '${PRIVATE_EVENT_ID}', '${TEAM_ID}', '${OTHER_ID}', '${OTHER_ID}', 'web', 'hidden event',
        'audio/private.ogg', 'private',
        '{"attachments":[{"filename":"hidden.pdf","bucket":"attachments","key":"email/hidden.pdf","size_bytes":20,"content_type":"application/pdf"}]}'::jsonb
      ),
      (
        '${SOURCE_OWNED_EVENT_ID}', '${TEAM_ID}', '${OTHER_ID}', '${OWNER_ID}', 'integration',
        'source-owned event', null, 'private', '{}'::jsonb
      ),
      (
        '${OWNERLESS_PRIVATE_EVENT_ID}', '${TEAM_ID}', null, null, 'email',
        'ownerless private event', null, 'private', '{}'::jsonb
      );

    INSERT INTO facts (team_id, raw_event_id, statement, confidence, model_version) VALUES
      ('${TEAM_ID}', '${TEAM_EVENT_ID}', 'visible fact', 0.9, 'test'),
      ('${TEAM_ID}', '${PRIVATE_EVENT_ID}', 'hidden fact', 0.9, 'test');

    INSERT INTO documents (id, team_id, name, owner_user_id, visibility) VALUES
      ('${DOC_ID}', '${TEAM_ID}', 'Visible.pdf', '${OWNER_ID}', 'team'),
      ('${PRIVATE_DOC_ID}', '${TEAM_ID}', 'Private.pdf', '${OTHER_ID}', 'private');
    INSERT INTO document_versions (team_id, document_id, version, object_key, uploaded_by_user_id)
      VALUES
        ('${TEAM_ID}', '${DOC_ID}', 1, 'docs/visible.pdf', '${OWNER_ID}'),
        ('${TEAM_ID}', '${PRIVATE_DOC_ID}', 1, 'docs/private.pdf', '${OTHER_ID}');

    INSERT INTO folders (id, team_id, name, owner_user_id, visibility) VALUES
      ('${FOLDER_ID}', '${TEAM_ID}', 'Visible folder', '${OWNER_ID}', 'team'),
      ('${PRIVATE_FOLDER_ID}', '${TEAM_ID}', 'Private folder', '${OTHER_ID}', 'private');

    INSERT INTO meetings (
      id, team_id, created_by_user_id, platform, meeting_url, title, default_visibility
    ) VALUES
      (
        '${MEETING_ID}', '${TEAM_ID}', '${OWNER_ID}', 'meet',
        'https://meet.test/visible', 'Visible meeting', 'team'
      ),
      (
        '${PRIVATE_MEETING_ID}', '${TEAM_ID}', '${OTHER_ID}', 'meet',
        'https://meet.test/private', 'Private meeting', 'private'
      );

    INSERT INTO calendar_events (
      id, team_id, created_by_user_id, title, start_at, end_at, visibility
    ) VALUES
      (
        '${CALENDAR_EVENT_ID}', '${TEAM_ID}', '${OWNER_ID}', 'Visible calendar',
        '2026-05-27T10:00:00.000Z', '2026-05-27T11:00:00.000Z', 'team'
      ),
      (
        '${PRIVATE_CALENDAR_EVENT_ID}', '${TEAM_ID}', '${OTHER_ID}', 'Private calendar',
        '2026-05-27T12:00:00.000Z', '2026-05-27T13:00:00.000Z', 'private'
      );

    INSERT INTO meeting_transcript_chunks (
      meeting_id, team_id, speaker, text, start_ms, end_ms, raw_event_id
    ) VALUES
      (
        '${MEETING_ID}', '${TEAM_ID}', 'Alice', 'visible live chunk',
        0, 1000, null
      ),
      (
        '${PRIVATE_MEETING_ID}', '${TEAM_ID}', 'Bob', 'hidden live chunk',
        0, 1000, null
      );

    INSERT INTO integrations (
      team_id, connected_by_user_id, provider, display_name, external_account_id,
      auth_secret_ciphertext, auth_secret_iv, auth_secret_tag
    ) VALUES (
      '${TEAM_ID}', '${OWNER_ID}', 'github', 'GitHub', 'installation-1',
      decode('aaaa', 'hex'), decode('bbbbbbbbbbbbbbbbbbbbbbbb', 'hex'), decode('cccccccccccccccccccccccccccccccc', 'hex')
    );
    INSERT INTO integrations (team_id, provider, display_name)
    VALUES ('${TEAM_ID}', 'mcp', 'Retired integration');
    INSERT INTO mcp_servers (
      team_id, added_by_user_id, name, url, auth_type,
      auth_config_ciphertext, auth_config_iv, auth_config_tag
    ) VALUES (
      '${TEAM_ID}', '${OWNER_ID}', 'MCP', 'https://mcp.test', 'bearer',
      decode('dddd', 'hex'), decode('eeeeeeeeeeeeeeeeeeeeeeee', 'hex'), decode('ffffffffffffffffffffffffffffffff', 'hex')
    );
  `);
}

function parseJsonl<T = Record<string, unknown>>(body: string): T[] {
  return body
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T);
}

async function zipText(zip: JSZip, name: string): Promise<string> {
  const file = zip.file(name);
  if (!file) throw new Error(`Missing ${name}`);
  return file.async('string');
}

describe('team export archive', () => {
  let pg: PGlite;
  let db: AnyDb;

  beforeEach(async () => {
    pg = new PGlite();
    await applyDbMigrations(pg);
    db = drizzle(pg) as unknown as AnyDb;
    await seed(pg);
  });

  afterEach(async () => {
    await pg.close();
  });

  it('exports visible data, redacts secrets, and records omitted private rows', async () => {
    const signed: string[] = [];
    const archive: Uint8Array[] = [];
    const result = await buildTeamExportArchive({
      db,
      teamExportId: '66666666-6666-6666-6666-666666666666',
      teamId: TEAM_ID,
      requestedByUserId: OWNER_ID,
      buckets: {
        attachments: 'attachments',
        audio: 'audio',
        documents: 'documents',
      },
      signFileUrl(input) {
        signed.push(`${input.bucket}/${input.key}/${input.ttlSec}`);
        return Promise.resolve(`https://signed.test/${input.bucket}/${input.key}`);
      },
      async writeArchive(body) {
        for await (const chunk of body) archive.push(chunk);
      },
      now: new Date('2026-05-27T00:00:00.000Z'),
    });

    const zip = await JSZip.loadAsync(Buffer.concat(archive));
    const rawEvents = parseJsonl(await zipText(zip, 'raw_events.jsonl'));
    expect(rawEvents.map((row) => row.id)).toEqual([TEAM_EVENT_ID, SOURCE_OWNED_EVENT_ID]);

    const facts = parseJsonl(await zipText(zip, 'facts.jsonl'));
    expect(facts.map((row) => row.statement)).toEqual(['visible fact']);

    const docs = parseJsonl(await zipText(zip, 'documents.jsonl'));
    expect(docs.map((row) => row.id)).toEqual([DOC_ID]);

    const folders = parseJsonl(await zipText(zip, 'folders.jsonl'));
    expect(folders.map((row) => row.id)).toEqual([FOLDER_ID]);

    const meetings = parseJsonl(await zipText(zip, 'meetings.jsonl'));
    expect(meetings.map((row) => row.id)).toEqual([MEETING_ID]);

    const meetingChunks = parseJsonl(await zipText(zip, 'meeting_transcript_chunks.jsonl'));
    expect(meetingChunks.map((row) => row.text)).toEqual(['visible live chunk']);

    const calendarEvents = parseJsonl(await zipText(zip, 'calendar_events.jsonl'));
    expect(calendarEvents.map((row) => row.id)).toEqual([CALENDAR_EVENT_ID]);

    const relationships = parseJsonl(await zipText(zip, 'entity_relationships.jsonl'));
    expect(relationships).toEqual([
      expect.objectContaining({
        teamId: TEAM_ID,
        fromEntityId: TASK_ID,
        toEntityId: PROJECT_ID,
        kind: 'child',
      }),
    ]);

    const fileRows = parseJsonl(await zipText(zip, 'files.jsonl'));
    expect(fileRows.map((row) => row.kind)).toEqual([
      'document_version',
      'raw_event_audio',
      'email_attachment',
    ]);
    expect(signed).toHaveLength(3);
    expect(result.signedFileCount).toBe(3);

    const integrations = parseJsonl(await zipText(zip, 'integrations.jsonl'));
    expect(integrations.some((row) => row.kind === 'mcp_server' || row.provider === 'mcp')).toBe(
      false,
    );
    const serializedIntegrations = JSON.stringify(integrations);
    expect(serializedIntegrations).not.toContain('authSecretCiphertext');
    expect(serializedIntegrations).not.toContain('authConfigCiphertext');
    expect(integrations.filter((row) => row.secrets_omitted === true)).toHaveLength(1);

    const manifest = JSON.parse(await zipText(zip, 'manifest.json')) as {
      files: Record<string, { rows?: number; bytes?: number }>;
      omissions: Record<string, number>;
    };
    expect(Object.keys(zip.files)).toEqual([...Object.keys(manifest.files), 'manifest.json']);
    for (const [name, written] of Object.entries(manifest.files)) {
      const body = await zipText(zip, name);
      expect(written.bytes).toBe(Buffer.byteLength(body));
      if (written.rows !== undefined) expect(written.rows).toBe(parseJsonl(body).length);
    }
    expect(manifest.omissions.raw_events).toBe(2);
    expect(manifest.omissions.facts).toBe(1);
    expect(manifest.omissions.folders).toBe(1);
    expect(manifest.omissions.documents).toBe(1);
    expect(manifest.omissions.document_versions).toBe(1);
    expect(manifest.omissions.meetings).toBe(1);
    expect(manifest.omissions.calendar_events).toBe(1);
    expect(manifest.omissions.files).toBe(3);
    expect(manifest.omissions.integration_secrets).toBe(1);
  });
});
