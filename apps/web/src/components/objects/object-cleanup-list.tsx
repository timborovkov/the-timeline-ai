'use client';

import type * as objects from '@timeline/shared/objects/types';
import { objectActivityRank } from '@timeline/shared/objects/types';
import { Archive, GitMerge, Shapes, SquareCheckBig } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useMemo, useReducer, useState, useTransition } from 'react';

import {
  bulkArchiveObjectsAction,
  loadObjectRowsAction,
  updateObjectAction,
} from '@/app/actions/objects';
import { CollectionGroup } from '@/components/collections/collection-group';
import { CollectionRow } from '@/components/collections/collection-row';
import { CollectionStatus } from '@/components/collections/collection-status';
import { priorityTone, statusTone } from '@/components/collections/collection-status-tone';
import { EditableMetadata } from '@/components/collections/editable-metadata';
import { InfiniteScroll } from '@/components/collections/infinite-scroll';
import { MetadataDueDateEditor } from '@/components/collections/metadata-date-editor';
import { SelectionBar } from '@/components/collections/selection-bar';
import { VirtualList } from '@/components/collections/virtual-list';
import { DueDateDisplay } from '@/components/due-date-display';
import { EmptyState } from '@/components/empty-state';
import { DiscussionCountBadge } from '@/components/objects/discussion-count-badge';
import { ObjectBulkFields } from '@/components/objects/object-bulk-fields';
import { useObjectListScrollElement } from '@/components/objects/object-list-viewport';
import { ObjectRowAge } from '@/components/objects/object-row-age';
import { PinOverflowMenu } from '@/components/pins/pin-overflow-menu';
import {
  LiveTaskCategoryBadge,
  TaskCategoryPollingProvider,
} from '@/components/tasks/task-category-badge';
import { TaskCategorySelect } from '@/components/tasks/task-category-select';
import { useAppDialog } from '@/components/ui/app-dialog';
import { ItemActionGroup } from '@/components/ui/item-actions';
import { useWorkspaceTimezone } from '@/components/workspace-timezone-context';
import { displayText } from '@/lib/display-dates';
import { isSchedulableObjectType } from '@/lib/due-dates';
import { capitalizeLabel } from '@/lib/humanize';
import { toDateOrNull } from '@/lib/iso-timestamp';
import { notifyAction } from '@/lib/notify';
import { MAX_OBJECT_MERGE_SELECTION, objectMergeHref } from '@/lib/object-merge';
import { displayStatusForType, statusOptionsForType } from '@/lib/object-status-options';
import { recoverFromStaleServerAction } from '@/lib/stale-server-action';
import { statusLabel } from '@/lib/status-labels';
import { EMPTY_FILTER_PARAMS, filterParamsKey } from '@/lib/work-href';

type PinnableObjectRow = objects.ObjectRow & { pinned?: boolean };

const DIRECTORY_OBJECT_TYPES: ReadonlySet<string> = new Set(['person', 'company']);
const DIRECTORY_DEFAULT_STATUSES: ReadonlySet<string> = new Set(['open', 'active']);

interface Props {
  rows: PinnableObjectRow[];
  typeLabels: Record<string, string>;
  nextCursor?: string | null;
  filterParams?: Record<string, string>;
  returnTo?: string;
  selectedObjectId?: string;
}

interface CleanupListState {
  selecting: boolean;
  selected: Set<string>;
  archivedIds: Set<string>;
  appendedRows: PinnableObjectRow[];
  cursor: string | null;
  paginationKey: string | null;
  loadError: { paginationKey: string; message: string } | null;
}

type CleanupListAction =
  | { type: 'begin-selecting' }
  | { type: 'toggle'; id: string }
  | { type: 'clear-selection' }
  | { type: 'archive-optimistic'; ids: string[] }
  | { type: 'archive-rollback'; ids: string[] }
  | {
      type: 'append-page';
      rows: PinnableObjectRow[];
      nextCursor: string | null;
      paginationKey: string;
    }
  | { type: 'load-error'; message: string | null; paginationKey: string };

