import { createHmac } from 'node:crypto';

import { expect, vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';

import type {
  IntegrationEvent,
  IntegrationRow,
  SyncContext,
  WebhookSubscription,
} from '#src/integrations/types.js';

await vi.mock(
  import.meta.resolve('#src/http/external-fetch.js'),
  async () => ({
    ...(await import('#src/http/external-fetch.js')),
    externalFetch: (input: string | URL, init?: RequestInit) => globalThis.fetch(input, init),
  }),
  () => import('#src/http/external-fetch.js'),
);
const { granolaProvider, granolaEvents, granolaFolderCovered } =
  await import('#src/integrations/providers/granola.js');
const { granolaNote, granolaParse, getGranolaTranscript, listGranolaFolders } =
  await import('#src/integrations/granola-api.js');
const { verifyGranolaSignature, provisionGranolaWebhooks } =
  await import('#src/integrations/granola-webhooks.js');
const { resetEnvForTests } = await import('#src/env.js');
const { decryptSecret, resetSecretsKeyCacheForTests } = await import('#src/crypto/secrets.js');
const tokens = {
  apiKey: 'synthetic-test-key',
  keyType: 'personal',
  scopes: ['personal', 'public'],
};
const root = { id: 'fol_root', name: 'Selected', parent_folder_id: null };
const child = { id: 'fol_child', name: 'Child', parent_folder_id: root.id };
const other = { id: 'fol_other', name: 'Other', parent_folder_id: null };
const note = {
  id: 'not_example',
  title: 'Synthetic meeting',
  owner: { name: 'Ada', email: 'ada@example.test' },
  attendees: [],
  created_at: '2026-11-20T10:00:00Z',
  updated_at: '2026-11-21T10:00:00Z',
  deleted_at: null,
  web_url: 'https://notes.granola.ai/d/example',
  calendar_event: null,
  folder_membership: [child],
  summary_text: 'Decision: ship the prototype.',
  summary_markdown: null,
  private_notes_text: 'SECRET_PRIVATE_NOTE',
  private_notes_markdown: 'SECRET_PRIVATE_MARKDOWN',
  attachments: [{ url: 'https://example.test/SECRET_ATTACHMENT' }],
};
const integration = {
  id: 'integration',
  teamId: 'team',
  provider: 'granola',
  visibilityDefault: 'team',
  connectedByUserId: 'owner',
  visibilityDefaultUserIds: null,
} as IntegrationRow;
const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));
function context(cutoff = '2026-11-01T00:00:00.000Z') {
  const states = new Map<string, unknown>([['granola.folder:fol_root', { createdAfter: cutoff }]]);
  const events: IntegrationEvent[] = [];
  const ctx: SyncContext = {
    loadCursor: (key) => Promise.resolve(states.get(key)),
    saveCursor: (key, value) => {
      states.set(key, value);
      return Promise.resolve();
    },
    writeEvents: (items) => {
      events.push(...items);
      return Promise.resolve([]);
    },
    persistTokens: vi.fn().mockResolvedValue(undefined),
    recordAudit: vi.fn().mockResolvedValue(undefined),
  };
  return { states, events, ctx };
}

beforeEach(() => {
  vi.stubEnv('DATABASE_URL', 'postgres://test:test@localhost/test');
  vi.stubEnv('AUTH_URL', 'https://timeline.example.test');
  vi.stubEnv('SECRETS_ENCRYPTION_KEY', Buffer.alloc(32, 7).toString('base64'));
  resetEnvForTests();
  resetSecretsKeyCacheForTests();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetEnvForTests();
  resetSecretsKeyCacheForTests();
});

