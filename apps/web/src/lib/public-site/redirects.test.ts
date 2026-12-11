import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import nextConfig from '@/../next.config';

describe('public redirects', () => {
  it('permanently redirects every retired public URL, with Markdown twins where they existed', async () => {
    const withTwin = (source: string, destination: string) => [
      { source, destination, permanent: true },
      { source: `${source}.md`, destination: `${destination}.md`, permanent: true },
    ];
    const only = (source: string, destination: string) => [
      { source, destination, permanent: true },
    ];

    expect(await nextConfig.redirects?.()).toEqual([
      ...withTwin('/features', '/how-it-works'),
      ...withTwin('/use-cases/work-history', '/use-cases/team-daily-log'),
      ...withTwin('/use-cases/crm', '/use-cases/customer-context'),
      ...withTwin(
        '/solutions/client-project-handoffs',
        '/use-cases/onboarding-and-repeat-questions',
      ),
      ...withTwin('/solutions/weekly-project-updates', '/use-cases/team-daily-log'),
      ...withTwin('/solutions/crm-context-from-team-activity', '/use-cases/customer-context'),
      ...only('/use-cases/work-record', '/how-it-works'),
      ...only('/docs', '/help'),
      ...only('/security', '/trust'),
      ...only('/record', '/how-it-works'),
      ...only('/integrations/mcp', '/integrations'),
      ...only('/compare/hubspot', '/integrations/hubspot'),
      ...only('/compare/jira', '/integrations'),
      ...only('/compare/linear', '/integrations/linear'),
      ...only('/compare/notion', '/integrations/notion'),
    ]);
  });
});
