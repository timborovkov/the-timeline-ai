import type { MetadataRoute } from 'next';

import { getSiteUrl } from '@/lib/site-url';

export const dynamic = 'force-dynamic';

const DISALLOWED_PATHS = [
  '/api/',
  '/app$',
  '/app/',
  '/guest/',
  '/accept-invite/',
  '/verify-email/',
  '/md/',
];

const SEARCH_BOTS = [
  'Googlebot',
  'Bingbot',
  'DuckDuckBot',
  'Applebot',
  'YandexBot',
  'PerplexityBot',
  'OAI-SearchBot',
  'Claude-SearchBot',
];

const USER_RETRIEVAL_BOTS = ['Perplexity-User', 'ChatGPT-User', 'Claude-User'];

const PUBLIC_AI_CRAWLERS = [
  'GPTBot',
  'ClaudeBot',
  'Claude-Web',
  'Google-Extended',
  'Applebot-Extended',
  'CCBot',
];

const BLOCKED_TRAINING_AND_BULK_BOTS = ['anthropic-ai', 'Bytespider'];

export default function robots(): MetadataRoute.Robots {
  const siteUrl = getSiteUrl();
  return {
    rules: [
      { userAgent: '*', allow: '/', disallow: DISALLOWED_PATHS },
      { userAgent: SEARCH_BOTS, allow: '/', disallow: DISALLOWED_PATHS },
      { userAgent: USER_RETRIEVAL_BOTS, allow: '/', disallow: DISALLOWED_PATHS },
      { userAgent: PUBLIC_AI_CRAWLERS, allow: '/', disallow: DISALLOWED_PATHS },
      { userAgent: BLOCKED_TRAINING_AND_BULK_BOTS, disallow: '/' },
    ],
    sitemap: `${siteUrl}/sitemap.xml`,
    host: siteUrl,
  };
}
