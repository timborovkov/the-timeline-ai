import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import nextConfig from '@/../next.config';

describe('legacy solution redirects', () => {
  it('preserves retired solution URLs and their Markdown counterparts as permanent redirects', async () => {
    const redirects = await nextConfig.redirects?.();
    for (const [source, destination] of [
      ['/solutions/weekly-project-updates', '/use-cases/founders'],
      ['/solutions/crm-context-from-team-activity', '/use-cases/consultancies-and-agencies'],
      ['/solutions/client-project-handoffs', '/use-cases/consultancies-and-agencies'],
      ['/use-cases/team-daily-log', '/use-cases/founders'],
      ['/use-cases/customer-context', '/use-cases/consultancies-and-agencies'],
      ['/use-cases/onboarding-and-repeat-questions', '/use-cases/consultancies-and-agencies'],
      ['/use-cases/communication-trail', '/use-cases/audit-and-ops-firms'],
      ['/use-cases/task-board', '/use-cases/product-and-engineering'],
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
