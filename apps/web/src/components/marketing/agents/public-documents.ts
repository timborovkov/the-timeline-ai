import { AGENTS_HUB } from '@/components/marketing/agents/content';
import { AGENT_SETUP_CARD, TIMELINE_AGENT_SETUP_COMMAND } from '@/components/marketing/copy';
import { definePublicDocuments } from '@/lib/public-site/registry';
import type { PublicDocument } from '@/lib/public-site/types';

const REVIEW_DATE = '2026-12-08' as const;

export const AGENTS_HUB_DOCUMENT = {
  canonicalPath: AGENTS_HUB.route,
  kind: 'product',
  title: AGENTS_HUB.seoTitle,
  description: AGENTS_HUB.seoDescription,
  indexability: 'index',
  dates: { modified: REVIEW_DATE, reviewed: REVIEW_DATE },
  capability: { kind: 'current-product' },
  sitemap: { changeFrequency: 'weekly', priority: 0.8 },
  socialCard: { label: 'Agents' },
  structuredData: [
    { type: 'web-page' },
    {
      type: 'breadcrumbs',
      items: [
        { name: 'Home', path: '/' },
        { name: 'Agents', path: AGENTS_HUB.route },
      ],
    },
  ],
  llms: {
    section: 'primary',
    expandInFull: true,
    order: 18,
    label: 'Agents',
    summary: AGENTS_HUB.llmsSummary,
    sections: [
      {
        title: AGENT_SETUP_CARD.title,
        body: AGENT_SETUP_CARD.body,
        codeBlock: { content: TIMELINE_AGENT_SETUP_COMMAND, language: 'text' },
      },
      {
        title: AGENTS_HUB.reportIn.title,
        body: AGENTS_HUB.reportIn.body,
      },
      {
        title: AGENTS_HUB.example.label,
        body: `${AGENTS_HUB.example.title} ${AGENTS_HUB.example.body} ${AGENTS_HUB.example.boundary}`,
      },
      {
        title: AGENTS_HUB.readOut.title,
        body: AGENTS_HUB.setupPrerequisite.body,
        links: [
          {
            ...AGENTS_HUB.installGuide,
            href: `https://thetimeline.cc${AGENTS_HUB.installGuide.href}`,
          },
        ],
      },
    ],
  },
} as const satisfies PublicDocument;

export const AGENTS_PUBLIC_DOCUMENTS = definePublicDocuments('agents', [AGENTS_HUB_DOCUMENT]);
