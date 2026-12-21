'use client';

import type * as boards from '@timeline/shared/boards';
import { Columns3 } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState, useTransition } from 'react';
import type { Dispatch, SetStateAction } from 'react';

import type { BoardItemOptimisticPatch } from '@/components/boards/board-detail-client';
import { CollectionGroup } from '@/components/collections/collection-group';
import { CollectionRow } from '@/components/collections/collection-row';
import { CollectionStatus } from '@/components/collections/collection-status';
import { priorityTone } from '@/components/collections/collection-status-tone';
import { EditableMetadata } from '@/components/collections/editable-metadata';
import { MetadataDueDateEditor } from '@/components/collections/metadata-date-editor';
import { BulkDateMenu, BulkFieldMenu } from '@/components/collections/bulk-field-menu';
import { SelectionBar } from '@/components/collections/selection-bar';
import { VirtualList } from '@/components/collections/virtual-list';
import { DueDateDisplay } from '@/components/due-date-display';
import { EmptyState } from '@/components/empty-state';
import { LiveTaskCategoryBadge } from '@/components/tasks/task-category-badge';
import { boardViewHref, type BoardLayout } from '@/lib/board-links';
import { displayText } from '@/lib/display-dates';
import { notifyAction } from '@/lib/notify';
import { displayObjectTitle } from '@/lib/object-title';
import { statusLabel } from '@/lib/status-labels';
import { EMPTY_FILTER_PARAMS } from '@/lib/work-href';

export interface BoardMemberOption {
  id: string;
  label: string;
}

const EMPTY_LANES: boards.BoardLaneRow[] = [];
const EMPTY_MEMBERS: BoardMemberOption[] = [];
const BULK_PRIORITY_OPTIONS = [
  { value: '', label: 'No priority' },
  ...[1, 2, 3, 4].map((value) => ({ value: String(value), label: `P${value}` })),
];

interface BoardItemUpdateResult {
  ok?: boolean;
  error?: string;
  id?: string;
}

function previousBoardItemPatch(
  items: boards.BoardItemRow[],
  id: string,
  patch: BoardItemOptimisticPatch,
): BoardItemOptimisticPatch {
  const item = items.find((row) => row.id === id);
  if (!item) return {};
  const previous: BoardItemOptimisticPatch = {};
  if ('laneId' in patch) previous.laneId = item.laneId;
  if ('responsibleUserId' in patch) previous.responsibleUserId = item.responsibleUserId;
  if ('dueAt' in patch) previous.dueAt = item.dueAt;
  if ('priority' in patch) previous.priority = item.priority;
  if ('nextStep' in patch) previous.nextStep = item.nextStep;
  if ('notes' in patch) previous.notes = item.notes;
  return previous;
}

function boardItemFieldLabel(patch: BoardItemOptimisticPatch): string {
  const field = Object.keys(patch)[0] ?? 'field';
  return field === 'dueAt' ? 'due date' : field;
}

function notifyBoardItemUpdate(
  id: string,
  patch: BoardItemOptimisticPatch,
  previous: BoardItemOptimisticPatch,
  persist: (itemId: string, next: BoardItemOptimisticPatch) => Promise<BoardItemUpdateResult>,
): Promise<BoardItemUpdateResult> {
  const label = boardItemFieldLabel(patch);
  return notifyAction({
    id: `board-item:${id}`,
    loading: `Updating ${label}…`,
    success: `${label.slice(0, 1).toUpperCase()}${label.slice(1)} updated`,
    error: `Couldn’t update ${label}`,
    run: () => persist(id, patch),
    undo: {
      run: () => persist(id, previous),
    },
  });
}

