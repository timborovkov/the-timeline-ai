import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { AGENT_PROMPT_VERSION, buildSystemPrompt } from '#src/agent/system-prompt.js';
describe('buildSystemPrompt', () => {
  it('keeps first-person statements in retrieved messages attached to their sender', () => {
    const prompt = buildSystemPrompt({
      teamName: 'CedarAI',
      userName: 'Taylor',
      currentDate: new Date('2026-07-24T12:00:00.000Z'),
      presentation: 'external_chat',
    });

    expect(AGENT_PROMPT_VERSION).toBe('agent-v24-2026-12');
    expect(prompt).toContain("the event's sender is the speaker");
    expect(prompt).toContain('For a forwarded email, the original forwarded sender is the speaker');
    expect(prompt).toContain('A mention/tag identifies an addressee, not the speaker.');
    expect(prompt).toContain(
      "Never transfer a sender's commitment, travel, availability, opinion, or status to another participant.",
    );
    expect(prompt).toContain(
      'If they are correcting an unresolved approval proposal, call list_pending_approvals',
    );
    expect(prompt).toContain('then call revise_suggestion with their feedback');
    expect(prompt).toContain(
      'If they are correcting an accepted/current object, calendar event, or board item',
    );
    expect(prompt).toContain('PRESENTATION FOR EXTERNAL CHAT');
    expect(prompt).toContain('about 120 words');
  });

  it('gives web chat concise source-linked presentation instructions', () => {
    const prompt = buildSystemPrompt({
      teamName: 'CedarAI',
      userName: 'Taylor',
      currentDate: new Date('2026-08-07T12:00:00.000Z'),
      presentation: 'web_rich',
    });

    expect(prompt).toContain('PRESENTATION FOR WEB CHAT');
    expect(prompt).toContain('Be concise by default');
    expect(prompt).not.toContain('about 120 words');
  });

  it('keeps request-specific facts after a prefix shared by every request on a surface', () => {
    const [first, second] = [
      { teamName: 'Northwind', userName: 'Taylor', day: '2026-08-07' },
      { teamName: 'Bluefin', userName: 'Robin', day: '2026-09-01' },
    ].map(({ teamName, userName, day }) =>
      buildSystemPrompt({
        teamName,
        userName,
        currentDate: new Date(`${day}T12:00:00.000Z`),
        presentation: 'web_rich',
      }),
    );
    const [firstPrefix, firstSession] = first?.split('\nSESSION:\n') ?? [];
    const [secondPrefix, secondSession] = second?.split('\nSESSION:\n') ?? [];

    expect(firstPrefix).toBe(secondPrefix);
    expect(firstPrefix).not.toContain('Northwind');
    expect(firstSession).toBe(
      'The team is Northwind. The current user is Taylor. Today is 2026-08-07.',
    );
    expect(secondSession).toBe(
      'The team is Bluefin. The current user is Robin. Today is 2026-09-01.',
    );
  });
});
