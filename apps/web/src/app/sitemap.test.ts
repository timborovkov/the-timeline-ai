import { expect } from '@timeline/test-support';
import { afterEach, describe, it } from 'bun:test';

import sitemap from '@/app/sitemap';
import { HELP_PAGES } from '@/lib/help-content';
import { PRIVACY_VERSION, TERMS_VERSION } from '@/lib/legal-versions';
import { createPublicDocumentRegistry, definePublicDocuments } from '@/lib/public-site/registry';
import { buildPublicSitemap } from '@/lib/public-site/sitemap';
const ENV_BACKUP = { ...process.env };

afterEach(() => {
  process.env = { ...ENV_BACKUP };
});

describe('sitemap', () => {
  it('lists every public marketing and help page with absolute URLs', () => {
    process.env.AUTH_URL = 'https://thetimeline.cc';
    delete process.env.VERCEL_URL;
    delete process.env.NEXTAUTH_URL;

    const urls = sitemap().map((entry) => entry.url);

    expect(urls).toEqual(
      expect.arrayContaining([
        'https://thetimeline.cc/',
        'https://thetimeline.cc/help',
        'https://thetimeline.cc/help/support',
        'https://thetimeline.cc/contact/enterprise',
        'https://thetimeline.cc/trust',
        'https://thetimeline.cc/terms',
        'https://thetimeline.cc/privacy',
        'https://thetimeline.cc/cookies',
        ...HELP_PAGES.map((page) => `https://thetimeline.cc/help/${page.slug}`),
        'https://thetimeline.cc/use-cases',
        'https://thetimeline.cc/use-cases/team-daily-log',
        'https://thetimeline.cc/use-cases/founders',
        'https://thetimeline.cc/faq',
        'https://thetimeline.cc/use-cases/customer-context',
        'https://thetimeline.cc/product-tour',
        'https://thetimeline.cc/integrations/telegram',
      ]),
    );
  });

  it('excludes consolidated pages from search discovery', () => {
    const paths = sitemap().map((entry) => new URL(entry.url).pathname);
    for (const path of [
      '/features',
      '/use-cases/work-history',
      '/solutions/client-project-handoffs',
    ]) {
      expect(paths).not.toContain(path);
    }
  });

  it('uses reviewed source dates instead of request time', () => {
    process.env.AUTH_URL = 'https://thetimeline.cc';

    const first = sitemap();
    const second = sitemap();
    const byUrl = new Map(first.map((entry) => [entry.url, entry.lastModified]));

    expect(second).toEqual(first);
    expect(byUrl.get('https://thetimeline.cc/')).toBe('2026-11-24');
    expect(byUrl.get('https://thetimeline.cc/integrations')).toBe('2026-11-30');
    expect(byUrl.get('https://thetimeline.cc/use-cases')).toBe('2026-11-30');
    expect(byUrl.get('https://thetimeline.cc/use-cases/team-daily-log')).toBe('2026-11-30');
    expect(byUrl.get('https://thetimeline.cc/faq')).toBe('2026-11-29');
    expect(byUrl.get('https://thetimeline.cc/help/agents')).toBe('2026-11-29');
    expect(byUrl.get('https://thetimeline.cc/product-tour')).toBe('2026-11-29');
    expect(byUrl.get('https://thetimeline.cc/help')).toBe('2026-11-12');
    expect(byUrl.get('https://thetimeline.cc/trust')).toBe('2026-11-19');
    expect(byUrl.get('https://thetimeline.cc/terms')).toBe(TERMS_VERSION.slice(0, 10));
    expect(byUrl.get('https://thetimeline.cc/privacy')).toBe(PRIVACY_VERSION.slice(0, 10));
    expect(byUrl.get('https://thetimeline.cc/cookies')).toBe('2026-11-24');
    expect(first.every((entry) => typeof entry.lastModified === 'string')).toBe(true);
    for (const path of ['/terms', '/privacy']) {
      expect(byUrl.get(`https://thetimeline.cc${path}`)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it('returns serializer-safe canonical URLs for contributed routes', () => {
    const registry = createPublicDocumentRegistry(
      definePublicDocuments('sitemap-escaping', [
        {
          canonicalPath: '/guides/r&d/(notes)',
          kind: 'guide',
          title: 'R&D notes',
          description: 'Research and development notes.',
          indexability: 'index',
          dates: { modified: '2026-08-12', reviewed: '2026-08-12' },
          capability: { kind: 'current-product' },
          sitemap: { changeFrequency: 'monthly', priority: 0.5 },
          structuredData: [],
          llms: false,
          socialCard: false,
        },
      ]),
    );

    expect(buildPublicSitemap(registry, 'https://thetimeline.cc')).toEqual([
      {
        url: 'https://thetimeline.cc/guides/r%26d/%28notes%29',
        lastModified: '2026-08-12',
        changeFrequency: 'monthly',
        priority: 0.5,
      },
    ]);
  });
});
