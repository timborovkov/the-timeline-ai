import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import {
  EDITORIAL_CANONICAL_ROUTES,
  EDITORIAL_GUIDES,
  EDITORIAL_PUBLICATION_NAME,
  GUIDE_SOURCE_SECTION_INTRO,
  GUIDE_SOURCE_SECTION_TITLE,
  GUIDES_ROUTE,
  HOW_IT_WORKS_ROUTE,
  guideHasSourceCards,
} from '@/components/marketing/editorial/content';
import {
  EDITORIAL_PUBLIC_DOCUMENTS,
  findEditorialPublicDocument,
} from '@/components/marketing/editorial/public-documents';
import { buildLlmsFullTxt, buildLlmsTxt } from '@/lib/llms-text';
import {
  documentHasMarkdownTwin,
  markdownTwinPath,
  PUBLIC_DOCUMENT_REGISTRY,
  renderPublicDocumentMarkdown,
} from '@/lib/public-site';
import { buildPublicSitemap } from '@/lib/public-site/sitemap';
const SITE_URL = 'https://thetimeline.cc';

describe('editorial public documents', () => {
  it('contributes every canonical editorial route to the shared registry', () => {
    expect(EDITORIAL_PUBLIC_DOCUMENTS.documents.map((document) => document.canonicalPath)).toEqual(
      EDITORIAL_CANONICAL_ROUTES,
    );

    for (const route of EDITORIAL_CANONICAL_ROUTES) {
      expect(PUBLIC_DOCUMENT_REGISTRY.get(route)).toBe(findEditorialPublicDocument(route));
    }
  });

  it('publishes the how-it-works overview and guides through sitemap discovery', () => {
    const urls = buildPublicSitemap(PUBLIC_DOCUMENT_REGISTRY, SITE_URL).map((entry) => entry.url);

    expect(urls).toEqual(
      expect.arrayContaining(
        EDITORIAL_CANONICAL_ROUTES.map((route) => new URL(route, SITE_URL).toString()),
      ),
    );
  });

  it('uses one guides-index sentence for description and llms summary', () => {
    const expected =
      'Catch up on work, recover a decision, hand over a project, or give your agent the context to continue.';
    const document = findEditorialPublicDocument(GUIDES_ROUTE);
    expect(document.description).toBe(expected);
    expect(document.llms).not.toBe(false);
    if (document.llms === false) throw new Error('guides index must publish llms content');
    expect(document.llms.summary).toBe(expected);
  });

  it('dates the reviewed overview and guides', () => {
    expect(findEditorialPublicDocument(HOW_IT_WORKS_ROUTE).dates).toEqual({
      modified: '2026-11-30',
      reviewed: '2026-11-30',
    });
    for (const guide of EDITORIAL_GUIDES) {
      expect(findEditorialPublicDocument(guide.route).dates).toEqual({
        modified: [
          'decision-log-template',
          'telegram-vs-slack-for-work',
          'granola-meeting-notes-with-slack-email-and-project-updates',
        ].includes(guide.slug)
          ? '2026-11-30'
          : '2026-11-29',
        reviewed: [
          'decision-log-template',
          'telegram-vs-slack-for-work',
          'granola-meeting-notes-with-slack-email-and-project-updates',
        ].includes(guide.slug)
          ? '2026-11-30'
          : '2026-11-29',
      });
    }
    expect(findEditorialPublicDocument(GUIDES_ROUTE).dates).toEqual({
      modified: '2026-11-30',
      reviewed: '2026-11-30',
    });
  });

  it('publishes curated editorial summaries and source boundaries to both LLM documents', () => {
    const compact = buildLlmsTxt({ registry: PUBLIC_DOCUMENT_REGISTRY, siteUrl: SITE_URL });
    const full = buildLlmsFullTxt({ registry: PUBLIC_DOCUMENT_REGISTRY, siteUrl: SITE_URL });

    expect(compact).toContain('## How Timeline works');
    expect(compact).toContain(
      `[${EDITORIAL_PUBLICATION_NAME}](${SITE_URL}${HOW_IT_WORKS_ROUTE}.md)`,
    );
    for (const guide of EDITORIAL_GUIDES) {
      const firstBoundary = guide.boundaries.at(0);

      expect(compact).toContain(`[${guide.title}](${SITE_URL}${guide.route}.md)`);
      expect(full).toContain(`URL: ${SITE_URL}${guide.route}`);
      if (guide.comparison) expect(full).toContain(guide.comparison.title);
      expect(full).toContain(guide.workflowHeading);
      expect(full).toContain(guide.contextHeading);
      expect(full).toContain(guide.cta.title);
      expect(full).toContain(guide.cta.body);
      const twin = renderPublicDocumentMarkdown(findEditorialPublicDocument(guide.route), SITE_URL);
      expect(twin).toContain(guide.cta.title);
      expect(twin).toContain(guide.cta.body);
      if (guideHasSourceCards(guide)) {
        expect(full).toContain(GUIDE_SOURCE_SECTION_TITLE);
        expect(full).toContain(GUIDE_SOURCE_SECTION_INTRO);
        expect(full).toContain(firstBoundary?.boundary ?? '');
        expect(twin).toContain(GUIDE_SOURCE_SECTION_TITLE);
        expect(twin).toContain(GUIDE_SOURCE_SECTION_INTRO);
        expect(twin).toContain(firstBoundary?.boundary ?? '');
      } else {
        expect(twin).not.toContain(GUIDE_SOURCE_SECTION_TITLE);
        expect(twin).not.toContain(GUIDE_SOURCE_SECTION_INTRO);
      }
      if (guide.exampleTable) {
        expect(full).toContain(guide.exampleTable.heading);
      }
      for (const route of guide.relatedRoutes) {
        expect(PUBLIC_DOCUMENT_REGISTRY.get(route)).toBeDefined();
      }
    }
  });

  it('keeps Granola sharing and history instructions in its Markdown representation', () => {
    const document = findEditorialPublicDocument(
      '/guides/granola-meeting-notes-with-slack-email-and-project-updates',
    );
    const markdown = renderPublicDocumentMarkdown(document, SITE_URL);
    expect(markdown).toContain('Last 30 days');
    expect(markdown).toContain('workspace admin activate');
    expect(markdown).toContain('does not erase retained copies');
    expect(markdown).toContain('/integrations/granola#setup');
  });

  it('keeps Article, breadcrumb, and FAQ inputs next to each guide summary', () => {
    for (const guide of EDITORIAL_GUIDES) {
      const document = findEditorialPublicDocument(guide.route);

      expect(document.structuredData.map((input) => input.type)).toEqual([
        'tech-article',
        'breadcrumbs',
        'faq',
      ]);
      expect(document.description).toBe(guide.summary);
      expect(document.capability).toEqual({ kind: 'current-product' });
      expect(documentHasMarkdownTwin(document)).toBe(true);
      expect(markdownTwinPath(guide.route)).toBe(`${guide.route}.md`);
    }
  });
});
