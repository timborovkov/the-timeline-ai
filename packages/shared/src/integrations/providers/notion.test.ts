import { expect, vi } from '@timeline/test-support';
import { afterEach, it } from 'bun:test';

import { resetEnvForTests } from '#src/env.js';
import { isReconnectWithoutRetryFailure } from '#src/integrations/health.js';
import type { IntegrationEvent } from '#src/integrations/types.js';

const transport = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
await vi.mock(
  import.meta.resolve('#src/integrations/request.js'),
  async () => ({
    ...(await import('#src/integrations/request.js')),
    providerFetch: () => transport,
  }),
  () => import('#src/integrations/request.js'),
);
const { notionProvider } = await import('#src/integrations/providers/notion.js');
const env = { ...process.env };
afterEach(() => {
  process.env = { ...env };
  resetEnvForTests();
  transport.mockReset();
});
const bot = crypto.randomUUID(),
  workspace = crypto.randomUUID(),
  id = crypto.randomUUID(),
  database = crypto.randomUUID();
const tokens = {
  bot_id: bot,
  workspace_id: workspace,
  access_token: 'fixture',
  refresh_token: 'fixture-refresh',
};
function sentBody(index: number): Record<string, unknown> {
  const body = transport.mock.calls[index]?.[1]?.body;
  if (typeof body !== 'string') throw new Error('Expected a JSON body');
  return JSON.parse(body) as Record<string, unknown>;
}
function row(title: string, date: string, revision: string) {
  return {
    object: 'page',
    id,
    parent: { data_source_id: database },
    last_edited_time: revision,
    properties: {
      Name: { type: 'title', title: [{ plain_text: title }] },
      'Launch date': { type: 'date', date: { start: date, end: null } },
    },
  };
}
function harness(kind = 'notion.page') {
  const saved = new Map<string, unknown>(),
    events: IntegrationEvent[] = [];
  return {
    saved,
    events,
    input: {
      integration: { id: crypto.randomUUID(), externalAccountId: bot } as never,
      tokens,
      selections: [{ kind, externalId: kind === 'notion.page' ? id : database }],
      ctx: {
        loadCursor: (key: string) => Promise.resolve(saved.get(key) ?? {}),
        saveCursor: (key: string, value: unknown) => {
          saved.set(key, value);
          return Promise.resolve();
        },
        writeEvents: (batch: IntegrationEvent[]) => {
          events.push(...batch);
          return Promise.resolve([]);
        },
        recordAudit: vi.fn().mockResolvedValue(undefined),
        persistTokens: vi.fn().mockResolvedValue(undefined),
      },
    },
  };
}

it('preserves OAuth state, binds the connection to the bot, and persists rotated credentials', async () => {
  process.env.NOTION_CLIENT_ID = 'fixture-client';
  process.env.NOTION_CLIENT_SECRET = 'fixture-secret';
  resetEnvForTests();
  const redirectUri = 'https://example.test/api/integrations/notion/callback';
  const start = await notionProvider.startOAuth({
    redirectUri,
    state: 'nonce',
    teamId: 'team',
    userId: 'member',
  });
  expect(new URL(start.authorizeUrl).searchParams.get('state')).toBe('nonce');
  transport.mockResolvedValueOnce(Response.json(tokens));
  const grant = await notionProvider.handleOAuthCallback({ code: 'fixture-code', redirectUri });
  expect(grant.externalAccountId).toBe(bot);
  expect(sentBody(0)).toMatchObject({
    redirect_uri: redirectUri,
  });
  const rotated = { ...tokens, access_token: 'fixture-new', refresh_token: 'fixture-new-refresh' };
  transport
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(Response.json(rotated))
    .mockResolvedValueOnce(Response.json({ results: [], has_more: false, next_cursor: null }));
  const ctx = harness().input.ctx;
  await notionProvider.browseResources({ id: 'connection', externalAccountId: bot }, tokens, ctx);
  expect(ctx.persistTokens).toHaveBeenCalledWith(rotated);
  expect(new Headers(transport.mock.calls.at(-1)?.[1]?.headers).get('Authorization')).toBe(
    'Bearer fixture-new',
  );
  await expect(
    notionProvider.browseResources({ id: 'connection', externalAccountId: workspace }, tokens),
  ).rejects.toThrow('notion_account_mismatch');
});

it.each(['denied', 'revoked refresh grant'])('signals reconnect for %s', async (failure) => {
  process.env.NOTION_CLIENT_ID = 'fixture-client';
  process.env.NOTION_CLIENT_SECRET = 'fixture-secret';
  resetEnvForTests();
  if (failure === 'denied') {
    transport.mockResolvedValueOnce(new Response(null, { status: 403 }));
  } else {
    transport
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ error: 'invalid_grant' }, { status: 400 }));
  }
  const { input } = harness();
  const result = await notionProvider.incrementalSync(input).then(
    () => null,
    (error: unknown) => error,
  );
  expect(result).toBeInstanceOf(Error);
  expect(isReconnectWithoutRetryFailure(result instanceof Error ? result.message : '')).toBe(true);
});

