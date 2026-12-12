import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { isPlatformAdminEmail } from '#src/platform-admin/identity.js';

describe('platform admin allowlist', () => {
  it('matches emails and ignores team role', () => {
    expect(isPlatformAdminEmail(' Taylor@Example.com ', 'a@x.com, taylor@example.com')).toBe(true);
    expect(isPlatformAdminEmail('owner@timeline.dev', 'taylor@example.com')).toBe(false);
    expect(isPlatformAdminEmail('taylor@example.com', '')).toBe(false);
    expect(isPlatformAdminEmail('  ', ' , ')).toBe(false);
  });
});
