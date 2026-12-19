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
const { default: ConnectionsIndexPage } = await import('@/app/app/connections/page');
const { default: PersonalConnectionsPage } = await import('@/app/app/me/connections/page');
const { default: LegacySourcesRedirect } = await import('@/app/app/sources/page');
const { default: TelegramSettingsPage } = await import('@/app/app/team/telegram/page');

describe('Connections route redirects', () => {
  it('sends /app/connections to Sources while preserving query parameters', async () => {
    await ConnectionsIndexPage({
      searchParams: Promise.resolve({ error: 'oauth_denied' }),
    });
    expect(redirect).toHaveBeenCalledWith('/app/connections/sources?error=oauth_denied');
  });

  it.each([
    [{}, '/app/connections/sources'],
    [
      { connected: 'github', providerConnectionId: 'legacy-id' },
      '/app/connections/sources?connected=github#github-accounts',
    ],
    [{ error: 'oauth_denied' }, '/app/connections/sources?error=oauth_denied'],
    [{ mcpRevoked: '1' }, '/app/connect-agent?mcpRevoked=1#connected-agents'],
    [{ mcpError: 'not_found' }, '/app/connect-agent?mcpError=not_found#connected-agents'],
  ] as const)('preserves the old provider destination for %j', async (params, destination) => {
    // Next redirect terminates the route on the first call.
    vi.mocked(redirect).mockImplementationOnce(() => {
      throw new Error('redirect');
    });
    await expect(
      PersonalConnectionsPage({ searchParams: Promise.resolve(params) }),
    ).rejects.toThrow('redirect');
    expect(redirect).toHaveBeenLastCalledWith(destination);
  });

  it('maps legacy /app/sources tab query parameters onto the matching tab route', async () => {
    await LegacySourcesRedirect({
      searchParams: Promise.resolve({ tab: 'developer', connected: 'hook-1' }),
    });
    expect(redirect).toHaveBeenCalledWith('/app/connections/developer?connected=hook-1');
  });

  it('opens the Telegram sheet from the legacy Telegram settings route', () => {
    TelegramSettingsPage();
    expect(redirect).toHaveBeenCalledWith('/app/connections/sources#telegram');
  });
});
