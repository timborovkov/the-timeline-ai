import { expect, vi } from '@timeline/test-support';
import { beforeEach, describe, it } from 'bun:test';
import type { ReactNode } from 'react';
import { renderToReadableStream } from 'react-dom/server';

// Home must compose only actionable attention with deliberately bounded, static previews.
const fakes = vi.hoisted(() => ({
  auth: vi.fn(),
  buildTimelineMoments: vi.fn(),
  captureVisibility: null as 'private' | 'team' | null,
  getCalendarSettings: vi.fn(),
  getDashboardSummary: vi.fn(),
  hasCompletedChatAnswer: vi.fn(),
  getFirstRun: vi.fn(),
  getWorkAttentionSummary: vi.fn(),
  getHomeOpenObjectCounts: vi.fn(),
  loadFirstRunStatus: vi.fn(),
  isPinnedMany: vi.fn(),
  latestDailyDigest: vi.fn(),
  listArtifactClusters: vi.fn(),
  listConnectionAttention: vi.fn(),
  listEventsPage: vi.fn(),
  listMomentsPage: vi.fn(),
  listImpactItems: vi.fn(),
  listMembers: vi.fn(),
  listPins: vi.fn(),
  listRecoverableJobs: vi.fn(),
  listTimelineCapturedFilesByEventId: vi.fn(),
  loadOnboardingChecklistView: vi.fn<
    (input: {
      teamId: string;
      userId: string;
      getChecklistState: () => Promise<unknown>;
      starterPath?: string | null;
    }) => Promise<{
      dismissed: boolean;
      items: { key: string; label: string; completed: boolean }[];
    }>
  >(),
  onboardingInitialData: null as { dismissed: boolean } | null,
  reportCaughtError: vi.fn(),
  redirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
  resolveActiveTeam: vi.fn(),
  resolveVisibilityDefault: vi.fn(),
  role: 'member',
  teamRow: null as { slug: string; inboundEmail: string | null } | null,
  homeTeamEmail: null as string | null,
  timelineFeedProps: null as {
    compact?: boolean;
    live?: boolean;
    maxMoments?: number;
    emptyLabel?: string;
  } | null,
}));

await vi.mock(
  import.meta.resolve('@/components/team/team-value-nudge'),
  () => ({ TeamValueNudge: () => <p>Optional Team suggestion</p> }),
  () => import('@/components/team/team-value-nudge'),
);

