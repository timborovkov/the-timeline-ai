import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import nextConfig from '@/../next.config';

describe('legacy solution redirects', () => {
  it('preserves retired solution URLs and their Markdown counterparts as permanent redirects', async () => {
    const redirects = await nextConfig.redirects?.();
    for (const [source, destination] of [
      ['/solutions/weekly-project-updates', '/use-cases/team-daily-log'],
      ['/solutions/crm-context-from-team-activity', '/use-cases/customer-context'],
      ['/solutions/client-project-handoffs', '/use-cases/onboarding-and-repeat-questions'],
      ['/use-cases/crm', '/use-cases/customer-context'],
    ]) {
      expect(redirects).toContainEqual({ source, destination, permanent: true });
      expect(redirects).toContainEqual({
        source: `${source}.md`,
        destination: `${destination}.md`,
        permanent: true,
      });
    }
  });
});
