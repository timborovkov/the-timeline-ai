import { expect, vi } from '@timeline/test-support';
import { beforeEach, describe, it } from 'bun:test';

/**
 * `/api/timeline/moments/[id]/events` owns auth, team scoping, the 404 for a
 * moment outside the viewer's audience, and the bounded payload. Shared scope
 * tests own the visibility queries themselves.
 */
const fakes = vi.hoisted(() => ({
  fakeAuth: vi.fn(),
  fakeResolveActiveTeam: vi.fn(),
  fakeWithTeam: vi.fn(),
  fakeRequireMembership: vi.fn(),
  fakeListMomentEvents: vi.fn(),
  fakeListImpactItems: vi.fn(),
  fakeListArtifactClusters: vi.fn(),
  fakeListCapturedFiles: vi.fn(),
  fakeSignAudio: vi.fn(),
  fakeDbSelect: vi.fn(),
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
  import.meta.resolve('@/lib/timeline-audio'),
  () => ({ signTimelineAudioUrls: fakes.fakeSignAudio }),
  () => import('@/lib/timeline-audio'),
);
await vi.mock(
  import.meta.resolve('@/lib/timeline-captured-files'),
  () => ({ listTimelineCapturedFilesByEventId: fakes.fakeListCapturedFiles }),
  () => import('@/lib/timeline-captured-files'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/team-scope'),
  () => ({ withTeam: fakes.fakeWithTeam }),
  () => import('@timeline/shared/team-scope'),
);

const { GET } = await import('./route.js');

const TEAM_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const MOMENT_ID = '77777777-7777-4777-8777-777777777777';

function call(momentId = MOMENT_ID) {
  return GET(new Request(`https://timeline.test/api/timeline/moments/${momentId}/events`), {
    params: Promise.resolve({ momentId }),
  });
}

function rawEvent(index: number, overrides: Record<string, unknown> = {}) {
  return {
    id: `event-${String(index)}`,
    teamId: TEAM_ID,
    authorUserId: null,
    source: 'telegram',
    contentText: `Message ${String(index)}`,
    contentAudioUrl: null,
    occurredAt: new Date(Date.UTC(2026, 5, 1, 10, index)),
    createdAt: new Date(Date.UTC(2026, 5, 1, 10, index)),
    visibility: 'team',
    visibilityUserIds: null,
    visibilityOwnerUserId: null,
    sourceMetadata: { tg_chat_id: 'chat-a' },
    // Columns the list payload must not forward.
    embeddingStatus: 'indexed',
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  fakes.fakeAuth.mockResolvedValue({ user: { id: USER_ID } });
  fakes.fakeResolveActiveTeam.mockResolvedValue({ active: { teamId: TEAM_ID } });
  fakes.fakeRequireMembership.mockResolvedValue('member');
  fakes.fakeWithTeam.mockReturnValue({
    requireMembership: fakes.fakeRequireMembership,
    timeline: {
      listMomentEvents: fakes.fakeListMomentEvents,
      listImpactItems: fakes.fakeListImpactItems,
      listArtifactClusters: fakes.fakeListArtifactClusters,
    },
  });
  fakes.fakeListMomentEvents.mockResolvedValue([rawEvent(1), rawEvent(2)]);
  fakes.fakeListImpactItems.mockResolvedValue({});
  fakes.fakeListArtifactClusters.mockResolvedValue({});
  fakes.fakeListCapturedFiles.mockResolvedValue({});
  fakes.fakeSignAudio.mockResolvedValue({});
});

describe('GET /api/timeline/moments/[momentId]/events', () => {
  it('rejects unauthenticated users before any scope work', async () => {
    fakes.fakeAuth.mockResolvedValue(null);

    const response = await call();

    expect(response.status).toBe(401);
    expect(fakes.fakeWithTeam).not.toHaveBeenCalled();
  });

  it('scopes the read to the active team and signed-in user', async () => {
    await call();

    expect(fakes.fakeWithTeam).toHaveBeenCalledWith(expect.anything(), TEAM_ID, USER_ID);
    expect(fakes.fakeRequireMembership).toHaveBeenCalled();
  });

  it('answers 404 for a moment outside the viewer audience without reading event details', async () => {
    fakes.fakeListMomentEvents.mockResolvedValue(null);

    const response = await call();

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: 'not_found' });
    expect(fakes.fakeListImpactItems).not.toHaveBeenCalled();
    expect(fakes.fakeDbSelect).not.toHaveBeenCalled();
  });

  it('answers 404 for a malformed moment id', async () => {
    const response = await call('not-a-uuid');

    expect(response.status).toBe(404);
    expect(fakes.fakeWithTeam).not.toHaveBeenCalled();
  });

  it('returns the event list with only list columns and no shared caching', async () => {
    const response = await call();

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const body = (await response.json()) as {
      momentId: string;
      truncated: boolean;
      items: Record<string, unknown>[];
    };
    expect(body.momentId).toBe(MOMENT_ID);
    expect(body.truncated).toBe(false);
    expect(body.items.map((item) => item.id)).toEqual(['event-1', 'event-2']);
    expect(body.items[0]).not.toHaveProperty('embeddingStatus');
    expect(body.items[0]).toMatchObject({ occurredAt: '2026-06-01T10:01:00.000Z' });
  });

  it('keeps the newest 200 events and marks the list truncated when more exist', async () => {
    fakes.fakeListMomentEvents.mockResolvedValue(
      Array.from({ length: 201 }, (_, index) => rawEvent(index)),
    );

    const response = await call();

    expect(response.status).toBe(200);
    const body = (await response.json()) as { truncated: boolean; items: { id: string }[] };
    expect(body.truncated).toBe(true);
    expect(body.items).toHaveLength(200);
    expect(body.items[0]?.id).toBe('event-1');
    expect(body.items.at(-1)?.id).toBe('event-200');
  });
});
