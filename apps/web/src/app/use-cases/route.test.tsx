import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import UseCaseRoutePage from '@/app/use-cases/[slug]/page';
import UseCasesHubPage from '@/app/use-cases/page';
import { USE_CASES } from '@/components/marketing/use-cases/content';

describe('use-case routes', () => {
  it('renders the hub with roles first, then features grouped by job', () => {
    const html = renderToStaticMarkup(<UseCasesHubPage />);

    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toContain('Your team moves faster than its ticket board.');
    expect(html).toContain('data-use-cases-hub');
    expect(html).toContain('Start free');
    expect(html.indexOf('Browse by role')).toBeLessThan(html.indexOf('Browse by feature'));
    expect(html).toContain('Understand what happened');
    for (const useCase of USE_CASES) {
      expect(html).toContain(`href="${useCase.route}"`);
      expect(html).toContain(useCase.cardTitle);
      if (useCase.kind === 'role') expect(html).toContain(useCase.title);
    }
  });

  it.each(USE_CASES)(
    'renders $route with named screenshot slots and Start free',
    async (useCase) => {
      const html = renderToStaticMarkup(
        await UseCaseRoutePage({ params: Promise.resolve({ slug: useCase.slug }) }),
      );

      expect(html.match(/<h1\b/g)).toHaveLength(1);
      expect(html).toContain(useCase.title);
      expect(html).toContain('Start free');
      expect(html).toContain('data-use-case-route');
      expect(html).not.toMatch(/WhatsApp|Slack Connect|Teams chat/iu);
      for (const shot of useCase.screenshots) {
        expect(html).toContain(`data-screenshot-file="${shot.file}"`);
        expect(html).toContain(`data-screenshot-present="true"`);
        expect(html).toContain(shot.file);
      }
      expect(html).not.toContain('Screenshot placeholder');
    },
  );

  it('opens the founders page with the pilot question and keeps digest callouts', async () => {
    const html = renderToStaticMarkup(
      await UseCaseRoutePage({ params: Promise.resolve({ slug: 'founders' }) }),
    );

    expect(html).toContain('For founders and early-stage teams');
    expect(html).toContain('Where does the pilot stand?');
    expect(html).toContain('Your team moves faster than its ticket board.');
    expect(html).not.toContain('data-first-run="full"');
    expect(html).toContain('data-screenshot-callouts');
    expect(html).toContain('Tasks and calendar items open from the update.');
    expect(html).toContain('A workspace admin manages delivery');
    expect(html).toContain('do not record hours or provide a complete account');
    expect(html).toContain('The features behind it.');
    expect(html).toContain('href="/use-cases/team-daily-log"');
  });

  it('names agents for product and team leads without promising automatic context injection', async () => {
    const html = renderToStaticMarkup(
      await UseCaseRoutePage({ params: Promise.resolve({ slug: 'product-and-team-leads' }) }),
    );

    expect(html).toContain('Claude, ChatGPT, Codex and Grok Build');
    expect(html).toContain('Nothing is added to their prompts automatically');
    expect(html).not.toContain('Cursor');
  });

  it('keeps the feature pages with their original jobs', async () => {
    const html = renderToStaticMarkup(
      await UseCaseRoutePage({ params: Promise.resolve({ slug: 'team-daily-log' }) }),
    );

    expect(html).toContain('Catch up on what changed while you were away.');
    expect(html).toContain('Related use cases.');
    expect(html).not.toContain('The features behind it.');
  });
});
