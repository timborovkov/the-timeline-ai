import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { forEachWithConcurrency } from '@/lib/bounded-concurrency';

function deferred() {
  let resolve: () => void = () => undefined;
  let reject: (err: Error) => void = () => undefined;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('forEachWithConcurrency', () => {
  it('never runs more than the limit at once and visits every item', async () => {
    let running = 0;
    let peak = 0;
    const seen: number[] = [];

    await forEachWithConcurrency([1, 2, 3, 4, 5, 6, 7], 3, async (item) => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      seen.push(item);
      running -= 1;
    });

    expect(peak).toBe(3);
    expect(new Set(seen)).toEqual(new Set([1, 2, 3, 4, 5, 6, 7]));
    expect(seen).toHaveLength(7);
  });

  it('starts nothing new after a failure, lets running items finish, then throws the first error', async () => {
    const gates = [deferred(), deferred(), deferred(), deferred()];
    const started: number[] = [];
    const finished: number[] = [];

    const run = forEachWithConcurrency([0, 1, 2, 3], 2, async (item) => {
      started.push(item);
      await gates[item]?.promise;
      finished.push(item);
    });

    gates[0]?.reject(new Error('first failure'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    gates[1]?.resolve();

    await expect(run).rejects.toThrow('first failure');
    expect(started).toEqual([0, 1]);
    expect(finished).toEqual([1]);
  });

  it('does nothing for an empty list', async () => {
    let calls = 0;
    await forEachWithConcurrency([], 4, () => {
      calls += 1;
      return Promise.resolve();
    });
    expect(calls).toBe(0);
  });
});
