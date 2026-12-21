// Real SQL: the raw_events trigger, per-audience partitioning and the keyset read path.
import {
  type Db,
  rawEvents,
  timelineMomentEvents,
  timelineMomentRefreshQueue,
  timelineMoments,
  userPins,
} from '@timeline/db';
import { expect, vi } from '@timeline/test-support';
import { afterAll, beforeAll, beforeEach, describe, it } from 'bun:test';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';

import { registerOperatorContextResolver } from '#src/platform-admin/runtime.js';
import { withTeam } from '#src/team-scope.js';
import { createResettablePGliteTestDb, type ResettablePGliteTestDb } from '#src/test/pglite.js';
import {
  generateTimelineMomentHeadline,
  listDueTimelineMomentHeadlines,
} from '#src/timeline-moments/headlines.js';
import { timelineLegacyMomentIds } from '#src/timeline-moments/index.js';
import {
  listTeamsWithInterruptedTimelineMomentReset,
  listTeamsWithPendingTimelineMoments,
  materializeTeamTimelineMoments,
  queueTeamTimelineMomentRebuild,
  resetTeamTimelineMoments,
  restoreTimelineMomentAliases,
  type TimelineMomentRebuildCursor,
} from '#src/timeline-moments/materialize.js';

const TEAM = '11111111-1111-4111-8111-111111111111';
const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MEMBER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

let testDb: ResettablePGliteTestDb;
let db: Db;

beforeAll(async () => {
  testDb = await createResettablePGliteTestDb(async (pg) => {
    await pg.exec(`
      INSERT INTO teams(id, slug, name) VALUES ('${TEAM}', 'moments', 'Moments');
      INSERT INTO users(id, email, name) VALUES
        ('${OWNER}', 'owner@example.test', 'Owner'),
        ('${MEMBER}', 'member@example.test', 'Member');
      INSERT INTO team_members(team_id, user_id, role) VALUES
        ('${TEAM}', '${OWNER}', 'owner'),
        ('${TEAM}', '${MEMBER}', 'member');
      INSERT INTO team_calendar_settings(team_id, default_timezone) VALUES ('${TEAM}', 'UTC');
    `);
  });
  db = drizzle(testDb.pg) as unknown as Db;
});
afterAll(async () => {
  await testDb.close();
});
beforeEach(async () => {
  await testDb.reset();
});

const base = Date.parse('2026-06-25T09:00:00.000Z');
const minutes = (value: number) => new Date(base + value * 60_000);

type EventInput = Partial<typeof rawEvents.$inferInsert>;

async function insert(events: EventInput[]): Promise<string[]> {
  const rows = await db
    .insert(rawEvents)
    .values(
      events.map((event) => ({
        teamId: TEAM,
        authorUserId: OWNER,
        source: 'telegram' as const,
        contentText: 'message',
        sourceMetadata: {},
        ...event,
      })),
    )
    .returning({ id: rawEvents.id });
  return rows.map((row) => row.id);
}

function telegram(at: Date, text: string, extra: EventInput = {}): EventInput {
  return {
    source: 'telegram',
    occurredAt: at,
    contentText: text,
    sourceMetadata: { tg_chat_id: '-100', tg_chat_title: 'Founders', tg_sender_name: 'Ada' },
    ...extra,
  };
}

function workflowRun(id: number, at: Date, conclusion: string, prs: number[] = []): EventInput {
  return {
    source: 'integration',
    occurredAt: at,
    contentText: `GitHub workflow "CI" #${String(id)} attempt 1 on acme/app ${conclusion}`,
    sourceMetadata: {
      provider: 'github',
      event_type: `workflow_run.${conclusion}`,
      external_object_id: `acme/app#workflow_run:${String(id)}`,
      dedup_key: `github:workflow_run:${String(id)}:${conclusion}:1`,
      github: {
        type: 'workflow_run',
        repo: 'acme/app',
        workflow_name: id === 1 ? 'Nightly E2E' : 'CI',
        conclusion,
        status: 'completed',
        head_branch: 'main',
        pull_requests: prs,
      },
    },
  };
}

async function drain(): Promise<void> {
  for (;;) {
    const result = await materializeTeamTimelineMoments(db, TEAM, { wait: true });
    if (!result.remaining) return;
  }
}

async function rebuild(): Promise<void> {
  let after: TimelineMomentRebuildCursor | null = null;
  for (;;) {
    const page = await queueTeamTimelineMomentRebuild(db, TEAM, { after });
    after = page.next;
    await drain();
    if (page.done) return;
  }
}

async function moments(userId = OWNER) {
  const page = await withTeam(db, TEAM, userId).timeline.listMomentsPage({ limit: 100 });
  return page.items;
}

