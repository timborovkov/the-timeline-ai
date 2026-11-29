import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

describe('help content browser boundary', () => {
  it('bundles for the client-side help navigation and search', async () => {
    const result = await Bun.build({
      entrypoints: [new URL('./help-content.ts', import.meta.url).pathname],
      target: 'browser',
      write: false,
    });

    expect(result.logs.filter((log) => log.level === 'error')).toEqual([]);
    expect(result.success).toBe(true);
  });
});
