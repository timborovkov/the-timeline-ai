import {
  EVIDENCE_FRESHNESS_FAQS,
  EDITORIAL_GUIDES,
  EDITORIAL_PUBLICATION_NAME,
  HOW_IT_WORKS_ROUTE,
  GUIDES_ROUTE,
  type GuideRoute,
} from '@/components/marketing/editorial/content';
import { moreLinkText } from '@/components/marketing/editorial-more';
import { FEATURE_GROUPS } from '@/components/marketing/features-content';
import { definePublicDocuments } from '@/lib/public-site/registry';
import type { PublicDocument } from '@/lib/public-site/types';

const GUIDE_REVIEW_DATE = '2026-12-08' as const;
const HOW_IT_WORKS_REVIEW_DATE = '2026-12-08' as const;
const GUIDES_INDEX_REVIEW_DATE = '2026-12-08' as const;

const GUIDE_DATES = { modified: GUIDE_REVIEW_DATE, reviewed: GUIDE_REVIEW_DATE } as const;

const howItWorksDocument = {
  canonicalPath: HOW_IT_WORKS_ROUTE,
  kind: 'guide-index',
  title: 'How it works: from internal activity to shared memory',
  description:
    'See how selected internal activity contributes connected records, source-linked history and background summaries. Retrieve relevant evidence and inspect changes under workspace policy.',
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
      'See how selected internal activity contributes connected records, source-linked history and background summaries. Retrieve relevant evidence and inspect changes under workspace policy.',
    sections: [
      {
        title: 'Capture the work',
        body: 'Connect a selected source or add a note, document or meeting. The record keeps the source and time so later answers can account for what changed.',
      },
      {
        title: 'Follow connected records',
        body: 'Captured activity connects to people, projects, tasks and decisions. Eligible routine changes apply under workspace policy and appear in history; changes that need a decision wait in Approvals.',
      },
      {
        title: 'Ask or explore',
        body: 'Ask why an internal decision was made, what changed and what remains open. Follow the answer to its sources, open the linked work or read an update. Connected agents retrieve the same permitted memory and can leave authorized notes.',
      },
      ...FEATURE_GROUPS.map((group) => ({
        title: group.title,
        body: group.items.map((item) => `${item.title}. ${item.body}`).join(' '),
      })),
      ...EVIDENCE_FRESHNESS_FAQS.map((faq) => ({ title: faq.question, body: faq.answer })),
    ],
  },
} satisfies PublicDocument;

const guideDocuments = EDITORIAL_GUIDES.map((guide, index): PublicDocument => ({
  canonicalPath: guide.route,
  kind: 'guide',
  title: guide.title,
  description: guide.summary,
  indexability: 'index',
  dates: ['decision-log-template', 'telegram-vs-slack-for-work'].includes(guide.slug)
    ? { modified: '2026-11-30', reviewed: '2026-11-30' }
    : GUIDE_DATES,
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
          (step) => `${step.index}. ${step.title}: ${step.body}${moreLinkText(step.more)}`,
        ),
      },
      ...(guide.comparison
        ? [
            {
              title: guide.comparison.title,
              body: guide.comparison.intro,
              items: guide.comparison.rows.map(
                (row) =>
                  `${row.feature}: ${(guide.comparison?.columns ?? []).map((column, index) => `${column}: ${row.cells[index] ?? ''}`).join('; ')}`,
              ),
            },
          ]
        : []),
      {
        title: guide.diagram.query,
        body: `${guide.diagram.answerTitle}. ${guide.diagram.answerBody}`,
        items: guide.diagram.sources.map(
          (source) => `${source.provider} · ${source.stamp}: ${source.signal}`,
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
    'Catch up on work, recover a decision, hand over a project, or give your agent the context to continue.',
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
      'Catch up on work, recover a decision, hand over a project, or give your agent the context to continue.',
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
