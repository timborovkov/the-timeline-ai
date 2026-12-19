import { type SQL, type SQLWrapper, sql } from 'drizzle-orm';

import { isLocalDateString, timezoneOrUtc } from '#src/time/index.js';
import type { DueDateRangeFilter } from '#src/time/index.js';

function dueDateExpression(column: SQLWrapper, timezone: string): SQL {
  const safeTimezone = timezoneOrUtc(timezone);
  return sql`CASE
    WHEN (${column} AT TIME ZONE 'UTC')::time = TIME '00:00:00'
      THEN (${column} AT TIME ZONE 'UTC')::date
    ELSE (${column} AT TIME ZONE ${safeTimezone})::date
  END`;
}

export function dueDateRangeConditions(
  column: SQLWrapper,
  range: DueDateRangeFilter | undefined,
): SQL[] {
  if (!range) return [];
  const expression = dueDateExpression(column, range.timezone);
  const conditions: SQL[] = [];
  if (range.from) {
    conditions.push(
      isLocalDateString(range.from) ? sql`${expression} >= ${range.from}::date` : sql`false`,
    );
  }
  if (range.to) {
    conditions.push(
      isLocalDateString(range.to) ? sql`${expression} < ${range.to}::date` : sql`false`,
    );
  }
  return conditions;
}
