import { TASK_STATUS_COLUMNS } from '@timeline/shared/task-statuses';
import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { displayStatusForType, statusOptionsForType } from '@/lib/object-status-options';

describe('statusOptionsForType', () => {
  it('offers the task board columns and folds legacy task states into them', () => {
    expect(statusOptionsForType('task', 'todo')).toEqual([...TASK_STATUS_COLUMNS]);
    expect(statusOptionsForType('task', 'suggested')).toEqual([...TASK_STATUS_COLUMNS]);
    expect(displayStatusForType('task', 'todo')).toBe('open');
  });

  it('keeps an unknown current status selectable', () => {
    expect(statusOptionsForType('task', 'waiting')).toEqual([...TASK_STATUS_COLUMNS, 'waiting']);
    expect(statusOptionsForType('deal', 'stalled')).toContain('stalled');
    expect(displayStatusForType('deal', 'todo')).toBe('todo');
  });
});
