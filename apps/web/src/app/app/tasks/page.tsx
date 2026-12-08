import { getEnv } from '@timeline/shared/env';
import type { ObjectListFilter } from '@timeline/shared/objects';
import { TASK_PRIMARY_PROJECT_LOOKUP_LIMIT } from '@timeline/shared/objects/types';
import { withTeam } from '@timeline/shared/team-scope';
import { ListTodo, Plus } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';

import { ApprovalsClient } from '@/components/approvals/approvals-client';
import { EmptyState } from '@/components/empty-state';
import { PageHeader } from '@/components/page-header';
import { SaveViewButton } from '@/components/saved-views/save-view-button';
import { TaskBoard } from '@/components/tasks/task-board';
import { TaskCategoryFilterRefresh } from '@/components/tasks/task-category-filter-refresh';
import { TaskViewToggle } from '@/components/tasks/task-view-toggle';
import { Button } from '@/components/ui/button';
import { WorkFilterBar } from '@/components/work-filter-bar';
import { resolveActiveTeam } from '@/lib/active-team';
import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { displayMemberLabel } from '@/lib/display-labels';
import type { ObjectRowsPage } from '@/lib/object-page';
import { loadProjectFilterRows } from '@/lib/project-filter-options';
import { serializeSuggestionBundle } from '@/lib/suggestions';
import { countTaskRows, loadTaskRowsPage } from '@/lib/task-page';
import { TASK_STATUS_COLUMNS } from '@/lib/task-statuses';
import {
  WORK_FILTER_PARAM_KEYS,
  hasActiveWorkFilters,
  parseWorkFilters,
  taskCategoryFilterKeys,
  taskObjectFilterFromWorkFilters,
  workFilterHiddenParams,
} from '@/lib/work-filters';

export const metadata: Metadata = {
  title: 'Tasks',
  description: 'Review tasks discovered from timeline activity.',
};

type TaskView = 'kanban' | 'list';

function taskParam(value: string | string[] | undefined): string | null {
  const v = Array.isArray(value) ? value[0] : value;
  return typeof v === 'string' && v.length > 0 ? v : null;
}

function viewParam(value: string | string[] | undefined): TaskView {
  const v = Array.isArray(value) ? value[0] : value;
  return v === 'kanban' ? 'kanban' : 'list';
}

