import type { withTeam } from '@timeline/shared/team-scope';
import type { Metadata } from 'next';
import { z } from 'zod';

import { ApprovalsClient } from '@/components/approvals/approvals-client';
import { CollectionToolbar } from '@/components/collections/collection-toolbar';
import { ParamLink, PendingRegion } from '@/components/navigation-pending';
import { GuidedContinue } from '@/components/onboarding/guided-continue';
import { RefreshSuggestions } from '@/components/onboarding/refresh-suggestions';
import { PageHeader } from '@/components/page-header';
import { SaveViewButton } from '@/components/saved-views/save-view-button';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import { requirePageScope } from '@/lib/action-scope';
import {
  APPROVAL_STATUS_FILTERS,
  type ApprovalStatusFilter,
  loadApprovalsPage,
} from '@/lib/collection-page-loaders';
import {
  advanceFirstRunOnVisit,
  isGuidedFirstRunPhase,
  readFirstRunOnVisit,
} from '@/lib/first-run-visit';
import { guidedApprovalItemIds } from '@/lib/guided-approval-items';

export const metadata: Metadata = {
  title: 'Approvals',
  description: 'Review pending agent suggestions and approvals.',
};

const STATUS_LABELS: Record<ApprovalStatusFilter, string> = {
  pending: 'Pending',
  failed: 'Needs you',
  resolved: 'Resolved',
  all: 'All',
};

const EMPTY_STATES: Record<
  ApprovalStatusFilter,
  { title: string; body: string; href?: string; action?: string }
> = {
  pending: {
    title: 'No proposals to review',
    body: 'The timeline is collecting events. Proposals will appear here when something needs a decision.',
    href: '/app/timeline',
    action: 'Open timeline',
  },
  failed: {
    title: 'Nothing needs you',
    body: 'Proposals that need a choice before they can be accepted will appear here.',
  },
  resolved: {
    title: 'No resolved approvals',
    body: 'Accepted, rejected, and superseded approvals will appear here.',
  },
  all: {
    title: 'No proposals to review',
    body: 'The timeline is collecting events. Proposals will appear here when something needs a decision.',
    href: '/app/timeline',
    action: 'Open timeline',
  },
};

interface PageProps {
  searchParams: Promise<{ status?: string; boardId?: string; project?: string; decision?: string }>;
}

async function loadGuidedApprovals(scope: ReturnType<typeof withTeam>): Promise<boolean> {
  const firstRun = await readFirstRunOnVisit(scope, 'approve');
  await advanceFirstRunOnVisit(scope, firstRun, 'approve');
  return Boolean(firstRun && isGuidedFirstRunPhase(firstRun.phase));
}

function approvalsSubtitle(guided: boolean): string {
  return guided
    ? 'Eligible changes apply automatically under workspace policy. Review any pending changes here. Rejecting a suggestion keeps its source in your event history.'
    : 'Review pending changes and see past decisions.';
}

function GuidedApprovalsChrome({ enabled }: { enabled: boolean }) {
  if (!enabled) return null;
  return <p className="text-xs text-fg-dim">Approvals · from this capture</p>;
}

function GuidedApprovalsContinue({ enabled }: { enabled: boolean }) {
  if (!enabled) return null;
  return (
    <GuidedContinue
      phase="live"
      href="/app/onboarding/live"
      label="Continue"
      hint="Anything you leave stays in Work → Approvals."
    />
  );
}

function ApprovalFiltersToolbar({
  status,
  filters,
  projects,
  counts,
  showCounts,
}: {
  status: ApprovalStatusFilter;
  filters: Record<string, string>;
  projects: { id: string; canonicalName: string }[];
  counts: { pending: number; failed: number };
  showCounts: boolean;
}) {
  return (
    <CollectionToolbar>
      <CollectionToolbar.Search>
        <nav className="flex flex-wrap gap-1" aria-label="Approval status filters">
          {APPROVAL_STATUS_FILTERS.map((filter) => (
            <ParamLink
              key={filter}
              href={`/app/approvals?${new URLSearchParams({ ...filters, status: filter }).toString()}`}
              aria-current={status === filter ? 'page' : undefined}
              className={`inline-flex min-h-9 items-center rounded-sm px-2.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-strong ${
                status === filter
                  ? 'bg-signal-soft text-signal'
                  : 'text-fg-muted hover:bg-surface-2 hover:text-fg'
              }`}
            >
              {STATUS_LABELS[filter]}
              {showCounts && (filter === 'pending' || filter === 'failed')
                ? ` ${counts[filter]}`
                : ''}
            </ParamLink>
          ))}
        </nav>
      </CollectionToolbar.Search>
      <CollectionToolbar.Filters>
        <form action="/app/approvals" className="flex flex-wrap items-end gap-2">
          <input type="hidden" name="status" value={status} />
          {filters.boardId ? <input type="hidden" name="boardId" value={filters.boardId} /> : null}
          <label className="block space-y-1 text-xs">
            Project
            <NativeSelect name="project" defaultValue={filters.project ?? ''}>
              <option value="">All projects</option>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.canonicalName}
                </option>
              ))}
            </NativeSelect>
          </label>
          <label className="block space-y-1 text-xs">
            Change type
            <NativeSelect name="decision" defaultValue={filters.decision ?? ''}>
              <option value="">All changes</option>
              <option value="1">Decisions</option>
            </NativeSelect>
          </label>
          <Button size="sm" variant="outline" type="submit">
            Apply filters
          </Button>
        </form>
      </CollectionToolbar.Filters>
    </CollectionToolbar>
  );
}

