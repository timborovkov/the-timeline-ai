import { PGlite } from '@electric-sql/pglite';
import { type Db, rawEvents, timelineMoments } from '@timeline/db';
import { expect } from '@timeline/test-support';
import { afterAll, beforeAll, describe, it } from 'bun:test';
import { asc } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';

import { backfillTeamTimelineMoments } from '#src/scripts/backfill-timeline-moments.js';
import { applyDbMigrations } from '#src/test/pglite.js';
import { drainTimelineMoments } from '#src/workers/timelineMoments.js';

const TEAM = '11111111-1111-4111-8111-111111111111';
const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const base = Date.parse('2026-06-25T09:00:00.000Z');
const at = (minutes: number) => new Date(base + minutes * 60_000);

let pg: PGlite;
let db: Db;

beforeAll(async () => {
  pg = new PGlite();
  await applyDbMigrations(pg);
  await pg.exec(`
    INSERT INTO teams(id, slug, name) VALUES ('${TEAM}', 'moments', 'Moments');
    INSERT INTO users(id, email, name) VALUES ('${OWNER}', 'owner@example.test', 'Owner');
    INSERT INTO team_members(team_id, user_id, role) VALUES ('${TEAM}', '${OWNER}', 'owner');
    INSERT INTO team_calendar_settings(team_id, default_timezone) VALUES ('${TEAM}', 'UTC');
  `);
  db = drizzle(pg) as unknown as Db;
  await db.insert(rawEvents).values([
    ...[0, 2].map((minute) => ({
      teamId: TEAM,
      authorUserId: OWNER,
      source: 'telegram' as const,
      occurredAt: at(minute),
      contentText: `Launch plan message ${String(minute)}`,
      sourceMetadata: { tg_chat_id: '-100', tg_chat_title: 'Founders' },
    })),
    ...[1, 2].map((run) => ({
      teamId: TEAM,
      authorUserId: OWNER,
      source: 'integration' as const,
      occurredAt: at(10 + run),
      contentText: `GitHub workflow "CI" #${String(run)} on acme/app success`,
      sourceMetadata: {
        provider: 'github',
        external_object_id: `acme/app#workflow_run:${String(run)}`,
        github: {
          type: 'workflow_run',
          repo: 'acme/app',
          workflow_name: 'CI',
          conclusion: 'success',
          status: 'completed',
        },
      },
    })),
  ]);
});

afterAll(async () => {
  await pg.close();
});

async function snapshot() {
  return db
    .select({
      key: timelineMoments.momentKey,
      kind: timelineMoments.kind,
      eventCount: timelineMoments.eventCount,
    })
    .from(timelineMoments)
    .orderBy(asc(timelineMoments.momentKey));
}

describe('timeline moments worker', () => {
  it('drains new events into moments and schedules headlines only for AI-titled families', async () => {
    const jobs: { momentId: string; delayMs: number }[] = [];
    const result = await drainTimelineMoments({
      db,
      enqueueHeadline: (data, options) => {
        jobs.push({ momentId: data.momentId, delayMs: options.delayMs });
        return Promise.resolve({ enqueued: true, jobId: data.momentId });
      },
    });

    expect(result).toEqual({ teams: 1, processed: 4 });
    const rows = await db
      .select({ id: timelineMoments.id, kind: timelineMoments.kind })
      .from(timelineMoments);
    expect(rows.map((row) => row.kind).sort()).toEqual(['ci_deploy', 'conversation']);
    const chat = rows.find((row) => row.kind === 'conversation');
    // Conversations wait out the session window; CI rollups keep deterministic titles.
    expect(jobs).toEqual([{ momentId: chat?.id ?? '', delayMs: 10 * 60_000 }]);

    const idle = await drainTimelineMoments({
      db,
      enqueueHeadline: () => Promise.resolve({ enqueued: false, jobId: '' }),
    });
    expect(idle).toEqual({ teams: 0, processed: 0 });
  });

  it('backfills to the same moments with or without a reset', async () => {
    const before = await snapshot();
    expect(before).toHaveLength(2);

    await backfillTeamTimelineMoments(db, TEAM);
    expect(await snapshot()).toEqual(before);
    await backfillTeamTimelineMoments(db, TEAM, { reset: true });
    expect(await snapshot()).toEqual(before);
  });
});
