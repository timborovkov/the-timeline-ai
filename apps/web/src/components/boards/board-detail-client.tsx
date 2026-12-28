'use client';

import type * as boards from '@timeline/shared/boards';
import type * as objects from '@timeline/shared/objects/types';
import type { WorkFilterState } from '@timeline/shared/work-filters';
import { useCallback, useMemo, useState } from 'react';

import { updateBoardItemAction } from '@/app/actions/boards';
import { bulkUpdateBoardItemsAction } from '@/app/actions/bulk-updates';
import { BoardActionsMenu } from '@/components/boards/board-actions-menu';
import { BoardAddItemForm } from '@/components/boards/board-add-item-form';
import { BoardCardDetail } from '@/components/boards/board-card-detail';
import { BoardQualificationTools } from '@/components/boards/board-qualification-tools';
import { CuratedBoardList } from '@/components/boards/curated-board-views';
import { CuratedKanbanBoard } from '@/components/boards/curated-kanban-board';
import { ChatViewContextBinder } from '@/components/chat/chat-view-context';
import { CollectionViewToggle } from '@/components/collections/collection-view-toggle';
import { HistoryBackLink } from '@/components/history-back-link';
import { ObjectPeekFrame } from '@/components/objects/object-peek-frame';
import { PageHeader } from '@/components/page-header';
import { PinButton } from '@/components/pins/pin-button';
import { SaveViewButton } from '@/components/saved-views/save-view-button';
import { TaskCategoryPollingProvider } from '@/components/tasks/task-category-badge';
import { WorkFilterBar } from '@/components/work-filter-bar';
import { visibleBoardDescription } from '@/lib/board-description';
import { previousBoardItemPatch } from '@/lib/board-item-patch';
import type { BoardLayout } from '@/lib/board-links';
import { boardViewHref } from '@/lib/board-links';
import type { BoardQualificationDraft } from '@/lib/board-qualification';
import { displayObjectTitle } from '@/lib/object-title';
import { EMPTY_FILTER_PARAMS } from '@/lib/work-href';

export interface BoardMemberOption {
  id: string;
  label: string;
}

export type BoardItemOptimisticPatch = Partial<
  Pick<
    boards.BoardItemRow,
    'laneId' | 'responsibleUserId' | 'dueAt' | 'priority' | 'nextStep' | 'notes'
  >
>;

interface BoardItemPatchOverlay {
  patch: BoardItemOptimisticPatch;
  submittedAt: number;
}

interface Props {
  qualification?: BoardQualificationDraft;
  boardId: string;
  boardName: string;
  purpose: string | null;
  pinned: boolean;
  itemCount?: number;
  view: BoardLayout;
  lanes: boards.BoardLaneRow[];
  initialItems: boards.BoardItemRow[];
  initialCandidates: objects.ObjectRow[];
  projectOptions?: { id: string; label: string }[];
  recommendedTypes: objects.ObjectType[];
  defaultLaneId: string | null;
  selectedItemId: string | null;
  selectedObjectContext?: objects.ObjectDetail['connectedWork'] | null;
  selectedObjectNotes?: objects.ObjectDetail['notes'];
  selectedObjectRecentChanges?: objects.ObjectDetail['recentChanges'];
  selectedObjectRelationships?: objects.ObjectDetail['relationships'];
  selectedObjectType?: objects.ObjectType | null;
  currentUserId?: string;
  history: boards.BoardItemChangeRow[];
  members: BoardMemberOption[];
  filters?: WorkFilterState;
  activeFilters?: boolean;
  filterParams?: Record<string, string>;
  typeLabels?: Record<string, string>;
}

const EMPTY_FILTERS: WorkFilterState = {
  q: '',
  type: '',
  status: '',
  category: '',
  project: '',
  stage: '',
  owner: '',
  assignee: '',
  responsible: '',
  lane: '',
  priority: '',
  due: '',
  dueFrom: '',
  dueTo: '',
  createdFrom: '',
  createdTo: '',
  updatedFrom: '',
  updatedTo: '',
};
const EMPTY_TYPE_LABELS: Record<string, string> = {};
const EMPTY_OBJECT_NOTES: objects.ObjectDetail['notes'] = [];
const EMPTY_OBJECT_RECENT_CHANGES: objects.ObjectDetail['recentChanges'] = [];
const EMPTY_OBJECT_RELATIONSHIPS: objects.ObjectDetail['relationships'] = [];

