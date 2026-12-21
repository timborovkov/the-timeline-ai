'use client';

import type * as objects from '@timeline/shared/objects/types';
import { TASK_CATEGORY_OPTIONS } from '@timeline/shared/task-categories/types';
import { useRouter } from 'next/navigation';
import { useTransition } from 'react';

import {
  resetTaskCategoryAction,
  setTaskCategoryAction,
  updateObjectAction,
} from '@/app/actions/objects';
import { BulkDateMenu, BulkFieldMenu } from '@/components/collections/bulk-field-menu';
import { useAppDialog } from '@/components/ui/app-dialog';
import { countFailedBulkActions, runBulkActions } from '@/lib/bulk-actions';
import { isSchedulableObjectType } from '@/lib/due-dates';
import { notifyAction } from '@/lib/notify';
import { statusOptionsForType, taskListStatusRank } from '@/lib/object-status-options';
import { statusLabel } from '@/lib/status-labels';

const PRIORITY_OPTIONS = [
  { value: '', label: 'No priority' },
  ...[1, 2, 3, 4].map((value) => ({ value: String(value), label: `P${value}` })),
];
const CATEGORY_OPTIONS = [
  { value: 'automatic', label: 'Use automatic category' },
  ...TASK_CATEGORY_OPTIONS.map((option) => ({ value: option.value, label: option.label })),
];

type ObjectPatch = { status: string } | { priority: number | null } | { dueAt: string | null };

/**
 * Field menus for a mixed object selection. A field that does not fit every selected
 * object stays openable and says why, rather than silently skipping rows.
 */
export function ObjectBulkFields({
  rows,
  onApplied,
}: {
  rows: objects.ObjectRow[];
  onApplied: () => void;
}) {
  const router = useRouter();
  const dialog = useAppDialog();
  const [pending, startTransition] = useTransition();
  const types = new Set(rows.map((row) => row.type));
  const [onlyType] = types.size === 1 ? [...types] : [];
  const statusReason = rows.some((row) => row.statusSource)
    ? 'A selected object’s status is controlled by an integration.'
    : onlyType
      ? undefined
      : 'Select objects of one type to set status.';
  const hasSchedulable = rows.some((row) => isSchedulableObjectType(row.type));
  const scheduleReason = rows.every((row) => isSchedulableObjectType(row.type))
    ? undefined
    : 'Some selected objects don’t have a priority or due date.';
  const hasTasks = types.has('task');
  const categoryReason = onlyType === 'task' ? undefined : 'Category applies to tasks only.';

  function run(
    label: string,
    action: (id: string) => Promise<{ error?: string | undefined }>,
  ): void {
    const ids = rows.map((row) => row.id);
    startTransition(async () => {
      const result = await notifyAction({
        id: 'objects:bulk',
        loading: `Updating ${label}…`,
        success: `Updated ${ids.length} ${ids.length === 1 ? 'object' : 'objects'}`,
        error: `Couldn’t update ${label}`,
        run: async () => {
          const failed = countFailedBulkActions(await runBulkActions(ids, action));
          return failed > 0
            ? { error: `${failed} of ${ids.length} updates failed.` }
            : { ok: true };
        },
      });
      router.refresh();
      if (!result.error) onApplied();
    });
  }

  function update(label: string, patch: ObjectPatch): void {
    run(label, (id) => updateObjectAction({ id, ...patch }));
  }

  async function setCategory(category: string): Promise<void> {
    if (
      category === 'automatic' &&
      !(await dialog.confirm({
        title: 'Use automatic category?',
        description: `${rows.length} selected ${rows.length === 1 ? 'task' : 'tasks'} will enqueue ${rows.length} model ${rows.length === 1 ? 'job' : 'jobs'}.`,
        confirmLabel: 'Use automatic',
      }))
    ) {
      return;
    }
    run('category', (id) =>
      category === 'automatic'
        ? resetTaskCategoryAction({ id })
        : setTaskCategoryAction({ id, category }),
    );
  }

  return (
    <>
      <BulkFieldMenu
        label="Status"
        actionLabel="Set status"
        disabled={pending}
        unavailableReason={statusReason}
        options={statusOptionsForType(onlyType ?? '')
          .sort((a, b) => (onlyType === 'task' ? taskListStatusRank(a) - taskListStatusRank(b) : 0))
          .map((status) => ({
            value: status,
            label: statusLabel(status),
          }))}
        onSelect={(status) => {
          update('status', { status });
        }}
      />
      {hasTasks ? (
        <BulkFieldMenu
          label="Category"
          actionLabel="Set category"
          disabled={pending}
          unavailableReason={categoryReason}
          options={CATEGORY_OPTIONS}
          onSelect={(category) => void setCategory(category)}
        />
      ) : null}
      {hasSchedulable ? (
        <>
          <BulkFieldMenu
            label="Priority"
            actionLabel="Set priority"
            disabled={pending}
            unavailableReason={scheduleReason}
            options={PRIORITY_OPTIONS}
            onSelect={(priority) => {
              update('priority', { priority: priority ? Number(priority) : null });
            }}
          />
          <BulkDateMenu
            label="Due date"
            actionLabel="Set due date"
            disabled={pending}
            unavailableReason={scheduleReason}
            onSelect={(due) => {
              update('due date', { dueAt: due ? `${due}T00:00:00.000Z` : null });
            }}
          />
        </>
      ) : null}
      {dialog.node}
    </>
  );
}
