import { PGlite } from '@electric-sql/pglite';
import { auditLog, type Db, teamExports } from '@timeline/db';
import {
  buildTeamExportObjectKey,
  type BuildTeamExportArchiveInput,
  type TeamExportManifest,
} from '@timeline/shared';
import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';

import { applyDbMigrations } from '#src/test/pglite.js';
import {
  deleteExpiredTeamExportArchives,
  processTeamExportJob,
  type TeamExportWorkerIO,
} from '#src/workers/teamExport.js';
const TEAM_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const EXPORT_ID = '33333333-3333-4333-8333-333333333333';

type TestDb = ReturnType<typeof drizzle>;

function manifest(expiresAt = '2026-07-02T12:00:00.000Z'): TeamExportManifest {
  return {
    export_id: EXPORT_ID,
    team_id: TEAM_ID,
    requested_by_user_id: USER_ID,
    generated_at: '2026-07-01T12:00:00.000Z',
    expires_at: expiresAt,
    format_version: 1,
    files: {
      'manifest.json': { bytes: 256 },
      'raw-events.json': { rows: 1, bytes: 512 },
    },
    omissions: {
      raw_events: 0,
      facts: 0,
      folders: 0,
      documents: 0,
      document_versions: 0,
      meetings: 0,
      calendar_events: 0,
      files: 0,
      integration_secrets: 0,
    },
  };
}

async function* zipBytes() {
  yield await Promise.resolve(Buffer.from('zip-bytes'));
}

function buildsArchive(built: TeamExportManifest) {
  return vi.fn(async (input: BuildTeamExportArchiveInput) => {
    await input.writeArchive(zipBytes());
    return { manifest: built, omissions: built.omissions, signedFileCount: 2 };
  });
}

function fakeIO(overrides: Partial<TeamExportWorkerIO> = {}): TeamExportWorkerIO {
  return {
    buildArchive: buildsArchive(manifest()),
    putArchive: vi.fn().mockResolvedValue(undefined),
    deleteArchive: vi.fn().mockResolvedValue(undefined),
    getBuckets: () => ({
      attachments: 'attachments',
      audio: 'audio',
      documents: 'documents',
      exports: 'exports',
    }),
    signFileUrl: vi.fn().mockResolvedValue('https://signed.example.test/file'),
    ...overrides,
  };
}

async function seed(pg: PGlite): Promise<void> {
  await pg.exec(`
    INSERT INTO teams (id, slug, name)
    VALUES ('${TEAM_ID}', 'team-export-worker', 'Team Export Worker');

    INSERT INTO users (id, email)
    VALUES ('${USER_ID}', 'team-export@example.com');

    INSERT INTO team_members (team_id, user_id, role)
    VALUES ('${TEAM_ID}', '${USER_ID}', 'owner');
  `);
}

async function insertExport(db: TestDb, status: 'queued' | 'ready' | 'expired' = 'queued') {
  await db.insert(teamExports).values({
    id: EXPORT_ID,
    teamId: TEAM_ID,
    requestedByUserId: USER_ID,
    status,
    objectKey: status === 'ready' ? buildTeamExportObjectKey(TEAM_ID, EXPORT_ID) : null,
    manifest: {},
    omissions: {},
  });
}

async function loadExport(db: TestDb) {
  const rows = await db.select().from(teamExports).where(eq(teamExports.id, EXPORT_ID)).limit(1);
  const row = rows[0];
  if (!row) throw new Error('missing team export');
  return row;
}

