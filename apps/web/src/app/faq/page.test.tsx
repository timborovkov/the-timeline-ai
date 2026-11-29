import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import FaqPage from '@/app/faq/page';
import { FAQ_ENTRIES, FAQ_GROUPS, FAQ_HUB } from '@/components/marketing/faq/content';
import { PRICING_FAQS } from '@/components/marketing/pricing-faq-content';

describe('FAQ hub', () => {
  it('reuses existing FAQ answers and emits FAQPage JSON-LD', () => {
    const html = renderToStaticMarkup(<FaqPage />);

    expect(html).toContain('data-faq-hub');
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toContain(FAQ_HUB.title);
    expect(html).toContain(FAQ_HUB.summary);
    expect(html).toContain('"@type":"FAQPage"');
    expect(html).toContain(`href="/pricing"`);
    expect(html).toContain(`href="/how-it-works"`);
    expect(html).toContain(`href="/use-cases/work-history"`);
    expect(FAQ_GROUPS.length).toBeGreaterThan(2);
    expect(FAQ_ENTRIES).toEqual(FAQ_GROUPS.flatMap((group) => [...group.entries]));
    for (const faq of PRICING_FAQS) {
      expect(html).toContain(faq.question);
      expect(html).toContain(faq.answer);
    }
    expect(html).toContain('Does this track hours?');
    expect(html).toContain('They do not record time spent or billable hours.');
    expect(html).not.toContain('seamless');
    expect(html).not.toContain('unlock');
    expect(html).not.toContain('supercharge');
    expect(html).not.toContain('game-changer');
    expect(html).not.toMatch(/in today's fast-paced world|whether you're/iu);
    expect(JSON.stringify({ hub: FAQ_HUB, groups: FAQ_GROUPS })).not.toContain('—');
  });
});
