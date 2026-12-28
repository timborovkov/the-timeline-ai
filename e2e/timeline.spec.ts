import { Buffer } from 'node:buffer';
import { createHmac, randomUUID } from 'node:crypto';

import { expect, type Page, test } from '@playwright/test';
import { getDb, getDbClient } from '@timeline/db';
import { closeTimelineQueue, getEmbedQueue, QUEUE_NAMES } from '@timeline/shared/queue';
import { withTeam } from '@timeline/shared/team-scope';
import { handleUpdate, type TelegramApi } from '@timeline/shared/telegram';

import { controlledCommunicationAudit } from '../apps/worker/src/test/communication-audit.js';
import { citeEvidencePackRows } from '../apps/worker/src/test/evidence-pack-citations.js';
import { processEmbedJob } from '../apps/worker/src/workers/embed.js';
import { processSuggestionJob } from '../apps/worker/src/workers/suggestions.js';
import { suggestionDeps } from '../apps/worker/src/workers/suggestions/deps.js';
import { processTranscribeJob } from '../apps/worker/src/workers/transcribe.js';
import { newSignedInPage, signIn, signInFromCurrentPage, waitForPost } from './helpers.js';
import { E2E_PREFIX, e2eOtherTeam, e2eSeedEvents, e2eTeam, e2eUsers } from './test-data.js';

