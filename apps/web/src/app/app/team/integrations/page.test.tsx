import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { describe, it } from 'bun:test';

await vi.mock(
  import.meta.resolve('next/navigation'),
  async () => ({
    ...(await import('next/navigation')),
    redirect: vi.fn(),
  }),
  () => import('next/navigation'),
);

const { redirect } = await import('next/navigation');
const { default: IntegrationsRedirect } = await import('@/app/app/team/integrations/page');

describe('IntegrationsRedirect', () => {
  it('forwards query parameters onto Connections', async () => {
    await IntegrationsRedirect({
      searchParams: Promise.resolve({ error: 'oauth_denied', connected: 'server-1' }),
    });
    expect(redirect).toHaveBeenCalledWith(
      '/app/connections/sources?error=oauth_denied&connected=server-1',
    );
  });
});
