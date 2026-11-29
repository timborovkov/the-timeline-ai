import type { PublicCanonicalPath } from '@/lib/public-site/types';

const PUBLIC_MARKDOWN_REWRITE_PREFIX = '/md';

const AGENT_MARKDOWN_PATHS = new Set([
  '/agents/setup.md',
  '/agents/SKILL.md',
  '/agents/provisioning.md',
]);

const HTML_PATHS_WITHOUT_MARKDOWN_TWINS = new Set([
  '/',
  '/docs',
  '/security',
  '/record',
  '/help/contact',
]);

function isDedicatedAgentMarkdownPath(pathname: string): boolean {
  return AGENT_MARKDOWN_PATHS.has(pathname);
}

export function markdownTwinPath(canonicalPath: PublicCanonicalPath): `/${string}.md` | null {
  if (HTML_PATHS_WITHOUT_MARKDOWN_TWINS.has(canonicalPath)) return null;
  if (
    canonicalPath.endsWith('.md') ||
    canonicalPath.endsWith('.txt') ||
    canonicalPath.endsWith('.xml')
  ) {
    return null;
  }
  return `${canonicalPath}.md`;
}

export function htmlPathFromMarkdownPath(pathname: string): PublicCanonicalPath | null {
  if (!pathname.startsWith('/') || !pathname.endsWith('.md') || pathname.endsWith('/.md')) {
    return null;
  }
  if (pathname.includes('?') || pathname.includes('#') || pathname.includes('//')) return null;
  const htmlPath = pathname.slice(0, -3);
  return htmlPath === '' ? '/' : (htmlPath as PublicCanonicalPath);
}

export function publicDiscoveryRewritePath(pathname: string): string | null {
  if (pathname === '/.well-known/llms.txt') return '/llms.txt';
  if (!pathname.endsWith('.md') || isDedicatedAgentMarkdownPath(pathname)) return null;
  const htmlPath = htmlPathFromMarkdownPath(pathname);
  if (!htmlPath || htmlPath === '/') return null;
  return `${PUBLIC_MARKDOWN_REWRITE_PREFIX}${htmlPath}`;
}

export function htmlMarkdownAlternatePath(pathname: string): `/${string}.md` | null {
  if (HTML_PATHS_WITHOUT_MARKDOWN_TWINS.has(pathname) || pathname.endsWith('.md')) return null;
  if (!pathname.startsWith('/') || pathname.startsWith('/api/') || pathname.startsWith('/app/')) {
    return null;
  }
  if (pathname.startsWith('/md/') || pathname === '/md') return null;
  return `${pathname}.md` as `/${string}.md`;
}