function cleanupListReducer(state: CleanupListState, action: CleanupListAction): CleanupListState {
  switch (action.type) {
    case 'begin-selecting':
      return { ...state, selecting: true };
    case 'toggle': {
      const selected = new Set(state.selected);
      if (selected.has(action.id)) selected.delete(action.id);
      else selected.add(action.id);
      return { ...state, selected };
    }
    case 'clear-selection':
      return { ...state, selecting: false, selected: new Set() };
    case 'archive-optimistic':
      return {
        ...state,
        selecting: false,
        selected: new Set(),
        archivedIds: new Set([...state.archivedIds, ...action.ids]),
      };
    case 'archive-rollback': {
      const archivedIds = new Set(state.archivedIds);
      for (const id of action.ids) archivedIds.delete(id);
      return { ...state, archivedIds };
    }
    case 'append-page': {
      const currentRows = action.paginationKey === state.paginationKey ? state.appendedRows : [];
      const seen = new Set(currentRows.map((row) => row.id));
      return {
        ...state,
        paginationKey: action.paginationKey,
        appendedRows: [...currentRows, ...action.rows.filter((row) => !seen.has(row.id))],
        cursor: action.nextCursor,
        loadError: null,
      };
    }
    case 'load-error':
      return {
        ...state,
        loadError: action.message
          ? { paginationKey: action.paginationKey, message: action.message }
          : null,
      };
  }
}

