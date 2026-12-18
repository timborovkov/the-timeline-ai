import { describe, expect, it } from 'bun:test';

import { isFallbackAssisted } from '#src/evals/agent-report.js';

const observation = (servedModelIds?: string[]) => ({
  answer: 'Done.',
  executionSuccess: true,
  truncated: false,
  tools: [],
  toolErrors: [],
  retrievalCalls: 0,
  evidenceIds: [],
  ...(servedModelIds ? { servedModelIds } : {}),
});

describe('isFallbackAssisted', () => {
  it('flags a run where any step was served by another model', () => {
    expect(isFallbackAssisted('vendor/candidate', observation(['vendor/candidate']))).toBe(false);
    expect(
      isFallbackAssisted('vendor/candidate', observation(['vendor/fallback', 'vendor/candidate'])),
    ).toBe(true);
    expect(isFallbackAssisted('vendor/candidate', observation())).toBe(false);
  });
});
