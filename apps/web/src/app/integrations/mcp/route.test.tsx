import { expect } from '@timeline/test-support';
import { it } from 'bun:test';

import RetiredMcpGuide from '@/app/integrations/mcp/page';

it('redirects the retired tool guide to current integrations', () => {
  expect(RetiredMcpGuide).toThrow('NEXT_REDIRECT');
});