await vi.mock(
  import.meta.resolve('@/components/billing/billing-restriction-notice'),
  () => ({ BillingRestrictionNotice: ({ reason }: { reason: string }) => <p>{reason}</p> }),
  () => import('@/components/billing/billing-restriction-notice'),
);
await vi.mock(
  import.meta.resolve('next/navigation'),
  async () => ({
    ...(await import('next/navigation')),
    redirect: fakes.redirect,
  }),
  () => import('next/navigation'),
);
await vi.mock(
  import.meta.resolve('@timeline/db'),
  () => ({
    users: {},
    teams: { id: 'id', slug: 'slug', inboundEmail: 'inboundEmail' },
  }),
  () => import('@timeline/db'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/messaging'),
  () => ({
    latestDailyDigest: fakes.latestDailyDigest,
    getDigestPreference: () => Promise.resolve({ enabled: true }),
    hasScheduledUpdateBillingHold: () => Promise.resolve(false),
    presentSavedViewDigest: (_scope: unknown, payload: unknown) =>
      Promise.resolve({ payload, hasVisibleChanges: false }),
  }),
  () => import('@timeline/shared/messaging'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/team-scope'),
  () => ({
    withTeam: () => ({
      objects: { hasCompletedChatAnswer: fakes.hasCompletedChatAnswer },
      documents: { listDocuments: () => Promise.resolve([]) },
      requireMembership: vi.fn().mockImplementation(() => Promise.resolve(fakes.role)),
      billing: { getDashboardSummary: fakes.getDashboardSummary },
      calendar: { getCalendarSettings: fakes.getCalendarSettings },
      integrations: { listConnectionAttention: fakes.listConnectionAttention },
      jobRecovery: { listRecoverableJobs: fakes.listRecoverableJobs },
      onboarding: {
        getChecklistState: vi.fn(),
        getFirstRun: fakes.getFirstRun,
      },
      updates: {
        latestHome: () => Promise.resolve(null),
        current: () => Promise.resolve({ schedule: undefined }),
      },
      pins: { isPinnedMany: fakes.isPinnedMany, list: fakes.listPins },
      timeline: {
        listArtifactClusters: fakes.listArtifactClusters,
        listEventsPage: fakes.listEventsPage,
        listMomentsPage: fakes.listMomentsPage,
        listImpactItems: fakes.listImpactItems,
        listMembers: fakes.listMembers,
        resolveVisibilityDefault: fakes.resolveVisibilityDefault,
      },
    }),
  }),
  () => import('@timeline/shared/team-scope'),
);
await vi.mock(
  import.meta.resolve('@/components/capture-form'),
  () => ({
    CaptureForm: ({ initialVisibility }: { initialVisibility?: 'private' | 'team' }) => {
      fakes.captureVisibility = initialVisibility ?? null;
      return <div data-testid="capture-form" />;
    },
  }),
  () => import('@/components/capture-form'),
);
await vi.mock(
  import.meta.resolve('@/components/home/capture-dialog'),
  () => ({
    CaptureDialog: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  }),
  () => import('@/components/home/capture-dialog'),
);
await vi.mock(
  import.meta.resolve('@/components/home/workspace-brief'),
  () => ({ WorkspaceBrief: () => null }),
  () => import('@/components/home/workspace-brief'),
);
await vi.mock(
  import.meta.resolve('@/components/home/home-ask-composer'),
  () => ({
    HomeAskComposer: ({ actions }: { actions?: ReactNode }) => <div>{actions}</div>,
  }),
  () => import('@/components/home/home-ask-composer'),
);
await vi.mock(
  import.meta.resolve('@/components/connect-agent/connect-agent-onboarding'),
  () => ({
    ConnectAgentOnboardingCard: () => (
      <div data-testid="home-connect-agent">Connect your agent</div>
    ),
  }),
  () => import('@/components/connect-agent/connect-agent-onboarding'),
);
await vi.mock(
  import.meta.resolve('@/components/onboarding-checklist'),
  () => ({
    OnboardingChecklist: ({ initialData }: { initialData?: { dismissed: boolean } | null }) => {
      fakes.onboardingInitialData = initialData ?? null;
      return <div data-testid="home-onboarding">Team setup checklist</div>;
    },
  }),
  () => import('@/components/onboarding-checklist'),
);
await vi.mock(
  import.meta.resolve('@/components/home/home-team-email'),
  () => ({
    HomeTeamEmail: ({ inboundEmail }: { inboundEmail: string | null }) => {
      fakes.homeTeamEmail = inboundEmail;
      return <div data-testid="home-team-email">Team email</div>;
    },
  }),
  () => import('@/components/home/home-team-email'),
);
await vi.mock(
  import.meta.resolve('@/components/pins/pinned-workspace-preview'),
  () => ({
    PinnedWorkspacePreview: () => <div data-testid="home-pins">Pinned work</div>,
  }),
  () => import('@/components/pins/pinned-workspace-preview'),
);
await vi.mock(
  import.meta.resolve('@/components/timeline-feed'),
  () => ({
    TimelineFeed: (props: {
      compact?: boolean;
      live?: boolean;
      maxMoments?: number;
      emptyLabel?: string;
    }) => {
      fakes.timelineFeedProps = props;
      return <div data-testid="timeline-feed" />;
    },
  }),
  () => import('@/components/timeline-feed'),
);
await vi.mock(
  import.meta.resolve('@/lib/active-team'),
  () => ({ resolveActiveTeam: fakes.resolveActiveTeam }),
  () => import('@/lib/active-team'),
);
await vi.mock(
  import.meta.resolve('@/lib/auth'),
  () => ({
    auth: fakes.auth,
    getRequestIdentity: () => Promise.resolve({ session: null, impersonation: null }),
  }),
  () => import('@/lib/auth'),
);
await vi.mock(
  import.meta.resolve('@/lib/db'),
  () => ({
    db: {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () => Promise.resolve(fakes.teamRow ? [fakes.teamRow] : []),
          }),
        }),
      }),
    },
  }),
  () => import('@/lib/db'),
);
await vi.mock(
  import.meta.resolve('@/lib/hub-status'),
  () => ({
    displayInboundEmail: (team: { slug: string; inboundEmail: string | null } | null) =>
      team?.inboundEmail && !team.inboundEmail.endsWith('@inbound.invalid')
        ? team.inboundEmail
        : null,
    getWorkAttentionSummary: fakes.getWorkAttentionSummary,
    getHomeOpenObjectCounts: fakes.getHomeOpenObjectCounts,
    homeOpenObjectTotal: (counts: Record<string, number>) =>
      Object.entries(counts).reduce(
        (sum, [type, count]) => (type === 'task' ? sum : sum + count),
        0,
      ),
    homeWorkNeedingAttentionCount: (summary: { overdueTasks: number }) => summary.overdueTasks,
  }),
  () => import('@/lib/hub-status'),
);
await vi.mock(
  import.meta.resolve('@/lib/first-run-status'),
  () => ({ loadFirstRunStatus: fakes.loadFirstRunStatus }),
  () => import('@/lib/first-run-status'),
);
await vi.mock(
  import.meta.resolve('@/components/onboarding/first-run-home-capture'),
  () => ({
    FirstRunHomeCapture: ({
      failed,
      ready,
      href,
    }: {
      failed: boolean;
      ready: boolean;
      href: string;
    }) => (
      <a data-testid="first-run-home-capture" href={href}>
        {ready ? 'record ready' : failed ? 'failed' : 'processing'}
      </a>
    ),
  }),
  () => import('@/components/onboarding/first-run-home-capture'),
);
await vi.mock(
  import.meta.resolve('@/lib/onboarding-checklist'),
  () => ({
    loadOnboardingChecklistView: fakes.loadOnboardingChecklistView,
  }),
  () => import('@/lib/onboarding-checklist'),
);
await vi.mock(
  import.meta.resolve('@/lib/sentry-report'),
  () => ({ reportCaughtError: fakes.reportCaughtError }),
  () => import('@/lib/sentry-report'),
);
await vi.mock(
  import.meta.resolve('@/lib/timeline-captured-files'),
  () => ({
    listTimelineCapturedFilesByEventId: fakes.listTimelineCapturedFilesByEventId,
  }),
  () => import('@/lib/timeline-captured-files'),
);
await vi.mock(
  import.meta.resolve('@/lib/timeline-moments'),
  () => ({ buildTimelineMoments: fakes.buildTimelineMoments }),
  () => import('@/lib/timeline-moments'),
);

