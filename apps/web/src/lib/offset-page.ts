const MAX_OFFSET_PAGE = 100_000;

/** Parses a 1-based `?page=` value; anything invalid falls back to the first page. */
export function offsetPageNumber(value: unknown): number {
  const page = Number(value ?? 1);
  return Number.isSafeInteger(page) && page > 0 ? Math.min(page, MAX_OFFSET_PAGE) : 1;
}

/** Window for a query that reads one extra row to learn whether a next page exists. */
export function offsetPageWindow(value: unknown, pageSize: number) {
  const page = offsetPageNumber(value);
  return { page, offset: (page - 1) * pageSize, limit: pageSize + 1 };
}

export function splitOffsetPage<T>(rows: readonly T[], pageSize: number) {
  return { rows: rows.slice(0, pageSize), hasMore: rows.length > pageSize };
}
