import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { beforeEach, describe, it } from 'bun:test';
/**
 * Route-handler tests for `/api/timeline`. Shared timeline scope tests own
 * database visibility semantics; this route owns auth, active-team scoping,
 * query parsing, cache inputs, response shaping, author hydration, and audio
 * URL signing behavior.
 */

const fakes = vi.hoisted(() => ({
  fakeAuth: vi.fn(),
  fakeResolveActiveTeam: vi.fn(),
  fakeRequireMembership: vi.fn(),
  fakeGetCalendarSettings: vi.fn(),
  fakeListEvents: vi.fn(),
  fakeListEventsForMomentLookup: vi.fn(),
  fakeListEventsPage: vi.fn(),
  fakeGetEventsByIds: vi.fn(),
  fakeListImpactItems: vi.fn(),
  fakeListArtifactClusters: vi.fn(),
  fakeListMomentPresentations: vi.fn(),
  fakeRequireRedisQueue: vi.fn(),
  fakeEnqueueTimelineMomentPresentationJob: vi.fn(),
  fakeCacheKey: vi.fn((parts: unknown[]) => `cache:${parts.map((p) => String(p)).join('|')}`),
  fakeCachedJson: vi.fn((_key: string, _ttl: number, load: () => unknown) => load()),
  fakeGetS3PresignClient: vi.fn(),
  fakeGetAudioBucket: vi.fn(),
  fakeGetSignedGetObjectUrl: vi.fn(),
  fakeListTimelineCapturedFilesByEventId: vi.fn(),
  fakeIsPinnedMany: vi.fn(),
  fakeDbSelect: vi.fn(),
  fakeListMomentsPage: vi.fn(),
  fakeListMomentEventIds: vi.fn(),
  fakeGetMomentsByPublicIds: vi.fn(),
  fakeGetMomentForEvent: vi.fn(),
}));

