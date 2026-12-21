'use client';

import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type DragStartEvent,
  type ScreenReaderInstructions,
} from '@dnd-kit/core';
import type * as boards from '@timeline/shared/boards';
import { GripVertical } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useId, useMemo, useOptimistic, useRef, useState, useTransition } from 'react';

import { updateBoardItemAction } from '@/app/actions/boards';
import type {
  BoardItemOptimisticPatch,
  BoardMemberOption,
} from '@/components/boards/board-detail-client';
import { CollectionStatus } from '@/components/collections/collection-status';
import { priorityTone } from '@/components/collections/collection-status-tone';
import { EditableMetadata } from '@/components/collections/editable-metadata';
import { MetadataDueDateEditor } from '@/components/collections/metadata-date-editor';
import { VirtualList } from '@/components/collections/virtual-list';
import { DueDateDisplay } from '@/components/due-date-display';
import { ParamLink } from '@/components/navigation-pending';
import { LiveTaskCategoryBadge } from '@/components/tasks/task-category-badge';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { boardViewHref } from '@/lib/board-links';
import { displayText } from '@/lib/display-dates';
import { kanbanCollisionDetection } from '@/lib/kanban-collision';
import { kanbanKeyboardCoordinates } from '@/lib/kanban-keyboard';
import { notifyAction } from '@/lib/notify';
import { displayObjectTitle } from '@/lib/object-title';
import { statusLabel } from '@/lib/status-labels';
import { cn } from '@/lib/utils';
import { EMPTY_FILTER_PARAMS } from '@/lib/work-href';

interface Props {
  boardId: string;
  lanes: boards.BoardLaneRow[];
  items: boards.BoardItemRow[];
  selectedItemId: string | null;
  members: BoardMemberOption[];
  filterParams?: Record<string, string>;
}

const DRAG_INSTRUCTIONS: ScreenReaderInstructions = {
  draggable:
    'Press Space or Enter to pick up a card. Use the arrow keys to move it, then press Space or Enter again to drop it, or Escape to cancel. To change lane without dragging, open the card.',
};

