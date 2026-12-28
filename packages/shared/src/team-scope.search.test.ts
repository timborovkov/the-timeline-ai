import { PGlite } from '@electric-sql/pglite';
import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';
import { drizzle } from 'drizzle-orm/pglite';
import type { ZodType } from 'zod';

import { retrieveWorkspaceContext } from '#src/agent/retrieval.js';
import type { ChatStructuredInput, ChatStructuredResult } from '#src/llm/chat.js';
import type { EmbedResult } from '#src/llm/embed.js';
import type { SearchHit, SearchOpts } from '#src/qdrant/client.js';
import { enrichEvidenceContext } from '#src/retrieval/context.js';
import { withTeam } from '#src/team-scope.js';
import { applyDbMigrations } from '#src/test/pglite.js';
import { generateAndStoreTimelineMomentPresentation } from '#src/timeline-moments/generation.js';
import { timelineMomentPublicId } from '#src/timeline-moments/header.js';
import {
  buildTimelineMoments,
  timelineMomentLookupPlan,
  type TimelineMomentEvent,
} from '#src/timeline-moments/index.js';
import {
  buildTimelineMomentPresentationCacheFingerprint,
  buildTimelineMomentPresentationCacheKey,
} from '#src/timeline-moments/presentation.js';

// These tests protect the semantic retrieval contract the agent depends on:
// query text is embedded once, vector hits are only a first pass, and Postgres
// hydration still enforces team/visibility boundaries before evidence reaches
// chat, search, or outbound MCP callers.

const TEAM_A = '11111111-1111-1111-1111-111111111111';
const TEAM_B = '22222222-2222-2222-2222-222222222222';
const OWNER = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const MEMBER = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const OUTSIDER = 'cccccccc-cccc-cccc-cccc-cccccccccccc';

const TEAM_EVENT = '00000000-0000-0000-0000-000000000101';
const PRIVATE_EVENT = '00000000-0000-0000-0000-000000000102';
const SPECIFIC_EVENT = '00000000-0000-0000-0000-000000000103';
const OTHER_TEAM_EVENT = '00000000-0000-0000-0000-000000000201';
const NULL_ANCHORED_ID = '00000000-0000-0000-0000-000000000301';
const RELATED_EVENT = '00000000-0000-0000-0000-000000000401';
const RELATED_PRIVATE_EVENT = '00000000-0000-0000-0000-000000000402';
const INTEGRATION_OBJECT_EVENT = '00000000-0000-0000-0000-000000000501';
const INTEGRATION_EXTERNAL_EVENT = '00000000-0000-0000-0000-000000000502';
const INTEGRATION_OTHER_TEAM_EVENT = '00000000-0000-0000-0000-000000000503';
const WORKFLOW_CI_EVENT = '00000000-0000-0000-0000-000000000504';
const WORKFLOW_DEPLOY_EVENT = '00000000-0000-0000-0000-000000000505';
const WORKFLOW_METADATA_EVENT = '00000000-0000-0000-0000-000000000506';
const CHAT_EVENT_A = '00000000-0000-0000-0000-000000000601';
const CHAT_EVENT_B = '00000000-0000-0000-0000-000000000602';
const CHAT_EVENT_C = '00000000-0000-0000-0000-000000000603';
const ARTIFACT_CLUSTER = '30000000-0000-0000-0000-000000000101';

const TEAM_FACT = '10000000-0000-0000-0000-000000000101';
const OTHER_TEAM_FACT = '10000000-0000-0000-0000-000000000201';
const ENTITY_ID = '20000000-0000-0000-0000-000000000101';

type Db = ReturnType<typeof drizzle>;

async function seed(pg: PGlite): Promise<void> {
  await pg.exec(`
    INSERT INTO teams (id, slug, name)
    VALUES
      ('${TEAM_A}', 'search-team-a', 'Search Team A'),
      ('${TEAM_B}', 'search-team-b', 'Search Team B');

    INSERT INTO users (id, email, name)
    VALUES
      ('${OWNER}', 'search-owner@example.com', 'Search Owner'),
      ('${MEMBER}', 'search-member@example.com', 'Search Member'),
      ('${OUTSIDER}', 'search-outsider@example.com', 'Search Outsider');

    INSERT INTO team_members (team_id, user_id, role)
    VALUES
      ('${TEAM_A}', '${OWNER}', 'owner'),
      ('${TEAM_A}', '${MEMBER}', 'member'),
      ('${TEAM_B}', '${OUTSIDER}', 'owner');

    INSERT INTO raw_events
      (id, team_id, author_user_id, visibility_owner_user_id, source, content_text, occurred_at, visibility, visibility_user_ids, source_metadata)
    VALUES
      ('${TEAM_EVENT}', '${TEAM_A}', '${OWNER}', '${OWNER}', 'web', 'Acme renewal needs a pricing proposal by Friday.', '2026-06-01T09:00:00Z', 'team', NULL, '{"kind":"team"}'::jsonb),
      ('${PRIVATE_EVENT}', '${TEAM_A}', '${OWNER}', '${OWNER}', 'web', 'Owner private compensation note for Acme.', '2026-06-01T10:00:00Z', 'private', NULL, '{"kind":"private"}'::jsonb),
      ('${SPECIFIC_EVENT}', '${TEAM_A}', '${OWNER}', '${OWNER}', 'slack', 'Specific-users Acme escalation for the member.', '2026-06-01T11:00:00Z', 'specific_users', ARRAY['${MEMBER}'::uuid], '{"kind":"specific"}'::jsonb),
      ('${RELATED_EVENT}', '${TEAM_A}', '${OWNER}', '${OWNER}', 'integration', 'GitHub PR merged for the Acme pricing proposal.', '2026-06-01T13:00:00Z', 'team', NULL, '{"kind":"related"}'::jsonb),
      ('${RELATED_PRIVATE_EVENT}', '${TEAM_A}', '${OWNER}', '${OWNER}', 'telegram', 'Private Acme pricing side note.', '2026-06-01T14:00:00Z', 'private', NULL, '{"kind":"private-related"}'::jsonb),
      ('${OTHER_TEAM_EVENT}', '${TEAM_B}', '${OUTSIDER}', '${OUTSIDER}', 'web', 'Other team Acme proposal should never hydrate.', '2026-06-01T12:00:00Z', 'team', NULL, '{"kind":"other-team"}'::jsonb);

    INSERT INTO entities (id, team_id, type, canonical_name)
    VALUES ('${ENTITY_ID}', '${TEAM_A}', 'company', 'Acme');

    INSERT INTO facts (id, team_id, raw_event_id, statement, confidence, model_version)
    VALUES
      ('${TEAM_FACT}', '${TEAM_A}', '${TEAM_EVENT}', 'Acme renewal needs pricing by Friday.', 0.95, 'test-model'),
      ('${OTHER_TEAM_FACT}', '${TEAM_B}', '${OTHER_TEAM_EVENT}', 'Other team Acme fact.', 0.95, 'test-model');
  `);
}

