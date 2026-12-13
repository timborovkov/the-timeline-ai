import { expect, vi } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { collectTimelinePage } from '@/lib/timeline-page';
import type { TimelineEvent } from '@/lib/timeline-types';

const TEAM_ID = '11111111-1111-1111-1111-111111111111';
const USER_ID = '22222222-2222-2222-2222-222222222222';

function event(id: string, occurredAt: string): TimelineEvent {
  return {
    id,
    teamId: TEAM_ID,
    authorUserId: USER_ID,
    source: 'web',
    contentText: id,
    contentAudioUrl: null,
    occurredAt,
    createdAt: occurredAt,
    visibility: 'team',
    visibilityUserIds: null,
    visibilityOwnerUserId: USER_ID,
    sourceMetadata: {},
  };
}

function pages(...windows: TimelineEvent[][]) {
  return vi.fn(({ cursor }: { cursor: string | null }) => {
    const index = cursor ? Number(cursor) : 0;
    return Promise.resolve({
      items: windows[index] ?? [],
      nextCursor: index + 1 < windows.length ? String(index + 1) : null,
    });
  });
}

describe('collectTimelinePage', () => {
  it('returns one raw page without scanning further', async () => {
    const fetchPage = pages(
      [event('a', '2026-06-02T10:00:00Z')],
      [event('b', '2026-06-01T10:00:00Z')],
    );

    const page = await collectTimelinePage({ fetchPage, hydrateImpact: () => Promise.resolve({}) });

    expect(page.items.map((item) => item.id)).toEqual(['a']);
    expect(page.nextCursor).toBe('1');
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it('scans past pages without the requested impact and keeps only matching events', async () => {
    const fetchPage = pages(
      [event('a', '2026-06-03T10:00:00Z')],
      [event('b', '2026-06-02T10:00:00Z'), event('c', '2026-06-01T10:00:00Z')],
    );

    const page = await collectTimelinePage({
      impact: ['task', 'document'],
      limit: 1,
      fetchPage,
      hydrateImpact: (ids) =>
        Promise.resolve(
          Object.fromEntries(
            ids
              .filter((id) => id === 'c')
              .map((id) => [id, [{ kind: 'document' as const, label: 'Brief' }]]),
          ),
        ),
    });

    expect(page.items.map((item) => item.id)).toEqual(['c']);
    expect(page.impactItems).toEqual({ c: [{ kind: 'document', label: 'Brief' }] });
    expect(page.diagnostics.scannedPageCount).toBe(2);
  });

  it('stops an impact scan at its page cap and keeps the scanned cursor', async () => {
    const fetchPage = pages(
      [event('a', '2026-06-03T10:00:00Z')],
      [event('b', '2026-06-02T10:00:00Z')],
      [event('c', '2026-06-01T10:00:00Z')],
    );

    const page = await collectTimelinePage({
      impact: ['task'],
      maxScanPages: 2,
      fetchPage,
      hydrateImpact: () => Promise.resolve({}),
    });

    expect(page.items).toEqual([]);
    expect(page.nextCursor).toBe('2');
    expect(page.diagnostics.maxScanPagesReached).toBe(true);
  });

  it('adds a deep-linked event outside the page on the first page only', async () => {
    const fetchPage = pages([event('a', '2026-06-03T10:00:00Z')]);
    const fetchEventsByIds = vi.fn(() => Promise.resolve([event('old', '2026-05-01T10:00:00Z')]));
    const hydrateImpact = vi.fn(() => Promise.resolve({}));

    const first = await collectTimelinePage({
      focusEventId: 'old',
      fetchPage,
      fetchEventsByIds,
      hydrateImpact,
    });
    const later = await collectTimelinePage({
      cursor: '0',
      focusEventId: 'old',
      fetchPage,
      fetchEventsByIds,
      hydrateImpact,
    });

    expect(first.items.map((item) => item.id)).toEqual(['a', 'old']);
    expect(hydrateImpact).toHaveBeenCalledWith(['old']);
    expect(later.items.map((item) => item.id)).toEqual(['a']);
    expect(fetchEventsByIds).toHaveBeenCalledTimes(1);
  });

  it('reports provider metadata diagnostics only when asked', async () => {
    const githubEvent = {
      ...event('gh', '2026-06-03T10:00:00Z'),
      source: 'integration' as const,
      sourceMetadata: { provider: 'github', github: { type: 'workflow_run' } },
    };
    const fetchPage = pages([githubEvent]);

    const quiet = await collectTimelinePage({
      fetchPage,
      hydrateImpact: () => Promise.resolve({}),
    });
    const debug = await collectTimelinePage({
      fetchPage,
      hydrateImpact: () => Promise.resolve({}),
      includeProviderMetadataDiagnostics: true,
    });

    expect(quiet.diagnostics.providerMetadata.total).toBe(0);
    expect(debug.diagnostics.providerMetadata.total).toBeGreaterThan(0);
  });
});
