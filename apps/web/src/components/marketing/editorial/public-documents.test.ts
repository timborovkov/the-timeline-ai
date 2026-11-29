import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import {
  EDITORIAL_CANONICAL_ROUTES,
  EDITORIAL_GUIDES,
  EDITORIAL_PUBLICATION_NAME,
  GUIDES_ROUTE,
  HOW_IT_WORKS_ROUTE,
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
      'Practical guides and templates for daily updates, action items, project handovers, Slack recaps, Telegram work-group capture, decision logs, company brain, shared agent memory, engineering reports and incident reviews.';
    const document = findEditorialPublicDocument(GUIDES_ROUTE);
    expect(document.description).toBe(expected);
    expect(document.llms).not.toBe(false);
    if (document.llms === false) throw new Error('guides index must publish llms content');
    expect(document.llms.summary).toBe(expected);
  });

  it('dates reviewed guides independently from the how-it-works overview', () => {
    expect(findEditorialPublicDocument(HOW_IT_WORKS_ROUTE).dates).toEqual({
      modified: '2026-11-24',
      reviewed: '2026-11-24',
    });
    const refreshed = new Set([
      'automate-daily-team-updates-in-slack',
      'summarize-slack-channels',
      'decision-log-template',
      'what-is-a-company-brain',
      'shared-team-memory-for-claude-code',
      'telegram-summary-bot-for-work-groups',
      'telegram-vs-slack-for-work',
    ]);
    for (const guide of EDITORIAL_GUIDES) {
      const date = refreshed.has(guide.slug) ? '2026-11-29' : '2026-11-14';
      expect(findEditorialPublicDocument(guide.route).dates).toEqual({
        modified: date,
        reviewed: date,
      });
    }
    expect(findEditorialPublicDocument(GUIDES_ROUTE).dates).toEqual({
      modified: '2026-11-29',
      reviewed: '2026-11-29',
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
      expect(firstBoundary).toBeDefined();
      if (!firstBoundary) throw new Error(`Guide has no source boundary: ${guide.route}`);

      expect(compact).toContain(`[${guide.title}](${SITE_URL}${guide.route}.md)`);
      expect(full).toContain(`URL: ${SITE_URL}${guide.route}`);
      expect(full).toContain(firstBoundary.boundary);
      if (guide.toolkit) {
        expect(full).toContain(guide.toolkit.template);
        expect(full).toContain(guide.toolkit.example);
      }
      for (const route of guide.relatedRoutes) {
        expect(PUBLIC_DOCUMENT_REGISTRY.get(route)).toBeDefined();
      }
    }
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