it('captures text, skips child resources, deduplicates replays and distinguishes title and launch-date edits', async () => {
  let current = row('Launch', '2026-12-10', '2026-11-01T12:00:00.000Z');
  const { input, events } = harness();
  transport.mockImplementation((url) => {
    if (url.endsWith('/pages/' + id)) return Promise.resolve(Response.json(current));
    if (new URL(url).pathname === '/v1/blocks/' + id + '/children')
      return Promise.resolve(
        Response.json({
          has_more: false,
          next_cursor: null,
          results: [
            {
              type: 'paragraph',
              id: crypto.randomUUID(),
              has_children: false,
              paragraph: { rich_text: [{ plain_text: 'Owner signed off.' }] },
            },
            {
              type: 'child_page',
              id: crypto.randomUUID(),
              has_children: true,
              child_page: { title: 'Other page' },
            },
          ],
        }),
      );
    throw new Error('Read beyond selected page');
  });
  await notionProvider.backfill(input);
  await notionProvider.incrementalSync(input);
  expect(events).toHaveLength(1);
  expect(events[0]?.contentText).toContain('Owner signed off.');
  current = row('Launch plan', '2026-12-10', '2026-11-02T12:00:00.000Z');
  await notionProvider.incrementalSync(input);
  expect(events[1]?.extra?.notion).toMatchObject({ page_id: id, launch_date_changed: false });
  current = row('Launch plan', '2026-12-18', '2026-11-03T12:00:00.000Z');
  await notionProvider.incrementalSync(input);
  expect(events[2]?.extra?.notion).toMatchObject({
    page_id: id,
    launch_date: '2026-12-18',
    launch_date_changed: true,
  });
});

it('checks current database membership before downloading content and checkpoints a continuation', async () => {
  const { input, events } = harness('notion.data_source');
  const p = row('Launch', '2026-12-10', '2026-11-01T12:00:00.000Z');
  transport
    .mockResolvedValueOnce(Response.json({ results: [p], has_more: true, next_cursor: 'opaque' }))
    .mockResolvedValueOnce(
      Response.json({ ...p, parent: { data_source_id: crypto.randomUUID() } }),
    );
  const saveCursorWithContinuations = vi.fn().mockResolvedValue(undefined);
  await notionProvider.backfill({ ...input, ctx: { ...input.ctx, saveCursorWithContinuations } });
  expect(events).toEqual([]);
  expect(transport.mock.calls).toHaveLength(2);
  expect(saveCursorWithContinuations).toHaveBeenCalledWith(
    'notion.data_source:' + database,
    expect.objectContaining({ next: 'opaque' }),
    [{ resourceType: 'notion.data_source', externalId: database }],
  );
});

it('restarts an expired cursor at the inclusive committed timestamp', async () => {
  const { saved, input } = harness('notion.data_source');
  const key = 'notion.data_source:' + database;
  const boundary = '2026-11-01T12:00:00.000Z';
  saved.set(key, { since: '2026-10-01T00:00:00.000Z', latest: boundary, next: 'expired' });
  transport
    .mockResolvedValueOnce(
      Response.json({ code: 'validation_error', message: 'Invalid start_cursor' }, { status: 400 }),
    )
    .mockResolvedValueOnce(Response.json({ results: [], has_more: false, next_cursor: null }));
  await notionProvider.incrementalSync(input);
  const requestBody = sentBody(1);
  expect(requestBody.filter).toEqual({
    timestamp: 'last_edited_time',
    last_edited_time: { on_or_after: boundary },
  });
  expect(requestBody.start_cursor).toBeUndefined();
  expect(saved.get(key)).toEqual({ since: boundary });
});

it('resumes a capped query in a new inclusive timestamp window', async () => {
  const { saved, input } = harness('notion.data_source');
  const key = 'notion.data_source:' + database;
  const latest = '2026-11-01T12:00:00.000Z';
  saved.set(key, { since: '2026-10-01T00:00:00.000Z', latest, next: 'last' });
  transport.mockResolvedValueOnce(
    Response.json({
      results: [],
      has_more: false,
      next_cursor: null,
      request_status: { type: 'incomplete' },
    }),
  );
  const saveCursorWithContinuations = vi.fn().mockResolvedValue(undefined);
  await notionProvider.incrementalSync({
    ...input,
    ctx: { ...input.ctx, saveCursorWithContinuations },
  });
  expect(saveCursorWithContinuations).toHaveBeenCalledWith(
    key,
    { since: latest, latest, next: undefined },
    [{ resourceType: 'notion.data_source', externalId: database }],
  );
});

it('records loss of a selected page once and restores an unchanged revision when access returns', async () => {
  const { input, events, saved } = harness();
  const p = row('Example', '2026-12-10', '2026-11-01T12:00:00.000Z');
  const children = () => Response.json({ results: [], has_more: false, next_cursor: null });
  transport
    .mockResolvedValueOnce(Response.json(p))
    .mockResolvedValueOnce(children())
    .mockResolvedValueOnce(Response.json(p));
  await notionProvider.backfill(input);
  transport
    .mockResolvedValueOnce(Response.json({ ...p, in_trash: true }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  await notionProvider.incrementalSync(input);
  await notionProvider.incrementalSync(input);
  expect(events.map((e) => e.eventType)).toEqual(['page.snapshot', 'page.unavailable']);
  expect(events[1]?.contentText).not.toContain('Example');
  expect(saved.get('notion.snapshot:' + id)).toMatchObject({ unavailable: true });
  transport
    .mockResolvedValueOnce(Response.json(p))
    .mockResolvedValueOnce(children())
    .mockResolvedValueOnce(Response.json(p));
  await notionProvider.incrementalSync(input);
  expect(events[2]?.dedupKey).not.toBe(events[0]?.dedupKey);
  expect(events[2]?.extra?.notion).toMatchObject({ launch_date_changed: false });
});
