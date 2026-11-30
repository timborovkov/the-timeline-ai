import {
  COMPARE_HUB,
  COMPARE_HUB_ROUTE,
  COMPARE_PAGES,
  type ComparePageContent,
} from '@/components/marketing/compare/content';
import { moreLinkText } from '@/components/marketing/editorial-more';
import type { PublicDocument } from '@/lib/public-site';
import { definePublicDocuments, validatePublicDate } from '@/lib/public-site/registry';

function uniqueCitations(sources: readonly ComparePageContent['facts'][number]['source'][]) {
  const seen = new Set<string>();
  return sources.filter((source) => {
    if (seen.has(source.href)) return false;
    seen.add(source.href);
    return true;
  });
}

function reviewedClaimItems(page: ComparePageContent): string[] {
  validatePublicDate(page.factsReviewedOn, 'claims reviewed date', page.route);
  return page.facts.map(({ claim, reviewedOn }) => {
    if (reviewedOn) validatePublicDate(reviewedOn, 'claim check date', page.route);
    return `${claim} (Source checked ${reviewedOn ?? page.factsReviewedOn}.)`;
  });
}

export const COMPARE_PUBLIC_DOCUMENTS = definePublicDocuments('compare', [
  {
    canonicalPath: COMPARE_HUB_ROUTE,
    kind: 'guide-index',
    title: COMPARE_HUB.seoTitle,
    description: COMPARE_HUB.seoDescription,
    indexability: 'index',
    dates: COMPARE_HUB.dates,
    capability: { kind: 'current-product' },
    sitemap: { changeFrequency: 'weekly', priority: 0.8 },
    structuredData: [
      { type: 'collection-page' },
      {
        type: 'breadcrumbs',
        items: [
          { name: 'Home', path: '/' },
          { name: 'Compare', path: COMPARE_HUB_ROUTE },
        ],
      },
    ],
    llms: {
      section: 'compare',
      order: 0,
      label: 'Compare',
      summary: COMPARE_HUB.seoDescription,
      sections: [
        {
          title: 'What Compare means here',
          body: 'Compare tools for shared context, meeting notes and team updates. Each comparison includes dated first-party references. Setup pages for implemented connections live under /integrations, with availability limits stated explicitly.',
        },
      ],
    },
  },
  ...COMPARE_PAGES.map((page, index): PublicDocument => ({
    canonicalPath: page.route,
    kind: 'product',
    title: page.seoTitle,
    description: page.seoDescription,
    indexability: 'index',
    dates: page.dates,
    capability: { kind: 'current-product' },
    sitemap: { changeFrequency: 'monthly', priority: 0.7 },
    structuredData: [
      { type: 'web-page' },
      {
        type: 'breadcrumbs',
        items: [
          { name: 'Home', path: '/' },
          { name: 'Compare', path: COMPARE_HUB_ROUTE },
          { name: page.navLabel, path: page.route },
        ],
      },
    ],
    llms: {
      section: 'compare',
      order: index + 1,
      label: page.navLabel,
      summary: page.seoDescription,
      sections: [
        {
          title: 'Compare the workflow',
          body: page.summary,
          items: page.dimensions.map(
            (row) => `${row.label} — ${page.name}: ${row.competitor} The Timeline: ${row.timeline}`,
          ),
        },
        {
          title: 'Sources and review dates',
          body: `Comparison last reviewed ${page.dates.reviewed}.`,
          items: reviewedClaimItems(page),
          links: uniqueCitations(page.facts.map((fact) => fact.source)),
        },
        {
          title: 'When The Timeline fits',
          body: `${page.timelineSide}${moreLinkText(page.more)}`,
        },
        { title: `When ${page.name} fits`, body: page.whenCompetitorBetter },
      ],
    },
  })),
]);

export function findComparePublicDocument(page: ComparePageContent): PublicDocument {
  const document = COMPARE_PUBLIC_DOCUMENTS.documents.find(
    (candidate) => candidate.canonicalPath === page.route,
  );
  if (!document) {
    throw new Error(`The public document registry is missing ${page.route}`);
  }
  return document;
}

export function findCompareHubDocument(): PublicDocument {
  const document = COMPARE_PUBLIC_DOCUMENTS.documents.find(
    (candidate) => candidate.canonicalPath === COMPARE_HUB_ROUTE,
  );
  if (!document) {
    throw new Error('The public document registry is missing the compare hub');
  }
  return document;
}
