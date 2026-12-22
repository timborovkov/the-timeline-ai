import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { BillingAdmissionError } from '#src/billing/errors.js';
import { withModelFallback } from '#src/llm/structured-task.js';

describe('withModelFallback', () => {
  it('returns the model result when the call succeeds', async () => {
    expect(
      await withModelFallback(
        () => Promise.resolve('generated'),
        () => 'fallback',
      ),
    ).toBe('generated');
  });

  it('uses the fallback for model failures', async () => {
    const failure = new Error('provider timeout');
    let seen: unknown;
    expect(
      await withModelFallback(
        () => Promise.reject(failure),
        (error) => {
          seen = error;
          return 'fallback';
        },
      ),
    ).toBe('fallback');
    expect(seen).toBe(failure);
  });

  it('lets billing admission errors leave the job', async () => {
    const admission = new BillingAdmissionError('spend_cap_reached');
    await expect(
      withModelFallback(
        () => Promise.reject(admission),
        () => 'fallback',
      ),
    ).rejects.toBe(admission);
  });
});
