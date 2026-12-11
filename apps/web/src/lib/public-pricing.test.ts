import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { FREE_PLAN_SHORT_CLAIM, PUBLIC_PRICING } from '@/lib/public-pricing';

describe('public pricing claims', () => {
  it('formats today’s billing catalog as the published copy', () => {
    expect(PUBLIC_PRICING).toEqual({
      freeMembers: 3,
      freeMembersWord: 'three',
      freePrice: '$0',
      teamSeatPrice: '$10',
      freeIncludedUsage: '$4',
      teamIncludedUsagePerSeat: '$12',
      aiCostMultiplierWord: 'four times',
      meetingBotPerMinute: '$0.03',
      meetingBotPerMinuteWords: 'three cents',
      sampleCaptureMinutes: 30,
      sampleCaptureCost: '$0.90',
    });
    expect(FREE_PLAN_SHORT_CLAIM).toBe('Free for up to 3 members');
  });
});
