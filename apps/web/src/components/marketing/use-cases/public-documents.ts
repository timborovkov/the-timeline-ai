import { moreLinkText } from '@/components/marketing/editorial-more';
import { PRODUCT_TOUR } from '@/components/marketing/product-tour/content';
import {
  findUseCase,
  USE_CASE_HUB,
  USE_CASE_JOB_GROUPS,
  USE_CASE_PROCESS_HEADINGS,
  USE_CASES,
  type UseCaseContent,
} from '@/components/marketing/use-cases/content';
import type { PublicDocument, PublicLlmsContentSection } from '@/lib/public-site';
import { definePublicDocuments } from '@/lib/public-site/registry';

const REVIEW_DATE = '2026-12-11' as const;
const PRODUCT_TOUR_REVIEW_DATE = '2026-12-08' as const;

function useCaseLlmsSections(useCase: UseCaseContent): readonly PublicLlmsContentSection[] {
  return [
    ...(useCase.howItWorks
      ? [{ title: USE_CASE_PROCESS_HEADINGS[useCase.slug], body: useCase.howItWorks.join(' ') }]
      : []),
    {
      title: 'Example',
      body: useCase.example.title ?? useCase.example.label,
      items: [...useCase.example.lines],
    },
    ...(useCase.blocks ?? []).map((block) => ({ title: block.title, body: block.body })),
    ...(useCase.needs ? [{ title: 'What it needs', body: useCase.needs }] : []),
    ...(useCase.whoItsFor ? [{ title: 'Who it’s for', body: useCase.whoItsFor }] : []),
    ...(useCase.boundary ? [{ title: 'What to know', body: useCase.boundary }] : []),
    {
      title: 'Common questions.',
      body: '',
      items: useCase.faqs.map((faq) => `${faq.question} ${faq.answer}${moreLinkText(faq.more)}`),
    },
  ];
}

export const USE_CASE_PUBLIC_DOCUMENTS = definePublicDocuments('use-cases', [
  {
    canonicalPath: USE_CASE_HUB.route,
    kind: 'guide-index',
    title: USE_CASE_HUB.seoTitle,
    description: USE_CASE_HUB.seoDescription,
    indexability: 'index',
    dates: { modified: REVIEW_DATE, reviewed: REVIEW_DATE },
    capability: { kind: 'current-product' },
    sitemap: { changeFrequency: 'weekly', priority: 0.9 },
    structuredData: [
      { type: 'collection-page' },
      {
        type: 'breadcrumbs',
        items: [
          { name: 'Home', path: '/' },
          { name: 'Use cases', path: USE_CASE_HUB.route },
        ],
      },
    ],
    llms: {
      section: 'use-cases',
      order: 0,
      label: 'Use cases',
      fullLabel: USE_CASE_HUB.title,
      summary: USE_CASE_HUB.seoDescription,
      fullSummary: USE_CASE_HUB.summary,
      sections: [
        {
          title: USE_CASE_HUB.directoryHeading,
          body: USE_CASE_HUB.directoryBody,
        },
        ...USE_CASES.filter((useCase) => useCase.kind === 'role').map((useCase) => ({
          title: useCase.cardTitle,
          body: useCase.title,
          items: [useCase.cardBody],
          links: [{ label: useCase.navLabel, href: useCase.route }],
        })),
        { title: USE_CASE_HUB.featureHeading, body: USE_CASE_HUB.featureBody },
        ...USE_CASE_JOB_GROUPS.map((group) => ({
          title: group.title,
          body: '',
          items: group.slugs.map((slug) => {
            const useCase = findUseCase(slug);
            if (!useCase) throw new Error(`Missing use case: ${slug}`);
            return `${useCase.cardTitle}: ${useCase.cardBody}`;
          }),
          links: group.slugs.map((slug) => {
            const useCase = findUseCase(slug);
            if (!useCase) throw new Error(`Missing use case: ${slug}`);
            return { label: useCase.navLabel, href: useCase.route };
          }),
        })),
      ],
    },
  },
  ...USE_CASES.map((useCase, index): PublicDocument => ({
    canonicalPath: useCase.route,
    kind: 'solution',
    title: useCase.seoTitle,
    description: useCase.seoDescription,
    indexability: 'index',
    dates: {
      modified: REVIEW_DATE,
      reviewed: REVIEW_DATE,
    },
    capability: { kind: 'current-product' },
    sitemap: { changeFrequency: 'monthly', priority: 0.8 },
    structuredData: [
      { type: 'web-page' },
      {
        type: 'breadcrumbs',
        items: [
          { name: 'Home', path: '/' },
          { name: 'Use cases', path: USE_CASE_HUB.route },
          { name: useCase.navLabel, path: useCase.route },
        ],
      },
      {
        type: 'faq',
        entries: useCase.faqs.map((faq) => ({
          question: faq.question,
          answer: `${faq.answer}${moreLinkText(faq.more)}`,
        })),
      },
      {
        type: 'software-application',
        name: 'The Timeline',
        applicationCategory: 'BusinessApplication',
        operatingSystem: 'Web',
        features: [useCase.cardBody, useCase.summary],
      },
    ],
    llms: {
      section: 'use-cases',
      order: (index + 1) * 10,
      label: useCase.navLabel,
      fullLabel: useCase.title,
      summary: useCase.seoDescription,
      fullSummary: useCase.summary,
      sections: useCaseLlmsSections(useCase),
    },
  })),
]);

export const PRODUCT_TOUR_DOCUMENT = {
  canonicalPath: PRODUCT_TOUR.route,
  kind: 'product',
  title: PRODUCT_TOUR.seoTitle,
  description: PRODUCT_TOUR.seoDescription,
  indexability: 'index',
  dates: { modified: PRODUCT_TOUR_REVIEW_DATE, reviewed: PRODUCT_TOUR_REVIEW_DATE },
  capability: { kind: 'current-product' },
  sitemap: { changeFrequency: 'monthly', priority: 0.8 },
  structuredData: [
    { type: 'web-page' },
    {
      type: 'breadcrumbs',
      items: [
        { name: 'Home', path: '/' },
        { name: 'Product tour', path: PRODUCT_TOUR.route },
      ],
    },
  ],
  llms: {
    section: 'primary',
    order: 12,
    label: 'Product tour',
    summary: `${PRODUCT_TOUR.title} ${PRODUCT_TOUR.seoDescription}`,
    fullSummary: PRODUCT_TOUR.summary,
    sections: PRODUCT_TOUR.steps.map((step) => ({
      title: `${step.index} ${step.headline}`,
      body: step.caption,
    })),
  },
} as const satisfies PublicDocument;

export function findUseCasePublicDocument(useCase: Pick<UseCaseContent, 'route'>): PublicDocument {
  const document = USE_CASE_PUBLIC_DOCUMENTS.documents.find(
    (candidate) => candidate.canonicalPath === useCase.route,
  );
  if (!document) throw new Error(`Missing public document for use case ${useCase.route}`);
  return document;
}
