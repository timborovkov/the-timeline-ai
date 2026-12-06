import { users } from '@timeline/db';
import { getEnv } from '@timeline/shared/env';
import { withTeam } from '@timeline/shared/team-scope';
import { inArray } from 'drizzle-orm';
import { Plus, Shapes } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import { EmptyState } from '@/components/empty-state';
import { ObjectCleanupList } from '@/components/objects/object-cleanup-list';
import { ObjectCleanupSuggestions } from '@/components/objects/object-cleanup-suggestions';
import { ObjectIndexPeek } from '@/components/objects/object-index-peek';
import { ObjectListViewport } from '@/components/objects/object-list-viewport';
import { PageHeader } from '@/components/page-header';
import { SaveViewButton } from '@/components/saved-views/save-view-button';
import { TaskCategoryFilterRefresh } from '@/components/tasks/task-category-filter-refresh';
import { WorkFilterBar } from '@/components/work-filter-bar';
import { resolveActiveTeam } from '@/lib/active-team';
import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { displayMemberLabel } from '@/lib/display-labels';
import { loadObjectRowsPage, objectIndexFilterFromWorkFilters } from '@/lib/object-page';
import { OBJECT_TYPE_LABELS } from '@/lib/object-type-labels';
import { loadProjectFilterRows } from '@/lib/project-filter-options';
import { serializeSuggestionBundle } from '@/lib/suggestions';
import {
  WORK_FILTER_PARAM_KEYS,
  hasActiveWorkFilters,
  objectListFilterFromWorkFilters,
  parseWorkFilters,
  taskCategoryFilterKeys,
  workFilterHiddenParams,
} from '@/lib/work-filters';

export const metadata: Metadata = {
  title: 'Objects',
  description: 'Browse tracked timeline objects.',
};

function objectIdsForMergeSuggestion(item: { proposedPayload: unknown }): string[] {
  if (!item.proposedPayload || typeof item.proposedPayload !== 'object') return [];
  const payload = item.proposedPayload as Record<string, unknown>;
  const objectIds = payload.objectIds;
  if (!Array.isArray(objectIds)) return [];
  const ids = objectIds.filter((value): value is string => typeof value === 'string');
  const survivorId = typeof payload.survivorId === 'string' ? payload.survivorId : null;
  if (!survivorId || !ids.includes(survivorId)) return ids;
  return [survivorId, ...ids.filter((id) => id !== survivorId)];
}

