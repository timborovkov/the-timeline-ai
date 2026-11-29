import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { COMPARE_HUB, COMPARE_PAGES } from '@/components/marketing/compare/content';
import {
  COMPARE_PUBLIC_DOCUMENTS,
  findCompareHubDocument,
  findComparePublicDocument,
} from '@/components/marketing/compare/public-documents';
import { buildLlmsFullTxt, buildLlmsTxt } from '@/lib/llms-text';
import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site';
import { buildPublicSitemap } from '@/lib/public-site/sitemap';

const SITE_URL = 'https://thetimeline.cc';

describe('compare public documents', () => {
  it('registers the hub and nine head-to-head pages for sitemap and LLM discovery', () => {
    expect(COMPARE_PUBLIC_DOCUMENTS.documents.map((document) => document.canonicalPath)).toEqual([
      COMPARE_HUB.route,
      ...COMPARE_PAGES.map((page) => page.route),
    ]);
    expect(PUBLIC_DOCUMENT_REGISTRY.get(COMPARE_HUB.route)).toBe(findCompareHubDocument());

    const sitemapUrls = buildPublicSitemap(PUBLIC_DOCUMENT_REGISTRY, SITE_URL).map(
      (entry) => entry.url,
    );
    expect(sitemapUrls).toContain(`${SITE_URL}${COMPARE_HUB.route}`);
    for (const page of COMPARE_PAGES) {
      const document = findComparePublicDocument(page);
      expect(PUBLIC_DOCUMENT_REGISTRY.get(page.route)).toBe(document);
      expect(document.title).toBe(page.seoTitle);
      expect(document.description).toBe(page.seoDescription);
      expect(sitemapUrls).toContain(`${SITE_URL}${page.route}`);
    }
  });

  it('publishes compare summaries in both LLM documents', () => {
    const compact = buildLlmsTxt({ registry: PUBLIC_DOCUMENT_REGISTRY, siteUrl: SITE_URL });
    const full = buildLlmsFullTxt({ registry: PUBLIC_DOCUMENT_REGISTRY, siteUrl: SITE_URL });

    expect(compact).toContain('## Compare');
    expect(compact).toContain(`[Compare](${SITE_URL}/compare.md)`);
    expect(compact).toContain(
      `[The Timeline vs Day AI](${SITE_URL}/compare/the-timeline-vs-day-ai.md)`,
    );
    expect(compact).toContain(
      'Day AI, Folk, Glean, Geekbot, Suda, MemoryCrow, Achiral, GBrain or Granola alternatives',
    );
    expect(compact).toContain('Looking for Geekbot alternatives?');
    expect(compact).toContain('Looking for Suda alternatives?');
    expect(compact).toContain('Looking for GBrain alternatives?');
    expect(compact).toContain('Looking for Granola alternatives?');
    expect(full).toContain('Geekbot alternatives: The Timeline vs Geekbot');
    expect(full).toContain('Suda alternatives: The Timeline vs Suda');
    expect(full).toContain('GBrain alternatives: The Timeline vs GBrain');
    expect(full).toContain('Granola alternatives: The Timeline vs Granola');
    expect(full).toContain(`URL: ${SITE_URL}/compare/the-timeline-vs-glean`);
    expect(full).toContain(`URL: ${SITE_URL}/compare/the-timeline-vs-memorycrow`);
    expect(full).toContain(`URL: ${SITE_URL}/compare/the-timeline-vs-gbrain`);
    expect(full).toContain(`URL: ${SITE_URL}/compare/the-timeline-vs-granola`);
    expect(full).toContain('https://www.glean.com');
    expect(full).toContain('https://suda.so/');
    expect(full).toContain('https://github.com/garrytan/gbrain');
    expect(full).toContain('https://www.granola.ai');
  });
});