function commitmentTaskTitle(text: string): string {
  return text
    .replace(/^I'll\s+/i, '')
    .replace(/\s+next \w+$/i, '')
    .replace(/^./, (char) => char.toUpperCase());
}

async function openApprovalReview(page: Page, title: string) {
  await page.getByRole('button', { name: `Preview ${title}`, exact: true }).click();
  return page.getByRole('region', { name: 'Review proposal' });
}

async function acceptApprovalReview(page: Page, title: string) {
  const review = await openApprovalReview(page, title);
  await review.getByRole('button', { name: 'Accept', exact: true }).click();
  return review;
}

/**
 * Inbox auto-opens a Review proposal panel with its own Accept. Anchor on the
 * selection-bar output label and click Accept in that bar only.
 */
async function clickBulkAccept(page: Page) {
  await page
    .getByLabel(/\d+ proposals? selected/)
    .locator('xpath=..')
    .getByRole('button', { name: 'Accept', exact: true })
    .click();
}

async function expectTaskCreated(taskTitle: string) {
  await expect.poll(() => countObjectsByName(taskTitle)).toBe(1);
}

/**
 * Core product E2E coverage. These tests intentionally cross the real browser,
 * auth, server-action, DB, and RSC boundaries for the workflows that define
 * Timeline's day-one trust: sign-in, team isolation, capture visibility,
 * objects, notes, archive state, saved boards, calendar, and documents.
 */

function literalPattern(value: string): RegExp {
  return new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
}

function citationButtonPattern(): RegExp {
  return /Citation \d+/;
}

async function uploadTextDocument(page: Page, name: string, text: string): Promise<void> {
  const chooser = page.waitForEvent('filechooser');
  let documentPostCount = 0;
  const finalized = page.waitForResponse((res) => {
    if (!res.url().includes('/app/documents') || res.request().method() !== 'POST') return false;
    documentPostCount += 1;
    return documentPostCount === 2;
  });
  await page.getByRole('button', { name: /^Upload$/ }).click();
  const fileChooser = await chooser;
  await fileChooser.setFiles({
    name,
    mimeType: 'text/plain',
    buffer: Buffer.from(text),
  });
  await finalized;
  await page.reload();
  await expect(page.getByRole('link', { name: literalPattern(name) })).toBeVisible();
}

async function setUploadVisibility(page: Page, visibility: 'private' | 'team'): Promise<void> {
  const settings = page.getByRole('button', { name: /^Upload settings: visible to / });
  await settings.click();
  const picker = page.getByLabel('Default visibility for new documents and folders');
  await picker.selectOption(visibility);
  await page.keyboard.press('Escape');
  await expect(picker).toBeHidden();
}

async function openHomeCapture(page: Page) {
  await page.getByRole('button', { name: 'Capture', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Capture a moment' });
  await expect(dialog).toBeVisible();
  const capture = dialog;
  await expect(capture.locator('form[data-capture-ready="true"]')).toBeVisible();
  return capture;
}

/**
 * Posts from the home capture dialog. Home lists stored moments, and a read
 * that finds the worker draining serves the last projection, so the note can
 * miss the post-save refresh; a fresh load must show it once the drain lands.
 */
async function postHomeCapture(page: Page, text: string) {
  const capture = await openHomeCapture(page);
  await capture.getByPlaceholder('What happened?').fill(text);
  await capture.getByRole('button', { name: 'Post' }).click();
  await expect(capture.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
  await expect(async () => {
    await page.goto('/app');
    await expect(page.getByText(text).first()).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
}

async function createMemberInvite(page: Page, email: string): Promise<string> {
  await page.getByPlaceholder('teammate@example.com').fill(email);
  await page.getByLabel('Role', { exact: true }).selectOption('member');
  await page.getByRole('button', { name: 'Create invite' }).click();
  await expect(teamMemberRow(page, email)).toBeVisible();
  const inviteForm = page.locator('form').filter({
    has: page.getByRole('button', { name: 'Create invite', exact: true }),
  });
  const inviteCode = inviteForm.getByText(/^https?:\/\/.*\/accept-invite\/[^/]+$/);
  await expect(inviteCode).toBeVisible();
  return (await inviteCode.innerText()).trim();
}

function invitePath(inviteUrl: string): string {
  return new URL(inviteUrl).pathname;
}

function teamMemberRow(page: Page, email: string) {
  return page.locator('li').filter({ hasText: email }).filter({ visible: true }).first();
}

async function waitForOnboardingPatch(page: Page, action: () => Promise<void>): Promise<void> {
  const response = page.waitForResponse(
    (res) =>
      res.url().includes('/api/onboarding/checklist') &&
      res.request().method() === 'PATCH' &&
      res.ok(),
  );
  await action();
  await response;
}

async function waitForSupportRequestByMessage(message: string): Promise<{
  context: Record<string, unknown>;
  currentPage: string | null;
  email: string;
  name: string;
  requestType: string;
  teamId: string | null;
  userId: string | null;
}> {
  const sql = getDbClient();
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const rows = await sql<
      {
        context: Record<string, unknown>;
        currentPage: string | null;
        email: string;
        name: string;
        requestType: string;
        teamId: string | null;
        userId: string | null;
      }[]
    >`
      SELECT
        context,
        current_page AS "currentPage",
        email,
        name,
        request_type AS "requestType",
        team_id AS "teamId",
        user_id AS "userId"
      FROM support_requests
      WHERE message = ${message}
      ORDER BY created_at DESC
      LIMIT 1
    `;
    const row = rows[0];
    if (row) return row;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Support request not found for "${message}"`);
}

async function waitForLatestTeamExport(input: {
  requestedByUserId: string;
  teamId: string;
}): Promise<{ error: string | null; id: string; objectKey: string | null; status: string }> {
  const sql = getDbClient();
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const rows = await sql<
      { error: string | null; id: string; objectKey: string | null; status: string }[]
    >`
      SELECT id, object_key AS "objectKey", status, error
      FROM team_exports
      WHERE team_id = ${input.teamId}
        AND requested_by_user_id = ${input.requestedByUserId}
      ORDER BY created_at DESC
      LIMIT 1
    `;
    const row = rows[0];
    if (row) return row;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('Team export row not found');
}

async function createObjectFromUi(page: Page, name: string): Promise<string> {
  await page.goto('/app/objects/new');
  await page.getByLabel('Name').fill(name);
  await page.getByRole('button', { name: 'Create object' }).click();
  await expect(page).toHaveURL(/\/app\/objects\/[0-9a-f-]+/);
  await expect(page.getByRole('heading', { name })).toBeVisible();
  const objectId = page.url().match(/\/app\/objects\/([0-9a-f-]+)/)?.[1];
  if (!objectId) throw new Error(`Object id not found in ${page.url()}`);
  return objectId;
}

async function seedReadyTeamExport(input: {
  exportId: string;
  objectKey: string;
  requestedByUserId: string;
  teamId: string;
}): Promise<void> {
  const sql = getDbClient();
  await sql`
    INSERT INTO team_exports (
      id,
      team_id,
      requested_by_user_id,
      status,
      object_key,
      manifest,
      omissions,
      completed_at,
      expires_at
    )
    VALUES (
      ${input.exportId},
      ${input.teamId},
      ${input.requestedByUserId},
      'ready',
      ${input.objectKey},
      ${JSON.stringify({ expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString() })}::jsonb,
      '{}'::jsonb,
      NOW(),
      NOW() + INTERVAL '1 hour'
    )
  `;
}

async function processCapturedSuggestion(
  text: string,
  taskPayload: Record<string, unknown> = {},
): Promise<string> {
  const db = getDb();
  const sql = getDbClient();
  const deadline = Date.now() + 10_000;
  let rawEventId: string | undefined;
  while (Date.now() < deadline) {
    const rows = await sql<{ id: string }[]>`
      SELECT id
      FROM raw_events
      WHERE team_id = ${e2eTeam.id}
        AND content_text = ${text}
      ORDER BY created_at DESC
      LIMIT 1
    `;
    rawEventId = rows[0]?.id;
    if (rawEventId) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  if (!rawEventId) throw new Error(`Captured raw event not found for "${text}"`);

  const taskTitle = commitmentTaskTitle(text);
  await processSuggestionJob(
    suggestionDeps(db, {
      getEnv: () => ({ OPENROUTER_API_KEY: 'e2e-test-key' }) as never,
      models: {
        chat: citeEvidencePackRows(
          async () =>
            ({
              object: {
                bundles: [
                  {
                    title: `Commitment: ${taskTitle}`,
                    summary: text,
                    reason: 'A captured note contains a clear commitment.',
                    confidence: 'medium',
                    quote: text,
                    items: [
                      {
                        operation: 'create',
                        targetKind: 'task',
                        title: taskTitle,
                        proposedPayload: {
                          canonicalName: taskTitle,
                          ...taskPayload,
                        },
                      },
                    ],
                  },
                ],
              },
              model: 'e2e-suggestion-model',
            }) as never,
        ),
        audit: controlledCommunicationAudit,
        modelId: 'e2e-suggestion-model',
      },
    }),
    { rawEventId, teamId: e2eTeam.id },
  );
  return rawEventId;
}

async function processObjectUpdateSuggestion(input: {
  text: string;
  targetId: string;
  title: string;
  proposedPayload: Record<string, unknown>;
}): Promise<string> {
  const db = getDb();
  const rawEventId = await waitForRawEventIdByText(input.text);
  await processSuggestionJob(
    suggestionDeps(db, {
      getEnv: () => ({ OPENROUTER_API_KEY: 'e2e-test-key' }) as never,
      models: {
        chat: citeEvidencePackRows(
          async () =>
            ({
              object: {
                bundles: [
                  {
                    title: `Object update: ${input.title}`,
                    summary: input.text,
                    reason: 'The source event describes a change to an existing object.',
                    confidence: 'high',
                    quote: input.text,
                    items: [
                      {
                        operation: 'update',
                        targetKind: 'object',
                        targetId: input.targetId,
                        title: input.title,
                        proposedPayload: input.proposedPayload,
                      },
                    ],
                  },
                ],
              },
              model: 'e2e-object-update',
            }) as never,
        ),
        audit: controlledCommunicationAudit,
        modelId: 'e2e-object-update-model',
      },
    }),
    { rawEventId, teamId: e2eTeam.id },
  );
  return rawEventId;
}

async function processTelegramVoiceSuggestion(transcript: string): Promise<string> {
  const db = getDb();
  const sql = getDbClient();
  const tgUserId = Number(String(Date.now()).slice(-9));
  const tgUsername = `${E2E_PREFIX}-telegram-${tgUserId}`;
  const tgRowId = randomUUID();
  await sql`
    INSERT INTO telegram_users (id, tg_user_id, username, user_id)
    VALUES (${tgRowId}, ${tgUserId}, ${tgUsername}, ${e2eUsers.owner.id})
    ON CONFLICT (tg_user_id)
    DO UPDATE SET username = EXCLUDED.username, user_id = EXCLUDED.user_id, updated_at = NOW()
  `;
  await sql`
    INSERT INTO telegram_user_teams (telegram_user_id, team_id, linked_by_user_id, is_active)
    VALUES (${tgRowId}, ${e2eTeam.id}, ${e2eUsers.owner.id}, true)
    ON CONFLICT (telegram_user_id, team_id)
    DO UPDATE SET linked_by_user_id = EXCLUDED.linked_by_user_id, is_active = true
  `;

  const uploaded = new Map<string, Buffer>();
  const transcribeJobs: Array<{ rawEventId: string; teamId: string; audioKey: string }> = [];
  const tg: TelegramApi = {
    sendMessage: () => Promise.resolve(),
    getChatAdministrators: () => Promise.resolve([]),
    answerCallbackQuery: () => Promise.resolve(),
    editMessageText: () => Promise.resolve(),
    getFile: () => Promise.resolve({ file_id: 'e2e-voice-file', file_path: 'voice.ogg' }),
    downloadFile: () => Promise.resolve(Buffer.from('e2e-telegram-voice')),
    setMessageReaction: () => Promise.resolve(),
    sendChatAction: () => Promise.resolve(),
  };

  await handleUpdate(
    {
      db,
      tg,
      audio: {
        async upload(input) {
          uploaded.set(input.key, Buffer.from(input.body));
        },
        async enqueueTranscribe(input) {
          transcribeJobs.push(input);
        },
        buildAudioKey: ({ teamId, chatId, messageId, fileId, extension }) =>
          `teams/${teamId}/telegram/${chatId}/${messageId}-${fileId}.${extension}`,
      },
    },
    {
      update_id: tgUserId,
      message: {
        message_id: tgUserId,
        date: Math.floor(Date.now() / 1000),
        chat: { id: tgUserId, type: 'private' },
        from: { id: tgUserId, username: tgUsername },
        voice: {
          file_id: 'e2e-voice-file',
          duration: 5,
          mime_type: 'audio/ogg',
          file_size: 18,
        },
      },
    },
  );
  const job = transcribeJobs[0];
  if (!job) throw new Error('Telegram voice did not enqueue a transcribe job');
  const scheduledSuggestionJobs: unknown[] = [];

  await processTranscribeJob({ db }, job, {
    headObject: async () => ({ contentLength: 18 }),
    getObjectBuffer: async () => ({ body: uploaded.get(job.audioKey) ?? Buffer.from('missing') }),
    splitAudio: async ({ audio }) => [audio],
    transcribeAudio: async () => ({ text: transcript, model: 'e2e-whisper' }),
    enqueueExtract: async () => undefined,
    enqueueEmbed: async () => undefined,
    enqueueSuggestion: async (input) => {
      scheduledSuggestionJobs.push(input);
    },
  });
  await processSuggestionJob(
    suggestionDeps(db, {
      getEnv: () => ({ OPENROUTER_API_KEY: 'e2e-test-key' }) as never,
      models: {
        chat: async () => ({ object: { bundles: [] }, model: 'e2e' }) as never,
        audit: controlledCommunicationAudit,
        modelId: 'e2e-telegram-suggestion-model',
      },
      queue: {
        enqueue: async (input) => {
          scheduledSuggestionJobs.push(input);
          return undefined as never;
        },
      },
    }),
    { rawEventId: job.rawEventId, teamId: e2eTeam.id },
  );
  const conversationJob = scheduledSuggestionJobs.find(
    (
      input,
    ): input is { scope: 'conversation_review'; conversationReviewId: string; teamId: string } =>
      Boolean(
        input &&
        typeof input === 'object' &&
        'scope' in input &&
        input.scope === 'conversation_review' &&
        'conversationReviewId' in input &&
        typeof input.conversationReviewId === 'string' &&
        'teamId' in input &&
        typeof input.teamId === 'string',
      ),
  );
  if (!conversationJob) throw new Error('Telegram voice did not schedule a conversation review');
  await sql`
    UPDATE conversation_reviews
    SET quiet_until = NOW() - INTERVAL '1 second'
    WHERE id = ${conversationJob.conversationReviewId}
  `;
  const taskTitle = commitmentTaskTitle(transcript);
  await processSuggestionJob(
    suggestionDeps(db, {
      getEnv: () => ({ OPENROUTER_API_KEY: 'e2e-test-key' }) as never,
      models: {
        chat: citeEvidencePackRows(
          async () =>
            ({
              object: {
                bundles: [
                  {
                    title: `Commitment: ${taskTitle}`,
                    summary: transcript,
                    reason: 'A Telegram voice note contains a clear commitment.',
                    confidence: 'medium',
                    quote: transcript,
                    items: [
                      {
                        operation: 'create',
                        targetKind: 'task',
                        title: taskTitle,
                        proposedPayload: {
                          canonicalName: taskTitle,
                          metadata: { extracted_from_telegram_voice_e2e: true },
                        },
                      },
                    ],
                  },
                ],
              },
              model: 'e2e-telegram-conversation-review',
            }) as never,
        ),
        audit: controlledCommunicationAudit,
        modelId: 'e2e-telegram-conversation-review-model',
      },
      queue: { enqueue: async () => undefined as never },
    }),
    conversationJob,
  );
  return job.rawEventId;
}

async function waitForRawEventIdByText(text: string): Promise<string> {
  const sql = getDbClient();
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const rows = await sql<{ id: string }[]>`
      SELECT id
      FROM raw_events
      WHERE content_text = ${text}
      ORDER BY created_at DESC
      LIMIT 1
    `;
    if (rows[0]?.id) return rows[0].id;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Raw event not found for "${text}"`);
}

async function countRawEventsByText(text: string): Promise<number> {
  const sql = getDbClient();
  const rows = await sql<{ count: string }[]>`
    SELECT count(*)::text AS count
    FROM raw_events
    WHERE team_id = ${e2eTeam.id}
      AND content_text = ${text}
  `;
  return Number(rows[0]?.count ?? '0');
}

async function waitForInboundEmailRawEvent(text: string): Promise<{
  authorUserId: string | null;
  id: string;
  metadata: Record<string, unknown>;
  source: string;
  teamId: string;
  visibility: string;
}> {
  const sql = getDbClient();
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const rows = await sql<
      {
        authorUserId: string | null;
        id: string;
        metadata: Record<string, unknown>;
        source: string;
        teamId: string;
        visibility: string;
      }[]
    >`
      SELECT
        id,
        team_id AS "teamId",
        author_user_id AS "authorUserId",
        source,
        visibility,
        source_metadata AS metadata
      FROM raw_events
      WHERE team_id = ${e2eTeam.id}
        AND content_text = ${text}
      ORDER BY created_at DESC
      LIMIT 1
    `;
    const row = rows[0];
    if (row) return row;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Inbound email raw event not found for "${text}"`);
}

async function resetInboundEmailWhitelist(): Promise<void> {
  const sql = getDbClient();
  await sql`
    UPDATE teams
    SET inbound_sender_whitelist_enabled = false,
        inbound_sender_whitelist = '[]'::jsonb
    WHERE id = ${e2eTeam.id}
  `;
}

async function postInboundEmail(
  page: Page,
  input: {
    fromEmail: string;
    fromName?: string;
    messageId: string;
    subject: string;
    text: string;
  },
): Promise<{ inserted: number; ok: boolean }> {
  const { getEmailInboundQueue } = await import('@timeline/shared/queue');
  const { getRedisConnection } = await import('@timeline/shared/redis');
  const { Worker, QueueEvents } = await import('bullmq');
  const { processEmailInboundJob, retrieveInboundEmailMetadata } =
    await import('@timeline/shared/email');
  const { getDb } = await import('@timeline/db');
  const emailId = randomUUID();
  const body = JSON.stringify({ type: 'email.received', data: { email_id: emailId } });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', Buffer.alloc(32, 7))
    .update(`e2e-${emailId}.${timestamp}.${body}`)
    .digest('base64');
  const response = await page.request.post('/api/email/inbound', {
    headers: {
      'content-type': 'application/json',
      'svix-id': `e2e-${emailId}`,
      'svix-timestamp': timestamp,
      'svix-signature': `v1,${signature}`,
    },
    data: body,
  });
  expect(response.status()).toBe(200);
  const queue = getEmailInboundQueue();
  const job = await queue.getJob(`resend-${emailId}`);
  expect(job?.data).toEqual({ emailId });
  if (!job) throw new Error('Inbound job was not queued');
  // Execute the production worker processor with a synthetic provider transport.
  // No real Resend request or model-enrichment job is made by this browser fixture.
  const events = new QueueEvents(QUEUE_NAMES.emailInbound, {
    connection: getRedisConnection('queue'),
  });
  await events.waitUntilReady();
  const worker = new Worker<{ emailId: string }>(
    QUEUE_NAMES.emailInbound,
    (queued) =>
      processEmailInboundJob(
        {
          dispatcher: { db: getDb(), inboundDomain: e2eTeam.inboundEmail.split('@')[1] },
          hydrate: (email) => Promise.resolve(email),
          retrieve: (id) =>
            retrieveInboundEmailMetadata(id, (async (url: string | URL | Request) => {
              if (String(url).includes('/attachments'))
                return Response.json({ data: [], has_more: false });
              return Response.json({
                id,
                from: input.fromEmail,
                to: [e2eTeam.inboundEmail],
                cc: [],
                bcc: [],
                subject: input.subject,
                text: input.text,
                html: null,
                created_at: new Date().toISOString(),
                message_id: `<${input.messageId}@example.test>`,
                headers: { from: `${input.fromName ?? input.fromEmail} <${input.fromEmail}>` },
                authentication: { spf: 'pass', dkim: 'pass', dmarc: 'pass' },
              });
            }) as typeof fetch),
        },
        queued.data,
      ),
    { connection: getRedisConnection('queue'), concurrency: 2 },
  );
  try {
    await job.waitUntilFinished(events, 30_000);
  } finally {
    await worker.close();
    await events.close();
    await job.remove();
  }
  const rows =
    await getDbClient()`SELECT id FROM raw_events WHERE team_id = ${e2eTeam.id} AND source_metadata ->> 'resend_message_id' = ${emailId}`;
  return { ok: true, inserted: rows.length };
}

interface JobRecoverySeed {
  dismissEventId: string;
  dismissText: string;
  retryEventId: string;
  retryText: string;
}

async function cleanupJobRecoveryE2eSeed(rawEventIds: string[] = []): Promise<void> {
  const sql = getDbClient();
  if (rawEventIds.length > 0) {
    await sql`
      DELETE FROM job_recovery_dismissals
      WHERE team_id = ${e2eTeam.id}
        AND artifact_id = ANY(${rawEventIds}::uuid[])
    `;
  }
  await sql`
    DELETE FROM raw_events
    WHERE team_id = ${e2eTeam.id}
      AND content_text LIKE ${`${E2E_PREFIX} job recovery%`}
  `;
}

async function removeQueuedEmbedJobsForRawEvents(rawEventIds: string[]): Promise<void> {
  if (rawEventIds.length === 0) return;
  const queue = getEmbedQueue();
  try {
    const jobs = await queue.getJobs(['waiting', 'delayed', 'prioritized'], 0, 500);
    await Promise.all(
      jobs.map(async (job) => {
        const data = job.data as { rawEventId?: unknown };
        if (typeof data.rawEventId !== 'string' || !rawEventIds.includes(data.rawEventId)) return;
        await job.remove().catch(() => undefined);
      }),
    );
  } finally {
    await closeTimelineQueue(QUEUE_NAMES.embed);
  }
}

async function seedJobRecoveryDashboardState(stamp: number): Promise<JobRecoverySeed> {
  const sql = getDbClient();
  await cleanupJobRecoveryE2eSeed();
  const retryEventId = randomUUID();
  const dismissEventId = randomUUID();
  const retryText = `${E2E_PREFIX} job recovery retry ${stamp}`;
  const dismissText = `${E2E_PREFIX} job recovery dismiss ${stamp}`;
  const failedAt = new Date(Date.now() - 60_000).toISOString();
  await sql`
    INSERT INTO raw_events (
      id,
      team_id,
      author_user_id,
      source,
      content_text,
      occurred_at,
      created_at,
      visibility,
      source_metadata
    )
    VALUES
      (
        ${retryEventId},
        ${e2eTeam.id},
        ${e2eUsers.owner.id},
        'web',
        ${retryText},
        NOW() - INTERVAL '10 minutes',
        NOW() - INTERVAL '10 minutes',
        'team',
        ${JSON.stringify({
          embedding_failed_at: failedAt,
          embedding_error: 'E2E retry embedding failed',
        })}::jsonb
      ),
      (
        ${dismissEventId},
        ${e2eTeam.id},
        ${e2eUsers.owner.id},
        'web',
        ${dismissText},
        NOW() - INTERVAL '9 minutes',
        NOW() - INTERVAL '9 minutes',
        'team',
        ${JSON.stringify({
          embedding_failed_at: failedAt,
          embedding_error: 'E2E dismiss embedding failed',
        })}::jsonb
      )
  `;
  return { dismissEventId, dismissText, retryEventId, retryText };
}

async function rawEventMetadataHasKey(rawEventId: string, key: string): Promise<boolean> {
  const sql = getDbClient();
  const rows = await sql<{ hasKey: boolean }[]>`
    SELECT source_metadata ? ${key} AS "hasKey"
    FROM raw_events
    WHERE team_id = ${e2eTeam.id}
      AND id = ${rawEventId}
    LIMIT 1
  `;
  return rows[0]?.hasKey ?? false;
}

async function jobRecoveryDismissalExists(rawEventId: string): Promise<boolean> {
  const sql = getDbClient();
  const rows = await sql<{ count: string }[]>`
    SELECT count(*)::text AS count
    FROM job_recovery_dismissals
    WHERE team_id = ${e2eTeam.id}
      AND job_kind = 'embedding'
      AND artifact_kind = 'raw_event'
      AND artifact_id = ${rawEventId}
  `;
  return Number(rows[0]?.count ?? '0') > 0;
}

async function cleanupMeetingE2eSeed(): Promise<void> {
  const sql = getDbClient();
  await sql`
    DELETE FROM meeting_usage
    WHERE meeting_id IN (
      SELECT id
      FROM meetings
      WHERE team_id = ${e2eTeam.id}
        AND (
          title LIKE ${`${E2E_PREFIX} meeting%`}
          OR metadata ->> 'e2e' = 'meeting-browser'
        )
    )
  `;
  await sql`
    DELETE FROM raw_events
    WHERE team_id = ${e2eTeam.id}
      AND (
        content_text LIKE ${`${E2E_PREFIX} finalized meeting%`}
        OR source_metadata ->> 'e2e' = 'meeting-browser'
      )
  `;
  await sql`
    DELETE FROM calendar_events
    WHERE team_id = ${e2eTeam.id}
      AND (
        metadata ->> 'e2e' = 'meeting-browser'
        OR metadata ->> 'saved_meeting_id' IN (
          SELECT id::text
          FROM saved_meetings
          WHERE team_id = ${e2eTeam.id}
            AND title LIKE ${`${E2E_PREFIX} meeting%`}
        )
      )
  `;
  await sql`
    DELETE FROM meeting_transcript_chunks
    WHERE meeting_id IN (
      SELECT id
      FROM meetings
      WHERE team_id = ${e2eTeam.id}
        AND (
          title LIKE ${`${E2E_PREFIX} meeting%`}
          OR metadata ->> 'e2e' = 'meeting-browser'
        )
    )
  `;
  await sql`
    DELETE FROM meetings
    WHERE team_id = ${e2eTeam.id}
      AND (
        title LIKE ${`${E2E_PREFIX} meeting%`}
        OR metadata ->> 'e2e' = 'meeting-browser'
      )
  `;
  await sql`
    DELETE FROM saved_meeting_aliases
    WHERE team_id = ${e2eTeam.id}
      AND saved_meeting_id IN (
        SELECT id
        FROM saved_meetings
        WHERE team_id = ${e2eTeam.id}
          AND title LIKE ${`${E2E_PREFIX} meeting%`}
      )
  `;
  await sql`
    DELETE FROM saved_meetings
    WHERE team_id = ${e2eTeam.id}
      AND title LIKE ${`${E2E_PREFIX} meeting%`}
  `;
}

async function waitForSavedMeetingIdByTitle(title: string): Promise<string> {
  const sql = getDbClient();
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const rows = await sql<{ id: string }[]>`
      SELECT id
      FROM saved_meetings
      WHERE team_id = ${e2eTeam.id}
        AND title = ${title}
        AND archived_at IS NULL
      ORDER BY created_at DESC
      LIMIT 1
    `;
    if (rows[0]?.id) return rows[0].id;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Saved meeting not found for "${title}"`);
}

async function seedFinalizedMeetingCapture(input: {
  rawEventText: string;
  savedMeetingId: string;
  summary: string;
  title: string;
}): Promise<string> {
  const sql = getDbClient();
  const meetingId = randomUUID();
  const rawEventId = randomUUID();
  const firstChunkId = randomUUID();
  const secondChunkId = randomUUID();
  await sql`
    INSERT INTO meetings (
      id,
      team_id,
      created_by_user_id,
      saved_meeting_id,
      provider,
      provider_bot_id,
      platform,
      meeting_url,
      title,
      status,
      default_visibility,
      participants,
      metadata,
      started_at,
      ended_at,
      created_at,
      updated_at
    )
    VALUES (
      ${meetingId},
      ${e2eTeam.id},
      ${e2eUsers.owner.id},
      ${input.savedMeetingId},
      'recall',
      ${`e2e-bot-${meetingId}`},
      'meet',
      'https://meet.google.com/e2e-meet-final',
      ${input.title},
      'completed',
      'team',
      ${JSON.stringify([{ name: 'Ada Lovelace' }, { name: 'Grace Hopper' }])}::jsonb,
      ${JSON.stringify({
        e2e: 'meeting-browser',
        summary: input.summary,
        summary_model: 'e2e-meeting-summary',
        action_items: [{ text: 'Send Acme launch checklist', owner: 'Ada Lovelace' }],
      })}::jsonb,
      NOW() - INTERVAL '35 minutes',
      NOW() - INTERVAL '5 minutes',
      NOW() - INTERVAL '35 minutes',
      NOW() - INTERVAL '5 minutes'
    )
  `;
  await sql`
    INSERT INTO raw_events (
      id,
      team_id,
      author_user_id,
      source,
      content_text,
      occurred_at,
      created_at,
      visibility,
      source_metadata
    )
    VALUES (
      ${rawEventId},
      ${e2eTeam.id},
      ${e2eUsers.owner.id},
      'meeting',
      ${input.rawEventText},
      NOW() - INTERVAL '5 minutes',
      NOW() - INTERVAL '5 minutes',
      'team',
      ${JSON.stringify({
        e2e: 'meeting-browser',
        meeting_id: meetingId,
        meeting_chunk_provider_id: `meeting-finalized:${meetingId}`,
        source: 'meeting_bot',
        summary: input.summary,
        action_items: [{ text: 'Send Acme launch checklist', owner: 'Ada Lovelace' }],
      })}::jsonb
    )
  `;
  await sql`
    INSERT INTO meeting_transcript_chunks (
      id,
      meeting_id,
      team_id,
      speaker,
      text,
      start_ms,
      end_ms,
      raw_event_id,
      provider_chunk_id
    )
    VALUES
      (
        ${firstChunkId},
        ${meetingId},
        ${e2eTeam.id},
        'Ada Lovelace',
        'Acme confirmed the launch checklist needs to go out today.',
        62000,
        68000,
        ${rawEventId},
        'e2e-meeting-chunk-1'
      ),
      (
        ${secondChunkId},
        ${meetingId},
        ${e2eTeam.id},
        'Grace Hopper',
        'Decision: keep onboarding scope unchanged and ship the checklist.',
        121000,
        128000,
        ${rawEventId},
        'e2e-meeting-chunk-2'
      )
  `;
  await sql`
    INSERT INTO meeting_usage (team_id, meeting_id, minutes)
    VALUES (${e2eTeam.id}, ${meetingId}, 30)
    ON CONFLICT (meeting_id) DO NOTHING
  `;
  return meetingId;
}

async function countObjectsByName(name: string): Promise<number> {
  const sql = getDbClient();
  const rows = await sql<{ count: string }[]>`
    SELECT count(*)::text AS count
    FROM entities
    WHERE team_id = ${e2eTeam.id}
      AND canonical_name = ${name}
      AND merged_into_id IS NULL
  `;
  return Number(rows[0]?.count ?? '0');
}

test('seeded owner can sign in, switch teams, and sign out', async ({ page }) => {
  await signIn(page, e2eUsers.owner.email);

  await page.goto('/app');
  await expect(page.getByRole('heading', { name: e2eTeam.name, exact: true })).toBeVisible();
  await expect(page.getByLabel('Question for Ask')).toBeVisible();

  await page.getByRole('button', { name: new RegExp(`Switch team.*${e2eTeam.name}`) }).click();
  await expect(page.getByRole('heading', { name: 'Teams', exact: true })).toBeVisible();
  await page.getByRole('button', { name: new RegExp(e2eOtherTeam.name) }).click();
  await expect(page).toHaveURL(/\/app/);
  await expect(page.getByText(`team · ${e2eOtherTeam.name}`)).toBeVisible();
  await page.keyboard.press('Escape');

  const accountButton = page.getByRole('button', { name: 'Account' });
  const signOutItem = page.getByRole('menuitem', { name: 'Sign out' });
  await page.waitForLoadState('networkidle');
  await accountButton.click();
  await expect(signOutItem).toBeVisible();
  await signOutItem.click();
  await expect(page).toHaveURL(/\/sign-in/);
});

test('mobile navigation keeps the team switcher visible, closable, and actionable', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, e2eUsers.owner.email);
  await page.goto('/app');

  await page.getByRole('button', { name: 'Open navigation' }).click();
  const navigationDialog = page.getByRole('dialog', { name: 'Navigation' });
  await expect(navigationDialog).toBeVisible();

  const teamSwitcher = page.getByRole('button', {
    name: new RegExp(`Switch team.*${e2eTeam.name}`),
  });
  await teamSwitcher.click();
  const teamsDialog = page.getByRole('dialog', { name: 'Teams' });
  await expect(teamsDialog).toBeVisible();
  await expect(
    teamsDialog.getByRole('button', { name: new RegExp(e2eOtherTeam.name) }),
  ).toBeVisible();

  await teamsDialog.getByRole('button', { name: 'Close' }).click();
  await expect(teamsDialog).toBeHidden();
  await expect(navigationDialog).toBeVisible();

  await teamSwitcher.click();
  await expect(teamsDialog).toBeVisible();
  await waitForPost(page, `/app/team/switch/${e2eOtherTeam.id}`, () =>
    teamsDialog.getByRole('button', { name: new RegExp(e2eOtherTeam.name) }).click(),
  );
});

test('mobile Timeline presets and Team settings reveal focused and selected links', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await signIn(page, e2eUsers.owner.email);
  await page.goto('/app/timeline');

  const presets = page.getByRole('navigation', { name: 'Timeline presets' });
  await expect(page.getByText('Swipe or scroll for more timeline filters.')).toBeVisible();
  await presets.getByRole('link', { name: 'Documents', exact: true }).focus();
  await page.keyboard.press('Tab');
  const calendar = presets.getByRole('link', { name: 'Calendar', exact: true });
  await expect(calendar).toBeFocused();
  await expect(calendar).toBeInViewport({ ratio: 0.99 });

  await page.keyboard.press('Tab');
  const integrations = presets.getByRole('link', { name: 'Integrations', exact: true });
  await expect(integrations).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(integrations).toHaveAttribute('aria-current', 'page');
  await expect(integrations).toBeInViewport({ ratio: 0.99 });

  await page.goto('/app/team?section=exports');
  const settings = page.getByRole('navigation', { name: 'Team settings' });
  await expect(page.getByText('Swipe or scroll to see more settings.')).toBeVisible();
  const exports = settings.getByRole('link', { name: 'Exports', exact: true });
  await expect(exports).toHaveAttribute('aria-current', 'page');
  await expect(exports).toBeInViewport({ ratio: 0.99 });
});

test.describe
  .serial('task categories and primary project stay distinct and filter together', () => {
  let ownerPage: Page;
  let sql: ReturnType<typeof getDbClient>;

  const stamp = Date.now();
  const projectName = `Clover website redesign ${stamp}`;
  const taskName = `Prepare homepage wireframes ${stamp}`;
  let projectId: string | null = null;
  let taskId: string | null = null;

  test.beforeAll(async ({ browser }) => {
    ownerPage = await newSignedInPage(browser, 'owner');
    sql = getDbClient();
  });
  test.afterAll(async () => {
    await ownerPage.goto('about:blank');
    if (taskId) await sql`DELETE FROM entities WHERE team_id = ${e2eTeam.id} AND id = ${taskId}`;
    if (projectId)
      await sql`DELETE FROM entities WHERE team_id = ${e2eTeam.id} AND id = ${projectId}`;
    await ownerPage.context().close();
  });
  test('project creation links its new task', async () => {
    await ownerPage.goto('/app/objects/new');
    await ownerPage.getByLabel('Type').selectOption('project');
    await ownerPage.getByLabel('Name').fill(projectName);
    await ownerPage.getByRole('button', { name: 'Create object' }).click();
    await expect(ownerPage).toHaveURL(/\/app\/objects\/[0-9a-f-]+/);
    projectId = ownerPage.url().match(/\/app\/objects\/([0-9a-f-]+)/)?.[1] ?? null;
    if (!projectId) throw new Error('created project id missing');

    await ownerPage.getByRole('button', { name: `Actions for ${projectName}` }).click();
    await ownerPage.getByRole('menuitem', { name: 'Add task' }).click();
    await expect(ownerPage.getByRole('button', { name: /^Task project:/ })).toHaveAccessibleName(
      `Task project: ${projectName}`,
    );
    await ownerPage.getByLabel('Name').fill(taskName);
    await ownerPage.getByRole('button', { name: 'Create object' }).click();
    await expect(ownerPage).toHaveURL(new RegExp(`/app/objects/${projectId}$`));
    await expect(ownerPage.getByText(taskName).first()).toBeVisible();

    const rows = await sql<{ id: string }[]>`
      SELECT id
      FROM entities
      WHERE team_id = ${e2eTeam.id}
        AND type = 'task'
        AND canonical_name = ${taskName}
      LIMIT 1
    `;
    taskId = rows[0]?.id ?? null;
    if (!taskId) throw new Error('created task id missing');
    const relations = await sql<{ projectId: string }[]>`
      SELECT to_entity_id AS "projectId"
      FROM entity_relationships
      WHERE team_id = ${e2eTeam.id}
        AND from_entity_id = ${taskId}
        AND kind = 'child'
    `;
    expect(relations).toEqual([{ projectId }]);
  });
  test('manual category and project filters compose', async () => {
    await ownerPage.goto(`/app/objects/${taskId}`);
    await expect(ownerPage.getByLabel('Task category')).toHaveValue('__automatic__');
    await expect(ownerPage.getByLabel('Task category').locator('option:checked')).toHaveText(
      'Automatic · Categorizing…',
    );
    await waitForPost(ownerPage, `/app/objects/${taskId}`, async () => {
      await ownerPage.getByLabel('Task category').selectOption('design');
    });
    await expect(ownerPage.getByLabel('Task category')).toBeEnabled();
    await expect(ownerPage.getByLabel('Task category')).toHaveValue('design');
    await expect(ownerPage.getByRole('button', { name: /^Task project:/ })).toHaveAccessibleName(
      `Task project: ${projectName}`,
    );

    await ownerPage.goto(`/app/tasks?category=design&project=${projectId}&view=list`);
    await expect(ownerPage.getByText(taskName).first()).toBeVisible();
    await expect(ownerPage.getByText('Design').first()).toBeVisible();
  });
  test('project changes preserve manual category and refresh automatic classification', async () => {
    await ownerPage.goto(`/app/objects/${taskId}`);
    await ownerPage.getByRole('button', { name: /^Task project:/ }).click();
    await ownerPage.getByRole('button', { name: 'No project', exact: true }).click();
    await expect(ownerPage.getByRole('button', { name: /^Task project:/ })).toHaveAccessibleName(
      'Task project: No project',
    );
    await expect(ownerPage.getByLabel('Task category')).toHaveValue('design');
    await expect(
      sql`SELECT 1 FROM entity_relationships WHERE from_entity_id = ${taskId}`,
    ).resolves.toHaveLength(0);

    await waitForPost(ownerPage, `/app/objects/${taskId}`, async () => {
      await ownerPage.getByLabel('Task category').selectOption('__automatic__');
    });
    const categoryToast = ownerPage.getByRole('listitem').filter({
      has: ownerPage.getByText('Category updated', { exact: true }),
    });
    // The persistent Undo toast can cover the project choices at this viewport.
    await categoryToast.getByRole('button', { name: 'Close toast', exact: true }).click();
    await expect(categoryToast).toBeHidden();
    const firstPendingHash = await expect
      .poll(async () => {
        const [row] = await sql<{ requestedHash: string | null }[]>`
          SELECT task_category_requested_input_hash AS "requestedHash"
          FROM entities WHERE id = ${taskId}
        `;
        return row?.requestedHash ?? null;
      })
      .not.toBeNull()
      .then(async () => {
        const [row] = await sql<{ requestedHash: string }[]>`
          SELECT task_category_requested_input_hash AS "requestedHash"
          FROM entities WHERE id = ${taskId}
        `;
        return row?.requestedHash;
      });
    await ownerPage.getByRole('button', { name: /^Task project:/ }).click();
    await ownerPage.getByRole('button', { name: projectName, exact: true }).click();
    await expect
      .poll(async () => {
        const [row] = await sql<{ requestedHash: string | null }[]>`
          SELECT task_category_requested_input_hash AS "requestedHash"
          FROM entities WHERE id = ${taskId}
        `;
        return row?.requestedHash ?? null;
      })
      .not.toBe(firstPendingHash);

    await sql`
      UPDATE entities
      SET task_category_status = 'failed', task_category_requested_input_hash = NULL
      WHERE id = ${taskId}
    `;
    await ownerPage.reload();
    await ownerPage.getByRole('button', { name: 'Retry automatic category' }).click();
    await expect
      .poll(async () => {
        const [row] = await sql<{ status: string }[]>`
          SELECT task_category_status AS status FROM entities WHERE id = ${taskId}
        `;
        return row?.status;
      })
      .toBe('pending');
  });
});

test('onboarding checklist supports manual completion, dismissal, and reopening', async ({
  browser,
}) => {
  const ownerPage = await newSignedInPage(browser, 'owner');

  await ownerPage.goto('/app');
  const checklist = ownerPage.getByRole('region', { name: 'Team setup checklist' });
  await expect(checklist).toBeVisible();
  await checklist
    .getByText('Optional setup: sources, teammates and billing', { exact: true })
    .click();
  const markNextStep = checklist.getByRole('button', { name: /^Mark .+ complete$/ });
  await expect(markNextStep).toBeVisible();
  const completedStepLabel = await markNextStep.getAttribute('aria-label');
  if (!completedStepLabel) throw new Error('next setup step is missing an accessible label');

  await waitForOnboardingPatch(ownerPage, async () => {
    await markNextStep.click();
  });
  await expect(ownerPage.getByRole('button', { name: completedStepLabel })).toHaveCount(0);

  await waitForOnboardingPatch(ownerPage, async () => {
    await ownerPage.getByRole('button', { name: 'Hide team setup checklist' }).click();
  });
  await expect(
    ownerPage.getByRole('button', { name: 'Team setup checklist', exact: true }),
  ).toBeVisible();

  await ownerPage.reload();
  await expect(
    ownerPage.getByRole('button', { name: 'Team setup checklist', exact: true }),
  ).toBeVisible();

  await waitForOnboardingPatch(ownerPage, async () => {
    await ownerPage.getByRole('button', { name: 'Team setup checklist', exact: true }).click();
  });
  await expect(ownerPage.getByRole('heading', { name: 'Team setup checklist' })).toBeVisible();
});

test.describe
  .serial('timeline capture enforces team, private, specific-user, and cross-team visibility', () => {
  const teamNote = `E2E team note ${Date.now()}`;

  test('owner captures a team note and can read private evidence', async ({ browser }) => {
    const ownerPage = await newSignedInPage(browser, 'owner');
    try {
      await ownerPage.goto('/app');
      await postHomeCapture(ownerPage, teamNote);
      await ownerPage.goto('/app/timeline');
      await expect(ownerPage.getByText(e2eSeedEvents.privateForOwner).first()).toBeVisible();
    } finally {
      await ownerPage.context().close();
    }
  });

  test('member reads team and specifically shared evidence but not owner-private evidence', async ({
    browser,
  }) => {
    const memberPage = await newSignedInPage(browser, 'member');
    try {
      await memberPage.goto('/app/timeline');
      await expect(memberPage.getByText(teamNote).first()).toBeVisible();
      await expect(memberPage.getByText(e2eSeedEvents.privateForOwner)).toHaveCount(0);
      await expect(memberPage.getByText(e2eSeedEvents.specificForMember).first()).toBeVisible();
    } finally {
      await memberPage.context().close();
    }
  });

  test('non-member reads only their own team evidence', async ({ browser }) => {
    const nonMemberPage = await newSignedInPage(browser, 'nonMember');
    try {
      await nonMemberPage.goto('/app/timeline');
      await expect(nonMemberPage.getByText(e2eSeedEvents.otherTeam).first()).toBeVisible();
      await expect(nonMemberPage.getByText(teamNote)).toHaveCount(0);
      await expect(nonMemberPage.getByText(e2eSeedEvents.privateForOwner)).toHaveCount(0);
    } finally {
      await nonMemberPage.context().close();
    }
  });
});

test('timeline filters source, author, and dates without leaving audit-trail mode', async ({
  browser,
}) => {
  const ownerPage = await newSignedInPage(browser, 'owner');
  const db = getDb();
  const sql = getDbClient();
  const ownerScope = withTeam(db, e2eTeam.id, e2eUsers.owner.id);
  const { defaultTimezone } = await ownerScope.calendar.getCalendarSettings();
  const occurredAt = new Date();
  const filterDate = occurredAt.toLocaleDateString('en-CA', { timeZone: defaultTimezone });
  const stamp = String(occurredAt.getTime());
  const targetText = `${E2E_PREFIX} timeline filter email owner ${stamp}`;
  const sourceMismatchText = `${E2E_PREFIX} timeline filter web member ${stamp}`;
  const dateMismatchText = `${E2E_PREFIX} timeline filter old email owner ${stamp}`;

  try {
    const memberScope = withTeam(db, e2eTeam.id, e2eUsers.member.id).timeline;
    await ownerScope.timeline.createEvent({
      authorUserId: e2eUsers.owner.id,
      source: 'email',
      contentText: targetText,
      occurredAt: occurredAt,
      visibility: 'team',
      sourceMetadata: { e2e: 'timeline-filter', stamp, subject: targetText },
    });
    await memberScope.createEvent({
      authorUserId: e2eUsers.member.id,
      source: 'web',
      contentText: sourceMismatchText,
      occurredAt: occurredAt,
      visibility: 'team',
      sourceMetadata: { e2e: 'timeline-filter', stamp },
    });
    await ownerScope.timeline.createEvent({
      authorUserId: e2eUsers.owner.id,
      source: 'email',
      contentText: dateMismatchText,
      occurredAt: new Date(occurredAt.getTime() - 2 * 86_400_000),
      visibility: 'team',
      sourceMetadata: { e2e: 'timeline-filter', stamp, subject: dateMismatchText },
    });

    await ownerPage.goto('/app/timeline?mode=events');
    await expect(ownerPage.getByRole('searchbox', { name: 'Search timeline' })).toBeVisible();
    await expect(ownerPage.getByRole('button', { name: 'Filters' })).toBeVisible();
    await expect(ownerPage.getByRole('navigation', { name: 'Timeline presets' })).toBeVisible();
    await expect(ownerPage.getByText(targetText).first()).toBeVisible();
    await expect(ownerPage.getByText(sourceMismatchText).first()).toBeVisible();

    await ownerPage.getByRole('button', { name: 'Filters' }).click();
    await ownerPage.getByRole('button', { name: 'Source', exact: true }).click();
    await ownerPage.getByRole('menuitemcheckbox', { name: 'Email' }).click();
    await ownerPage.keyboard.press('Escape');
    await ownerPage.getByRole('button', { name: 'Author', exact: true }).click();
    await ownerPage.getByRole('menuitemcheckbox', { name: e2eUsers.owner.name }).click();
    await ownerPage.keyboard.press('Escape');
    await ownerPage.locator('input[name="from"]').fill(filterDate);
    await ownerPage.locator('input[name="to"]').fill(filterDate);
    const filterTrigger = ownerPage.getByRole('button', { name: /^Filters(?: \d+)?$/ });
    await filterTrigger.click();
    await expect(filterTrigger).toHaveAttribute('aria-expanded', 'false');

    await expect(ownerPage).toHaveURL(/mode=events/);
    await expect(ownerPage).toHaveURL(/source=email/);
    await expect(ownerPage).toHaveURL(new RegExp(`author=${e2eUsers.owner.id}`));
    await expect(ownerPage).toHaveURL(new RegExp(`from=${filterDate}`));
    await expect(ownerPage).toHaveURL(new RegExp(`to=${filterDate}`));
    await expect(ownerPage.getByText(targetText).first()).toBeVisible();
    await expect(ownerPage.getByText(sourceMismatchText)).toHaveCount(0);
    await expect(ownerPage.getByText(dateMismatchText)).toHaveCount(0);
    await expect(ownerPage.getByRole('button', { name: /^Filters [1-9]\d*$/ })).toBeVisible();

    // Keep an in-memory marker to catch a full document reload on the clear link.
    await ownerPage.evaluate(() => {
      document.documentElement.dataset.timelineNavigation = 'same-document';
    });
    await ownerPage.getByRole('link', { name: 'Remove timeline filters', exact: true }).click();
    await expect(ownerPage).toHaveURL(/\/app\/timeline\?mode=events$/);
    await expect(ownerPage.locator('html')).toHaveAttribute(
      'data-timeline-navigation',
      'same-document',
    );
    await expect(ownerPage.getByText(targetText).first()).toBeVisible();
    await expect(ownerPage.getByText(sourceMismatchText).first()).toBeVisible();
  } finally {
    await sql`
      DELETE FROM raw_events
      WHERE team_id = ${e2eTeam.id}
        AND source_metadata ->> 'e2e' = 'timeline-filter'
        AND source_metadata ->> 'stamp' = ${stamp}
    `;
    await ownerPage.context().close();
  }
});

test('timeline inspector edits visibility and removes conversational events', async ({
  browser,
}) => {
  const ownerPage = await newSignedInPage(browser, 'owner');
  const db = getDb();
  const sql = getDbClient();
  const stamp = String(Date.now());
  const eventText = `${E2E_PREFIX} timeline lifecycle slack ${stamp}`;
  let rawEventId: string | null = null;

  try {
    const scope = withTeam(db, e2eTeam.id, e2eUsers.owner.id).timeline;
    const rawEvent = await scope.createEvent({
      authorUserId: e2eUsers.owner.id,
      source: 'slack',
      contentText: eventText,
      occurredAt: new Date('2026-09-11T12:00:00.000Z'),
      visibility: 'team',
      visibilityOwnerUserId: e2eUsers.owner.id,
      sourceMetadata: {
        e2e: 'timeline-lifecycle',
        stamp,
        slack_workspace_id: `T-E2E-${stamp}`,
        slack_channel_id: `C-E2E-${stamp}`,
        slack_channel_name: 'e2e-lifecycle',
        slack_message_ts: `${stamp}.000100`,
        slack_sender_name: e2eUsers.owner.name,
      },
    });
    rawEventId = rawEvent.id;

    await ownerPage.goto(`/app/timeline?mode=events&event=${rawEvent.id}`);
    const inspector = ownerPage.locator('#inspector-pane');
    await expect(inspector).toBeVisible();
    await expect(
      inspector.getByText(eventText, { exact: true }).filter({ visible: true }).first(),
    ).toBeVisible();

    await inspector
      .locator('summary')
      .filter({ hasText: /^Team visibility$/ })
      .click();
    await inspector.getByLabel('Who can see this evidence?').selectOption('private');
    await inspector.getByRole('button', { name: 'Save visibility' }).click();
    await expect(
      ownerPage
        .getByRole('region', { name: 'Notifications alt+T' })
        .getByText('Visibility saved', { exact: true }),
    ).toBeVisible();
    await expect
      .poll(async () => {
        const rows = await sql<{ visibility: string }[]>`
          SELECT visibility
          FROM raw_events
          WHERE id = ${rawEvent.id}
            AND team_id = ${e2eTeam.id}
          LIMIT 1
        `;
        return rows[0]?.visibility ?? null;
      })
      .toBe('private');

    await inspector.getByRole('button', { name: /Actions for Slack evidence/ }).click();
    await ownerPage.getByRole('menuitem', { name: 'Remove evidence' }).click();
    await expect(
      ownerPage.getByText(
        /tombstone this captured Telegram or Slack message and all stored revisions/i,
      ),
    ).toBeVisible();
    await waitForPost(ownerPage, '/app/timeline', () =>
      ownerPage.getByRole('button', { name: 'Remove evidence' }).click(),
    );
    await expect(inspector).toBeHidden();
    await expect(
      ownerPage
        .getByRole('region', { name: 'Notifications alt+T' })
        .getByText('Evidence removed', { exact: true }),
    ).toBeVisible();
    await expect
      .poll(async () => {
        const rows = await sql<{ deleted: boolean }[]>`
          SELECT source_metadata ->> 'deleted' = 'true' AS deleted
          FROM raw_events
          WHERE id = ${rawEvent.id}
            AND team_id = ${e2eTeam.id}
          LIMIT 1
        `;
        return rows[0]?.deleted ?? false;
      })
      .toBe(true);

    await ownerPage.goto('/app/timeline?mode=events');
    await expect(ownerPage.getByText(eventText)).toHaveCount(0);
  } finally {
    await sql`
      DELETE FROM raw_events
      WHERE team_id = ${e2eTeam.id}
        AND source_metadata ->> 'e2e' = 'timeline-lifecycle'
        AND source_metadata ->> 'stamp' = ${stamp}
    `;
    if (rawEventId) {
      await sql`
        DELETE FROM raw_events
        WHERE team_id = ${e2eTeam.id}
          AND id = ${rawEventId}
      `;
    }
    await ownerPage.context().close();
  }
});

test('Resend inbound email lands as a cited team timeline event', async ({ page }) => {
  const stamp = Date.now();
  const emailText = `E2E inbound email customer renewal note ${stamp}`;
  const messageId = `timeline-e2e-inbound-${stamp}`;

  await expect(
    postInboundEmail(page, {
      fromEmail: e2eUsers.owner.email,
      fromName: e2eUsers.owner.name,
      messageId,
      subject: `E2E customer renewal ${stamp}`,
      text: emailText,
    }),
  ).resolves.toEqual({ ok: true, inserted: 1 });

  const rawEvent = await waitForInboundEmailRawEvent(emailText);
  expect(rawEvent).toMatchObject({
    authorUserId: e2eUsers.owner.id,
    source: 'email',
    teamId: e2eTeam.id,
    visibility: 'team',
  });
  expect(rawEvent.metadata).toMatchObject({
    message_id: `${messageId}@example.test`,
    subject: `E2E customer renewal ${stamp}`,
    thread_root_id: rawEvent.id,
  });

  await signIn(page, e2eUsers.owner.email);
  await page.goto('/app/timeline?mode=events');
  const capturedEmail = page.getByRole('button', { name: literalPattern(emailText) });
  await expect(capturedEmail).toBeVisible();
  await capturedEmail.click();
  const inspector = page.locator('#inspector-pane');
  await expect(
    inspector.getByText(emailText, { exact: true }).filter({ visible: true }),
  ).toBeVisible();
  await expect(inspector.getByRole('button', { name: /^Copy citation/ }).first()).toBeVisible();
});

test('inbound email sender whitelist blocks and allows Resend capture from the browser', async ({
  browser,
}) => {
  const page = await newSignedInPage(browser, 'owner');
  const stamp = Date.now();
  const blockedText = `E2E inbound whitelist blocked note ${stamp}`;
  const allowedText = `E2E inbound whitelist allowed note ${stamp}`;
  const allowedSender = `allowed-${stamp}@example.test`;

  await resetInboundEmailWhitelist();
  try {
    await page.goto('/app/team?section=email');

    const whitelistForm = page.locator('form').filter({ hasText: 'Additional senders' });
    await expect(whitelistForm).toBeVisible();
    await whitelistForm.getByRole('checkbox', { name: 'Enable sender whitelist' }).check();
    await whitelistForm.getByLabel('Additional senders').fill(allowedSender);
    await whitelistForm.getByRole('button', { name: 'Add' }).click();
    await waitForPost(page, '/app/team', async () => {
      await whitelistForm.getByRole('button', { name: 'Save email settings' }).click();
    });
    await expect(page.getByText('Email settings updated', { exact: true })).toBeVisible();

    await expect(
      postInboundEmail(page, {
        fromEmail: `blocked-${stamp}@example.test`,
        messageId: `timeline-e2e-inbound-blocked-${stamp}`,
        subject: `E2E blocked sender ${stamp}`,
        text: blockedText,
      }),
    ).resolves.toEqual({ ok: true, inserted: 0 });
    await expect.poll(() => countRawEventsByText(blockedText)).toBe(0);

    await expect(
      postInboundEmail(page, {
        fromEmail: allowedSender.toUpperCase(),
        messageId: `timeline-e2e-inbound-allowed-${stamp}`,
        subject: `E2E allowed sender ${stamp}`,
        text: allowedText,
      }),
    ).resolves.toEqual({ ok: true, inserted: 1 });
    const rawEvent = await waitForInboundEmailRawEvent(allowedText);
    expect(rawEvent).toMatchObject({
      authorUserId: null,
      source: 'email',
      teamId: e2eTeam.id,
      visibility: 'team',
    });
    expect(rawEvent.metadata).toMatchObject({
      sender_unverified: true,
      subject: `E2E allowed sender ${stamp}`,
    });

    await page.goto('/app/timeline?mode=events');
    await expect(page.getByRole('button', { name: literalPattern(allowedText) })).toBeVisible();
    await expect(page.getByRole('button', { name: literalPattern(blockedText) })).toHaveCount(0);
  } finally {
    await resetInboundEmailWhitelist();
    await page.context().close();
  }
});

test('job recovery dashboard retries and dismisses failed work from the browser', async ({
  browser,
}) => {
  const page = await newSignedInPage(browser, 'owner');
  const seed = await seedJobRecoveryDashboardState(Date.now());
  const rawEventIds = [seed.retryEventId, seed.dismissEventId];
  try {
    await page.goto('/app/team/jobs');
    await expect(page.getByRole('heading', { name: 'Job recovery' })).toBeVisible();

    // With only embedding failures, the dashboard hides redundant kind filters.
    const retryRow = page
      .locator('li')
      .filter({ has: page.getByTitle(/E2E retry embedding failed/) });
    const dismissRow = page
      .locator('li')
      .filter({ has: page.getByTitle(/E2E dismiss embedding failed/) });
    await expect(retryRow).toBeVisible();
    await expect(dismissRow).toBeVisible();
    await expect(retryRow.getByText(/^Embedding · web event from/)).toBeVisible();

    await retryRow.getByRole('button', { name: /^Actions for / }).click();
    await Promise.all([
      page.waitForResponse((res) => res.url().includes('/retry') && res.ok()),
      page.getByRole('menuitem', { name: 'Retry' }).click(),
    ]);
    await expect(retryRow.getByText('Retry queued.')).toBeVisible();
    await expect
      .poll(() => rawEventMetadataHasKey(seed.retryEventId, 'embedding_failed_at'))
      .toBe(false);
    await expect
      .poll(() => rawEventMetadataHasKey(seed.retryEventId, 'embedding_error'))
      .toBe(false);

    await dismissRow.getByRole('button', { name: /^Actions for / }).click();
    await Promise.all([
      page.waitForResponse((res) => res.url().includes('/dismiss') && res.ok()),
      page.getByRole('menuitem', { name: 'Dismiss' }).click(),
    ]);
    await expect(dismissRow).toHaveCount(0);
    await expect.poll(() => jobRecoveryDismissalExists(seed.dismissEventId)).toBe(true);

    await page.reload();
    // With only embedding failures, the dashboard hides redundant kind filters.
    await expect(page.getByTitle(/E2E retry embedding failed/)).toHaveCount(0);
    await expect(page.getByTitle(/E2E dismiss embedding failed/)).toHaveCount(0);
  } finally {
    await removeQueuedEmbedJobsForRawEvents(rawEventIds);
    await cleanupJobRecoveryE2eSeed(rawEventIds);
    await page.context().close();
  }
});

test.describe
  .serial('saved meeting setup and finalized notes render in meetings and timeline', () => {
  let page: Page;

  const stamp = Date.now();
  const title = `${E2E_PREFIX} meeting customer launch ${stamp}`;
  const alias = `${E2E_PREFIX}-launch-${stamp}`;
  const summary = `Acme confirmed launch readiness and asked for the checklist today ${stamp}.`;
  const rawEventText = `${E2E_PREFIX} finalized meeting ${stamp}\n\nSummary: ${summary}\n\nDecision: keep onboarding scope unchanged and ship the checklist.`;

  test.beforeAll(async ({ browser }) => {
    await cleanupMeetingE2eSeed();
    page = await newSignedInPage(browser, 'owner');
  });
  test.afterAll(async () => {
    await cleanupMeetingE2eSeed();
    await page?.context().close();
  });
  test('owner saves recurring meeting details', async () => {
    await page.goto('/app/meetings?tab=saved');
    await expect(page.getByRole('heading', { name: 'Meetings', exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Save a meeting', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Save a meeting' });
    await dialog.getByLabel('Title').fill(title);
    await dialog.getByLabel('Meeting URL').fill('https://meet.google.com/e2e-meet-final');
    await dialog.getByLabel('Description').fill('Customer launch readiness sync');
    await dialog.getByLabel('Aliases').fill(alias);
    await dialog.getByRole('checkbox', { name: 'Add a recurring schedule' }).check();
    await dialog.getByLabel('Start times').fill('09:30');
    await dialog.getByRole('checkbox', { name: 'Auto-join scheduled occurrences' }).check();
    await dialog.getByRole('checkbox', { name: /I confirm this team has permission/ }).check();
    await dialog.getByRole('button', { name: 'Save meeting' }).click();
    await expect(dialog).toBeHidden();

    const clientErrors: string[] = [];
    const recordClientError = (error: Error) => clientErrors.push(error.message);
    page.on('pageerror', recordClientError);
    try {
      await page.reload();
      const savedMeeting = page
        .getByRole('list', { name: 'Saved meetings' })
        .getByRole('listitem')
        .filter({ hasText: title });
      await expect(savedMeeting.getByText('Auto-join', { exact: true })).toBeVisible();
      await savedMeeting
        .locator('summary')
        .filter({ hasText: /^Edit details$/ })
        .click();
      await expect(savedMeeting.getByLabel('Aliases')).toHaveValue(alias);
      await expect(savedMeeting.getByRole('combobox', { name: 'Timezone' })).toBeVisible();
      expect(clientErrors).toEqual([]);
    } finally {
      page.off('pageerror', recordClientError);
    }
  });
  test('saved recurring meeting appears in scheduled captures', async () => {
    await page.goto('/app/meetings');
    const scheduledCapture = page
      .getByRole('region', { name: 'Meeting captures' })
      .locator('[class~="group/collection-row"]')
      .filter({ hasText: title })
      .filter({ hasText: 'Scheduled' })
      .first();
    await expect(scheduledCapture).toBeVisible();
  });
  test('finalized capture exposes notes and timeline provenance', async () => {
    const savedMeetingId = await waitForSavedMeetingIdByTitle(title);
    const meetingId = await seedFinalizedMeetingCapture({
      rawEventText,
      savedMeetingId,
      summary,
      title,
    });

    const filters = new URLSearchParams({ status: 'completed', q: title });
    await page.goto(`/app/meetings?${filters.toString()}`);
    // The status filter keeps only completed captures; Completed rows carry no status label.
    const captureLink = page
      .getByRole('region', { name: 'Meeting captures' })
      .getByRole('link', { name: title, exact: true });
    await expect(captureLink).toHaveAttribute('href', `/app/meetings/${meetingId}`);
    await captureLink.click();
    await expect(page).toHaveURL(new RegExp(`/app/meetings/${meetingId}`));
    await expect(page.getByRole('heading', { name: title })).toBeVisible();
    await expect(page.getByText(summary)).toBeVisible();
    await expect(page.getByText('Ada Lovelace:')).toBeVisible();
    await expect(
      page.getByText('Acme confirmed the launch checklist needs to go out today.'),
    ).toBeVisible();
    await expect(page.getByText('Grace Hopper:')).toBeVisible();
    await expect(
      page.getByText('Decision: keep onboarding scope unchanged and ship the checklist.'),
    ).toBeVisible();

    await page.goto('/app/timeline?source=meeting');
    // Compact titles trim punctuation; opening the moment shows its full evidence.
    const momentTitle = new RegExp(`^${literalPattern(summary.slice(0, -1)).source}`);
    await page.locator('[data-moment-id]').getByRole('button', { name: momentTitle }).click();
    await expect(page.getByRole('link', { name: 'Open transcript', exact: true })).toHaveAttribute(
      'href',
      `/app/meetings/${meetingId}`,
    );
    await expect(page.getByText(summary).first()).toBeVisible();
  });
});

test.describe.serial('agentic core capture-to-approval journey creates durable task state', () => {
  let ownerPage: Page;
  let memberPage: Page;

  const stamp = Date.now();
  const commitment = `I'll send the agentic core proposal ${stamp} next Tuesday`;
  const expectedTask = commitment
    .replace(/^I'll\s+/i, '')
    .replace(/\s+next Tuesday$/i, '')
    .replace(/^./, (char) => char.toUpperCase());

  test.beforeAll(async ({ browser }) => {
    ownerPage = await newSignedInPage(browser, 'owner');
    memberPage = await newSignedInPage(browser, 'member');
  });
  test.afterAll(async () => {
    await ownerPage?.context().close();
    await memberPage?.context().close();
  });
  test('owner accepts captured proposals', async () => {
    await ownerPage.goto('/app');
    const capture = await openHomeCapture(ownerPage);
    await capture.getByPlaceholder('What happened?').fill(commitment);
    await waitForPost(ownerPage, '/app', () =>
      capture.getByRole('button', { name: 'Post' }).click(),
    );

    await processCapturedSuggestion(commitment);

    await ownerPage.goto('/app/approvals');
    const review = await openApprovalReview(ownerPage, expectedTask);
    await expect(review.getByText(commitment).filter({ visible: true }).first()).toBeVisible();
    await review.getByRole('button', { name: 'Accept', exact: true }).click();
    await expect(ownerPage.getByText('No proposals to review')).toBeVisible();
  });
  test('owner can read the accepted task', async () => {
    await ownerPage.goto('/app/tasks');
    await expect(ownerPage.getByText(expectedTask).first()).toBeVisible();
  });
  test('member can read the accepted task', async () => {
    await memberPage.goto('/app/tasks');
    await expect(memberPage.getByText(expectedTask).first()).toBeVisible();
  });
});

test('Telegram voice approval journey creates durable task state', async ({ browser }) => {
  const ownerPage = await newSignedInPage(browser, 'owner');
  const stamp = Date.now();
  const transcript = `I'll schedule the Telegram lead meeting ${stamp} next Monday`;
  const expectedTask = `Schedule the Telegram lead meeting ${stamp}`;

  await processTelegramVoiceSuggestion(transcript);

  await ownerPage.goto('/app/approvals');
  const review = await openApprovalReview(ownerPage, expectedTask);
  await expect(review.getByText(transcript).filter({ visible: true }).first()).toBeVisible();
  await waitForPost(ownerPage, '/app/approvals', () =>
    review.getByRole('button', { name: 'Accept', exact: true }).click(),
  );
  await expect(ownerPage.getByText('No proposals to review')).toBeVisible();

  await ownerPage.goto('/app/tasks');
  await expect(ownerPage.getByText(expectedTask).first()).toBeVisible();

  await ownerPage.context().close();
});

for (const view of ['failed', 'pending', 'work'] as const) {
  test(`approvals failed filter shows retryable browser state — ${view}`, async ({ browser }) => {
    const ownerPage = await newSignedInPage(browser, 'owner');
    const db = getDb();
    const sql = getDbClient();
    const stamp = Date.now();
    const taskTitle = `${E2E_PREFIX} retry failed approval ${stamp}`;
    const scope = withTeam(db, e2eTeam.id, e2eUsers.owner.id);
    const countsBefore = await scope.suggestions.getApprovalItemCounts();
    const bundle = await scope.suggestions.createOrMergeSuggestionBundle({
      source: 'background',
      title: `${E2E_PREFIX} failed approval bundle ${stamp}`,
      summary: 'A failed approval should stay reviewable from the failed filter.',
      reason: 'E2E failed approval state coverage.',
      confidence: 'medium',
      dedupeKey: `e2e-failed-approval-${stamp}`,
      visibility: 'team',
      items: [
        {
          operation: 'create',
          targetKind: 'task',
          title: taskTitle,
          dedupeKey: `e2e-failed-approval-${stamp}:item`,
          proposedPayload: { canonicalName: taskTitle },
        },
      ],
    });
    const itemId = bundle.items[0]?.id;
    if (!itemId) throw new Error('failed approval fixture did not create an item');
    await sql`
    UPDATE agent_suggestion_items
    SET status = 'failed',
        failure_reason = 'E2E approval retry failed',
        updated_at = NOW()
    WHERE id = ${itemId}
  `;

    try {
      if (view === 'failed') {
        await ownerPage.goto('/app/approvals?status=failed');
        await expect(
          ownerPage.getByRole('button', { name: `Preview ${taskTitle}`, exact: true }),
        ).toBeVisible();
        const review = await openApprovalReview(ownerPage, taskTitle);
        await expect(review.getByText('E2E approval retry failed')).toBeVisible();
        await expect(review.getByRole('button', { name: 'Accept', exact: true })).toBeVisible();
        await expect(review.getByRole('button', { name: 'Reject', exact: true })).toBeVisible();
        await expect(
          ownerPage.getByRole('link', { name: `pending ${countsBefore.pending}` }),
        ).toBeVisible();
        await expect(
          ownerPage.getByRole('link', { name: `Needs you ${countsBefore.failed + 1}` }),
        ).toBeVisible();
      }
      if (view === 'pending') {
        await ownerPage.goto('/app/approvals?status=pending');
        await expect(
          ownerPage.getByRole('button', { name: `Preview ${taskTitle}`, exact: true }),
        ).toHaveCount(0);
      }
      if (view === 'work') {
        await ownerPage.goto('/app/work');
        if (countsBefore.pending > 0) {
          await expect(
            ownerPage.getByRole('link', { name: `${countsBefore.pending} pending approvals` }),
          ).toBeVisible();
        } else {
          await expect(ownerPage.getByRole('link', { name: /\d+ pending approvals/ })).toHaveCount(
            0,
          );
        }
        await expect(ownerPage.getByText(taskTitle)).toHaveCount(0);
      }
    } finally {
      await sql`DELETE FROM agent_suggestions WHERE id = ${bundle.id}`;
      await ownerPage.context().close();
    }
  });
}

test('approvals page bulk accept applies all 200 matching proposals across pages', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const sql = getDbClient();
  const scope = withTeam(getDb(), e2eTeam.id, e2eUsers.owner.id);
  const project = await scope.objects.createObject({
    type: 'project',
    canonicalName: `Bulk approvals ${randomUUID()}`,
    actor: { kind: 'user', userId: e2eUsers.owner.id },
  });
  const repo = `fixture/${project.id}`;
  await sql`
    WITH bundles AS (
      INSERT INTO agent_suggestions (team_id, source, title, dedupe_key, visibility, confidence)
      SELECT ${e2eTeam.id}, 'background', ${repo}::text || '#' || n, ${repo}::text || '#' || n, 'team', 'high'
      FROM generate_series(1, 200) n
      RETURNING id, team_id, title, dedupe_key
    )
    INSERT INTO agent_suggestion_items (team_id, suggestion_id, operation, target_kind, title, dedupe_key, proposed_payload)
    SELECT team_id, id, 'create', 'task', title, dedupe_key,
      jsonb_build_object('canonicalName', title, 'status', 'done', 'parentObjectId', ${project.id}::text,
        'metadata', jsonb_build_object('integration_provider', 'github', 'integration_external_id', title))
    FROM bundles
  `;
  const page = await newSignedInPage(browser, 'owner');
  try {
    await page.goto(`/app/approvals?project=${project.id}`);
    await page.getByRole('button', { name: 'Select all matching' }).click();
    await expect(page.getByLabel('200 proposals selected')).toBeVisible();
    await clickBulkAccept(page);
    await expect
      .poll(
        async () => {
          const [row] = await sql`
        SELECT count(*)::int AS completed
        FROM agent_suggestion_items item
        JOIN entities task ON task.id = item.result_id AND task.team_id = item.team_id
        WHERE item.team_id = ${e2eTeam.id} AND item.proposed_payload->>'parentObjectId' = ${project.id}
          AND item.status = 'accepted' AND task.status = 'done'
      `;
          return row?.completed;
        },
        { timeout: 120_000 },
      )
      .toBe(200);
  } finally {
    await page.context().close();
  }
});

test('approvals page bulk accept leaves merge proposals for review', async ({ browser }) => {
  const ownerPage = await newSignedInPage(browser, 'owner');
  const db = getDb();
  const scope = withTeam(db, e2eTeam.id, e2eUsers.owner.id);
  const stamp = Date.now();
  const taskTitle = `${E2E_PREFIX} bulk accept task ${stamp}`;
  const calendarTitle = `${E2E_PREFIX} bulk accept calendar ${stamp}`;
  const first = await scope.objects.createObject({
    type: 'company',
    canonicalName: `${E2E_PREFIX} merge survivor ${stamp}`,
    actor: { kind: 'user', userId: e2eUsers.owner.id },
  });
  const second = await scope.objects.createObject({
    type: 'vendor',
    canonicalName: `${E2E_PREFIX} merge candidate ${stamp}`,
    actor: { kind: 'user', userId: e2eUsers.owner.id },
  });
  const actionBundle = await scope.suggestions.createOrMergeSuggestionBundle({
    source: 'background',
    title: `${E2E_PREFIX} bulk accept actions ${stamp}`,
    summary: 'Bulk accept should apply the first non-merge proposal.',
    reason: 'E2E mixed approval coverage.',
    confidence: 'medium',
    dedupeKey: `e2e-bulk-accept-action-one-${stamp}`,
    visibility: 'team',
    items: [
      {
        operation: 'create',
        targetKind: 'task',
        title: taskTitle,
        dedupeKey: `e2e-bulk-accept-action-one-${stamp}:task`,
        proposedPayload: { canonicalName: taskTitle },
      },
      {
        operation: 'create',
        targetKind: 'calendar_event',
        title: calendarTitle,
        dedupeKey: `e2e-bulk-accept-action-one-${stamp}:calendar`,
        proposedPayload: {
          title: calendarTitle,
          startAt: '2026-07-06T13:00:00.000Z',
          endAt: '2026-07-06T13:30:00.000Z',
          timezone: 'UTC',
        },
      },
    ],
  });
  const mergeBundle = await scope.suggestions.createOrMergeSuggestionBundle({
    source: 'background',
    title: `${E2E_PREFIX} bulk accept merge ${stamp}`,
    summary: 'Merge proposals need explicit preview review.',
    reason: 'E2E mixed approval coverage.',
    confidence: 'medium',
    dedupeKey: `e2e-bulk-accept-merge-${stamp}`,
    visibility: 'team',
    items: [
      {
        operation: 'merge',
        targetKind: 'object_merge',
        targetId: first.id,
        title: `${E2E_PREFIX} review merge ${stamp}`,
        dedupeKey: `e2e-bulk-accept-merge-${stamp}:item`,
        proposedPayload: {
          objectIds: [first.id, second.id],
          survivorId: first.id,
          reason: 'Names are close enough to require human review.',
        },
      },
    ],
  });
  const mergeItemId = mergeBundle.items[0]?.id;
  if (!mergeItemId) throw new Error('merge approval fixture did not create an item');

  const mergeTitle = `${E2E_PREFIX} review merge ${stamp}`;
  try {
    await ownerPage.goto('/app/approvals');
    await expect(ownerPage.getByText('1 merge proposal needs review')).toHaveCount(0);
    await expect(ownerPage.getByRole('button', { name: 'Accept 2 visible' })).toHaveCount(0);
    await expect(ownerPage.getByRole('button', { name: 'Accept all visible' })).toHaveCount(0);
    await expect(
      ownerPage.getByRole('button', { name: `Preview ${taskTitle}`, exact: true }),
    ).toBeVisible();
    await expect(
      ownerPage.getByRole('button', { name: `Preview ${calendarTitle}`, exact: true }),
    ).toBeVisible();
    const mergeReview = await openApprovalReview(ownerPage, mergeTitle);
    await expect(mergeReview.getByRole('link', { name: /Review merge/ })).toBeVisible();

    await ownerPage.getByRole('checkbox', { name: `Select ${taskTitle}` }).check();
    await ownerPage.getByRole('checkbox', { name: `Select ${calendarTitle}` }).check();
    await waitForPost(ownerPage, '/app/approvals', () => clickBulkAccept(ownerPage));

    await expect(
      ownerPage.getByRole('button', { name: `Preview ${taskTitle}`, exact: true }),
    ).toHaveCount(0);
    await expect(
      ownerPage.getByRole('button', { name: `Preview ${mergeTitle}`, exact: true }),
    ).toBeVisible();
    await openApprovalReview(ownerPage, mergeTitle);
    await expect(
      ownerPage.getByRole('region', { name: 'Review proposal' }).getByRole('link', {
        name: /Review merge/,
      }),
    ).toBeVisible();
    expect(await scope.objects.getMergedObjectTarget(second.id)).toBeNull();

    await expectTaskCreated(taskTitle);
  } finally {
    await scope.suggestions.rejectSuggestionItem(mergeItemId);
    await ownerPage.context().close();
  }
});

test('approvals page bulk accept recovers failed proposal rows', async ({ browser }) => {
  const ownerPage = await newSignedInPage(browser, 'owner');
  const scope = withTeam(getDb(), e2eTeam.id, e2eUsers.owner.id);
  const stamp = Date.now();
  const taskTitle = `${E2E_PREFIX} bulk failure task ${stamp}`;
  const calendarTitle = `${E2E_PREFIX} bulk failure calendar ${stamp}`;
  const bundle = await scope.suggestions.createOrMergeSuggestionBundle({
    source: 'background',
    title: `${E2E_PREFIX} bulk failure bundle ${stamp}`,
    summary: 'Bulk accept should keep invalid proposals reviewable after partial failure.',
    reason: 'E2E bulk failure recovery coverage.',
    confidence: 'medium',
    dedupeKey: `e2e-bulk-failure-${stamp}`,
    visibility: 'team',
    items: [
      {
        operation: 'create',
        targetKind: 'task',
        title: taskTitle,
        dedupeKey: `e2e-bulk-failure-${stamp}:task`,
        proposedPayload: { canonicalName: taskTitle },
      },
      {
        operation: 'create',
        targetKind: 'calendar_event',
        title: calendarTitle,
        dedupeKey: `e2e-bulk-failure-${stamp}:calendar`,
        proposedPayload: { title: calendarTitle },
      },
    ],
  });
  const calendarItemId = bundle.items.find((item) => item.title === calendarTitle)?.id;
  if (!calendarItemId) throw new Error('bulk failure fixture did not create a calendar item');

  try {
    await ownerPage.goto('/app/approvals?status=all');
    await ownerPage.getByRole('checkbox', { name: `Select ${taskTitle}` }).check();
    await ownerPage.getByRole('checkbox', { name: `Select ${calendarTitle}` }).check();
    await waitForPost(ownerPage, '/app/approvals', () => clickBulkAccept(ownerPage));

    await expect(
      ownerPage
        .getByRole('region', { name: 'Notifications alt+T' })
        .getByText('Accepted 1 · 1 needs you'),
    ).toBeVisible();
    await expect(
      ownerPage.getByRole('button', { name: `Preview ${calendarTitle}`, exact: true }),
    ).toBeVisible();

    await ownerPage.goto('/app/approvals?status=failed');
    await expect(
      ownerPage.getByRole('button', { name: `Preview ${calendarTitle}`, exact: true }),
    ).toBeVisible();
    await expect(
      ownerPage
        .getByRole('button', { name: `Preview ${calendarTitle}`, exact: true })
        .getByText(
          'Calendar proposal is missing a start or end time. Reject it or revise the source details before accepting.',
        ),
    ).toBeVisible();
    const failedReview = await openApprovalReview(ownerPage, calendarTitle);
    await expect(failedReview.getByRole('button', { name: 'Accept', exact: true })).toBeVisible();
    await expect(failedReview.getByRole('button', { name: 'Reject', exact: true })).toBeVisible();

    await expectTaskCreated(taskTitle);
  } finally {
    await scope.suggestions.rejectSuggestionItem(calendarItemId);
    await ownerPage.context().close();
  }
});

test.describe.serial('agentic core object update approval updates existing object', () => {
  let ownerPage: Page;
  let memberPage: Page;
  let objectId: string | undefined;

  const stamp = Date.now();
  const objectName = `E2E update target ${stamp}`;
  const sourceText = `The ${objectName} account moved to proposal and is now doing`;

  test.beforeAll(async ({ browser }) => {
    ownerPage = await newSignedInPage(browser, 'owner');
    memberPage = await newSignedInPage(browser, 'member');
  });
  test.afterAll(async () => {
    await ownerPage?.context().close();
    await memberPage?.context().close();
  });
  test('owner creates the existing target', async () => {
    await ownerPage.goto('/app/objects/new');
    await ownerPage.getByLabel('Type').selectOption('project');
    await ownerPage.getByLabel('Name').fill(objectName);
    await ownerPage.getByRole('button', { name: 'Create object' }).click();
    await expect(ownerPage).toHaveURL(/\/app\/objects\/[0-9a-f-]+/);
    objectId = new URL(ownerPage.url()).pathname.split('/').at(-1);
    if (!objectId) throw new Error('created object id missing from URL');
    await expect(ownerPage.getByRole('heading', { name: objectName })).toBeVisible();
    await expect(
      ownerPage.getByRole('button', { name: `Status for ${objectName}`, exact: true }),
    ).toHaveText('Open');
    await expect(ownerPage.getByLabel('Stage')).toHaveValue('');
  });
  test('owner accepts the captured object update', async () => {
    if (!objectId) throw new Error('created object id missing');
    await ownerPage.goto('/app');
    await postHomeCapture(ownerPage, sourceText);

    await processObjectUpdateSuggestion({
      text: sourceText,
      targetId: objectId,
      title: `Update ${objectName}`,
      proposedPayload: { status: 'active', stage: 'proposal' },
    });

    await ownerPage.goto('/app/approvals');
    const review = await openApprovalReview(ownerPage, `Update ${objectName}`);
    await expect(review.getByText(sourceText).filter({ visible: true }).first()).toBeVisible();
    await expect(review.getByText('Open → Active')).toBeVisible();
    await expect(review.getByText('None → Proposal')).toBeVisible();
    await waitForPost(ownerPage, '/app/approvals', () =>
      review.getByRole('button', { name: 'Accept', exact: true }).click(),
    );
    await expect(
      ownerPage.getByRole('button', { name: `Preview Update ${objectName}`, exact: true }),
    ).toHaveCount(0);
  });
  test('updated fields and history persist for owner and member', async () => {
    if (!objectId) throw new Error('created object id missing');
    await ownerPage.goto(`/app/objects/${objectId}`);
    await expect(ownerPage.getByRole('heading', { name: objectName })).toBeVisible();
    await expect(
      ownerPage.getByRole('button', { name: `Status for ${objectName}`, exact: true }),
    ).toHaveText('Active');
    await expect(
      ownerPage
        .getByRole('complementary', { name: 'Object properties' })
        .getByRole('textbox', { name: 'Stage' }),
    ).toHaveValue('proposal');
    await expect(ownerPage.getByText('The Timeline Bot updated status')).toBeVisible();
    await expect(ownerPage.getByText('The Timeline Bot updated stage')).toBeVisible();
    await expect(await countObjectsByName(objectName)).toBe(1);

    await memberPage.goto(`/app/objects/${objectId}`);
    await expect(memberPage.getByRole('heading', { name: objectName })).toBeVisible();
    await expect(
      memberPage.getByRole('button', { name: `Status for ${objectName}`, exact: true }),
    ).toHaveText('Active');
    await expect(
      memberPage
        .getByRole('complementary', { name: 'Object properties' })
        .getByRole('textbox', { name: 'Stage' }),
    ).toHaveValue('proposal');
  });
});

test.describe.serial('Home Ask creates a persisted chat session', () => {
  let ownerPage: Page;
  let sessionId: string | undefined;

  const question = `What is blocked in E2E Home Ask ${Date.now()}?`;

  test.beforeAll(async ({ browser }) => {
    ownerPage = await newSignedInPage(browser, 'owner');
  });
  test.afterAll(async () => {
    await ownerPage?.context().close();
  });
  test('Home prompt creates the chat session', async () => {
    await ownerPage.goto('/app');
    const chatResponse = ownerPage.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/chat' && response.request().method() === 'POST',
      { timeout: 10_000 },
    );
    await ownerPage.getByPlaceholder('Ask the timeline…').fill(question);
    await ownerPage.getByRole('button', { name: 'Send', exact: true }).click();

    const response = await chatResponse;
    sessionId = response.headers()['x-tl-session-id'];
    expect(sessionId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    await expect(ownerPage).toHaveURL(new RegExp(`/app/chat\\?session=${sessionId}`));
    await expect(ownerPage.getByText(question, { exact: true })).toBeVisible();
    // The turn is saved when the answer finishes; a reload mid-stream drops it.
    await response.finished();
  });
  test('reloading preserves the session and prompt', async () => {
    await ownerPage.reload();
    await expect(ownerPage).toHaveURL(new RegExp(`/app/chat\\?session=${sessionId}`));
    await expect(ownerPage.getByText(question, { exact: true })).toBeVisible();
  });
});

test('chat answers timeline questions with citations and reloadable tool history', async ({
  browser,
}) => {
  const ownerPage = await newSignedInPage(browser, 'owner');
  const stamp = Date.now();
  const chatFact = `E2E chat team fact ${stamp}`;

  await ownerPage.goto('/app');
  await postHomeCapture(ownerPage, chatFact);
  const rawEventId = await waitForRawEventIdByText(chatFact);

  await ownerPage.goto('/app/chat');
  const question = `What does the timeline say about ${chatFact}?`;
  const composer = ownerPage.getByPlaceholder('Ask the timeline…');
  const send = ownerPage.getByRole('button', { name: 'Send', exact: true });
  // The server-rendered composer can appear before it handles input events.
  await expect(async () => {
    await composer.fill('');
    await composer.fill(question);
    await expect(send).toBeEnabled({ timeout: 750 });
  }).toPass({ timeout: 15_000 });
  await send.click();
  await expect(
    ownerPage.getByText(`Searched timeline for "${question}" — 1 result`).first(),
  ).toBeVisible();
  await expect(ownerPage.getByText(chatFact).last()).toBeVisible();
  await expect(ownerPage.getByRole('button', { name: citationButtonPattern() })).toBeVisible();

  await expect(ownerPage).toHaveURL(/\/app\/chat\?session=/);
  const sessionUrl = ownerPage.url();
  await ownerPage.reload();
  await expect(ownerPage).toHaveURL(sessionUrl);
  await expect(ownerPage.getByText(question).first()).toBeVisible();
  await expect(
    ownerPage.getByText(`Searched timeline for "${question}" — 1 result`).first(),
  ).toBeVisible();
  await expect(ownerPage.getByText(chatFact).last()).toBeVisible();
  await expect(ownerPage.getByRole('button', { name: citationButtonPattern() })).toBeVisible();

  await ownerPage.getByPlaceholder('Ask the timeline…').fill('degraded chat check');
  await ownerPage.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(
    ownerPage.getByText("I couldn't verify that from the accessible timeline."),
  ).toBeVisible();
  await expect(ownerPage.getByRole('button', { name: citationButtonPattern() })).toHaveCount(1);

  await ownerPage.context().close();
});

test('chat respects private and specific-user timeline visibility', async ({ browser }) => {
  const ownerPage = await newSignedInPage(browser, 'owner');
  const memberPage = await newSignedInPage(browser, 'member');

  await memberPage.goto('/app/chat');
  const privateQuestion = `What does the timeline say about ${e2eSeedEvents.privateForOwner}?`;
  await memberPage.getByPlaceholder('Ask the timeline…').fill(privateQuestion);
  await memberPage.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(
    memberPage.getByText("I couldn't verify that from the accessible timeline."),
  ).toBeVisible();
  await expect(memberPage.getByRole('button', { name: citationButtonPattern() })).toHaveCount(0);

  const specificQuestion = `What does the timeline say about ${e2eSeedEvents.specificForMember}?`;
  await memberPage.getByPlaceholder('Ask the timeline…').fill(specificQuestion);
  await memberPage.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(memberPage.getByText(e2eSeedEvents.specificForMember).last()).toBeVisible();
  await expect(memberPage.getByRole('button', { name: citationButtonPattern() })).toBeVisible();

  await ownerPage.goto('/app/chat');
  await ownerPage.getByPlaceholder('Ask the timeline…').fill(specificQuestion);
  await ownerPage.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(
    ownerPage.getByText("I couldn't verify that from the accessible timeline."),
  ).toBeVisible();
  await expect(ownerPage.getByRole('button', { name: citationButtonPattern() })).toHaveCount(0);

  await ownerPage.context().close();
  await memberPage.context().close();
});

test.describe.serial('chat answers from accepted durable task calendar and object state', () => {
  let ownerPage: Page;
  let memberPage: Page;

  const stamp = Date.now();
  const commitment = `I'll prepare the durable state review ${stamp} next Tuesday`;
  const expectedTask = `Prepare the durable state review ${stamp}`;
  const objectName = `E2E durable object ${stamp}`;
  const sourceText = `The ${objectName} workspace object is now in review`;
  const question = `What durable task, calendar, and object state exists for ${stamp}?`;
  const dueAt = new Date(stamp + 7 * 24 * 60 * 60 * 1000);

  test.beforeAll(async ({ browser }) => {
    ownerPage = await newSignedInPage(browser, 'owner');
    memberPage = await newSignedInPage(browser, 'member');
  });
  test.afterAll(async () => {
    await ownerPage?.context().close();
    await memberPage?.context().close();
  });
  test('owner accepts the captured task and calendar proposals', async () => {
    await ownerPage.goto('/app');
    const capture = await openHomeCapture(ownerPage);
    await capture.getByPlaceholder('What happened?').fill(commitment);
    await waitForPost(ownerPage, '/app', () =>
      capture.getByRole('button', { name: 'Post' }).click(),
    );
    // The due date gives this spec its own calendar mirror to cite.
    await processCapturedSuggestion(commitment, { dueAt: dueAt.toISOString() });
    await ownerPage.goto('/app/approvals');
    await waitForPost(ownerPage, '/app/approvals', () =>
      acceptApprovalReview(ownerPage, expectedTask),
    );
    await expect(
      ownerPage.getByRole('button', { name: `Preview ${expectedTask}`, exact: true }),
    ).toHaveCount(0);
    await expectTaskCreated(expectedTask);
  });
  test('owner accepts the captured object-state proposal', async () => {
    await ownerPage.goto('/app/objects/new');
    await ownerPage.getByLabel('Type').selectOption('project');
    await ownerPage.getByLabel('Name').fill(objectName);
    await ownerPage.getByRole('button', { name: 'Create object' }).click();
    await expect(ownerPage).toHaveURL(/\/app\/objects\/[0-9a-f-]+/);
    const objectId = new URL(ownerPage.url()).pathname.split('/').at(-1);
    if (!objectId) throw new Error('created object id missing from URL');

    await ownerPage.goto('/app');
    const secondCapture = await openHomeCapture(ownerPage);
    await secondCapture.getByPlaceholder('What happened?').fill(sourceText);
    await waitForPost(ownerPage, '/app', () =>
      secondCapture.getByRole('button', { name: 'Post' }).click(),
    );
    await processObjectUpdateSuggestion({
      text: sourceText,
      targetId: objectId,
      title: `Move ${objectName} to review`,
      proposedPayload: { stage: 'review' },
    });
    await ownerPage.goto('/app/approvals');
    await acceptApprovalReview(ownerPage, `Move ${objectName} to review`);
    await expect(
      ownerPage.getByRole('button', {
        name: `Preview Move ${objectName} to review`,
        exact: true,
      }),
    ).toHaveCount(0);
  });
  test('owner answer cites durable state and survives reload', async () => {
    await ownerPage.goto('/app/chat');

    await ownerPage.getByPlaceholder('Ask the timeline…').fill(question);
    await ownerPage.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(ownerPage.getByText(/^Listed workspace state — \d+ results?$/)).toBeVisible();
    await expect(ownerPage.getByText(expectedTask).last()).toBeVisible();
    await expect(ownerPage.getByText(objectName).last()).toBeVisible();
    await expect(ownerPage.getByText('Calendar:').last()).toBeVisible();
    await expect(
      ownerPage.getByRole('button', { name: citationButtonPattern() }).first(),
    ).toBeVisible();

    await expect(ownerPage).toHaveURL(/\/app\/chat\?session=/);
    const sessionUrl = ownerPage.url();
    await ownerPage.reload();
    await expect(ownerPage).toHaveURL(sessionUrl);
    await expect(ownerPage.getByText(question).first()).toBeVisible();
    await expect(ownerPage.getByText(/^Listed workspace state — \d+ results?$/)).toBeVisible();
    await expect(ownerPage.getByText(expectedTask).last()).toBeVisible();
    await expect(ownerPage.getByText(objectName).last()).toBeVisible();
  });
  test('member answer includes the accepted shared state', async () => {
    await memberPage.goto('/app/chat');
    await memberPage.getByPlaceholder('Ask the timeline…').fill(question);
    await memberPage.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(memberPage.getByText(/^Listed workspace state — \d+ results?$/)).toBeVisible();
    await expect(memberPage.getByText(expectedTask).last()).toBeVisible();
    await expect(memberPage.getByText(objectName).last()).toBeVisible();
  });
});

test('global search renders semantic document and timeline results with filters', async ({
  browser,
}) => {
  const ownerPage = await newSignedInPage(browser, 'owner');
  const documentResult = {
    id: 'document:launch-plan:chunk-1',
    kind: 'document_chunk',
    title: 'Customer launch plan',
    snippet: 'Semantic match: rollout checklist, support owner, and renewal handoff.',
    href: '/app/documents/document-1?chunk=chunk-1',
    score: 0.96,
    scoreParts: { semantic: 0.96, intent: 0.65 },
    metadata: {
      source: 'integration',
      documentId: 'document-1',
      chunkId: 'chunk-1',
    },
  };
  const timelineResult = {
    id: 'event:launch-handoff',
    kind: 'timeline_event',
    title: 'Integration launch handoff',
    snippet: 'Semantic match from a provider event about the same customer launch.',
    href: '/app/timeline?event=launch-handoff',
    score: 0.88,
    scoreParts: { semantic: 0.88 },
    metadata: { source: 'integration' },
  };
  const requests: Array<{
    query?: string;
    kinds?: string[];
    source?: string[];
    mode?: string;
  }> = [];

  await ownerPage.route('**/api/search/global', async (route) => {
    const body = route.request().postDataJSON() as {
      query?: string;
      kinds?: string[];
      source?: string[];
      mode?: string;
    };
    requests.push(body);
    const results = body.kinds?.includes('document_chunk')
      ? [documentResult]
      : [documentResult, timelineResult];
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        query: body.query ?? '',
        mode: body.mode ?? 'full',
        warnings: [],
        results,
      }),
    });
  });

  await ownerPage.goto('/app/search?q=customer+handoff&source=integration');
  await expect(
    ownerPage.getByRole('heading', { name: 'Search', level: 1, exact: true }),
  ).toBeVisible();
  await expect(ownerPage.getByText('Customer launch plan')).toBeVisible();
  await expect(
    ownerPage
      .getByText('Semantic match: rollout checklist, support owner, and renewal handoff.', {
        exact: true,
      })
      .filter({ visible: true }),
  ).toBeVisible();
  const documentSearchResult = ownerPage.getByRole('link', { name: /Customer launch plan/ });
  const timelineSearchResult = ownerPage.getByRole('link', {
    name: /Integration launch handoff/,
  });
  await expect(
    ownerPage
      .locator('[class~="group/collection-row"]')
      .filter({ has: documentSearchResult })
      .getByText('Document', { exact: true }),
  ).toBeVisible();
  await expect(ownerPage.getByText('Integration launch handoff')).toBeVisible();
  await expect(
    ownerPage
      .locator('[class~="group/collection-row"]')
      .filter({ has: timelineSearchResult })
      .getByText('Timeline', { exact: true }),
  ).toBeVisible();
  await expect(documentSearchResult).toHaveAttribute(
    'href',
    '/app/documents/document-1?chunk=chunk-1',
  );

  await expect
    .poll(() => requests.at(-1))
    .toMatchObject({
      query: 'customer handoff',
      mode: 'full',
      source: ['integration'],
    });

  await ownerPage.getByRole('button', { name: /^Filters(?: \d+)?$/ }).click();
  await ownerPage.getByRole('button', { name: 'Result types' }).click();
  await ownerPage.getByRole('menuitemcheckbox', { name: 'Documents' }).click();

  await expect
    .poll(() => requests.at(-1))
    .toMatchObject({
      query: 'customer handoff',
      mode: 'full',
      kinds: ['document_chunk'],
      source: ['integration'],
    });
  await expect(ownerPage.getByText('Customer launch plan')).toBeVisible();
  await expect(ownerPage.getByText('Integration launch handoff')).toHaveCount(0);

  await ownerPage.context().close();
});