function BoardBulkToolbar({
  lanes,
  members,
  selectedIds,
  setSelectedIds,
  onUpdateItems,
}: {
  lanes: boards.BoardLaneRow[];
  members: BoardMemberOption[];
  selectedIds: ReadonlySet<string>;
  setSelectedIds: Dispatch<SetStateAction<ReadonlySet<string>>>;
  onUpdateItems: (ids: string[], patch: BoardItemOptimisticPatch) => Promise<{ failed: number }>;
}) {
  const [pending, startTransition] = useTransition();
  const selectedCount = selectedIds.size;

  function applyBulk(patch: BoardItemOptimisticPatch): void {
    if (selectedCount === 0) return;
    const ids = [...selectedIds];
    startTransition(async () => {
      const result = await notifyAction({
        id: 'board-items:bulk',
        loading: `Updating ${ids.length} ${ids.length === 1 ? 'item' : 'items'}…`,
        success: `Updated ${ids.length} ${ids.length === 1 ? 'item' : 'items'}`,
        error: 'Couldn’t update items',
        run: async () => {
          const outcome = await onUpdateItems(ids, patch);
          return outcome.failed > 0
            ? { error: `${outcome.failed} of ${ids.length} updates failed.` }
            : { ok: true };
        },
      });
      if (result.error) return;
      setSelectedIds(new Set());
    });
  }

  return (
    <SelectionBar
      count={selectedCount}
      label={selectedCount === 1 ? 'board item selected' : 'board items selected'}
      onClear={() => {
        setSelectedIds(new Set());
      }}
      actions={
        <>
          <BulkFieldMenu
            label="Lane"
            actionLabel="Set lane"
            disabled={pending}
            options={[
              { value: '', label: 'No lane' },
              ...lanes.map((lane) => ({ value: lane.id, label: displayText(lane.name) })),
            ]}
            onSelect={(laneId) => {
              applyBulk({ laneId: laneId || null });
            }}
          />
          <BulkFieldMenu
            label="Responsible"
            actionLabel="Set responsible person"
            disabled={pending}
            options={[
              { value: '', label: 'Unassigned' },
              ...members.map((member) => ({ value: member.id, label: member.label })),
            ]}
            onSelect={(responsibleUserId) => {
              applyBulk({ responsibleUserId: responsibleUserId || null });
            }}
          />
          <BulkDateMenu
            label="Due date"
            actionLabel="Set due date"
            disabled={pending}
            onSelect={(due) => {
              applyBulk({ dueAt: due ? new Date(`${due}T00:00:00.000Z`) : null });
            }}
          />
          <BulkFieldMenu
            label="Priority"
            actionLabel="Set priority"
            disabled={pending}
            options={BULK_PRIORITY_OPTIONS}
            onSelect={(priority) => {
              applyBulk({ priority: priority ? Number(priority) : null });
            }}
          />
        </>
      }
    />
  );
}