export default async function TasksPage({ searchParams }: PageProps<'/app/tasks'>) {
  const {
    rows,
    counts,
    pendingTaskItems,
    filters,
    activeFilters,
    inventoryCounts,
    hiddenFilterParams,
    memberOptions,
    projects,
    view,
    selectedVisibleTaskId,
    taskLoadFilterParams,
    categoryFilterBaseline,
    taskPinState,
    selectedTaskDetail,
    selectedTaskPinned,
    session,
    primaryProjects,
    taskPage,
    taskCategoriesEnabled,
    taskSuggestions,
  } = await loadTasksPage({ searchParams });
  return (
    <div
      data-app-width="collection"
      data-app-layout="full-bleed"
      className="flex h-full min-h-0 min-w-0 flex-col"
    >
      <PageHeader
        variant="collection"
        title="Tasks"
        trailing={<SaveViewButton collection="tasks" filters={{ ...taskLoadFilterParams, view }} />}
        subtitle="Assigned work and follow-ups from your timeline."
        metadata={[
          { label: 'Total', value: counts.total, mono: true },
          { label: 'Open', value: counts.open, mono: true },
          ...(pendingTaskItems > 0
            ? [
                {
                  label: 'Approvals',
                  value: pendingTaskItems,
                  mono: true,
                  signal: true,
                  href: '/app/approvals?status=pending',
                  ariaLabel: `${pendingTaskItems} pending task approvals`,
                },
              ]
            : []),
          ...(counts.overdue > 0
            ? [
                {
                  label: 'Overdue',
                  value: counts.overdue,
                  mono: true,
                  danger: true,
                  href: '/app/tasks?due=overdue',
                  ariaLabel: `${counts.overdue} overdue tasks`,
                },
              ]
            : []),
        ]}
        className="w-full shrink-0 px-4 md:px-8"
      />

      <WorkFilterBar
        actions={
          <Button asChild variant="ghost" size="sm">
            <Link href="/app/objects/new?returnTo=%2Fapp%2Ftasks">
              <Plus aria-hidden="true" className="size-4" />
              New task
            </Link>
          </Button>
        }
        mode="tasks"
        basePath="/app/tasks"
        filters={filters}
        active={activeFilters}
        resultCount={counts.total}
        totalCount={inventoryCounts?.total ?? counts.total}
        hiddenParams={hiddenFilterParams}
        members={memberOptions}
        projects={projects.map((project) => ({ id: project.id, label: project.canonicalName }))}
        statusOptions={TASK_STATUS_COLUMNS}
        viewControls={
          <TaskViewToggle
            view={view}
            selectedTaskId={selectedVisibleTaskId}
            filterParams={taskLoadFilterParams}
          />
        }
      />

      {categoryFilterBaseline ? (
        <TaskCategoryFilterRefresh
          surface="tasks"
          filters={filters}
          baselineToken={categoryFilterBaseline.token}
        />
      ) : null}

      {rows.length === 0 ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <TasksEmptyState
            activeFilters={activeFilters}
            pendingTaskItems={pendingTaskItems}
            view={view}
          />
        </div>
      ) : (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {
            <LoadedTaskBoard
              rows={rows}
              taskPinState={taskPinState}
              selectedVisibleTaskId={selectedVisibleTaskId}
              selectedTaskDetail={selectedTaskDetail}
              selectedTaskPinned={selectedTaskPinned}
              session={session}
              view={view}
              memberOptions={memberOptions}
              projects={projects}
              primaryProjects={primaryProjects}
              counts={counts}
              taskPage={taskPage}
              taskLoadFilterParams={taskLoadFilterParams}
              categoryFilterBaseline={categoryFilterBaseline}
              taskCategoriesEnabled={taskCategoriesEnabled}
            />
          }
        </div>
      )}

      {taskSuggestions.length > 0 ? (
        <ApprovalsClient
          suggestions={taskSuggestions}
          allowBulkAccept={false}
          taskCategoriesEnabled={taskCategoriesEnabled}
          folded={{
            title: 'Task approvals',
            summaryClassName: 'min-h-12 cursor-pointer list-none pr-16 pb-3',
            summary: {
              singular: 'pending task proposal',
              plural: 'pending task proposals',
            },
            className:
              rows.length > 0
                ? 'mx-4 border-t border-border pt-4 md:mx-8'
                : 'border-t border-border pt-4',
          }}
        />
      ) : null}
    </div>
  );
}

