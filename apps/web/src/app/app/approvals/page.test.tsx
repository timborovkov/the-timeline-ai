import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { beforeEach, describe, it } from 'bun:test';
// The dedicated queue must distinguish pending decisions from retryable failures so every count
// leads to the same set of reviewable approval items.

const fakes = vi.hoisted(() => ({
  auth: vi.fn(),
  getFirstRun: vi.fn(),
  getFirstRunRecord: vi.fn(),
  getApprovalItemCounts: vi.fn(),
  getCalendarSettings: vi.fn(),
  listSuggestions: vi.fn(),
  resolveActiveTeam: vi.fn(),
  withCalendarResolutionHints: vi.fn(),
}));

await vi.mock(
  import.meta.resolve('next/navigation'),
  () => ({ redirect: vi.fn(), useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }),
  () => import('next/navigation'),
);

await vi.mock(
  import.meta.resolve('@timeline/shared/team-scope'),
  () => ({
    withTeam: () => ({
      calendar: { getCalendarSettings: fakes.getCalendarSettings },
      objects: { listObjects: () => Promise.resolve([]) },
      suggestions: {
        getApprovalItemCounts: fakes.getApprovalItemCounts,
        listSuggestions: fakes.listSuggestions,
        withCalendarResolutionHints: fakes.withCalendarResolutionHints,
      },
      onboarding: {
        getFirstRun: fakes.getFirstRun,
        getFirstRunRecord: fakes.getFirstRunRecord,
        setFirstRunPhase: () => Promise.resolve(null),
      },
    }),
  }),
  () => import('@timeline/shared/team-scope'),
);
await vi.mock(
  import.meta.resolve('@/lib/auth'),
  () => ({ auth: fakes.auth }),
  () => import('@/lib/auth'),
);
await vi.mock(
  import.meta.resolve('@/lib/active-team'),
  async () => ({
    ...(await import('@/lib/active-team')),
    resolveActiveTeam: fakes.resolveActiveTeam,
  }),
  () => import('@/lib/active-team'),
);
await vi.mock(
  import.meta.resolve('@/lib/db'),
  () => ({ db: {} }),
  () => import('@/lib/db'),
);
await vi.mock(
  import.meta.resolve('@/components/approvals/approvals-client'),
  () => ({
    ApprovalsClient: ({
      suggestions,
      emptyState,
    }: {
      suggestions: { items: { title: string }[] }[];
      emptyState: { title: string; body: string };
    }) => (
      <div>
        <span>{emptyState.title}</span>
        {suggestions.flatMap((bundle) => bundle.items.map((item) => item.title)).join(', ')}
      </div>
    ),
  }),
  () => import('@/components/approvals/approvals-client'),
);

const { renderToStaticMarkup } = await import('react-dom/server');

const { default: ApprovalsPage } = await import('./page.js');

beforeEach(() => {
  vi.clearAllMocks();
  fakes.getFirstRun.mockResolvedValue(null);
  fakes.auth.mockResolvedValue({ user: { id: 'user-1' } });
  fakes.resolveActiveTeam.mockResolvedValue({
    active: { teamId: 'team-1', teamName: 'CedarAI' },
  });
  fakes.getApprovalItemCounts.mockResolvedValue({ failed: 4, pending: 0 });
  fakes.getCalendarSettings.mockResolvedValue({ defaultTimezone: 'UTC' });
  fakes.listSuggestions.mockResolvedValue([]);
  fakes.withCalendarResolutionHints.mockImplementation((suggestions) =>
    Promise.resolve(suggestions),
  );
});

