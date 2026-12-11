import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import {
  buildPublicStructuredData,
  stringifyJsonLdForHtml,
} from '@/lib/public-site/structured-data';
import type { PublicDocument } from '@/lib/public-site/types';

describe('public structured data', () => {
  it('builds canonical page, article, breadcrumb, and FAQ nodes', () => {
    const graph = buildPublicStructuredData(document(), 'https://thetimeline.cc/deploy');

    expect(graph).toMatchObject({
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'TechArticle',
          '@id': 'https://thetimeline.cc/help/capture#webpage',
          url: 'https://thetimeline.cc/help/capture',
          dateModified: '2026-08-05',
          lastReviewed: '2026-08-12',
          datePublished: '2026-08-01',
        },
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            {
              '@type': 'ListItem',
              position: 1,
              name: 'Help',
              item: 'https://thetimeline.cc/help',
            },
          ],
        },
        {
          '@type': 'FAQPage',
          mainEntity: [
            {
              '@type': 'Question',
              name: 'Is it cited?',
              acceptedAnswer: { '@type': 'Answer', text: 'Yes.' },
            },
          ],
        },
      ],
    });
  });

  it('escapes JSON-LD for safe embedding in an HTML script element', () => {
    const serialized = stringifyJsonLdForHtml({
      text: '</script><script>globalThis.evil()</script>&\u2028next',
    });

    expect(serialized).not.toContain('</script>');
    expect(serialized).toContain('\\u003c/script\\u003e');
    expect(serialized).toContain('\\u0026\\u2028');
    expect(JSON.parse(serialized)).toEqual({
      text: '</script><script>globalThis.evil()</script>&\u2028next',
    });
  });

  it('publishes USD plan offers on SoftwareApplication', () => {
    const graph = buildPublicStructuredData(
      document({
        structuredData: [
          {
            type: 'software-application',
            name: 'The Timeline',
            applicationCategory: 'BusinessApplication',
            operatingSystem: 'Web',
            offers: [
              { name: 'Free', price: '0', priceCurrency: 'USD' },
              { name: 'Team', price: '10', priceCurrency: 'USD', unitText: 'member / month' },
            ],
          },
        ],
      }),
      'https://thetimeline.cc',
    );

    expect(graph['@graph'][0]).toMatchObject({
      '@type': 'SoftwareApplication',
      name: 'The Timeline',
      offers: {
        '@type': 'AggregateOffer',
        priceCurrency: 'USD',
        lowPrice: '0',
        highPrice: '10',
        offerCount: 2,
        offers: [
          { '@type': 'Offer', name: 'Free', price: '0', priceCurrency: 'USD' },
          {
            '@type': 'Offer',
            name: 'Team',
            price: '10',
            priceCurrency: 'USD',
            priceSpecification: {
              '@type': 'UnitPriceSpecification',
              price: '10',
              priceCurrency: 'USD',
              unitText: 'member / month',
            },
          },
        ],
      },
    });
  });

  it('uses an explicit software application entity name instead of the page title', () => {
    const graph = buildPublicStructuredData(
      document({
        title: 'AI Team Memory With Cited Answers',
        structuredData: [
          {
            type: 'software-application',
            name: 'The Timeline',
            applicationCategory: 'BusinessApplication',
            operatingSystem: 'Web',
          },
        ],
      }),
      'https://thetimeline.cc',
    );

    expect(graph['@graph'][0]).toMatchObject({
      '@type': 'SoftwareApplication',
      name: 'The Timeline',
      description: 'Capture work into Timeline.',
    });
  });
});

function document(overrides: Partial<PublicDocument> = {}): PublicDocument {
  return {
    socialCard: false,
    canonicalPath: '/help/capture',
    kind: 'guide',
    title: 'Capture',
    description: 'Capture work into Timeline.',
    indexability: 'index',
    dates: { modified: '2026-08-05', reviewed: '2026-08-12' },
    capability: { kind: 'current-product' },
    sitemap: { changeFrequency: 'monthly', priority: 0.7 },
    llms: { section: 'product-guides', order: 1, summary: 'Capture work.' },
    structuredData: [
      { type: 'tech-article', published: '2026-08-01', authorName: 'The Timeline' },
      { type: 'breadcrumbs', items: [{ name: 'Help', path: '/help' }] },
      { type: 'faq', entries: [{ question: 'Is it cited?', answer: 'Yes.' }] },
    ],
    ...overrides,
  };
}
