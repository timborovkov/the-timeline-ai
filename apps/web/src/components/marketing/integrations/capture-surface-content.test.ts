import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { CAPTURE_SURFACES } from '@/components/marketing/integrations/capture-surface-content';
describe('capture surface content', () => {
  it('states the important provider and evidence boundaries', () => {
    const content = JSON.stringify(CAPTURE_SURFACES);

    expect(content).toContain('does not silently become team evidence');
    expect(content).toContain('separate from the Slack history connector');
    expect(content).toContain('Forward, CC, or BCC');
    expect(content).toContain('Google Meet, Microsoft Teams, and Zoom');
    expect(content).toContain('not a copy of the raw meeting audio');
    expect(content).toContain('cannot update or control records in the sending tool');
    expect(content).toContain('Direct file or binary upload uses a separate route');
    expect(content).toContain('Accepted messages from unknown senders');
    expect(content).toContain('sender whitelist is enabled');
    expect(content).toContain('participants will be informed');
    expect(content).toContain('Team admins can disable this gate');
    expect(content).not.toContain('only after explicit consent');
  });
});