export default async function ObjectsIndexPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const {
    selectedObjectDetail,
    selectedObjectPinned,
    selectedPrimaryProject,
    userId,
    objectPage,
    totalCount,
    singleType,
    filters,
    inventoryTotal,
    filterBarHiddenParams,
    memberOptions,
    projects,
    categoryFilterBaseline,
    cleanupSuggestions,
    mergePreviewsByItemId,
    rows,
    activeFilters,
    objectPinState,
    params,
    filterParams,
  } = await loadObjectsIndexPage({ searchParams });
  return (
    <div
      data-app-width="collection"
      data-app-layout="full-bleed"
      className="flex h-full min-w-0 flex-col"
    >
      <PageHeader
        className="w-full shrink-0 px-4 md:px-8"
        variant="collection"
        title="Objects"
        trailing={<SaveViewButton collection="objects" filters={filterParams} />}
        subtitle="Projects, people, decisions, and other durable team context."
        metadata={[
          { label: 'Total', value: totalCount, mono: true },
          ...(singleType
            ? [{ label: 'Type', value: OBJECT_TYPE_LABELS[singleType] ?? singleType }]
            : []),
        ]}
      />

      <WorkFilterBar
        mode="objects"
        basePath="/app/objects"
        filters={filters}
        active={hasActiveWorkFilters(filters)}
        resultCount={totalCount}
        totalCount={inventoryTotal ?? totalCount}
        hiddenParams={filterBarHiddenParams}
        members={memberOptions}
        projects={projects.map((project) => ({ id: project.id, label: project.canonicalName }))}
        typeLabels={OBJECT_TYPE_LABELS}
        actions={
          <>
            <ObjectCleanupSuggestions
              suggestions={cleanupSuggestions}
              mergePreviewsByItemId={mergePreviewsByItemId}
            />
            <Link
              href="/app/objects/new"
              className="inline-flex min-h-10 items-center gap-1.5 rounded-sm px-2.5 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal/50"
            >
              <Plus className="size-3.5" aria-hidden="true" />
              New object
            </Link>
          </>
        }
      />
      {categoryFilterBaseline ? (
        <TaskCategoryFilterRefresh
          surface="objects"
          filters={filters}
          baselineToken={categoryFilterBaseline.token}
        />
      ) : null}

      <ObjectListViewport>
        <div className="min-w-0">
          <div className="min-w-0">
            {rows.length === 0 ? (
              <ObjectsEmptyState activeFilters={activeFilters} />
            ) : (
              <ObjectCleanupList
                rows={rows.map((row) => ({
                  ...row,
                  pinned: objectPinState[`object:${row.id}`] ?? false,
                }))}
                selectedObjectId={selectedObjectDetail?.id}
                typeLabels={OBJECT_TYPE_LABELS}
                returnTo={objectsIndexReturnTo(params)}
                nextCursor={objectPage.nextCursor}
                filterParams={filterParams}
              />
            )}
          </div>
          {selectedObjectDetail ? (
            <div className="min-w-0">
              <ObjectIndexPeek
                key={selectedObjectDetail.id}
                detail={selectedObjectDetail}
                pinned={selectedObjectPinned}
                userId={userId}
                taskCategoriesEnabled={getEnv().TASK_CATEGORY_UI_ENABLED}
                members={memberOptions}
                projects={projects.map((project) => ({
                  id: project.id,
                  label: project.canonicalName,
                }))}
                primaryProject={selectedPrimaryProject}
                closeHref={objectsIndexReturnTo({ ...params, object: undefined })}
                returnTo={objectsIndexReturnTo(params)}
              />
            </div>
          ) : null}
        </div>
      </ObjectListViewport>
    </div>
  );
}

function ObjectsEmptyState({ activeFilters }: { activeFilters: boolean }) {
  return (
    <EmptyState
      icon={Shapes}
      title={activeFilters ? 'No objects match this filter' : 'No objects yet'}
      body={
        activeFilters
          ? 'The object directory is still intact. Clear the filter to see everything tracked for this team.'
          : 'Objects are extracted from captured work. Create one now if you already know what to track.'
      }
      href={activeFilters ? '/app/objects' : '/app#capture'}
      action={activeFilters ? 'Clear filter' : 'Capture first note'}
    />
  );
}
function objectsIndexReturnTo(params: Record<string, string | string[] | undefined>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item) query.append(key, item);
      }
    } else if (value) {
      query.set(key, value);
    }
  }
  const qs = query.toString();
  return qs ? `/app/objects?${qs}` : '/app/objects';
}