test.describe.serial('team admin invite, role, and removal journeys enforce permissions', () => {
  let ownerPage: Page;
  let adminPage: Page;
  let memberPage: Page;
  let inviteePage: Page;

  test.beforeAll(async ({ browser }) => {
    // Membership journeys need room beyond the three seeded Free-plan seats.
    await getDbClient()`
      INSERT INTO team_billing_accounts (team_id, plan_id, billing_state, arrangement, comp_reason)
      VALUES (${e2eTeam.id}, 'team', 'team_active', 'comped', 'E2E membership fixture')
      ON CONFLICT (team_id) DO UPDATE SET
        plan_id = 'team', billing_state = 'team_active', arrangement = 'comped', comp_reason = 'E2E membership fixture'
    `;
    ownerPage = await newSignedInPage(browser, 'owner');
    adminPage = await newSignedInPage(browser, 'admin');
    memberPage = await newSignedInPage(browser, 'member');
    inviteePage = await browser.newPage();
  });
  test.afterAll(async () => {
    await ownerPage?.context().close();
    await adminPage?.context().close();
    await memberPage?.context().close();
    await inviteePage?.context().close();
    await getDbClient()`UPDATE team_billing_accounts SET plan_id = 'free', billing_state = 'free', arrangement = 'standard', comp_reason = NULL WHERE team_id = ${e2eTeam.id}`;
  });
  test('owner can access team settings sections', async () => {
    await ownerPage.goto('/app/team?section=general');
    await expect(ownerPage.getByText('Team identity', { exact: true })).toBeVisible();
    await ownerPage.goto('/app/team?section=exports');
    await expect(ownerPage.getByText('Team export', { exact: true })).toBeVisible();
    await ownerPage.goto('/app/team?section=visibility');
    await expect(ownerPage.getByText('Visibility defaults', { exact: true })).toBeVisible();
  });
  test('members cannot access administrative controls', async () => {
    await ownerPage.goto('/app/team?section=members');
    await expect(ownerPage.getByRole('heading', { name: 'Members', exact: true })).toBeVisible();
    await expect(ownerPage.getByText('Invite a teammate', { exact: true })).toBeVisible();
    await expect(ownerPage.getByText('Pending invites', { exact: true })).toBeVisible();

    await memberPage.goto('/app/team?section=members');
    await expect(memberPage.getByRole('heading', { name: 'Members', exact: true })).toBeVisible();
    await expect(memberPage.getByText('Team identity', { exact: true })).toHaveCount(0);
    await expect(memberPage.getByText('Team export', { exact: true })).toHaveCount(0);
    await expect(memberPage.getByText('Visibility defaults', { exact: true })).toHaveCount(0);
    await expect(memberPage.getByText('Invite a teammate', { exact: true })).toHaveCount(0);
  });
  test('admins can invite members but cannot grant admin roles', async () => {
    await adminPage.goto('/app/team?section=members');
    await expect(adminPage.getByText('Invite a teammate', { exact: true })).toBeVisible();
    await expect(adminPage.getByLabel('Role', { exact: true })).toBeVisible();
    await expect(
      adminPage.getByLabel('Role', { exact: true }).locator('option[value="admin"]'),
    ).toHaveCount(0);
  });
  test('owner can resend and revoke an invite', async () => {
    await ownerPage.bringToFront();
    await ownerPage.goto('/app/team?section=members');
    await createMemberInvite(ownerPage, e2eUsers.pendingInvitee.email);
    await expect(
      ownerPage.getByText(e2eUsers.pendingInvitee.email).filter({ visible: true }).first(),
    ).toBeVisible();
    await waitForPost(ownerPage, '/app/team', () =>
      teamMemberRow(ownerPage, e2eUsers.pendingInvitee.email)
        .getByRole('button', { name: 'Resend invite' })
        .click(),
    );
    await expect(
      teamMemberRow(ownerPage, e2eUsers.pendingInvitee.email).getByRole('button', {
        name: 'Revoke invite',
      }),
    ).toBeVisible();
    await teamMemberRow(ownerPage, e2eUsers.pendingInvitee.email)
      .getByRole('button', { name: 'Revoke invite' })
      .click();
    await waitForPost(ownerPage, '/app/team', () =>
      ownerPage
        .getByRole('dialog')
        .getByRole('button', { name: 'Revoke invite', exact: true })
        .click(),
    );
    await expect(
      teamMemberRow(ownerPage, e2eUsers.pendingInvitee.email).getByRole('button', {
        name: 'Revoke invite',
      }),
    ).toHaveCount(0);
    await expect(ownerPage.getByText(e2eUsers.pendingInvitee.email)).toHaveCount(0);
  });
  test('invitee can sign in and accept membership', async () => {
    const inviteUrl = await createMemberInvite(ownerPage, e2eUsers.invitee.email);
    await inviteePage.goto(invitePath(inviteUrl));
    await expect(inviteePage.getByText('Accept invite', { exact: true })).toBeVisible();
    await inviteePage.getByRole('link', { name: 'Sign in' }).click();
    await signInFromCurrentPage(inviteePage, e2eUsers.invitee.email, /\/accept-invite\/[^/]+$/);
    await expect(
      inviteePage.getByRole('heading', { name: `Join ${e2eTeam.name}?`, exact: true }),
    ).toBeVisible();
    await inviteePage.getByRole('button', { name: 'Join team' }).click();
    await expect(inviteePage).toHaveURL(/\/app\/timeline/);
    await expect(inviteePage.getByText(`team · ${e2eTeam.name}`)).toBeVisible();
  });
  test('owner can promote a member and admins cannot remove them', async () => {
    await ownerPage.goto('/app/team?section=members');
    await expect(teamMemberRow(ownerPage, e2eUsers.invitee.email)).toBeVisible();
    await waitForPost(ownerPage, '/app/team', async () => {
      await ownerPage.getByLabel(`Role for ${e2eUsers.invitee.name}`).selectOption('admin');
    });
    await expect(ownerPage.getByLabel(`Role for ${e2eUsers.invitee.name}`)).toHaveValue('admin');
    await ownerPage.reload();
    await expect(ownerPage.getByLabel(`Role for ${e2eUsers.invitee.name}`)).toHaveValue('admin');

    await adminPage.reload();
    await expect(
      teamMemberRow(adminPage, e2eUsers.invitee.email).getByRole('button', {
        name: 'Remove member',
      }),
    ).toHaveCount(0);
  });
  test('owner removal revokes team access', async () => {
    await teamMemberRow(ownerPage, e2eUsers.invitee.email)
      .getByRole('button', { name: 'Remove member' })
      .click();
    await waitForPost(ownerPage, '/app/team', () =>
      ownerPage
        .getByRole('dialog')
        .getByRole('button', { name: 'Remove member', exact: true })
        .click(),
    );
    await expect(
      teamMemberRow(ownerPage, e2eUsers.invitee.email).getByRole('button', {
        name: 'Remove member',
      }),
    ).toHaveCount(0);
    await expect(ownerPage.getByText('Removed members', { exact: true })).toBeVisible();
    await expect(
      ownerPage.getByText(e2eUsers.invitee.email).filter({ visible: true }).first(),
    ).toBeVisible();

    await inviteePage.goto('/app');
    // Removed members have zero memberships — app shell routes them to Welcome
    // so they can name a new owned workspace (invite-only never left them one).
    await expect(inviteePage).toHaveURL(/\/onboarding/);
    await expect(inviteePage.getByRole('heading', { name: 'Name your team' })).toBeVisible();
    await expect(inviteePage.getByText(e2eTeam.name)).toHaveCount(0);
  });
});

