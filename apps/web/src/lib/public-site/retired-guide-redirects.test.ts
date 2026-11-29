import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import {
  RETIRED_GUIDE_REDIRECTS,
  retiredGuideRedirectLocation,
} from '@/lib/public-site/retired-guide-redirects';

describe('retired guide redirects', () => {
  it('sends the decision-log HTML, markdown twin, and /md path to /guides', () => {
    expect(RETIRED_GUIDE_REDIRECTS).toEqual([
      { source: '/guides/decision-log-template', destination: '/guides' },
      { source: '/guides/decision-log-template.md', destination: '/guides' },
    ]);
    expect(retiredGuideRedirectLocation('/guides/decision-log-template')).toBe('/guides');
    expect(retiredGuideRedirectLocation('/guides/decision-log-template.md')).toBe('/guides');
    expect(retiredGuideRedirectLocation('/md/guides/decision-log-template')).toBe('/guides');
    expect(retiredGuideRedirectLocation('/guides/telegram-summary-bot-for-work-groups')).toBeNull();
  });
});
