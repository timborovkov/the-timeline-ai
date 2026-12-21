import { objectActivityRank } from '@timeline/shared/objects/types';
import { TASK_STATUS_COLUMNS, taskDisplayStatus } from '@timeline/shared/task-statuses';

const OBJECT_STATUS_OPTIONS: Record<string, readonly string[]> = {
  deal: ['open', 'qualified', 'proposal', 'won', 'lost'],
  task: TASK_STATUS_COLUMNS,
  follow_up: ['todo', 'doing', 'done', 'cancelled'],
  project: ['planning', 'active', 'on_hold', 'shipped', 'cancelled'],
  incident: ['open', 'mitigated', 'resolved', 'postmortem'],
  hiring_loop: ['sourcing', 'interviewing', 'offer', 'hired', 'closed'],
  decision: ['draft', 'proposed', 'accepted', 'superseded', 'rejected'],
  person: ['active', 'archived'],
  company: ['active', 'archived'],
};

const FALLBACK_STATUS_OPTIONS = ['open', 'active', 'archived'] as const;

/** Tasks show legacy and imported states under their board column. */
export function displayStatusForType(type: string, status: string): string {
  return type === 'task' ? taskDisplayStatus(status) : status;
}

export function statusOptionsForType(type: string, current?: string | null): string[] {
  const options = [...(OBJECT_STATUS_OPTIONS[type] ?? FALLBACK_STATUS_OPTIONS)];
  const shown = current ? displayStatusForType(type, current) : null;
  if (shown && !options.includes(shown)) options.push(shown);
  return options;
}

// Task lists read top-down by urgency: active work, then waiting work, then closed work.
// Kanban keeps the workflow order from its columns.
const TASK_LIST_STATUS_ORDER = ['doing', 'blocked', 'open', 'backlog'];

export function taskListStatusRank(status: string): number {
  const index = TASK_LIST_STATUS_ORDER.indexOf(status);
  if (index >= 0) return index;
  return objectActivityRank(status) === 1
    ? TASK_LIST_STATUS_ORDER.length
    : TASK_LIST_STATUS_ORDER.length + 1;
}