await vi.mock(
  import.meta.resolve('@/lib/auth'),
  () => ({ auth: fakes.fakeAuth }),
  () => import('@/lib/auth'),
);
await vi.mock(
  import.meta.resolve('@/lib/active-team'),
  () => ({ resolveActiveTeam: fakes.fakeResolveActiveTeam }),
  () => import('@/lib/active-team'),
);
await vi.mock(
  import.meta.resolve('@/lib/db'),
  () => ({ db: { select: fakes.fakeDbSelect } }),
  () => import('@/lib/db'),
);
await vi.mock(
  import.meta.resolve('@/lib/queue'),
  () => ({ requireRedisQueue: fakes.fakeRequireRedisQueue }),
  () => import('@/lib/queue'),
);
await vi.mock(
  import.meta.resolve('@/lib/timeline-captured-files'),
  () => ({
    listTimelineCapturedFilesByEventId: fakes.fakeListTimelineCapturedFilesByEventId,
  }),
  () => import('@/lib/timeline-captured-files'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/cache'),
  () => ({
    cacheKey: fakes.fakeCacheKey,
    cachedJson: fakes.fakeCachedJson,
  }),
  () => import('@timeline/shared/cache'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/s3'),
  () => ({
    getAudioBucket: fakes.fakeGetAudioBucket,
    getS3PresignClient: fakes.fakeGetS3PresignClient,
    getSignedGetObjectUrl: fakes.fakeGetSignedGetObjectUrl,
  }),
  () => import('@timeline/shared/s3'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/team-scope'),
  () => ({
    withTeam: () => ({
      requireMembership: fakes.fakeRequireMembership,
      calendar: {
        getCalendarSettings: fakes.fakeGetCalendarSettings,
      },
      pins: { isPinnedMany: fakes.fakeIsPinnedMany },
      timeline: {
        listEvents: fakes.fakeListEvents,
        listEventsForMomentLookup: fakes.fakeListEventsForMomentLookup,
        listEventsPage: fakes.fakeListEventsPage,
        getEventsByIds: fakes.fakeGetEventsByIds,
        listImpactItems: fakes.fakeListImpactItems,
        listArtifactClusters: fakes.fakeListArtifactClusters,
        listMomentPresentations: fakes.fakeListMomentPresentations,
        listMomentsPage: fakes.fakeListMomentsPage,
        listMomentEventIds: fakes.fakeListMomentEventIds,
        getMomentsByPublicIds: fakes.fakeGetMomentsByPublicIds,
        getMomentForEvent: fakes.fakeGetMomentForEvent,
      },
    }),
  }),
  () => import('@timeline/shared/team-scope'),
);

const { GET } = await import('./route.js');

const TEAM_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const AUTHOR_ID = '33333333-3333-4333-8333-333333333333';

function request(path = '/api/timeline'): Request {
  return new Request(`https://timeline.test${path}`);
}

function event(overrides: Record<string, unknown> = {}) {
  return {
    id: 'event-1',
    teamId: TEAM_ID,
    authorUserId: AUTHOR_ID,
    source: 'web',
    contentText: 'Launch note',
    contentAudioUrl: null,
    occurredAt: new Date('2026-06-01T10:00:00.000Z'),
    createdAt: new Date('2026-06-01T10:00:00.000Z'),
    visibility: 'team',
    visibilityUserIds: null,
    visibilityOwnerUserId: null,
    sourceMetadata: {},
    ...overrides,
  };
}

function momentRow(overrides: Record<string, unknown> = {}) {
  return {
    id: '77777777-7777-4777-8777-777777777777',
    momentKey: 'chat:telegram:chat-a:s:event-1',
    kind: 'conversation',
    eventClass: 'communication',
    visualWeight: 'standard',
    source: 'telegram',
    sourceLabel: 'Telegram',
    actorLabel: 'Taylor',
    contextLabel: 'Launch chat',
    deterministicTitle: 'Can we ship Friday?',
    deterministicSubtitle: 'Launch chat · 2 messages',
    deterministicPreview: 'Yes, after QA.',
    aiTitle: null,
    aiSummary: null,
    startedAt: new Date('2026-06-01T10:00:00.000Z'),
    endedAt: new Date('2026-06-01T10:05:00.000Z'),
    eventCount: 2,
    metadata: { family: 'chat_session' },
    ...overrides,
  };
}

function mockAuthorRows(rows: unknown[]): void {
  fakes.fakeDbSelect.mockReturnValue({
    from: vi.fn(() => ({
      where: vi.fn(() => Promise.resolve(rows)),
    })),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  fakes.fakeCachedJson.mockImplementation((_key, _ttl, load) => load());
  fakes.fakeAuth.mockResolvedValue({ user: { id: USER_ID } });
  fakes.fakeResolveActiveTeam.mockResolvedValue({
    active: { teamId: TEAM_ID, teamName: 'Timeline E2E' },
  });
  fakes.fakeRequireMembership.mockResolvedValue('member');
  fakes.fakeGetCalendarSettings.mockResolvedValue({ defaultTimezone: 'Europe/Helsinki' });
  fakes.fakeIsPinnedMany.mockResolvedValue({});
  fakes.fakeListEvents.mockResolvedValue([]);
  fakes.fakeListEventsForMomentLookup.mockResolvedValue([]);
  fakes.fakeListEventsPage.mockResolvedValue({ items: [event()], nextCursor: 'next-page' });
  fakes.fakeGetEventsByIds.mockResolvedValue([]);
  fakes.fakeListImpactItems.mockResolvedValue({
    'event-1': [{ kind: 'task', label: 'Follow up' }],
  });
  fakes.fakeListArtifactClusters.mockResolvedValue({});
  fakes.fakeListMomentPresentations.mockResolvedValue({});
  fakes.fakeEnqueueTimelineMomentPresentationJob.mockResolvedValue({ enqueued: true });
  fakes.fakeRequireRedisQueue.mockResolvedValue({
    enqueueTimelineMomentPresentationJob: fakes.fakeEnqueueTimelineMomentPresentationJob,
  });
  fakes.fakeGetS3PresignClient.mockReturnValue({ s3: true });
  fakes.fakeGetAudioBucket.mockReturnValue('audio-bucket');
  fakes.fakeGetSignedGetObjectUrl.mockResolvedValue('https://signed-audio.test/event-1');
  fakes.fakeListTimelineCapturedFilesByEventId.mockResolvedValue({});
  mockAuthorRows([{ id: AUTHOR_ID, name: 'Ada', email: 'ada@example.test' }]);
  fakes.fakeListMomentsPage.mockResolvedValue({ items: [momentRow()], nextCursor: 'moment-next' });
  fakes.fakeListMomentEventIds.mockResolvedValue({});
  fakes.fakeGetMomentsByPublicIds.mockResolvedValue([]);
  fakes.fakeGetMomentForEvent.mockResolvedValue(null);
});

describe('GET /api/timeline', () => {
  it('rejects unauthenticated users before active-team or scope work', async () => {
    fakes.fakeAuth.mockResolvedValue(null);

    const response = await GET(request());

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: 'unauthenticated' });
    expect(fakes.fakeResolveActiveTeam).not.toHaveBeenCalled();
    expect(fakes.fakeListEventsPage).not.toHaveBeenCalled();
  });

  it('returns no-active-team before constructing timeline scope', async () => {
    fakes.fakeResolveActiveTeam.mockResolvedValue({ active: null });

    const response = await GET(request());

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: 'no_active_team' });
    expect(fakes.fakeRequireMembership).not.toHaveBeenCalled();
  });

  it('propagates membership failures without fetching events', async () => {
    fakes.fakeRequireMembership.mockRejectedValue(new Error('not member'));

    await expect(GET(request())).rejects.toThrow('not member');
    expect(fakes.fakeListEventsPage).not.toHaveBeenCalled();
  });

  it('forwards valid filters, serializes the page, hydrates authors, and signs audio URLs', async () => {
    fakes.fakeListEventsPage.mockResolvedValue({
      items: [event({ contentAudioUrl: 'audio/event-1.webm' })],
      nextCursor: null,
    });

    const response = await GET(
      request(
        `/api/timeline?mode=events&author=${AUTHOR_ID}&cursor=abc&source=integrations&origin=monday:board-42&impact=task&from=2026-06-01&to=2026-06-02`,
      ),
    );

    expect(response.status).toBe(200);
    const body: unknown = await response.json();
    expect(body).toEqual({
      version: 'timeline_moments_page.v1',
      groupingVersion: 'timeline_grouping.v1',
      mode: 'events',
      items: [
        {
          id: 'event-1',
          teamId: TEAM_ID,
          authorUserId: AUTHOR_ID,
          source: 'web',
          contentText: 'Launch note',
          contentAudioUrl: 'audio/event-1.webm',
          occurredAt: '2026-06-01T10:00:00.000Z',
          createdAt: '2026-06-01T10:00:00.000Z',
          visibility: 'team',
          visibilityUserIds: null,
          visibilityOwnerUserId: null,
          sourceMetadata: {},
        },
      ],
      nextCursor: null,
      authors: { [AUTHOR_ID]: { id: AUTHOR_ID, name: 'Ada', email: 'ada@example.test' } },
      impactItems: { 'event-1': [{ kind: 'task', label: 'Follow up' }] },
      artifactClusters: {},
      capturedFiles: {},
      audioUrls: { 'event-1': 'https://signed-audio.test/event-1' },
    });
    expect(fakes.fakeListEventsPage).toHaveBeenCalledWith(
      expect.objectContaining({
        authorUserId: [AUTHOR_ID],
        from: new Date('2026-05-31T21:00:00.000Z'),
        to: new Date('2026-06-02T21:00:00.000Z'),
        source: undefined,
        origins: [{ kind: 'monday_board', boardId: 'board-42' }],
        cursor: 'abc',
      }),
    );
    const listEventsInput = fakes.fakeListEventsPage.mock.calls[0]?.[0] as
      { limit?: unknown } | undefined;
    expect(typeof listEventsInput?.limit).toBe('number');
    expect(fakes.fakeCacheKey).toHaveBeenCalledWith(
      expect.arrayContaining([
        'timeline-page.v2',
        TEAM_ID,
        USER_ID,
        AUTHOR_ID,
        'integrations',
        'monday:board-42',
        'task',
        null,
        'Europe/Helsinki',
        'abc',
        false,
      ]),
    );
    expect(fakes.fakeGetSignedGetObjectUrl).toHaveBeenCalledWith(
      { s3: true },
      'audio-bucket',
      'audio/event-1.webm',
      3600,
    );
  });

  it('lets a specific origin determine event sources instead of intersecting a broad source', async () => {
    await GET(request('/api/timeline?mode=events&source=slack&origin=slack:T123:C456'));

    expect(fakes.fakeListEventsPage).toHaveBeenCalledWith(
      expect.objectContaining({
        source: undefined,
        origins: [{ kind: 'slack_channel', workspaceId: 'T123', channelId: 'C456' }],
      }),
    );
  });

  it('ignores invalid author, source, impact, and dates', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-16T12:34:56.000Z'));

    try {
      await GET(
        request(
          '/api/timeline?mode=events&author=bad&source=jira&impact=meeting&from=nope&to=also-nope',
        ),
      );

      expect(fakes.fakeListEventsPage).toHaveBeenCalledWith(
        expect.objectContaining({
          authorUserId: undefined,
          from: undefined,
          to: new Date('2026-08-16T12:34:56.000Z'),
          source: undefined,
        }),
      );
      expect(fakes.fakeListImpactItems).toHaveBeenCalledWith(['event-1']);
      expect(fakes.fakeListArtifactClusters).toHaveBeenCalledWith(['event-1']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('expands grouped source filters before querying timeline events', async () => {
    await GET(request('/api/timeline?mode=events&source=chat'));

    expect(fakes.fakeListEventsPage).toHaveBeenCalledWith(
      expect.objectContaining({
        source: ['telegram', 'slack'],
      }),
    );
  });

  it('keeps all-events mode raw and cache-separated from moment mode', async () => {
    const response = await GET(request('/api/timeline?mode=events'));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      version: 'timeline_moments_page.v1',
      groupingVersion: 'timeline_grouping.v1',
      mode: 'events',
    });
    expect(fakes.fakeListEventsPage).toHaveBeenCalledTimes(1);
    expect(fakes.fakeCacheKey).toHaveBeenCalledWith(
      expect.arrayContaining(['events', 'Europe/Helsinki', null, false]),
    );
  });

  it('returns moment diagnostics only when explicitly requested', async () => {
    fakes.fakeListEventsPage.mockResolvedValue({ items: [event()], nextCursor: null });
    const normal = await GET(request('/api/timeline?mode=events'));
    await expect(normal.json()).resolves.not.toHaveProperty('diagnostics');

    const debug = await GET(request('/api/timeline?mode=events&debug=moment_diagnostics'));

    expect(debug.status).toBe(200);
    await expect(debug.json()).resolves.toMatchObject({
      diagnostics: {
        mode: 'events',
        scannedPageCount: 1,
        scannedRawEventCount: 1,
        returnedRawEventCount: 1,
        returnedMomentCount: null,
        maxScanPagesReached: false,
        boundaryCursorAdjusted: false,
        providerMetadata: {
          total: 0,
          affectedEventCount: 0,
          byProvider: {},
          diagnostics: [],
        },
      },
    });
    expect(fakes.fakeCacheKey).toHaveBeenCalledWith(expect.arrayContaining([true]));
  });

  it('forwards multiple author, source, and impact filters', async () => {
    const otherAuthor = '44444444-4444-4444-8444-444444444444';

    await GET(
      request(
        `/api/timeline?mode=events&author=${AUTHOR_ID},${otherAuthor}&source=chat,email&impact=task,document`,
      ),
    );

    expect(fakes.fakeListEventsPage).toHaveBeenCalledWith(
      expect.objectContaining({
        authorUserId: [AUTHOR_ID, otherAuthor],
        source: ['telegram', 'slack', 'email'],
      }),
    );
    expect(fakes.fakeListImpactItems).toHaveBeenCalledWith(['event-1']);
    expect(fakes.fakeCacheKey).toHaveBeenCalledWith(
      expect.arrayContaining([`${AUTHOR_ID},${otherAuthor}`, 'chat,email', 'task,document']),
    );
  });

  it('omits audio URL when a single object signing call fails', async () => {
    fakes.fakeListEventsPage.mockResolvedValue({
      items: [event({ contentAudioUrl: 'audio/event-1.webm' })],
      nextCursor: null,
    });
    fakes.fakeGetSignedGetObjectUrl.mockRejectedValue(new Error('sign failed'));

    const response = await GET(request('/api/timeline?mode=events'));

    expect(response.status).toBe(200);
    const payload = (await response.json()) as { audioUrls: Record<string, string> };
    expect(payload.audioUrls).toEqual({});
  });

  it('omits audio URLs when S3 signing is globally unavailable', async () => {
    fakes.fakeListEventsPage.mockResolvedValue({
      items: [event({ contentAudioUrl: 'audio/event-1.webm' })],
      nextCursor: null,
    });
    fakes.fakeGetS3PresignClient.mockImplementation(() => {
      throw new Error('missing s3 config');
    });

    const response = await GET(request('/api/timeline?mode=events'));

    expect(response.status).toBe(200);
    const payload = (await response.json()) as { audioUrls: Record<string, string> };
    expect(payload.audioUrls).toEqual({});
  });

  it('includes a focused event target even when it is outside the current page', async () => {
    const focusedId = '44444444-4444-4444-8444-444444444444';
    fakes.fakeListEventsPage.mockResolvedValue({
      items: [event({ id: 'event-1', contentText: 'Newest note' })],
      nextCursor: null,
    });
    fakes.fakeGetEventsByIds.mockResolvedValue([
      event({
        id: focusedId,
        contentText: 'Older evidence',
        occurredAt: new Date('2026-05-30T10:00:00.000Z'),
      }),
    ]);
    fakes.fakeListImpactItems.mockResolvedValue({});

    const response = await GET(request(`/api/timeline?mode=events&event=${focusedId}`));

    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      items: { id: string; contentText: string | null }[];
    };
    expect(payload.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: focusedId, contentText: 'Older evidence' }),
        expect.objectContaining({ id: 'event-1', contentText: 'Newest note' }),
      ]),
    );
    expect(fakes.fakeGetEventsByIds).toHaveBeenCalledWith([focusedId]);
  });

  it('does not re-inject the focused event on later cursor pages', async () => {
    const focusedId = '44444444-4444-4444-8444-444444444444';

    const response = await GET(
      request(`/api/timeline?mode=events&cursor=next-page&event=${focusedId}`),
    );

    expect(response.status).toBe(200);
    expect(fakes.fakeGetEventsByIds).not.toHaveBeenCalled();
  });

  it('serves Moments mode as one keyset page of materialized headers', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-16T12:34:56.000Z'));
    fakes.fakeIsPinnedMany.mockResolvedValue({
      'timeline_moment:moment:chat:telegram:chat-a:s:event-1': true,
    });
    try {
      const response = await GET(
        request(`/api/timeline?author=${AUTHOR_ID}&source=chat&cursor=abc`),
      );

      expect(response.status).toBe(200);
      const body = (await response.json()) as Record<string, unknown>;
      expect(body).toMatchObject({
        mode: 'moments',
        headers: [
          {
            id: 'moment:chat:telegram:chat-a:s:event-1',
            momentId: '77777777-7777-4777-8777-777777777777',
            title: 'Can we ship Friday?',
            eventCount: 2,
            family: 'chat_session',
          },
        ],
        pinnedMomentIds: ['moment:chat:telegram:chat-a:s:event-1'],
        items: [],
        nextCursor: 'moment-next',
      });
      expect(fakes.fakeListMomentsPage).toHaveBeenCalledTimes(1);
      expect(fakes.fakeListMomentsPage).toHaveBeenCalledWith(
        expect.objectContaining({
          authorUserId: [AUTHOR_ID],
          source: ['telegram', 'slack'],
          to: new Date('2026-08-16T12:34:56.000Z'),
          cursor: 'abc',
          limit: 30,
        }),
      );
      // Headers carry no member events: those load when a row expands.
      expect(fakes.fakeListEventsPage).not.toHaveBeenCalled();
      expect(fakes.fakeListImpactItems).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('prefers an AI headline over the deterministic title', async () => {
    fakes.fakeListMomentsPage.mockResolvedValue({
      items: [momentRow({ aiTitle: 'Friday launch confirmed after QA' })],
      nextCursor: null,
    });

    const body = (await (await GET(request())).json()) as {
      headers: { title: string; aiGenerated: boolean }[];
    };

    expect(body.headers[0]).toMatchObject({
      title: 'Friday launch confirmed after QA',
      aiGenerated: true,
    });
  });

  it('reads moment headers fresh on every request, never from the page cache', async () => {
    // A cached page could keep showing a header whose evidence was withdrawn.
    fakes.fakeCachedJson.mockImplementation(() => ({
      headers: [{ title: 'Stale cached header' }],
    }));
    fakes.fakeListMomentsPage
      .mockResolvedValueOnce({
        items: [momentRow({ aiTitle: 'Before withdrawal' })],
        nextCursor: null,
      })
      .mockResolvedValueOnce({ items: [], nextCursor: null });

    const first = (await (await GET(request())).json()) as { headers: { title: string }[] };
    const second = (await (await GET(request())).json()) as { headers: { title: string }[] };

    expect(first.headers.map((header) => header.title)).toEqual(['Before withdrawal']);
    expect(second.headers).toEqual([]);
    expect(fakes.fakeListMomentsPage).toHaveBeenCalledTimes(2);
  });

  it('keeps only moments whose events carry the requested impact', async () => {
    const other = momentRow({ id: '88888888-8888-4888-8888-888888888888', momentKey: 'other' });
    fakes.fakeListMomentsPage.mockResolvedValue({ items: [momentRow(), other], nextCursor: null });
    fakes.fakeListMomentEventIds.mockResolvedValue({
      '77777777-7777-4777-8777-777777777777': ['event-1'],
      '88888888-8888-4888-8888-888888888888': ['event-2'],
    });
    fakes.fakeListImpactItems.mockResolvedValue({
      'event-1': [{ kind: 'task', label: 'Follow up' }],
      'event-2': [{ kind: 'document', label: 'Brief' }],
    });

    const body = (await (await GET(request('/api/timeline?impact=task'))).json()) as {
      headers: { id: string }[];
    };

    expect(body.headers.map((header) => header.id)).toEqual([
      'moment:chat:telegram:chat-a:s:event-1',
    ]);
  });

  it('adds a deep-linked moment outside the first page and reports it as focused', async () => {
    const focused = momentRow({
      id: '99999999-9999-4999-8999-999999999999',
      momentKey: 'email:thread-1:2026-05-01',
      endedAt: new Date('2026-05-01T10:00:00.000Z'),
    });
    fakes.fakeGetMomentsByPublicIds.mockResolvedValue([focused]);

    const body = (await (
      await GET(request(`/api/timeline?moment=${encodeURIComponent('moment:legacy-id')}`))
    ).json()) as { headers: { id: string }[]; focusedMomentId: string | null };

    expect(fakes.fakeGetMomentsByPublicIds).toHaveBeenCalledWith(['moment:legacy-id']);
    expect(body.headers.map((header) => header.id)).toEqual([
      'moment:chat:telegram:chat-a:s:event-1',
      'moment:email:thread-1:2026-05-01',
    ]);
    expect(body.focusedMomentId).toBe('moment:email:thread-1:2026-05-01');
  });

  it('does not re-inject a focused moment on later cursor pages', async () => {
    await GET(
      request(`/api/timeline?cursor=next-page&moment=${encodeURIComponent('moment:legacy-id')}`),
    );

    expect(fakes.fakeGetMomentsByPublicIds).not.toHaveBeenCalled();
    expect(fakes.fakeGetMomentForEvent).not.toHaveBeenCalled();
  });
});
