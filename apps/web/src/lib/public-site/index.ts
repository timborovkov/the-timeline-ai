export { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
export { metadataForPublicDocument } from '@/lib/public-site/metadata';
export { markdownAlternateForPath } from '@/lib/public-site/markdown-alternate';
export {
  documentHasMarkdownTwin,
  htmlMarkdownAlternatePath,
  htmlPathFromMarkdownPath,
  markdownTwinPath,
  PUBLIC_MARKDOWN_HEADERS,
  publicDiscoveryRewritePath,
  publicDocumentMarkdownUrl,
  renderPublicDocumentMarkdown,
  renderPublicLlmsSections,
} from '@/lib/public-site/markdown';
export {
  canonicalPublicUrl,
  createPublicDocumentRegistry,
  definePublicDocuments,
  resolvePublicLlmsResourceHref,
} from '@/lib/public-site/registry';
export { buildPublicSitemap } from '@/lib/public-site/sitemap';
export {
  buildPublicStructuredData,
  stringifyJsonLdForHtml,
} from '@/lib/public-site/structured-data';
export {
  NATIVE_INGESTION_PROVIDERS,
  PUBLIC_DOCUMENT_KINDS,
  PUBLIC_LLM_SECTIONS,
} from '@/lib/public-site/types';

export type {
  NativeIngestionProvider,
  PublicCanonicalPath,
  PublicCapabilityState,
  PublicDocument,
  PublicDocumentDates,
  PublicDocumentKind,
  PublicDocumentRegistry,
  PublicDocumentSource,
  PublicIndexability,
  PublicIsoDate,
  PublicLlmsContent,
  PublicLlmsContentSection,
  PublicLlmsSection,
  PublicSitemapSettings,
  PublicStructuredDataInput,
} from '@/lib/public-site/types';