/** Board items with unsaved and just-saved edits applied over the server's rows. */
function usePatchedBoardItems(
  initialItems: boards.BoardItemRow[],
  localItems: boards.BoardItemRow[],
) {
  const [itemPatches, setItemPatches] = useState<Record<string, BoardItemPatchOverlay>>({});
  const serverItemsById = useMemo(
    () => new Map(initialItems.map((item) => [item.id, item])),
    [initialItems],
  );
  const effectiveItemPatches = useMemo(
    () => reconcileItemPatches(itemPatches, serverItemsById),
    [itemPatches, serverItemsById],
  );
  const items = useMemo(() => {
    const serverEntityIds = new Set(initialItems.map((item) => item.entityId));
    const pendingItems = localItems.filter(
      (item) => !serverItemsById.has(item.id) && !serverEntityIds.has(item.entityId),
    );
    return [...initialItems, ...pendingItems].map((item) => ({
      ...item,
      ...(effectiveItemPatches[item.id] ?? {}),
    }));
  }, [effectiveItemPatches, initialItems, localItems, serverItemsById]);

  const updateItems = useCallback(
    async (itemIds: string[], patch: BoardItemOptimisticPatch) => {
      const previousItems = new Map(items.map((item) => [item.id, item]));
      const patchItems = (
        ids: string[],
        nextPatch: (current: BoardItemOptimisticPatch, itemId: string) => BoardItemOptimisticPatch,
      ) => {
        setItemPatches((current) => {
          const next = { ...reconcilePatchOverlays(current, serverItemsById) };
          for (const itemId of ids) {
            next[itemId] = {
              patch: nextPatch(next[itemId]?.patch ?? {}, itemId),
              submittedAt: Date.now(),
            };
          }
          return next;
        });
      };
      const rollback = (ids: string[]) => {
        patchItems(ids, (current, itemId) => ({
          ...current,
          ...previousBoardItemPatch(previousItems.get(itemId), patch),
        }));
      };

      patchItems(itemIds, (current) => ({ ...current, ...patch }));
      const { dueAt, ...rest } = patch;
      const values = {
        ...rest,
        ...(dueAt !== undefined ? { dueAt: dueAt?.toISOString() ?? null } : {}),
      };
      const [onlyId] = itemIds;
      try {
        if (itemIds.length === 1 && onlyId) {
          const result = await updateBoardItemAction({ id: onlyId, ...values });
          if (result.error) rollback(itemIds);
          return result;
        }
        const result = await bulkUpdateBoardItemsAction({ ids: itemIds, patch: values });
        if (result.error) rollback(result.failedItemIds ?? itemIds);
        return result;
      } catch (error) {
        rollback(itemIds);
        throw error;
      }
    },
    [items, serverItemsById],
  );
  const updateItem = useCallback(
    (itemId: string, patch: BoardItemOptimisticPatch) => updateItems([itemId], patch),
    [updateItems],
  );
  return { items, updateItem, updateItems };
}

