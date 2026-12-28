import { UUID_RE } from '#src/identifiers.js';

export interface TimeIdCursor {
  at: string;
  id: string;
  rank?: 0 | 1;
}

export function encodeCursor(cursor: TimeIdCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

export function decodeCursor(input: string | undefined | null): TimeIdCursor | null {
  if (!input) return null;
  try {
    const raw = JSON.parse(Buffer.from(input, 'base64url').toString('utf8')) as unknown;
    if (!raw || typeof raw !== 'object') return null;
    const at = (raw as { at?: unknown }).at;
    const id = (raw as { id?: unknown }).id;
    const rank = (raw as { rank?: unknown }).rank;
    if (typeof at !== 'string' || typeof id !== 'string') return null;
    if (rank !== undefined && rank !== 0 && rank !== 1) return null;
    const d = new Date(at);
    if (Number.isNaN(d.getTime()) || !UUID_RE.test(id)) return null;
    // Postgres stores microseconds; a Date round trip would drop them.
    const exact = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{4,6}Z$/.test(at);
    return { at: exact ? at : d.toISOString(), id, ...(rank !== undefined ? { rank } : {}) };
  } catch {
    return null;
  }
}

export function pageWindow<T>(
  rows: T[],
  pageSize: number,
  cursorFor: (row: T) => TimeIdCursor,
): { items: T[]; nextCursor: string | null } {
  const items = rows.slice(0, pageSize);
  const last = items.at(-1);
  return {
    items,
    nextCursor: rows.length > pageSize && last ? encodeCursor(cursorFor(last)) : null,
  };
}
