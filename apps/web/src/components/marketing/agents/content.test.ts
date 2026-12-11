import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { AGENTS_HUB } from '@/components/marketing/agents/content';
import { AGENT_SETUP_CARD } from '@/components/marketing/copy';

describe('agents marketing copy', () => {
  it('teaches both write and read paths without inventing product', () => {
    const copy = JSON.stringify({ card: AGENT_SETUP_CARD, hub: AGENTS_HUB });

    expect(copy).toContain('attributed evidence');
    expect(copy).toContain('does not directly change a task, project or decision');
    expect(copy).not.toContain('tli_');
    expect(copy).not.toContain('one-time URL');
    expect(copy).not.toContain('agent:ask');
    expect(copy).not.toMatch(/WhatsApp|Slack Connect|Teams chat/iu);
    expect(copy).not.toMatch(/\bweekly\b/iu);
    expect(copy).not.toMatch(/structured memory/iu);
    expect(copy).not.toContain('Garry Tan');
    expect(AGENTS_HUB.setupPrerequisite.body).toContain('name your team on Welcome');
    expect(AGENTS_HUB.setupPrerequisite.body).toContain('choose your team');
  });
});
