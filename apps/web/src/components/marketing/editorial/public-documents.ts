import {
  EVIDENCE_FRESHNESS_FAQS,
  EDITORIAL_GUIDES,
  EDITORIAL_PUBLICATION_NAME,
  GUIDE_SOURCE_SECTION_INTRO,
  GUIDE_SOURCE_SECTION_TITLE,
  HOW_IT_WORKS_ROUTE,
  GUIDES_ROUTE,
  guideHasSourceCards,
  type GuideRoute,
} from '@/components/marketing/editorial/content';
import { moreLinkText } from '@/components/marketing/editorial-more';
import { definePublicDocuments } from '@/lib/public-site/registry';
import type { PublicDocument } from '@/lib/public-site/types';

const GUIDE_REVIEW_DATE = '2026-11-29' as const;
const HOW_IT_WORKS_REVIEW_DATE = '2026-11-24' as const;
const GUIDES_INDEX_REVIEW_DATE = '2026-11-29' as const;

const GUIDE_DATES = { modified: GUIDE_REVIEW_DATE, reviewed: GUIDE_REVIEW_DATE } as const;

const howItWorksDocument = {
  canonicalPath: HOW_IT_WORKS_ROUTE,
  kind: 'guide-index',
  title: 'How it works: from activity to a shared work record',
  description:
    'See how The Timeline captures selected activity, answers with evidence, and records automatic changes and review exceptions under your workspace policy.',
  indexability: 'index',
  dates: { modified: HOW_IT_WORKS_REVIEW_DATE, reviewed: HOW_IT_WORKS_REVIEW_DATE },
  capability: { kind: 'current-product' },
  sitemap: { changeFrequency: 'weekly', priority: 0.8 },
  structuredData: [
    { type: 'collection-page' },
    { type: 'faq', entries: EVIDENCE_FRESHNESS_FAQS },
    {
      type: 'breadcrumbs',
      items: [
        { name: 'Home', path: '/' },
        { name: EDITORIAL_PUBLICATION_NAME, path: HOW_IT_WORKS_ROUTE },
      ],
    },
  ],
  llms: {
    section: 'how-it-works',
    order: 0,
    label: EDITORIAL_PUBLICATION_NAME,
    summary:
      'See how The Timeline captures selected activity, answers with evidence, and records automatic changes and review exceptions under your workspace policy.',
    sections: [
      ...EVIDENCE_FRESHNESS_FAQS.map((faq) => ({ title: faq.question, body: faq.answer })),
      {
        title: 'Questions covered',
        body: 'Practical walkthroughs apply the same cited-answer method to common cross-tool questions.',
        items: EDITORIAL_GUIDES.map((guide) => `${guide.title}: ${guide.machineSummary}`),
      },
      {
        title: 'Method',
        body: 'Connect selected sources, capture supported activity, and follow its chronology. Eligible routine changes apply automatically by default and appear in history. Workspace policy can require review, and changes that need a decision remain pending.',
      },
    ],
  },
} satisfies PublicDocument;

