import { MARKDOWN_TWIN_HTML_PATHS } from '@/lib/public-site/markdown-twin-paths';

export function markdownAlternateForPath(pathname: string): `/${string}.md` | null {
  return MARKDOWN_TWIN_HTML_PATHS.has(pathname) ? (`${pathname}.md` as `/${string}.md`) : null;
}
