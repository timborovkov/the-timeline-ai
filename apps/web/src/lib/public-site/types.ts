export const PUBLIC_DOCUMENT_KINDS = [
  'landing',
  'product',
  'solution',
  'connector',
  'guide-index',
  'guide',
  'trust',
  'support',
  'legal',
  'machine',
] as const;

export const NATIVE_INGESTION_PROVIDERS = [
  'slack',
  'github',
  'linear',
  'google-drive',
  'monday',
  'sentry',
  'hubspot',
  'notion',
  'granola',
] as const;

export const PUBLIC_LLM_SECTIONS = [
  'primary',
  'product-guides',
  'use-cases',
  'compare',
  'integrations',
  'how-it-works',
  'companion',
] as const;

export type PublicDocumentKind = (typeof PUBLIC_DOCUMENT_KINDS)[number];
export type NativeIngestionProvider = (typeof NATIVE_INGESTION_PROVIDERS)[number];
export type PublicLlmsSection = (typeof PUBLIC_LLM_SECTIONS)[number];
export type PublicCanonicalPath = '/' | `/${string}`;
export type PublicIsoDate = `${number}-${number}-${number}`;
export type PublicIndexability = 'index' | 'noindex';

export type PublicCapabilityState =
  | { kind: 'current-product' }
  | { kind: 'native-ingestion'; provider: NativeIngestionProvider }
  | { kind: 'planned'; provider?: string }
  | { kind: 'not-applicable' };

export interface PublicDocumentDates {
  modified: PublicIsoDate;
  reviewed: PublicIsoDate;
}

export interface PublicLlmsContentSection {
  title: string;
  body: string;
  items?: readonly string[];
  links?: readonly { label: string; href: string }[];
  codeBlock?: { content: string; language?: string };
}

export interface PublicLlmsContent {
  section: PublicLlmsSection;
  order: number;
  label?: string;
  fullLabel?: string;
  summary: string;
  fullSummary?: string;
  sections?: readonly PublicLlmsContentSection[];
  /** llms.txt lists pricing, trust, support and legal pages apart from the product pages. */
  listing?: 'reference';
  /** llms-full.txt reproduces the whole page under product capabilities. */
  expandInFull?: boolean;
}

export type PublicStructuredDataInput =
  | { type: 'web-page' }
  | { type: 'collection-page' }
  | { type: 'tech-article'; published?: PublicIsoDate; authorName?: string }
  | {
      type: 'breadcrumbs';
      items: readonly { name: string; path: PublicCanonicalPath }[];
    }
  | {
      type: 'faq';
      entries: readonly { question: string; answer: string }[];
    }
  | {
      type: 'software-application';
      name: string;
      applicationCategory: string;
      operatingSystem: string;
      features?: readonly string[];
      offers?: readonly {
        name: string;
        price: string;
        priceCurrency: 'USD';
        unitText?: string;
      }[];
    };

export interface PublicSitemapSettings {
  changeFrequency: 'always' | 'hourly' | 'daily' | 'weekly' | 'monthly' | 'yearly' | 'never';
  priority: number;
}

/**
 * The Open Graph card for an HTML document. Unset fields derive from the
 * document: id from its path, title from its title, alt from label and title.
 */
export interface PublicSocialCardContent {
  label: string;
  id?: string;
  title?: string;
  alt?: string;
  steps?: readonly [string, string, string];
  markers?: readonly [string, string, string];
}

export interface PublicDocument {
  canonicalPath: PublicCanonicalPath;
  kind: PublicDocumentKind;
  title: string;
  description: string;
  indexability: PublicIndexability;
  dates: PublicDocumentDates;
  capability: PublicCapabilityState;
  sitemap: false | PublicSitemapSettings;
  structuredData: readonly PublicStructuredDataInput[];
  llms: false | PublicLlmsContent;
  socialCard: false | PublicSocialCardContent;
}

export interface PublicDocumentSource {
  id: string;
  documents: readonly PublicDocument[];
}

export interface PublicDocumentRegistry {
  all(): readonly PublicDocument[];
  get(canonicalPath: PublicCanonicalPath): PublicDocument | undefined;
  require(canonicalPath: PublicCanonicalPath): PublicDocument;
  forSitemap(): readonly PublicDocument[];
  forLlms(section: PublicLlmsSection): readonly PublicDocument[];
}
