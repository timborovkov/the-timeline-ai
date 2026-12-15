import type * as objects from '@timeline/shared/objects';
import { TASK_OPEN_STATUSES_EXCLUDED } from '@timeline/shared/task-statuses';
import { workspaceDueDateBoundaries } from '@timeline/shared/time';

import { loadObjectRowsPage, type ObjectListScope, type ObjectRowsPage } from '@/lib/object-page';

const TASK_BOARD_PAGE_SIZE = 80;

export interface TaskObjectScope {
  listObjects(filter: objects.ObjectListFilter): Promise<objects.ObjectRow[]>;
  countObjects(filter: objects.ObjectCountFilter): Promise<number>;
}

export interface TaskCounts {
  total: number;
  open: number;
  overdue: number;
}

export function loadTaskRowsPage(
  objectScope: ObjectListScope,
  cursor?: string | null,
  filter: objects.ObjectListFilter = {},
): Promise<ObjectRowsPage> {
  return loadObjectRowsPage(objectScope, cursor, { ...filter, type: 'task' }, TASK_BOARD_PAGE_SIZE);
}

export async function countTaskRows(
  objectScope: Pick<TaskObjectScope, 'countObjects'>,
  now = new Date(),
  filter: objects.ObjectCountFilter = {},
  timezone = 'UTC',
): Promise<TaskCounts> {
  const boundaries = workspaceDueDateBoundaries(timezone, now);
  const base = {
    ...filter,
    type: 'task' as const,
    archived: false,
  };
  const [total, open, overdue] = await Promise.all([
    objectScope.countObjects(base),
    objectScope.countObjects({
      ...base,
      statusNotCaseInsensitive: [...TASK_OPEN_STATUSES_EXCLUDED],
    }),
    objectScope.countObjects({
      ...base,
      dueDateRange: { timezone, to: boundaries.today },
      statusNotCaseInsensitive: [...TASK_OPEN_STATUSES_EXCLUDED],
    }),
  ]);
  return { total, open, overdue };
}
