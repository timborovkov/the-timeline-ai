import { expect } from '@timeline/test-support';
import { afterEach, describe, it } from 'bun:test';

import robots from '@/app/robots';
const ENV_BACKUP = { ...process.env };

afterEach(() => {
  process.env = { ...ENV_BACKUP };
});

describe('robots', () => {
  it('allows public content while protecting APIs, authenticated routes, and token routes', () => {
    process.env.AUTH_URL = 'https://thetimeline.cc/';

    const config = robots();
    const rules = Array.isArray(config.rules) ? config.rules : [config.rules];

    expect(config.sitemap).toBe('https://thetimeline.cc/sitemap.xml');
    const agents = rules.flatMap((rule) => rule.userAgent);
    expect(new Set(agents).size).toBe(agents.length);

    function ruleFor(agent: string) {
      return rules.find((rule) => [rule.userAgent].flat().includes(agent));
    }

    const privatePaths = [
      '/api/',
      '/app$',
      '/app/',
      '/guest/',
      '/accept-invite/',
      '/verify-email/',
      '/md/',
    ];
    const search = ruleFor('Googlebot');
    const retrieval = ruleFor('ChatGPT-User');
    const publicAi = ruleFor('GPTBot');
    const blocked = ruleFor('Bytespider');
    expect(search).not.toBe(retrieval);
    expect(publicAi).not.toBe(search);
    expect(publicAi).not.toBe(blocked);
    for (const agent of ['*', 'Googlebot', 'OAI-SearchBot', 'Claude-SearchBot', 'PerplexityBot']) {
      expect(ruleFor(agent)).toMatchObject({ allow: '/', disallow: privatePaths });
    }
    for (const agent of ['ChatGPT-User', 'Claude-User', 'Perplexity-User']) {
      expect(ruleFor(agent)).toBe(retrieval);
      expect(ruleFor(agent)).toMatchObject({ allow: '/', disallow: privatePaths });
    }
    for (const agent of [
      'GPTBot',
      'ClaudeBot',
      'Claude-Web',
      'Google-Extended',
      'Applebot-Extended',
      'CCBot',
    ]) {
      expect(ruleFor(agent)).toMatchObject({ allow: '/', disallow: privatePaths });
    }
    for (const agent of ['anthropic-ai', 'Bytespider']) {
      expect(ruleFor(agent)).toBe(blocked);
      expect(ruleFor(agent)?.disallow).toBe('/');
      expect(ruleFor(agent)?.allow).toBeUndefined();
    }
  });
});