describe('materialized timeline moments', () => {
  it('splits chat sessions on a 10-minute pause and caps a non-stop chat', async () => {
    await insert([
      telegram(minutes(0), 'Meeting with client XYZ on Friday?'),
      telegram(minutes(4), 'Yes, 2pm works'),
      telegram(minutes(25), 'Unrelated: invoice is out'),
      // Non-stop chat: one message every 5 minutes for 3 hours.
      ...Array.from({ length: 37 }, (_, index) =>
        telegram(minutes(60 + index * 5), `standup ${String(index)}`),
      ),
    ]);
    await drain();
    const rows = (await moments()).sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
    expect(rows.map((row) => row.eventCount)).toEqual([2, 1, 25, 12]);
    expect(rows[0]?.deterministicTitle).toContain('Meeting with client XYZ');
    expect(rows[0]?.deterministicSubtitle).toContain('2 messages');
  });

  it('joins an out-of-order message into the open session and merges a bridged gap', async () => {
    await insert([telegram(minutes(0), 'first'), telegram(minutes(16), 'third')]);
    await drain();
    expect(await moments()).toHaveLength(2);
    await insert([telegram(minutes(8), 'second, delivered late')]);
    await drain();
    const rows = await moments();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.eventCount).toBe(3);
  });

  it('groups a Slack thread per day and unthreaded Slack into sessions', async () => {
    const slack = (at: Date, meta: Record<string, unknown>): EventInput => ({
      source: 'slack',
      occurredAt: at,
      contentText: 'slack message',
      sourceMetadata: { slack_channel_id: 'C1', slack_channel_name: 'eng', ...meta },
    });
    await insert([
      slack(minutes(0), { slack_message_ts: '100.1' }),
      slack(minutes(3), { slack_message_ts: '100.2' }),
      slack(minutes(5), { slack_message_ts: '100.3', slack_thread_ts: '50.0' }),
      slack(minutes(300), { slack_message_ts: '100.4', slack_thread_ts: '50.0' }),
      slack(minutes(60 * 24 + 5), { slack_message_ts: '100.5', slack_thread_ts: '50.0' }),
    ]);
    await drain();
    const rows = await moments();
    const threadCounts = rows
      .filter((row) => row.momentKey.startsWith('slack:thread:'))
      .map((row) => row.eventCount)
      .sort();
    expect(threadCounts).toEqual([1, 2]);
    expect(rows.find((row) => row.momentKey.startsWith('chat:slack:'))?.eventCount).toBe(2);
  });

  it('rolls standalone CI into one daily repo moment and PR CI into the PR moment', async () => {
    await insert([
      workflowRun(1, minutes(0), 'success'),
      ...Array.from({ length: 47 }, (_, index) =>
        workflowRun(10 + index, minutes(index + 1), 'success'),
      ),
      workflowRun(80, minutes(50), 'failure'),
      workflowRun(81, minutes(51), 'failure'),
      workflowRun(90, minutes(52), 'success', [42]),
      {
        source: 'integration',
        occurredAt: minutes(53),
        contentText: 'GitHub PR acme/app#42 — Auth fix',
        sourceMetadata: {
          provider: 'github',
          event_type: 'pr.merged',
          external_object_id: 'acme/app#42',
          github: { type: 'pull_request', repo: 'acme/app', number: 42, title: 'Auth fix' },
        },
      },
      {
        source: 'integration',
        occurredAt: minutes(54),
        contentText: 'Looks good',
        sourceMetadata: {
          provider: 'github',
          event_type: 'pr.review_comment.created',
          github: {
            type: 'review_comment',
            repo: 'acme/app',
            parent: { type: 'pull_request', number: 42 },
          },
        },
      },
    ]);
    await drain();
    const rows = await moments();
    const ci = rows.find((row) => row.momentKey.startsWith('github:ci:'));
    expect(ci?.deterministicTitle).toBe('CI on acme/app: 48 passed, 2 failed');
    expect(ci?.eventCount).toBe(50);
    const pr = rows.find((row) => row.momentKey.startsWith('github:pr:'));
    expect(pr?.deterministicTitle).toBe('PR #42 merged: Auth fix');
    expect(pr?.eventCount).toBe(3);
    expect(rows).toHaveLength(2);
  });

  it("rolls other providers' item activity up per day and keeps the old id resolvable", async () => {
    const issue = { id: 'issue-1', identifier: 'NORTH-42' };
    const linear = (at: Date, comment: string | null): EventInput => ({
      source: 'integration',
      occurredAt: at,
      contentText: comment ? `Linear NORTH-42 comment: ${comment}` : 'Linear NORTH-42 updated',
      sourceMetadata: {
        provider: 'linear',
        event_type: comment ? 'comment.updated' : 'issue.updated',
        external_object_id: comment ? `issue-1#comment:${comment}` : 'issue-1',
        linear: comment ? { kind: 'comment', issue } : { kind: 'issue' },
      },
    });
    await insert([
      linear(minutes(0), null),
      linear(minutes(5), 'c1'),
      linear(minutes(9), 'c2'),
      linear(minutes(24 * 60), 'c3'),
    ]);
    await drain();

    // The issue and its comments share a moment per day.
    const rows = await moments();
    expect(rows.map((row) => row.eventCount)).toEqual([1, 3]);
    const legacy = 'moment:integration:linear:issue-1';
    await db.insert(userPins).values({
      teamId: TEAM,
      userId: OWNER,
      targetKind: 'timeline_moment',
      targetKey: legacy,
      sortKey: 1024n,
    });
    const firstDay = `moment:${rows[1]?.momentKey ?? ''}`;
    await expect(
      withTeam(db, TEAM, OWNER).pins.isPinnedMany([{ kind: 'timeline_moment', key: firstDay }]),
    ).resolves.toEqual({ [`timeline_moment:${firstDay}`]: true });
  });

  it('names a commit rollup without inventing a branch', async () => {
    await insert([
      {
        source: 'integration',
        occurredAt: minutes(0),
        contentText: 'Commit abc123 to acme/app: fix login',
        sourceMetadata: {
          provider: 'github',
          external_object_id: 'acme/app#commit:abc123',
          github: { type: 'commit', repo: 'acme/app', sha: 'abc123' },
        },
      },
    ]);
    await drain();
    expect((await moments())[0]?.deterministicTitle).toBe('Commit pushed to acme/app');
  });

  it('titles a single standalone run by its workflow', async () => {
    await insert([workflowRun(1, minutes(0), 'success')]);
    await drain();
    expect((await moments())[0]?.deterministicTitle).toBe('Nightly E2E passed on acme/app');
  });

  it('never calls a run finished from an in-progress delivery an older poller stored', async () => {
    const running = (id: number, at: Date): EventInput => ({
      ...workflowRun(id, at, 'in_progress'),
      sourceMetadata: {
        provider: 'github',
        event_type: 'workflow_run.in_progress',
        external_object_id: `acme/app#workflow_run:${String(id)}`,
        github: {
          type: 'workflow_run',
          repo: 'acme/app',
          workflow_name: id === 1 ? 'Nightly E2E' : 'CI',
          status: 'in_progress',
          conclusion: null,
        },
      },
    });
    await insert([running(1, minutes(0))]);
    await drain();
    expect((await moments())[0]?.deterministicTitle).toBe('Nightly E2E started on acme/app');

    // The completed delivery decides the run; a second unfinished run stays apart.
    await insert([workflowRun(1, minutes(5), 'success'), running(2, minutes(6))]);
    await drain();
    expect((await moments())[0]?.deterministicTitle).toBe(
      'CI on acme/app: 1 passed, 1 in progress',
    );
  });

  it('never merges a private message into a team moment, even for an owner', async () => {
    await insert([
      telegram(minutes(0), 'team message'),
      telegram(minutes(1), 'private aside', {
        authorUserId: MEMBER,
        visibility: 'private',
        visibilityOwnerUserId: MEMBER,
      }),
    ]);
    await drain();
    const ownerView = await moments(OWNER);
    expect(ownerView).toHaveLength(1);
    expect(ownerView[0]?.eventCount).toBe(1);
    expect(ownerView[0]?.deterministicTitle).not.toContain('private');
    const memberView = await moments(MEMBER);
    expect(memberView).toHaveLength(2);
    const privateMoment = memberView.find((row) => row.deterministicTitle.includes('private'));
    if (!privateMoment) throw new Error('missing private moment');
    await expect(
      withTeam(db, TEAM, OWNER).timeline.listMomentEvents(privateMoment.id),
    ).resolves.toBeNull();
    const events = await withTeam(db, TEAM, MEMBER).timeline.listMomentEvents(privateMoment.id);
    expect(events?.map((event) => event.contentText)).toEqual(['private aside']);
  });

  it('moves an event when its audience changes and drops deleted events', async () => {
    const [first, second] = await insert([
      telegram(minutes(0), 'one'),
      telegram(minutes(1), 'two'),
    ]);
    await drain();
    expect((await moments())[0]?.eventCount).toBe(2);
    await db
      .update(rawEvents)
      .set({ visibility: 'private', visibilityOwnerUserId: MEMBER, authorUserId: MEMBER })
      .where(eq(rawEvents.id, second ?? ''));
    await drain();
    expect((await moments(OWNER)).map((row) => row.eventCount)).toEqual([1]);
    await db.delete(rawEvents).where(eq(rawEvents.id, first ?? ''));
    await drain();
    expect(await moments(OWNER)).toHaveLength(0);
  });

  it('rebuilds idempotently and keeps legacy moment ids resolvable for pins', async () => {
    await insert([telegram(minutes(0), 'hello'), telegram(minutes(2), 'again')]);
    await drain();
    const before = await db.select().from(timelineMoments);
    let cursor: TimelineMomentRebuildCursor | null = null;
    for (;;) {
      const page = await queueTeamTimelineMomentRebuild(db, TEAM, { after: cursor, limit: 1 });
      cursor = page.next;
      if (page.done) break;
    }
    await drain();
    const after = await db.select().from(timelineMoments);
    expect(after.map((row) => [row.id, row.momentKey, row.eventCount])).toEqual(
      before.map((row) => [row.id, row.momentKey, row.eventCount]),
    );

    // A pin stored under the pre-materialization 15-minute bucket id still resolves.
    const legacyId = 'moment:telegram:-100:2026-06-25:09:00';
    expect(after[0]?.legacyKeys).toContain(legacyId);
    await db.insert(userPins).values({
      teamId: TEAM,
      userId: OWNER,
      targetKind: 'timeline_moment',
      targetKey: legacyId,
      sortKey: 1024n,
    });
    const current = `moment:${after[0]?.momentKey ?? ''}`;
    const pins = withTeam(db, TEAM, OWNER).pins;
    await expect(pins.isPinnedMany([{ kind: 'timeline_moment', key: current }])).resolves.toEqual({
      [`timeline_moment:${current}`]: true,
    });
    await expect(pins.pruneDeletedTimelineMomentPins()).resolves.toBe(0);
  });
  it("pulls a Slack thread's root into its same-day thread moment, also on a rebuild", async () => {
    const rootTs = (base / 1000).toFixed(6);
    const slack = (at: Date, meta: Record<string, unknown>): EventInput => ({
      source: 'slack',
      occurredAt: at,
      contentText: 'slack message',
      sourceMetadata: { slack_channel_id: 'C1', slack_channel_name: 'eng', ...meta },
    });
    await insert([
      slack(minutes(0), { slack_message_ts: rootTs }),
      slack(minutes(2), { slack_message_ts: '2.0' }),
    ]);
    await drain();
    expect((await moments()).map((row) => row.eventCount)).toEqual([2]);

    await insert([slack(minutes(5), { slack_message_ts: '3.0', slack_thread_ts: rootTs })]);
    await drain();
    const counts = async () =>
      Object.fromEntries(
        (await moments()).map((row) => [
          row.momentKey.split(':').slice(0, 2).join(':'),
          row.eventCount,
        ]),
      );
    const expected = { 'chat:slack': 1, 'slack:thread': 2 };
    expect(await counts()).toEqual(expected);

    await resetTeamTimelineMoments(db, TEAM);
    await rebuild();
    await restoreTimelineMomentAliases(db, TEAM);
    expect(await counts()).toEqual(expected);
  });

  it("brings a Slack root's attachment along when the root joins its thread", async () => {
    const rootTs = (base / 1000).toFixed(6);
    const slack = (at: Date, meta: Record<string, unknown>): EventInput => ({
      source: 'slack',
      occurredAt: at,
      contentText: 'slack message',
      sourceMetadata: { slack_channel_id: 'C1', slack_channel_name: 'eng', ...meta },
    });
    const [root] = await insert([slack(minutes(0), { slack_message_ts: rootTs })]);
    const [audio] = await insert([
      {
        ...slack(minutes(0), { slack_attachment_kind: 'audio', slack_parent_raw_event_id: root }),
        contentText: null,
      },
    ]);
    await drain();
    expect((await moments()).map((row) => row.eventCount)).toEqual([2]);

    await insert([slack(minutes(5), { slack_message_ts: '3.0', slack_thread_ts: rootTs })]);
    await drain();
    const links = await db
      .select({ rawEventId: timelineMomentEvents.rawEventId, key: timelineMoments.momentKey })
      .from(timelineMomentEvents)
      .innerJoin(timelineMoments, eq(timelineMoments.id, timelineMomentEvents.momentId));
    const keyOf = (id: string | undefined) => links.find((link) => link.rawEventId === id)?.key;
    expect(keyOf(root)).toMatch(/^slack:thread:/);
    expect(keyOf(audio)).toBe(keyOf(root));
  });

  it('splits a channel session when its middle message moves into a thread', async () => {
    const rootTs = ((base + 8 * 60_000) / 1000).toFixed(6);
    const slack = (at: Date, meta: Record<string, unknown>): EventInput => ({
      source: 'slack',
      occurredAt: at,
      contentText: 'slack message',
      sourceMetadata: { slack_channel_id: 'C1', slack_channel_name: 'eng', ...meta },
    });
    await insert([
      slack(minutes(0), { slack_message_ts: '1.0' }),
      slack(minutes(8), { slack_message_ts: rootTs }),
      slack(minutes(16), { slack_message_ts: '3.0' }),
    ]);
    await drain();
    expect((await moments()).map((row) => row.eventCount)).toEqual([3]);

    await insert([slack(minutes(20), { slack_message_ts: '4.0', slack_thread_ts: rootTs })]);
    await drain();
    const sessions = (await moments())
      .filter((row) => row.momentKey.startsWith('chat:slack'))
      .map((row) => [row.startedAt.getTime(), row.eventCount])
      .sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0));
    expect(sessions).toEqual([
      [minutes(0).getTime(), 1],
      [minutes(16).getTime(), 1],
    ]);
  });

  it('keeps a queued change that lands while a drain is running', async () => {
    const [id] = await insert([telegram(minutes(0), 'draft')]);
    // Edits the event from inside the drain, after the drain read the queue.
    await db.execute(sql`
      CREATE FUNCTION test_edit_during_drain() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        UPDATE raw_events SET content_text = 'edited mid-drain'
        WHERE id = NEW.raw_event_id AND content_text <> 'edited mid-drain';
        RETURN NEW;
      END $$`);
    await db.execute(sql`
      CREATE TRIGGER test_edit_during_drain AFTER INSERT ON timeline_moment_events
      FOR EACH ROW EXECUTE FUNCTION test_edit_during_drain()`);
    try {
      const result = await materializeTeamTimelineMoments(db, TEAM, { wait: true });
      // A backfill stops draining when nothing remains, so the survivor must count.
      expect(result.remaining).toBe(true);
    } finally {
      await db.execute(sql`DROP TRIGGER test_edit_during_drain ON timeline_moment_events`);
      await db.execute(sql`DROP FUNCTION test_edit_during_drain()`);
    }
    const queued = await db
      .select({ rawEventId: timelineMomentRefreshQueue.rawEventId })
      .from(timelineMomentRefreshQueue);
    expect(queued).toEqual([{ rawEventId: id }]);
    await drain();
    expect(await db.select().from(timelineMomentRefreshQueue)).toEqual([]);
  });

  it('queues no refresh for pipeline status stamps but still does for source metadata', async () => {
    const [id] = await insert([telegram(minutes(0), 'hello')]);
    if (!id) throw new Error('Missing event');
    await drain();
    const stamp = (patch: Record<string, unknown>) =>
      db
        .update(rawEvents)
        .set({
          sourceMetadata: sql`${rawEvents.sourceMetadata} || ${JSON.stringify(patch)}::jsonb`,
        })
        .where(eq(rawEvents.id, id));
    await stamp({
      billing_enrichment_checked_at: '2026-06-25T09:05:00.000Z',
      extracted_at: '2026-06-25T09:05:00.000Z',
      embedded_at: '2026-06-25T09:05:00.000Z',
      suggestions_skipped_at: '2026-06-25T09:05:00.000Z',
    });
    expect(await db.select().from(timelineMomentRefreshQueue)).toEqual([]);
    await stamp({ tg_sender_name: 'Grace' });
    const queued = await db
      .select({ rawEventId: timelineMomentRefreshQueue.rawEventId })
      .from(timelineMomentRefreshQueue);
    expect(queued).toEqual([{ rawEventId: id }]);
  });

  it('hides stored headers while a reset is pending after an application rollback', async () => {
    await insert([telegram(minutes(0), 'launch plan'), telegram(minutes(1), 'ship Friday')]);
    await drain();
    const [moment] = await db.select().from(timelineMoments);
    const timeline = withTeam(db, TEAM, OWNER).timeline;
    expect(await timeline.getMoment(moment?.id ?? '')).not.toBeNull();

    // Edits made while the triggers were dropped were never queued.
    await db.insert(timelineMomentRefreshQueue).values({ teamId: TEAM, generation: -1 });
    await expect(timeline.getMoment(moment?.id ?? '')).resolves.toBeNull();

    await restoreTimelineMomentAliases(db, TEAM);
    expect(await timeline.getMoment(moment?.id ?? '')).not.toBeNull();
  });

  it('holds back a header while a member change is pending and then drops its generated text', async () => {
    const [, second] = await insert([
      telegram(minutes(0), 'launch plan'),
      telegram(minutes(1), 'salary details for Ada'),
    ]);
    await drain();
    const [moment] = await db.select().from(timelineMoments);
    await db
      .update(timelineMoments)
      .set({
        aiTitle: 'Launch plan and Ada salary',
        aiSourceFingerprint: moment?.sourceFingerprint,
      })
      .where(eq(timelineMoments.id, moment?.id ?? ''));
    const timeline = withTeam(db, TEAM, OWNER).timeline;
    expect((await timeline.getMoment(moment?.id ?? ''))?.aiTitle).toBe(
      'Launch plan and Ada salary',
    );

    await db
      .update(rawEvents)
      .set({ visibility: 'private', visibilityOwnerUserId: MEMBER, authorUserId: MEMBER })
      .where(eq(rawEvents.id, second ?? ''));
    // getMoment does not drain: the withdrawn message must not stay readable through the header.
    await expect(timeline.getMoment(moment?.id ?? '')).resolves.toBeNull();
    // An already-shown row still expands to the members this viewer can read.
    const members = await timeline.listMomentEvents(moment?.id ?? '');
    expect(members?.map((event) => event.contentText)).toEqual(['launch plan']);

    await drain();
    const [after] = await moments(OWNER);
    expect(after?.eventCount).toBe(1);
    expect(after?.aiTitle).toBeNull();
  });

  it('keeps pins on merged sessions and through a reset', async () => {
    await insert([telegram(minutes(0), 'first'), telegram(minutes(16), 'third')]);
    await drain();
    const later = (await moments()).find(
      (row) => row.startedAt.getTime() === minutes(16).getTime(),
    );
    await db
      .update(timelineMoments)
      .set({ legacyKeys: ['moment:saved-before-merge'] })
      .where(eq(timelineMoments.id, later?.id ?? ''));
    await insert([telegram(minutes(8), 'second, delivered late')]);
    await drain();
    const [merged] = await db.select().from(timelineMoments);
    expect(merged?.legacyKeys).toEqual(
      expect.arrayContaining(['moment:saved-before-merge', `moment:${later?.momentKey ?? ''}`]),
    );

    await resetTeamTimelineMoments(db, TEAM);
    await rebuild();
    await restoreTimelineMomentAliases(db, TEAM);
    const [rebuilt] = await db.select().from(timelineMoments);
    expect(rebuilt?.legacyKeys).toEqual(
      expect.arrayContaining(['moment:saved-before-merge', `moment:${later?.momentKey ?? ''}`]),
    );
  });

  it('prunes no moment pin until every event is projected', async () => {
    await insert([telegram(minutes(0), 'captured before the projection existed')]);
    // Events captured before the migration were never queued.
    await db.delete(timelineMomentRefreshQueue);
    await db.insert(userPins).values({
      teamId: TEAM,
      userId: OWNER,
      targetKind: 'timeline_moment',
      targetKey: 'moment:deleted-long-ago',
      sortKey: 1024n,
    });
    const pins = withTeam(db, TEAM, OWNER).pins;
    await expect(pins.pruneDeletedTimelineMomentPins()).resolves.toBe(0);
    await rebuild();
    await expect(pins.pruneDeletedTimelineMomentPins()).resolves.toBe(1);
  });
  it('writes no headline from a member whose audience changed until the moment is regrouped', async () => {
    const [first, , restricted] = await insert([
      telegram(minutes(0), 'Launch plan for the pilot'),
      telegram(minutes(1), 'Agreed, ship Friday'),
      telegram(minutes(2), 'Private note about Ada salary'),
    ]);
    await drain();
    const [moment] = await db.select().from(timelineMoments);
    await db
      .update(rawEvents)
      .set({ visibility: 'private', visibilityOwnerUserId: MEMBER, authorUserId: MEMBER })
      .where(eq(rawEvents.id, restricted ?? ''));
    const chatStructured = vi.fn().mockResolvedValue({
      object: {
        title: 'Pilot launch set for Friday',
        summary: 'The team agreed to ship the pilot on Friday.',
        topicLabels: [],
        previewEventIds: [first],
      },
      model: 'test-model',
    });
    const input = { teamId: TEAM, momentId: moment?.id ?? '' };

    await expect(
      generateTimelineMomentHeadline(db, input, { chatStructured: chatStructured as never }),
    ).resolves.toEqual({ status: 'skipped', reason: 'pending_refresh' });
    expect(chatStructured).not.toHaveBeenCalled();

    await drain();
    const [regrouped] = await db
      .select({ id: timelineMoments.id })
      .from(timelineMoments)
      .where(eq(timelineMoments.id, moment?.id ?? ''));
    expect(regrouped).toBeDefined();
    await expect(
      generateTimelineMomentHeadline(db, input, { chatStructured: chatStructured as never }),
    ).resolves.toEqual({ status: 'stored', title: 'Pilot launch set for Friday' });
    expect(JSON.stringify(chatStructured.mock.calls)).not.toContain('Ada salary');
  });
  it('drops generated text when a member is redacted to the same length', async () => {
    const [, second] = await insert([
      telegram(minutes(0), 'launch plan'),
      telegram(minutes(1), 'salary 9000'),
    ]);
    await drain();
    const [moment] = await db.select().from(timelineMoments);
    await db
      .update(timelineMoments)
      .set({ aiTitle: 'Launch plan and salary', aiSourceFingerprint: moment?.sourceFingerprint })
      .where(eq(timelineMoments.id, moment?.id ?? ''));

    await db
      .update(rawEvents)
      .set({ contentText: 'redacted###' })
      .where(eq(rawEvents.id, second ?? ''));
    await drain();

    const [after] = await db.select().from(timelineMoments);
    expect(after?.aiTitle).toBeNull();
  });

  it('drops generated text when a member outside the presented sample is edited', async () => {
    await insert(
      Array.from({ length: 250 }, (_, index) =>
        workflowRun(1000 + index, minutes(index), 'success'),
      ),
    );
    await drain();
    const [moment] = await db.select().from(timelineMoments);
    await db
      .update(timelineMoments)
      .set({ aiTitle: 'Nightly runs green', aiSourceFingerprint: moment?.sourceFingerprint })
      .where(eq(timelineMoments.id, moment?.id ?? ''));
    const [oldest] = await db.select().from(rawEvents).orderBy(rawEvents.occurredAt).limit(1);

    await db
      .update(rawEvents)
      .set({ contentText: 'edited at the source' })
      .where(eq(rawEvents.id, oldest?.id ?? ''));
    await drain();

    const [after] = await db.select().from(timelineMoments);
    expect(after?.eventCount).toBe(250);
    expect(after?.aiTitle).toBeNull();
  });

  it('discards a headline whose evidence was edited while it was being written', async () => {
    const [first, second] = await insert([
      telegram(minutes(0), 'Launch plan for the pilot'),
      telegram(minutes(1), 'Salary for Ada is 9000'),
    ]);
    await drain();
    const [moment] = await db.select().from(timelineMoments);
    const chatStructured = vi.fn().mockImplementation(async () => {
      // The source redacts the message while the model is still answering.
      await db
        .update(rawEvents)
        .set({ contentText: 'Message removed, admin' })
        .where(eq(rawEvents.id, second ?? ''));
      await drain();
      return {
        object: {
          title: 'Ada salary agreed',
          summary: 'Ada will be paid 9000.',
          topicLabels: [],
          previewEventIds: [first],
        },
        model: 'test-model',
      };
    });

    await expect(
      generateTimelineMomentHeadline(
        db,
        { teamId: TEAM, momentId: moment?.id ?? '' },
        { chatStructured: chatStructured as never },
      ),
    ).resolves.toEqual({ status: 'skipped', reason: 'stale' });
    expect(chatStructured).toHaveBeenCalled();
    const [after] = await db.select().from(timelineMoments);
    expect(after?.aiTitle).toBeNull();
  });

  it('discards an in-flight headline after a metadata redaction, even across a rebuild replay', async () => {
    const [first, second] = await insert([
      telegram(minutes(0), 'Launch plan for the pilot'),
      telegram(minutes(1), 'Agreed, ship Friday', {
        sourceMetadata: {
          tg_chat_id: '-100',
          tg_chat_title: 'Founders',
          tg_sender_name: 'Ada Secret',
        },
      }),
    ]);
    await drain();
    const [moment] = await db.select().from(timelineMoments);
    const chatStructured = vi.fn().mockImplementation(async () => {
      await db
        .update(rawEvents)
        .set({
          sourceMetadata: { tg_chat_id: '-100', tg_chat_title: 'Founders', tg_sender_name: 'Ada' },
        })
        .where(eq(rawEvents.id, second ?? ''));
      await drain();
      // A routine rebuild replays every event without changing any.
      await rebuild();
      return {
        object: {
          title: 'Ada Secret agrees to ship Friday',
          summary: 'Ada Secret agreed to ship the pilot on Friday.',
          topicLabels: [],
          previewEventIds: [first],
        },
        model: 'test-model',
      };
    });

    await expect(
      generateTimelineMomentHeadline(
        db,
        { teamId: TEAM, momentId: moment?.id ?? '' },
        { chatStructured: chatStructured as never },
      ),
    ).resolves.toEqual({ status: 'skipped', reason: 'stale' });
    expect(chatStructured).toHaveBeenCalled();
    const [after] = await db.select().from(timelineMoments);
    expect(after?.aiTitle).toBeNull();
  });

  it('discards an in-flight headline after a member is removed and restored redacted', async () => {
    const meta = { tg_chat_id: '-100', tg_chat_title: 'Founders' };
    const [first, second] = await insert([
      telegram(minutes(0), 'Launch plan for the pilot'),
      telegram(minutes(1), 'Agreed, ship Friday', {
        sourceMetadata: { ...meta, tg_sender_name: 'Ada Secret' },
      }),
    ]);
    await drain();
    const [moment] = await db.select().from(timelineMoments);
    const chatStructured = vi.fn().mockImplementation(async () => {
      await db
        .update(rawEvents)
        .set({ sourceMetadata: { ...meta, tg_sender_name: 'Ada Secret', deleted: true } })
        .where(eq(rawEvents.id, second ?? ''));
      await drain();
      await db
        .update(rawEvents)
        .set({ sourceMetadata: { ...meta, tg_sender_name: 'Ada' } })
        .where(eq(rawEvents.id, second ?? ''));
      await drain();
      return {
        object: {
          title: 'Ada Secret agrees to ship Friday',
          summary: 'Ada Secret agreed to ship the pilot on Friday.',
          topicLabels: [],
          previewEventIds: [first],
        },
        model: 'test-model',
      };
    });

    await expect(
      generateTimelineMomentHeadline(
        db,
        { teamId: TEAM, momentId: moment?.id ?? '' },
        { chatStructured: chatStructured as never },
      ),
    ).resolves.toEqual({ status: 'skipped', reason: 'stale' });
    const [after] = await db.select().from(timelineMoments);
    expect(after?.eventCount).toBe(2);
    expect(after?.aiTitle).toBeNull();
  });

  it('opens the exact moment a link names, not a newer moment holding it as an alias', async () => {
    await insert([telegram(minutes(0), 'morning'), telegram(minutes(30), 'afternoon')]);
    await drain();
    const [older, newer] = await db.select().from(timelineMoments).orderBy(timelineMoments.endedAt);
    const named = `moment:${older?.momentKey ?? ''}`;
    await db
      .update(timelineMoments)
      .set({ legacyKeys: [named] })
      .where(eq(timelineMoments.id, newer?.id ?? ''));

    const timeline = withTeam(db, TEAM, OWNER).timeline;
    await expect(timeline.getMomentByPublicId(named)).resolves.toMatchObject({ id: older?.id });
  });

  it('counts every CI run in a daily rollup, not only the presented sample', async () => {
    await insert([
      workflowRun(1, minutes(0), 'failure'),
      ...Array.from({ length: 200 }, (_, index) =>
        workflowRun(100 + index, minutes(1 + index), 'success'),
      ),
    ]);
    await drain();
    const [rollup] = await db.select().from(timelineMoments);
    expect(rollup?.deterministicTitle).toContain('1 failed');
    expect(rollup?.deterministicTitle).toContain('200 passed');
    expect((rollup?.metadata as { ci?: { runs: number } }).ci?.runs).toBe(201);
  });

  it('sends nothing to the model while a withdrawn opener is still projected', async () => {
    const meta = { tg_chat_id: '-100', tg_chat_title: 'Founders', tg_sender_name: 'Ada' };
    const [opener] = await insert([
      telegram(minutes(0), 'Salary for Ada is 9000, keep this quiet'),
      telegram(minutes(1), 'Launch plan for the pilot'),
      telegram(minutes(2), 'Agreed, ship Friday'),
    ]);
    await drain();
    const [moment] = await db.select().from(timelineMoments);
    await db
      .update(rawEvents)
      .set({ sourceMetadata: { ...meta, deleted: true } })
      .where(eq(rawEvents.id, opener ?? ''));
    const chatStructured = vi.fn();

    await expect(
      generateTimelineMomentHeadline(
        db,
        { teamId: TEAM, momentId: moment?.id ?? '' },
        { chatStructured: chatStructured as never },
      ),
    ).resolves.toEqual({ status: 'skipped', reason: 'pending_refresh' });
    expect(chatStructured).not.toHaveBeenCalled();
  });

  it('spends no model call on one short chat message, even with a weak title', async () => {
    await insert([telegram(minutes(0), 'Activity tomorrow')]);
    await drain();
    const [moment] = await db.select().from(timelineMoments);
    expect(moment?.deterministicTitle).toMatch(/activity/i);
    const chatStructured = vi.fn();

    await expect(
      generateTimelineMomentHeadline(
        db,
        { teamId: TEAM, momentId: moment?.id ?? '' },
        { chatStructured: chatStructured as never },
      ),
    ).resolves.toEqual({ status: 'skipped', reason: 'not_eligible' });
    expect(chatStructured).not.toHaveBeenCalled();
  });

  it('keeps a pin when a reset rekeys its session, even if pin cleanup runs mid-reset', async () => {
    // Delivered late: the live session is keyed by the 09:08 message.
    await insert([telegram(minutes(8), 'arrived first')]);
    await drain();
    await insert([telegram(minutes(0), 'sent first, delivered late')]);
    await drain();
    const [live] = await db.select().from(timelineMoments);
    const saved = `moment:${live?.momentKey ?? ''}`;
    await db.insert(userPins).values({
      teamId: TEAM,
      userId: OWNER,
      targetKind: 'timeline_moment',
      targetKey: saved,
      sortKey: 1024n,
    });
    const pins = withTeam(db, TEAM, OWNER).pins;

    await resetTeamTimelineMoments(db, TEAM);
    await rebuild();
    const [rebuilt] = await db.select().from(timelineMoments);
    // Chronological replay keys the session by the 09:00 message instead.
    expect(`moment:${rebuilt?.momentKey ?? ''}`).not.toBe(saved);
    await expect(pins.pruneDeletedTimelineMomentPins()).resolves.toBe(0);

    await restoreTimelineMomentAliases(db, TEAM);
    const current = `moment:${rebuilt?.momentKey ?? ''}`;
    await expect(pins.isPinnedMany([{ kind: 'timeline_moment', key: current }])).resolves.toEqual({
      [`timeline_moment:${current}`]: true,
    });
    await expect(pins.pruneDeletedTimelineMomentPins()).resolves.toBe(0);
  });
  it('keeps a saved id when an interrupted reset is run again', async () => {
    await insert([telegram(minutes(8), 'arrived first')]);
    await drain();
    await insert([telegram(minutes(0), 'sent first, delivered late')]);
    await drain();
    const [live] = await db.select().from(timelineMoments);
    const saved = `moment:${live?.momentKey ?? ''}`;

    // The first run stops after rebuilding, before handing ids on.
    await resetTeamTimelineMoments(db, TEAM);
    await rebuild();
    // A rerun across all workspaces must still find this one.
    expect(await listTeamsWithInterruptedTimelineMomentReset(db)).toEqual([TEAM]);
    await resetTeamTimelineMoments(db, TEAM);
    await rebuild();
    await restoreTimelineMomentAliases(db, TEAM);
    expect(await listTeamsWithInterruptedTimelineMomentReset(db)).toEqual([]);

    const [rebuilt] = await db.select().from(timelineMoments);
    expect(`moment:${rebuilt?.momentKey ?? ''}`).not.toBe(saved);
    expect(rebuilt?.legacyKeys).toContain(saved);
  });

  it('keeps a saved id when a second reset starts before the first one finishes', async () => {
    await insert([telegram(minutes(8), 'arrived first')]);
    await drain();
    await insert([telegram(minutes(0), 'sent first, delivered late')]);
    await drain();
    const [live] = await db.select().from(timelineMoments);
    const saved = `moment:${live?.momentKey ?? ''}`;

    const first = await resetTeamTimelineMoments(db, TEAM);
    await rebuild();
    // A workspace retry starts while the all-workspace run is about to finish.
    const second = await resetTeamTimelineMoments(db, TEAM);
    await expect(restoreTimelineMomentAliases(db, TEAM, first)).resolves.toBeNull();
    expect(await listTeamsWithInterruptedTimelineMomentReset(db)).toEqual([TEAM]);
    await rebuild();
    await restoreTimelineMomentAliases(db, TEAM, second);

    const [rebuilt] = await db.select().from(timelineMoments);
    expect(`moment:${rebuilt?.momentKey ?? ''}`).not.toBe(saved);
    expect(rebuilt?.legacyKeys).toContain(saved);
    expect(await listTeamsWithInterruptedTimelineMomentReset(db)).toEqual([]);
  });

  it('keeps walking a rebuild when the event a page ended on is deleted', async () => {
    const [first, second, third] = await insert([
      telegram(minutes(0), 'one'),
      telegram(minutes(1), 'two'),
      telegram(minutes(2), 'three'),
    ]);
    await drain();
    const page = await queueTeamTimelineMomentRebuild(db, TEAM, { limit: 1 });
    expect(page.next?.id).toBe(first);
    await db.delete(rawEvents).where(eq(rawEvents.id, first ?? ''));

    const rest = await queueTeamTimelineMomentRebuild(db, TEAM, { after: page.next, limit: 5 });
    expect(rest.queued).toBe(2);
    expect(rest.next?.id).toBe(third);
    expect(second).toBeDefined();
  });

  it('writes nothing while a suspended workspace is inspected read-only', async () => {
    await insert([telegram(minutes(0), 'hello')]);
    registerOperatorContextResolver(() =>
      Promise.resolve({
        actorUserId: MEMBER,
        actorEmail: 'operator@example.test',
        effectiveUserId: OWNER,
        teamId: TEAM,
        sessionId: '99999999-9999-4999-8999-999999999999',
        readOnly: true,
      }),
    );
    try {
      await expect(materializeTeamTimelineMoments(db, TEAM, { wait: true })).resolves.toMatchObject(
        { processed: 0 },
      );
    } finally {
      registerOperatorContextResolver(() => Promise.resolve(null));
    }
    expect(await db.select().from(timelineMoments)).toEqual([]);
    expect(await db.select().from(timelineMomentRefreshQueue)).toHaveLength(1);
  });

  it('holds headlines back until a pending reset completes', async () => {
    await insert([telegram(minutes(0), 'launch plan'), telegram(minutes(1), 'ship Friday')]);
    await drain();
    const [moment] = await db.select().from(timelineMoments);
    expect(moment?.headlineRequestedAt).not.toBeNull();
    const later = { now: new Date(Date.now() + 24 * 60 * 60 * 1000) };
    // An application rollback marks every workspace this way before rolling forward.
    await db.insert(timelineMomentRefreshQueue).values({ teamId: TEAM, generation: -1 });
    const chatStructured = vi.fn();

    expect(await listDueTimelineMomentHeadlines(db, later)).toEqual([]);
    await expect(
      generateTimelineMomentHeadline(
        db,
        { teamId: TEAM, momentId: moment?.id ?? '' },
        { chatStructured: chatStructured as never },
      ),
    ).resolves.toEqual({ status: 'skipped', reason: 'pending_reset' });
    expect(chatStructured).not.toHaveBeenCalled();

    await restoreTimelineMomentAliases(db, TEAM);
    expect((await listDueTimelineMomentHeadlines(db, later)).map((due) => due.momentId)).toEqual([
      moment?.id,
    ]);
  });

  it('leaves a disabled workspace queued until it is active again', async () => {
    await insert([telegram(minutes(0), 'launch plan'), telegram(minutes(1), 'ship Friday')]);
    await drain();
    await insert([telegram(minutes(2), 'one more thing')]);
    const later = { now: new Date(Date.now() + 24 * 60 * 60 * 1000) };
    await db.execute(sql`UPDATE teams SET disabled_at = now() WHERE id = ${TEAM}`);

    expect(await listTeamsWithPendingTimelineMoments(db)).toEqual([]);
    expect(await listDueTimelineMomentHeadlines(db, later)).toEqual([]);

    await db.execute(sql`UPDATE teams SET disabled_at = NULL WHERE id = ${TEAM}`);
    expect(await listTeamsWithPendingTimelineMoments(db)).toEqual([TEAM]);
    expect(await listDueTimelineMomentHeadlines(db, later)).toHaveLength(1);
  });

  it('writes no projection for a disabled or deleting workspace, even when asked directly', async () => {
    await insert([telegram(minutes(0), 'hello')]);
    await db.execute(sql`UPDATE teams SET deletion_started_at = now() WHERE id = ${TEAM}`);

    await expect(materializeTeamTimelineMoments(db, TEAM, { wait: true })).resolves.toMatchObject({
      processed: 0,
      remaining: false,
    });
    await expect(queueTeamTimelineMomentRebuild(db, TEAM)).resolves.toMatchObject({ queued: 0 });
    await expect(resetTeamTimelineMoments(db, TEAM)).rejects.toThrow('not active');
    expect(await db.select().from(timelineMoments)).toEqual([]);
  });

  it('places an event again when its time changes', async () => {
    const [, , late] = await insert([
      telegram(minutes(0), 'launch plan'),
      telegram(minutes(1), 'ship Friday'),
      telegram(minutes(40), 'one more thing'),
    ]);
    await drain();
    expect((await moments()).map((row) => row.eventCount).sort()).toEqual([1, 2]);

    await db
      .update(rawEvents)
      .set({ occurredAt: minutes(2) })
      .where(eq(rawEvents.id, late ?? ''));
    await drain();
    expect((await moments()).map((row) => row.eventCount)).toEqual([3]);
  });

  it('leaves a headline to the newer request while the conversation is still going', async () => {
    await insert([telegram(minutes(0), 'launch plan'), telegram(minutes(1), 'ship Friday')]);
    await drain();
    const [moment] = await db.select().from(timelineMoments);
    const chatStructured = vi.fn();

    // This job was queued for a request made before the latest messages arrived.
    await expect(
      generateTimelineMomentHeadline(
        db,
        {
          teamId: TEAM,
          momentId: moment?.id ?? '',
          requestedAt: new Date(Date.now() - 86_400_000),
        },
        { chatStructured: chatStructured as never },
      ),
    ).resolves.toEqual({ status: 'skipped', reason: 'not_due' });
    expect(chatStructured).not.toHaveBeenCalled();
  });

  it('keeps every old id when one batch adds more members than presentation reads', async () => {
    await insert(
      Array.from({ length: 250 }, (_, index) =>
        workflowRun(1000 + index, minutes(index), 'success'),
      ),
    );
    const result = await materializeTeamTimelineMoments(db, TEAM, { wait: true });
    expect(result.processed).toBe(250);
    const [rollup] = await db.select().from(timelineMoments);
    expect(rollup?.eventCount).toBe(250);
    // The oldest runs fall outside the newest-200 presentation sample.
    const oldest = await db.select().from(rawEvents).orderBy(rawEvents.occurredAt).limit(5);
    const expected = oldest.flatMap((event) => timelineLegacyMomentIds(event, 'UTC'));
    expect(expected.length).toBeGreaterThan(0);
    expect(rollup?.legacyKeys).toEqual(expect.arrayContaining(expected));
  });
});
