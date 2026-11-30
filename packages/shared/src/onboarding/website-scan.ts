import { allowsMissingFirecrawlApiKey, getEnv } from '#src/env.js';
import { validatePublicUrl } from '#src/http/public-url.js';
import {
  crawlPublicWebsiteWithFirecrawl,
  type FirecrawlFetch,
  type FirecrawlPartialFailureReason,
} from '#src/onboarding/firecrawl-website-scan.js';
import {
  parsePublicWebsiteUrl,
  type FirstRunScanFailureReason,
} from '#src/onboarding/first-run.js';

export interface WebsiteScanPage {
  url: string;
  title: string;
  text: string;
}
export type WebsiteScanResult =
  | {
      ok: true;
      host: string;
      pages: WebsiteScanPage[];
      providerCredits?: number;
      partialFailureReason?: FirecrawlPartialFailureReason;
    }
  | { ok: false; reason: FirstRunScanFailureReason; providerCredits?: number };
export interface WebsiteScanDeps {
  webhook?: { url: string; events: string[] };
  crawlId?: string;
  onCrawlStarted?: (crawlId: string) => Promise<void>;
  now?: () => number;
  firecrawlApiKey?: string;
  firecrawlFetch?: FirecrawlFetch;
  sleep?: (ms: number) => Promise<void>;
}

function canonicalizePublicHref(raw: string): URL | null {
  const parsed = parsePublicWebsiteUrl(raw);
  if ('error' in parsed) return null;
  const url = new URL(parsed.href);
  if (validatePublicUrl(url.toString())) return null;
  url.hash = '';
  return url;
}

export function renderWebsitePageContent(page: WebsiteScanPage): string {
  return [page.title, page.url, '', page.text].filter((part) => part.length > 0).join('\n');
}

export async function scanPublicWebsite(
  startUrl: string,
  deps: WebsiteScanDeps = {},
): Promise<WebsiteScanResult> {
  const origin = canonicalizePublicHref(startUrl);
  if (!origin) return { ok: false, reason: 'unreachable' };
  const env = getEnv();
  const apiKey = deps.firecrawlApiKey?.trim() ?? '';
  if (
    !apiKey &&
    !allowsMissingFirecrawlApiKey({
      NODE_ENV: env.NODE_ENV,
      FIRECRAWL_API_ORIGIN: env.FIRECRAWL_API_ORIGIN,
    })
  ) {
    throw new Error('FIRECRAWL_API_KEY is required for website scanning.');
  }

  const firecrawl = await crawlPublicWebsiteWithFirecrawl(origin, {
    apiKey,
    ...(deps.webhook ? { webhook: deps.webhook } : {}),
    ...(deps.crawlId ? { crawlId: deps.crawlId } : {}),
    ...(deps.onCrawlStarted ? { onCrawlStarted: deps.onCrawlStarted } : {}),
    ...(deps.firecrawlFetch ? { fetchImpl: deps.firecrawlFetch } : {}),
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.sleep ? { sleep: deps.sleep } : {}),
  });
  if (firecrawl.kind === 'pages') {
    return {
      ok: true,
      host: origin.hostname,
      pages: firecrawl.pages,
      ...(firecrawl.partialFailureReason
        ? { partialFailureReason: firecrawl.partialFailureReason }
        : {}),
      ...(firecrawl.providerCredits === undefined
        ? {}
        : { providerCredits: firecrawl.providerCredits }),
    };
  }
  if (firecrawl.kind === 'failure') {
    return {
      ok: false,
      reason: firecrawl.reason,
      ...(firecrawl.providerCredits === undefined
        ? {}
        : { providerCredits: firecrawl.providerCredits }),
    };
  }
  if (firecrawl.kind === 'pending') throw new WebsiteCrawlPending();
  const error = new Error('Firecrawl is temporarily unavailable. Please retry the website scan.');
  if (firecrawl.retryAfterMs) Object.assign(error, { retryAfterMs: firecrawl.retryAfterMs });
  if (firecrawl.providerRejected) Object.assign(error, { providerRejected: true });
  throw error;
}

export class WebsiteCrawlPending extends Error {
  constructor() {
    super('Website crawl is waiting for provider completion');
  }
}