describe('Granola capture', () => {
  it('bounds folder and transcript pagination without returning partial data', async () => {
    for (const kind of ['folders', 'transcript']) {
      let calls = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(() => json({ [kind]: [], hasMore: true, cursor: `page-${++calls}` })),
      );
      const result =
        kind === 'folders' ? listGranolaFolders(tokens) : getGranolaTranscript(tokens, note.id);
      await expect(result).rejects.toThrow('granola_pagination_limit');
      expect(calls).toBe(100);
    }
  });

  it('rejects cursor cycles across separate continuation jobs', async () => {
    let page = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string | URL) =>
        String(url).includes('/folders?')
          ? json({ folders: [root], hasMore: false, cursor: null })
          : json({ notes: [], hasMore: true, cursor: ['A', 'B', 'A'][page++] }),
      ),
    );
    const { ctx, states } = context();
    const input = {
      integration,
      tokens,
      ctx,
      selections: [{ kind: 'granola.folder', externalId: root.id }],
    };
    await granolaProvider.incrementalSync(input);
    await granolaProvider.incrementalSync(input);
    await expect(granolaProvider.incrementalSync(input)).rejects.toThrow(
      'granola_invalid_pagination',
    );
    expect(states.get('granola.folder:fol_root')).toMatchObject({ cursor: 'B' });
  });

  it('keeps private notes and attachments out of immutable evidence and detects revisions', () => {
    const parsed = granolaParse(granolaNote, note);
    const events = granolaEvents(parsed, 'Transcript evidence', integration);
    expect(events.map((event) => event.eventType)).toEqual([
      'meeting.summary',
      'meeting.transcript',
    ]);
    expect(JSON.stringify(events)).not.toContain('SECRET');
    expect(granolaEvents(parsed, 'Transcript evidence', integration)).toEqual(events);
    expect(
      granolaEvents({ ...parsed, summary_text: 'Changed' }, 'Transcript evidence', integration)[0]
        ?.dedupKey,
    ).not.toBe(events[0]?.dedupKey);
    expect(events[0]?.extra?.url).toBe(note.web_url);
    expect(granolaEvents({ ...parsed, deleted_at: note.updated_at }, null, integration)).toEqual(
      [],
    );
  });

  it('captures descendant notes, resumes pagination and preserves the activation cutoff', async () => {
    const seen: URL[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL) => {
        const url = new URL(String(input));
        seen.push(url);
        if (url.pathname.endsWith('/folders'))
          return json({ folders: [root, child, other], hasMore: false, cursor: null });
        if (url.pathname.endsWith('/notes'))
          return json({
            notes: [note],
            hasMore: !url.searchParams.has('cursor'),
            cursor: url.searchParams.has('cursor') ? null : 'page2',
          });
        if (url.pathname.endsWith('/transcript')) return json({ code: 'FORBIDDEN' }, 403);
        return json(note);
      }),
    );
    const { ctx, events, states } = context();
    const input = {
      integration,
      tokens,
      selections: [{ kind: 'granola.folder', externalId: root.id }],
      ctx,
    };
    const first = await granolaProvider.backfill(input);
    expect(first?.continuations).toEqual([{ resourceType: 'granola.folder', externalId: root.id }]);
    await granolaProvider.incrementalSync(input);
    expect(events).toHaveLength(2);
    expect(events[0]?.dedupKey).toBe(events[1]?.dedupKey);
    expect(events[0]?.contentText).toContain('summary-only');
    expect(events[0]?.extra?.granola_selected_folders).toEqual([root.id]);
    expect(states.get('granola.folder:fol_root')).toMatchObject({
      createdAfter: '2026-11-01T00:00:00.000Z',
    });
    expect(
      seen
        .filter((url) => url.pathname.endsWith('/notes'))
        .every((url) => url.searchParams.get('created_after') === '2026-11-01T00:00:00.000Z'),
    ).toBe(true);
  });

  it('does not fetch transcripts for unselected or pre-cutoff notes, and fails closed without a cutoff', async () => {
    let current = {
      ...note,
      folder_membership: note.folder_membership as {
        id: string;
        name: string;
        parent_folder_id: string | null;
      }[],
    };
    const fetch = vi.fn((input: string | URL) =>
      String(input).includes('/folders?')
        ? json({ folders: [root, child, other], hasMore: false, cursor: null })
        : json(current),
    );
    vi.stubGlobal('fetch', fetch);
    const { ctx, events, states } = context('2026-11-22T00:00:00.000Z');
    const input = {
      integration,
      tokens,
      selections: [{ kind: 'granola.folder', externalId: root.id }],
      ctx,
      target: {
        resourceType: 'granola.note',
        externalId: note.id,
        triggeredBy: 'webhook' as const,
      },
    };
    await granolaProvider.incrementalSync(input);
    states.set('granola.folder:fol_root', { createdAfter: '2026-11-01T00:00:00.000Z' });
    current = { ...note, folder_membership: [other] };
    await granolaProvider.incrementalSync(input);
    expect(events).toEqual([]);
    expect(fetch.mock.calls.some(([url]) => String(url).includes('/transcript'))).toBe(false);
    states.clear();
    await expect(granolaProvider.incrementalSync(input)).rejects.toThrow(
      'granola_invalid_response',
    );
    expect(granolaFolderCovered(child.id, new Set([root.id]), [root, child])).toBe(true);
    expect(granolaFolderCovered(other.id, new Set([root.id]), [root, child, other])).toBe(false);
  });

  it('continues selected folder capture when another folder loses access', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith('/folders'))
          return json({ folders: [root, child], hasMore: false, cursor: null });
        if (path.endsWith('/notes')) return json({ notes: [note], hasMore: false, cursor: null });
        if (path.endsWith('/transcript')) return json({ code: 'FORBIDDEN' }, 403);
        return json(note);
      }),
    );
    const { ctx, events } = context();
    const result = await granolaProvider.incrementalSync({
      integration,
      tokens,
      ctx,
      selections: [
        { kind: 'granola.folder', externalId: 'fol_revoked' },
        { kind: 'granola.folder', externalId: root.id },
      ],
    });
    expect(events).toHaveLength(1);
    expect(result?.partialFailures).toEqual([
      { resource: 'granola.folder:fol_revoked', error: 'Granola folder access revoked' },
    ]);
  });

  it('restarts rejected cursors without broadening the consented history window', async () => {
    const urls: URL[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL) => {
        const url = new URL(String(input));
        urls.push(url);
        if (url.pathname.endsWith('/folders'))
          return json({ folders: [root], hasMore: false, cursor: null });
        return url.searchParams.has('cursor')
          ? json({}, 400)
          : json({ notes: [], hasMore: false, cursor: null });
      }),
    );
    const { ctx, states } = context();
    states.set('granola.folder:fol_root', {
      createdAfter: '2026-11-01T00:00:00.000Z',
      cursor: 'expired',
      inventory: true,
    });
    await granolaProvider.incrementalSync({
      integration,
      tokens,
      selections: [{ kind: 'granola.folder', externalId: root.id }],
      ctx,
    });
    const requests = urls.filter((url) => url.pathname.endsWith('/notes'));
    expect(requests).toHaveLength(2);
    expect(
      requests.every((url) => url.searchParams.get('created_after') === '2026-11-01T00:00:00.000Z'),
    ).toBe(true);
    expect(states.get('granola.folder:fol_root')).not.toHaveProperty('cursor');
  });

  it('retains identified speakers and distinguishes transcript restrictions from account failures', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        json({
          transcript: [
            {
              text: 'Synthetic statement',
              speaker: {
                source: 'speaker',
                attribution: 'them',
                diarization_label: 'Speaker A',
                name: 'Synthetic Ada',
              },
              start_time: '2026-11-20T10:00:00Z',
              end_time: '2026-11-20T10:01:00Z',
            },
          ],
          hasMore: false,
          cursor: null,
        }),
      ),
    );
    expect(await getGranolaTranscript(tokens, note.id)).toContain(
      'Synthetic Ada: Synthetic statement',
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(() => json({ code: 'FORBIDDEN' }, 403)),
    );
    expect(await getGranolaTranscript(tokens, note.id)).toBeNull();
    for (const code of [
      'IP_ALLOWLIST_DENIED',
      'ACCOUNT_SUSPENDED',
      'SUBSCRIPTION_INACTIVE',
      'UNRECOGNIZED_ERROR',
    ]) {
      vi.stubGlobal(
        'fetch',
        vi.fn(() => json({ code, message: 'SECRET_PROVIDER_DETAIL' }, 403)),
      );
      await expect(getGranolaTranscript(tokens, note.id)).rejects.toThrow('Granola HTTP 403');
    }
  });

  it('reads every transcript page, but does not turn rate failures into summary-only success', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string | URL) => {
        const last = String(url).includes('cursor=next');
        return json({
          transcript: [
            {
              text: last ? 'Second passage' : 'First passage',
              speaker: { source: 'microphone', diarization_label: 'Speaker A' },
              start_time: '2026-11-20T10:00:00Z',
              end_time: '2026-11-20T10:01:00Z',
            },
          ],
          hasMore: !last,
          cursor: last ? null : 'next',
        });
      }),
    );
    expect(await getGranolaTranscript(tokens, note.id)).toContain('Second passage');
    vi.stubGlobal(
      'fetch',
      vi.fn(() => json({}, 500)),
    );
    await expect(getGranolaTranscript(tokens, note.id)).rejects.toThrow('Granola HTTP 500');
  });
});

