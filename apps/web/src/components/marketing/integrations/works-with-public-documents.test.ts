import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { findComparePage } from '@/components/marketing/compare/content';
import { moreList } from '@/components/marketing/editorial-more';
import {
  WORKS_WITH_PAGE_TOOLS,
  worksWithStatusHeadings,
} from '@/components/marketing/integrations/works-with-content';
import { WORKS_WITH_PUBLIC_DOCUMENTS } from '@/components/marketing/integrations/works-with-public-documents';
import { HELP_PAGES } from '@/lib/help-content';
import { buildLlmsFullTxt, buildLlmsTxt } from '@/lib/llms-text';
import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import { metadataForPublicDocument } from '@/lib/public-site/metadata';
import { buildPublicSitemap } from '@/lib/public-site/sitemap';
import { socialCardForDocument } from '@/lib/public-social-cards';

const SITE_URL = 'https://thetimeline.cc';

describe('works-with public documents', () => {
  it('links to the Granola setup owner and gives it a distinct social card', () => {
    expect(
      moreList(findComparePage('the-timeline-vs-granola')?.more).map((link) => link.href),
    ).toContain('/integrations/granola');
    expect(JSON.stringify(HELP_PAGES.find((guide) => guide.slug === 'integrations'))).toContain(
      '/integrations/granola',
    );
    expect(
      socialCardForDocument(PUBLIC_DOCUMENT_REGISTRY.require('/integrations/granola')),
    ).toMatchObject({
      id: 'integrations-granola',
      title: 'Granola integration: setup, sharing and capture limits',
    });
  });
  it('removes speculative pages from the registry, social cards and discovery', () => {
    const sitemapUrls = buildPublicSitemap(PUBLIC_DOCUMENT_REGISTRY, SITE_URL).map(
      (entry) => entry.url,
    );
    const options = { registry: PUBLIC_DOCUMENT_REGISTRY, siteUrl: SITE_URL };
    for (const slug of ['jira', 'attio', 'pipedrive', 'stripe']) {
      const route = `/integrations/${slug}` as const;
      expect(PUBLIC_DOCUMENT_REGISTRY.get(route)).toBeUndefined();
      expect(sitemapUrls).not.toContain(`${SITE_URL}${route}`);
      expect(buildLlmsTxt(options)).not.toContain(route);
      expect(buildLlmsFullTxt(options)).not.toContain(route);
    }
  });

  it('publishes native integrations in search and LLM discovery', () => {
    expect(WORKS_WITH_PUBLIC_DOCUMENTS.documents.map((document) => document.canonicalPath)).toEqual(
      WORKS_WITH_PAGE_TOOLS.map((tool) => tool.route),
    );

    const sitemapUrls = buildPublicSitemap(PUBLIC_DOCUMENT_REGISTRY, SITE_URL).map(
      (entry) => entry.url,
    );
    const options = { registry: PUBLIC_DOCUMENT_REGISTRY, siteUrl: SITE_URL };
    const compact = buildLlmsTxt(options);
    const full = buildLlmsFullTxt(options);
    for (const tool of WORKS_WITH_PAGE_TOOLS) {
      const document = PUBLIC_DOCUMENT_REGISTRY.require(tool.route);
      const url = `${SITE_URL}${tool.route}`;
      expect(PUBLIC_DOCUMENT_REGISTRY.get(tool.route)).toBe(document);
      expect(metadataForPublicDocument(document).alternates).toMatchObject({
        canonical: tool.route,
        types: { 'text/markdown': `${tool.route}.md` },
      });
      expect(document.capability).toEqual({
        kind: 'native-ingestion',
        provider: tool.slug,
      });
      expect(sitemapUrls).toContain(url);
      expect(compact).toContain(url);
      expect(full).toContain(url);
      expect(document.llms && document.llms.sections?.map((section) => section.title)).toEqual(
        expect.arrayContaining([
          worksWithStatusHeadings(tool).today,
          worksWithStatusHeadings(tool).later,
        ]),
      );
    }
  });
});
