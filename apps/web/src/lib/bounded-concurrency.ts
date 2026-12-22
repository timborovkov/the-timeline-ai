/**
 * Runs `task` over `items` with at most `limit` in flight. After the first
 * failure no new item starts; items already running finish, then that first
 * error is thrown. Callers that count completions inside `task` stay accurate.
 */
export async function forEachWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<void>,
): Promise<void> {
  const failures: unknown[] = [];
  let next = 0;

  const lane = async (): Promise<void> => {
    if (failures.length > 0 || next >= items.length) return;
    const item = items[next] as T;
    next += 1;
    try {
      await task(item);
    } catch (error) {
      failures.push(error);
      return;
    }
    return lane();
  };

  const lanes = Math.max(1, Math.min(Math.floor(limit), items.length));
  await Promise.all(Array.from({ length: lanes }, lane));
  if (failures.length > 0) throw failures[0];
}
