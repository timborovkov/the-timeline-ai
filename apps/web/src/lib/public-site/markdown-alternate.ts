import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import { documentHasMarkdownTwin, markdownTwinPath } from '@/lib/public-site/markdown';
import type { PublicCanonicalPath } from '@/lib/public-site/types';

export function markdownAlternateForPath(pathname: string): `/${string}.md` | null {
  if (!pathname.startsWith('/') || pathname.includes('?') || pathname.includes('#')) return null;
  const document = PUBLIC_DOCUMENT_REGISTRY.get(pathname as PublicCanonicalPath);
  if (!document || !documentHasMarkdownTwin(document)) return null;
  return markdownTwinPath(document.canonicalPath);
}