describe('Granola webhook security and lifecycle', () => {
  it('requires an authentic raw body, current timestamp and the endpoint secret', () => {
    const secret = `whsec_${Buffer.alloc(32, 4).toString('base64')}`;
    const body = JSON.stringify({ note_id: note.id });
    const now = Date.now();
    const timestamp = String(Math.floor(now / 1000));
    const signed = createHmac('sha256', Buffer.from(secret.slice(6), 'base64'))
      .update(`delivery.${timestamp}.${body}`)
      .digest('base64');
    const headers = new Headers({
      'webhook-id': 'delivery',
      'webhook-timestamp': timestamp,
      'webhook-signature': `v1,${signed}`,
    });
    expect(verifyGranolaSignature(body, headers, secret, now)).toBe(true);
    expect(verifyGranolaSignature(`${body} `, headers, secret, now)).toBe(false);
    expect(verifyGranolaSignature(body, headers, secret, now + 301_000)).toBe(false);
    expect(
      verifyGranolaSignature(body, headers, `whsec_${Buffer.alloc(32, 5).toString('base64')}`, now),
    ).toBe(false);
  });

  it('persists encrypted signing secrets, reuses endpoints, and never creates an unfiltered endpoint', async () => {
    const persisted: WebhookSubscription[] = [];
    let remote: { id: string; url: string; enabled: boolean }[] = [];
    const methods: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string | URL, init?: RequestInit) => {
        const method = init?.method ?? 'GET';
        methods.push(method);
        if (method === 'GET') return json({ webhook_endpoints: remote });
        if (method === 'DELETE') {
          remote = [];
          return Promise.resolve(new Response(null, { status: 204 }));
        }
        const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
          url: string;
          folder_ids: string[];
        };
        expect(body.folder_ids.length).toBeGreaterThan(0);
        if (method === 'PATCH') return json(remote[0]);
        remote = [{ id: 'whe_example', url: body.url, enabled: true }];
        return json({ ...remote[0], signing_secret: 'whsec_c3ludGhldGljLXNlY3JldA==' });
      }),
    );
    const input = {
      integration,
      tokens,
      selections: [{ kind: 'granola.folder', externalId: root.id }],
      ctx: {
        persistTokens: vi.fn().mockResolvedValue(undefined),
        persistWebhookSubscription: (subscription: WebhookSubscription) => {
          persisted.push(subscription);
          return Promise.resolve();
        },
      },
    };
    const subscriptions = await provisionGranolaWebhooks(input);
    const secret = persisted[0]?.signingSecret;
    expect(secret).toBeDefined();
    if (!secret) throw new Error('missing encrypted secret');
    expect(decryptSecret(secret).toString()).toBe('whsec_c3ludGhldGljLXNlY3JldA==');
    await provisionGranolaWebhooks({ ...input, existingSubscriptions: subscriptions });
    expect(methods.filter((method) => method === 'POST')).toHaveLength(1);
    expect(methods).toContain('PATCH');
    await provisionGranolaWebhooks({ ...input, selections: [] });
    expect(remote).toEqual([]);
    expect(methods.filter((method) => method === 'POST')).toHaveLength(1);
  });
});
