import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { findComparePage } from '@/components/marketing/compare/content';
import {
  WORKS_WITH_PAGE_TOOLS,
  worksWithStatusHeadings,
} from '@/components/marketing/integrations/works-with-content';
import {
  WORKS_WITH_PUBLIC_DOCUMENTS,
  findWorksWithPublicDocument,
} from '@/components/marketing/integrations/works-with-public-documents';
import { HELP_PAGES } from '@/lib/help-content';
import { buildLlmsFullTxt, buildLlmsTxt } from '@/lib/llms-text';
import { metadataForPublicDocument, PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site';
import { buildPublicSitemap } from '@/lib/public-site/sitemap';
import { findPublicSocialCardByPath } from '@/lib/public-social-cards';

const SITE_URL = 'https://thetimeline.cc';

describe('works-with public documents', () => {
  it('links to the Granola setup owner and gives its preview a distinct social card', () => {
    expect(findComparePage('the-timeline-vs-granola')?.more?.href).toBe('/integrations/granola');
    expect(JSON.stringify(HELP_PAGES.find((guide) => guide.slug === 'integrations'))).toContain(
      '/integrations/granola',
    );
    expect(findPublicSocialCardByPath('/integrations/granola')).toMatchObject({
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
      expect(findPublicSocialCardByPath(route)).toBeUndefined();
      expect(sitemapUrls).not.toContain(`${SITE_URL}${route}`);
      expect(buildLlmsTxt(options)).not.toContain(route);
      expect(buildLlmsFullTxt(options)).not.toContain(route);
    }
  });

  it('keeps planned integrations out of discovery', () => {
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
      const document = findWorksWithPublicDocument(tool);
      const url = `${SITE_URL}${tool.route}`;
      expect(PUBLIC_DOCUMENT_REGISTRY.get(tool.route)).toBe(document);
      if (tool.status === 'coming-soon') {
        expect(document.capability).toEqual({ kind: 'planned', provider: tool.slug });
        expect(metadataForPublicDocument(document).robots).toEqual({ index: false, follow: false });
        expect(metadataForPublicDocument(document).alternates).toEqual({ canonical: tool.route });
        expect(sitemapUrls).not.toContain(url);
        expect(compact).not.toContain(`](${url})`);
        expect(full).not.toContain(`URL: ${url}\n`);
      } else {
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
    }
  });
});