const { default: HomeDashboardPage } = await import('@/app/app/page');

async function renderHome() {
  const errors: unknown[] = [];
  const stream = await renderToReadableStream(await HomeDashboardPage(), {
    onError: (error) => {
      errors.push(error);
    },
  });
  const html = await new Response(stream).text();
  if (errors.length > 0) throw errors[0];
  return html;
}

beforeEach(() => {
  vi.clearAllMocks();
  fakes.captureVisibility = null;
  fakes.role = 'member';
  fakes.timelineFeedProps = null;
  fakes.auth.mockResolvedValue({ user: { id: 'user-1', name: 'Ada', email: 'ada@example.com' } });
  fakes.resolveActiveTeam.mockResolvedValue({
    active: { teamId: 'team-1', teamName: 'Acme Labs' },
  });
  fakes.getCalendarSettings.mockResolvedValue({ defaultTimezone: 'UTC' });
  fakes.getDashboardSummary.mockResolvedValue({ nudge: null });
  fakes.hasCompletedChatAnswer.mockResolvedValue(false);
  fakes.getWorkAttentionSummary.mockResolvedValue({
    attention: 0,
    overdueTasks: 0,
    pendingApprovals: 0,
  });
  fakes.getHomeOpenObjectCounts.mockResolvedValue({
    task: 0,
    follow_up: 0,
    person: 0,
    company: 0,
    project: 0,
    deal: 0,
  });
  fakes.listEventsPage.mockResolvedValue({ items: [], nextCursor: null });
  fakes.listMomentsPage.mockResolvedValue({ items: [], nextCursor: null });
  fakes.listMembers.mockResolvedValue([]);
  fakes.resolveVisibilityDefault.mockResolvedValue({ visibility: 'team' });
  fakes.listPins.mockResolvedValue({ items: [], nextCursor: null });
  fakes.latestDailyDigest.mockResolvedValue(null);
  fakes.listConnectionAttention.mockResolvedValue([]);
  fakes.listRecoverableJobs.mockResolvedValue([]);
  fakes.listImpactItems.mockResolvedValue({});
  fakes.listArtifactClusters.mockResolvedValue({});
  fakes.listTimelineCapturedFilesByEventId.mockResolvedValue({});
  fakes.buildTimelineMoments.mockReturnValue([]);
  fakes.isPinnedMany.mockResolvedValue({});
  fakes.onboardingInitialData = null;
  fakes.homeTeamEmail = null;
  fakes.getFirstRun.mockResolvedValue(null);
  fakes.loadFirstRunStatus.mockResolvedValue({ firstRun: null });
  fakes.teamRow = { slug: 'acme', inboundEmail: 'acme@inbound.timeline.dev' };
  fakes.loadOnboardingChecklistView.mockResolvedValue({
    dismissed: true,
    items: [{ key: 'first_note', label: 'Capture one timeline event', completed: true }],
  });
});

