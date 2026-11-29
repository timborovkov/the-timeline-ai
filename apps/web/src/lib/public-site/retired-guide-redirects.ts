export const RETIRED_GUIDE_REDIRECTS = [
  { source: '/guides/decision-log-template', destination: '/guides' },
  { source: '/guides/decision-log-template.md', destination: '/guides' },
] as const;

const RETIRED_GUIDE_PATHS = new Set<string>([
  '/guides/decision-log-template',
  '/guides/decision-log-template.md',
  '/md/guides/decision-log-template',
]);

export function retiredGuideRedirectLocation(pathname: string): '/guides' | null {
  return RETIRED_GUIDE_PATHS.has(pathname) ? '/guides' : null;
}
