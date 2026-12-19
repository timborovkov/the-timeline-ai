import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { visibleConnectionAttentionStats } from '@/app/app/connections/connection-attention';

describe('visibleConnectionAttentionStats', () => {
  it('counts only attention attached to visible integrations', () => {
    const row = {
      attention: [
        { id: 'attention-1', category: 'needs_reconnect' },
        { id: 'attention-2', category: 'webhook_degraded' },
      ],
    };

    expect(visibleConnectionAttentionStats([row, row])).toEqual({
      blockingAttentionCount: 1,
      webhookDegradedCount: 1,
    });
    expect(visibleConnectionAttentionStats([{ attention: [] }])).toEqual({
      blockingAttentionCount: 0,
      webhookDegradedCount: 0,
    });
  });
});