test('signed-in support form submits with team context', async ({ browser }) => {
  const ownerPage = await newSignedInPage(browser, 'owner');
  const stamp = Date.now();
  const message = `E2E signed-in support request ${stamp} needs help with team export evidence.`;

  await ownerPage.goto('/help/support?surface=team&error=e2e-reference');
  await expect(
    ownerPage.getByRole('heading', {
      name: 'Choose the right support channel.',
    }),
  ).toBeVisible();
  await expect(ownerPage.getByLabel('Name')).toHaveValue(e2eUsers.owner.name);
  await expect(ownerPage.getByLabel('Email')).toHaveValue(e2eUsers.owner.email);
  await ownerPage.getByLabel('Request type').selectOption('technical_support');
  await ownerPage.getByLabel('Message').fill(message);

  await waitForPost(ownerPage, '/help/support', () =>
    ownerPage.getByRole('button', { name: 'Send request' }).click(),
  );
  await expect(ownerPage.getByText('Request received')).toBeVisible();

  const request = await waitForSupportRequestByMessage(message);
  expect(request).toMatchObject({
    currentPage: '/app/team',
    email: e2eUsers.owner.email,
    name: e2eUsers.owner.name,
    requestType: 'technical_support',
    teamId: e2eTeam.id,
    userId: e2eUsers.owner.id,
  });
  expect(request.context).toMatchObject({
    errorReference: 'e2e-reference',
    surface: 'team',
    teamRole: 'owner',
    userAgent: expect.any(String),
  });
  expect(request.context).not.toHaveProperty('teamName');
  expect(request.context).not.toHaveProperty('userEmail');
  expect(request.context).not.toHaveProperty('userName');

  await ownerPage.context().close();
});