describe('HomeDashboardPage', () => {
  it('composes the caught-up state without zero-count attention links for a member', async () => {
    const html = await renderHome();

    expect(html).toContain('Acme Labs');
    expect(html).toContain('data-testid="home-onboarding"');
    expect(html.indexOf('data-testid="home-onboarding"')).toBeLessThan(
      html.indexOf('You’re caught up'),
    );
    expect(html).toContain('You’re caught up');
    expect(html).not.toContain('href="/app/approvals"');
    expect(html).not.toContain('href="/app/work"');
    expect(html).not.toContain('href="/app/tasks"');
    expect(html).not.toContain('href="/app/objects"');
    expect(html).not.toContain('href="/app/team/jobs"');
    expect(html).not.toContain('href="/app/connections"');
    expect(fakes.listRecoverableJobs).not.toHaveBeenCalled();
  });

  it('links every nonzero admin attention group to its action', async () => {
    fakes.getWorkAttentionSummary.mockResolvedValue({
      attention: 5,
      overdueTasks: 3,
      pendingApprovals: 2,
    });
    fakes.resolveVisibilityDefault.mockResolvedValue({ visibility: 'private' });
    fakes.role = 'admin';
    fakes.listRecoverableJobs.mockResolvedValue([{}, {}]);
    fakes.listConnectionAttention.mockResolvedValue([{}, {}]);

    const html = await renderHome();

    expect(html).toContain('href="/app/approvals"');
    expect(html).toContain('href="/app/work"');
    expect(html).toContain('href="/app/team/jobs"');
    expect(html).toContain('href="/app/connections"');
    expect(html).toContain('pending approvals');
    expect(html).toContain('items needing attention');
    expect(html).toContain('items need');
    expect(html).toContain('Review connections');
    expect(fakes.captureVisibility).toBe('private');
  });

  it('lists open tasks and a single open-objects group', async () => {
    fakes.getHomeOpenObjectCounts.mockResolvedValue({
      task: 4,
      follow_up: 0,
      person: 6,
      company: 2,
      project: 1,
      deal: 0,
    });

    const html = await renderHome();

    expect(html).toContain('href="/app/tasks"');
    expect(html).toContain('open tasks');
    expect(html).toContain('href="/app/objects"');
    expect(html).toContain('open objects');
    expect(html).toContain('Browse objects');
    expect(html).not.toContain('href="/app/objects?type=person"');
    expect(html).not.toContain('open people');
    expect(html).not.toContain('open companies');
    expect(html).not.toContain('open projects');
    expect(html).not.toContain('open follow-ups');
    expect(html).not.toContain('open deals');
  });

  it('keeps Home previews bounded and its recent-moments feed static', async () => {
    const html = await renderHome();

    expect(fakes.listPins).toHaveBeenCalledWith({ limit: 3 });
    const eventFilters = fakes.listEventsPage.mock.calls[0]?.[0] as { limit: number; to: Date };
    expect(eventFilters.limit).toBe(16);
    expect(eventFilters.to).toBeInstanceOf(Date);
    expect(eventFilters.to.getTime()).toBeLessThanOrEqual(Date.now());
    // Recent activity reads only the newest materialized moments it shows.
    expect(fakes.listMomentsPage).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 4, to: expect.any(Date) as Date }),
    );
    expect(fakes.timelineFeedProps).toMatchObject({
      compact: true,
      live: false,
      maxMoments: 4,
      emptyLabel: 'Your timeline starts with a source',
    });
    expect(html).not.toContain('>Attention<');
    expect(html).not.toContain('>Recent moments<');
    expect(html).toContain('aria-label="Recent moments"');
    expect(html).toContain('href="/app/timeline"');
    expect(html).toContain('View timeline');
  });

  it('renders workspace email and primary activity in independently streamed sections', async () => {
    const html = await renderHome();

    expect(fakes.homeTeamEmail).toBe('acme@inbound.timeline.dev');
    expect(html).toContain('data-testid="home-team-email"');
    expect(html).toContain('data-testid="home-pins"');
    expect(html).toContain('aria-label="Recent moments"');
    expect(html).toContain('aria-label="Workspace context"');
  });

  it('still renders Home when the inbound address is not configured', async () => {
    fakes.teamRow = { slug: 'acme', inboundEmail: 'acme@inbound.invalid' };

    const html = await renderHome();

    expect(html).toContain('data-testid="home-team-email"');
    expect(fakes.homeTeamEmail).toBeNull();
  });

  it('passes the server checklist snapshot into the Home setup panel', async () => {
    const snapshot = {
      dismissed: true,
      items: [{ key: 'first_note', label: 'Capture one timeline event', completed: true }],
    };
    fakes.loadOnboardingChecklistView.mockResolvedValue(snapshot);

    await renderHome();

    expect(fakes.loadOnboardingChecklistView).toHaveBeenCalledOnce();
    const loadArgs = fakes.loadOnboardingChecklistView.mock.calls[0]?.[0];
    expect(loadArgs?.teamId).toBe('team-1');
    expect(loadArgs?.userId).toBe('user-1');
    expect(loadArgs?.starterPath).toBeNull();
    expect(typeof loadArgs?.getChecklistState).toBe('function');
    expect(fakes.onboardingInitialData).toEqual(snapshot);
  });

  it('still renders Home when the checklist snapshot fails to load', async () => {
    fakes.loadOnboardingChecklistView.mockRejectedValue(new Error('checklist unavailable'));

    const html = await renderHome();

    expect(html).toContain('data-testid="home-onboarding"');
    expect(fakes.onboardingInitialData).toBeNull();
    expect(fakes.reportCaughtError).toHaveBeenCalledWith(expect.any(Error), {
      surface: 'render',
      operation: 'onboarding_checklist',
    });
  });

  it('hides billing nudges from members', async () => {
    fakes.getDashboardSummary.mockResolvedValue({
      nudge: {
        kind: 'free_near_limit',
        title: 'You are close to the Free allowance',
        body: 'Add a payment method before the next Ask.',
        href: '/app/team?section=billing',
        ctaLabel: 'Review billing',
      },
    });

    const html = await renderHome();

    expect(html).not.toContain('data-billing-nudge');
    expect(html).not.toContain('You are close to the Free allowance');
    expect(fakes.getDashboardSummary).toHaveBeenCalledWith({ canManageBilling: false });
  });

  it('shows admins the billing nudge explanation', async () => {
    fakes.role = 'owner';
    fakes.getDashboardSummary.mockResolvedValue({
      nudge: {
        kind: 'free_near_limit',
        title: 'You are close to the Free allowance',
        body: 'Add a payment method before the next Ask.',
        href: '/app/team?section=billing',
        ctaLabel: 'Review billing',
      },
    });

    const html = await renderHome();

    expect(html).toContain('data-billing-nudge="free_near_limit"');
    expect(html).toContain('You are close to the Free allowance');
    expect(html).toContain('Review billing');
    expect(html).toContain('href="/app/team?section=billing"');
    expect(html).toContain('Add a payment method before the next Ask.');
    expect(html).not.toContain('See pricing');
    expect(fakes.getDashboardSummary).toHaveBeenCalledWith({ canManageBilling: true });
  });

  it('tells an admin of a Free workspace that is out of usage what is paused and how to upgrade', async () => {
    fakes.role = 'owner';
    fakes.getDashboardSummary.mockResolvedValue({
      account: { planId: 'free' },
      freeRemaining: { includedUsageCents: 0 },
      costBearingPaused: true,
      nudge: {
        kind: 'free_exhausted',
        title: 'Free allowance used up',
        body: 'New AI processing can resume when Included usage resets.',
        href: '/app/team?section=billing',
        ctaLabel: 'View billing',
      },
    });

    const html = await renderHome();

    expect(html).toContain('data-billing-banner');
    expect(html).toContain('Briefs, digest emails and new AI processing are paused');
    expect(html).toContain('out of Included usage');
    expect(html).toContain('href="/app/team?section=billing#change-plan"');
    expect(html).not.toContain('data-billing-nudge');
  });

  it('does not claim usage ran out when billing paused a workspace with allowance left', async () => {
    fakes.role = 'owner';
    fakes.getDashboardSummary.mockResolvedValue({
      account: { planId: 'free' },
      freeRemaining: { includedUsageCents: 120 },
      costBearingPaused: true,
      nudge: null,
    });

    const html = await renderHome();

    expect(html).toContain('data-billing-banner');
    expect(html).toContain('AI usage is paused for this workspace');
    expect(html).not.toContain('out of Included usage');
  });

  it('sends a member of a paused workspace to usage, not to billing', async () => {
    fakes.getDashboardSummary.mockResolvedValue({
      account: { planId: 'free' },
      freeRemaining: { includedUsageCents: 0 },
      costBearingPaused: true,
      nudge: null,
    });

    const html = await renderHome();

    expect(html).toContain('data-billing-banner');
    expect(html).toContain('href="/app/usage"');
    expect(html).not.toContain('change-plan');
  });

  it('shows no pause banner while a workspace still has usage left', async () => {
    fakes.getDashboardSummary.mockResolvedValue({
      account: { planId: 'free' },
      costBearingPaused: false,
      nudge: null,
    });

    expect(await renderHome()).not.toContain('data-billing-banner');
  });

  it('still renders Home when the billing dashboard fails to load', async () => {
    fakes.getDashboardSummary.mockRejectedValue(new Error('billing unavailable'));

    const html = await renderHome();

    expect(html).toContain('Acme Labs');
    expect(html).not.toContain('data-billing-nudge');
    expect(fakes.reportCaughtError).toHaveBeenCalledWith(expect.any(Error), {
      surface: 'render',
      operation: 'billing_dashboard',
    });
  });

  const capture = {
    phase: 'processing',
    starterPath: 'document',
    teamId: 'team-1',
    startedByUserId: 'user-1',
    starterSelectedAt: new Date('2026-03-29T11:30:00Z'),
  };

  it('keeps a processing first-run capture visible after the owner leaves setup', async () => {
    fakes.getFirstRun.mockResolvedValue(capture);
    fakes.loadFirstRunStatus.mockResolvedValue({
      firstRun: capture,
    });

    const html = await renderHome();

    expect(html).toContain('data-testid="first-run-home-capture"');
    expect(html).toContain('processing');
    expect(fakes.loadFirstRunStatus).toHaveBeenCalledWith(
      expect.objectContaining({ teamId: 'team-1', userId: 'user-1' }),
    );
  });

  it('opens the cited record when capture lands after leaving setup', async () => {
    fakes.getFirstRun.mockResolvedValue(capture);
    fakes.loadFirstRunStatus.mockResolvedValue({
      firstRun: {
        ...capture,
        phase: 'record',
        firstCaptureLandedAt: new Date('2026-03-29T11:35:00Z'),
      },
      record: { processingSteps: [], sources: [{ href: '/app/documents/example' }] },
    });

    await expect(renderHome()).rejects.toThrow(
      'redirect:/app/onboarding/record?capture=' +
        encodeURIComponent('team-1.document.' + String(capture.starterSelectedAt.getTime())),
    );
  });

  it('shows a failed first-run capture on Home', async () => {
    fakes.getFirstRun.mockResolvedValue({ ...capture, phase: 'failed', starterPath: 'website' });

    const html = await renderHome();

    expect(html).toContain('data-testid="first-run-home-capture"');
    expect(html).toContain('failed');
    expect(html).toContain(
      '/onboarding?capture=team-1.website.' + String(capture.starterSelectedAt.getTime()),
    );
    expect(fakes.loadFirstRunStatus).not.toHaveBeenCalled();
  });

  it.each(['document', 'email', 'slack', 'telegram', 'website'])(
    'sends an unavailable %s capture to the record page with the same capture link',
    async (starterPath) => {
      const firstRun = {
        ...capture,
        phase: 'processing',
        starterPath,
      };
      const landed = {
        ...firstRun,
        phase: 'record' as const,
        firstCaptureLandedAt: new Date('2026-03-29T11:35:00Z'),
      };
      fakes.getFirstRun.mockResolvedValue(firstRun);
      fakes.loadFirstRunStatus.mockResolvedValue({
        firstRun: landed,
        record: { processingSteps: [], sources: [] },
      });

      await expect(renderHome()).rejects.toThrow(
        'redirect:/app/onboarding/record?capture=' +
          encodeURIComponent(
            `team-1.${starterPath}.${String(capture.starterSelectedAt.getTime())}`,
          ),
      );
    },
  );

  it('stops waiting on Home when document extract failed', async () => {
    fakes.getFirstRun.mockResolvedValue(capture);
    fakes.loadFirstRunStatus.mockResolvedValue({
      firstRun: capture,
      record: { processingSteps: [{ id: 'extract', status: 'failed' }] },
    });

    const html = await renderHome();

    expect(html).toContain('data-testid="first-run-home-capture"');
    expect(html).toContain('failed');
  });
});

