import { createHash } from 'node:crypto';

import { z } from 'zod';

import { getEnv } from '#src/env.js';
import { notionTarget } from '#src/integrations/notion-webhooks.js';
import { ensureFreshOAuthTokens } from '#src/integrations/oauth-tokens.js';
import { providerFetch } from '#src/integrations/request.js';
import {
  defineResourceAccess,
  type ResourceAccessContext,
} from '#src/integrations/resource-access.js';
import { exactTargetSelections } from '#src/integrations/selection-policy.js';
import {
  ProviderAuthorizationError,
  type OAuthIntegrationProvider,
  type IntegrationEvent,
} from '#src/integrations/types.js';

const api = 'https://api.notion.com/v1';
const request = providerFetch('notion');
const version = '2026-03-11';
const MAX_REQUESTS_PER_RUN = 1_000;
class ExpiredNotionCursor extends Error {}
const uuid = z.uuid();
const text = z.array(z.object({ plain_text: z.string() }));
const property = z.object({
  type: z.string(),
  title: text.optional(),
  rich_text: text.optional(),
  date: z.object({ start: z.string(), end: z.string().nullable() }).nullable().optional(),
  status: z.object({ name: z.string() }).nullable().optional(),
  select: z.object({ name: z.string() }).nullable().optional(),
  multi_select: z.array(z.object({ name: z.string() })).optional(),
  people: z.array(z.object({ name: z.string().nullable().optional() })).optional(),
  number: z.number().nullable().optional(),
  checkbox: z.boolean().optional(),
});
const page = z.object({
  object: z.literal('page'),
  id: uuid,
  last_edited_time: z.iso.datetime({ offset: true }),
  in_trash: z.boolean().optional(),
  is_archived: z.boolean().optional(),
  parent: z.object({ data_source_id: uuid.optional() }),
  properties: z.record(z.string(), property),
});
const source = z.object({
  object: z.literal('data_source'),
  id: uuid,
  title: text,
  in_trash: z.boolean().optional(),
  is_archived: z.boolean().optional(),
});
const results = z.object({
  results: z.array(z.unknown()),
  has_more: z.boolean(),
  next_cursor: z.string().min(1).nullable(),
  request_status: z.object({ type: z.string() }).optional(),
});
const stored = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().nullable().optional(),
  workspace_id: uuid,
  bot_id: uuid,
  workspace_name: z.string().nullable().optional(),
});
const cursor = z.object({
  digest: z.string(),
  dataSourceId: uuid.nullable().optional(),
  parentLossGeneration: z.number().int().nonnegative().default(0),
  launchDigest: z.string().nullable(),
  baselineOnly: z.boolean().optional(),
  revision: z.string(),
  generation: z.number().int().nonnegative().default(0),
  unavailable: z.boolean().default(false),
});
const availability = z.object({
  workspaceId: uuid,
  botId: uuid,
  available: z.boolean(),
  generation: z.number().int().nonnegative(),
});
const checkpoint = z.object({
  historySince: z.string().optional(),
  since: z.string().optional(),
  next: z.string().optional(),
  latest: z.string().optional(),
});
function parseResponse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new Error('notion_invalid_response');
  return parsed.data;
}

async function jsonResponse(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw new Error('notion_invalid_json');
  }
}

const flatten = (value: z.infer<typeof text>) => value.map((part) => part.plain_text).join('');
const titleOf = (p: z.infer<typeof page>) =>
  flatten(Object.values(p.properties).find((field) => field.type === 'title')?.title ?? []) ||
  'Untitled page';
const credentials = () => {
  const { NOTION_CLIENT_ID: id, NOTION_CLIENT_SECRET: secret } = getEnv();
  if (!id || !secret) throw new Error('notion_oauth_unconfigured');
  return { id, secret };
};
async function exchange(fields: Record<string, string>) {
  const { id, secret } = credentials();
  const response = await request(api + '/oauth/token', {
    method: 'POST',
    headers: {
      'Notion-Version': version,
      'Content-Type': 'application/json',
      Authorization: 'Basic ' + Buffer.from(id + ':' + secret).toString('base64'),
    },
    body: JSON.stringify(fields),
  });
  if (!response.ok) {
    if (response.status === 400) {
      const error = z
        .object({ error: z.string().optional(), code: z.string().optional() })
        .safeParse(await response.json().catch(() => null));
      if (
        error.success &&
        (error.data.error === 'invalid_grant' || error.data.code === 'invalid_grant')
      )
        throw new ProviderAuthorizationError('notion');
    }
    throw new Error('Notion OAuth exchange failed: HTTP ' + String(response.status));
  }
  return parseResponse(stored, await jsonResponse(response));
}