export function BoardDetailClient({
  boardId,
  boardName,
  purpose,
  qualification,
  pinned,
  itemCount,
  view,
  lanes,
  initialItems,
  initialCandidates,
  projectOptions: providedProjectOptions,
  recommendedTypes,
  defaultLaneId,
  selectedItemId,
  selectedObjectContext = null,
  selectedObjectNotes = EMPTY_OBJECT_NOTES,
  selectedObjectRecentChanges = EMPTY_OBJECT_RECENT_CHANGES,
  selectedObjectRelationships = EMPTY_OBJECT_RELATIONSHIPS,
  selectedObjectType = null,
  currentUserId,
  history,
  members,
  filters = EMPTY_FILTERS,
  activeFilters = false,
  filterParams = EMPTY_FILTER_PARAMS,
  typeLabels = EMPTY_TYPE_LABELS,
}: Props) {
  const [localItems, setLocalItems] = useState<boards.BoardItemRow[]>([]);
  const [localCandidates, setLocalCandidates] = useState<objects.ObjectRow[]>([]);
  const { items, updateItem, updateItems } = usePatchedBoardItems(initialItems, localItems);
  const candidates = useMemo(() => {
    const serverCandidateIds = new Set(initialCandidates.map((candidate) => candidate.id));
    const pendingCandidates = localCandidates.filter(
      (candidate) => !serverCandidateIds.has(candidate.id),
    );
    return [...initialCandidates, ...pendingCandidates];
  }, [initialCandidates, localCandidates]);
  const selectedItem = selectedItemId
    ? (items.find((item) => item.id === selectedItemId) ?? null)
    : null;
  const availableCandidates = useMemo(() => {
    const itemEntityIds = new Set(items.map((item) => item.entityId));
    return candidates.filter((candidate) => !itemEntityIds.has(candidate.id));
  }, [candidates, items]);
  const categoryPollingTasks = useMemo(
    () =>
      items.flatMap((item) =>
        item.object.type === 'task'
          ? [
              {
                id: item.object.id,
                status: item.object.taskCategoryStatus,
                updatedAt: item.object.taskCategoryUpdatedAt,
              },
            ]
          : [],
      ),
    [items],
  );

  function addOptimisticItem(item: boards.BoardItemRow): void {
    setLocalItems((current) => [...current, item]);
  }

  function commitAddedItem(item: boards.BoardItemRow, optimisticId: string): void {
    setLocalItems((current) => current.map((row) => (row.id === optimisticId ? item : row)));
    setLocalCandidates((current) =>
      current.some((candidate) => candidate.id === item.object.id)
        ? current
        : [...current, item.object],
    );
  }

  function rollbackAddedItem(item: boards.BoardItemRow): void {
    setLocalItems((current) => current.filter((row) => row.id !== item.id));
  }

  function removeLocalItem(itemId: string, entityId: string): void {
    setLocalItems((current) =>
      current.filter((row) => row.id !== itemId && row.entityId !== entityId),
    );
  }

  const description = visibleBoardDescription(purpose);
  const derivedProjectOptions = useMemo(() => {
    const options: { id: string; label: string }[] = [];
    for (const candidate of initialCandidates) {
      if (candidate.type === 'project') {
        options.push({ id: candidate.id, label: candidate.canonicalName });
      }
    }
    return options;
  }, [initialCandidates]);
  const projectOptions = providedProjectOptions ?? derivedProjectOptions;

  const boardHeaderLeading = useMemo(
    () => <HistoryBackLink fallbackHref="/app/boards" label="Back" />,
    [],
  );
  const boardHeaderTrailing = useMemo(
    () => (
      <div className="flex items-center gap-2">
        <ChatViewContextBinder
          viewKey={`board:${boardId}`}
          kind="board"
          href={`/app/boards/${boardId}`}
          label={boardName}
          boardId={boardId}
        />
        <SaveViewButton
          collection="boards"
          targetId={boardId}
          filters={{ ...filterParams, view }}
        />
        <PinButton target={{ kind: 'board', key: boardId }} initialPinned={pinned} />
        <BoardActionsMenu
          id={boardId}
          name={boardName}
          purpose={purpose ?? ''}
          lanes={lanes}
          qualification={qualification}
        />
      </div>
    ),
    [boardId, boardName, filterParams, lanes, pinned, purpose, qualification, view],
  );

  return (
    <TaskCategoryPollingProvider tasks={categoryPollingTasks}>
      <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <PageHeader
          variant="collection"
          title={boardName}
          subtitle={description ?? undefined}
          leading={boardHeaderLeading}
          className="w-full shrink-0 px-4 md:px-8"
          trailing={boardHeaderTrailing}
        />

        <WorkFilterBar
          mode="board"
          basePath={`/app/boards/${boardId}`}
          filters={filters}
          active={activeFilters}
          resultCount={items.length}
          totalCount={itemCount ?? items.length}
          hiddenParams={{ view }}
          members={members}
          projects={projectOptions}
          lanes={lanes}
          typeLabels={typeLabels}
          className="shrink-0"
          viewControls={
            <CollectionViewToggle
              label="Board view"
              views={['kanban', 'list'] as const}
              current={view}
              hrefFor={(nextView) => boardViewHref(boardId, nextView, selectedItemId, filterParams)}
            />
          }
          actions={
            <BoardAddItemForm
              boardId={boardId}
              defaultLaneId={defaultLaneId}
              candidates={availableCandidates}
              recommendedTypes={recommendedTypes}
              strictObjectTypes={qualification?.strictObjectTypes}
              onOptimisticItem={addOptimisticItem}
              onItemAdded={commitAddedItem}
              onItemAddFailed={rollbackAddedItem}
            />
          }
        />

        {qualification?.qualificationEnabled ? <BoardQualificationTools boardId={boardId} /> : null}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {view === 'kanban' && (
              <CuratedKanbanBoard
                boardId={boardId}
                lanes={lanes}
                items={items}
                selectedItemId={selectedItemId}
                members={members}
                filterParams={filterParams}
              />
            )}
            {view === 'list' && (
              <CuratedBoardList
                boardId={boardId}
                view={view}
                lanes={lanes}
                items={items}
                members={members}
                onUpdateItem={updateItem}
                onUpdateItems={updateItems}
                filterParams={filterParams}
              />
            )}
          </div>
          {selectedItem ? (
            <ObjectPeekFrame
              title={displayObjectTitle(selectedItem.object)}
              closeHref={boardViewHref(boardId, view, null, filterParams)}
            >
              <BoardCardDetail
                key={selectedItem.id}
                boardId={boardId}
                view={view}
                item={selectedItem}
                connectedWork={selectedObjectContext}
                notes={selectedObjectNotes}
                recentChanges={selectedObjectRecentChanges}
                relationships={selectedObjectRelationships}
                objectType={selectedObjectType}
                currentUserId={currentUserId}
                history={history}
                lanes={lanes}
                members={members}
                onUpdateItem={updateItem}
                onItemRemoved={removeLocalItem}
                filterParams={filterParams}
              />
            </ObjectPeekFrame>
          ) : null}
        </div>
      </div>
    </TaskCategoryPollingProvider>
  );
}

