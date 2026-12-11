import { readFileSync } from 'node:fs';

import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';
const rootLayout = readFileSync(new URL('./layout.tsx', import.meta.url), 'utf8');

describe('root layout analytics boundary', () => {
  it('keeps the global script allowlist limited to the reviewed inline preference bootstrap', () => {
    expect(rootLayout.match(/<Script\b/g)).toHaveLength(1);
    expect(rootLayout).toContain('<Script id="sidebar-preference"');
    expect(rootLayout).not.toMatch(/<Script\b[^>]*\bsrc=/);
    expect(rootLayout).not.toContain('convex.site/api/a/');
  });
});
