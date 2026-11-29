import { moreLinkText } from '@/components/marketing/editorial-more';
import { FAQ_ENTRIES, FAQ_GROUPS, FAQ_HUB } from '@/components/marketing/faq/content';
import type { PublicDocument } from '@/lib/public-site';
import { definePublicDocuments } from '@/lib/public-site/registry';

export const FAQ_PUBLIC_DOCUMENTS = definePublicDocuments('faq', [
  {
    canonicalPath: FAQ_HUB.route,
    kind: 'guide-index',
    title: FAQ_HUB.seoTitle,
    description: FAQ_HUB.seoDescription,
    indexability: 'index',
    dates: { modified: '2026-11-29', reviewed: '2026-11-29' },
    capability: { kind: 'current-product' },
    sitemap: { changeFrequency: 'monthly', priority: 0.6 },
    structuredData: [
      { type: 'web-page' },
      {
        type: 'breadcrumbs',
        items: [
          { name: 'Home', path: '/' },
          { name: 'Questions', path: FAQ_HUB.route },
        ],
      },
      {
        type: 'faq',
        entries: FAQ_ENTRIES.map((entry) => ({
          question: entry.question,
          answer: `${entry.answer}${moreLinkText('more' in entry ? entry.more : undefined)}`,
        })),
      },
    ],
    llms: {
      section: 'primary',
      order: 22,
      label: 'Questions',
      fullLabel: FAQ_HUB.title,
      summary: FAQ_HUB.seoDescription,
      fullSummary: FAQ_HUB.summary,
      sections: FAQ_GROUPS.map((group) => ({
        title: group.heading,
        body: `Open ${group.heading}`,
        items: group.entries.map(
          (entry) =>
            `${entry.question} ${entry.answer}${moreLinkText('more' in entry ? entry.more : undefined)}`,
        ),
        links: [{ label: group.heading, href: group.href }],
      })),
    },
  } satisfies PublicDocument,
]);

export function findFaqPublicDocument(): PublicDocument {
  const document = FAQ_PUBLIC_DOCUMENTS.documents[0];
  if (!document) throw new Error('The public document registry is missing the FAQ hub');
  return document;
}
