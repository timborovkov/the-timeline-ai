import { moreLinkText } from '@/components/marketing/editorial-more';
import { SOLUTIONS, type SolutionContent } from '@/components/marketing/solutions/content';
import type { PublicDocument, PublicLlmsContentSection } from '@/lib/public-site';
import { definePublicDocuments } from '@/lib/public-site/registry';

const SOLUTION_REVIEW_DATE = '2026-11-24' as const;

export const SOLUTION_PUBLIC_DOCUMENTS = definePublicDocuments(
  'solutions',
  SOLUTIONS.map((solution, index): PublicDocument => ({
    canonicalPath: solution.route,
    kind: 'solution',
    title: solution.seoTitle,
    description: solution.seoDescription,
    indexability: 'index',
    dates: { modified: SOLUTION_REVIEW_DATE, reviewed: SOLUTION_REVIEW_DATE },
    capability: { kind: 'current-product' },
    sitemap: { changeFrequency: 'monthly', priority: 0.8 },
    structuredData: [
      { type: 'web-page' },
      {
        type: 'breadcrumbs',
        items: [
          { name: 'The Timeline', path: '/' },
          { name: solution.shortTitle, path: solution.route },
        ],
      },
      {
        type: 'faq',
        entries: solution.faqs.map((faq) => ({
          question: faq.question,
          answer: `${faq.answer}${moreLinkText(faq.more)}`,
        })),
      },
      {
        type: 'software-application',
        name: 'The Timeline',
        applicationCategory: 'BusinessApplication',
        operatingSystem: 'Web',
        features: solution.answer.checklist,
      },
    ],
    llms: {
      section: 'solutions',
      order: (index + 1) * 10,
      label: solution.shortTitle,
      summary: solution.seoDescription,
      fullSummary: solution.summary,
      sections: solutionLlmsSections(solution),
    },
  })),
);

function solutionLlmsSections(solution: SolutionContent): readonly PublicLlmsContentSection[] {
  return [
    {
      title: 'Direct answer',
      body: `${solution.answer.title} ${solution.answer.body}`,
      items: solution.answer.checklist,
    },
    {
      title: 'What the next owner needs',
      body: 'Bring the customer promise, current delivery state and open follow-ups together. Verify access, deployment state and customer acceptance with the incoming owner.',
      links: [
        { label: 'Project handoff workflow', href: '/use-cases/onboarding-and-repeat-questions' },
      ],
    },
    ...solution.faqs.map((faq) => ({
      title: faq.question,
      body: `${faq.answer}${moreLinkText(faq.more)}`,
    })),
  ];
}

export function findSolutionPublicDocument(
  solution: Pick<SolutionContent, 'route'>,
): PublicDocument {
  const document = SOLUTION_PUBLIC_DOCUMENTS.documents.find(
    (candidate) => candidate.canonicalPath === solution.route,
  );
  if (!document) throw new Error(`Missing public document for solution ${solution.route}`);
  return document;
}