function LoadedTaskBoard({
  rows,
  taskPinState,
  selectedVisibleTaskId,
  selectedTaskDetail,
  selectedTaskPinned,
  session,
  view,
  memberOptions,
  projects,
  primaryProjects,
  counts,
  taskPage,
  taskLoadFilterParams,
  categoryFilterBaseline,
  taskCategoriesEnabled,
}: Pick<
  Awaited<ReturnType<typeof loadTasksPage>>,
  | 'rows'
  | 'taskPinState'
  | 'selectedVisibleTaskId'
  | 'selectedTaskDetail'
  | 'selectedTaskPinned'
  | 'session'
  | 'view'
  | 'memberOptions'
  | 'projects'
  | 'primaryProjects'
  | 'counts'
  | 'taskPage'
  | 'taskLoadFilterParams'
  | 'categoryFilterBaseline'
  | 'taskCategoriesEnabled'
>) {
  return (
    <TaskBoard
      rows={rows.map((row) => ({
        ...row,
        pinned: taskPinState[`object:${row.id}`] ?? false,
      }))}
      columns={[...TASK_STATUS_COLUMNS]}
      selectedTaskId={selectedVisibleTaskId}
      selectedTaskContext={selectedTaskDetail?.connectedWork ?? null}
      selectedTaskProvenance={selectedTaskDetail?.provenance ?? null}
      selectedTaskNotes={selectedTaskDetail?.notes ?? []}
      selectedTaskRecentChanges={selectedTaskDetail?.recentChanges ?? []}
      selectedTaskPinned={selectedTaskPinned}
      currentUserId={session.user.id}
      view={view}
      members={memberOptions}
      projects={projects.map((project) => ({ id: project.id, label: project.canonicalName }))}
      primaryProjects={primaryProjects}
      initialProjectsHydrated
      totalCount={counts.total}
      nextCursor={taskPage.nextCursor}
      filterParams={taskLoadFilterParams}
      categoryFilterRefreshToken={categoryFilterBaseline?.token}
      taskCategoriesEnabled={taskCategoriesEnabled}
    />
  );
}
function TasksEmptyState({
  activeFilters,
  pendingTaskItems,
  view,
}: {
  activeFilters: boolean;
  pendingTaskItems: number;
  view: string;
}) {
  return (
    <EmptyState
      icon={ListTodo}
      title={activeFilters ? 'No tasks match this filter' : 'No active tasks'}
      body={
        activeFilters
          ? 'The task archive is still intact. Clear the filters or broaden the slice to see more work.'
          : pendingTaskItems > 0
            ? 'Pending task proposals are waiting below. Accepted proposals will appear on the board.'
            : 'Tasks are proposed from captured decisions, meetings, and follow-ups. Capture one commitment to start the task board.'
      }
      href={
        activeFilters
          ? view === 'list'
            ? '/app/tasks?view=list'
            : '/app/tasks'
          : pendingTaskItems > 0
            ? '/app/approvals'
            : '/app#capture'
      }
      action={
        activeFilters
          ? 'Clear filters'
          : pendingTaskItems > 0
            ? 'Review proposals'
            : 'Capture a follow-up'
      }
    />
  );
}
async function resolveSelectedTask(
  taskPage: ObjectRowsPage,
  selectedTaskId: string | null,
  scope: ReturnType<typeof withTeam>,
  taskFilter: ObjectListFilter,
) {
  let rows = taskPage.rows;
  let selectedVisibleTaskId = rows.some((row) => row.id === selectedTaskId) ? selectedTaskId : null;
  if (selectedTaskId && !selectedVisibleTaskId) {
    const [selectedTask] = await scope.objects.listObjects({
      ...taskFilter,
      id: selectedTaskId,
      limit: 1,
    });
    if (selectedTask) {
      rows = [selectedTask, ...rows];
      selectedVisibleTaskId = selectedTask.id;
    }
  }
  return { selectedVisibleTaskId, rows };
}

