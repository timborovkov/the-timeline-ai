import type { Metadata } from 'next';

import {
  EDITORIAL_GUIDES,
  EDITORIAL_PUBLICATION_NAME,
  HOW_IT_WORKS_ROUTE,
  GUIDES_ROUTE,
} from '@/components/marketing/editorial/content';
import { type EditorialGuide } from '@/components/marketing/editorial/guide-types';
import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import { metadataForPublicDocument } from '@/lib/public-site/metadata';
import {
  buildPublicStructuredData,
  type PublicStructuredDataGraph,
} from '@/lib/public-site/structured-data';
import type { PublicDocument } from '@/lib/public-site/types';
import { getSiteUrl } from '@/lib/site-url';

const SITE_NAME = 'The Timeline';

export function createHowItWorksMetadata(): Metadata {
  return createEditorialMetadata(PUBLIC_DOCUMENT_REGISTRY.require(HOW_IT_WORKS_ROUTE), 'website');
}

export function createGuidesMetadata(): Metadata {
  return createEditorialMetadata(PUBLIC_DOCUMENT_REGISTRY.require(GUIDES_ROUTE), 'website');
}

export function buildGuidesStructuredData(): PublicStructuredDataGraph {
  const siteUrl = getSiteUrl();
  const data = buildPublicStructuredData(PUBLIC_DOCUMENT_REGISTRY.require(GUIDES_ROUTE), siteUrl);
  const collection = data['@graph'].find((node) => node['@type'] === 'CollectionPage');
  if (collection) {
    collection.hasPart = EDITORIAL_GUIDES.map((guide) => ({
      '@type': 'TechArticle',
      '@id': `${absoluteUrl(guide.route, siteUrl)}#webpage`,
      url: absoluteUrl(guide.route, siteUrl),
      headline: guide.title,
      description: guide.summary,
    }));
  }
  return data;
}

export function createGuideMetadata(guide: EditorialGuide): Metadata {
  const metadata = createEditorialMetadata(
    PUBLIC_DOCUMENT_REGISTRY.require(guide.route),
    'article',
  );
  const title = guide.seoTitle ?? guide.title;
  if (title === metadata.title) return metadata;
  return {
    ...metadata,
    title,
    openGraph: { ...metadata.openGraph, title },
    twitter: { ...metadata.twitter, title },
  };
}

function createEditorialMetadata(document: PublicDocument, type: 'website' | 'article'): Metadata {
  const metadata = metadataForPublicDocument(document);
  return {
    ...metadata,
    openGraph: { ...metadata.openGraph, type },
    robots: {
      index: document.indexability === 'index',
      follow: document.indexability === 'index',
      googleBot: {
        index: document.indexability === 'index',
        follow: document.indexability === 'index',
        'max-snippet': -1,
      },
    },
  };
}

export function buildHowItWorksStructuredData(): PublicStructuredDataGraph {
  const siteUrl = getSiteUrl();
  const data = buildPublicStructuredData(
    PUBLIC_DOCUMENT_REGISTRY.require(HOW_IT_WORKS_ROUTE),
    siteUrl,
  );
  const collection = data['@graph'].find((node) => node['@type'] === 'CollectionPage');

  if (collection) {
    Object.assign(collection, {
      name: EDITORIAL_PUBLICATION_NAME,
      isPartOf: {
        '@type': 'WebSite',
        '@id': `${siteUrl}/#website`,
        name: SITE_NAME,
      },
      publisher: organization(siteUrl),
      hasPart: EDITORIAL_GUIDES.map((guide) => ({
        '@type': 'Article',
        url: absoluteUrl(guide.route, siteUrl),
        headline: guide.title,
        description: guide.machineSummary,
        articleSection: EDITORIAL_PUBLICATION_NAME,
      })),
    });
  }

  return data;
}

export function buildGuideStructuredData(guide: EditorialGuide): PublicStructuredDataGraph {
  const siteUrl = getSiteUrl();
  const guideUrl = absoluteUrl(guide.route, siteUrl);
  const data = buildPublicStructuredData(PUBLIC_DOCUMENT_REGISTRY.require(guide.route), siteUrl);
  const article = data['@graph'].find((node) => node['@type'] === 'TechArticle');

  if (article) {
    Object.assign(article, {
      mainEntityOfPage: guideUrl,
      headline: guide.title,
      articleSection: 'Guides',
      author: organization(siteUrl),
      publisher: organization(siteUrl),
      isPartOf: {
        '@type': 'CollectionPage',
        '@id': `${absoluteUrl(GUIDES_ROUTE, siteUrl)}#webpage`,
        name: 'Guides',
      },
      about: guide.topics.map((topic) => ({ '@type': 'Thing', name: topic })),
      mentions: guide.nativeConnectors.map((connector) => ({
        '@type': 'SoftwareApplication',
        name: connector,
      })),
    });
  }

  return data;
}

function organization(siteUrl: string) {
  return {
    '@type': 'Organization',
    '@id': `${siteUrl}/#organization`,
    name: SITE_NAME,
    url: siteUrl,
  };
}

function absoluteUrl(path: string, siteUrl: string): string {
  return new URL(path, `${siteUrl}/`).toString();
}
