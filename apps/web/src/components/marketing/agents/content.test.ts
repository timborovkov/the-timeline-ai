import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { AGENTS_HUB } from '@/components/marketing/agents/content';
import { AGENT_SETUP_CARD, TIMELINE_AGENT_SETUP_COMMAND } from '@/components/marketing/copy';

describe('agents marketing copy', () => {
  it('keeps the confirmed setup-card title and body', () => {
    expect(AGENT_SETUP_CARD.kicker).toBe('For agents');
    expect(AGENT_SETUP_CARD.title).toBe('Stop making every agent reconstruct the work.');
    expect(AGENT_SETUP_CARD.body).toBe(
      'Connect your agent to the decisions, progress and history your team has captured. With capture permission, it can leave an attributed handoff when asked.',
    );
    expect(TIMELINE_AGENT_SETUP_COMMAND).toBe(
      'Set up The Timeline - https://thetimeline.cc/llms.txt',
    );
  });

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

  it('keeps an agent’s check separate from customer confirmation', () => {
    expect(AGENTS_HUB.example.label).toBe('Example');
    expect(AGENTS_HUB.example.title).toContain('An agent');
    expect(AGENTS_HUB.example.boundary).toContain('still needs its own evidence');
    expect(AGENT_SETUP_CARD.title).not.toContain('Grok');
    expect(AGENT_SETUP_CARD.body).not.toContain('Grok');
    expect(AGENTS_HUB.title).not.toContain('Grok');
    expect(AGENTS_HUB.summary).not.toContain('Grok');
  });
});
