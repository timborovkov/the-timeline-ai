import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { startWorkerGroup } from '#src/worker-lifecycle.js';

// Shutdown must drain jobs before closing the producers they use for downstream work.
describe('worker lifecycle', () => {
  it('starts every consumer before scheduling work and drains before closing producers', async () => {
    const events: string[] = [];
    let finishJob!: () => void;
    const runningJob = new Promise<void>((resolve) => {
      finishJob = resolve;
    });
    const workers = await startWorkerGroup(
      [
        {
          name: 'first',
          start() {
            events.push('start first');
            return {
              async close() {
                await runningJob;
                events.push('drained first');
              },
            };
          },
          schedule() {
            events.push('schedule first');
            return Promise.resolve();
          },
        },
        {
          name: 'second',
          start() {
            events.push('start second');
            return {
              close() {
                events.push('drained second');
                return Promise.resolve();
              },
            };
          },
        },
      ],
      () => {
        events.push('close producers');
        return Promise.resolve();
      },
    );
    expect(events).toEqual(['start first', 'start second', 'schedule first']);
    const closing = workers.close();
    await Promise.resolve();
    expect(events).not.toContain('close producers');
    finishJob();
    await closing;
    expect(events.slice(-2)).toEqual(['drained first', 'close producers']);
    expect(workers.activeNames).toEqual(['first', 'second']);
  });

  it('still closes producers when a rollout gate disables a consumer', async () => {
    let producersClosed = false;
    const workers = await startWorkerGroup([{ name: 'disabled', start: () => null }], () => {
      producersClosed = true;
      return Promise.resolve();
    });
    expect(workers.activeNames).toEqual([]);
    await workers.close();
    expect(producersClosed).toBe(true);
  });

  it('reports drain failures without closing producers that active jobs may still need', async () => {
    let producersClosed = false;
    const workers = await startWorkerGroup(
      [
        {
          name: 'failing',
          start: () => ({
            close() {
              return Promise.reject(new Error('drain failed'));
            },
          }),
        },
      ],
      () => {
        producersClosed = true;
        return Promise.resolve();
      },
    );
    await expect(workers.close()).rejects.toThrow('drain failed');
    expect(producersClosed).toBe(false);
  });
});