async function loadObjectsIndexPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await auth();
  if (!session?.user) redirect('/sign-in');
  const { active } = await resolveActiveTeam(session.user.id);
  if (!active) redirect('/sign-in');

  const scope = withTeam(db, active.teamId, session.user.id);
  const now = new Date();
  const calendarSettings = await scope.calendar.getCalendarSettings();
  const filterTime = { now, timezone: calendarSettings.defaultTimezone };
  const params = await searchParams;
  const filters = parseWorkFilters(params, {
    taskCategoriesEnabled: getEnv().TASK_CATEGORY_UI_ENABLED,
  });
  const categoryKeys = taskCategoryFilterKeys(filters);
  const categoryFilterBaseline =
    categoryKeys.length > 0
      ? await scope.objects.getTaskCategoryFilterRefreshState(
          {
            ...objectListFilterFromWorkFilters({ ...filters, category: '' }, filterTime),
            type: 'task',
            archived: false,
          },
          categoryKeys,
        )
      : null;
  const filterParams = workFilterHiddenParams(params, WORK_FILTER_PARAM_KEYS);
  const objectFilter = objectIndexFilterFromWorkFilters(filters, filterTime);
  const singleType = typeof objectFilter.type === 'string' ? objectFilter.type : undefined;
  const filterBarHiddenParams = filters.type ? { type: filters.type } : undefined;
  const activeFilters = hasActiveWorkFilters(filters);
  const unfilteredObjectFilter = objectIndexFilterFromWorkFilters(parseWorkFilters({}), filterTime);

  const [projects, objectPage, totalCount, inventoryTotal, suggestionBundles, members] =
    await Promise.all([
      loadProjectFilterRows({
        listObjects: (filter) => scope.objects.listObjects(filter),
        selected: filters.project,
        includeArchivedSelected: true,
      }),
      loadObjectRowsPage(scope.objects, null, objectFilter),
      scope.objects.countObjects(objectFilter),
      activeFilters ? scope.objects.countObjects(unfilteredObjectFilter) : Promise.resolve(null),
      scope.suggestions.listPendingSuggestions(),
      scope.timeline.listMembers(),
    ]);
  const memberIds = members.map((member) => member.userId);
  const memberRows =
    memberIds.length > 0
      ? await db
          .select({ id: users.id, name: users.name, email: users.email })
          .from(users)
          .where(inArray(users.id, memberIds))
      : [];
  const memberMap = new Map(memberRows.map((member) => [member.id, member] as const));
  const memberOptions = members.map((member) => {
    const user = memberMap.get(member.userId);
    return {
      id: member.userId,
      label: displayMemberLabel(user),
    };
  });
  const selectedObjectId = z.uuid().safeParse(params.object).data ?? null;
  const selectedObjectDetail = selectedObjectId
    ? await scope.objects.getObject(selectedObjectId)
    : null;
  const selectedObjectPinned = selectedObjectDetail
    ? await scope.pins.isPinned({ kind: 'object', key: selectedObjectDetail.id })
    : false;
  const selectedPrimaryProject =
    selectedObjectDetail?.type === 'task'
      ? ((await scope.objects.listPrimaryProjectsForTasks([selectedObjectDetail.id]))[0] ?? null)
      : null;
  const rows = objectPage.rows;
  const objectPinState = await scope.pins.isPinnedMany(
    rows.map((row) => ({ kind: 'object' as const, key: row.id })),
  );
  const cleanupSuggestions: ReturnType<typeof serializeSuggestionBundle>[] = [];
  const mergeSuggestionItems: {
    id: string;
    status: string;
    targetKind: string;
    proposedPayload: unknown;
  }[] = [];
  for (const bundle of suggestionBundles) {
    if (bundle.metadata.kind !== 'object_cleanup') continue;
    const items = bundle.items.filter(
      (item) =>
        item.status === 'pending' &&
        (item.targetKind === 'object_merge' ||
          (item.targetKind === 'object' && item.operation === 'archive_or_cancel')),
    );
    for (const item of items) {
      if (item.targetKind === 'object_merge' && item.status === 'pending') {
        mergeSuggestionItems.push(item);
      }
    }
    if (items.length > 0) cleanupSuggestions.push(serializeSuggestionBundle({ ...bundle, items }));
  }
  const mergePreviewEntries = await Promise.all(
    mergeSuggestionItems.slice(0, 5).map(async (item) => {
      const ids = objectIdsForMergeSuggestion(item);
      if (ids.length < 2) return null;
      try {
        return [item.id, await scope.objects.getObjectMergePreview(ids, ids[0])] as const;
      } catch {
        return null;
      }
    }),
  );
  const mergePreviewsByItemId = Object.fromEntries(
    mergePreviewEntries.filter((entry): entry is NonNullable<typeof entry> => Boolean(entry)),
  );

  return {
    selectedObjectDetail,
    selectedObjectPinned,
    selectedPrimaryProject,
    userId: session.user.id,
    objectPage,
    totalCount,
    singleType,
    filters,
    active,
    inventoryTotal,
    filterBarHiddenParams,
    members,
    memberOptions,
    projects,
    categoryFilterBaseline,
    cleanupSuggestions,
    mergePreviewsByItemId,
    rows,
    activeFilters,
    objectPinState,
    params,
    filterParams,
  };
}