test('team export can be queued and ready archives redirect to signed downloads', async ({
  browser,
}) => {
  const ownerPage = await newSignedInPage(browser, 'owner');
  const readyExportId = randomUUID();
  const objectKey = `e2e/${readyExportId}/team-export.zip`;

  await ownerPage.goto('/app/team?section=exports');
  await expect(ownerPage.getByText('Team export', { exact: true })).toBeVisible();
  await waitForPost(ownerPage, '/app/team', () =>
    ownerPage.getByRole('button', { name: 'Start export' }).click(),
  );
  const createdExport = await waitForLatestTeamExport({
    requestedByUserId: e2eUsers.owner.id,
    teamId: e2eTeam.id,
  });
  expect(['queued', 'failed']).toContain(createdExport.status);
  if (createdExport.status === 'queued') {
    await ownerPage.reload();
    await expect(
      ownerPage.getByRole('listitem').filter({ hasText: 'Queued' }).first(),
    ).toBeVisible();
  } else {
    await expect(ownerPage.getByText('Export was created but could not be queued')).toBeVisible();
    expect(createdExport.error).toBeTruthy();
  }

  await seedReadyTeamExport({
    exportId: readyExportId,
    objectKey,
    requestedByUserId: e2eUsers.owner.id,
    teamId: e2eTeam.id,
  });
  await ownerPage.reload();
  const readyRow = ownerPage.getByRole('listitem').filter({
    has: ownerPage.locator(`input[value="${readyExportId}"]`),
  });
  await expect(readyRow.getByText('Ready', { exact: true })).toBeVisible();
  const signedDownload = ownerPage.waitForURL(/X-Amz-Signature|X-Amz-Credential/);
  await readyRow.getByRole('button', { name: 'Download' }).click();
  await signedDownload;
  expect(ownerPage.url()).toContain('/timeline-exports/');
  expect(ownerPage.url()).toContain(objectKey);

  const sql = getDbClient();
  const auditRows = await sql<{ action: string }[]>`
    SELECT action
    FROM audit_log
    WHERE target_id = ${readyExportId}
      AND action = 'team.export_download'
    LIMIT 1
  `;
  expect(auditRows).toHaveLength(1);

  await ownerPage.context().close();
});

