import { expect, vi } from '@timeline/test-support';
import { afterEach, beforeEach, it, spyOn } from 'bun:test';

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
let sleep: ReturnType<typeof spyOn<typeof Bun, 'sleep'>>;
beforeEach(() => {
  sleep = spyOn(Bun, 'sleep').mockResolvedValue(undefined);
});
afterEach(() => {
  sleep.mockRestore();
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
  process.env.NOTION_WEBHOOK_VERIFICATION_TOKEN = 'fixture-signing';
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
    if (new URL(url).pathname === '/v1/comments')
      return Promise.resolve(Response.json({ results: [], has_more: false, next_cursor: null }));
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

it('retains an old launch-date baseline and emits the first change after activation', async () => {
  const { input, events } = harness();
  let current = row('Launch', '2026-12-10', '2026-11-01T12:00:00.000Z');
  const scoped = { ...input, ctx: { ...input.ctx, historySince: '2026-11-02T00:00:00.000Z' } };
  transport.mockImplementation((url) =>
    Promise.resolve(
      Response.json(
        url.endsWith('/pages/' + id)
          ? current
          : { results: [], has_more: false, next_cursor: null },
      ),
    ),
  );
  await notionProvider.backfill(scoped);
  expect(events).toHaveLength(0);
  current = row('Launch', '2026-12-18', '2026-11-03T12:00:00.000Z');
  await notionProvider.incrementalSync(scoped);
  expect(events).toHaveLength(1);
  expect(events[0]?.extra?.notion).toMatchObject({
    launch_date_changed: true,
    launch_date: '2026-12-18',
  });
});

it('checks current database membership before downloading content and checkpoints a continuation', async () => {
  const { input, events } = harness('notion.data_source');
  const p = row('Launch', '2026-12-10', '2026-11-01T12:00:00.000Z');
  transport.mockResolvedValueOnce(
    Response.json({ object: 'data_source', id: database, title: [] }),
  );
  transport
    .mockResolvedValueOnce(Response.json({ results: [p], has_more: true, next_cursor: 'opaque' }))
    .mockResolvedValueOnce(
      Response.json({ ...p, parent: { data_source_id: crypto.randomUUID() } }),
    );
  const saveCursorWithContinuations = vi.fn().mockResolvedValue(undefined);
  await notionProvider.backfill({ ...input, ctx: { ...input.ctx, saveCursorWithContinuations } });
  expect(events).toEqual([]);
  expect(transport.mock.calls).toHaveLength(3);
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
  transport.mockResolvedValueOnce(
    Response.json({ object: 'data_source', id: database, title: [] }),
  );
  transport
    .mockResolvedValueOnce(
      Response.json({ code: 'validation_error', message: 'Invalid start_cursor' }, { status: 400 }),
    )
    .mockResolvedValueOnce(Response.json({ results: [], has_more: false, next_cursor: null }));
  await notionProvider.incrementalSync(input);
  const requestBody = sentBody(2);
  expect(requestBody.filter).toEqual({
    timestamp: 'last_edited_time',
    last_edited_time: { on_or_after: boundary },
  });
  expect(requestBody.start_cursor).toBeUndefined();
  expect(saved.get(key)).toEqual({});
});

it('resumes a capped query in a new inclusive timestamp window', async () => {
  const { saved, input } = harness('notion.data_source');
  const key = 'notion.data_source:' + database;
  const latest = '2026-11-01T12:00:00.000Z';
  saved.set(key, { since: '2026-10-01T00:00:00.000Z', latest, next: 'last' });
  transport.mockResolvedValueOnce(
    Response.json({ object: 'data_source', id: database, title: [] }),
  );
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
    .mockResolvedValueOnce(children())
    .mockResolvedValueOnce(Response.json(p));
  await notionProvider.incrementalSync(input);
  expect(events[2]?.dedupKey).not.toBe(events[0]?.dedupKey);
  expect(events[2]?.extra?.notion).toMatchObject({ launch_date_changed: false });
});

it.each([true, false])(
  'witnesses an unchanged page once after parent loss (parent restored: %s)',
  async (restored) => {
    const { input, events } = harness();
    const dataSourceInput = {
      ...input,
      selections: [{ kind: 'notion.data_source', externalId: database }],
    };
    const page = row('Example', '2026-12-10', '2026-11-01T12:00:00.000Z');
    let available = true;
    const batch = (results: unknown[]) =>
      Response.json({ results, has_more: false, next_cursor: null });
    transport.mockImplementation((url) => {
      const path = new URL(url).pathname;
      if (path.endsWith('/data_sources/' + database))
        return Promise.resolve(
          available
            ? Response.json({ object: 'data_source', id: database, title: [] })
            : new Response(null, { status: 404 }),
        );
      if (path.endsWith('/query')) return Promise.resolve(batch([page]));
      if (path.endsWith('/pages/' + id)) return Promise.resolve(Response.json(page));
      if (path.endsWith('/children') || path.endsWith('/comments'))
        return Promise.resolve(batch([]));
      throw new Error('unexpected request');
    });
    await notionProvider.backfill(dataSourceInput);
    available = false;
    await notionProvider.incrementalSync(dataSourceInput);
    expect(events.map((event) => event.eventType)).toEqual([
      'page.snapshot',
      'data_source.unavailable',
    ]);
    available = restored;
    await notionProvider.incrementalSync(restored ? dataSourceInput : input);
    await notionProvider.incrementalSync(input);
    const snapshots = events.filter((event) => event.eventType === 'page.snapshot');
    expect(snapshots).toHaveLength(2);
    expect(snapshots[1]?.dedupKey).not.toBe(snapshots[0]?.dedupKey);
    expect(snapshots[1]?.extra?.notion).toMatchObject({
      launch_date_changed: false,
      launch_date: '2026-12-10',
    });
  },
);

it('uses the comment notification page to refresh open discussions on selected database rows', async () => {
  const { input, events } = harness('notion.data_source');
  const inline = crypto.randomUUID(),
    commentId = crypto.randomUUID();
  const p = row('Launch', '2026-12-10', '2026-11-01T12:00:00.000Z');
  const target = {
    externalId: id,
    resourceType: 'notion.changed_page',
    surface: ['notion.webhook', workspace, crypto.randomUUID(), database].join('/'),
    triggeredBy: 'webhook',
  };
  let message = 'Ready for review';
  const batch = (items: unknown[]) =>
    Promise.resolve(Response.json({ results: items, has_more: false, next_cursor: null }));
  transport.mockImplementation((url) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith('/pages/' + id)) return Promise.resolve(Response.json(p));
    if (pathname.endsWith('/blocks/' + id + '/children'))
      return batch([
        { type: 'paragraph', id: inline, has_children: false, paragraph: { rich_text: [] } },
      ]);
    if (pathname.endsWith('/comments') && searchParams.get('block_id') === inline && message)
      return batch([
        {
          id: commentId,
          parent: { block_id: inline },
          discussion_id: database,
          created_by: { id: bot },
          last_edited_time: p.last_edited_time,
          rich_text: [{ plain_text: message }],
        },
      ]);
    if (pathname.endsWith('/comments')) return batch([]);
    throw new Error('unexpected request');
  });
  await notionProvider.incrementalSync({
    ...input,
    target: { ...target, surface: 'notion.webhook/' + crypto.randomUUID() },
  });
  expect(transport).not.toHaveBeenCalled();
  await notionProvider.incrementalSync({
    ...input,
    target,
    selections: [{ kind: 'notion.data_source', externalId: crypto.randomUUID() }],
  });
  expect(transport).not.toHaveBeenCalled();
  await notionProvider.incrementalSync({ ...input, target });
  expect(events.find((e) => e.eventType === 'comment.snapshot')).toMatchObject({
    contentText: message,
    actor: { externalId: bot },
    extra: { notion: { page_id: id, data_source_id: database, comment_id: commentId } },
  });
  await notionProvider.incrementalSync({ ...input, target });
  message = 'Ready for launch';
  await notionProvider.incrementalSync({ ...input, target });
  const incomplete = Response.json({
    results: [],
    has_more: false,
    next_cursor: null,
    request_status: { type: 'incomplete' },
  });
  transport
    .mockResolvedValueOnce(Response.json(p))
    .mockResolvedValueOnce(Response.json(p))
    .mockResolvedValueOnce(incomplete);
  await expect(notionProvider.incrementalSync({ ...input, target })).rejects.toThrow(
    'notion_incomplete_comment_list',
  );
  expect(events.filter((e) => e.eventType === 'comment.unavailable')).toHaveLength(0);
  message = '';
  await notionProvider.incrementalSync({ ...input, target });
  expect(events.map((e) => e.eventType)).toEqual([
    'comment.snapshot',
    'page.snapshot',
    'comment.snapshot',
    'comment.unavailable',
  ]);
  expect(new Set(events.map((e) => e.dedupKey)).size).toBe(4);
});