export function ObjectCleanupList({
  rows,
  typeLabels,
  nextCursor = null,
  filterParams = EMPTY_FILTER_PARAMS,
  returnTo = '/app/objects',
  selectedObjectId,
}: Props) {
  const scrollElement = useObjectListScrollElement();
  const getScrollElement = useCallback(() => scrollElement, [scrollElement]);
  const timezone = useWorkspaceTimezone();
  const router = useRouter();
  const dialog = useAppDialog();
  const paginationKey = filterParamsKey(filterParams);
  const [
    { selecting, selected, archivedIds, appendedRows, cursor, paginationKey: loadedKey, loadError },
    dispatchCleanupList,
  ] = useReducer(cleanupListReducer, {
    selecting: false,
    selected: new Set<string>(),
    archivedIds: new Set<string>(),
    appendedRows: [],
    cursor: null,
    paginationKey: null,
    loadError: null,
  });
  const [loadingMore, startLoadMore] = useTransition();
  const loadedAppendedRows = useMemo(
    () => (loadedKey === paginationKey ? appendedRows : []),
    [appendedRows, loadedKey, paginationKey],
  );
  const pageCursor = loadedKey === paginationKey ? cursor : nextCursor;
  const pageLoadError = loadError?.paginationKey === paginationKey ? loadError.message : null;
  const [isPending, startTransition] = useTransition();
  const activeRows = useMemo(() => {
    const firstPageIds = new Set(rows.map((row) => row.id));
    return [...rows, ...loadedAppendedRows.filter((row) => !firstPageIds.has(row.id))].filter(
      (row) => !archivedIds.has(row.id),
    );
  }, [archivedIds, loadedAppendedRows, rows]);
  const visibleRows = activeRows;
  const visibleIds = useMemo(() => new Set(visibleRows.map((row) => row.id)), [visibleRows]);

  const selectedIds = useMemo(
    () => Array.from(selected).filter((id) => visibleIds.has(id)),
    [selected, visibleIds],
  );
  const selectedCount = selectedIds.length;
  const selectedRows = useMemo(
    () => visibleRows.filter((row) => selected.has(row.id)),
    [selected, visibleRows],
  );
  const canMergeSelected =
    selectedCount >= 2 && selectedCount <= MAX_OBJECT_MERGE_SELECTION && !isPending;
  const groups = useMemo(() => {
    const map = new Map<
      string,
      { key: string; type: objects.ObjectType; rank: number; rows: PinnableObjectRow[] }
    >();
    for (const row of visibleRows) {
      const rank = objectActivityRank(row.status);
      const key = `${row.type}:${rank}`;
      const group = map.get(key) ?? { key, type: row.type, rank, rows: [] };
      group.rows.push(row);
      map.set(key, group);
    }
    return Array.from(map.values()).sort((a, b) => b.rank - a.rank);
  }, [visibleRows]);
  const categoryPollingTasks = useMemo(
    () =>
      visibleRows.flatMap((row) =>
        row.type === 'task'
          ? [{ id: row.id, status: row.taskCategoryStatus, updatedAt: row.taskCategoryUpdatedAt }]
          : [],
      ),
    [visibleRows],
  );
  function toggle(id: string) {
    dispatchCleanupList({ type: 'toggle', id });
  }

  function loadMoreObjects(): void {
    if (!pageCursor || loadingMore) return;
    dispatchCleanupList({ type: 'load-error', message: null, paginationKey });
    startLoadMore(async () => {
      try {
        const page = await loadObjectRowsAction({
          cursor: pageCursor,
          ...(Object.keys(filterParams).length > 0 ? { filters: filterParams } : {}),
        });
        if (page.error) {
          dispatchCleanupList({ type: 'load-error', message: page.error, paginationKey });
          return;
        }
        dispatchCleanupList({
          type: 'append-page',
          rows: page.rows,
          nextCursor: page.nextCursor,
          paginationKey,
        });
      } catch (error) {
        if (recoverFromStaleServerAction(error)) return;
        dispatchCleanupList({
          type: 'load-error',
          message: 'Couldn’t load more objects',
          paginationKey,
        });
      }
    });
  }

  function clearSelection() {
    dispatchCleanupList({ type: 'clear-selection' });
  }

  async function archiveSelected() {
    if (selectedCount === 0 || isPending) return;
    const confirmed = await dialog.confirm({
      title: 'Archive selected objects?',
      description: `${String(selectedCount)} selected object${
        selectedCount === 1 ? '' : 's'
      } will be archived.`,
      confirmLabel: 'Archive',
      destructive: true,
    });
    if (!confirmed) return;
    const idsToArchive = selectedIds;
    dispatchCleanupList({ type: 'archive-optimistic', ids: idsToArchive });
    startTransition(async () => {
      const result = await notifyAction({
        id: 'objects:archive',
        loading: 'Archiving objects…',
        success: 'Objects archived',
        error: 'Couldn’t archive objects',
        run: () => bulkArchiveObjectsAction({ ids: idsToArchive }),
      });
      if (result.error) {
        dispatchCleanupList({
          type: 'archive-rollback',
          ids: idsToArchive,
        });
        return;
      }
      router.refresh();
    });
  }

  return (
    <TaskCategoryPollingProvider tasks={categoryPollingTasks}>
      <div className="min-w-0">
        <SelectionBar
          count={selectedCount}
          label={selectedCount === 1 ? 'object selected' : 'objects selected'}
          onClear={clearSelection}
          actions={
            <>
              <ObjectBulkFields rows={selectedRows} onApplied={clearSelection} />
              {canMergeSelected ? (
                <Link
                  href={objectMergeHref(selectedIds)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-sm border border-border px-2.5 text-xs text-fg transition-colors hover:bg-surface-2"
                >
                  <GitMerge className="size-3.5" aria-hidden />
                  Merge
                </Link>
              ) : (
                <span
                  className="inline-flex h-8 items-center gap-1.5 rounded-sm border border-border px-2.5 text-xs text-fg-dim opacity-50"
                  aria-disabled="true"
                >
                  <GitMerge className="size-3.5" aria-hidden />
                  Merge
                </span>
              )}
              <button
                type="button"
                onClick={() => void archiveSelected()}
                disabled={selectedCount === 0 || isPending}
                className="inline-flex h-8 items-center gap-1.5 rounded-sm border border-border px-2.5 text-xs text-fg transition-colors hover:bg-surface-2 disabled:cursor-not-allowed disabled:text-fg-dim disabled:opacity-50"
              >
                <Archive className="size-3.5" aria-hidden />
                Archive
              </button>
            </>
          }
        />
        {dialog.node}
        {selecting && selectedCount > MAX_OBJECT_MERGE_SELECTION ? (
          <p role="status" className="notice-badge">
            Select {MAX_OBJECT_MERGE_SELECTION} or fewer objects to merge.
          </p>
        ) : null}
        {visibleRows.length === 0 ? (
          <EmptyState
            icon={Shapes}
            size="inset"
            title="No objects visible"
            body="Try another type or clear the current filters to see objects in this directory."
          />
        ) : (
          <div>
            {groups.map((group) => {
              const typeLabel = typeLabels[group.type] ?? group.type;
              const title = group.rank === 0 ? `${typeLabel} · Closed` : typeLabel;
              return (
                <CollectionGroup
                  key={group.key}
                  title={title}
                  count={group.rows.length}
                  actions={
                    <button
                      type="button"
                      onClick={() => {
                        dispatchCleanupList(
                          selecting ? { type: 'clear-selection' } : { type: 'begin-selecting' },
                        );
                      }}
                      className="inline-flex size-8 items-center justify-center rounded-sm text-fg-muted hover:bg-surface-2"
                      aria-label={selecting ? 'Cancel selection' : `Select ${title}`}
                      title={selecting ? 'Cancel selection' : 'Select objects'}
                    >
                      <SquareCheckBig className="size-4" aria-hidden="true" />
                    </button>
                  }
                >
                  <VirtualList
                    items={group.rows}
                    getItemKey={(object) => object.id}
                    estimateSize={48}
                    getScrollElement={getScrollElement}
                    offsetWithinScrollElement
                    renderItem={(object) => {
                      const isSelected = selected.has(object.id);
                      return (
                        <ObjectCollectionItem
                          object={object}
                          timezone={timezone}
                          returnTo={returnTo}
                          selecting={selecting}
                          selected={isSelected}
                          previewed={selectedObjectId === object.id}
                          onToggle={() => {
                            toggle(object.id);
                          }}
                        />
                      );
                    }}
                  />
                </CollectionGroup>
              );
            })}
          </div>
        )}
        <InfiniteScroll
          root={scrollElement}
          hasMore={Boolean(pageCursor)}
          loading={loadingMore}
          error={pageLoadError}
          onLoadMore={loadMoreObjects}
          boundLabel="No more matching objects"
        />
      </div>
    </TaskCategoryPollingProvider>
  );
}

type ObjectEditableKey = 'status' | 'priority' | 'dueAt';
type ObjectEditableValue = PinnableObjectRow[ObjectEditableKey];
interface ObjectFieldOverlay {
  value: ObjectEditableValue;
  pendingValues: ObjectEditableValue[];
  /** When this view made the edit, shown as the row age until server rows catch up. */
  editedAt: Date;
}

function objectFieldLabel(key: ObjectEditableKey): string {
  if (key === 'dueAt') return 'due date';
  return key;
}

function sameObjectFieldValue(left: ObjectEditableValue, right: ObjectEditableValue): boolean {
  if (left instanceof Date || right instanceof Date) {
    return (
      toDateOrNull(left as Date | string | null)?.getTime() ===
      toDateOrNull(right as Date | string | null)?.getTime()
    );
  }
  return left === right;
}

type ObjectFieldOverlays = Partial<Record<ObjectEditableKey, ObjectFieldOverlay>>;

function effectiveObjectField(
  object: PinnableObjectRow,
  overlay: ObjectFieldOverlay | undefined,
  key: ObjectEditableKey,
): ObjectEditableValue {
  const serverValue = object[key];
  if (!overlay || sameObjectFieldValue(serverValue, overlay.value)) return serverValue;
  return overlay.pendingValues.some((value) => sameObjectFieldValue(serverValue, value))
    ? overlay.value
    : serverValue;
}

/** The edit time of an overlay that is still shown in place of the server value. */
function shownOverlayEditTime(
  object: PinnableObjectRow,
  overlay: ObjectFieldOverlay | undefined,
  key: ObjectEditableKey,
): Date | null {
  if (!overlay) return null;
  return sameObjectFieldValue(effectiveObjectField(object, overlay, key), object[key])
    ? null
    : overlay.editedAt;
}

function latestShownEditTime(
  object: PinnableObjectRow,
  overlays: ObjectFieldOverlays,
): Date | null {
  let latest: Date | null = null;
  for (const key of ['status', 'priority', 'dueAt'] as const) {
    const at = shownOverlayEditTime(object, overlays[key], key);
    if (at && (!latest || at > latest)) latest = at;
  }
  return latest;
}

/** Row age times, preferring this view's pending edits until server rows catch up. */
function rowAgeTimes(
  object: PinnableObjectRow,
  overlays: ObjectFieldOverlays,
): Pick<PinnableObjectRow, 'updatedAt' | 'completedAt'> {
  return {
    updatedAt: latestShownEditTime(object, overlays) ?? object.updatedAt,
    completedAt: shownOverlayEditTime(object, overlays.status, 'status') ?? object.completedAt,
  };
}

function ObjectCollectionItem({
  object,
  timezone,
  returnTo,
  selecting,
  selected,
  previewed,
  onToggle,
}: {
  object: PinnableObjectRow;
  timezone: string;
  returnTo: string;
  selecting: boolean;
  selected: boolean;
  previewed: boolean;
  onToggle: () => void;
}) {
  const router = useRouter();
  const [overlays, setOverlays] = useState<ObjectFieldOverlays>({});
  const [saving, setSaving] = useState<ObjectEditableKey | null>(null);

  function effectiveValue(key: ObjectEditableKey): ObjectEditableValue {
    return effectiveObjectField(object, overlays[key], key);
  }

  const status = displayStatusForType(object.type, String(effectiveValue('status')));
  const age = rowAgeTimes(object, overlays);
  const priority = effectiveValue('priority') as number | null;
  const dueAt = effectiveValue('dueAt') as Date | null;

  function save(key: ObjectEditableKey, value: ObjectEditableValue): void {
    const previous = overlays[key];
    const current = effectiveValue(key);
    if (sameObjectFieldValue(current, value)) return;
    setSaving(key);
    setOverlays((existing) => ({
      ...existing,
      [key]: {
        value,
        editedAt: new Date(),
        pendingValues: [
          ...(previous?.pendingValues ?? []),
          current,
          ...(previous ? [previous.value] : []),
        ].filter(
          (candidate, index, values) =>
            !sameObjectFieldValue(candidate, value) &&
            values.findIndex((entry) => sameObjectFieldValue(entry, candidate)) === index,
        ),
      },
    }));
    const label = objectFieldLabel(key);
    void notifyAction({
      id: `object:${object.id}`,
      loading: `Updating ${label}…`,
      success: `${capitalizeLabel(label)} updated`,
      error: `Couldn’t update ${label}`,
      run: () =>
        updateObjectAction({
          id: object.id,
          [key]: value instanceof Date ? value.toISOString() : value,
        }),
      undo: {
        run: async () => {
          setOverlays((existing) => ({
            ...existing,
            [key]: { value: current, pendingValues: [], editedAt: new Date() },
          }));
          const result = await updateObjectAction({
            id: object.id,
            [key]: current instanceof Date ? current.toISOString() : current,
          });
          if (!result.error) router.refresh();
          return result;
        },
      },
    }).then((result) => {
      if (result.error) setOverlays((existing) => ({ ...existing, [key]: previous }));
      else router.refresh();
      setSaving(null);
    });
  }

  const statusOptions = statusOptionsForType(object.type, status);
  // People and companies have no lifecycle; their default status is noise in the directory.
  const showStatus = !(
    DIRECTORY_OBJECT_TYPES.has(object.type) && DIRECTORY_DEFAULT_STATUSES.has(status)
  );
  const previewParams = new URLSearchParams(returnTo.split('?')[1] ?? '');
  previewParams.set('object', object.id);
  const previewHref = `/app/objects?${previewParams.toString()}`;

  return (
    <div style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 44px' }}>
      <CollectionRow
        selected={selected || previewed}
        onActivate={() => {
          router.push(previewHref, { scroll: false });
        }}
        activateLabel={`Preview ${displayText(object.canonicalName)}`}
      >
        <CollectionRow.Leading>
          {selecting ? (
            <input
              type="checkbox"
              checked={selected}
              onChange={onToggle}
              aria-label={`Select ${displayText(object.canonicalName)}`}
              className="size-4 accent-[var(--signal)]"
            />
          ) : null}
        </CollectionRow.Leading>
        <CollectionRow.Title>
          <Link
            href={previewHref}
            scroll={false}
            className="whitespace-normal [overflow-wrap:anywhere] hover:underline"
          >
            {displayText(object.canonicalName)}
          </Link>
          <DiscussionCountBadge count={object.commentCount} className="ml-2 shrink-0" />
        </CollectionRow.Title>
        <CollectionRow.Metadata>
          <>
            {object.type === 'task' ? (
              <EditableMetadata label={`Category for ${displayText(object.canonicalName)}`}>
                <EditableMetadata.Value>
                  <LiveTaskCategoryBadge
                    taskId={object.id}
                    category={object.taskCategory}
                    status={object.taskCategoryStatus}
                    updatedAt={object.taskCategoryUpdatedAt}
                  />
                </EditableMetadata.Value>
                <EditableMetadata.Editor>
                  <TaskCategorySelect
                    taskId={object.id}
                    category={object.taskCategory}
                    mode={object.taskCategoryMode}
                    status={object.taskCategoryStatus}
                    updatedAt={object.taskCategoryUpdatedAt}
                  />
                </EditableMetadata.Editor>
              </EditableMetadata>
            ) : null}
            {showStatus ? (
              <ObjectStatusMetadata
                title={displayText(object.canonicalName)}
                status={status}
                options={statusOptions}
                pending={saving === 'status'}
                onChange={(value) => {
                  save('status', value);
                }}
              />
            ) : null}
            {priority !== null || isSchedulableObjectType(object.type) ? (
              <EditableMetadata
                label={`Priority for ${displayText(object.canonicalName)}`}
                pending={saving === 'priority'}
              >
                <EditableMetadata.Value>
                  <CollectionStatus
                    value={priority ? `p${priority}` : 'none'}
                    tone={priorityTone(priority)}
                    label={priority ? `P${priority}` : 'No priority'}
                  />
                </EditableMetadata.Value>
                <EditableMetadata.Editor>
                  <select
                    aria-label="Priority"
                    value={priority ?? ''}
                    onChange={(event) => {
                      save(
                        'priority',
                        event.currentTarget.value ? Number(event.currentTarget.value) : null,
                      );
                    }}
                    className="h-10 w-full rounded-sm border border-border bg-bg px-2 text-xs"
                  >
                    <option value="">None</option>
                    {[1, 2, 3, 4].map((value) => (
                      <option key={value} value={value}>
                        P{value}
                      </option>
                    ))}
                  </select>
                </EditableMetadata.Editor>
              </EditableMetadata>
            ) : null}
            {isSchedulableObjectType(object.type) ? (
              <EditableMetadata
                label={`Due date for ${displayText(object.canonicalName)}`}
                pending={saving === 'dueAt'}
              >
                <EditableMetadata.Value>
                  <DueDateDisplay
                    workStatus={status}
                    value={dueAt}
                    timezone={timezone}
                    variant="compact"
                  />
                </EditableMetadata.Value>
                <EditableMetadata.Editor>
                  <MetadataDueDateEditor
                    value={dueAt}
                    timezone={timezone}
                    onApply={(value) => {
                      save('dueAt', value);
                    }}
                  />
                </EditableMetadata.Editor>
              </EditableMetadata>
            ) : null}
            <ObjectRowAge status={status} updatedAt={age.updatedAt} completedAt={age.completedAt} />
          </>
        </CollectionRow.Metadata>
        <CollectionRow.Actions>
          <ItemActionGroup label={`Actions for ${displayText(object.canonicalName)}`}>
            <PinOverflowMenu
              target={{ kind: 'object', key: object.id }}
              title={displayText(object.canonicalName)}
              initialPinned={object.pinned ?? false}
            />
          </ItemActionGroup>
        </CollectionRow.Actions>
      </CollectionRow>
    </div>
  );
}

// react-doctor-disable-next-line react-doctor/no-multi-comp -- The status editor is private to object directory rows.
function ObjectStatusMetadata({
  title,
  status,
  options,
  pending,
  onChange,
}: {
  title: string;
  status: string;
  options: string[];
  pending: boolean;
  onChange: (status: string) => void;
}) {
  return (
    <EditableMetadata label={`Status for ${title}`} pending={pending}>
      <EditableMetadata.Value>
        <CollectionStatus value={status} label={statusLabel(status)} tone={statusTone(status)} />
      </EditableMetadata.Value>
      <EditableMetadata.Editor>
        <select
          aria-label="Status"
          value={status}
          onChange={(event) => {
            onChange(event.currentTarget.value);
          }}
          className="h-10 w-full rounded-sm border border-border bg-bg px-2 text-xs"
        >
          {options.map((option) => (
            <option key={option} value={option}>
              {statusLabel(option)}
            </option>
          ))}
          {!options.includes(status) ? <option value={status}>{statusLabel(status)}</option> : null}
        </select>
      </EditableMetadata.Editor>
    </EditableMetadata>
  );
}
