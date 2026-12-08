import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import { buildPublicStructuredData } from '@/lib/public-site/structured-data';
describe('core public documents', () => {
  it('keeps the home search metadata concise and names the product entity explicitly', () => {
    const home = PUBLIC_DOCUMENT_REGISTRY.get('/');
    if (!home) throw new Error('Home public document is not registered');

    expect(home).toMatchObject({
      title: 'Shared work memory for teams and AI agents',
      description:
        'Turn selected internal conversations, documents and tool activity into shared work memory. Recover decisions, understand changes and continue the work.',
      dates: { modified: '2026-12-08', reviewed: '2026-12-08' },
    });

    const graph = buildPublicStructuredData(home, 'https://thetimeline.cc');
    expect(graph['@graph'].find((node) => node['@type'] === 'SoftwareApplication')).toMatchObject({
      '@type': 'SoftwareApplication',
      name: 'The Timeline',
      url: 'https://thetimeline.cc/',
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
});