it('expands a data-source notification into work for only its changed rows', async () => {
  const { notionWebhookHint } = await import('#src/integrations/notion-webhooks.js');
  const hint = notionWebhookHint({
    id: crypto.randomUUID(),
    workspace_id: workspace,
    accessible_by: [{ type: 'bot', id: bot }],
    entity: { type: 'data_source', id: database },
    type: 'data_source.content_updated',
    data: {
      updated_blocks: [
        { type: 'block', id },
        { type: 'block', id },
      ],
    },
  });
  if (!hint || !notionProvider.handleWebhook) throw new Error('Missing Notion hook');
  const result = await notionProvider.handleWebhook({
    integration: harness().input.integration,
    payload: hint.target,
  });
  expect(result).toMatchObject({
    syncTaskDisposition: 'handled',
    syncTasks: [
      {
        resourceType: 'notion.changed_page',
        externalId: id,
        surface: ['notion.webhook', workspace, hint.id, database].join('/'),
      },
    ],
  });
});

it('rechecks a selected data source on create, delete, move and restore, including duplicate and late notifications', async () => {
  const { notionWebhookHint } = await import('#src/integrations/notion-webhooks.js');
  const { input, events } = harness('notion.data_source');
  let accessible = true;
  let queries = 0;
  transport.mockImplementation((url) => {
    if (url.endsWith('/data_sources/' + database))
      return Promise.resolve(
        accessible
          ? Response.json({ object: 'data_source', id: database, title: [] })
          : new Response(null, { status: 404 }),
      );
    if (url.endsWith('/query')) {
      queries++;
      return Promise.resolve(Response.json({ results: [], has_more: false, next_cursor: null }));
    }
    throw new Error('unexpected read');
  });
  async function notify(type: string) {
    const hint = notionWebhookHint({
      id: crypto.randomUUID(),
      workspace_id: workspace,
      entity: { type: 'data_source', id: database },
      type,
    });
    if (!hint || !notionProvider.handleWebhook) throw Error('expected data source event');
    const result = await notionProvider.handleWebhook({
      integration: input.integration,
      payload: hint.target,
    });
    const target = Array.isArray(result) ? undefined : result.syncTasks[0];
    if (!target) throw Error('expected refresh');
    expect(notionProvider.syncSelectionPolicy.resolveTarget([], target)).toEqual([]);
    await notionProvider.incrementalSync({ ...input, target });
  }
  await notify('data_source.created');
  accessible = false;
  await notify('data_source.deleted');
  await notify('data_source.deleted');
  expect(queries).toBe(1);
  accessible = true;
  await notify('data_source.moved');
  await notify('data_source.undeleted');
  await notify('data_source.deleted');
  expect(queries).toBe(4);
  expect(events.map((e) => e.eventType)).toEqual([
    'data_source.unavailable',
    'data_source.available',
  ]);
});