const guideDocuments = EDITORIAL_GUIDES.map((guide, index): PublicDocument => ({
  canonicalPath: guide.route,
  kind: 'guide',
  title: guide.title,
  description: guide.summary,
  indexability: 'index',
  dates: GUIDE_DATES,
  capability: { kind: 'current-product' },
  sitemap: { changeFrequency: 'monthly', priority: 0.7 },
  structuredData: [
    { type: 'tech-article' },
    {
      type: 'breadcrumbs',
      items: [
        { name: 'Home', path: '/' },
        { name: 'Guides', path: GUIDES_ROUTE },
        { name: guide.shortTitle, path: guide.route },
      ],
    },
    {
      type: 'faq',
      entries: guide.faqs.map((faq) => ({
        question: faq.question,
        answer: `${faq.answer}${moreLinkText(faq.more)}`,
      })),
    },
  ],
  llms: {
    section: 'how-it-works',
    order: (index + 1) * 10,
    summary: guide.machineSummary,
    sections: [
      {
        title: 'Direct answer',
        body: guide.answer.body,
        items: guide.answer.checklist,
      },
      ...(guide.fields
        ? [
            {
              title: guide.fields.heading,
              body: guide.fields.intro,
              items: guide.fields.items.map((item) => `${item.label}: ${item.body}`),
            },
          ]
        : []),
      ...(guide.exampleTable
        ? [
            {
              title: guide.exampleTable.heading,
              body: `${guide.exampleTable.intro} ${guide.exampleTable.caption}`,
              items: guide.exampleTable.rows.map(
                (row) =>
                  guide.exampleTable?.columns
                    .map((column, index) => `${column}: ${row[index] ?? ''}`)
                    .join('; ') ?? '',
              ),
            },
          ]
        : []),
      {
        title: guide.contextHeading,
        body: guide.context.join(' '),
      },
      {
        title: guide.workflowHeading,
        body: guide.workflowIntro,
        items: guide.workflow.map(
          (step) =>
            `${step.index}. ${step.title}: ${step.body}${moreLinkText(step.more)} Output: ${step.output}`,
        ),
      },
      ...(guideHasSourceCards(guide)
        ? [
            {
              title: GUIDE_SOURCE_SECTION_TITLE,
              body: GUIDE_SOURCE_SECTION_INTRO,
              items: guide.boundaries.map(
                (boundary) =>
                  `${boundary.provider}: ${boundary.role}. Includes: ${boundary.includes} Boundary: ${boundary.boundary}${moreLinkText(boundary.more)}`,
              ),
            },
          ]
        : []),
      {
        title: guide.comparison.title,
        body: guide.comparison.intro,
        items: guide.comparison.rows.map(
          (row) =>
            `${row.feature}: ${guide.comparison.columns
              .map((column, columnIndex) => `${column}: ${row.cells[columnIndex] ?? ''}`)
              .join('; ')}`,
        ),
      },
      ...(guide.limitations.length > 0
        ? [
            {
              title: 'Limitations',
              body: 'These limitations remain visible when interpreting or sharing the answer.',
              items: guide.limitations,
            },
          ]
        : []),
      ...guide.faqs.map((faq) => ({
        title: faq.question,
        body: `${faq.answer}${moreLinkText(faq.more)}`,
      })),
      {
        title: guide.cta.title,
        body: guide.cta.body,
      },
    ],
  },
}));

const guidesDocument = {
  canonicalPath: GUIDES_ROUTE,
  kind: 'guide-index',
  title: 'Guides',
  description:
    'Practical guides for daily updates, action items, project handovers, Slack recaps, Telegram work-group capture, decision logs, company brain, shared agent memory, engineering reports and incident reviews.',
  indexability: 'index',
  dates: { modified: GUIDES_INDEX_REVIEW_DATE, reviewed: GUIDES_INDEX_REVIEW_DATE },
  capability: { kind: 'current-product' },
  sitemap: { changeFrequency: 'monthly', priority: 0.7 },
  structuredData: [
    { type: 'collection-page' },
    {
      type: 'breadcrumbs',
      items: [
        { name: 'Home', path: '/' },
        { name: 'Guides', path: GUIDES_ROUTE },
      ],
    },
  ],
  llms: {
    section: 'how-it-works',
    order: 1,
    summary:
      'Practical guides for daily updates, action items, project handovers, Slack recaps, Telegram work-group capture, decision logs, company brain, shared agent memory, engineering reports and incident reviews.',
    sections: [
      {
        title: 'Available guides',
        body: 'Choose a workflow and inspect the evidence behind its answer.',
        items: EDITORIAL_GUIDES.map(
          (guide) => `${guide.title}: ${guide.route} — ${guide.machineSummary}`,
        ),
      },
    ],
  },
} satisfies PublicDocument;

export const EDITORIAL_PUBLIC_DOCUMENTS = definePublicDocuments('how-it-works', [
  howItWorksDocument,
  guidesDocument,
  ...guideDocuments,
]);

export function findEditorialPublicDocument(
  route: typeof HOW_IT_WORKS_ROUTE | typeof GUIDES_ROUTE | GuideRoute,
): PublicDocument {
  const document = EDITORIAL_PUBLIC_DOCUMENTS.documents.find(
    (candidate) => candidate.canonicalPath === route,
  );
  if (!document) throw new Error(`Editorial public document not found for route: ${route}`);
  return document;
}