function hit(
  eventId: string | null,
  score: number,
  overrides: Partial<SearchHit['payload']> = {},
): SearchHit {
  return {
    id: eventId ?? NULL_ANCHORED_ID,
    score,
    payload: {
      team_id: TEAM_A,
      source_kind: 'raw_event',
      event_id: eventId,
      fact_id: null,
      object_id: null,
      note_id: null,
      change_id: null,
      entity_id: null,
      entity_ids: [],
      source: 'web',
      occurred_at: '2026-06-01T09:00:00.000Z',
      author_user_id: OWNER,
      visibility: 'team',
      visibility_user_ids: null,
      visibility_owner_user_id: OWNER,
      embedding_model: 'test-embedding-model',
      source_scope: 'event',
      source_id: eventId ?? NULL_ANCHORED_ID,
      chunk_index: 0,
      document_id: null,
      document_version_id: null,
      document_chunk_id: null,
      folder_id: null,
      owner_user_id: null,
      updated_at: null,
      meeting_id: null,
      meeting_chunk_id: null,
      speaker: null,
      ...overrides,
    },
  };
}

describe('withTeam timeline semantic search', () => {
  let pg: PGlite;
  let db: Db;
  let embeddedTexts: string[];
  let qdrantCalls: { teamId: string; userId: string; vector: number[]; opts: SearchOpts }[];
  let hits: SearchHit[];

  it('ranks newer Telegram corrections after SQL visibility checks and preserves historical ordering', async () => {
    await pg.exec(
      `UPDATE raw_events SET source='telegram', occurred_at='2026-11-11T12:00:00Z' WHERE id='${RELATED_EVENT}';`,
    );
    hits = [
      hit('old', 0.82, { event_id: TEAM_EVENT }),
      hit('new', 0.8, { event_id: RELATED_EVENT }),
      hit('private', 0.99, { event_id: PRIVATE_EVENT }),
    ];
    const input = { query: 'Acme', rankingNow: new Date('2026-11-11T12:00:00Z'), limit: 1 };
    const fresh = await scopeFor(MEMBER).timeline.searchEvents(input);
    expect(fresh.map((row) => row.eventId)).toEqual([RELATED_EVENT]);
    expect(fresh[0]?.score).toBe(0.8);
    expect(fresh[0]?.ranking?.freshnessBoost).toBe(0.05);
    const next = await scopeFor(MEMBER).timeline.searchEvents({ ...input, offset: 1 });
    expect(next.map((row) => row.eventId)).toEqual([TEAM_EVENT]);
    const historical = await scopeFor(MEMBER).timeline.searchEvents({
      ...input,
      ranking: 'relevance',
    });
    expect(historical.map((row) => row.eventId)).toEqual([TEAM_EVENT]);
  });

  it('controls an obsolete calendar pin through its current notice without duplicates', async () => {
    await pg.query(
      `UPDATE raw_events SET source='calendar', content_text='Scheduled: Digest', source_metadata='{"action":"scheduled","calendar_event_id":"calendar-a"}'::jsonb WHERE id=$1`,
      [TEAM_EVENT],
    );
    const legacy = 'moment:calendar:calendar-a';
    await pg.query(
      `INSERT INTO user_pins (team_id,user_id,target_kind,target_key,sort_key) VALUES ($1,$2,'timeline_moment',$3,0)`,
      [TEAM_A, OWNER, legacy],
    );
    const scope = scopeFor(OWNER);
    const current = buildTimelineMoments(
      await scope.timeline.getEventsByIds([TEAM_EVENT]),
      new Map(),
    )[0];
    if (!current) throw new Error('Expected notice');
    const ref = { kind: 'timeline_moment' as const, key: current.id };
    expect(await scope.pins.isPinned(ref)).toBe(true);
    expect(await scope.pins.isPinnedMany([ref])).toEqual({
      [`timeline_moment:${current.id}`]: true,
    });
    const legacyRef = { kind: 'timeline_moment' as const, key: legacy };
    expect(await scope.pins.isPinned(legacyRef)).toBe(true);
    expect(await scope.pins.isPinnedMany([legacyRef, ref])).toEqual({
      [`timeline_moment:${legacy}`]: true,
      [`timeline_moment:${current.id}`]: true,
    });
    await scope.pins.pin(ref);
    expect((await scope.pins.list()).items).toHaveLength(1);
    expect(await scope.pins.unpin(ref)).toBe(true);
    expect((await scope.pins.list()).items).toHaveLength(0);
  });

  it('resolves legacy per-run workflow pins to the daily CI rollup that replaced them', async () => {
    for (const [id, run, time] of [
      [TEAM_EVENT, 'run-a', '2026-06-27T18:00:00Z'],
      [RELATED_EVENT, 'run-b', '2026-06-27T18:05:00Z'],
    ]) {
      await pg.query(
        `UPDATE raw_events SET source='integration', content_text='Workflow CI succeeded', occurred_at=$2, source_metadata=$3::jsonb WHERE id=$1`,
        [
          id,
          time,
          JSON.stringify({
            provider: 'github',
            external_object_id: run,
            github: {
              type: 'workflow_run',
              action: 'completed',
              repo: 'fixture/repo',
              workflow_name: 'CI',
              head_branch: 'main',
            },
          }),
        ],
      );
    }
    const scope = scopeFor(OWNER);
    // Ids a client built before CI runs rolled up per repository and day.
    const legacyRuns = buildTimelineMoments(
      await scope.timeline.getEventsByIds([TEAM_EVENT, RELATED_EVENT]),
      new Map(),
    );
    const sharedLegacy = legacyRuns[0]?.legacyIds?.find((id) =>
      legacyRuns[1]?.legacyIds?.includes(id),
    );
    if (legacyRuns.length !== 2 || !sharedLegacy) throw new Error('Expected two legacy runs');
    const { moments } = await scope.timeline.listMomentsForEvents([TEAM_EVENT, RELATED_EVENT]);
    expect(moments).toHaveLength(1);
    const rollup = timelineMomentPublicId(moments[0]?.momentKey ?? '');
    await pg.query(
      `INSERT INTO user_pins (team_id,user_id,target_kind,target_key,sort_key) VALUES ($1,$2,'timeline_moment',$3,0)`,
      [TEAM_A, OWNER, sharedLegacy],
    );

    expect((await scope.pins.list()).items[0]?.href).toContain(encodeURIComponent(rollup));
    const rollupRef = { kind: 'timeline_moment' as const, key: rollup };
    const runRefs = legacyRuns.map((run) => ({ kind: 'timeline_moment' as const, key: run.id }));
    expect(await scope.pins.isPinnedMany([rollupRef, ...runRefs])).toEqual(
      Object.fromEntries(
        [rollupRef, ...runRefs].map((ref) => [`timeline_moment:${ref.key}`, true]),
      ),
    );
    await scope.pins.pin(rollupRef);
    expect((await scope.pins.list()).items).toHaveLength(1);
    expect(await scope.pins.unpin(rollupRef)).toBe(true);
    expect((await scope.pins.list()).items).toHaveLength(0);
  });

  it('answers pin checks without reading events when nothing on the page is pinned', async () => {
    // Separate repositories keep separate daily CI moments.
    for (const [id, run, repo, time] of [
      [TEAM_EVENT, 'run-a', 'fixture/repo', '2026-06-27T18:00:00Z'],
      [RELATED_EVENT, 'run-b', 'fixture/other', '2026-06-27T18:05:00Z'],
    ]) {
      await pg.query(
        `UPDATE raw_events SET source='integration', content_text='Workflow CI succeeded', occurred_at=$2, source_metadata=$3::jsonb WHERE id=$1`,
        [
          id,
          time,
          JSON.stringify({
            provider: 'github',
            external_object_id: run,
            github: { type: 'workflow_run', action: 'completed', repo, workflow_name: 'CI' },
          }),
        ],
      );
    }
    const scope = scopeFor(OWNER);
    const refs = (
      await scope.timeline.listMomentsForEvents([TEAM_EVENT, RELATED_EVENT])
    ).moments.map((moment) => ({
      kind: 'timeline_moment' as const,
      key: timelineMomentPublicId(moment.momentKey),
    }));
    const [first, second] = refs;
    if (!first || !second || refs.length !== 2) throw new Error('Expected two workflow moments');
    const query = vi.spyOn(pg, 'query');
    const rawEventReads = () =>
      query.mock.calls.filter(([text]) => text.includes('"raw_events"')).length;
    try {
      expect(await scope.pins.isPinnedMany([])).toEqual({});
      expect(await scope.pins.isPinnedMany(refs)).toEqual({
        [`timeline_moment:${first.key}`]: false,
        [`timeline_moment:${second.key}`]: false,
      });
      await pg.query(
        `INSERT INTO user_pins (team_id,user_id,target_kind,target_key,sort_key) VALUES ($1,$2,'object',$3,0)`,
        [TEAM_A, OWNER, ENTITY_ID],
      );
      expect(await scope.pins.isPinnedMany(refs)).toEqual({
        [`timeline_moment:${first.key}`]: false,
        [`timeline_moment:${second.key}`]: false,
      });
      expect(rawEventReads()).toBe(0);
    } finally {
      query.mockRestore();
    }
    await scope.pins.pin(second);
    expect(await scope.pins.isPinnedMany(refs)).toEqual({
      [`timeline_moment:${first.key}`]: false,
      [`timeline_moment:${second.key}`]: true,
    });
  });

  it('finds an older legacy workflow pin when newer pinned workflows fill the shared lookup', async () => {
    await pg.query(
      `UPDATE raw_events SET source='integration', content_text='Workflow succeeded', occurred_at='2026-06-27T01:00:00Z', source_metadata=$2::jsonb WHERE id=$1`,
      [
        TEAM_EVENT,
        JSON.stringify({
          provider: 'github',
          external_object_id: 'run-oldest',
          github: { type: 'workflow_run', repo: 'fixture/oldest', head_branch: 'main' },
        }),
      ],
    );
    // Seventeen newer pinned workflows with 300 runs each exceed the shared
    // lookup's row cap and would crowd the oldest pin's single run out.
    await pg.query(
      `INSERT INTO raw_events (team_id, author_user_id, source, content_text, occurred_at, visibility, source_metadata)
      SELECT $1::uuid, $2::uuid, 'integration', 'Workflow succeeded',
        '2026-06-27T10:00:00Z'::timestamptz + (n * interval '1 second'), 'team',
        jsonb_build_object('provider','github','external_object_id','run-' || r || '-' || n,
          'github', jsonb_build_object('type','workflow_run','repo','fixture/repo-' || r,'head_branch','main'))
      FROM generate_series(1, 17) r, generate_series(1, 300) n`,
      [TEAM_A, OWNER],
    );
    const scope = scopeFor(OWNER);
    const current = buildTimelineMoments(
      await scope.timeline.getEventsByIds([TEAM_EVENT]),
      new Map(),
    )[0];
    const legacy = current?.legacyIds?.find((id) => id.includes('fixture/oldest'));
    if (!current || !legacy) throw new Error('Expected a legacy workflow moment');
    const keys = [
      legacy,
      ...Array.from(
        { length: 17 },
        (_, index) =>
          `moment:integration:github:workflow_run:fixture/repo-${String(index + 1)}:workflow:main:2026-06-27`,
      ),
    ];
    for (const [index, key] of keys.entries()) {
      await pg.query(
        `INSERT INTO user_pins (team_id,user_id,target_kind,target_key,sort_key) VALUES ($1,$2,'timeline_moment',$3,$4)`,
        [TEAM_A, OWNER, key, index],
      );
    }
    const ref = { kind: 'timeline_moment' as const, key: current.id };
    // A page at least as large as the pin list resolves through the stored pins.
    const page = [
      ref,
      ...Array.from({ length: 17 }, (_, index) => ({
        kind: 'timeline_moment' as const,
        key: `moment:email:unpinned-${String(index)}`,
      })),
    ];
    expect(await scope.pins.isPinned(ref)).toBe(true);
    expect(await scope.pins.isPinnedMany(page)).toEqual(
      Object.fromEntries(page.map((item) => [`timeline_moment:${item.key}`, item === ref])),
    );
  });

  it('bounds alias lookups by the page when many moments are pinned elsewhere', async () => {
    await pg.query(
      `UPDATE raw_events SET source='calendar', content_text='Scheduled: Digest', source_metadata='{"action":"scheduled","calendar_event_id":"calendar-a"}'::jsonb WHERE id=$1`,
      [TEAM_EVENT],
    );
    await pg.query(
      `INSERT INTO user_pins (team_id,user_id,target_kind,target_key,sort_key)
      SELECT $1::uuid, $2::uuid, 'timeline_moment', 'moment:calendar:' || key, sort
      FROM (SELECT 'off-page-' || n AS key, n AS sort FROM generate_series(1, 40) n
        UNION ALL SELECT 'calendar-a', 0) pins`,
      [TEAM_A, OWNER],
    );
    const scope = scopeFor(OWNER);
    const current = buildTimelineMoments(
      await scope.timeline.getEventsByIds([TEAM_EVENT]),
      new Map(),
    )[0];
    if (!current) throw new Error('Expected notice');
    const ref = { kind: 'timeline_moment' as const, key: current.id };
    const query = vi.spyOn(pg, 'query');
    try {
      expect(await scope.pins.isPinnedMany([ref])).toEqual({
        [`timeline_moment:${current.id}`]: true,
      });
      const rawEventReads = query.mock.calls.filter(([text]) =>
        text.includes('"raw_events"'),
      ).length;
      expect(rawEventReads).toBeLessThan(10);
    } finally {
      query.mockRestore();
    }
    expect(await scope.pins.isPinned(ref)).toBe(true);
  });

  it('finds and preserves a pinned notice beyond unrelated lookup candidates', async () => {
    await pg.query(
      `UPDATE raw_events SET source='system', content_text='Completed task', occurred_at='2026-06-27T18:00:00Z', source_metadata='{"kind":"object_update","entity_id":"target"}'::jsonb WHERE id=$1`,
      [TEAM_EVENT],
    );
    await pg.query(
      `INSERT INTO raw_events (team_id, author_user_id, source, content_text, occurred_at, visibility, source_metadata)
      SELECT $1::uuid, $2::uuid, 'system', 'Unrelated ' || n, '2026-06-27T18:00:30Z', 'team', jsonb_build_object('kind','object_update','entity_id','unrelated-' || n) FROM generate_series(1, 305) n`,
      [TEAM_A, OWNER],
    );
    const scope = scopeFor(OWNER);
    const target = await scope.timeline.getEventsByIds([TEAM_EVENT]);
    const moment = buildTimelineMoments(target, new Map())[0];
    if (!moment) throw new Error('Expected notice');
    const plan = timelineMomentLookupPlan(moment.id);
    if (!plan) throw new Error('Expected lookup plan');
    expect((await scope.timeline.listEventsForMomentLookup(plan)).map((row) => row.id)).toEqual([
      TEAM_EVENT,
    ]);
    await scope.pins.pin({ kind: 'timeline_moment', key: moment.id });
    expect((await scope.pins.list()).items).toHaveLength(1);
    expect(await scope.pins.pruneDeletedTimelineMomentPins()).toBe(0);
  });

  it('expands website scan moments through the scoped metadata predicate', async () => {
    await pg.query(
      `UPDATE raw_events SET source_metadata=jsonb_build_object('websiteScanId','fixture-scan') WHERE id=ANY($1::uuid[])`,
      [[TEAM_EVENT, PRIVATE_EVENT, OTHER_TEAM_EVENT]],
    );
    const rows = await scopeFor(MEMBER).timeline.listEventsForMomentLookup({
      source: 'web',
      limit: 20,
      metadataPredicates: [{ path: ['websiteScanId'], equals: 'fixture-scan' }],
    });
    expect(rows.map((row) => row.id)).toEqual([TEAM_EVENT]);
  });

  it('expands a short correction absent from semantic hits and excludes private replies', async () => {
    await pg.query(
      `UPDATE raw_events SET source='telegram',source_metadata=jsonb_build_object('tg_chat_id','correction-room'),occurred_at='2026-06-01T09:01:00Z' WHERE id=ANY($1::uuid[])`,
      [[TEAM_EVENT, RELATED_EVENT, PRIVATE_EVENT]],
    );
    await pg.query(`UPDATE raw_events SET content_text='Actually, Friday.' WHERE id=$1`, [
      RELATED_EVENT,
    ]);
    const result = await enrichEvidenceContext(scopeFor(MEMBER), { eventIds: [TEAM_EVENT] });
    expect(result.adapterFailures).toEqual([]);
    expect(result.evidence.map((row) => row.eventId)).toContain(RELATED_EVENT);
    expect(result.evidence.map((row) => row.eventId)).not.toContain(PRIVATE_EVENT);
    expect(result.evidence.find((row) => row.eventId === RELATED_EVENT)?.content).toContain(
      'Actually, Friday.',
    );
  });

  it('keeps text anchors when optional Slack attachments have no transcript', async () => {
    await pg.query(
      `UPDATE raw_events SET source='slack',source_metadata='{"slack_channel_id":"C-REVIEW","slack_thread_ts":"1780304460"}'::jsonb,occurred_at='2026-06-01T09:01:00Z' WHERE id=ANY($1::uuid[])`,
      [[TEAM_EVENT, RELATED_EVENT]],
    );
    await pg.query('UPDATE raw_events SET content_text=NULL WHERE id=$1', [RELATED_EVENT]);
    const result = await enrichEvidenceContext(scopeFor(MEMBER), { eventIds: [TEAM_EVENT] });
    expect(result.adapterFailures).toEqual([]);
    expect(result.evidence.map((row) => row.eventId)).toContain(TEAM_EVENT);
    expect(result.evidence.map((row) => row.eventId)).not.toContain(RELATED_EVENT);
    const invalidAnchor = await enrichEvidenceContext(scopeFor(MEMBER), {
      eventIds: [RELATED_EVENT],
    });
    expect(invalidAnchor.adapterFailures).toContainEqual({
      adapter: 'conversation_context',
      errorReason: 'EvidencePackError',
    });
  });

  it('discloses conversation evidence omitted by the downstream core budget', async () => {
    await pg.query(
      `UPDATE raw_events SET source='telegram',source_metadata='{"tg_chat_id":"long-thread"}'::jsonb WHERE id=$1`,
      [TEAM_EVENT],
    );
    for (let index = 0; index < 24; index++) {
      await pg.query(
        `INSERT INTO raw_events (id,team_id,author_user_id,source,content_text,occurred_at,visibility,source_metadata) VALUES ($1,$2,$3,'telegram',$4,'2026-06-01T09:01:00Z','team','{"tg_chat_id":"long-thread"}'::jsonb)`,
        [crypto.randomUUID(), TEAM_A, OWNER, `Reply ${index}`],
      );
    }
    const result = await enrichEvidenceContext(scopeFor(MEMBER), { eventIds: [TEAM_EVENT] });
    expect(result.adapterFailures).toEqual([]);
    expect(result.truncated).toBe(true);
    expect(result.evidence.filter((row) => row.role === 'core')).toHaveLength(24);
  });

  it('links records through visible facts without one read per event', async () => {
    const [shared, hidden, foreign] = [1, 2, 3].map(() => crypto.randomUUID());
    await pg.exec(`
      INSERT INTO entities (id, team_id, type, canonical_name) VALUES
        ('${shared}', '${TEAM_A}', 'project', 'Shared escalation'),
        ('${hidden}', '${TEAM_A}', 'project', 'Owner-only plan'),
        ('${foreign}', '${TEAM_B}', 'project', 'Other team plan');
      INSERT INTO facts (id, team_id, raw_event_id, statement, confidence, model_version) VALUES
        ('${shared}', '${TEAM_A}', '${SPECIFIC_EVENT}', 'Shared fact', 0.9, 'test-model'),
        ('${hidden}', '${TEAM_A}', '${PRIVATE_EVENT}', 'Hidden fact', 0.9, 'test-model');
      INSERT INTO fact_entities (fact_id, entity_id, role) VALUES
        ('${TEAM_FACT}', '${ENTITY_ID}', 'subject'),
        ('${shared}', '${shared}', 'subject'),
        ('${hidden}', '${hidden}', 'subject'),
        ('${OTHER_TEAM_FACT}', '${foreign}', 'subject');
    `);
    const eventIds = [SPECIFIC_EVENT, PRIVATE_EVENT, TEAM_EVENT, OTHER_TEAM_EVENT];
    const timeline = scopeFor(MEMBER).timeline;
    const query = vi.spyOn(pg, 'query');
    let factReads: number;
    try {
      expect(await timeline.listFactEntityIdsForEvents(eventIds)).toEqual([shared, ENTITY_ID]);
      factReads = query.mock.calls.filter(([text]) => text.includes('"facts"')).length;
    } finally {
      query.mockRestore();
    }
    expect(factReads).toBe(1);

    const context = await enrichEvidenceContext(scopeFor(MEMBER), { eventIds });
    expect(context.objects.map((object) => object.objectId)).toEqual([shared, ENTITY_ID]);
    const audited = await pg.query<{ target_id: string }>(
      `SELECT DISTINCT target_id FROM audit_log WHERE action='event.detail_read' AND actor_user_id=$1`,
      [MEMBER],
    );
    expect(audited.rows).toEqual([{ target_id: SPECIFIC_EVENT }]);
  });

  it('keeps pending board updates for their exactly associated object', async () => {
    const boardId = crypto.randomUUID(),
      boardItemId = crypto.randomUUID(),
      bundleId = crypto.randomUUID(),
      itemId = crypto.randomUUID();
    await pg.query(`INSERT INTO boards(id,team_id,name) VALUES ($1,$2,'Fixture pipeline')`, [
      boardId,
      TEAM_A,
    ]);
    await pg.query(
      `INSERT INTO board_items(id,team_id,board_id,entity_id,next_step) VALUES ($1,$2,$3,$4,'Old next step')`,
      [boardItemId, TEAM_A, boardId, ENTITY_ID],
    );
    await pg.query(
      `INSERT INTO agent_suggestions(id,team_id,source,title,dedupe_key) VALUES ($1,$2,'background','Board update','board-fixture')`,
      [bundleId, TEAM_A],
    );
    await pg.query(
      `INSERT INTO agent_suggestion_items(id,suggestion_id,team_id,operation,target_kind,target_id,title,dedupe_key,proposed_payload) VALUES ($1,$2,$3,'update','board_item_update',$4,'Next step','board-fixture',$5)`,
      [
        itemId,
        bundleId,
        TEAM_A,
        boardItemId,
        JSON.stringify({ boardItemId, field: 'nextStep', newValue: 'Confirm Friday' }),
      ],
    );
    const result = await enrichEvidenceContext(scopeFor(MEMBER), { objectIds: [ENTITY_ID] });
    expect(result.adapterFailures).toEqual([]);
    expect(result.objects[0]?.pending.map((item) => item.id)).toEqual([itemId]);
    expect(result.objects[0]?.currentBoardItems[0]?.values).toContain('Old next step');
    await pg.query(`UPDATE board_items SET archived_at=now() WHERE id=$1`, [boardItemId]);
    const archived = await enrichEvidenceContext(scopeFor(MEMBER), { objectIds: [ENTITY_ID] });
    expect(archived.objects[0]?.pending).toEqual([]);
  });

  it('retains pending tasks associated through their parent object', async () => {
    const bundle = crypto.randomUUID(),
      item = crypto.randomUUID();
    await pg.query(
      `INSERT INTO agent_suggestions(id,team_id,source,title,dedupe_key) VALUES ($1,$2,'background','Next action','parent-task')`,
      [bundle, TEAM_A],
    );
    await pg.query(
      `INSERT INTO agent_suggestion_items(id,suggestion_id,team_id,operation,target_kind,title,dedupe_key,proposed_payload) VALUES ($1,$2,$3,'create','task','Confirm launch','parent-task',$4::jsonb)`,
      [
        item,
        bundle,
        TEAM_A,
        JSON.stringify({ parentObjectId: ENTITY_ID, title: 'Confirm launch' }),
      ],
    );
    const result = await enrichEvidenceContext(scopeFor(MEMBER), { objectIds: [ENTITY_ID] });
    expect(result.adapterFailures).toEqual([]);
    expect(result.objects[0]?.pending.map((entry) => entry.id)).toContain(item);
  });

  it('discloses the bounded pool even when duplicate hits collapse to one event', async () => {
    hits = Array.from({ length: 200 }, (_, index) => ({
      ...hit(TEAM_EVENT, 0.8),
      id: `duplicate-${index}`,
    }));
    const summary: unknown[] = [];
    const result = await scopeFor(MEMBER).timeline.searchEvents({
      query: 'Acme',
      limit: 1,
      onRanking: (value) => {
        summary.push(value);
      },
    });
    expect(result).toHaveLength(1);
    expect(result[0]?.ranking?.candidateLimitReached).toBe(true);
    expect(summary).toEqual([
      { mode: 'balanced', candidateLimit: 200, candidateLimitReached: true },
    ]);
  });

  it('keeps current state separate from pending evidence and drops rejected proposals', async () => {
    const bundle = '90000000-0000-4000-8000-000000000001';
    const item = '90000000-0000-4000-8000-000000000002';
    await pg.exec(`
      INSERT INTO agent_suggestions (id,team_id,source,title,dedupe_key) VALUES ('${bundle}','${TEAM_A}','background','Acme correction','freshness');
      INSERT INTO agent_suggestion_items (id,suggestion_id,team_id,operation,target_kind,target_id,title,dedupe_key,proposed_payload)
      VALUES ('${item}','${bundle}','${TEAM_A}','update','object','${ENTITY_ID}','Correct Acme status','freshness','{"status":"blocked"}');
      INSERT INTO agent_suggestion_evidence (suggestion_id,team_id,raw_event_id,quote) VALUES ('${bundle}','${TEAM_A}','${TEAM_EVENT}','Acme correction');
    `);
    const scope = scopeFor(MEMBER);
    const pending = await enrichEvidenceContext(scope, { objectIds: [ENTITY_ID] });
    expect(pending.adapterFailures).toEqual([]);
    expect(pending.objects[0]?.current.canonical).toBe(true);
    expect(pending.objects[0]?.current.status).not.toBe('blocked');
    expect(pending.objects[0]?.pending[0]).toMatchObject({
      id: item,
      canonical: false,
      status: 'pending',
    });
    await scope.suggestions.rejectSuggestionItem(item);
    const rejected = await enrichEvidenceContext(scope, { objectIds: [ENTITY_ID] });
    expect(rejected.objects[0]?.pending).toEqual([]);
    expect(await scope.timeline.getEventWithFacts(TEAM_EVENT)).not.toBeNull();
  });

  it('discloses failed context adapters rather than claiming no conflict', async () => {
    const scope = scopeFor(MEMBER);
    const failed = {
      ...scope,
      objects: {
        ...scope.objects,
        getObjectWithProposals: () => Promise.reject(new Error('unavailable')),
      },
    };
    const context = await enrichEvidenceContext(failed, { objectIds: [ENTITY_ID] });
    expect(context.objects).toEqual([]);
    expect(context.adapterFailures).toEqual([{ adapter: 'current_record', errorReason: 'Error' }]);
  });

  beforeEach(async () => {
    pg = new PGlite();
    await applyDbMigrations(pg);
    await seed(pg);
    db = drizzle(pg);
    embeddedTexts = [];
    qdrantCalls = [];
    hits = [];
  }, 60_000);

  afterEach(async () => {
    await pg.close();
  });

  function qdrantSearch(
    teamId: string,
    userId: string,
    vector: number[],
    opts: SearchOpts,
  ): Promise<SearchHit[]> {
    qdrantCalls.push({ teamId, userId, vector, opts });
    return Promise.resolve(hits);
  }

  function scopeFor(userId: string) {
    return withTeam(db as never, TEAM_A, userId, {
      embed: ({ text }): Promise<EmbedResult> => {
        embeddedTexts.push(text);
        return Promise.resolve({ vector: [0.11, 0.22, 0.33], model: 'fake-embedding-model' });
      },
      qdrantSearch,
    });
  }

  it('embeds the query, forwards search filters, and hydrates ranked deduped events', async () => {
    hits = [
      hit(TEAM_EVENT, 0.7, {
        source_kind: 'raw_event',
        entity_ids: [ENTITY_ID],
      }),
      hit(TEAM_EVENT, 0.92, {
        source_kind: 'fact',
        fact_id: TEAM_FACT,
        entity_ids: [ENTITY_ID],
      }),
      hit(null, 0.99, { source_kind: 'object', event_id: null }),
      hit(OTHER_TEAM_EVENT, 0.98, { team_id: TEAM_B, fact_id: OTHER_TEAM_FACT }),
    ];

    const operation = { signal: new AbortController().signal, deadlineMs: Date.now() + 30_000 };
    const results = await scopeFor(OWNER).timeline.searchEvents({
      operation,
      query: 'Acme proposal',
      limit: 5,
      from: new Date('2026-06-01T00:00:00Z'),
      to: new Date('2026-06-02T00:00:00Z'),
      source: 'web',
      entityIds: [ENTITY_ID],
      sourceKind: ['raw_event', 'fact'],
    });

    expect(embeddedTexts).toEqual(['Acme proposal']);
    expect(qdrantCalls).toEqual([
      {
        teamId: TEAM_A,
        userId: OWNER,
        vector: [0.11, 0.22, 0.33],
        opts: {
          operation,
          limit: 5,
          from: new Date('2026-06-01T00:00:00Z'),
          to: new Date('2026-06-02T00:00:00Z'),
          source: 'web',
          entityIds: [ENTITY_ID],
          sourceKind: ['raw_event', 'fact'],
        },
      },
    ]);
    expect(results).toEqual([
      expect.objectContaining({
        eventId: TEAM_EVENT,
        score: 0.92,
        factIds: [TEAM_FACT],
        entityIds: [ENTITY_ID],
        snippet: 'Acme renewal needs pricing by Friday.',
      }),
    ]);
  });

  it('embeds a workspace retrieval query once across the sources it searches', async () => {
    const scope = scopeFor(OWNER);
    const result = await retrieveWorkspaceContext(scope, {
      query: 'Acme proposal',
      includeDocuments: true,
    });

    expect(result.queriedDocuments).toBe(true);
    expect(qdrantCalls.map((call) => call.opts.sourceKind)).toEqual(
      expect.arrayContaining(['doc_chunk']),
    );
    expect(qdrantCalls.length).toBeGreaterThan(1);
    expect(embeddedTexts).toEqual(['Acme proposal']);

    await scopeFor(OWNER).timeline.searchEvents({ query: 'Acme proposal' });
    expect(embeddedTexts).toEqual(['Acme proposal', 'Acme proposal']);
  });

  it('includes connected-tool integration events in default timeline search', async () => {
    hits = [
      hit(RELATED_EVENT, 0.9, { source_kind: 'integration_event', source: 'integration' }),
      hit(TEAM_EVENT, 0.7),
    ];

    const results = await scopeFor(MEMBER).timeline.searchEvents({ query: 'Acme PR' });

    expect(qdrantCalls[0]?.opts.sourceKind).toContain('integration_event');
    expect(results.map((row) => row.eventId)).toEqual([RELATED_EVENT, TEAM_EVENT]);
    expect(results[0]).toMatchObject({
      source: 'integration',
      snippet: 'GitHub PR merged for the Acme pricing proposal.',
    });
  });

  it('uses Postgres hydration as a second visibility filter for private and specific-user hits', async () => {
    hits = [
      hit(PRIVATE_EVENT, 0.9, { visibility: 'private', visibility_owner_user_id: OWNER }),
      hit(SPECIFIC_EVENT, 0.8, {
        source: 'slack',
        visibility: 'specific_users',
        visibility_user_ids: [MEMBER],
      }),
      hit(TEAM_EVENT, 0.7),
    ];

    await expect(scopeFor(OWNER).timeline.searchEvents({ query: 'Acme' })).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ eventId: PRIVATE_EVENT }),
        expect.objectContaining({ eventId: TEAM_EVENT }),
      ]),
    );

    await expect(scopeFor(MEMBER).timeline.searchEvents({ query: 'Acme' })).resolves.toEqual([
      expect.objectContaining({ eventId: SPECIFIC_EVENT }),
      expect.objectContaining({ eventId: TEAM_EVENT }),
    ]);
  });

  it('drops cross-team fact ids even when a stale Qdrant payload points at a visible event', async () => {
    hits = [hit(TEAM_EVENT, 0.8, { fact_id: OTHER_TEAM_FACT })];

    const results = await scopeFor(OWNER).timeline.searchEvents({ query: 'Acme' });

    expect(results).toEqual([
      expect.objectContaining({
        eventId: TEAM_EVENT,
        factIds: [],
        snippet: 'Acme renewal needs a pricing proposal by Friday.',
      }),
    ]);
  });

  it('does not hydrate artifact context from legacy artifact_cluster_members', async () => {
    await pg.exec(`
      INSERT INTO artifact_clusters
        (id, team_id, artifact_type, canonical_name, status)
      VALUES
        ('${ARTIFACT_CLUSTER}', '${TEAM_A}', 'deal', 'Owner-only Acme acquisition', 'resolved');

      INSERT INTO artifact_cluster_members
        (team_id, cluster_id, raw_event_id, provider, external_object_id, role, strength, authoritative, metadata)
      VALUES
        ('${TEAM_A}', '${ARTIFACT_CLUSTER}', '${TEAM_EVENT}', 'telegram', 'chat:acme', 'report', 'human', false, '{"canonical_name":"Public Acme renewal","status":"open"}'::jsonb),
        ('${TEAM_A}', '${ARTIFACT_CLUSTER}', '${RELATED_EVENT}', 'github', 'repo#77', 'lifecycle_update', 'provider', true, '{"canonical_name":"GitHub Acme implementation","status":"active"}'::jsonb),
        ('${TEAM_A}', '${ARTIFACT_CLUSTER}', '${RELATED_PRIVATE_EVENT}', 'telegram', 'private:acme', 'lifecycle_update', 'human', true, '{"canonical_name":"Owner-only Acme acquisition","status":"resolved"}'::jsonb),
        ('${TEAM_A}', '${ARTIFACT_CLUSTER}', '${OTHER_TEAM_EVENT}', 'web', 'other-team:acme', 'lifecycle_update', 'human', true, '{"canonical_name":"Other-team Acme acquisition","status":"blocked"}'::jsonb);
    `);
    hits = [hit(TEAM_EVENT, 0.9)];

    const memberResults = await scopeFor(MEMBER).timeline.searchEvents({
      query: 'Acme renewal',
      limit: 5,
    });
    expect(memberResults[0]?.artifactCluster).toBeNull();

    const ownerResults = await scopeFor(OWNER).timeline.searchEvents({
      query: 'Acme renewal',
      limit: 5,
    });
    expect(ownerResults[0]?.artifactCluster).toBeNull();
  });

  it('does not hydrate a cluster whose joined cluster row belongs to another team', async () => {
    await pg.exec(`
      INSERT INTO artifact_clusters
        (id, team_id, artifact_type, canonical_name, status)
      VALUES
        ('${ARTIFACT_CLUSTER}', '${TEAM_B}', 'deal', 'Other-team Acme acquisition', 'resolved');

      INSERT INTO artifact_cluster_members
        (team_id, cluster_id, raw_event_id, provider, external_object_id, role, strength, authoritative, metadata)
      VALUES
        ('${TEAM_A}', '${ARTIFACT_CLUSTER}', '${TEAM_EVENT}', 'web', 'cross-team:acme', 'report', 'human', false, '{"canonical_name":"Cross-team Acme","status":"resolved"}'::jsonb);
    `);
    hits = [hit(TEAM_EVENT, 0.9)];

    const results = await scopeFor(OWNER).timeline.searchEvents({
      query: 'Acme renewal',
      limit: 5,
    });

    expect(results[0]).toMatchObject({ eventId: TEAM_EVENT });
    expect(results[0]?.artifactCluster).toBeNull();
  });

  it('hydrates association-backed artifact context and enforces association visibility floors', async () => {
    const baseEvidence = '40000000-0000-0000-0000-000000000101';
    const ownerOnlyEvidence = '40000000-0000-0000-0000-000000000102';
    await pg.exec(`
      INSERT INTO artifact_clusters
        (id, team_id, artifact_cluster_kind, artifact_type, canonical_name, status)
      VALUES
        ('${ARTIFACT_CLUSTER}', '${TEAM_A}', 'customer_project', 'project', 'Acme pricing rollout', 'active');

      INSERT INTO reconciliation_evidence
        (id, team_id, raw_event_id, source, provider, external_object_id, event_type, occurred_at, visibility, actor, content_digest, normalizer_version, dedupe_key)
      VALUES
        ('${baseEvidence}', '${TEAM_A}', '${TEAM_EVENT}', 'web', 'email', 'msg-acme-pricing', 'email.thread', '2026-06-01T09:00:00Z', 'team', '{}'::jsonb, 'digest:base', 'test-v1', 'evidence:base'),
        ('${ownerOnlyEvidence}', '${TEAM_A}', '${RELATED_EVENT}', 'integration', 'github', 'repo#88', 'github.issue.updated', '2026-06-01T13:00:00Z', 'team', '{}'::jsonb, 'digest:owner-only', 'test-v1', 'evidence:owner-only');

      INSERT INTO artifact_evidence_associations
        (team_id, cluster_id, evidence_id, role, strength, association_source, source_refs, visibility, visibility_floor, visibility_floor_owner_user_id, metadata, dedupe_key)
      VALUES
        ('${TEAM_A}', '${ARTIFACT_CLUSTER}', '${baseEvidence}', 'origin', 'human', 'human', '[]'::jsonb, 'team', 'team', NULL, '{"canonical_name":"Acme pricing rollout","status":"active"}'::jsonb, 'association:base'),
        ('${TEAM_A}', '${ARTIFACT_CLUSTER}', '${ownerOnlyEvidence}', 'lifecycle_update', 'provider', 'authoritative_provider', '[]'::jsonb, 'team', 'private', '${OWNER}', '{"canonical_name":"Owner-only Acme rollout state","status":"blocked"}'::jsonb, 'association:owner-only');
    `);
    await pg.query(`UPDATE artifact_clusters SET canonical_entity_id=$1 WHERE id=$2`, [
      ENTITY_ID,
      ARTIFACT_CLUSTER,
    ]);
    expect(await scopeFor(MEMBER).timeline.resolveEvidenceObjectIds([TEAM_EVENT])).toEqual({
      objectIds: [ENTITY_ID],
      truncated: false,
    });
    expect(
      await scopeFor(OWNER).timeline.resolveEvidenceObjectIds([TEAM_EVENT, RELATED_EVENT]),
    ).toEqual({ objectIds: [ENTITY_ID], truncated: false });
    hits = [hit(TEAM_EVENT, 0.9)];

    const memberResults = await scopeFor(MEMBER).timeline.searchEvents({
      query: 'Acme renewal',
      limit: 5,
    });
    expect(memberResults[0]?.artifactCluster).toMatchObject({
      id: ARTIFACT_CLUSTER,
      artifactType: 'project',
      canonicalName: 'Acme pricing rollout',
      status: 'active',
    });
    expect(
      memberResults[0]?.artifactCluster?.relatedEvidence.map((evidence) => evidence.rawEventId),
    ).toEqual([TEAM_EVENT]);

    const ownerResults = await scopeFor(OWNER).timeline.searchEvents({
      query: 'Acme renewal',
      limit: 5,
    });
    expect(ownerResults[0]?.artifactCluster).toMatchObject({
      canonicalName: 'Owner-only Acme rollout state',
      status: 'blocked',
    });
    expect(ownerResults[0]?.artifactCluster?.relatedEvidence).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          rawEventId: RELATED_EVENT,
          provider: 'github',
          role: 'lifecycle_update',
          authoritative: true,
        }),
      ]),
    );
  });

  it('hydrates generic integration moment ids by object id or event id under team visibility', async () => {
    await pg.exec(`
      INSERT INTO raw_events
        (id, team_id, author_user_id, visibility_owner_user_id, source, content_text, occurred_at, visibility, visibility_user_ids, source_metadata)
      VALUES
        ('${INTEGRATION_OBJECT_EVENT}', '${TEAM_A}', '${OWNER}', '${OWNER}', 'integration', 'Provider object update.', '2026-06-01T15:00:00Z', 'team', NULL, '{"provider":"webhook","event_type":"object.updated","external_object_id":"shared-key"}'::jsonb),
        ('${INTEGRATION_EXTERNAL_EVENT}', '${TEAM_A}', '${OWNER}', '${OWNER}', 'integration', 'Provider delivery update.', '2026-06-01T15:05:00Z', 'team', NULL, '{"provider":"webhook","event_type":"delivery.received","external_event_id":"shared-key"}'::jsonb),
        ('${INTEGRATION_OTHER_TEAM_EVENT}', '${TEAM_B}', '${OUTSIDER}', '${OUTSIDER}', 'integration', 'Other team provider delivery update.', '2026-06-01T15:10:00Z', 'team', NULL, '{"provider":"webhook","event_type":"delivery.received","external_event_id":"shared-key"}'::jsonb);
    `);

    const plan = timelineMomentLookupPlan('moment:integration:webhook:shared-key');
    expect(plan).not.toBeNull();
    if (!plan) throw new Error('Expected integration moment lookup plan');

    const rows = await scopeFor(OWNER).timeline.listEventsForMomentLookup(plan);

    expect(rows.map((row) => row.id)).toEqual([
      INTEGRATION_EXTERNAL_EVENT,
      INTEGRATION_OBJECT_EVENT,
    ]);
  });

  it('hydrates GitHub workflow moment ids by workflow name without overfetching the branch', async () => {
    await pg.exec(`
      INSERT INTO raw_events
        (id, team_id, author_user_id, visibility_owner_user_id, source, content_text, occurred_at, visibility, visibility_user_ids, source_metadata)
      VALUES
        ('${WORKFLOW_CI_EVENT}', '${TEAM_A}', '${OWNER}', '${OWNER}', 'integration', 'GitHub workflow "CI" #1603 on example-org/cedar-ai success', '2026-06-27T18:32:00Z', 'team', NULL, '{"provider":"github","event_type":"workflow_run.success","github":{"type":"workflow_run","repo":"example-org/cedar-ai","head_branch":"main"}}'::jsonb),
        ('${WORKFLOW_METADATA_EVENT}', '${TEAM_A}', '${OWNER}', '${OWNER}', 'integration', 'GitHub workflow run #1604 on example-org/cedar-ai success', '2026-06-27T18:40:00Z', 'team', NULL, '{"provider":"github","event_type":"workflow_run.success","workflow_name":"CI","github":{"type":"workflow_run","repo":"example-org/cedar-ai","head_branch":"main","workflow_name":"CI"}}'::jsonb),
        ('${WORKFLOW_DEPLOY_EVENT}', '${TEAM_A}', '${OWNER}', '${OWNER}', 'integration', 'GitHub workflow "Deploy" #44 on example-org/cedar-ai success', '2026-06-27T18:36:00Z', 'team', NULL, '{"provider":"github","event_type":"workflow_run.success","github":{"type":"workflow_run","repo":"example-org/cedar-ai","head_branch":"main"}}'::jsonb);
    `);

    const plan = timelineMomentLookupPlan(
      'moment:integration:github:workflow_run:example-org/cedar-ai:CI:main:2026-06-27',
    );
    expect(plan).not.toBeNull();
    if (!plan) throw new Error('Expected GitHub workflow moment lookup plan');

    const rows = await scopeFor(OWNER).timeline.listEventsForMomentLookup(plan);

    expect(rows.map((row) => row.id)).toEqual([WORKFLOW_METADATA_EVENT, WORKFLOW_CI_EVENT]);
  });

  it('pages notice moment lookups past rows that share the boundary millisecond', async () => {
    const earlier = '00000000-0000-0000-0000-000000000701';
    const later = '00000000-0000-0000-0000-000000000702';
    // Identical notices in one minute form one moment. 300 newer rows fill the first page, and
    // its last row shares the earlier notice's millisecond, differing only in microseconds.
    const notice = (id: string, at: string, text: string) =>
      `('${id}', '${TEAM_A}', '${OWNER}', '${OWNER}', 'system', '${text}', '${at}', 'team', NULL, '{"kind":"object.updated","object_id":"notice-subject"}'::jsonb)`;
    const rows = [
      notice(earlier, '2026-06-02T10:00:00.500300Z', 'Target notice'),
      notice(later, '2026-06-02T10:00:59.000Z', 'Target notice'),
      ...Array.from({ length: 299 }, (_, index) =>
        notice(
          `00000000-0000-0000-0001-${String(index).padStart(12, '0')}`,
          index === 298
            ? '2026-06-02T10:00:00.500700Z'
            : `2026-06-02T10:00:${String(10 + (index % 40)).padStart(2, '0')}.${String(index).padStart(3, '0')}Z`,
          `Other notice ${String(index)}`,
        ),
      ),
    ];
    await pg.exec(`
      INSERT INTO raw_events
        (id, team_id, author_user_id, visibility_owner_user_id, source, content_text, occurred_at, visibility, visibility_user_ids, source_metadata)
      VALUES ${rows.join(',\n')};
    `);
    const scope = scopeFor(OWNER);
    const [moment] = buildTimelineMoments(
      (await scope.timeline.getEventsByIds([earlier, later])) as TimelineMomentEvent[],
      new Map(),
    );
    const plan = moment ? timelineMomentLookupPlan(moment.id) : null;
    if (!plan?.matchingGroupKey)
      throw new Error(`Expected a grouped notice plan for ${String(moment?.id)}`);

    const found = await scope.timeline.listEventsForMomentLookup(plan);

    expect(new Set(found.map((row) => row.id))).toEqual(new Set([earlier, later]));
    expect(found).toHaveLength(2);
  });

  it('persists timeline moment presentations by exact cache provenance and team', async () => {
    const scope = scopeFor(OWNER);
    const events = await scope.timeline.getEventsByIds([TEAM_EVENT]);
    const [moment] = buildTimelineMoments(events as TimelineMomentEvent[], new Map());
    if (!moment) throw new Error('expected moment');
    const cacheKey = buildTimelineMomentPresentationCacheKey({ teamId: TEAM_A, moment });
    const cacheFingerprint = buildTimelineMomentPresentationCacheFingerprint(cacheKey);

    await scope.timeline.upsertMomentPresentation({
      cacheKey,
      suggestion: {
        title: 'Pricing proposal due Friday',
        summary: 'Acme needs a pricing proposal by Friday.',
        previewEventIds: [TEAM_EVENT],
        topicLabels: ['pricing'],
        impactHints: [],
        crossSourceLinks: [],
      },
    });

    const records = await scope.timeline.listMomentPresentations([cacheKey]);
    expect(Object.keys(records)).toEqual([cacheFingerprint]);
    expect(records[cacheFingerprint]).toMatchObject({
      cacheFingerprint,
      cacheKey,
      suggestion: {
        title: 'Pricing proposal due Friday',
        previewEventIds: [TEAM_EVENT],
      },
    });

    await expect(
      scope.timeline.listMomentPresentations([
        { ...cacheKey, visibleSourceContentHash: 'stale-content-hash' },
      ]),
    ).resolves.toEqual({});

    await expect(
      scope.timeline.upsertMomentPresentation({
        cacheKey: { ...cacheKey, teamId: TEAM_B },
        suggestion: {
          title: 'Wrong team',
          summary: 'This should be rejected.',
          previewEventIds: [TEAM_EVENT],
          topicLabels: [],
          impactHints: [],
          crossSourceLinks: [],
        },
      }),
    ).rejects.toThrow(/another team/);
  });

  it('generates and stores timeline moment presentation through the shared LLM boundary', async () => {
    await pg.exec(`
      INSERT INTO raw_events
        (id, team_id, author_user_id, visibility_owner_user_id, source, content_text, occurred_at, visibility, visibility_user_ids, source_metadata)
      VALUES
        ('${CHAT_EVENT_A}', '${TEAM_A}', '${OWNER}', '${OWNER}', 'telegram', 'Can we meet at 16:20 to review the launch checklist?', '2026-06-27T18:00:00Z', 'team', NULL, '{"tg_chat_id":"chat-a","tg_sender_name":"Ada"}'::jsonb),
        ('${CHAT_EVENT_B}', '${TEAM_A}', '${OWNER}', '${OWNER}', 'telegram', '16:20 works for me.', '2026-06-27T18:01:00Z', 'team', NULL, '{"tg_chat_id":"chat-a","tg_sender_name":"Taylor"}'::jsonb),
        ('${CHAT_EVENT_C}', '${TEAM_A}', '${OWNER}', '${OWNER}', 'telegram', 'Booked. Use the daily call link.', '2026-06-27T18:02:00Z', 'team', NULL, '{"tg_chat_id":"chat-a","tg_sender_name":"Ada"}'::jsonb);
    `);
    const scope = scopeFor(OWNER);
    const events = await scope.timeline.getEventsByIds([CHAT_EVENT_A, CHAT_EVENT_B, CHAT_EVENT_C]);
    const [moment] = buildTimelineMoments(events as TimelineMomentEvent[], new Map());
    if (!moment) throw new Error('expected moment');
    const cacheKey = buildTimelineMomentPresentationCacheKey({ teamId: TEAM_A, moment });
    const chatStructured = vi.fn(
      <TSchema extends ZodType>(
        input: ChatStructuredInput<TSchema>,
      ): Promise<ChatStructuredResult<TSchema>> =>
        Promise.resolve({
          model: 'test/model',
          object: input.schema.parse({
            title: 'Launch checklist meeting booked at 16:20',
            summary: 'The group agreed to meet at 16:20 for launch checklist review.',
            previewEventIds: [CHAT_EVENT_A, CHAT_EVENT_B, CHAT_EVENT_C],
            topicLabels: ['launch'],
            impactHints: [],
            crossSourceLinks: [],
          }),
        }),
    );

    await expect(
      generateAndStoreTimelineMomentPresentation(
        db as never,
        scope,
        {
          rawEventIds: [CHAT_EVENT_A, CHAT_EVENT_B, CHAT_EVENT_C],
          cacheKey,
        },
        { chatStructured },
      ),
    ).resolves.toMatchObject({
      status: 'stored',
      momentId: moment.id,
    });

    const records = await scope.timeline.listMomentPresentations([cacheKey]);
    const cacheFingerprint = buildTimelineMomentPresentationCacheFingerprint(cacheKey);
    expect(records[cacheFingerprint]?.suggestion.title).toBe(
      'Launch checklist meeting booked at 16:20',
    );
    expect(chatStructured).toHaveBeenCalledOnce();
  });

  it('requires membership before embedding or searching', async () => {
    await expect(scopeFor(OUTSIDER).timeline.searchEvents({ query: 'Acme' })).rejects.toThrow(
      /not a member/i,
    );
    expect(embeddedTexts).toEqual([]);
    expect(qdrantCalls).toEqual([]);
  });
});
