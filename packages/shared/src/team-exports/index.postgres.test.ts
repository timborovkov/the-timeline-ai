import { expect } from '@timeline/test-support';
import { afterAll, beforeAll, describe, it } from 'bun:test';
import JSZip from 'jszip';

import { buildTeamExportArchive } from '#src/team-exports/index.js';
import { createPostgresFixture } from '#src/test/postgres.js';

const TEAM_ID = '11111111-1111-4111-8111-111111111111';
const OWNER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
// Postgres accepts at most 65,535 bound values in one statement.
const EVENT_COUNT = 66_000;

let fixture: Awaited<ReturnType<typeof createPostgresFixture>>;

beforeAll(async () => {
  fixture = await createPostgresFixture();
  await fixture.exec(`
    INSERT INTO teams (id, slug, name) VALUES ('${TEAM_ID}', 'large', 'Large team');
    INSERT INTO users (id, email) VALUES ('${OWNER_ID}', 'owner@test.local');
    INSERT INTO team_members (team_id, user_id, role) VALUES ('${TEAM_ID}', '${OWNER_ID}', 'owner');
    INSERT INTO raw_events (team_id, author_user_id, visibility_owner_user_id, source, content_text, visibility, occurred_at)
      SELECT '${TEAM_ID}', '${OWNER_ID}', '${OWNER_ID}', 'web', 'event ' || n, 'team',
        timestamptz '2026-05-01 00:00:00.000001+00' + (n / 700) * interval '1 microsecond'
      FROM generate_series(1, ${EVENT_COUNT}) AS n;
    INSERT INTO facts (team_id, raw_event_id, statement, confidence, model_version)
      SELECT team_id, id, content_text, 0.9, 'test' FROM raw_events;
    ANALYZE raw_events, facts;
  `);
}, 180_000);

afterAll(async () => {
  await fixture.close();
});

describe('team export of a large workspace', () => {
  it('exports every event and fact once', async () => {
    const chunks: Uint8Array[] = [];
    const { manifest } = await buildTeamExportArchive({
      db: fixture.db,
      teamExportId: '66666666-6666-4666-8666-666666666666',
      teamId: TEAM_ID,
      requestedByUserId: OWNER_ID,
      buckets: { attachments: 'attachments', audio: 'audio', documents: 'documents' },
      signFileUrl: ({ key }) => Promise.resolve(key),
      async writeArchive(body) {
        for await (const chunk of body) chunks.push(chunk);
      },
    });

    expect(manifest.files['raw_events.jsonl']?.rows).toBe(EVENT_COUNT);
    expect(manifest.files['facts.jsonl']?.rows).toBe(EVENT_COUNT);
    const zip = await JSZip.loadAsync(Buffer.concat(chunks));
    const body = (await zip.file('raw_events.jsonl')?.async('string')) ?? '';
    const ids = body
      .trim()
      .split('\n')
      .map((line) => (JSON.parse(line) as { id: string }).id);
    expect(new Set(ids).size).toBe(EVENT_COUNT);
  }, 180_000);
});