export function CuratedBoardList({
  boardId,
  view,
  lanes = EMPTY_LANES,
  items,
  members = EMPTY_MEMBERS,
  onUpdateItem,
  filterParams = EMPTY_FILTER_PARAMS,
}: {
  boardId: string;
  view: BoardLayout;
  lanes?: boards.BoardLaneRow[];
  items: boards.BoardItemRow[];
  members?: BoardMemberOption[];
  filterParams?: Record<string, string>;
  onUpdateItem?: (
    itemId: string,
    patch: BoardItemOptimisticPatch,
  ) => Promise<{ ok?: boolean; error?: string; id?: string }>;
}) {
  const [, startTransition] = useTransition();
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const selectableItems = useMemo(() => items.filter((item) => !isOptimisticItem(item)), [items]);
  const visibleSelectedIds = useMemo(() => {
    const itemIds = new Set(selectableItems.map((item) => item.id));
    return new Set([...selectedIds].filter((id) => itemIds.has(id)));
  }, [selectableItems, selectedIds]);
  if (items.length === 0) return <EmptyBoardItems />;

  async function persistItem(
    id: string,
    patch: BoardItemOptimisticPatch,
  ): Promise<BoardItemUpdateResult> {
    if (!onUpdateItem) return { error: 'Board item editing is unavailable.' };
    return onUpdateItem(id, patch);
  }

  function updateItem(id: string, patch: BoardItemOptimisticPatch): Promise<BoardItemUpdateResult> {
    const previous = previousBoardItemPatch(items, id, patch);
    return new Promise((resolve) => {
      startTransition(async () => {
        resolve(await notifyBoardItemUpdate(id, patch, previous, persistItem));
      });
    });
  }

  async function updateItems(
    ids: string[],
    patch: BoardItemOptimisticPatch,
  ): Promise<{ failed: number }> {
    if (!onUpdateItem) return { failed: ids.length };
    const results = await Promise.allSettled(ids.map((id) => persistItem(id, patch)));
    return {
      failed: results.filter(
        (result) =>
          result.status === 'rejected' || ('error' in result.value && Boolean(result.value.error)),
      ).length,
    };
  }

  function toggleOne(id: string, checked: boolean): void {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  const knownLaneIds = new Set(lanes.map((lane) => lane.id));
  const missingLaneIds = Array.from(
    new Set(
      items.flatMap((item) => (item.laneId && !knownLaneIds.has(item.laneId) ? [item.laneId] : [])),
    ),
  );
  const laneGroups = [
    ...lanes.map((lane) => ({ id: lane.id, name: lane.name })),
    ...missingLaneIds.map((id) => ({ id, name: 'Other lane' })),
    { id: '', name: 'Unset' },
  ].flatMap((lane) => {
    const laneItems = items.filter((item) => (item.laneId ?? '') === lane.id);
    return laneItems.length > 0 ? [{ ...lane, items: laneItems }] : [];
  });

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      {onUpdateItem ? (
        <BoardBulkToolbar
          lanes={lanes}
          members={members}
          selectedIds={visibleSelectedIds}
          setSelectedIds={setSelectedIds}
          onUpdateItems={updateItems}
        />
      ) : null}
      <div ref={setScrollEl} className="min-h-0 flex-1 overflow-y-auto bg-bg">
        {laneGroups.map((group) => (
          <CollectionGroup key={group.id || 'unset'} title={group.name} count={group.items.length}>
            <VirtualList
              items={group.items}
              getItemKey={(item) => item.id}
              estimateSize={48}
              getScrollElement={() => scrollEl}
              renderItem={(item) => {
                const optimistic = isOptimisticItem(item);
                const objectTitle = displayObjectTitle(item.object);
                const title = optimistic ? (
                  <span>{displayText(objectTitle)}</span>
                ) : (
                  <Link
                    href={boardViewHref(boardId, view, item.id, filterParams)}
                    className="block truncate hover:underline"
                  >
                    {displayText(objectTitle)}
                  </Link>
                );
                return (
                  <div style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 44px' }}>
                    <CollectionRow selected={visibleSelectedIds.has(item.id)}>
                      <CollectionRow.Leading>
                        {onUpdateItem ? (
                          <input
                            type="checkbox"
                            checked={visibleSelectedIds.has(item.id)}
                            disabled={optimistic}
                            onChange={(event) => {
                              toggleOne(item.id, event.currentTarget.checked);
                            }}
                            aria-label={`Select ${displayText(objectTitle)}`}
                            className="size-4 shrink-0 rounded-sm border-border disabled:opacity-50"
                          />
                        ) : null}
                      </CollectionRow.Leading>
                      <CollectionRow.Title>{title}</CollectionRow.Title>
                      {item.nextStep ? (
                        <CollectionRow.Subtitle>{item.nextStep}</CollectionRow.Subtitle>
                      ) : null}
                      <CollectionRow.Context>{statusLabel(item.object.type)}</CollectionRow.Context>
                      <CollectionRow.Metadata>
                        <>
                          {item.object.type === 'task' ? (
                            <LiveTaskCategoryBadge
                              taskId={item.object.id}
                              category={item.object.taskCategory}
                              status={item.object.taskCategoryStatus}
                              updatedAt={item.object.taskCategoryUpdatedAt}
                            />
                          ) : null}
                          <EditableMetadata
                            label={`Responsible person for ${displayText(objectTitle)}`}
                            disabled={optimistic || !onUpdateItem}
                          >
                            <EditableMetadata.Value>
                              {members.find((member) => member.id === item.responsibleUserId)
                                ?.label ?? 'Unassigned'}
                            </EditableMetadata.Value>
                            <EditableMetadata.Editor>
                              <select
                                value={item.responsibleUserId ?? ''}
                                onChange={(event) =>
                                  void updateItem(item.id, {
                                    responsibleUserId: event.currentTarget.value || null,
                                  })
                                }
                                className="h-10 w-full rounded-sm border border-border bg-bg px-2 text-xs"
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
                            label={`Due date for ${displayText(objectTitle)}`}
                            disabled={optimistic || !onUpdateItem}
                          >
                            <EditableMetadata.Value>
                              <DueDateDisplay
                                value={item.dueAt}
                                workStatus={item.object.status}
                                variant="compact"
                              />
                            </EditableMetadata.Value>
                            <EditableMetadata.Editor>
                              <MetadataDueDateEditor
                                value={item.dueAt}
                                onApply={(dueAt) => {
                                  void updateItem(item.id, { dueAt });
                                }}
                              />
                            </EditableMetadata.Editor>
                          </EditableMetadata>
                          <EditableMetadata
                            label={`Priority for ${displayText(objectTitle)}`}
                            disabled={optimistic || !onUpdateItem}
                          >
                            <EditableMetadata.Value>
                              <CollectionStatus
                                value={item.priority ? `p${item.priority}` : 'none'}
                                tone={priorityTone(item.priority)}
                                label={item.priority ? `P${item.priority}` : 'No priority'}
                              />
                            </EditableMetadata.Value>
                            <EditableMetadata.Editor>
                              <select
                                value={item.priority ?? ''}
                                onChange={(event) =>
                                  void updateItem(item.id, {
                                    priority: event.currentTarget.value
                                      ? Number(event.currentTarget.value)
                                      : null,
                                  })
                                }
                                className="h-10 rounded-sm border border-border bg-bg px-2 text-xs"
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
                        </>
                      </CollectionRow.Metadata>
                    </CollectionRow>
                  </div>
                );
              }}
            />
          </CollectionGroup>
        ))}
      </div>
    </div>
  );
}

function isOptimisticItem(item: boards.BoardItemRow): boolean {
  return item.id.startsWith('optimistic-');
}

function EmptyBoardItems() {
  return (
    <EmptyState
      icon={Columns3}
      size="inset"
      title="No board items yet"
      body="Add an item to start this board. Stages stay ready for the work you already have."
    />
  );
}