function suggestionBundle() {
  return {
    id: 'bundle-1',
    source: 'background',
    status: 'pending',
    title: 'Mixed launch proposal',
    summary: null,
    reason: null,
    confidence: 'medium',
    visibility: 'team',
    visibilityOwnerUserId: null,
    visibilityUserIds: null,
    metadata: {},
    resolvedByUserId: null,
    resolvedAt: null,
    createdAt: new Date('2026-07-16T10:00:00.000Z'),
    updatedAt: new Date('2026-07-16T10:00:00.000Z'),
    evidence: [],
    items: [
      {
        id: 'pending-item',
        suggestionId: 'bundle-1',
        teamId: 'team-1',
        status: 'pending',
        operation: 'create',
        targetKind: 'task',
        targetId: null,
        resultId: null,
        title: 'Pending launch task',
        description: null,
        dedupeKey: 'pending-item',
        proposedPayload: { canonicalName: 'Pending launch task' },
        metadata: {},
        failureReason: null,
        supersededByItemId: null,
        supersededReason: null,
        resolvedByUserId: null,
        resolvedAt: null,
        createdAt: new Date('2026-07-16T10:00:00.000Z'),
        updatedAt: new Date('2026-07-16T10:00:00.000Z'),
      },
      {
        id: 'failed-item',
        suggestionId: 'bundle-1',
        teamId: 'team-1',
        status: 'failed',
        operation: 'create',
        targetKind: 'task',
        targetId: null,
        resultId: null,
        title: 'Failed launch task',
        description: null,
        dedupeKey: 'failed-item',
        proposedPayload: { canonicalName: 'Failed launch task' },
        metadata: {},
        failureReason: 'Needs retry',
        supersededByItemId: null,
        supersededReason: null,
        resolvedByUserId: null,
        resolvedAt: null,
        createdAt: new Date('2026-07-16T10:00:00.000Z'),
        updatedAt: new Date('2026-07-16T10:00:00.000Z'),
      },
    ],
  };
}

describe('ApprovalsPage', () => {
  it('shows exact Pending and Failed item counts with a pending-specific empty state', async () => {
    const html = renderToStaticMarkup(
      await ApprovalsPage({ searchParams: Promise.resolve({ status: 'pending' }) }),
    );

    expect(html).toContain('Pending 0');
    expect(html).toContain('Needs you 4');
    expect(html).toContain('No proposals to review');
    expect(html).not.toMatch(/<output\b[^>]*>\s*\d+\s*<\/output>/);
  });

  it('marks only the selected approval status filter as the current page', async () => {
    const html = renderToStaticMarkup(
      await ApprovalsPage({ searchParams: Promise.resolve({ status: 'failed' }) }),
    );
    const failedFilter =
      /<a[^>]*href="\/app\/approvals\?status=failed"[^>]*>Needs you 4(?:<span[^>]*><\/span>)?<\/a>/.exec(
        html,
      )?.[0];
    const pendingFilter =
      /<a[^>]*href="\/app\/approvals\?status=pending"[^>]*>Pending 0(?:<span[^>]*><\/span>)?<\/a>/.exec(
        html,
      )?.[0];

    expect(failedFilter).toContain('aria-current="page"');
    expect(failedFilter).toContain('focus-visible:ring-2');
    expect(pendingFilter).not.toContain('aria-current');
  });

  it('keeps failed siblings out of the pending filter', async () => {
    fakes.getApprovalItemCounts.mockResolvedValue({ failed: 1, pending: 1 });
    fakes.listSuggestions.mockResolvedValue([suggestionBundle()]);

    const html = renderToStaticMarkup(
      await ApprovalsPage({ searchParams: Promise.resolve({ status: 'pending' }) }),
    );

    expect(html).toContain('Pending launch task');
    expect(html).not.toContain('Failed launch task');
  });

  it('keeps failed items exclusive to the Failed filter when All is selected', async () => {
    fakes.getApprovalItemCounts.mockResolvedValue({ failed: 1, pending: 1 });
    fakes.listSuggestions.mockResolvedValue([suggestionBundle()]);

    const html = renderToStaticMarkup(
      await ApprovalsPage({ searchParams: Promise.resolve({ status: 'all' }) }),
    );

    expect(html).toContain('Pending launch task');
    expect(html).not.toContain('Failed launch task');
  });

  it('uses a failure-specific empty state', async () => {
    fakes.getApprovalItemCounts.mockResolvedValue({ failed: 0, pending: 0 });

    const html = renderToStaticMarkup(
      await ApprovalsPage({ searchParams: Promise.resolve({ status: 'failed' }) }),
    );

    expect(html).toContain('Nothing needs you');
  });
});

it('scopes guided approval rows and counts to the visible starter capture', async () => {
  fakes.getFirstRun.mockResolvedValue({ phase: 'approve' });
  fakes.getFirstRunRecord.mockResolvedValue({ suggestions: [{ id: 'starter-item' }] });
  const page = await ApprovalsPage({ searchParams: Promise.resolve({}) });
  expect(renderToStaticMarkup(page)).toContain('Check for suggestions');
  expect(fakes.listSuggestions).toHaveBeenCalledWith(
    expect.objectContaining({ itemIds: ['starter-item'] }),
  );
  expect(fakes.getApprovalItemCounts).toHaveBeenCalledWith({ itemIds: ['starter-item'] });
});
