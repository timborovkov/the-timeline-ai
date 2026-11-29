import {
  WORKS_WITH_PAGE_TOOLS,
  worksWithStatusHeadings,
  type WorksWithTool,
} from '@/components/marketing/integrations/works-with-content';
import { definePublicDocuments } from '@/lib/public-site/registry';
import {
  NATIVE_INGESTION_PROVIDERS,
  type PublicCapabilityState,
  type PublicDocument,
} from '@/lib/public-site/types';

const REVIEW_DATE = '2026-11-24' as const;

function worksWithCapability(tool: WorksWithTool): PublicCapabilityState {
  if (tool.status === 'coming-soon') return { kind: 'planned', provider: tool.slug };
  const provider = NATIVE_INGESTION_PROVIDERS.find((slug) => slug === tool.slug);
  if (!provider) throw new Error('Unknown native provider: ' + tool.slug);
  return { kind: 'native-ingestion', provider };
}

export const WORKS_WITH_PUBLIC_DOCUMENTS = definePublicDocuments(
  'works-with',
  WORKS_WITH_PAGE_TOOLS.map((tool, index): PublicDocument => ({
    canonicalPath: tool.route,
    kind: 'product',
    title: tool.seoTitle,
    description: tool.seoDescription,
    indexability: tool.status === 'coming-soon' ? 'noindex' : 'index',
    dates: {
      modified: tool.reviewedOn ?? REVIEW_DATE,
      reviewed: tool.reviewedOn ?? REVIEW_DATE,
    },
    capability: worksWithCapability(tool),
    sitemap: tool.status === 'coming-soon' ? false : { changeFrequency: 'monthly', priority: 0.7 },
    structuredData: [
      { type: 'web-page' },
      {
        type: 'breadcrumbs',
        items: [
          { name: 'Integrations', path: '/integrations' },
          { name: tool.name, path: tool.route },
        ],
      },
    ],
    llms:
      tool.status === 'coming-soon'
        ? false
        : {
            section: 'integrations',
            order: 70 + index,
            label: `${tool.name} · ${tool.statusLabel}`,
            summary: tool.seoDescription,
            sections: [
              { title: 'How it plugs in', body: tool.howItPlugsIn },
              {
                title: worksWithStatusHeadings(tool).today,
                body: tool.today,
              },
              {
                title: worksWithStatusHeadings(tool).later,
                body: tool.later,
              },
              { title: 'Just getting started', body: tool.gettingStarted },
              { title: `When ${tool.name} alone is the better pick`, body: tool.whenAloneBetter },
              ...(tool.setupSections ?? []).map((section) => ({
                title: section.title,
                body: section.body,
                ...(section.steps ? { items: section.steps } : {}),
                ...(section.links ? { links: section.links } : {}),
              })),
            ],
          },
  })),
);

export function findWorksWithPublicDocument(tool: WorksWithTool): PublicDocument {
  const document = WORKS_WITH_PUBLIC_DOCUMENTS.documents.find(
    (candidate) => candidate.canonicalPath === tool.route,
  );
  if (!document) {
    throw new Error(`The public document registry is missing ${tool.route}`);
  }
  return document;
}
