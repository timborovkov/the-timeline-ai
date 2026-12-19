import type * as objects from '@timeline/shared/objects';
import { OBJECT_TYPES, objectActivityRank } from '@timeline/shared/objects/types';
import { pageWindow } from '@timeline/shared/pagination';
import {
  objectListFilterFromWorkFilters,
  type WorkFilterState,
} from '@timeline/shared/work-filters';

const OBJECTS_PAGE_SIZE = 48;
const INITIAL_WORK_PAGE_SIZE = 1_000;

export interface ObjectListScope {
  listObjects(filter: objects.ObjectListFilter): Promise<objects.ObjectRow[]>;
  withCompletionTimes(rows: objects.ObjectRow[]): Promise<objects.ObjectRow[]>;
}

export interface ObjectRowsPage {
  rows: objects.ObjectRow[];
  nextCursor: string | null;
}

export function objectIndexFilterFromWorkFilters(
  filters: WorkFilterState,
  time: Parameters<typeof objectListFilterFromWorkFilters>[1],
): objects.ObjectListFilter {
  const filter = objectListFilterFromWorkFilters(filters, time);
  return {
    ...filter,
    type: filter.type ?? (filters.category || filters.project ? 'task' : [...OBJECT_TYPES]),
    archived: false,
  };
}

export async function loadObjectRowsPage(
  objectScope: ObjectListScope,
  cursor?: string | null,
  filter: objects.ObjectListFilter = {},
  continuationSize = OBJECTS_PAGE_SIZE,
): Promise<ObjectRowsPage> {
  const pageSize = cursor ? continuationSize : INITIAL_WORK_PAGE_SIZE;
  const rows = await objectScope.listObjects({
    ...filter,
    archived: false,
    order: 'active',
    limit: pageSize + 1,
    cursor,
  });
  const page = pageWindow(rows, pageSize, (row) => ({
    at: row.updatedAt.toISOString(),
    id: row.id,
    rank: objectActivityRank(row.status),
  }));
  return {
    rows: await objectScope.withCompletionTimes(page.items),
    nextCursor: page.nextCursor,
  };
}
