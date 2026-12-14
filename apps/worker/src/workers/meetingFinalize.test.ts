import { PGlite } from '@electric-sql/pglite';
import {
  calendarEvents,
  type Db,
  meetings as meetingsTable,
  meetingTranscriptChunks,
  meetingUsage,
  rawEvents,
  reconciliationEvidence,
  savedMeetings,
} from '@timeline/db';
import {
  BillingAdmissionError,
  insertRestrictedFreeBillingAccount,
} from '@timeline/shared/billing';
import { TimelineAiError } from '@timeline/shared/llm';
import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';
import { eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';

import { applyDbMigrations } from '#src/test/pglite.js';
import { processMeetingFinalizeJob } from '#src/workers/meetingFinalize.js';
/**
 * Integration tests for the meeting-finalize worker handler. Uses pglite
 * for Postgres + an injected LLM stub so no OpenRouter / Redis is required.
 *
 * What these prove that mocks-only tests cannot:
 *   - Real status flips ('processing' → 'completed') land in actual rows.
 *   - meeting_usage row is written exactly once (unique index on meeting_id)
 *     even when the worker is re-run.
 *   - Empty-transcript meetings still complete without calling the LLM.
 *   - Re-running on an already-completed meeting is a clean no-op.
 *   - Metadata merge: existing keys are preserved; summary + action_items
 *     are appended; finalized_at is set.
 */

const TEAM_ID = '11111111-1111-1111-1111-111111111111';
const USER_ID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const MEETING_ID = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const MEETING_CREATED_AT = new Date('2026-05-25T09:55:00Z');

async function seed(pg: PGlite): Promise<void> {
  await pg.exec(`INSERT INTO teams (id, slug, name) VALUES ('${TEAM_ID}', 't', 'Test');`);
  await pg.exec(`INSERT INTO users (id, email) VALUES ('${USER_ID}', 'a@x');`);
  await pg.exec(
    `INSERT INTO team_members (team_id, user_id, role) VALUES ('${TEAM_ID}', '${USER_ID}', 'owner');`,
  );
}

async function seedMeeting(
  db: Db,
  opts: {
    status?:
      | 'pending'
      | 'joining'
      | 'active'
      | 'processing'
      | 'completed'
      | 'completed_partial'
      | 'skipped'
      | 'no_show'
      | 'cancelled'
      | 'failed';
    startedAt?: Date | null;
    endedAt?: Date | null;
    title?: string | null;
    linkedCalendarEventId?: string | null;
    savedMeetingId?: string | null;
    metadata?: Record<string, unknown>;
    defaultVisibility?: 'team' | 'private';
  } = {},
): Promise<void> {
  await db.insert(meetingsTable).values({
    id: MEETING_ID,
    teamId: TEAM_ID,
    createdByUserId: USER_ID,
    provider: 'recall',
    savedMeetingId: opts.savedMeetingId ?? null,
    platform: 'meet',
    meetingUrl: 'https://meet.google.com/test',
    title: 'title' in opts ? opts.title : 'Weekly planning',
    status: opts.status ?? 'processing',
    linkedCalendarEventId: opts.linkedCalendarEventId ?? null,
    defaultVisibility: opts.defaultVisibility ?? 'team',
    participants: [{ name: 'Alice' }, { name: 'Bob', email: 'bob@example.com' }],
    startedAt: 'startedAt' in opts ? opts.startedAt : new Date('2026-05-25T10:00:00Z'),
    endedAt: 'endedAt' in opts ? opts.endedAt : new Date('2026-05-25T10:30:00Z'),
    metadata: opts.metadata ?? {},
    createdAt: MEETING_CREATED_AT,
  });
}

async function seedChunk(db: Db, i: number, text: string, speaker: string | null): Promise<void> {
  await db.insert(meetingTranscriptChunks).values({
    meetingId: MEETING_ID,
    teamId: TEAM_ID,
    speaker,
    text,
    startMs: i * 5000,
    endMs: (i + 1) * 5000,
    providerChunkId: `utt-${String(i)}`,
  });
}

function makeChatStub(
  summary = 'Three-sentence summary.',
  actionItems: { text: string; owner?: string | null }[] = [],
  title?: string,
) {
  return vi.fn().mockResolvedValue({
    object: { summary, action_items: actionItems, ...(title ? { title } : {}) },
    model: 'test-model@1.0',
  });
}

let pg: PGlite;
let db: ReturnType<typeof drizzle>;

beforeEach(async () => {
  pg = new PGlite();
  await applyDbMigrations(pg);
  await seed(pg);
  db = drizzle(pg);
});

afterEach(async () => {
  await pg.close();
});

describe('processMeetingFinalizeJob', () => {
  it('flips status to completed, writes summary + action items, records minutes', async () => {
    await seedMeeting(db as never);
    await seedChunk(db as never, 0, 'Hello, this is Alice.', 'Alice');
    await seedChunk(db as never, 1, 'Bob will own the migration.', 'Bob');

    const chat = makeChatStub('Meeting summary here.', [
      { text: 'Bob owns the migration', owner: 'Bob' },
      { text: 'Schedule design review' },
    ]);
    const enqueueExtractJob = vi.fn().mockResolvedValue(undefined);
    const enqueueEmbedJob = vi.fn().mockResolvedValue(undefined);

    const result = await processMeetingFinalizeJob(
      { db: db as never },
      { meetingId: MEETING_ID, teamId: TEAM_ID },
      {
        chatStructured: chat as never,
        enqueueExtractJob: enqueueExtractJob as never,
        enqueueEmbedJob: enqueueEmbedJob as never,
      },
    );

    expect(chat).toHaveBeenCalledOnce();
    expect(result.actionItems).toBe(2);
    expect(result.minutes).toBe(30);

    const rows = await db.select().from(meetingsTable).where(eq(meetingsTable.id, MEETING_ID));
    const row = rows[0];
    expect(row?.status).toBe('completed');
    const meta = row?.metadata as Record<string, unknown>;
    expect(meta.summary).toBe('Meeting summary here.');
    expect(meta.summary_model).toBe('test-model@1.0');
    expect(
      (meta.action_items as { text: string; owner: string | null }[]).map((a) => a.owner),
    ).toEqual(['Bob', null]);
    expect(meta.finalized_at).toBeTypeOf('string');

    const usage = await db
      .select()
      .from(meetingUsage)
      .where(eq(meetingUsage.meetingId, MEETING_ID));
    expect(usage).toHaveLength(1);
    expect(usage[0]?.minutes).toBe(30);

    // Consolidated raw_event: full transcript as contentText, summary in metadata
    const events = await db.select().from(rawEvents).where(eq(rawEvents.source, 'meeting'));
    expect(events).toHaveLength(1);
    expect(events[0]?.contentText).toContain('[0s] Alice: Hello, this is Alice.');
    expect(events[0]?.contentText).toContain('[5s] Bob: Bob will own the migration.');
    const eventMeta = events[0]?.sourceMetadata as Record<string, unknown>;
    expect(eventMeta.meeting_id).toBe(MEETING_ID);
    expect(eventMeta.summary).toBe('Meeting summary here.');
    expect(eventMeta.speakers).toEqual(['Alice', 'Bob']);
    expect(eventMeta.duration_minutes).toBe(30);
    expect(eventMeta).toMatchObject({
      source_payload_ref: `inline://timeline/meeting/${MEETING_ID}/finalized`,
      source_snapshot_kind: 'meeting_finalized_transcript',
      source_snapshot_version: 'meeting-finalized-source-snapshot-2026-07',
      source_snapshot: {
        provider: 'meeting_bot',
        meeting_id: MEETING_ID,
        platform: 'meet',
        meeting_url: 'https://meet.google.com/test',
        title: 'Weekly planning',
        duration_minutes: 30,
        chunk_count: 2,
        speakers: ['Alice', 'Bob'],
        summary: 'Meeting summary here.',
        action_items: [
          { text: 'Bob owns the migration', owner: 'Bob' },
          { text: 'Schedule design review', owner: null },
        ],
        dedup_key: `meeting-finalized:${MEETING_ID}`,
      },
    });
    expect(eventMeta.payload_digest).toEqual(expect.stringMatching(/^sha256:[0-9a-f]{64}$/));
    expect(enqueueExtractJob).toHaveBeenCalledWith({ rawEventId: events[0]?.id, teamId: TEAM_ID });

    const calendarRows = await db
      .select()
      .from(calendarEvents)
      .where(eq(calendarEvents.teamId, TEAM_ID));
    expect(calendarRows).toHaveLength(1);
    const calendarRow = calendarRows[0];
    expect(calendarRow?.title).toBe('Google Meet with Meeting Bot: Weekly planning');
    expect(calendarRow?.startAt.toISOString()).toBe('2026-05-25T10:00:00.000Z');
    expect(calendarRow?.endAt.toISOString()).toBe('2026-05-25T10:30:00.000Z');
    expect(calendarRow?.location).toBe('https://meet.google.com/test');
    expect(calendarRow?.visibility).toBe('team');
    expect(calendarRow?.description).toContain(`/app/meetings/${MEETING_ID}`);
    expect(calendarRow?.description).toContain('Participants: Alice, Bob');
    expect(calendarRow?.description).toContain('Summary: Meeting summary here.');
    expect(calendarRow?.description).toContain('Bob owns the migration (Bob)');
    expect(calendarRow?.metadata).toMatchObject({
      source: 'meeting_bot',
      meeting_id: MEETING_ID,
      meeting_href: `/app/meetings/${MEETING_ID}`,
    });

    const calendarTimelineRows = await db
      .select()
      .from(rawEvents)
      .where(eq(rawEvents.source, 'calendar'));
    expect(calendarTimelineRows).toHaveLength(2);
    expect(calendarTimelineRows.map((event) => event.sourceMetadata)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          calendar_event_id: calendarRow?.id,
          action: 'scheduled',
          meeting_id: MEETING_ID,
          source_payload_ref: `inline://timeline/calendar/${calendarRow?.id}/scheduled`,
          source_snapshot_kind: 'calendar_event_mirror',
        }),
        expect.objectContaining({
          calendar_event_id: calendarRow?.id,
          action: 'event',
          meeting_id: MEETING_ID,
          source_payload_ref: `inline://timeline/calendar/${calendarRow?.id}/event`,
          source_snapshot_kind: 'calendar_event_mirror',
        }),
      ]),
    );
    const scheduledEvent = calendarTimelineRows.find(
      (event) => (event.sourceMetadata as Record<string, unknown>).action === 'scheduled',
    );
    const startEvent = calendarTimelineRows.find(
      (event) => (event.sourceMetadata as Record<string, unknown>).action === 'event',
    );
    expect(scheduledEvent?.occurredAt.toISOString()).toBe(MEETING_CREATED_AT.toISOString());
    for (const event of calendarTimelineRows) {
      const meta = event.sourceMetadata as Record<string, unknown>;
      expect(meta.extracted_at).toBeTypeOf('string');
      expect(meta.extraction_skipped_at).toBeTypeOf('string');
      expect(meta.extraction_skipped_reason).toBe('generated_from_meeting_bot');
      expect(meta.extraction_model_version).toBeTypeOf('string');
      expect(meta.payload_digest).toEqual(expect.stringMatching(/^sha256:[0-9a-f]{64}$/));
    }
    expect(startEvent?.contentText).toContain('Participants: Alice, Bob');
    expect(startEvent?.contentText).not.toContain('Summary: Meeting summary here.');
    expect(startEvent?.contentText).not.toContain('Bob owns the migration');
    const evidenceRows = await db
      .select()
      .from(reconciliationEvidence)
      .where(
        inArray(
          reconciliationEvidence.rawEventId,
          [events[0]?.id, scheduledEvent?.id, startEvent?.id].filter((id): id is string =>
            Boolean(id),
          ),
        ),
      );
    expect(evidenceRows).toHaveLength(4);
    expect(evidenceRows.map((row) => row.source).sort()).toEqual([
      'calendar',
      'calendar',
      'calendar',
      'meeting',
    ]);
    const meetingEvidence = evidenceRows.find((row) => row.source === 'meeting');
    expect(meetingEvidence).toMatchObject({
      externalObjectId: `meeting-finalized:${MEETING_ID}`,
      replayState: 'full',
      sourcePayloadRef: `inline://timeline/meeting/${MEETING_ID}/finalized`,
      payloadDigest: eventMeta.payload_digest,
    });
    const calendarEvidenceRows = evidenceRows.filter((row) => row.source === 'calendar');
    expect(calendarEvidenceRows.every((row) => row.replayState === 'full')).toBe(true);
    expect(calendarEvidenceRows.map((row) => row.sourcePayloadRef).sort()).toEqual(
      expect.arrayContaining([
        `inline://timeline/calendar/${calendarRow?.id}/event`,
        `inline://timeline/calendar/${calendarRow?.id}/scheduled`,
      ]),
    );

    const chunks = await db
      .select()
      .from(meetingTranscriptChunks)
      .where(eq(meetingTranscriptChunks.meetingId, MEETING_ID));
    for (const chunk of chunks) {
      expect(enqueueEmbedJob).toHaveBeenCalledWith({
        scope: 'meeting_chunk',
        meetingChunkId: chunk.id,
        teamId: TEAM_ID,
      });
    }
    expect(enqueueEmbedJob).toHaveBeenCalledWith({
      scope: 'raw_event',
      rawEventId: events[0]?.id,
      teamId: TEAM_ID,
    });
    expect(enqueueEmbedJob).toHaveBeenCalledWith({
      scope: 'calendar_event',
      calendarEventId: calendarRow?.id,
      teamId: TEAM_ID,
    });
  });

  it('indexes the calendar mirror of a private meeting for its audience', async () => {
    await seedMeeting(db as never, { defaultVisibility: 'private' });
    await seedChunk(db as never, 0, 'Private planning notes.', 'Alice');
    const enqueueEmbedJob = vi.fn().mockResolvedValue(undefined);

    await processMeetingFinalizeJob(
      { db: db as never },
      { meetingId: MEETING_ID, teamId: TEAM_ID },
      {
        chatStructured: makeChatStub() as never,
        enqueueExtractJob: vi.fn().mockResolvedValue(undefined) as never,
        enqueueEmbedJob: enqueueEmbedJob as never,
      },
    );

    const [calendarRow] = await db
      .select()
      .from(calendarEvents)
      .where(eq(calendarEvents.teamId, TEAM_ID));
    expect(calendarRow?.visibility).toBe('private');
    expect(enqueueEmbedJob).toHaveBeenCalledWith({
      scope: 'calendar_event',
      calendarEventId: calendarRow?.id,
      teamId: TEAM_ID,
    });
  });

  it('empty transcript: completes without calling the LLM', async () => {
    await seedMeeting(db as never);
    const chat = makeChatStub();
    const result = await processMeetingFinalizeJob(
      { db: db as never },
      { meetingId: MEETING_ID, teamId: TEAM_ID },
      { chatStructured: chat as never },
    );
    expect(chat).not.toHaveBeenCalled();
    expect(result.actionItems).toBe(0);
    const row = (await db.select().from(meetingsTable).where(eq(meetingsTable.id, MEETING_ID)))[0];
    expect(row?.status).toBe('completed');
    const meta = row?.metadata as Record<string, unknown>;
    expect(meta.summary).toBeUndefined();
    expect(meta.finalized_at).toBeTypeOf('string');
  });

  it('includes chunks appended while the LLM summary is in flight', async () => {
    await seedMeeting(db as never, { endedAt: null });
    await seedChunk(db as never, 0, 'Opening remarks.', 'Alice');
    let appended = false;
    const chat = vi.fn().mockImplementation(async ({ prompt }: { prompt: string }) => {
      if (!appended) {
        appended = true;
        await seedChunk(db as never, 1, 'Trailing decision.', 'Bob');
      }
      return {
        object: {
          summary: prompt.includes('Trailing decision.')
            ? 'Summary from final transcript.'
            : 'Summary from initial transcript.',
          action_items: [],
        },
        model: 'test-model@1.0',
      };
    });

    const result = await processMeetingFinalizeJob(
      { db: db as never },
      { meetingId: MEETING_ID, teamId: TEAM_ID },
      { chatStructured: chat as never },
    );

    expect(chat).toHaveBeenCalledTimes(2);
    const secondPrompt = (chat.mock.calls[1]?.[0] as { prompt: string } | undefined)?.prompt;
    expect(secondPrompt).toContain('Trailing decision.');
    expect(result.minutes).toBe(1);
    const events = await db.select().from(rawEvents).where(eq(rawEvents.source, 'meeting'));
    expect(events).toHaveLength(1);
    expect(events[0]?.contentText).toContain('[0s] Alice: Opening remarks.');
    expect(events[0]?.contentText).toContain('[5s] Bob: Trailing decision.');
    const eventMeta = events[0]?.sourceMetadata as Record<string, unknown>;
    expect(eventMeta.chunk_count).toBe(2);
    expect(eventMeta.summary).toBe('Summary from final transcript.');
  });

  it('re-enqueues extract and embed when retrying an already-completed meeting', async () => {
    await seedMeeting(db as never);
    await seedChunk(db as never, 0, 'Hello.', 'Alice');
    const chat = makeChatStub();

    await processMeetingFinalizeJob(
      { db: db as never },
      { meetingId: MEETING_ID, teamId: TEAM_ID },
      { chatStructured: chat as never },
    );

    const event = (await db.select().from(rawEvents).where(eq(rawEvents.source, 'meeting')))[0];
    const calendarRow = (
      await db.select().from(calendarEvents).where(eq(calendarEvents.teamId, TEAM_ID))
    )[0];
    const enqueueExtractJob = vi.fn().mockResolvedValue(undefined);
    const enqueueEmbedJob = vi.fn().mockResolvedValue(undefined);
    const result = await processMeetingFinalizeJob(
      { db: db as never },
      { meetingId: MEETING_ID, teamId: TEAM_ID },
      {
        chatStructured: chat as never,
        enqueueExtractJob: enqueueExtractJob as never,
        enqueueEmbedJob: enqueueEmbedJob as never,
      },
    );

    expect(result.skipped).toBe('already_completed');
    expect(enqueueExtractJob).toHaveBeenCalledWith({ rawEventId: event?.id, teamId: TEAM_ID });
    expect(enqueueEmbedJob).toHaveBeenCalledWith({
      scope: 'raw_event',
      rawEventId: event?.id,
      teamId: TEAM_ID,
    });
    expect(enqueueEmbedJob).toHaveBeenCalledWith({
      scope: 'calendar_event',
      calendarEventId: calendarRow?.id,
      teamId: TEAM_ID,
    });
    const chunk = (
      await db
        .select()
        .from(meetingTranscriptChunks)
        .where(eq(meetingTranscriptChunks.meetingId, MEETING_ID))
    )[0];
    expect(enqueueEmbedJob).toHaveBeenCalledWith({
      scope: 'meeting_chunk',
      meetingChunkId: chunk?.id,
      teamId: TEAM_ID,
    });
  });

  it('keeps the meeting transcript and skips enrichment when the source is not admitted', async () => {
    await insertRestrictedFreeBillingAccount({ db: db as never, teamId: TEAM_ID });
    await seedMeeting(db as never);
    await seedChunk(db as never, 0, 'Hello, this is Alice.', 'Alice');
    const enqueueExtractJob = vi.fn().mockResolvedValue(undefined);
    const enqueueEmbedJob = vi.fn().mockResolvedValue(undefined);
    try {
      await processMeetingFinalizeJob(
        { db: db as never },
        { meetingId: MEETING_ID, teamId: TEAM_ID },
        {
          chatStructured: makeChatStub() as never,
          enqueueExtractJob: enqueueExtractJob as never,
          enqueueEmbedJob: enqueueEmbedJob as never,
        },
      );
    } catch (err) {
      expect(err).toBeInstanceOf(BillingAdmissionError);
    }
    expect(enqueueExtractJob).not.toHaveBeenCalled();
    expect(enqueueEmbedJob).not.toHaveBeenCalled();
    const [event] = await db.select().from(rawEvents).where(eq(rawEvents.source, 'meeting'));
    expect(event?.contentText).toContain('Hello, this is Alice.');
    expect(event?.sourceMetadata).toMatchObject({ billing_enrichment_deferred: true });
  });

  it('idempotent: re-running on a completed meeting is a no-op', async () => {
    await seedMeeting(db as never, {
      status: 'completed',
      metadata: { summary: 'original summary', finalized_at: '2026-05-25T10:35:00Z' },
    });
    await seedChunk(db as never, 0, 'late chunk', 'Charlie');
    const chat = makeChatStub('SHOULD NOT BE WRITTEN');

    const result = await processMeetingFinalizeJob(
      { db: db as never },
      { meetingId: MEETING_ID, teamId: TEAM_ID },
      { chatStructured: chat as never },
    );

    expect(result.skipped).toBe('already_completed');
    expect(chat).not.toHaveBeenCalled();
    const row = (await db.select().from(meetingsTable).where(eq(meetingsTable.id, MEETING_ID)))[0];
    expect((row?.metadata as Record<string, unknown>).summary).toBe('original summary');
  });

  it('settles completed-meeting retries after the creator leaves the team', async () => {
    await seedMeeting(db as never, {
      status: 'completed',
      metadata: { summary: 'original summary', finalized_at: '2026-05-25T10:35:00Z' },
    });
    await db.insert(meetingUsage).values({
      teamId: TEAM_ID,
      meetingId: MEETING_ID,
      minutes: 12,
    });
    await pg.exec(`
      UPDATE team_members SET removed_at = now()
      WHERE team_id = '${TEAM_ID}' AND user_id = '${USER_ID}';
    `);

    await expect(
      processMeetingFinalizeJob(
        { db: db as never },
        { meetingId: MEETING_ID, teamId: TEAM_ID },
        { chatStructured: makeChatStub() as never },
      ),
    ).resolves.toMatchObject({ skipped: 'already_completed' });
  });

  it('does not finalize or overwrite a failed meeting', async () => {
    await seedMeeting(db as never, {
      status: 'failed',
      metadata: { failure_code: 'recording_permission_denied' },
    });
    await seedChunk(db as never, 0, 'This should not become a timeline event.', 'Alice');
    const chat = makeChatStub('SHOULD NOT BE WRITTEN');

    const result = await processMeetingFinalizeJob(
      { db: db as never },
      { meetingId: MEETING_ID, teamId: TEAM_ID },
      { chatStructured: chat as never },
    );

    expect(result.skipped).toBe('terminal');
    expect(chat).not.toHaveBeenCalled();
    const row = (await db.select().from(meetingsTable).where(eq(meetingsTable.id, MEETING_ID)))[0];
    expect(row?.status).toBe('failed');
    expect((row?.metadata as Record<string, unknown>).failure_code).toBe(
      'recording_permission_denied',
    );
    const events = await db.select().from(rawEvents).where(eq(rawEvents.source, 'meeting'));
    expect(events).toHaveLength(0);
  });

  it('does not finalize newer terminal meeting states', async () => {
    for (const status of ['cancelled', 'skipped', 'no_show'] as const) {
      await pg.exec(
        'DELETE FROM raw_events; DELETE FROM meeting_transcript_chunks; DELETE FROM meetings;',
      );
      await seedMeeting(db as never, { status, metadata: { terminal_status: status } });
      await seedChunk(db as never, 0, 'This terminal row should not finalize.', 'Alice');
      const chat = makeChatStub('SHOULD NOT BE WRITTEN');

      const result = await processMeetingFinalizeJob(
        { db: db as never },
        { meetingId: MEETING_ID, teamId: TEAM_ID },
        { chatStructured: chat as never },
      );

      expect(result.skipped).toBe('terminal');
      expect(chat).not.toHaveBeenCalled();
      const row = (
        await db.select().from(meetingsTable).where(eq(meetingsTable.id, MEETING_ID))
      )[0];
      expect(row?.status).toBe(status);
      const events = await db.select().from(rawEvents).where(eq(rawEvents.source, 'meeting'));
      expect(events).toHaveLength(0);
    }
  });

  it('rechecks terminal status after summarization before writing final output', async () => {
    await seedMeeting(db as never, { status: 'processing' });
    await seedChunk(db as never, 0, 'Do not retain this after cancellation.', 'Alice');
    const chat = vi.fn().mockImplementation(async () => {
      await db
        .update(meetingsTable)
        .set({ status: 'cancelled', updatedAt: new Date() })
        .where(eq(meetingsTable.id, MEETING_ID));
      return {
        object: { summary: 'SHOULD NOT BE WRITTEN', action_items: [] },
        model: 'test-model@1.0',
      };
    });

    const result = await processMeetingFinalizeJob(
      { db: db as never },
      { meetingId: MEETING_ID, teamId: TEAM_ID },
      { chatStructured: chat as never },
    );

    expect(result).toEqual({ skipped: 'terminal', meetingId: MEETING_ID });
    const meeting = (
      await db.select().from(meetingsTable).where(eq(meetingsTable.id, MEETING_ID))
    )[0];
    expect(meeting?.status).toBe('cancelled');
    expect(meeting?.metadata).not.toMatchObject({ summary: 'SHOULD NOT BE WRITTEN' });
    await expect(
      db.select().from(rawEvents).where(eq(rawEvents.source, 'meeting')),
    ).resolves.toHaveLength(0);
  });

  it('finalizes transcript-only when structured summary generation fails', async () => {
    await seedMeeting(db as never);
    await seedChunk(db as never, 0, 'We should follow up on the launch plan.', 'Alice');
    const cause = new Error('model returned no structured object');
    cause.name = 'AI_NoObjectGeneratedError';
    const chat = vi.fn().mockRejectedValue(cause);

    const result = await processMeetingFinalizeJob(
      { db: db as never },
      { meetingId: MEETING_ID, teamId: TEAM_ID },
      { chatStructured: chat as never },
    );

    expect(result.meetingId).toBe(MEETING_ID);
    expect(result.actionItems).toBe(0);
    const meeting = (
      await db.select().from(meetingsTable).where(eq(meetingsTable.id, MEETING_ID))
    )[0];
    expect(meeting?.status).toBe('completed');
    expect(meeting?.metadata).toMatchObject({
      summary_error: 'model returned no structured object',
      summary_error_cause: 'AI_NoObjectGeneratedError',
    });
    const event = (await db.select().from(rawEvents).where(eq(rawEvents.source, 'meeting')))[0];
    expect(event?.contentText).toContain('We should follow up on the launch plan.');
    expect(event?.sourceMetadata).toMatchObject({
      summary_error: 'model returned no structured object',
      summary_error_cause: 'AI_NoObjectGeneratedError',
    });
  });

  it('keeps billing admission retryable instead of completing transcript-only', async () => {
    await seedMeeting(db as never);
    await seedChunk(db as never, 0, 'We should follow up on the launch plan.', 'Alice');
    const chat = vi.fn().mockRejectedValue(new BillingAdmissionError('costly_worker_busy'));

    await expect(
      processMeetingFinalizeJob(
        { db: db as never },
        { meetingId: MEETING_ID, teamId: TEAM_ID },
        { chatStructured: chat as never },
      ),
    ).rejects.toBeInstanceOf(BillingAdmissionError);

    const meeting = (
      await db.select().from(meetingsTable).where(eq(meetingsTable.id, MEETING_ID))
    )[0];
    expect(meeting?.status).toBe('processing');
    const events = await db.select().from(rawEvents).where(eq(rawEvents.source, 'meeting'));
    expect(events).toHaveLength(0);
  });

  it('keeps transient summary failures retryable instead of completing transcript-only', async () => {
    await seedMeeting(db as never);
    await seedChunk(db as never, 0, 'We should follow up on the launch plan.', 'Alice');
    const cause = new Error('provider unavailable');
    cause.name = 'AI_APICallError';
    const chat = vi.fn().mockRejectedValue(cause);

    await expect(
      processMeetingFinalizeJob(
        { db: db as never },
        { meetingId: MEETING_ID, teamId: TEAM_ID },
        { chatStructured: chat as never },
      ),
    ).rejects.toThrow('provider unavailable');

    const meeting = (
      await db.select().from(meetingsTable).where(eq(meetingsTable.id, MEETING_ID))
    )[0];
    expect(meeting?.status).toBe('processing');
    const events = await db.select().from(rawEvents).where(eq(rawEvents.source, 'meeting'));
    expect(events).toHaveLength(0);
  });

  it('keeps aggregate structured-output fallback provider failures retryable', async () => {
    await seedMeeting(db as never);
    await seedChunk(db as never, 0, 'We should follow up on the launch plan.', 'Alice');
    const cause = new AggregateError(
      [
        new Error('json_schema unsupported by provider'),
        new Error('OpenRouter 503 temporarily unavailable'),
      ],
      'llm.chatStructured failed with json_schema and json_object response formats',
    );
    const chat = vi
      .fn()
      .mockRejectedValue(
        new TimelineAiError({ operation: 'llm.chatStructured', model: 'test-model@1.0' }, cause),
      );

    await expect(
      processMeetingFinalizeJob(
        { db: db as never },
        { meetingId: MEETING_ID, teamId: TEAM_ID },
        { chatStructured: chat as never },
      ),
    ).rejects.toThrow('llm.chatStructured failed');

    const meeting = (
      await db.select().from(meetingsTable).where(eq(meetingsTable.id, MEETING_ID))
    )[0];
    expect(meeting?.status).toBe('processing');
    const events = await db.select().from(rawEvents).where(eq(rawEvents.source, 'meeting'));
    expect(events).toHaveLength(0);
  });

  it('usage row is unique per meeting (re-insert is no-op)', async () => {
    await seedMeeting(db as never);
    await seedChunk(db as never, 0, 'Hello.', 'Alice');
    const chat = makeChatStub();

    await processMeetingFinalizeJob(
      { db: db as never },
      { meetingId: MEETING_ID, teamId: TEAM_ID },
      { chatStructured: chat as never },
    );

    // Force a re-run by manually flipping status back to processing.
    await db
      .update(meetingsTable)
      .set({ status: 'processing' })
      .where(eq(meetingsTable.id, MEETING_ID));

    await processMeetingFinalizeJob(
      { db: db as never },
      { meetingId: MEETING_ID, teamId: TEAM_ID },
      { chatStructured: chat as never },
    );

    const usage = await db
      .select()
      .from(meetingUsage)
      .where(eq(meetingUsage.meetingId, MEETING_ID));
    expect(usage).toHaveLength(1);

    const calendarRows = await db
      .select()
      .from(calendarEvents)
      .where(eq(calendarEvents.teamId, TEAM_ID));
    expect(calendarRows).toHaveLength(1);
  });

  it('generates titles for untitled partial captures and enriches linked calendar without overwriting its title', async () => {
    const [saved] = await db
      .insert(savedMeetings)
      .values({
        teamId: TEAM_ID,
        createdByUserId: USER_ID,
        title: 'Daily',
        platform: 'meet',
        meetingUrl: 'https://meet.google.com/test',
        permissionConfirmedAt: new Date(),
        permissionConfirmedByUserId: USER_ID,
        consecutiveFailureCount: 2,
        autoJoinPausedAt: new Date('2026-05-24T10:00:00Z'),
        autoJoinPausedReason: 'failure',
      })
      .returning();
    if (!saved) throw new Error('expected saved meeting');

    const [calendar] = await db
      .insert(calendarEvents)
      .values({
        teamId: TEAM_ID,
        createdByUserId: USER_ID,
        title: 'User-authored daily title',
        description: 'Original description',
        startAt: new Date('2026-05-25T10:00:00Z'),
        endAt: new Date('2026-05-25T10:30:00Z'),
        timezone: 'UTC',
        location: 'https://meet.google.com/test',
        visibility: 'team',
        metadata: { source: 'saved_meeting', capture_status: 'scheduled' },
      })
      .returning();
    if (!calendar) throw new Error('expected calendar event');

    await seedMeeting(db as never, {
      title: 'Quick meeting',
      savedMeetingId: saved.id,
      linkedCalendarEventId: calendar.id,
      endedAt: new Date('2026-05-25T10:17:00Z'),
      metadata: { partial_capture: true },
    });
    await seedChunk(db as never, 0, 'We agreed to publish the MVP announcement.', 'Taylor');

    const chat = makeChatStub(
      'The team aligned on the MVP announcement.',
      [{ text: 'Publish the MVP announcement', owner: 'Taylor' }],
      'MVP announcement planning',
    );

    const result = await processMeetingFinalizeJob(
      { db: db as never },
      { meetingId: MEETING_ID, teamId: TEAM_ID },
      { chatStructured: chat as never },
    );

    expect(result.minutes).toBe(17);
    const meeting = (
      await db.select().from(meetingsTable).where(eq(meetingsTable.id, MEETING_ID))
    )[0];
    expect(meeting?.status).toBe('completed_partial');
    expect(meeting?.title).toBe('MVP announcement planning');
    expect(meeting?.metadata).toMatchObject({
      partial_capture: true,
      generated_title: 'MVP announcement planning',
      summary: 'The team aligned on the MVP announcement.',
    });

    const event = (await db.select().from(rawEvents).where(eq(rawEvents.source, 'meeting')))[0];
    expect(event?.sourceMetadata).toMatchObject({
      title: 'MVP announcement planning',
      partial_capture: true,
      summary: 'The team aligned on the MVP announcement.',
    });

    const linked = (
      await db.select().from(calendarEvents).where(eq(calendarEvents.id, calendar.id))
    )[0];
    expect(linked?.title).toBe('User-authored daily title');
    expect(linked?.endAt.toISOString()).toBe('2026-05-25T10:17:00.000Z');
    expect(linked?.description).toContain('Summary: The team aligned on the MVP announcement.');
    expect(linked?.metadata).toMatchObject({
      source: 'saved_meeting',
      capture_status: 'completed_partial',
      completed_meeting_id: MEETING_ID,
      actual_end_at: '2026-05-25T10:17:00.000Z',
    });

    const savedAfter = (
      await db.select().from(savedMeetings).where(eq(savedMeetings.id, saved.id))
    )[0];
    expect(savedAfter?.consecutiveFailureCount).toBe(0);
    expect(savedAfter?.autoJoinPausedAt).toBeNull();
    expect(savedAfter?.autoJoinPausedReason).toBeNull();
  });

  it('team mismatch throws UnrecoverableError', async () => {
    await seedMeeting(db as never);
    await expect(
      processMeetingFinalizeJob(
        { db: db as never },
        { meetingId: MEETING_ID, teamId: '99999999-9999-9999-9999-999999999999' },
        { chatStructured: makeChatStub() as never },
      ),
    ).rejects.toThrow(/team mismatch/);
  });
});
