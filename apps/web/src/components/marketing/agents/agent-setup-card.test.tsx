import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import { AgentSetupCard } from '@/components/marketing/agents/agent-setup-card';

describe('AgentSetupCard', () => {
  it('keeps the visible Copy label and specific accessible name in each card variant', () => {
    for (const variant of ['standard', 'compact', 'hero'] as const) {
      const html = renderToStaticMarkup(<AgentSetupCard variant={variant} />);
      const button = /<button\b[^>]*aria-label="Copy setup command"[^>]*>.*?<\/button>/.exec(
        html,
      )?.[0];
      expect(button).toContain('<span>Copy</span>');
    }
  });
});
