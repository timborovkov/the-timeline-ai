import type { Metadata } from 'next';

import { publicMetadata } from '@/lib/public-metadata';
import { documentHasMarkdownTwin, markdownTwinPath } from '@/lib/public-site/markdown';
import type { PublicDocument } from '@/lib/public-site/types';
import { socialCardForDocument } from '@/lib/public-social-cards';

export function metadataForPublicDocument(document: PublicDocument): Metadata {
  const markdownPath = documentHasMarkdownTwin(document)
    ? markdownTwinPath(document.canonicalPath)
    : null;
  return publicMetadata({
    title: document.title,
    description: document.description,
    path: document.canonicalPath,
    markdownAlternate: markdownPath ?? undefined,
    socialCard: socialCardForDocument(document),
    ...(document.indexability === 'noindex'
      ? { robots: { index: false, follow: document.capability.kind !== 'planned' } }
      : {}),
  });
}