test('owner can create an object, update it, add a note, and archive it', async ({ browser }) => {
  const page = await newSignedInPage(browser, 'owner');
  const objectName = `E2E object ${Date.now()}`;
  const note = `E2E object note ${Date.now()}`;

  await page.goto('/app/objects/new');
  await page.getByLabel('Name').fill(objectName);
  await page.getByRole('button', { name: 'Create object' }).click();
  await expect(page).toHaveURL(/\/app\/objects\/[0-9a-f-]+/);
  await expect(page.getByRole('heading', { name: objectName })).toBeVisible();

  const stage = page.getByRole('textbox', { name: 'Stage', exact: true });
  await stage.fill('discovery');
  const stageSaved = page.waitForResponse(
    (response) =>
      response.url() === page.url() &&
      response.request().method() === 'POST' &&
      response.request().postData()?.includes('discovery') &&
      response.ok(),
  );
  await stage.blur();
  expect(await (await stageSaved).finished()).toBeNull();
  await page.reload();
  await expect(stage).toHaveValue('discovery');
  await page.getByText('Change history', { exact: true }).click();
  await expect(
    page
      .getByRole('region', { name: 'Recent changes', exact: true })
      .getByRole('listitem')
      .filter({ hasText: 'stage' })
      .filter({ hasText: 'discovery' }),
  ).toBeVisible();

  await page.getByRole('textbox', { name: 'New comment' }).fill(note);
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  await expect(page.getByText(note).first()).toBeVisible();

  await page.getByRole('button', { name: 'Archive object' }).click();
  await expect(page.getByRole('button', { name: 'Archived' })).toBeVisible();
  await page.context().close();
});

