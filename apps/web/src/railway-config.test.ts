import { readFileSync } from 'node:fs';

import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

describe('Railway web config', () => {
  it('supplies the canonical public origin while prerendering the web image', () => {
    const dockerfile = readFileSync(
      new URL('../../../docker/web.Dockerfile', import.meta.url),
      'utf8',
    );
    const authUrlArg = dockerfile.indexOf('ARG AUTH_URL=https://thetimeline.cc');
    const authUrlEnv = dockerfile.indexOf('ENV AUTH_URL=$AUTH_URL');
    const webBuild = dockerfile.indexOf('bun run --filter @timeline/web build');

    expect(authUrlArg).toBeGreaterThan(-1);
    expect(authUrlEnv).toBeGreaterThan(authUrlArg);
    expect(webBuild).toBeGreaterThan(authUrlEnv);
    expect(dockerfile).not.toContain('ARG SUPPORT_EMAIL');
    expect(dockerfile).not.toContain('ARG TURNSTILE_SITE_KEY');
    expect(dockerfile).not.toContain('ARG LEGAL_PUBLICATION_READY');
  });
});