describe('team export worker', () => {
  let pg: PGlite;
  let db: TestDb;

  beforeEach(async () => {
    pg = new PGlite();
    await applyDbMigrations(pg);
    await seed(pg);
    db = drizzle(pg);
  }, 60_000);

  afterEach(async () => {
    await pg.close();
  });

  it('uploads the archive, marks the export ready, and writes trust audit rows', async () => {
    await insertExport(db);
    const stored: string[] = [];
    const io = fakeIO({
      putArchive: vi.fn(async ({ body }: { body: AsyncIterable<Uint8Array> }) => {
        for await (const chunk of body) stored.push(Buffer.from(chunk).toString());
      }),
    });

    await processTeamExportJob(
      { db: db as never as Db, io },
      { teamExportId: EXPORT_ID, teamId: TEAM_ID, requestedByUserId: USER_ID },
    );

    const row = await loadExport(db);
    expect(row.status).toBe('ready');
    expect(row.objectKey).toBe(buildTeamExportObjectKey(TEAM_ID, EXPORT_ID));
    expect(row.startedAt).toBeInstanceOf(Date);
    expect(row.completedAt).toBeInstanceOf(Date);
    expect(row.expiresAt).toEqual(new Date('2026-07-02T12:00:00.000Z'));
    expect(row.error).toBeNull();
    expect(io.putArchive).toHaveBeenCalledWith(
      expect.objectContaining({
        bucket: 'exports',
        key: buildTeamExportObjectKey(TEAM_ID, EXPORT_ID),
        contentType: 'application/zip',
      }),
    );
    expect(stored).toEqual(['zip-bytes']);
    expect(io.deleteArchive).not.toHaveBeenCalled();

    const audits = await db.select().from(auditLog).where(eq(auditLog.targetId, EXPORT_ID));
    expect(audits.map((entry) => entry.action).sort()).toEqual([
      'team_export.file_urls_signed',
      'team_export.ready',
    ]);
  });

  it('marks failed and deletes a partial archive when post-upload finalization fails', async () => {
    await insertExport(db);
    const badManifest = manifest('not-a-date');
    const io = fakeIO({
      buildArchive: buildsArchive(badManifest),
    });

    await expect(
      processTeamExportJob(
        { db: db as never as Db, io },
        { teamExportId: EXPORT_ID, teamId: TEAM_ID, requestedByUserId: USER_ID },
      ),
    ).rejects.toThrow(/Invalid time value|Invalid Date|invalid input syntax/i);

    expect(io.putArchive).toHaveBeenCalledOnce();
    expect(io.deleteArchive).toHaveBeenCalledWith({
      bucket: 'exports',
      key: buildTeamExportObjectKey(TEAM_ID, EXPORT_ID),
    });
    const row = await loadExport(db);
    expect(row.status).toBe('failed');
    expect(row.objectKey).toBeNull();
    expect(row.error).toMatch(/Invalid time value|Invalid Date|invalid input syntax/i);
    expect(row.completedAt).toBeInstanceOf(Date);
  });

  it('skips exports that are already terminal', async () => {
    await insertExport(db, 'ready');
    const io = fakeIO();

    await processTeamExportJob(
      { db: db as never as Db, io },
      { teamExportId: EXPORT_ID, teamId: TEAM_ID, requestedByUserId: USER_ID },
    );

    expect(io.buildArchive).not.toHaveBeenCalled();
    expect(io.putArchive).not.toHaveBeenCalled();
    expect((await loadExport(db)).status).toBe('ready');
  });

  describe('expired archives', () => {
    const NOW = new Date('2026-07-10T00:00:00.000Z');
    const exportId = (n: number) => `33333333-3333-4333-8333-00000000000${String(n)}`;

    async function insertStored(
      n: number,
      row: Partial<typeof teamExports.$inferInsert> = {},
    ): Promise<string> {
      const id = exportId(n);
      await db.insert(teamExports).values({
        id,
        teamId: TEAM_ID,
        requestedByUserId: USER_ID,
        status: 'ready',
        objectKey: buildTeamExportObjectKey(TEAM_ID, id),
        expiresAt: new Date('2026-07-09T00:00:00.000Z'),
        ...row,
      });
      return id;
    }

    function storage(failing = new Set<string>()) {
      const deletedKeys: string[] = [];
      const io = fakeIO({
        deleteArchive: ({ bucket, key }) => {
          if (failing.has(key)) return Promise.reject(new Error('storage unavailable'));
          deletedKeys.push(`${bucket}/${key}`);
          return Promise.resolve();
        },
      });
      return { deletedKeys, deps: { db: db as never as Db, io } };
    }

    it('deletes only the archives of expired exports, once', async () => {
      const ready = await insertStored(1);
      const alreadyMarked = await insertStored(2, { status: 'expired' });
      const live = await insertStored(3, { expiresAt: new Date('2026-07-10T00:00:01.000Z') });
      await insertStored(4, { status: 'failed' });
      await insertStored(5, { status: 'running' });
      await insertStored(6, { objectKey: buildTeamExportObjectKey(TEAM_ID, live) });
      await insertStored(7, { expiresAt: null });
      const { deletedKeys, deps } = storage();

      expect(await deleteExpiredTeamExportArchives(deps, NOW)).toBe(2);
      expect(deletedKeys.sort()).toEqual([
        `exports/${buildTeamExportObjectKey(TEAM_ID, ready)}`,
        `exports/${buildTeamExportObjectKey(TEAM_ID, alreadyMarked)}`,
      ]);
      const rows = new Map((await db.select().from(teamExports)).map((row) => [row.id, row]));
      expect(rows.get(ready)).toMatchObject({ status: 'expired', objectKey: null });
      expect(rows.get(live)).toMatchObject({
        status: 'ready',
        objectKey: buildTeamExportObjectKey(TEAM_ID, live),
      });

      expect(await deleteExpiredTeamExportArchives(deps, NOW)).toBe(0);
      expect(deletedKeys).toHaveLength(2);
    });

    it('closes downloads and retries when storage refuses a delete', async () => {
      const stuck = await insertStored(1);
      const other = await insertStored(2);
      const failing = new Set([buildTeamExportObjectKey(TEAM_ID, stuck)]);
      const { deletedKeys, deps } = storage(failing);

      await expect(deleteExpiredTeamExportArchives(deps, NOW)).rejects.toThrow('1 expired');
      expect(deletedKeys).toEqual([`exports/${buildTeamExportObjectKey(TEAM_ID, other)}`]);
      const [row] = await db.select().from(teamExports).where(eq(teamExports.id, stuck));
      expect(row).toMatchObject({
        status: 'expired',
        objectKey: buildTeamExportObjectKey(TEAM_ID, stuck),
      });

      failing.clear();
      expect(await deleteExpiredTeamExportArchives(deps, NOW)).toBe(1);
      expect(deletedKeys).toContain(`exports/${buildTeamExportObjectKey(TEAM_ID, stuck)}`);
    });

    it('leaves a disabled workspace alone', async () => {
      await insertStored(1);
      await pg.exec(`UPDATE teams SET disabled_at = now() WHERE id = '${TEAM_ID}'`);
      const { deletedKeys, deps } = storage();

      expect(await deleteExpiredTeamExportArchives(deps, NOW)).toBe(0);
      expect(deletedKeys).toEqual([]);
    });
  });
});