function getApprovalFilters(params: Awaited<PageProps['searchParams']>) {
  const status = APPROVAL_STATUS_FILTERS.includes(params.status as ApprovalStatusFilter)
    ? (params.status as ApprovalStatusFilter)
    : 'pending';
  const projectId = z.uuid().safeParse(params.project).data;
  const decisionOnly = params.decision === '1';
  const approvalFilters = {
    status,
    ...(params.boardId ? { boardId: params.boardId } : {}),
    ...(projectId ? { project: projectId } : {}),
    ...(decisionOnly ? { decision: '1' } : {}),
  };
  return {
    status,
    projectId,
    decisionOnly,
    approvalFilters,
    showCounts: !params.boardId && !projectId && !decisionOnly,
  };
}

export default async function ApprovalsPage({ searchParams }: PageProps) {
  const { scope } = await requirePageScope();
  const guidedApprovals = await loadGuidedApprovals(scope);
  const itemIds = guidedApprovals ? await guidedApprovalItemIds(scope) : undefined;
  const params = await searchParams;
  const { status, projectId, decisionOnly, approvalFilters, showCounts } =
    getApprovalFilters(params);
  const [page, calendarSettings, approvalCounts, projects] = await Promise.all([
    loadApprovalsPage(scope, {
      status,
      cursor: null,
      boardId: params.boardId,
      projectId,
      decisionOnly,
      itemIds,
    }),
    scope.calendar.getCalendarSettings(),
    scope.suggestions.getApprovalItemCounts({ itemIds }),
    scope.objects.listObjects({ type: 'project', archived: false, limit: 100 }),
  ]);
  const visibleSuggestions = page.suggestions;
  const inventoryCount =
    showCounts && (status === 'pending' || status === 'failed') ? approvalCounts[status] : null;

  return (
    <div data-app-width="overview" className="space-y-4">
      <PageHeader
        variant="default"

        title="Approvals"
        trailing={<SaveViewButton collection="approvals" filters={approvalFilters} />}
        subtitle={
          params.boardId
            ? 'Membership changes for this board. Each decision is separate from object approval.'
            : approvalsSubtitle(guidedApprovals)
        }
        metadata={[
          ...(inventoryCount !== null
            ? [
                {
                  label: status === 'pending' ? 'To review' : 'Needs you',
                  value: inventoryCount,
                  mono: true,
                },
              ]
            : []),
        ]}
      />
      <div>
        <ApprovalFiltersToolbar
          status={status}
          filters={approvalFilters}
          projects={projects}
          counts={approvalCounts}
          showCounts={showCounts}
        />
        <PendingRegion>
          <GuidedApprovalsChrome enabled={guidedApprovals} />
          <ApprovalsClient
            layout="inbox"
            key={`${status}:${params.boardId ?? 'all'}:${projectId ?? 'all'}:${decisionOnly}`}
            boardId={params.boardId}
            projectId={projectId}
            decisionOnly={decisionOnly}
            suggestions={visibleSuggestions}
            nextCursor={page.nextCursor}
            status={status}
            guided={guidedApprovals}
            timezone={calendarSettings.defaultTimezone}
            emptyState={EMPTY_STATES[status]}
          />
        </PendingRegion>
      </div>
      {guidedApprovals && visibleSuggestions.length === 0 ? <RefreshSuggestions /> : null}
      <GuidedApprovalsContinue enabled={guidedApprovals} />
    </div>
  );
}
