import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import { SOLUTIONS } from '@/components/marketing/solutions/content';
import { SolutionPage } from '@/components/marketing/solutions/solution-page';
describe('solution page template', () => {
  it.each(SOLUTIONS)('renders $route as a substantive, answer-first page', (solution) => {
    const html = renderToStaticMarkup(<SolutionPage solution={solution} />);

    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toContain(solution.title);
    expect(html).toContain('Start with the answer');
    expect(html).toContain('Turn selected work into a reviewable answer.');
    expect(html).toContain('Give each source one honest job.');
    expect(html).toContain('What this cannot prove.');
    expect(html).toContain('application/ld+json');
    expect(html).toContain('aria-label="Breadcrumb"');
    expect(html).toContain(`href="${solution.cta.href}"`);
    expect(html).toContain('href="/pricing"');
    expect(html).toContain('Free for up to 3 members · no card required');
    expect(html).toContain('motion-safe:group-hover:translate-x-1');

    for (const shot of solution.screenshots ?? []) {
      expect(html).toContain(`data-screenshot-file="${shot.file}"`);
      expect(html).toContain('data-screenshot-present="true"');
    }
    expect(html).not.toContain('Screenshot placeholder');
    for (const related of solution.related) {
      expect(html).toContain(`href="${related.href}"`);
    }
    for (const faq of solution.faqs) {
      expect(html).toContain(faq.question);
      expect(html).toContain(faq.answer);
      if (faq.more) {
        expect(html).toContain(`href="${faq.more.href}"`);
        expect(html).toContain(faq.more.label);
      }
    }

    expect(html).not.toMatch(/testimonial|customer data|updates itself/iu);
  });
});
