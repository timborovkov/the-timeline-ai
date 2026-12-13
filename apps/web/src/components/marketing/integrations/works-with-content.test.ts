import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { findConnector } from '@/components/marketing/integrations/connector-content';
import {
  WORKS_WITH_SLUGS,
  WORKS_WITH_TOOLS,
  findWorksWithTool,
  worksWithStatusHeadings,
} from '@/components/marketing/integrations/works-with-content';

describe('works-with content', () => {
  it('publishes integrations works-with pages with honest status', () => {
    expect(WORKS_WITH_TOOLS.map((tool) => tool.slug)).toEqual([...WORKS_WITH_SLUGS]);
    expect(WORKS_WITH_SLUGS).not.toContain('google-drive');
    expect(findWorksWithTool('google-drive')).toBeUndefined();
    expect(WORKS_WITH_TOOLS.map((tool) => tool.slug)).toEqual(['notion', 'granola']);

    const notion = findWorksWithTool('notion');
    if (!notion) throw new Error('Works-with tools are incomplete');

    expect(notion.status).toBe('native-sync');
    expect(notion.today).toMatch(/selected pages/i);
    expect(notion.later).toContain(
      'Keep editing page text, database properties and permissions in Notion',
    );
    expect(JSON.stringify(notion)).not.toMatch(/planned|coming soon/iu);

    for (const slug of ['jira', 'attio', 'pipedrive', 'stripe', 'linear', 'hubspot']) {
      expect(findWorksWithTool(slug)).toBeUndefined();
    }

    const copy = JSON.stringify(WORKS_WITH_TOOLS);
    expect(copy).not.toMatch(/\bvs\.?\b|switch from/iu);

    expect(worksWithStatusHeadings(notion)).toEqual({
      today: 'What Timeline captures',
      later: 'What stays in Notion',
    });

    for (const tool of WORKS_WITH_TOOLS) {
      expect(tool.navLabel).toBe(`${tool.name} · ${tool.statusLabel}`);
      expect(tool.gettingStarted.length).toBeGreaterThan(0);
      expect(tool.whenAloneBetter.toLowerCase()).toContain(
        `stay in ${tool.name.toLowerCase()} alone`,
      );
      expect(tool.route).toBe(`/integrations/${tool.slug}`);
    }
  });

  it('keeps guidance for native connector pages on the connector record', () => {
    for (const slug of ['linear', 'hubspot']) {
      const connector = findConnector(slug);
      if (!connector?.guidance) throw new Error(`${slug} guidance is required`);
      expect(connector.guidance.gettingStarted.length).toBeGreaterThan(0);
      expect(connector.guidance.whenAloneBetter.toLowerCase()).toContain(
        `stay in ${connector.name.toLowerCase()} alone`,
      );
    }
  });
});
