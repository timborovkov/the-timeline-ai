import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import {
  WORKS_WITH_PAGE_TOOLS,
  WORKS_WITH_SLUGS,
  WORKS_WITH_TOOLS,
  findWorksWithTool,
  findWorksWithToolByRoute,
  worksWithStatusHeadings,
} from '@/components/marketing/integrations/works-with-content';

describe('works-with content', () => {
  it('publishes integrations works-with pages with honest status', () => {
    expect(WORKS_WITH_TOOLS.map((tool) => tool.slug)).toEqual([...WORKS_WITH_SLUGS]);
    expect(WORKS_WITH_SLUGS).not.toContain('google-drive');
    expect(findWorksWithTool('google-drive')).toBeUndefined();
    expect(WORKS_WITH_PAGE_TOOLS.map((tool) => tool.slug)).toEqual(['notion', 'granola']);

    const linear = findWorksWithTool('linear');
    const notion = findWorksWithTool('notion');
    const hubspot = findWorksWithTool('hubspot');
    if (!linear || !notion || !hubspot) {
      throw new Error('Works-with tools are incomplete');
    }

    expect(linear.status).toBe('native-sync');
    expect(linear.today).toMatch(/Native Linear ingest/i);
    expect(notion.status).toBe('native-sync');
    expect(notion.today).toMatch(/selected pages/i);
    expect(notion.later).toContain(
      'Keep editing page text, database properties and permissions in Notion',
    );
    expect(JSON.stringify(notion)).not.toMatch(/planned|coming soon/iu);
    expect(hubspot.status).toBe('native-sync');
    expect(hubspot.today).toMatch(/HubSpot pipeline changes/i);

    for (const slug of ['jira', 'attio', 'pipedrive', 'stripe']) {
      expect(findWorksWithTool(slug)).toBeUndefined();
    }

    const copy = JSON.stringify(WORKS_WITH_TOOLS);
    expect(copy).not.toMatch(/\bvs\.?\b|switch from/iu);

    expect(worksWithStatusHeadings(linear)).toEqual({
      today: 'What Timeline captures',
      later: 'What stays in Linear',
    });
    expect(hubspot.statusLabel).toBe('Native sync');
    expect(linear.statusLabel).toBe('Native sync');

    for (const tool of WORKS_WITH_TOOLS) {
      expect(tool.navLabel).toBe(`${tool.name} · ${tool.statusLabel}`);
      expect(tool.gettingStarted.length).toBeGreaterThan(0);
      expect(tool.whenAloneBetter.toLowerCase()).toContain(
        `stay in ${tool.name.toLowerCase()} alone`,
      );
      expect(findWorksWithToolByRoute(tool.route)).toBe(tool);
      expect(tool.route).toBe(`/integrations/${tool.slug}`);
    }
  });
});
