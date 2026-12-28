import { type SQL, sql } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';

import { decodeCursor, type TimeIdCursor } from '#src/pagination.js';

/**
 * Rows after a cursor in `(at DESC, id DESC)` order. A JS Date drops the
 * microseconds Postgres stores, so the cursor row supplies its own exact time;
 * comparing the truncated value would skip rows from the same millisecond.
 */
export function keysetBefore(
  cursor: TimeIdCursor,
  at: PgColumn,
  id: PgColumn,
  cursorRows: SQL = sql`${at.table}`,
): SQL {
  const cursorAt = sql`${cursor.at}::timestamptz`;
  return sql`(${at}, ${id}) < (
    COALESCE(
      (
        SELECT ${at} FROM ${cursorRows}
        WHERE ${id} = ${cursor.id}::uuid
          AND ${at} >= ${cursorAt} AND ${at} < ${cursorAt} + interval '1 millisecond'
      ),
      ${cursorAt}
    ),
    ${cursor.id}::uuid
  )`;
}

export function cursorCondition(
  cursor: string | null | undefined,
  atColumn: PgColumn,
  idColumn: PgColumn,
  cursorRows?: SQL,
): SQL | undefined {
  const decoded = decodeCursor(cursor);
  if (cursor && !decoded) throw new Error('Invalid cursor');
  return decoded ? keysetBefore(decoded, atColumn, idColumn, cursorRows) : undefined;
}
