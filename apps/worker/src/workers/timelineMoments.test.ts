import { PGlite } from '@electric-sql/pglite';
import { type Db, rawEvents, timelineMoments } from '@timeline/db';
import { createCostBearingPauseReader } from '@timeline/shared/billing';
import { expect } from '@timeline/test-support';
import { UnrecoverableError } from 'bullmq';
import { afterAll, beforeAll, describe, it } from 'bun:test';
import { asc, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';

import { backfillTeamTimelineMoments } from '#src/scripts/backfill-timeline-moments.js';
import { applyDbMigrations } from '#src/test/pglite.js';
import {
  drainTimelineMoments,
  type TimelineMomentsWorkerDeps,
  withTimelineMomentHeadlineRefusal,
} from '#src/workers/timelineMoments.js';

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

const refusal = (code = 'free_allowance_reached') =>
  new UnrecoverableError(`Billing admission failed: ${code}`);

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
  it('drains new events into moments and delivers headlines once the conversation settles', async () => {
    const jobs: { momentId: string; delayMs: number }[] = [];
    const enqueueHeadline: NonNullable<TimelineMomentsWorkerDeps['enqueueHeadline']> = (
      data,
      options,
    ) => {
      jobs.push({ momentId: data.momentId, delayMs: options.delayMs });
      return Promise.resolve({ enqueued: true, jobId: data.momentId });
    };
    const result = await drainTimelineMoments({ db, enqueueHeadline });

    expect(result).toEqual({ teams: 1, processed: 4, headlines: 0 });
    const rows = await db
      .select({
        id: timelineMoments.id,
        kind: timelineMoments.kind,
        requestedAt: timelineMoments.headlineRequestedAt,
      })
      .from(timelineMoments);
    expect(rows.map((row) => row.kind).sort()).toEqual(['ci_deploy', 'conversation']);
    const chat = rows.find((row) => row.kind === 'conversation');
    // The request is stored, so a drain on the read path cannot lose it; CI
    // rollups keep deterministic titles and ask for none.
    expect(chat?.requestedAt).toBeInstanceOf(Date);
    expect(rows.find((row) => row.kind === 'ci_deploy')?.requestedAt).toBeNull();
    // Conversations wait out the quiet window before a headline is written.
    expect(jobs).toEqual([]);

    await db
      .update(timelineMoments)
      .set({ headlineRequestedAt: new Date(Date.now() - 11 * 60_000) })
      .where(eq(timelineMoments.id, chat?.id ?? ''));
    expect(await drainTimelineMoments({ db, enqueueHeadline })).toEqual({
      teams: 0,
      processed: 0,
      headlines: 1,
    });
    expect(jobs).toEqual([{ momentId: chat?.id ?? '', delayMs: 0 }]);
    expect(await drainTimelineMoments({ db, enqueueHeadline })).toEqual({
      teams: 0,
      processed: 0,
      headlines: 0,
    });
  });

  it('keeps a headline request waiting while AI usage is paused and delivers it once usage returns', async () => {
    const [chat] = await db
      .select({ id: timelineMoments.id })
      .from(timelineMoments)
      .where(eq(timelineMoments.kind, 'conversation'));
    await db
      .update(timelineMoments)
      .set({ headlineRequestedAt: new Date(Date.now() - 11 * 60_000) })
      .where(eq(timelineMoments.id, chat?.id ?? ''));
    // An earlier drain read this workspace's billing account into existence.
    await pg.exec(
      `UPDATE team_billing_accounts SET billing_state = 'restricted' WHERE team_id = '${TEAM}';`,
    );
    const jobs: string[] = [];
    const enqueueHeadline: NonNullable<TimelineMomentsWorkerDeps['enqueueHeadline']> = (data) => {
      jobs.push(data.momentId);
      return Promise.resolve({ enqueued: true, jobId: data.momentId });
    };

    expect((await drainTimelineMoments({ db, enqueueHeadline })).headlines).toBe(0);
    expect(jobs).toEqual([]);
    const [waiting] = await db
      .select({ requestedAt: timelineMoments.headlineRequestedAt })
      .from(timelineMoments)
      .where(eq(timelineMoments.id, chat?.id ?? ''));
    expect(waiting?.requestedAt).toBeInstanceOf(Date);

    await pg.exec(
      `UPDATE team_billing_accounts SET billing_state = 'free' WHERE team_id = '${TEAM}';`,
    );
    expect((await drainTimelineMoments({ db, enqueueHeadline })).headlines).toBe(1);
    expect(jobs).toEqual([chat?.id ?? '']);
  });

  it('puts a refused headline request back and leaves it waiting', async () => {
    const [chat] = await db
      .select({ id: timelineMoments.id })
      .from(timelineMoments)
      .where(eq(timelineMoments.kind, 'conversation'));
    const requestedAt = new Date(Date.now() - 11 * 60_000);
    await db
      .update(timelineMoments)
      .set({ headlineRequestedAt: requestedAt })
      .where(eq(timelineMoments.id, chat?.id ?? ''));
    // Usage still reads as available when the drain queues the job.
    const usage = createCostBearingPauseReader(db, { maxAgeMs: 60_000 });
    const jobs: { teamId: string; momentId: string; requestedAt?: string }[] = [];
    const enqueueHeadline: NonNullable<TimelineMomentsWorkerDeps['enqueueHeadline']> = (data) => {
      jobs.push(data);
      return Promise.resolve({ enqueued: true, jobId: data.momentId });
    };
    expect((await drainTimelineMoments({ db, enqueueHeadline, usage })).headlines).toBe(1);
    const [job] = jobs;
    if (!job) throw new Error('expected a headline job');

    // Billing admission refuses the job before its body runs.
    await expect(
      withTimelineMomentHeadlineRefusal({ db, usage }, job, () => Promise.reject(refusal())),
    ).rejects.toThrow('free_allowance_reached');
    const [restored] = await db
      .select({ requestedAt: timelineMoments.headlineRequestedAt })
      .from(timelineMoments)
      .where(eq(timelineMoments.id, chat?.id ?? ''));
    expect(restored?.requestedAt?.getTime()).toBe(requestedAt.getTime());

    expect((await drainTimelineMoments({ db, enqueueHeadline, usage })).headlines).toBe(0);
    expect(jobs).toHaveLength(1);
  });

  it('sends one headline per workspace near its spend cap until one is admitted', async () => {
    const [chat] = await db
      .select()
      .from(timelineMoments)
      .where(eq(timelineMoments.kind, 'conversation'));
    if (!chat) throw new Error('expected a conversation moment');
    const requestedAt = new Date(Date.now() - 11 * 60_000);
    const { id: _id, ...copy } = chat;
    const extra = await db
      .insert(timelineMoments)
      .values(
        [1, 2].map((n) => ({
          ...copy,
          momentKey: `${chat.momentKey}:extra-${String(n)}`,
          headlineRequestedAt: requestedAt,
        })),
      )
      .returning({ id: timelineMoments.id });
    await db
      .update(timelineMoments)
      .set({ headlineRequestedAt: requestedAt })
      .where(eq(timelineMoments.id, chat.id));

    // Recorded spend is under the cap, so the pause check reads the workspace
    // as active while admission refuses every job's hold.
    let clock = Date.now();
    const usage = createCostBearingPauseReader(db, { maxAgeMs: 60_000, now: () => clock });
    const refusedTeams = new Set<string>();
    const jobs: { teamId: string; momentId: string; requestedAt?: string }[] = [];
    const enqueueHeadline: NonNullable<TimelineMomentsWorkerDeps['enqueueHeadline']> = (data) => {
      jobs.push(data);
      return Promise.resolve({ enqueued: true, jobId: data.momentId });
    };
    const deps = { db, enqueueHeadline, usage, refusedTeams };

    expect((await drainTimelineMoments(deps)).headlines).toBe(3);
    for (const job of jobs.splice(0)) {
      await expect(
        withTimelineMomentHeadlineRefusal(deps, job, () =>
          Promise.reject(refusal('spend_cap_reached')),
        ),
      ).rejects.toThrow('spend_cap_reached');
    }

    // Every request waits on the moment while the refusal is fresh.
    expect((await drainTimelineMoments(deps)).headlines).toBe(0);
    expect(jobs).toEqual([]);

    // Once the pause is stale, a single headline probes the workspace.
    clock += 61_000;
    expect((await drainTimelineMoments(deps)).headlines).toBe(1);
    const [probe] = jobs.splice(0);
    if (!probe) throw new Error('expected a probe headline');
    await expect(
      withTimelineMomentHeadlineRefusal(deps, probe, () =>
        Promise.reject(refusal('spend_cap_reached')),
      ),
    ).rejects.toThrow('spend_cap_reached');
    clock += 61_000;
    expect((await drainTimelineMoments(deps)).headlines).toBe(1);
    const [admitted] = jobs.splice(0);
    if (!admitted) throw new Error('expected a second probe');

    // An admitted headline means usage is back: the rest go out together.
    await withTimelineMomentHeadlineRefusal(deps, admitted, () => Promise.resolve(null));
    expect((await drainTimelineMoments(deps)).headlines).toBe(2);

    await db.delete(timelineMoments).where(
      inArray(
        timelineMoments.id,
        extra.map((row) => row.id),
      ),
    );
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
