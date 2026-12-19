import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

describe('help content browser boundary', () => {
  it('bundles for the client-side help navigation and search', async () => {
    const result = await Bun.build({
      entrypoints: [new URL('./help-content.ts', import.meta.url).pathname],
      target: 'browser',
      // Resolve workspace packages from source like the test runner; dist exists only after a build.
      conditions: ['development'],
    });

    expect(result.logs.filter((log) => log.level === 'error')).toEqual([]);
    expect(result.success).toBe(true);
  });
});