it('keeps Home usable when optional Team eligibility cannot be loaded', async () => {
  fakes.role = 'owner';
  fakes.getDashboardSummary.mockResolvedValue({
    account: { planId: 'free' },
    nudge: null,
    restrictionReason: null,
  });
  fakes.hasCompletedChatAnswer.mockRejectedValue(new Error('lookup unavailable'));
  const html = await renderHome();
  expect(html).toContain('Acme Labs');
  expect(html).not.toContain('Optional Team suggestion');
  expect(fakes.reportCaughtError).toHaveBeenCalledWith(expect.any(Error), {
    surface: 'render',
    operation: 'team_suggestion',
  });
});

it('shows optional Team followup only for an unrestricted Free admin with an answer', async () => {
  fakes.role = 'owner';
  fakes.getDashboardSummary.mockResolvedValue({
    account: { planId: 'free' },
    nudge: null,
    restrictionReason: null,
  });
  fakes.hasCompletedChatAnswer.mockResolvedValue(false);
  expect(await renderHome()).not.toContain('Optional Team suggestion');
  fakes.hasCompletedChatAnswer.mockResolvedValue(true);
  expect(await renderHome()).toContain('Optional Team suggestion');
  fakes.role = 'member';
  expect(await renderHome()).not.toContain('Optional Team suggestion');
  fakes.role = 'owner';
  fakes.getDashboardSummary.mockResolvedValue({
    account: { planId: 'free' },
    nudge: null,
    restrictionReason: 'email_unverified',
  });
  expect(await renderHome()).not.toContain('Optional Team suggestion');
  fakes.getDashboardSummary.mockResolvedValue({
    account: { planId: 'team' },
    nudge: null,
    restrictionReason: null,
  });
  expect(await renderHome()).not.toContain('Optional Team suggestion');
});
