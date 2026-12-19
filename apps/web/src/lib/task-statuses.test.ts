import { taskDisplayStatus, taskStatusFilterValues } from '@timeline/shared/task-statuses';
import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

describe('task statuses', () => {
  it.each([
    ['suggested', 'backlog'],
    ['proposed', 'backlog'],
    ['todo', 'open'],
    ['open', 'open'],
  ])('displays %s as %s', (source, display) => {
    expect(taskDisplayStatus(source)).toBe(display);
  });

  it.each(['completed', 'shipped', 'resolved', 'closed', 'canceled', 'archived'])(
    'does not reclassify the raw %s status as terminal',
    (status) => {
      expect(taskDisplayStatus(status)).toBe(status);
    },
  );

  it('expands simplified filters to legacy and imported values', () => {
    expect(taskStatusFilterValues(['backlog'])).toEqual(['backlog', 'suggested', 'proposed']);
    expect(taskStatusFilterValues(['open'])).toEqual(['open', 'todo']);
    expect(taskStatusFilterValues(['cancelled'])).toEqual(['cancelled', 'canceled']);
  });
});
