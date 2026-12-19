import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { COMPARE_HUB, COMPARE_PAGES } from '@/components/marketing/compare/content';
import { COMPARE_PUBLIC_DOCUMENTS } from '@/components/marketing/compare/public-documents';
import { buildLlmsFullTxt, buildLlmsTxt } from '@/lib/llms-text';
import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import { buildPublicSitemap } from '@/lib/public-site/sitemap';

const SITE_URL = 'https://thetimeline.cc';

describe('compare public documents', () => {
  it('registers the hub and nine head-to-head pages for sitemap and LLM discovery', () => {
    expect(COMPARE_PUBLIC_DOCUMENTS.documents.map((document) => document.canonicalPath)).toEqual([
      COMPARE_HUB.route,
      ...COMPARE_PAGES.map((page) => page.route),
    ]);

    const sitemapUrls = buildPublicSitemap(PUBLIC_DOCUMENT_REGISTRY, SITE_URL).map(
      (entry) => entry.url,
    );
    expect(sitemapUrls).toContain(`${SITE_URL}${COMPARE_HUB.route}`);
    for (const page of COMPARE_PAGES) {
      const document = PUBLIC_DOCUMENT_REGISTRY.require(page.route);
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
    for (const page of COMPARE_PAGES) {
      expect(compact).toContain(page.seoDescription);
      for (const row of page.dimensions) {
        expect(full).toContain(row.competitor);
        expect(full).toContain(row.timeline);
      }
    }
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
