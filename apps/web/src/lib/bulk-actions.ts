const BULK_UPDATE_CONCURRENCY = 4;

/** Runs one action per id with bounded concurrency, keeping results in id order. */
export async function runBulkActions<T>(
  ids: string[],
  action: (id: string) => Promise<T>,
): Promise<PromiseSettledResult<T>[]> {
  const results = Array<PromiseSettledResult<T>>(ids.length);
  const pending = ids.entries();

  async function runWorker(): Promise<void> {
    const next = pending.next();
    if (next.done) return;
    const [index, id] = next.value;
    try {
      results[index] = { status: 'fulfilled', value: await action(id) };
    } catch (reason) {
      results[index] = { status: 'rejected', reason };
    }
    return runWorker();
  }

  await Promise.all(
    Array.from({ length: Math.min(BULK_UPDATE_CONCURRENCY, ids.length) }, runWorker),
  );
  return results;
}

export function countFailedBulkActions(
  results: PromiseSettledResult<{ error?: string | undefined }>[],
): number {
  return results.filter((result) => result.status === 'rejected' || Boolean(result.value.error))
    .length;
}