async function loadTasksPage({ searchParams }: Pick<PageProps<'/app/tasks'>, 'searchParams'>) {
  const [session, query] = await Promise.all([auth(), searchParams]);
  if (!session?.user) redirect('/sign-in');
  const { active } = await resolveActiveTeam(session.user.id);
  if (!active) redirect('/sign-in');

  const scope = withTeam(db, active.teamId, session.user.id);
  const now = new Date();
  const calendarSettings = await scope.calendar.getCalendarSettings();
  const filterTime = { now, timezone: calendarSettings.defaultTimezone };
  const taskCategoriesEnabled = getEnv().TASK_CATEGORY_UI_ENABLED;
  const selectedTaskId = taskParam(query.task);
  const filters = parseWorkFilters(query, {
    taskCategoriesEnabled,
  });
  const categoryKeys = taskCategoryFilterKeys(filters);
  const categoryFilterBaseline =
    categoryKeys.length > 0
      ? await scope.objects.getTaskCategoryFilterRefreshState(
          taskObjectFilterFromWorkFilters({ ...filters, category: '' }, filterTime),
          categoryKeys,
        )
      : null;
  const taskFilter = taskObjectFilterFromWorkFilters(filters, filterTime);
  const activeFilters = hasActiveWorkFilters(filters);
  const unfilteredTaskFilter = taskObjectFilterFromWorkFilters(
    parseWorkFilters({}, { taskCategoriesEnabled }),
    filterTime,
  );
  const [projects, taskPage, counts, inventoryCounts, pendingSuggestions, members] =
    await Promise.all([
      loadProjectFilterRows({
        listObjects: (filter) => scope.objects.listObjects(filter),
        selected: filters.project,
        includeArchivedSelected: true,
      }),
      loadTaskRowsPage(scope.objects, null, taskFilter),
      countTaskRows(scope.objects, now, taskFilter, calendarSettings.defaultTimezone),
      activeFilters
        ? countTaskRows(scope.objects, now, unfilteredTaskFilter, calendarSettings.defaultTimezone)
        : Promise.resolve(null),
      scope.suggestions.listPendingSuggestions(),
      scope.timeline.listMembers(),
    ]);
  const { selectedVisibleTaskId, rows } = await resolveSelectedTask(
    taskPage,
    selectedTaskId,
    scope,
    taskFilter,
  );
  const taskIds = rows.map((row) => row.id);
  const projectLookups = Array.from(
    { length: Math.ceil(taskIds.length / TASK_PRIMARY_PROJECT_LOOKUP_LIMIT) },
    (_, page) => {
      const offset = page * TASK_PRIMARY_PROJECT_LOOKUP_LIMIT;
      return scope.objects.listPrimaryProjectsForTasks(
        taskIds.slice(offset, offset + TASK_PRIMARY_PROJECT_LOOKUP_LIMIT),
      );
    },
  );
  const [selectedTaskDetail, selectedTaskPinned, primaryProjectPages, taskPinState] =
    await Promise.all([
      selectedVisibleTaskId
        ? scope.objects.getObject(selectedVisibleTaskId)
        : Promise.resolve(null),
      selectedVisibleTaskId
        ? scope.pins.isPinned({ kind: 'object', key: selectedVisibleTaskId })
        : Promise.resolve(false),
      Promise.all(projectLookups),
      scope.pins.isPinnedMany(taskIds.map((id) => ({ kind: 'object' as const, key: id }))),
    ]);
  const memberOptions = members.map((member) => ({
    id: member.userId,
    label: displayMemberLabel(member),
    name: member.name ?? undefined,
    email: member.email,
  }));
  const taskSuggestions = pendingSuggestions.flatMap((bundle) => {
    const items = bundle.items.filter(
      (item) => item.targetKind === 'task' && item.status === 'pending',
    );
    return items.length > 0 ? [serializeSuggestionBundle({ ...bundle, items })] : [];
  });
  const pendingTaskItems = taskSuggestions.reduce((sum, bundle) => sum + bundle.items.length, 0);
  const view = viewParam(query.view);
  const hiddenFilterParams = workFilterHiddenParams(query, ['view']);
  const taskLoadFilterParams = workFilterHiddenParams(query, WORK_FILTER_PARAM_KEYS);

  return {
    rows,
    counts,
    pendingTaskItems,
    filters,
    active,
    activeFilters,
    inventoryCounts,
    hiddenFilterParams,
    members,
    memberOptions,
    projects,
    view,
    selectedTaskId,
    selectedVisibleTaskId,
    taskLoadFilterParams,
    categoryFilterBaseline,
    taskPinState,
    selectedTaskDetail,
    selectedTaskPinned,
    session,
    primaryProjects: primaryProjectPages.flat(),
    taskPage,
    taskCategoriesEnabled,
    taskSuggestions,
  };
}
