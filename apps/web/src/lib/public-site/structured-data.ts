import { PUBLIC_SITE_NAME } from '@/lib/product-positioning';
import { canonicalPublicUrl } from '@/lib/public-site/registry';
import type { PublicDocument, PublicStructuredDataInput } from '@/lib/public-site/types';

type JsonLdNode = Record<string, unknown>;

export interface PublicStructuredDataGraph {
  '@context': 'https://schema.org';
  '@graph': JsonLdNode[];
}

export function buildPublicStructuredData(
  document: PublicDocument,
  siteUrl: string,
): PublicStructuredDataGraph {
  const canonicalUrl = canonicalPublicUrl(siteUrl, document.canonicalPath);
  return {
    '@context': 'https://schema.org',
    '@graph': document.structuredData.map((input) =>
      structuredDataNode(input, document, siteUrl, canonicalUrl),
    ),
  };
}

export function organizationNode(siteUrl: string) {
  return {
    '@type': 'Organization',
    '@id': `${siteUrl}/#organization`,
    name: PUBLIC_SITE_NAME,
    url: siteUrl,
  };
}

export function stringifyJsonLdForHtml(value: unknown): string {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (character) => {
    switch (character) {
      case '<':
        return '\\u003c';
      case '>':
        return '\\u003e';
      case '&':
        return '\\u0026';
      case '\u2028':
        return '\\u2028';
      case '\u2029':
        return '\\u2029';
      default:
        return character;
    }
  });
}

function structuredDataNode(
  input: PublicStructuredDataInput,
  document: PublicDocument,
  siteUrl: string,
  canonicalUrl: string,
): JsonLdNode {
  switch (input.type) {
    case 'web-page':
    case 'collection-page':
      return pageNode(
        input.type === 'web-page' ? 'WebPage' : 'CollectionPage',
        document,
        canonicalUrl,
      );
    case 'tech-article':
      return {
        ...pageNode('TechArticle', document, canonicalUrl),
        ...(input.published ? { datePublished: input.published } : {}),
        ...(input.authorName ? { author: { '@type': 'Person', name: input.authorName } } : {}),
      };
    case 'breadcrumbs':
      return {
        '@type': 'BreadcrumbList',
        itemListElement: input.items.map((item, index) => ({
          '@type': 'ListItem',
          position: index + 1,
          name: item.name,
          item: canonicalPublicUrl(siteUrl, item.path),
        })),
      };
    case 'faq':
      return {
        '@type': 'FAQPage',
        mainEntity: input.entries.map((entry) => ({
          '@type': 'Question',
          name: entry.question,
          acceptedAnswer: { '@type': 'Answer', text: entry.answer },
        })),
      };
    case 'software-application':
      return {
        '@type': 'SoftwareApplication',
        name: input.name,
        description: document.description,
        url: canonicalUrl,
        applicationCategory: input.applicationCategory,
        operatingSystem: input.operatingSystem,
        ...(input.features ? { featureList: input.features } : {}),
        ...(input.offers ? { offers: softwareOffersNode(input.offers) } : {}),
      };
  }
}

function softwareOffersNode(
  offers: readonly { name: string; price: string; priceCurrency: 'USD'; unitText?: string }[],
): JsonLdNode {
  const offerNodes = offers.map((offer) => ({
    '@type': 'Offer',
    name: offer.name,
    price: offer.price,
    priceCurrency: offer.priceCurrency,
    ...(offer.unitText
      ? {
          priceSpecification: {
            '@type': 'UnitPriceSpecification',
            price: offer.price,
            priceCurrency: offer.priceCurrency,
            unitText: offer.unitText,
          },
        }
      : {}),
  }));
  if (offerNodes.length === 1) return offerNodes[0] ?? {};
  const prices = offers
    .map((offer) => Number(offer.price))
    .filter((price) => Number.isFinite(price));
  return {
    '@type': 'AggregateOffer',
    priceCurrency: 'USD',
    ...(prices.length > 0
      ? { lowPrice: String(Math.min(...prices)), highPrice: String(Math.max(...prices)) }
      : {}),
    offerCount: offers.length,
    offers: offerNodes,
  };
}

function pageNode(
  type: 'WebPage' | 'CollectionPage' | 'TechArticle',
  document: PublicDocument,
  canonicalUrl: string,
): JsonLdNode {
  return {
    '@type': type,
    '@id': `${canonicalUrl}#webpage`,
    url: canonicalUrl,
    name: document.title,
    description: document.description,
    dateModified: document.dates.modified,
    lastReviewed: document.dates.reviewed,
  };
}
