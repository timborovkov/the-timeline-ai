import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import {
  documentHasMarkdownTwin,
  htmlMarkdownAlternatePath,
  htmlPathFromMarkdownPath,
  markdownTwinPath,
  publicDiscoveryRewritePath,
  PUBLIC_DOCUMENT_REGISTRY,
  renderPublicDocumentMarkdown,
} from '@/lib/public-site';

describe('public markdown twins', () => {
  it('maps HTML public pages to .md twins and rewrites them onto /md', () => {
    expect(markdownTwinPath('/pricing')).toBe('/pricing.md');
    expect(markdownTwinPath('/use-cases/work-history')).toBe('/use-cases/work-history.md');
    expect(markdownTwinPath('/faq')).toBe('/faq.md');
    expect(markdownTwinPath('/')).toBeNull();
    expect(markdownTwinPath('/agents/setup.md')).toBeNull();
    expect(htmlPathFromMarkdownPath('/pricing.md')).toBe('/pricing');
    expect(htmlPathFromMarkdownPath('/use-cases/work-history.md')).toBe('/use-cases/work-history');
    expect(publicDiscoveryRewritePath('/pricing.md')).toBe('/md/pricing');
    expect(publicDiscoveryRewritePath('/use-cases/work-history.md')).toBe(
      '/md/use-cases/work-history',
    );
    expect(publicDiscoveryRewritePath('/.well-known/llms.txt')).toBe('/llms.txt');
    expect(publicDiscoveryRewritePath('/agents/setup.md')).toBeNull();
    expect(htmlMarkdownAlternatePath('/pricing')).toBe('/pricing.md');
    expect(htmlMarkdownAlternatePath('/')).toBeNull();
  });

  it('renders registry copy for HTML pages and skips machine documents', () => {
    const pricing = PUBLIC_DOCUMENT_REGISTRY.get('/pricing');
    if (!pricing) throw new Error('pricing document missing');
    expect(documentHasMarkdownTwin(pricing)).toBe(true);
    const markdown = renderPublicDocumentMarkdown(pricing, 'https://thetimeline.cc');
    expect(markdown).toContain('# Pricing');
    expect(markdown).toContain(pricing.description);
    expect(markdown).toContain('HTML: https://thetimeline.cc/pricing');
    expect(markdown).toContain('What counts as a paid member?');
    expect(markdown).not.toContain('seamless');
    expect(markdown).not.toContain('Answers from the Pricing page');

    const setup = PUBLIC_DOCUMENT_REGISTRY.get('/agents/setup.md');
    if (!setup) throw new Error('setup document missing');
    expect(documentHasMarkdownTwin(setup)).toBe(false);
  });
});