export function CuratedKanbanBoard({
  boardId,
  lanes,
  items,
  selectedItemId,
  members,
  filterParams = EMPTY_FILTER_PARAMS,
}: Props) {
  const reducedMotion = useReducedMotion();
  const dndContextId = useId();
  const router = useRouter();
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: kanbanKeyboardCoordinates,
      scrollBehavior: 'auto',
    }),
  );
  const [optimisticItems, moveOptimistic] = useOptimistic(
    items,
    (state, update: { id: string; patch: BoardItemOptimisticPatch }) =>
      state.map((item) => (item.id === update.id ? { ...item, ...update.patch } : item)),
  );
  const [, startTransition] = useTransition();
  const [savingIds, setSavingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const activeDragItem = activeDragId
    ? (optimisticItems.find((item) => item.id === activeDragId) ?? null)
    : null;
  const savingRef = useRef(new Set<string>());

  const laneIdSet = useMemo(() => new Set(lanes.map((lane) => lane.id)), [lanes]);
  const byLane = new Map<string | null, boards.BoardItemRow[]>();
  for (const lane of lanes) byLane.set(lane.id, []);
  byLane.set(null, []);
  for (const item of optimisticItems) {
    const laneId = item.laneId && laneIdSet.has(item.laneId) ? item.laneId : null;
    const list = byLane.get(laneId) ?? [];
    list.push(item);
    byLane.set(laneId, list);
  }
  const visibleLanes = useMemo(() => {
    const hasUnsetItems = optimisticItems.some(
      (item) => !item.laneId || !laneIdSet.has(item.laneId),
    );
    if (!hasUnsetItems) return lanes;
    return [
      ...lanes,
      {
        id: 'unset',
        boardId,
        name: 'Unset',
        position: 999,
        kind: null,
        archivedAt: null,
      },
    ];
  }, [boardId, laneIdSet, lanes, optimisticItems]);

  const cardLabel = useCallback(
    (id: string) => {
      const item = optimisticItems.find((candidate) => candidate.id === id);
      return item ? displayText(displayObjectTitle(item.object)) : 'Card';
    },
    [optimisticItems],
  );
  const laneLabel = useCallback(
    (id: string | null | undefined) => {
      if (!id) return 'no lane';
      return visibleLanes.find((lane) => lane.id === id)?.name ?? 'an unknown lane';
    },
    [visibleLanes],
  );
  const dragAnnouncements = useMemo<Announcements>(
    () => ({
      onDragStart: ({ active }) =>
        `Picked up ${cardLabel(String(active.id))}. Use the arrow keys to move it over a lane, then Space or Enter to drop it, or Escape to cancel.`,
      onDragOver: ({ active, over }) =>
        over
          ? `${cardLabel(String(active.id))} is over ${laneLabel(String(over.id))}.`
          : `${cardLabel(String(active.id))} is not over a lane.`,
      onDragEnd: ({ active, over }) =>
        over
          ? `Moved ${cardLabel(String(active.id))} to ${laneLabel(String(over.id))}.`
          : `Did not move ${cardLabel(String(active.id))}.`,
      onDragCancel: ({ active }) => `Cancelled moving ${cardLabel(String(active.id))}.`,
    }),
    [cardLabel, laneLabel],
  );

  function markSaving(id: string, saving: boolean) {
    const currentSaving = savingRef.current;
    if (saving) currentSaving.add(id);
    else currentSaving.delete(id);
    setSavingIds(new Set(currentSaving));
  }

  function moveItem(id: string, laneId: string | null): void {
    if (savingRef.current.has(id)) return;
    const item = optimisticItems.find((candidate) => candidate.id === id);
    if (
      !item ||
      item.laneId === laneId ||
      (item.importSource?.field === 'lane' && item.importSource.state === 'active')
    )
      return;
    markSaving(id, true);
    startTransition(async () => {
      moveOptimistic({ id, patch: { laneId } });
      const previousLaneId = item.laneId;
      const result = await notifyAction({
        id: `board-item:${id}`,
        loading: 'Updating status…',
        success: 'Status updated',
        error: 'Couldn’t update status',
        run: () => updateBoardItemAction({ id, laneId }),
        undo: {
          run: async () => {
            moveOptimistic({ id, patch: { laneId: previousLaneId } });
            const undoResult = await updateBoardItemAction({ id, laneId: previousLaneId });
            return undoResult;
          },
        },
      });
      if (result.error) {
        moveOptimistic({ id, patch: { laneId: previousLaneId } });
      }
      markSaving(id, false);
      // A changed item is revalidated by the action. An unchanged one means this board was stale.
      if (result.error || ('changed' in result && !result.changed)) router.refresh();
    });
  }

  function updateItem(id: string, patch: BoardItemOptimisticPatch): void {
    if (savingRef.current.has(id)) return;
    const item = optimisticItems.find((candidate) => candidate.id === id);
    if (!item) return;
    const baseline = Object.fromEntries(
      Object.keys(patch).map((key) => [key, item[key as keyof boards.BoardItemRow]]),
    ) as BoardItemOptimisticPatch;
    markSaving(id, true);
    startTransition(async () => {
      moveOptimistic({ id, patch });
      const label =
        Object.keys(patch)[0] === 'dueAt' ? 'due date' : (Object.keys(patch)[0] ?? 'item');
      const result = await notifyAction({
        id: `board-item:${id}`,
        loading: `Updating ${label}…`,
        success: `${label.slice(0, 1).toUpperCase()}${label.slice(1)} updated`,
        error: `Couldn’t update ${label}`,
        run: () =>
          updateBoardItemAction({
            id,
            ...patch,
            ...(patch.dueAt !== undefined
              ? { dueAt: patch.dueAt ? patch.dueAt.toISOString() : null }
              : {}),
          }),
        undo: {
          run: async () => {
            moveOptimistic({ id, patch: baseline });
            const undoResult = await updateBoardItemAction({
              id,
              ...baseline,
              ...(baseline.dueAt !== undefined
                ? { dueAt: baseline.dueAt ? baseline.dueAt.toISOString() : null }
                : {}),
            });
            return undoResult;
          },
        },
      });
      if (result.error) moveOptimistic({ id, patch: baseline });
      markSaving(id, false);
      // A changed item is revalidated by the action. An unchanged one means this board was stale.
      if (result.error || ('changed' in result && !result.changed)) router.refresh();
    });
  }

  function onDragStart(event: DragStartEvent): void {
    setActiveDragId(String(event.active.id));
  }

  function onDragEnd(event: DragEndEvent): void {
    setActiveDragId(null);
    const overId = event.over?.id ? String(event.over.id) : null;
    if (!overId) return;
    moveItem(String(event.active.id), overId === 'unset' ? null : overId);
  }

  return (
    <DndContext
      id={dndContextId}
      sensors={sensors}
      collisionDetection={kanbanCollisionDetection}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      accessibility={{
        announcements: dragAnnouncements,
        screenReaderInstructions: DRAG_INSTRUCTIONS,
      }}
    >
      <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
        <section
          aria-label="Board columns"
          className="flex min-h-0 min-w-0 flex-1 overflow-x-auto overflow-y-hidden px-2 pb-2 sm:px-3"
        >
          {visibleLanes.map((lane, index) => (
            <KanbanColumn
              key={lane.id}
              boardId={boardId}
              lane={lane}
              ordinal={index + 1}
              items={byLane.get(lane.id === 'unset' ? null : lane.id) ?? []}
              savingIds={savingIds}
              selectedItemId={selectedItemId}
              members={members}
              filterParams={filterParams}
              onUpdateItem={updateItem}
            />
          ))}
        </section>
      </div>
      <DragOverlay
        dropAnimation={reducedMotion ? null : undefined}
        transition={
          reducedMotion
            ? () => undefined
            : (event) =>
                event instanceof KeyboardEvent
                  ? 'transform 120ms cubic-bezier(0.23, 1, 0.32, 1)'
                  : undefined
        }
      >
        {activeDragItem ? (
          <div className="rounded-sm border border-signal bg-bg px-2.5 py-2 text-sm shadow-md">
            {displayText(displayObjectTitle(activeDragItem.object))}
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}

function KanbanColumn({
  boardId,
  lane,
  ordinal,
  items,
  savingIds,
  selectedItemId,
  members,
  filterParams,
  onUpdateItem,
}: {
  boardId: string;
  lane: boards.BoardLaneRow;
  ordinal: number;
  items: boards.BoardItemRow[];
  savingIds: ReadonlySet<string>;
  selectedItemId: string | null;
  members: BoardMemberOption[];
  filterParams: Record<string, string>;
  onUpdateItem: (id: string, patch: BoardItemOptimisticPatch) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: lane.id });
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  return (
    <section
      ref={setNodeRef}
      aria-label={`${lane.name}, board column ${ordinal}`}
      className={cn(
        'flex h-full min-w-[min(16rem,calc(100vw-3rem))] flex-[1_0_16rem] flex-col border-r border-border/80 px-2 py-1 last:border-r-0',
        isOver && 'bg-signal-soft',
      )}
    >
      <div className="mb-1.5 flex w-full shrink-0 items-center justify-between gap-2 px-0.5">
        <h3 className="min-w-0 truncate text-xs text-fg-dim">{lane.name}</h3>
        <span className="shrink-0 text-xs tabular-nums text-fg">{items.length}</span>
      </div>
      <div ref={setScrollEl} className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <VirtualList
          items={items}
          getItemKey={(item) => item.id}
          estimateSize={56}
          gap={6}
          getScrollElement={() => scrollEl}
          renderItem={(item) => (
            <KanbanCard
              boardId={boardId}
              item={item}
              lane={lane}
              saving={savingIds.has(item.id)}
              selected={item.id === selectedItemId}
              members={members}
              filterParams={filterParams}
              onUpdateItem={onUpdateItem}
            />
          )}
        />
      </div>
    </section>
  );
}

function cardDragState(item: boards.BoardItemRow, saving: boolean, optimistic: boolean) {
  const controlled = item.importSource?.field === 'lane' && item.importSource.state === 'active';
  return {
    disabled: saving || optimistic || controlled,
    reason: controlled ? 'Stage synced from HubSpot' : undefined,
  };
}

function KanbanCard({
  boardId,
  item,
  lane,
  saving,
  selected,
  members,
  filterParams,
  onUpdateItem,
}: {
  boardId: string;
  item: boards.BoardItemRow;
  lane: boards.BoardLaneRow;
  saving: boolean;
  selected: boolean;
  members: BoardMemberOption[];
  filterParams: Record<string, string>;
  onUpdateItem: (id: string, patch: BoardItemOptimisticPatch) => void;
}) {
  const optimistic = item.id.startsWith('optimistic-');
  const drag = cardDragState(item, saving, optimistic);
  const { attributes, listeners, setActivatorNodeRef, setNodeRef, transform, isDragging } =
    useDraggable({
      id: item.id,
      disabled: drag.disabled,
    });
  const style = {
    contentVisibility: 'auto' as const,
    containIntrinsicSize: 'auto 56px',
    ...(transform
      ? { transform: `translate3d(${String(transform.x)}px,${String(transform.y)}px,0)` }
      : {}),
  };
  const blocked = lane.kind === 'blocked';
  const title = displayObjectTitle(item.object);
  const titleText = displayText(title);
  const dragLabel = `Drag ${titleText}. Press Space or Enter to pick up, then use the arrow keys to move.`;
  return (
    <article
      ref={setNodeRef}
      style={style}
      className={cn(
        'rounded-sm border border-border/80 bg-bg px-2 py-1.5 text-sm transition-colors hover:bg-surface',
        selected && 'border-signal bg-signal-soft shadow-[inset_3px_0_0_var(--color-signal)]',
        blocked && 'border-danger/50',
        isDragging && 'opacity-50',
        saving && 'cursor-progress opacity-80',
        optimistic && 'cursor-wait opacity-80',
      )}
    >
      <div className="flex min-w-0 items-start gap-1">
        <div className="min-w-0 flex-1">
          {optimistic ? (
            <span className="line-clamp-2 whitespace-normal break-words font-medium leading-snug">
              {titleText}
            </span>
          ) : (
            <ParamLink
              pendingRegion={false}
              href={boardViewHref(boardId, 'kanban', item.id, filterParams)}
              aria-current={selected ? 'true' : undefined}
              className="line-clamp-2 whitespace-normal break-words font-medium leading-snug hover:underline"
            >
              {titleText}
            </ParamLink>
          )}
          {item.nextStep ? (
            <p className="mt-0.5 line-clamp-2 text-[11px] leading-4 text-fg-dim">{item.nextStep}</p>
          ) : null}
        </div>
        <button
          ref={setActivatorNodeRef}
          type="button"
          {...attributes}
          {...listeners}
          aria-label={drag.reason ?? dragLabel}
          title={drag.reason}
          disabled={drag.disabled}
          className="inline-flex size-6 shrink-0 touch-none cursor-grab items-center justify-center rounded-sm text-fg-dim transition-colors hover:bg-surface-2 hover:text-fg active:cursor-grabbing focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal/40 focus-visible:ring-offset-2 focus-visible:ring-offset-bg disabled:cursor-progress disabled:opacity-60"
        >
          <GripVertical aria-hidden="true" className="size-3.5" />
        </button>
      </div>
      {
        <KanbanCardMetadata
          item={item}
          blocked={blocked}
          titleText={titleText}
          saving={saving}
          optimistic={optimistic}
          members={members}
          onUpdateItem={onUpdateItem}
        />
      }
    </article>
  );
}

function KanbanCardMetadata({
  item,
  blocked,
  titleText,
  saving,
  optimistic,
  members,
  onUpdateItem,
}: {
  item: boards.BoardItemRow;
  blocked: boolean;
  titleText: string;
  saving: boolean;
  optimistic: boolean;
  members: BoardMemberOption[];
  onUpdateItem: (id: string, patch: BoardItemOptimisticPatch) => void;
}) {
  return (
    <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-xs leading-4">
      <span className="shrink-0 text-fg-dim">{statusLabel(item.object.type)}</span>
      {item.object.type === 'task' ? (
        <LiveTaskCategoryBadge
          taskId={item.object.id}
          category={item.object.taskCategory}
          status={item.object.taskCategoryStatus}
          updatedAt={item.object.taskCategoryUpdatedAt}
        />
      ) : null}
      {blocked ? <span className="shrink-0 text-danger">Blocked</span> : null}
      <EditableMetadata
        label={`Responsible person for ${titleText}`}
        pending={saving}
        disabled={optimistic}
        density="compact"
      >
        <EditableMetadata.Value>
          {ownerLabel(item.responsibleUserId, members)}
        </EditableMetadata.Value>
        <EditableMetadata.Editor>
          <select
            value={item.responsibleUserId ?? ''}
            onChange={(event) => {
              onUpdateItem(item.id, { responsibleUserId: event.currentTarget.value || null });
            }}
            className="h-10 w-full rounded-sm border border-border bg-bg px-2 text-xs"
            aria-label="Responsible person"
          >
            <option value="">Unassigned</option>
            {members.map((member) => (
              <option key={member.id} value={member.id}>
                {member.label}
              </option>
            ))}
          </select>
        </EditableMetadata.Editor>
      </EditableMetadata>
      <EditableMetadata
        label={`Due date for ${titleText}`}
        pending={saving}
        disabled={optimistic}
        density="compact"
      >
        <EditableMetadata.Value>
          <DueDateDisplay workStatus={item.object.status} value={item.dueAt} variant="compact" />
        </EditableMetadata.Value>
        <EditableMetadata.Editor>
          <MetadataDueDateEditor
            value={item.dueAt}
            onApply={(dueAt) => {
              onUpdateItem(item.id, { dueAt });
            }}
          />
        </EditableMetadata.Editor>
      </EditableMetadata>
      <EditableMetadata
        label={`Priority for ${titleText}`}
        pending={saving}
        disabled={optimistic}
        density="compact"
      >
        <EditableMetadata.Value>
          <CollectionStatus
            value={item.priority ? `p${item.priority}` : 'none'}
            tone={priorityTone(item.priority)}
            label={item.priority ? `P${item.priority}` : 'No priority'}
            showIcon={false}
          />
        </EditableMetadata.Value>
        <EditableMetadata.Editor>
          <select
            value={item.priority ?? ''}
            onChange={(event) => {
              onUpdateItem(item.id, {
                priority: event.currentTarget.value ? Number(event.currentTarget.value) : null,
              });
            }}
            className="h-10 w-full rounded-sm border border-border bg-bg px-2 text-xs"
            aria-label="Priority"
          >
            <option value="">None</option>
            {[1, 2, 3, 4].map((priority) => (
              <option key={priority} value={priority}>
                P{priority}
              </option>
            ))}
          </select>
        </EditableMetadata.Editor>
      </EditableMetadata>
    </div>
  );
}
function ownerLabel(userId: string | null, members: BoardMemberOption[]): string {
  if (!userId) return 'Unassigned';
  return members.find((member) => member.id === userId)?.label ?? 'Assigned';
}