test('owner can create a board and see matching objects on the board', async ({ browser }) => {
  const page = await newSignedInPage(browser, 'owner');
  const objectName = `E2E board object ${Date.now()}`;
  const boardName = `E2E board ${Date.now()}`;

  await page.goto('/app/objects/new');
  await page.getByLabel('Name').fill(objectName);
  await page.getByRole('button', { name: 'Create object' }).click();
  await expect(page.getByRole('heading', { name: objectName })).toBeVisible();

  await page.goto('/app/boards');
  await page.getByRole('button', { name: 'Create board' }).click();
  const boardDialog = page.getByRole('dialog', { name: 'New board' });
  await expect(boardDialog).toBeVisible();
  await boardDialog.getByText('Task preset', { exact: true }).click();
  await expect(boardDialog.getByRole('radio', { name: /Task preset/ })).toBeChecked();
  await boardDialog.getByRole('textbox', { name: 'Name', exact: true }).fill(boardName);
  await waitForPost(page, '/app/boards', () =>
    boardDialog.getByRole('button', { name: 'Create board' }).click(),
  );
  await expect(page).toHaveURL(/\/app\/boards\/[0-9a-f-]+/, { timeout: 30_000 });
  await expect(page.getByText(boardName).first()).toBeVisible();
  await page.getByRole('button', { name: 'Add item', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search existing objects' }).fill(objectName);
  await page.getByRole('button', { name: new RegExp(objectName) }).click();
  await waitForPost(page, '/app/boards', () =>
    page.getByRole('button', { name: 'Add to board' }).click(),
  );
  await expect(page.getByRole('link', { name: objectName })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.context().close();
});

test.describe
  .serial('owner can link and unlink related objects from the object detail page', () => {
  let page: Page;
  let primaryId: string;
  let secondaryId: string;
  const stamp = Date.now();
  const primaryName = `E2E relationship primary ${stamp}`;
  const secondaryName = `E2E relationship secondary ${stamp}`;
  test.beforeAll(async ({ browser }) => {
    page = await newSignedInPage(browser, 'owner');
    primaryId = await createObjectFromUi(page, primaryName);
    secondaryId = await createObjectFromUi(page, secondaryName);
  });
  test.afterAll(async () => {
    await page?.context().close();
  });
  test('owner links the objects from the primary detail', async () => {
    await page.goto(`/app/objects/${primaryId}`);
    await expect(page.getByRole('heading', { name: primaryName })).toBeVisible();
    await expect(
      page.getByRole('region', { name: 'Related', exact: true }).getByRole('link'),
    ).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: 'Link to object' })).toBeVisible();

    const searchResponse = page.waitForResponse((res) => {
      const url = new URL(res.url());
      return (
        url.pathname === '/api/objects/search' &&
        url.searchParams.get('q') === secondaryName &&
        res.request().method() === 'GET'
      );
    });
    await page.getByPlaceholder('Search objects').fill(secondaryName);
    await searchResponse;
    await page.getByRole('button', { name: literalPattern(secondaryName) }).click();
    await expect(page.getByText(`Selected ${secondaryName} · Task`)).toBeVisible();

    await waitForPost(
      page,
      `/app/objects/${primaryId}`,
      () => page.getByRole('button', { name: 'Link' }).click(),
      (response) => response.request().postData()?.includes(secondaryId) ?? false,
    );
    // The link is optimistic; wait for the committed action before navigating.
    await expect(page.getByText('Relationship added', { exact: true })).toBeVisible();
    const related = page.getByRole('region', { name: 'Related', exact: true });
    await expect(related.getByRole('link', { name: secondaryName, exact: true })).toBeVisible();
    await expect(related.getByText('Related · Task', { exact: true })).toBeVisible();
    await expect(related.getByRole('button', { name: 'Unlink', exact: true })).toBeEnabled();
  });
  test('the reciprocal link appears and owner can unlink it', async () => {
    const related = page.getByRole('region', { name: 'Related', exact: true });
    await related.getByRole('link', { name: secondaryName, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/app/objects/${secondaryId}$`));
    await expect(page.getByRole('heading', { name: secondaryName })).toBeVisible();
    const reciprocal = related.getByRole('link', { name: primaryName, exact: true });
    await expect(reciprocal).toBeVisible();
    await expect(related.getByText('Related · Task', { exact: true })).toBeVisible();

    await reciprocal.click();
    await expect(page).toHaveURL(new RegExp(`/app/objects/${primaryId}$`));
    await waitForPost(
      page,
      `/app/objects/${primaryId}`,
      () =>
        page
          .locator('li')
          .filter({ hasText: secondaryName })
          .getByRole('button', { name: 'Unlink' })
          .click(),
      (response) => response.request().postData()?.includes(secondaryId) ?? false,
    );
    await expect(page.getByText('Relationship removed', { exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: secondaryName })).toHaveCount(0);
    await expect(
      page.getByRole('region', { name: 'Related', exact: true }).getByRole('link'),
    ).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: 'Link to object' })).toBeVisible();
  });
  test('unlinking removes the reciprocal relationship', async () => {
    await page.goto(`/app/objects/${secondaryId}`);
    await expect(page.getByRole('link', { name: primaryName })).toHaveCount(0);
    await expect(
      page.getByRole('region', { name: 'Related', exact: true }).getByRole('link'),
    ).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: 'Link to object' })).toBeVisible();
    await page.waitForLoadState('networkidle');
  });
});

test.describe
  .serial('calendar events can be created, edited, deleted, and visibility-scoped', () => {
  let ownerPage: Page;
  let memberPage: Page;

  const stamp = Date.now();
  const teamTitle = `E2E calendar team ${stamp}`;
  const editedTitle = `E2E calendar edited ${stamp}`;
  const privateTitle = `E2E calendar private ${stamp}`;
  const scopedTimedTitle = `E2E calendar scoped timed ${stamp}`;
  const recurrenceDay = (daysFromNow: number) =>
    new Date(stamp + daysFromNow * 86_400_000).toISOString().slice(0, 10);
  const seriesStartDay = recurrenceDay(7);
  const seriesSplitDay = recurrenceDay(14);
  const splitOccurrenceDay = recurrenceDay(21);
  const calendarDayUrl = (day: string) => `/app/calendar?view=day&date=${day}`;
  const calendarGrid = (page: Page) => page.getByRole('region', { name: /^Calendar for / });
  const recurringEvent = (page: Page) =>
    calendarGrid(page).getByRole('button', { name: literalPattern(scopedTimedTitle) });

  test.beforeAll(async ({ browser }) => {
    ownerPage = await newSignedInPage(browser, 'owner');
    memberPage = await newSignedInPage(browser, 'member');
  });
  test.afterAll(async () => {
    await ownerPage?.context().close();
    await memberPage?.context().close();
  });
  test('calendar views and Today preserve workspace dates', async () => {
    await ownerPage.goto('/app/calendar?view=day&date=2026-06-02');
    await expect(ownerPage.getByRole('heading', { name: 'Calendar', exact: true })).toBeVisible();
    await expect(ownerPage).toHaveURL(/view=day&date=2026-06-02/);

    await ownerPage.getByRole('button', { name: 'Week', exact: true }).click();
    await expect(ownerPage).toHaveURL(/view=week&date=2026-06-02/);
    await ownerPage.getByRole('button', { name: 'Next week', exact: true }).click();
    await expect(ownerPage).toHaveURL(/view=week&date=2026-06-09/);
    await ownerPage.getByRole('button', { name: 'Previous week', exact: true }).click();
    await expect(ownerPage).toHaveURL(/view=week&date=2026-06-02/);
    await ownerPage.getByRole('button', { name: 'Month', exact: true }).click();
    await expect(ownerPage).toHaveURL(/view=month&date=2026-06-02/);
    const { defaultTimezone: calendarTimezone } = await withTeam(
      getDb(),
      e2eTeam.id,
      e2eUsers.owner.id,
    ).calendar.getCalendarSettings();
    await expect(
      ownerPage
        .getByRole('region')
        .filter({ has: ownerPage.getByRole('group', { name: 'Calendar navigation' }) })
        .getByText(calendarTimezone, { exact: true }),
    ).toBeVisible();
    await ownerPage.getByRole('button', { name: 'Today', exact: true }).click();
    const workspaceToday = await ownerPage.evaluate((timezone) => {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).formatToParts(new Date());
      const part = (type: Intl.DateTimeFormatPartTypes) =>
        parts.find((value) => value.type === type)?.value;
      return `${part('year')}-${part('month')}-${part('day')}`;
    }, calendarTimezone);
    await expect(ownerPage).toHaveURL(new RegExp(`view=month&date=${workspaceToday}`));
    await ownerPage.goto('/app/calendar?view=day&date=2026-06-02');
  });
  test('team events are editable and private events stay hidden', async () => {
    await ownerPage.getByRole('button', { name: 'New' }).click();
    await expect(ownerPage.getByRole('dialog', { name: 'New event' })).toBeVisible();
    await ownerPage.getByLabel('Title').fill(teamTitle);
    await ownerPage.getByLabel('Start date').fill('2026-06-02');
    await ownerPage.getByLabel('Last day (included)').fill('2026-06-02');
    await ownerPage.getByText('Location and description', { exact: true }).click();
    await ownerPage.getByLabel('Location').fill('E2E room');
    await waitForPost(ownerPage, '/app/calendar', async () => {
      await ownerPage.getByRole('button', { name: 'Save' }).click();
    });
    await expect(ownerPage.getByRole('button', { name: new RegExp(teamTitle) })).toBeVisible();

    await ownerPage.getByRole('button', { name: new RegExp(teamTitle) }).click();
    await expect(ownerPage.getByRole('dialog', { name: 'Edit event' })).toBeVisible();
    await ownerPage.getByLabel('Title').fill(editedTitle);
    await ownerPage.getByText('Location and description', { exact: true }).click();
    await ownerPage.getByLabel('Location').fill('E2E edited room');
    await waitForPost(ownerPage, '/app/calendar', async () => {
      await ownerPage.getByRole('button', { name: 'Save' }).click();
    });
    await expect(ownerPage.getByRole('button', { name: new RegExp(editedTitle) })).toBeVisible();
    await expect(
      ownerPage
        .getByRole('region', { name: 'Notifications alt+T' })
        .getByText('Event updated', { exact: true }),
    ).toBeVisible();

    await memberPage.goto('/app/calendar?view=day&date=2026-06-02');
    await expect(memberPage.getByRole('button', { name: new RegExp(editedTitle) })).toBeVisible();

    await ownerPage.getByRole('button', { name: 'New' }).click();
    await ownerPage.getByLabel('Title').fill(privateTitle);
    await ownerPage.getByLabel('Start date').fill('2026-06-02');
    await ownerPage.getByLabel('Last day (included)').fill('2026-06-02');
    await ownerPage.getByText('Event settings', { exact: true }).click();
    await ownerPage.getByLabel('Visibility').selectOption('private');
    await waitForPost(ownerPage, '/app/calendar', async () => {
      await ownerPage.getByRole('button', { name: 'Save' }).click();
    });
    await expect(ownerPage.getByRole('button', { name: new RegExp(privateTitle) })).toBeVisible();

    await memberPage.reload();
    await expect(memberPage.getByText(privateTitle)).toHaveCount(0);
  });
  test('recurring timed events respect specifically shared visibility', async () => {
    await ownerPage.goto(calendarDayUrl(seriesStartDay));
    await ownerPage.getByRole('button', { name: 'New event', exact: true }).click();
    await ownerPage.getByLabel('Title').fill(scopedTimedTitle);
    await ownerPage.getByLabel('All day').uncheck();
    await ownerPage.getByLabel('Start', { exact: true }).fill(`${seriesStartDay}T14:00`);
    await ownerPage.getByLabel('End', { exact: true }).fill(`${seriesStartDay}T15:00`);
    await ownerPage.getByText('Event settings', { exact: true }).click();
    await ownerPage.getByLabel('Visibility').selectOption('specific_users');
    await ownerPage.getByLabel(e2eUsers.member.name).check();
    await ownerPage.getByLabel('Show as').selectOption('tentative');
    await ownerPage.getByLabel('Repeats').selectOption('weekly');
    await expect(ownerPage.getByLabel('Repeats')).toHaveValue('weekly');
    await ownerPage.getByLabel('Repeats').selectOption('custom');
    await expect(ownerPage.getByLabel('Recurrence rule (RRULE)')).toHaveValue('FREQ=WEEKLY');
    await waitForPost(ownerPage, '/app/calendar', async () => {
      await ownerPage.getByRole('button', { name: 'Save' }).click();
    });
    await expect(recurringEvent(ownerPage)).toHaveAccessibleName(/^Tentative recurring /);
    await recurringEvent(ownerPage).click();
    await expect(ownerPage.getByLabel('Repeats')).toHaveValue('weekly');
    await ownerPage.getByLabel('Repeats').selectOption('custom');
    await expect(ownerPage.getByLabel('Recurrence rule (RRULE)')).toHaveValue('RRULE:FREQ=WEEKLY');
    await ownerPage.getByRole('button', { name: 'Cancel', exact: true }).click();

    await memberPage.goto(calendarDayUrl(seriesStartDay));
    await expect(recurringEvent(memberPage)).toBeVisible();
  });
  test('recurring edit scopes and deletion persist for both viewers', async () => {
    await ownerPage.goto(calendarDayUrl(seriesSplitDay));
    await recurringEvent(ownerPage).click();
    await expect(ownerPage.getByRole('dialog', { name: 'Edit event' })).toBeVisible();
    await expect(ownerPage.getByLabel('All day')).not.toBeChecked();
    await ownerPage.getByText('Event settings', { exact: true }).click();
    await expect(ownerPage.getByLabel('Show as')).toHaveValue('tentative');
    await ownerPage.getByLabel('Show as').selectOption('free');
    await expect(ownerPage.getByLabel('Edit scope')).toHaveValue('single');
    await ownerPage.getByLabel('Edit scope').selectOption('this_and_future');
    await waitForPost(ownerPage, '/app/calendar', async () => {
      await ownerPage.getByRole('button', { name: 'Save' }).click();
    });
    await expect(
      ownerPage
        .getByRole('region', { name: 'Notifications alt+T' })
        .getByText('Event updated', { exact: true }),
    ).toBeVisible();

    await ownerPage.goto(calendarDayUrl(splitOccurrenceDay));
    await recurringEvent(ownerPage).click();
    await ownerPage.getByText('Event settings', { exact: true }).click();
    await expect(ownerPage.getByLabel('Show as')).toHaveValue('free');
    await memberPage.goto(calendarDayUrl(splitOccurrenceDay));
    await expect(recurringEvent(memberPage)).toBeVisible();

    await ownerPage.getByLabel('Edit scope').selectOption('series');
    await ownerPage.getByRole('button', { name: 'Delete', exact: true }).click();
    const deleteSeries = ownerPage.getByRole('dialog', { name: `Delete ${scopedTimedTitle}?` });
    await waitForPost(ownerPage, '/app/calendar', () =>
      deleteSeries.getByRole('button', { name: 'Delete event', exact: true }).click(),
    );
    await expect(recurringEvent(ownerPage)).toHaveCount(0);
    await memberPage.reload();
    await expect(calendarGrid(memberPage)).toBeVisible();
    await expect(recurringEvent(memberPage)).toHaveCount(0);

    await ownerPage.goto(calendarDayUrl(seriesStartDay));
    await expect(recurringEvent(ownerPage)).toHaveAccessibleName(/^Tentative recurring /);
    await memberPage.goto(calendarDayUrl(seriesStartDay));
    await expect(recurringEvent(memberPage)).toBeVisible();

    await ownerPage.goto(calendarDayUrl('2026-06-02'));
    await ownerPage.getByRole('button', { name: new RegExp(editedTitle) }).click();
    await expect(ownerPage.getByRole('dialog', { name: 'Edit event' })).toBeVisible();
    await ownerPage.getByRole('button', { name: 'Delete', exact: true }).click();
    const deleteEvent = ownerPage.getByRole('dialog', { name: `Delete ${editedTitle}?` });
    await waitForPost(ownerPage, '/app/calendar', () =>
      deleteEvent.getByRole('button', { name: 'Delete event', exact: true }).click(),
    );
    await expect(ownerPage.getByRole('button', { name: new RegExp(editedTitle) })).toHaveCount(0);
  });
});

test('calendar event list search, scope, and infinite scroll use real page data', async ({
  browser,
}) => {
  const ownerPage = await newSignedInPage(browser, 'owner');
  const scope = withTeam(getDb(), e2eTeam.id, e2eUsers.owner.id);
  const sql = getDbClient();
  const stamp = String(Date.now());
  const metadata = { e2e: 'calendar-event-list', stamp };
  const now = new Date();
  const nextMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 9));
  const month = nextMonth.toISOString().slice(0, 7);

  const futureTitle = (index: number) =>
    `${E2E_PREFIX} calendar list future ${String(index).padStart(2, '0')} ${stamp}`;
  const futureDays = Array.from({ length: 13 }, (_, index) => index + 1);
  await Promise.all([
    ...futureDays.map((index) => {
      const day = String(index).padStart(2, '0');
      return scope.calendar.createCalendarEvent({
        title: futureTitle(index),
        startAt: new Date(`${month}-${day}T09:00:00.000Z`),
        endAt: new Date(`${month}-${day}T09:30:00.000Z`),
        timezone: 'UTC',
        allDay: false,
        visibility: 'team',
        metadata,
      });
    }),
    scope.calendar.createCalendarEvent({
      title: `${E2E_PREFIX} calendar list past ${stamp}`,
      startAt: new Date(now.getTime() - 86_400_000),
      endAt: new Date(now.getTime() - 86_400_000 + 1_800_000),
      timezone: 'UTC',
      allDay: false,
      visibility: 'team',
      metadata,
    }),
  ]);

  try {
    await ownerPage.goto(`/app/calendar?view=month&date=${month}-01&eventQ=${stamp}`);
    const eventList = ownerPage.getByRole('region', { name: 'Calendar events', exact: true });

    await expect(eventList.getByRole('status', { name: '13', exact: true })).toBeVisible();
    await expect(eventList.getByRole('button', { name: 'Next events' })).toHaveCount(0);
    await expect(
      eventList.getByRole('button', { name: futureTitle(1), exact: true }),
    ).toBeVisible();

    const lastEvent = eventList.getByRole('button', { name: futureTitle(13), exact: true });
    const loadMore = eventList.getByRole('button', { name: 'Load more', exact: true });
    // The observer can already have fetched the final event by the time we scroll.
    await loadMore.or(lastEvent).first().scrollIntoViewIfNeeded();
    await expect(lastEvent).toBeVisible();
    await expect(
      eventList.getByRole('status').filter({ hasText: /^No more matching events$/ }),
    ).toBeVisible();
    await expect(ownerPage).not.toHaveURL(/eventPage=/);

    await eventList.getByRole('button', { name: 'Past', exact: true }).click();
    await expect(ownerPage).toHaveURL(/eventScope=past/);
    await expect(eventList.getByRole('status', { name: '1', exact: true })).toBeVisible();
    await expect(
      eventList.getByRole('button', {
        name: `${E2E_PREFIX} calendar list past ${stamp}`,
        exact: true,
      }),
    ).toBeVisible();

    await eventList.getByRole('button', { name: 'All', exact: true }).click();
    await expect(ownerPage).toHaveURL(/eventScope=all/);
    await expect(eventList.getByRole('status', { name: '14', exact: true })).toBeVisible();
  } finally {
    await sql`
      DELETE FROM calendar_events
      WHERE team_id = ${e2eTeam.id}
        AND metadata ->> 'e2e' = 'calendar-event-list'
        AND metadata ->> 'stamp' = ${stamp}
    `;
    await ownerPage.context().close();
  }
});

test.describe
  .serial('documents can be organized, uploaded, renamed, deleted, and visibility-scoped', () => {
  let ownerPage: Page;
  let memberPage: Page;

  const stamp = Date.now();
  const folderName = `E2E documents ${stamp}`;
  const documentName = `E2E document ${stamp}.txt`;
  const renamedDocumentName = `E2E document renamed ${stamp}.txt`;
  const privateDocumentName = `E2E private document ${stamp}.txt`;
  const teamDocumentName = `E2E team document ${stamp}.txt`;

  test.beforeAll(async ({ browser }) => {
    ownerPage = await newSignedInPage(browser, 'owner');
    memberPage = await newSignedInPage(browser, 'member');
  });
  test.afterAll(async () => {
    await ownerPage?.context().close();
    await memberPage?.context().close();
  });
  test('folder upload exposes document version history', async () => {
    await ownerPage.goto('/app/documents');
    await expect(
      ownerPage.getByRole('searchbox', { name: 'Search document content' }),
    ).toBeVisible();

    await ownerPage.getByRole('button', { name: 'New folder' }).click();
    const newFolderDialog = ownerPage.getByRole('dialog', { name: 'New folder' });
    await expect(newFolderDialog).toBeVisible();
    await newFolderDialog.getByLabel('Folder name').fill(folderName);
    await newFolderDialog.getByRole('button', { name: 'Create folder' }).click();
    await expect(ownerPage.getByRole('link', { name: folderName })).toBeVisible();

    await ownerPage.getByRole('link', { name: folderName }).click();
    await expect(ownerPage).toHaveURL(/\/app\/documents\?folder=/);
    await expect(ownerPage.locator('nav').getByText(folderName, { exact: true })).toBeVisible();

    await uploadTextDocument(
      ownerPage,
      documentName,
      `Document body for the E2E upload journey ${stamp}.`,
    );
    await ownerPage.getByRole('link', { name: literalPattern(documentName) }).click();
    await expect(ownerPage).toHaveURL(/\/app\/documents\/[0-9a-f-]{36}$/i, { timeout: 30_000 });
    await expect(ownerPage.getByText(documentName).first()).toBeVisible();
    await expect(ownerPage.getByText('Version history')).toBeVisible();
    await expect(ownerPage.getByRole('link', { name: /^Preview v1 Current/ })).toBeVisible();
    await expect(ownerPage.getByRole('button', { name: 'Download v1' })).toBeVisible();
    await expect(ownerPage.getByText('Text document', { exact: true })).toBeVisible();
  });
  test('owner can rename and delete the uploaded document', async () => {
    await ownerPage.getByRole('button', { name: `Actions for ${documentName}` }).click();
    await ownerPage.getByRole('menuitem', { name: 'Rename' }).click();
    const renameDialog = ownerPage.getByRole('dialog', { name: 'Rename document' });
    await expect(renameDialog).toBeVisible();
    await renameDialog.getByLabel('Name').fill(renamedDocumentName);
    await renameDialog.getByRole('button', { name: 'Rename' }).click();
    await expect(ownerPage.getByText(renamedDocumentName).first()).toBeVisible();

    await ownerPage.getByRole('link', { name: folderName, exact: true }).click();
    await expect(
      ownerPage.getByRole('link', { name: literalPattern(renamedDocumentName) }),
    ).toBeVisible();

    await ownerPage.getByRole('link', { name: literalPattern(renamedDocumentName) }).click();
    await expect(ownerPage).toHaveURL(/\/app\/documents\/[0-9a-f-]{36}$/i, { timeout: 30_000 });
    await ownerPage.getByRole('button', { name: `Actions for ${renamedDocumentName}` }).click();
    await ownerPage.getByRole('menuitem', { name: 'Delete' }).click();
    const deleteDialog = ownerPage.getByRole('dialog', { name: 'Delete document?' });
    await expect(deleteDialog).toBeVisible();
    await deleteDialog.getByRole('button', { name: 'Delete document' }).click();
    await expect(ownerPage).toHaveURL(/\/app\/documents\?folder=/);
    await expect(ownerPage.getByText(renamedDocumentName)).toHaveCount(0);
  });
  test('new uploads respect private and team visibility defaults', async () => {
    await setUploadVisibility(ownerPage, 'private');
    await uploadTextDocument(
      ownerPage,
      privateDocumentName,
      `Private document body for the E2E upload journey ${stamp}.`,
    );

    await setUploadVisibility(ownerPage, 'team');
    await uploadTextDocument(
      ownerPage,
      teamDocumentName,
      `Team document body for the E2E upload journey ${stamp}.`,
    );
  });
  test('member sees team documents but not private documents', async () => {
    await memberPage.goto(ownerPage.url());
    await expect(
      memberPage.getByRole('link', { name: literalPattern(teamDocumentName) }),
    ).toBeVisible();
    await expect(memberPage.getByText(privateDocumentName)).toHaveCount(0);
    await memberPage.getByRole('link', { name: literalPattern(teamDocumentName) }).click();
    await expect(memberPage).toHaveURL(/\/app\/documents\/[0-9a-f-]{36}$/i, { timeout: 30_000 });
    await expect(memberPage.getByText(teamDocumentName).first()).toBeVisible();
    await expect(memberPage.getByRole('link', { name: /^Preview v1 Current/ })).toBeVisible();
  });
});

test('document search returns worker-embedded chunks and opens the cited chunk', async ({
  browser,
}) => {
  const ownerPage = await newSignedInPage(browser, 'owner');
  const sql = getDbClient();
  const db = getDb();
  const stamp = String(Date.now());
  const documentName = `E2E searchable renewal memo ${stamp}.txt`;
  const chunkText = `E2E searchable renewal memo ${stamp}: Mira owns the support handoff and the launch risk is export backfill.`;
  let documentId: string | null = null;

  try {
    const scope = withTeam(db, e2eTeam.id, e2eUsers.owner.id).documents;
    const created = await scope.createDocument({
      name: documentName,
      filename: documentName,
      contentType: 'text/plain',
      visibility: 'team',
      metadata: { e2e: 'document-search', stamp },
    });
    documentId = created.document.id;
    const chunkRows = await sql<{ id: string }[]>`
      INSERT INTO document_chunks (
        team_id,
        document_id,
        document_version_id,
        chunk_index,
        representation_kind,
        text,
        summary,
        token_count
      )
      VALUES (
        ${e2eTeam.id},
        ${created.document.id},
        ${created.version.id},
        0,
        'source_text',
        ${chunkText},
        ${'Mira owns support handoff; launch risk is export backfill.'},
        18
      )
      RETURNING id
    `;
    const chunkId = chunkRows[0]?.id;
    if (!chunkId) throw new Error('Failed to seed document chunk');
    await sql`
      UPDATE documents
      SET current_version_id = ${created.version.id}
      WHERE id = ${created.document.id}
    `;
    await sql`
      UPDATE document_versions
      SET byte_size = ${chunkText.length},
          processing_status = 'embedded',
          embedding_model_version = 'openai/text-embedding-3-small'
      WHERE id = ${created.version.id}
    `;

    await processEmbedJob(
      { db },
      { scope: 'doc_chunk', teamId: e2eTeam.id, documentChunkId: chunkId },
    );

    await ownerPage.goto('/app/documents');
    await ownerPage.getByRole('searchbox', { name: 'Search document content' }).fill(chunkText);
    await waitForPost(ownerPage, '/api/documents/search', () =>
      ownerPage.getByRole('button', { name: 'Search', exact: true }).click(),
    );

    const result = ownerPage.locator(
      `a[href="/app/documents/${created.document.id}?version=1#chunk-${chunkId}"]`,
    );
    await expect(result).toBeVisible();
    await expect(result).toContainText('v1 · document');
    await expect(result).not.toContainText('source text');
    await expect(result).toContainText('Mira owns support handoff');
    await result.click();

    await expect(ownerPage).toHaveURL(
      new RegExp(`/app/documents/${created.document.id}\\?version=1#chunk-${chunkId}$`),
    );
    await expect(ownerPage.locator(`#chunk-${chunkId}`)).toContainText('Mira owns support handoff');
  } finally {
    await sql`
      DELETE FROM documents
      WHERE team_id = ${e2eTeam.id}
        AND metadata ->> 'e2e' = 'document-search'
        AND metadata ->> 'stamp' = ${stamp}
    `;
    if (documentId) {
      await sql`
        DELETE FROM documents
        WHERE team_id = ${e2eTeam.id}
          AND id = ${documentId}
      `;
    }
    await ownerPage.context().close();
  }
});

test('document search stays pending during recovery and offers a retry after unavailability', async ({
  browser,
}) => {
  const page = await newSignedInPage(browser, 'owner');
  const context = page.context();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  await page.route('**/api/documents/search', async (route) => {
    calls++;
    if (calls === 1) {
      await held;
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'qdrant_failed' }),
      });
    } else {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ items: [], nextOffset: null }),
      });
    }
  });
  try {
    await page.goto('/app/documents');
    const input = page.getByRole('searchbox', { name: 'Search document content' });
    await input.fill('serverless recovery fixture');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Searching', exact: true })).toBeDisabled();
    await expect(
      page.getByText('No matches for “serverless recovery fixture”', { exact: true }),
    ).toHaveCount(0);
    release();
    await expect(
      page.getByText('Search is temporarily unavailable. Try again in a moment.'),
    ).toBeVisible();
    expect(calls).toBe(1);
    await expect(input).toHaveValue('serverless recovery fixture');
    await page.screenshot({
      path: test.info().outputPath('document-search-unavailability-desktop.png'),
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(
      page.getByText('Search is temporarily unavailable. Try again in a moment.'),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Retry search', exact: true })).toBeVisible();
    await page.screenshot({
      path: test.info().outputPath('document-search-unavailability-390.png'),
      fullPage: true,
    });
    await page.getByRole('button', { name: 'Retry search', exact: true }).click();
    await expect(
      page.getByText('No matches for “serverless recovery fixture”', { exact: true }),
    ).toBeVisible();
    expect(calls).toBe(2);
  } finally {
    release();
    await context.close();
  }
});

test('global search keeps lexical results when semantic sources are unavailable', async ({
  browser,
}) => {
  const page = await newSignedInPage(browser, 'owner');
  const context = page.context();
  await page.route('**/api/search/global', async (route) => {
    const body = route.request().postDataJSON() as { query?: string };
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        query: body.query ?? '',
        mode: 'full',
        warnings: [
          { source: 'timeline_event', message: 'Timeline search is temporarily unavailable.' },
          { source: 'document_chunk', message: 'Document search is temporarily unavailable.' },
        ],
        results: [
          {
            id: 'github-integration',
            kind: 'object',
            title: 'GitHub integration',
            snippet: 'Migrate the GitHub connector.',
            href: '/app/objects/github-integration',
            score: 2,
            scoreParts: { lexical: 1 },
            metadata: { type: 'project' },
          },
        ],
      }),
    });
  });
  try {
    await page.goto('/app/search?q=github');
    await expect(
      page.getByRole('heading', { name: 'Search', level: 1, exact: true }),
    ).toBeVisible();
    await expect(page.getByText('GitHub integration')).toBeVisible();
    await expect(page.getByText('Timeline search is temporarily unavailable.')).toBeVisible();
    await expect(page.getByText('Document search is temporarily unavailable.')).toBeVisible();
    await expect(page.getByRole('status', { name: '1 result', exact: true })).toBeVisible();
    await expect(page.getByText('No matches found')).toHaveCount(0);
    await page.screenshot({
      path: test.info().outputPath('global-search-partial-desktop.png'),
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByText('GitHub integration')).toBeVisible();
    await expect(page.getByText('Timeline search is temporarily unavailable.')).toBeVisible();
    await page.screenshot({
      path: test.info().outputPath('global-search-partial-390.png'),
      fullPage: true,
    });
  } finally {
    await context.close();
  }
});
