import { EVIDENCE_FRESHNESS_FAQS } from '@/components/marketing/editorial/content';
import { PRICING_FAQS } from '@/components/marketing/pricing-faq-content';
import { USE_CASES } from '@/components/marketing/use-cases/content';
import type { PublicCanonicalPath } from '@/lib/public-site';

export const FAQ_HUB = {
  route: '/faq' as const satisfies PublicCanonicalPath,
  seoTitle: 'Questions',
  seoDescription: 'Answers about pricing, evidence, and use cases, taken from those pages.',
  title: 'Common questions.',
  summary: 'Answers from pricing, how it works, and the use-case pages.',
} as const;

export const FAQ_GROUPS = [
  {
    heading: 'Pricing',
    href: '/pricing' as const satisfies PublicCanonicalPath,
    entries: PRICING_FAQS,
  },
  {
    heading: 'How evidence is used',
    href: '/how-it-works' as const satisfies PublicCanonicalPath,
    entries: EVIDENCE_FRESHNESS_FAQS,
  },
  ...USE_CASES.map((useCase) => ({
    heading: useCase.navLabel,
    href: useCase.route,
    entries: useCase.faqs,
  })),
] as const;

export const FAQ_ENTRIES = FAQ_GROUPS.flatMap((group) => [...group.entries]);
