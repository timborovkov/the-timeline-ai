import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import {
  documentHasMarkdownTwin,
  PUBLIC_MARKDOWN_HEADERS,
  renderPublicDocumentMarkdown,
} from '@/lib/public-site/markdown';
import { RETIRED_PAGES_WITH_MARKDOWN } from '@/lib/public-site/redirects';
import type { PublicCanonicalPath } from '@/lib/public-site/types';
import { getSiteUrl } from '@/lib/site-url';

interface MarkdownTwinContext {
  params: Promise<{ path?: string[] }>;
}

function htmlPathFromSegments(path: string[] | undefined): PublicCanonicalPath | null {
  if (!path || path.length === 0) return '/';
  if (path.some((segment) => segment.length === 0 || segment.includes('.'))) return null;
  return `/${path.join('/')}`;
}

export async function GET(_request: Request, context: MarkdownTwinContext) {
  const { path } = await context.params;
  const htmlPath = htmlPathFromSegments(path);
  const destination = htmlPath ? RETIRED_PAGES_WITH_MARKDOWN[htmlPath] : undefined;
  if (destination) {
    return new Response(null, { status: 308, headers: { location: `${destination}.md` } });
  }
  const document = htmlPath ? PUBLIC_DOCUMENT_REGISTRY.get(htmlPath) : undefined;
  if (!document || !documentHasMarkdownTwin(document)) {
    return new Response('Not Found\n', {
      status: 404,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  }
  return new Response(renderPublicDocumentMarkdown(document, getSiteUrl()), {
    headers: PUBLIC_MARKDOWN_HEADERS,
  });
}