function client(raw: unknown, account: string | null, ctx?: ResourceAccessContext) {
  let grant = stored.parse(raw);
  if (grant.bot_id !== account) throw new Error('notion_account_mismatch');
  let nextRequestAt = 0;
  let requestCount = 0;
  return async (
    path: string,
    body?: Record<string, unknown>,
    allowMissing = false,
  ): Promise<unknown> => {
    const send = async () => {
      if (requestCount++ >= MAX_REQUESTS_PER_RUN) throw new Error('notion_request_limit');
      // Notion allows an average of three requests per second per connection.
      const delay = nextRequestAt - Date.now();
      if (delay > 0) await Bun.sleep(delay);
      nextRequestAt = Date.now() + 340;
      return request(api + path, {
        method: body ? 'POST' : 'GET',
        headers: {
          'Notion-Version': version,
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + grant.access_token,
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    };
    let response = await send();
    if (response.status === 401 && grant.refresh_token && ctx) {
      const stale = grant.access_token;
      const forAccount = (current: Record<string, unknown>) => {
        const latest = stored.parse(current);
        if (latest.workspace_id !== grant.workspace_id || latest.bot_id !== account)
          throw new Error('notion_account_mismatch');
        return latest;
      };
      // Refresh only after a 401, and only if no other process already replaced the token.
      grant = await ensureFreshOAuthTokens(grant, ctx, {
        needsRefresh: (current) => current.access_token === stale,
        readStored: forAccount,
        refresh: async (latest) => {
          if (!latest.refresh_token) throw new ProviderAuthorizationError('notion');
          const fresh = await exchange({
            grant_type: 'refresh_token',
            refresh_token: latest.refresh_token,
          });
          if (fresh.workspace_id !== grant.workspace_id || fresh.bot_id !== account)
            throw new Error('notion_account_mismatch');
          return fresh;
        },
        withoutPersistence: 'refresh',
        persistUnchanged: true,
      });
      response = await send();
    }
    if (allowMissing && response.status === 404) return null;
    if (response.status === 401 || response.status === 403)
      throw new ProviderAuthorizationError('notion');
    if (response.status === 400 && body?.start_cursor) {
      const error = z
        .object({ code: z.literal('validation_error'), message: z.string() })
        .safeParse(await jsonResponse(response));
      if (error.success && /cursor/i.test(error.data.message))
        throw new ExpiredNotionCursor('notion_cursor_expired');
    }
    if (!response.ok) throw new Error('Notion read failed: HTTP ' + String(response.status));
    return jsonResponse(response);
  };
}
type Read = ReturnType<typeof client>;

function nextCursor(batch: z.infer<typeof results>, seen: Set<string>) {
  if (!batch.has_more) return undefined;
  if (!batch.next_cursor || seen.has(batch.next_cursor)) throw new Error('notion_invalid_cursor');
  seen.add(batch.next_cursor);
  return batch.next_cursor;
}

function resource(raw: unknown) {
  const p = page.safeParse(raw);
  if (p.success && !p.data.in_trash && !p.data.is_archived)
    return { kind: 'notion.page', externalId: p.data.id, label: titleOf(p.data) };
  const db = source.safeParse(raw);
  if (db.success && !db.data.in_trash && !db.data.is_archived)
    return {
      kind: 'notion.data_source',
      externalId: db.data.id,
      label: flatten(db.data.title) || 'Untitled database',
    };
  return null;
}

const block = z
  .object({ type: z.string(), id: uuid, has_children: z.boolean() })
  .catchall(z.unknown());
const content = z.object({
  rich_text: text.optional(),
  cells: z.array(text).optional(),
  checked: z.boolean().optional(),
  caption: text.optional(),
});
const comment = z.object({
  id: uuid,
  discussion_id: uuid,
  parent: z.union([z.object({ page_id: uuid }), z.object({ block_id: uuid })]),
  last_edited_time: z.iso.datetime({ offset: true }),
  created_by: z.object({ id: uuid }),
  display_name: z.object({ resolved_name: z.string().nullable() }).optional(),
  rich_text: text,
  original_content_deleted: z.boolean().optional(),
});
const commentState = z.record(
  uuid,
  z.object({ digest: z.string(), observed: z.number().int().nonnegative(), open: z.boolean() }),
);
async function openComments(read: Read, blockId: string) {
  const found: z.infer<typeof comment>[] = [];
  const seen = new Set<string>();
  let after: string | undefined;
  do {
    const params = new URLSearchParams({ block_id: blockId, page_size: '100' });
    if (after) params.set('start_cursor', after);
    const batch = parseResponse(results, await read('/comments?' + params.toString()));
    for (const raw of batch.results) {
      const item = parseResponse(comment, raw);
      const parentId = 'page_id' in item.parent ? item.parent.page_id : item.parent.block_id;
      if (parentId === blockId && !item.original_content_deleted) found.push(item);
    }
    after = nextCursor(batch, seen);
    if (!after && batch.request_status?.type === 'incomplete')
      throw new Error('notion_incomplete_comment_list');
  } while (after);
  return found;
}

// Page and database references are separate selectable resources. Never expand a
// synced block, linked page, or attachment into content outside the selection.
async function bodyText(read: Read, root: string) {
  const lines: string[] = [];
  const comments = await openComments(read, root);
  const visited = new Set<string>();
  async function walk(id: string) {
    if (visited.has(id)) throw new Error('notion_cyclic_block_tree');
    visited.add(id);
    const seen = new Set<string>();
    let after: string | undefined;
    do {
      const params = new URLSearchParams({ page_size: '100' });
      if (after) params.set('start_cursor', after);
      const batch = parseResponse(
        results,
        await read('/blocks/' + id + '/children?' + params.toString()),
      );
      for (const raw of batch.results) {
        const item = parseResponse(block, raw);
        if (
          ['child_page', 'child_database', 'synced_block', 'link_to_page', 'unsupported'].includes(
            item.type,
          )
        )
          continue;
        for (const entry of await openComments(read, item.id)) comments.push(entry);
        const value = parseResponse(content, item[item.type]);
        const line =
          value.cells?.map(flatten).join(' | ') ?? flatten(value.rich_text ?? value.caption ?? []);
        if (line)
          lines.push(value.checked === undefined ? line : (value.checked ? '[x] ' : '[ ] ') + line);
        if (item.has_children) await walk(item.id);
      }
      after = nextCursor(batch, seen);
      if (!after && batch.request_status?.type === 'incomplete')
        throw new Error('notion_incomplete_block_tree');
    } while (after);
  }
  await walk(root);
  return { body: lines.join('\n'), comments };
}

function fieldValue(field: z.infer<typeof property>) {
  switch (field.type) {
    case 'rich_text':
      return flatten(field.rich_text ?? []);
    case 'date':
      return [field.date?.start, field.date?.end].filter(Boolean).join(' – ');
    case 'select':
      return field.select?.name;
    case 'status':
      return field.status?.name;
    case 'multi_select':
      return field.multi_select?.map((option) => option.name).join(', ');
    case 'people':
      return field.people
        ?.map((person) => person.name)
        .filter(Boolean)
        .join(', ');
    case 'number':
      return field.number?.toString();
    case 'checkbox':
      return field.checkbox?.toString();
    default:
      return undefined;
  }
}

type SyncInput = Omit<Parameters<OAuthIntegrationProvider['incrementalSync']>[0], 'purpose'>;
async function sync({ integration, tokens, selections, ctx, target }: SyncInput) {
  const account = integration.externalAccountId;
  const read = client(tokens, account, ctx);
  const workspace = stored.parse(tokens).workspace_id;
  const wake = target?.surface?.split('/');
  if (
    (target?.triggeredBy === 'webhook' || wake?.[0] === 'notion.webhook') &&
    (wake?.[0] !== 'notion.webhook' || wake[1] !== workspace)
  )
    return;
  const parentLosses = new Map<string, number>();
  async function lastParentLoss(id: string) {
    const cached = parentLosses.get(id);
    if (cached !== undefined) return cached;
    const state = availability.safeParse(await ctx.loadCursor('notion.availability:' + id)).data;
    const loss =
      state?.workspaceId === workspace && state.botId === account
        ? state.generation - Number(state.available)
        : 0;
    parentLosses.set(id, loss);
    return loss;
  }
  const root = ctx;
  async function capture(id: string, parent?: string) {
    const ctx =
      root.forSource?.(parent ? 'notion.data_source' : 'notion.page', parent ?? id) ?? root;
    const key = 'notion.snapshot:' + id;
    const previous = cursor.safeParse(await ctx.loadCursor(key));
    const prior = previous.data;
    const externalId = workspace + ':page:' + id;
    const generation = prior?.generation ?? 0;
    async function observeUnavailable() {
      if (parent || !prior || prior.unavailable) return;
      await ctx.writeEvents([
        {
          provider: 'notion',
          externalObjectId: externalId,
          eventType: 'page.unavailable',
          eventClass: 'pulse',
          signalClass: 'pulse',
          occurredAt: new Date(),
          dedupKey: ['notion', integration.id, externalId, 'unavailable', generation].join(':'),
          contentText: 'The selected Notion page is no longer available.',
          extra: { notion: { page_id: id, launch_date: null } },
        },
      ]);
      await ctx.saveCursor(key, {
        ...prior,
        launchDigest: null,
        unavailable: true,
        generation: generation + 1,
      });
    }
    const raw = await read('/pages/' + id, undefined, true);
    const p = raw === null ? null : parseResponse(page, raw);
    if (p && (p.id !== id || (parent && p.parent.data_source_id !== parent))) return;
    if (!p || p.is_archived || p.in_trash) return observeUnavailable();

    const fields = Object.entries(p.properties).sort(([a], [b]) => a.localeCompare(b));
    const props = fields.map(([name, field]) => {
      const value = fieldValue(field);
      return value ? name + ': ' + value : null;
    });
    const title = titleOf(p);
    const { body, comments } = await bodyText(read, id);
    const contentText = [title, ...props, body].filter(Boolean).join('\n');
    const digest = createHash('sha256').update(contentText).digest('hex');
    // Confirm ancestry and revision after reading the block tree.
    const current = await read('/pages/' + id, undefined, true);
    if (!current) return observeUnavailable();
    const verified = parseResponse(page, current);
    if (parent && verified.parent.data_source_id !== parent) return;
    if (verified.in_trash || verified.is_archived) return observeUnavailable();
    if (verified.last_edited_time !== p.last_edited_time)
      throw new Error('notion_page_changed_during_capture');
    const commentKey = 'notion.comments:' + id;
    const commentStates = commentState.parse((await ctx.loadCursor(commentKey)) ?? {});
    const openIds = new Set<string>();
    const observations: IntegrationEvent[] = [];
    for (const item of comments) {
      openIds.add(item.id);
      if (ctx.historySince && Date.parse(item.last_edited_time) < Date.parse(ctx.historySince))
        continue;
      const value = flatten(item.rich_text);
      const fingerprint = createHash('sha256')
        .update(JSON.stringify([item.last_edited_time, value]))
        .digest('hex');
      const old = commentStates[item.id];
      if (old?.open && old.digest === fingerprint) continue;
      const observed = (old?.observed ?? 0) + 1;
      observations.push({
        provider: 'notion',
        externalObjectId: workspace + ':comment:' + item.id,
        externalEventId: item.last_edited_time,
        eventType: 'comment.snapshot',
        occurredAt: new Date(item.last_edited_time),
        eventClass: 'communication',
        signalClass: 'communication',
        actor: {
          externalId: item.created_by.id,
          ...(item.display_name?.resolved_name ? { name: item.display_name.resolved_name } : {}),
        },
        dedupKey: ['notion', integration.id, id, item.id, observed, fingerprint].join(':'),
        contentText: value || 'Notion comment without text.',
        extra: {
          url:
            'https://www.notion.so/' + id.replaceAll('-', '') + '#' + item.id.replaceAll('-', ''),
          notion: {
            page_id: id,
            data_source_id: parent ?? null,
            comment_id: item.id,
            discussion_id: item.discussion_id,
          },
        },
      });
      commentStates[item.id] = { digest: fingerprint, observed, open: true };
    }
    for (const [commentId, state] of Object.entries(commentStates)) {
      if (!state.open || openIds.has(commentId)) continue;
      state.open = false;
      observations.push({
        provider: 'notion',
        externalObjectId: workspace + ':comment:' + commentId,
        eventType: 'comment.unavailable',
        eventClass: 'pulse',
        signalClass: 'pulse',
        occurredAt: new Date(),
        dedupKey: ['notion', integration.id, id, commentId, state.observed, 'unavailable'].join(
          ':',
        ),
        contentText: 'This Notion comment is no longer listed as open.',
        extra: { notion: { page_id: id, data_source_id: parent ?? null, comment_id: commentId } },
      });
    }
    if (observations.length) {
      await ctx.writeEvents(observations);
      await ctx.saveCursor(commentKey, commentStates);
    }
    const baselineOnly =
      !!ctx.historySince && Date.parse(p.last_edited_time) < Date.parse(ctx.historySince);
    const dataSourceId = verified.parent.data_source_id ?? null;
    const parentLossGeneration = dataSourceId ? await lastParentLoss(dataSourceId) : 0;
    // A successful read after parent loss witnesses this page again, even if its contents are identical.
    const revalidated =
      prior &&
      parentLossGeneration > 0 &&
      (prior.dataSourceId !== dataSourceId || prior.parentLossGeneration !== parentLossGeneration);
    if (
      prior &&
      (!prior.baselineOnly || baselineOnly) &&
      !prior.unavailable &&
      !revalidated &&
      prior.digest === digest
    ) {
      if (prior.revision !== p.last_edited_time || prior.dataSourceId !== dataSourceId)
        await ctx.saveCursor('notion.snapshot:' + id, {
          ...prior,
          dataSourceId,
          parentLossGeneration,
          revision: p.last_edited_time,
        });
      return;
    }
    const dates = fields.filter(
      ([name, field]) => name.trim().toLowerCase() === 'launch date' && field.type === 'date',
    );
    const date = dates.length === 1 ? dates[0]?.[1].date : null;
    const launch = date && !date.end ? date.start : null;
    const launchDigest = launch ? createHash('sha256').update(launch).digest('hex') : null;
    const changed =
      previous.success &&
      previous.data.launchDigest !== null &&
      launchDigest !== null &&
      previous.data.launchDigest !== launchDigest;
    const snapshotGeneration = revalidated ? generation + 1 : generation;
    const event: IntegrationEvent = {
      provider: 'notion',
      externalObjectId: externalId,
      externalEventId: p.last_edited_time,
      eventType: 'page.snapshot',
      eventClass: 'artifact',
      signalClass: 'finding',
      occurredAt: new Date(p.last_edited_time),
      dedupKey: [
        'notion',
        integration.id,
        externalId,
        snapshotGeneration,
        p.last_edited_time,
        digest,
      ].join(':'),
      contentText,
      objectMap: {
        type: 'document',
        externalId,
        canonicalName: title,
        url: 'https://www.notion.so/' + id.replaceAll('-', ''),
      },
      extra: {
        notion: {
          page_id: id,
          data_source_id: parent ?? null,
          launch_date: launch,
          launch_date_changed: changed,
        },
      },
    };
    if (!baselineOnly) await ctx.writeEvents([event]);
    await ctx.saveCursor('notion.snapshot:' + id, {
      digest,
      dataSourceId,
      launchDigest,
      ...(baselineOnly && { baselineOnly }),
      parentLossGeneration,
      generation: snapshotGeneration,
      unavailable: false,
      revision: p.last_edited_time,
    });
  }
  if (target?.resourceType === 'notion.changed_page') {
    const id = uuid.parse(target.externalId);
    if (selections.some((s) => s.kind === 'notion.page' && s.externalId === id)) {
      await capture(id);
    } else {
      const prior = cursor.safeParse(await ctx.loadCursor('notion.snapshot:' + id)).data;
      const parent = uuid.safeParse(wake?.[3]).data ?? prior?.dataSourceId;
      if (
        parent &&
        selections.some((s) => s.kind === 'notion.data_source' && s.externalId === parent)
      ) {
        // The row may have moved since its last observation. Check its current parent before reading properties and comments.
        const raw = await read('/pages/' + id + '?filter_properties=title', undefined, true);
        const current = z
          .object({ id: uuid, parent: z.object({ data_source_id: uuid.optional() }) })
          .safeParse(raw);
        if (current.data?.id === id && current.data.parent.data_source_id === parent)
          await capture(id, parent);
      }
    }
    return;
  }
  for (const selection of selections) {
    const ctx = root.forSource?.(selection.kind, selection.externalId) ?? root;
    const id = uuid.parse(selection.externalId);
    const key = selection.kind + ':' + id;
    if (selection.kind === 'notion.page') {
      await capture(id);
      await ctx.saveCursor(key, {});
      continue;
    }
    if (selection.kind !== 'notion.data_source') throw new Error('notion_unknown_selection');
    const availabilityKey = 'notion.availability:' + id;
    const last = availability.safeParse(await ctx.loadCursor(availabilityKey)).data;
    const priorState = last?.workspaceId === workspace && last.botId === account ? last : undefined;
    const raw = await read('/data_sources/' + id, undefined, true);
    const dataSource = raw === null ? null : parseResponse(source, raw);
    if (dataSource && dataSource.id !== id) throw new Error('notion_data_source_mismatch');
    const available = Boolean(dataSource && !dataSource.in_trash && !dataSource.is_archived);
    if (priorState?.available !== available) {
      const generation = (priorState?.generation ?? 0) + 1;
      if (priorState || !available) {
        const eventType = available ? 'data_source.available' : 'data_source.unavailable';
        await ctx.writeEvents([
          {
            provider: 'notion',
            externalObjectId: workspace + ':data_source:' + id,
            eventType,
            eventClass: 'pulse',
            signalClass: 'pulse',
            occurredAt: new Date(),
            contentText: available
              ? 'The selected Notion data source is available again.'
              : 'The selected Notion data source is no longer available.',
            dedupKey: ['notion', integration.id, id, eventType, generation].join(':'),
            extra: { notion: { data_source_id: id } },
          },
        ]);
      }
      parentLosses.set(id, generation - Number(available));
      await ctx.saveCursor(availabilityKey, {
        workspaceId: workspace,
        botId: account,
        available,
        generation,
      });
    }
    if (!available) {
      await ctx.saveCursor(key, {});
      continue;
    }
    const saved = checkpoint.parse((await ctx.loadCursor(key)) ?? {});
    const prior = saved.historySince === ctx.historySince ? saved : {};
    // Comments can change without advancing a row's last_edited_time. A new recovery pass visits every row.
    let since = prior.next || prior.latest ? prior.since : undefined;
    let next = prior.next;
    let latest = prior.latest ?? since;
    const seen = new Set<string>();
    if (next) seen.add(next);
    for (;;) {
      let batch: z.infer<typeof results>;
      try {
        batch = parseResponse(
          results,
          await read('/data_sources/' + id + '/query', {
            page_size: 25,
            sorts: [{ timestamp: 'last_edited_time', direction: 'ascending' }],
            ...(since
              ? {
                  filter: {
                    timestamp: 'last_edited_time',
                    last_edited_time: { on_or_after: since },
                  },
                }
              : {}),
            ...(next ? { start_cursor: next } : {}),
          }),
        );
      } catch (error) {
        if (!(error instanceof ExpiredNotionCursor) || !next) throw error;
        next = undefined;
        since = latest;
        seen.clear();
        continue;
      }
      for (const raw of batch.results) {
        if (source.safeParse(raw).success) continue;
        const p = parseResponse(page, raw);
        if (p.parent.data_source_id !== id) continue;
        await capture(p.id, id);
        if (!latest || Date.parse(p.last_edited_time) > Date.parse(latest))
          latest = p.last_edited_time;
      }
      next = nextCursor(batch, seen);
      // A capped query can return has_more=false. Start a fresh query from the
      // inclusive boundary so rows with equal edit timestamps are replayed.
      const capped = !next && batch.request_status?.type === 'incomplete';
      if (capped) {
        if (!latest || since === latest)
          throw new Error('notion_query_limit_at_single_timestamp_select_smaller_sources');
        since = latest;
        seen.clear();
      }
      if (!capped && !next) {
        await ctx.saveCursor(key, {});
        break;
      }
      if (ctx.saveCursorWithContinuations) {
        await ctx.saveCursorWithContinuations(
          key,
          { since, next, latest, ...(ctx.historySince && { historySince: ctx.historySince }) },
          [{ resourceType: selection.kind, externalId: id }],
        );
        break;
      }
    }
  }
  return undefined;
}

export const notionProvider: OAuthIntegrationProvider = {
  id: 'notion',
  displayLabel: 'Notion',
  syncSelectionPolicy: {
    recovery: 'per_resource',
    resolveTarget(selections, target) {
      if (target.resourceType === 'notion.changed_page')
        return selections.filter(
          (s) =>
            s.kind === 'notion.data_source' ||
            (s.kind === 'notion.page' && s.externalId === target.externalId),
        );
      return exactTargetSelections(selections, target);
    },
  },
  handleWebhook({ integration, payload }) {
    const hint = notionTarget.parse(payload);
    const rows = hint.changedRows;
    const parent = rows ? hint.externalId : hint.parentDataSourceId;
    const surface = ['notion.webhook', hint.workspaceId, hint.eventId, parent ?? ''].join('/');
    return Promise.resolve({
      events: [],
      syncTaskDisposition: 'handled',
      syncTasks: (rows ?? [hint.externalId]).map((externalId) => ({
        integrationId: integration.id,
        teamId: integration.teamId,
        triggeredBy: 'webhook',
        resourceType: rows ? 'notion.changed_page' : hint.resourceType,
        externalId,
        surface,
      })),
    });
  },
  startOAuth({ redirectUri, state }) {
    if (!getEnv().NOTION_WEBHOOK_VERIFICATION_TOKEN) throw new Error('notion_webhook_unconfigured');
    const url = new URL('https://api.notion.com/v1/oauth/authorize');
    url.search = new URLSearchParams({
      client_id: credentials().id,
      owner: 'user',
      response_type: 'code',
      redirect_uri: redirectUri,
      state,
    }).toString();
    return Promise.resolve({ authorizeUrl: url.toString() });
  },
  async handleOAuthCallback({ code, redirectUri }) {
    const grant = await exchange({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
    });
    return {
      externalAccountId: grant.bot_id,
      displayName: grant.workspace_name ?? 'Notion workspace',
      scopes: [],
      tokens: grant,
    };
  },
  ...defineResourceAccess({
    async browseResources(identity, tokens, ctx) {
      const read = client(tokens, identity.externalAccountId, ctx);
      const found = [];
      const seen = new Set<string>();
      let after: string | undefined;
      do {
        const batch = parseResponse(
          results,
          await read('/search', {
            page_size: 100,
            ...(ctx?.query ? { query: ctx.query } : {}),
            ...(after ? { start_cursor: after } : {}),
          }),
        );
        for (const raw of batch.results) {
          const row = resource(raw);
          if (row) found.push(row);
        }
        after = nextCursor(batch, seen);
      } while (after);
      return found;
    },
    async validateResourceSelections(identity, tokens, selections, ctx) {
      const read = client(tokens, identity.externalAccountId, ctx);
      const found = [];
      for (const { kind, externalId } of selections) {
        if (
          !uuid.safeParse(externalId).success ||
          !['notion.page', 'notion.data_source'].includes(kind)
        )
          continue;
        const row = resource(
          await read(
            (kind === 'notion.page' ? '/pages/' : '/data_sources/') + externalId,
            undefined,
            true,
          ),
        );
        if (row?.externalId === externalId && row.kind === kind) found.push(row);
      }
      return found;
    },
  }),
  backfill: sync,
  incrementalSync: sync,
};