it('finishes discovery past one hundred pages', async () => {
  let pages = 0;
  transport.mockImplementation(() =>
    Promise.resolve(
      Response.json({
        results: [],
        has_more: pages < 101,
        next_cursor: `cursor-${++pages}`,
      }),
    ),
  );
  await expect(
    notionProvider.browseResources({ id: 'connection', externalAccountId: bot }, tokens),
  ).resolves.toEqual([]);
  expect(pages).toBe(102);
});

it('bounds oversized block trees before committing a page snapshot', async () => {
  const h = harness();
  let calls = 0;
  transport.mockImplementation((url) => {
    calls++;
    if (url.includes('/pages/'))
      return Promise.resolve(Response.json(row('Status', '2026-07-01', '2026-06-25T00:00:00Z')));
    if (url.includes('/comments'))
      return Promise.resolve(Response.json({ results: [], has_more: false, next_cursor: null }));
    return Promise.resolve(
      Response.json({
        results: [
          {
            id: crypto.randomUUID(),
            type: 'paragraph',
            has_children: true,
            paragraph: { rich_text: [] },
          },
        ],
        has_more: false,
        next_cursor: null,
      }),
    );
  });
  await expect(notionProvider.incrementalSync(h.input)).rejects.toThrow('notion_request_limit');
  expect(calls).toBe(1_000);
  expect(h.events).toHaveLength(0);
  expect(h.saved.size).toBe(0);
});