function omitPatchKey(
  patch: BoardItemOptimisticPatch,
  key: keyof BoardItemOptimisticPatch,
): BoardItemOptimisticPatch {
  const { [key]: _removed, ...rest } = patch;
  return rest;
}

function reconcileItemPatches(
  overlays: Record<string, BoardItemPatchOverlay>,
  serverItemsById: ReadonlyMap<string, boards.BoardItemRow>,
): Record<string, BoardItemOptimisticPatch> {
  const reconciled = reconcilePatchOverlays(overlays, serverItemsById);
  return Object.fromEntries(
    Object.entries(reconciled).map(([itemId, overlay]) => [itemId, overlay.patch]),
  );
}

function reconcilePatchOverlays(
  overlays: Record<string, BoardItemPatchOverlay>,
  serverItemsById: ReadonlyMap<string, boards.BoardItemRow>,
): Record<string, BoardItemPatchOverlay> {
  let changed = false;
  const next: Record<string, BoardItemPatchOverlay> = {};
  for (const [itemId, overlay] of Object.entries(overlays)) {
    const serverItem = serverItemsById.get(itemId);
    if (!serverItem) {
      next[itemId] = overlay;
      continue;
    }
    const serverUpdatedAt = dateMillis(serverItem.updatedAt);
    if (serverUpdatedAt !== null && serverUpdatedAt >= overlay.submittedAt) {
      changed = true;
      continue;
    }
    const patch = overlay.patch;
    let nextPatch = patch;
    for (const key of Object.keys(patch) as (keyof BoardItemOptimisticPatch)[]) {
      if (patchValueMatchesServer(serverItem[key], patch[key])) {
        nextPatch = omitPatchKey(nextPatch, key);
        changed = true;
      }
    }
    if (Object.keys(nextPatch).length > 0) next[itemId] = { ...overlay, patch: nextPatch };
  }
  return changed ? next : overlays;
}

function patchValueMatchesServer(
  serverValue: boards.BoardItemRow[keyof BoardItemOptimisticPatch],
  patchValue: BoardItemOptimisticPatch[keyof BoardItemOptimisticPatch],
): boolean {
  const serverDate = dateMillis(serverValue);
  const patchDate = dateMillis(patchValue);
  if (serverDate !== null || patchDate !== null) {
    return serverDate === patchDate;
  }
  return serverValue === patchValue;
}

function dateMillis(value: unknown): number | null {
  if (value instanceof Date) return value.getTime();
  if (typeof value !== 'string') return null;
  const millis = Date.parse(value);
  return Number.isNaN(millis) ? null : millis;
}
