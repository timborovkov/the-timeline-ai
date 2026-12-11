import { expect } from '@timeline/test-support';
import { afterEach, describe, it } from 'bun:test';

import { GET as getWellKnownLlmsTxt } from '@/app/.well-known/llms.txt/route';
import { GET as getLlmsTxt } from '@/app/llms.txt/route';

const ENV_BACKUP = { ...process.env };

afterEach(() => {
  process.env = { ...ENV_BACKUP };
});

describe('well-known llms.txt alias', () => {
  it('returns the same index as /llms.txt', async () => {
    process.env.AUTH_URL = 'https://thetimeline.cc';
    delete process.env.VERCEL_URL;
    delete process.env.NEXTAUTH_URL;

    const canonical = await getLlmsTxt().text();
    const aliased = await getWellKnownLlmsTxt().text();
    expect(aliased).toBe(canonical);
    expect(aliased).toContain('# The Timeline');
    expect(aliased).toContain('/faq.md');
    expect(aliased).toContain('/use-cases/founders.md');
    expect(aliased).not.toContain('/use-cases/team-daily-log.md');
    expect(aliased).not.toContain('/use-cases/work-history.md');
  });
});
