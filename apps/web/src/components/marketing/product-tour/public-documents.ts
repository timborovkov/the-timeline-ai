import { PRODUCT_TOUR } from '@/components/marketing/product-tour/content';
import { definePublicDocuments } from '@/lib/public-site/registry';
import type { PublicDocument } from '@/lib/public-site/types';

const PRODUCT_TOUR_REVIEW_DATE = '2026-12-08' as const;

const productTourDocument = {
  canonicalPath: PRODUCT_TOUR.route,
  kind: 'product',
  title: PRODUCT_TOUR.seoTitle,
  description: PRODUCT_TOUR.seoDescription,
  indexability: 'index',
  dates: { modified: PRODUCT_TOUR_REVIEW_DATE, reviewed: PRODUCT_TOUR_REVIEW_DATE },
  capability: { kind: 'current-product' },
  sitemap: { changeFrequency: 'monthly', priority: 0.8 },
  socialCard: {
    id: 'product-tour',
    label: 'Product tour',
    title: 'Continue the work with its context',
    alt: 'The Timeline product tour preview showing a project decision, linked work and a cited handoff.',
    steps: ['Recover the decision', 'Open the linked work', 'Prepare a cited handoff'],
    markers: ['08:40', '10:15', '11:04'],
  },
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
    expandInFull: true,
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

export const PRODUCT_TOUR_PUBLIC_DOCUMENTS = definePublicDocuments('product-tour', [
  productTourDocument,
]);
