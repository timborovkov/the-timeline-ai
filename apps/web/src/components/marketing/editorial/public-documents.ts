import {
  EVIDENCE_FRESHNESS_FAQS,
  EDITORIAL_GUIDES,
  EDITORIAL_PUBLICATION_NAME,
  HOW_IT_WORKS_ROUTE,
  GUIDES_ROUTE,
  type GuideRoute,
} from '@/components/marketing/editorial/content';
import { definePublicDocuments } from '@/lib/public-site/registry';
import type { PublicDocument } from '@/lib/public-site/types';

const GUIDE_REVIEW_DATE = '2026-11-14' as const;
const GUIDE_REFRESH_DATE = '2026-11-29' as const;
const HOW_IT_WORKS_REVIEW_DATE = '2026-11-24' as const;
const GUIDES_INDEX_REVIEW_DATE = '2026-11-29' as const;

const REFRESHED_GUIDE_SLUGS = new Set([
  'automate-daily-team-updates-in-slack',
  'summarize-slack-channels',
  'decision-log-template',
  'what-is-a-company-brain',
  'shared-team-memory-for-claude-code',
  'telegram-summary-bot-for-work-groups',
  'telegram-vs-slack-for-work',
]);

function guideDocumentDates(slug: string) {
  const date = REFRESHED_GUIDE_SLUGS.has(slug) ? GUIDE_REFRESH_DATE : GUIDE_REVIEW_DATE;
  return { modified: date, reviewed: date } as const;
}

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
  dates: guideDocumentDates(guide.slug),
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
    { type: 'faq', entries: guide.faqs },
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
      {
        title: 'Workflow',
        body: 'Build the answer in inspectable stages and retain each stage as part of the review path.',
        items: guide.workflow.map(
          (step) => `${step.index}. ${step.title}: ${step.body} Output: ${step.output}`,
        ),
      },
      {
        title: 'Source boundaries',
        body: 'Each provider contributes a distinct kind of evidence and keeps an explicit capability boundary.',
        items: guide.boundaries.map(
          (boundary) =>
            `${boundary.provider}: ${boundary.role}. Includes: ${boundary.includes} Boundary: ${boundary.boundary}`,
        ),
      },
      ...(guide.toolkit
        ? [
            {
              title: guide.toolkit.title,
              body: guide.toolkit.introduction,
              codeBlock: { content: guide.toolkit.template, language: 'text' },
            },
            {
              title: 'Illustrative worked example',
              body: 'Fictional example; replace source labels with your own evidence links.',
              codeBlock: { content: guide.toolkit.example, language: 'text' },
              links: guide.toolkit.links,
            },
          ]
        : []),
      {
        title: 'Limitations',
        body: 'These limitations remain visible when interpreting or sharing the answer.',
        items: guide.limitations,
      },
    ],
  },
}));

const guidesDocument = {
  canonicalPath: GUIDES_ROUTE,
  kind: 'guide-index',
  title: 'Guides',
  description:
    'Practical guides and templates for daily updates, action items, project handovers, Slack recaps, Telegram work-group capture, decision logs, company brain, shared agent memory, engineering reports and incident reviews.',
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
      'Practical guides and templates for daily updates, action items, project handovers, Slack recaps, Telegram work-group capture, decision logs, company brain, shared agent memory, engineering reports and incident reviews.',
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
