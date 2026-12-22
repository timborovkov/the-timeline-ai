import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, describe, it } from 'bun:test';
// Test environment: happy-dom

const routerRefresh = vi.hoisted(() => vi.fn());

await vi.mock(
  import.meta.resolve('next/navigation'),
  async () => ({
    ...(await import('next/navigation')),
    useRouter: () => ({ refresh: routerRefresh }),
  }),
  () => import('next/navigation'),
);
await vi.mock(
  import.meta.resolve('@/app/actions/visibility'),
  () => ({
    setIntegrationVisibilityDefaultAction: vi.fn(() => Promise.resolve({ ok: true })),
  }),
  () => import('@/app/actions/visibility'),
);
await vi.mock(
  import.meta.resolve('@/lib/notify'),
  async () => ({
    ...(await import('@/lib/notify')),
    notifyAction: async ({ run }: { run: () => Promise<{ error?: string }> }) => run(),
  }),
  () => import('@/lib/notify'),
);

const { act, cleanup, fireEvent, render, screen, waitFor } = await import('@testing-library/react');
const { default: userEvent } = await import('@testing-library/user-event');
const { ConnectedIntegrations } = await import('@/components/integrations/connected');
const { formatFullTimestamp } = await import('@/lib/display-dates');
const { resolveRegionalFormat } = await import('@/lib/regional-format');

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  cleanup();
});

function connectedRow(
  overrides: Partial<Parameters<typeof ConnectedIntegrations>[0]['connected'][number]> = {},
) {
  return {
    id: 'integration-1',
    provider: 'monday',
    displayName: 'Monday.com — Acme',
    enabled: true,
    lastSyncedAt: null,
    lastError: null,
    syncPause: null,
    healthPause: null,
    attention: [],
    visibilityDefault: 'team' as const,
    visibilityDefaultUserIds: null,
    ...overrides,
  };
}

async function chooseDisconnect() {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Actions for Monday.com — Acme' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Disconnect' }));
}

describe('ConnectedIntegrations', () => {
  it('opens GitHub App installation and retries the existing integration after access is granted', async () => {
    const fetchSpy = vi.fn(() => Promise.resolve(Response.json({ ok: true })));
    vi.stubGlobal('fetch', fetchSpy);
    render(
      <ConnectedIntegrations
        connected={[connectedRow({ provider: 'github', lastError: 'github_installation_missing' })]}
      />,
    );
    expect(screen.getByRole('link', { name: 'Set up GitHub App' }).getAttribute('href')).toBe(
      '/api/integrations/github/install',
    );
    expect(screen.queryByText(/github_installation_missing/)).toBeNull();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry sync' }));
    expect(fetchSpy).toHaveBeenCalledWith('/api/integrations/manage/integration-1/sync', {
      method: 'POST',
    });
  });

  it('shows Slack event verification before a sync can run', () => {
    render(
      <ConnectedIntegrations
        inSheet
        connected={[connectedRow({ provider: 'slack', setupRequired: true })]}
      />,
    );
    const link = screen.getByRole('link', { name: 'Open Slack app settings' });
    expect(link.closest('details')?.open).toBe(true);
    expect(screen.getByText(/send a test message/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sync now' })).toBeNull();
  });

  it('directs Granola credential recovery to the key replacement control', () => {
    render(
      <ConnectedIntegrations
        connected={[
          connectedRow({
            provider: 'granola',
            healthPause: { kind: 'auth', pausedAt: '2026-06-28T12:00:00Z', firstFailedAt: null },
          }),
        ]}
      />,
    );
    expect(screen.getByRole('link', { name: 'Replace API key' }).getAttribute('href')).toBe(
      '/app/connections/sources#granola-accounts',
    );
  });

  it('formats server-rendered timestamps with the stable app locale and timezone', () => {
    render(
      <ConnectedIntegrations
        connected={[connectedRow({ lastSyncedAt: '2026-06-28T23:30:00.000Z' })]}
      />,
    );

    const time = screen.getByText(/Last synced/);
    expect(time.getAttribute('dateTime')).toBe('2026-06-28T23:30:00.000Z');
    act(() => {
      time.focus();
    });
    expect(screen.getByRole('tooltip').textContent).toBe(
      formatFullTimestamp('2026-06-28T23:30:00.000Z', resolveRegionalFormat()),
    );
  });

  it('labels visibility defaults and lets keyboard users choose the people who can view new events', async () => {
    const user = userEvent.setup();
    render(
      <ConnectedIntegrations
        connected={[connectedRow({ provider: 'github' })]}
        members={[
          { id: 'member-1', label: 'Avery Chen' },
          { id: 'member-2', label: 'Nadiya Singh' },
        ]}
      />,
    );

    const visibility = screen.getByRole<HTMLSelectElement>('combobox', {
      name: 'Default visibility for GitHub',
    });
    expect(visibility.className).toContain('focus-visible:ring-2');

    visibility.focus();
    await user.selectOptions(visibility, 'specific_users');

    expect(
      screen.getByRole('group', { name: 'People who can view new captured events' }),
    ).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Avery Chen' })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Nadiya Singh' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save default' }).className).toContain('h-8');
  });

  it('keeps an unsaved visibility choice across refreshes and resets it when the saved default changes', async () => {
    const user = userEvent.setup();
    const members = [{ id: 'member-1', label: 'Avery Chen' }];
    const { rerender } = render(
      <ConnectedIntegrations
        connected={[connectedRow({ provider: 'github' })]}
        members={members}
      />,
    );
    const visibility = () =>
      screen.getByRole<HTMLSelectElement>('combobox', { name: 'Default visibility for GitHub' });

    await user.selectOptions(visibility(), 'specific_users');
    rerender(
      <ConnectedIntegrations
        connected={[connectedRow({ provider: 'github' })]}
        members={members}
      />,
    );
    expect(visibility().value).toBe('specific_users');

    rerender(
      <ConnectedIntegrations
        connected={[connectedRow({ provider: 'github', visibilityDefault: 'private' })]}
        members={members}
      />,
    );
    expect(visibility().value).toBe('private');
    expect(
      screen.queryByRole('group', { name: 'People who can view new captured events' }),
    ).toBeNull();
  });

  it('shows provider budget cooldowns without offering retry sync', () => {
    render(
      <ConnectedIntegrations
        connected={[
          connectedRow({
            lastError: 'Monday GraphQL 429: Daily limit exceeded',
            syncPause: {
              retryAt: '2026-06-28T12:00:00.000Z',
              reason: 'daily_limit_exceeded',
              scope: 'daily',
            },
          }),
        ]}
      />,
    );

    expect(screen.getByText(/Provider quota cooldown \(daily\)/i)).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Paused' }).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Retry sync' })).toBeNull();
  });

  it('shows row-level reconnect attention instead of leading with raw sync errors', () => {
    render(
      <ConnectedIntegrations
        connected={[
          connectedRow({
            lastError: 'Monday GraphQL 429: {"errors":[{"message":"Daily limit exceeded"}]}',
            attention: [
              {
                id: 'attention-1',
                category: 'needs_reconnect',
                summary:
                  'Reconnect Monday.com to grant account:read, webhooks:read, and webhooks:write before webhook provisioning can resume.',
                lastSeenAt: '2026-06-28T12:00:00.000Z',
              },
            ],
          }),
        ]}
      />,
    );

    expect(screen.getByText('Reconnect required:')).toBeTruthy();
    expect(screen.getByText(/Reconnect Monday\.com to grant account:read/i)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Reconnect account' }).getAttribute('href')).toBe(
      '/app/connections/sources#monday-accounts',
    );
    expect(screen.queryByRole('button', { name: 'Retry sync' })).toBeNull();
    expect(screen.queryByText(/Monday GraphQL 429/)).toBeNull();
  });

  it('dedupes identical attention rows from activation and worker checks', () => {
    render(
      <ConnectedIntegrations
        connected={[
          connectedRow({
            attention: [
              {
                id: 'attention-1',
                category: 'needs_reconnect',
                summary:
                  'monday connection is missing required OAuth scopes (account:read, webhooks:read, webhooks:write); reconnect to enable webhook provisioning and account-scoped provider budgets.',
                lastSeenAt: '2026-06-28T12:00:00.000Z',
              },
              {
                id: 'attention-2',
                category: 'needs_reconnect',
                summary:
                  'monday connection is missing required OAuth scopes (account:read, webhooks:read, webhooks:write); reconnect to enable webhook provisioning and account-scoped provider budgets.',
                lastSeenAt: '2026-06-28T12:01:00.000Z',
              },
            ],
          }),
        ]}
      />,
    );

    expect(screen.getAllByText('Reconnect required:')).toHaveLength(1);
    expect(screen.getAllByText(/approve the requested permissions/i)).toHaveLength(1);
  });

  it('shows webhook degradation as non-blocking attention', () => {
    render(
      <ConnectedIntegrations
        connected={[
          connectedRow({
            attention: [
              {
                id: 'attention-1',
                category: 'webhook_degraded',
                summary: 'Webhook provisioning failed for monday: MONDAY_WEBHOOK_SECRET missing',
                lastSeenAt: '2026-06-28T12:00:00.000Z',
              },
            ],
          }),
        ]}
      />,
    );

    const title = screen.getByText('Webhook delivery degraded:');
    expect(title).toBeTruthy();
    expect(title.closest('div')?.className).toContain('text-fg');
    expect(title.closest('div')?.className).not.toContain('text-danger');
    expect(screen.getByText(/MONDAY_WEBHOOK_SECRET missing/i)).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Sync now' }).disabled).toBe(
      false,
    );
  });

  it('keeps mixed blocking and webhook attention in the blocking treatment', () => {
    render(
      <ConnectedIntegrations
        connected={[
          connectedRow({
            attention: [
              {
                id: 'attention-1',
                category: 'webhook_degraded',
                summary: 'Webhook provisioning failed for monday: MONDAY_WEBHOOK_SECRET missing',
                lastSeenAt: '2026-06-28T12:00:00.000Z',
              },
              {
                id: 'attention-2',
                category: 'needs_reconnect',
                summary: 'Reconnect Monday.com before sync can continue.',
                lastSeenAt: '2026-06-28T12:00:00.000Z',
              },
            ],
          }),
        ]}
      />,
    );

    const title = screen.getByText('Reconnect required:');
    expect(title.closest('div')?.className).toContain('text-danger');
    expect(screen.getByRole('link', { name: 'Reconnect account' })).toBeTruthy();
  });

  it('does not offer retry sync when a deleted provider connection has no attention row', () => {
    render(
      <ConnectedIntegrations
        connected={[
          connectedRow({
            lastError: 'Provider connection deleted — replacement required',
            attention: [],
          }),
        ]}
      />,
    );

    expect(screen.getByText(/provider account for this sync was deleted/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry sync' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Choose replacement' }).getAttribute('href')).toBe(
      '#available-shared-sources',
    );
  });

  it('shows a Paused notice with Reconnect when access was revoked', () => {
    render(
      <ConnectedIntegrations
        connected={[
          connectedRow({
            provider: 'github',
            lastError: 'GitHub GET /repos/acme/app: 403 forbidden',
            healthPause: {
              kind: 'access_revoked',
              pausedAt: '2026-06-28T12:00:00.000Z',
              firstFailedAt: '2026-06-25T12:00:00.000Z',
            },
          }),
        ]}
      />,
    );

    expect(screen.getByText('Paused: GitHub access was revoked.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Reconnect' }).getAttribute('href')).toBe(
      '/app/connections/sources#github-accounts',
    );
    expect(screen.queryByRole('button', { name: 'Sync now' })).toBeNull();
    expect(screen.queryByText(/403 forbidden/)).toBeNull();
  });

  it('shows Resume for connectivity pauses and posts the resume endpoint', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ ok: true }))));
    vi.stubGlobal('fetch', fetchMock);

    render(
      <ConnectedIntegrations
        connected={[
          connectedRow({
            provider: 'github',
            lastError: 'fetch failed ETIMEDOUT',
            healthPause: {
              kind: 'connectivity',
              pausedAt: '2026-06-28T12:00:00.000Z',
              firstFailedAt: '2026-06-25T12:00:00.000Z',
            },
          }),
        ]}
      />,
    );

    expect(screen.getByText(/Paused: GitHub hasn't responded/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith('/api/integrations/manage/integration-1/resume', {
        method: 'POST',
      });
    });
    expect(routerRefresh).toHaveBeenCalled();
  });

  it('shows inline disconnect confirmation and removes the row after disconnect', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ ok: true }))));
    vi.stubGlobal('fetch', fetchMock);

    render(<ConnectedIntegrations connected={[connectedRow()]} />);

    await chooseDisconnect();
    expect(screen.getByText(/Future sync stops/i)).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Disconnect' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm disconnect' }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith('/api/integrations/manage/integration-1/disconnect', {
        method: 'POST',
      });
    });
    await waitFor(() => {
      expect(screen.queryByText(/Future sync stops/i)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Confirm disconnect' })).toBeNull();
      expect(screen.queryByText('Monday.com — Acme')).toBeNull();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(routerRefresh).toHaveBeenCalled();
  });

  it('shows a readable disconnect error when the server returns an empty failure body', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response('', { status: 500 })));
    vi.stubGlobal('fetch', fetchMock);

    render(<ConnectedIntegrations connected={[connectedRow()]} />);

    await chooseDisconnect();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm disconnect' }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith('/api/integrations/manage/integration-1/disconnect', {
        method: 'POST',
      });
    });
    expect(screen.queryByText('Connection failed (500).')).toBeNull();
    expect(screen.getByRole('button', { name: 'Confirm disconnect' })).toBeTruthy();
    expect(screen.getAllByText('Monday.com — Acme').length).toBeGreaterThan(0);
  });

  it('shows disconnect errors even when a cooldown notice is already visible', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response('', { status: 500 })));
    vi.stubGlobal('fetch', fetchMock);

    render(
      <ConnectedIntegrations
        connected={[
          connectedRow({
            syncPause: {
              retryAt: '2026-06-28T12:00:00.000Z',
              reason: 'daily_limit_exceeded',
              scope: 'daily',
            },
          }),
        ]}
      />,
    );

    await chooseDisconnect();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm disconnect' }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith('/api/integrations/manage/integration-1/disconnect', {
        method: 'POST',
      });
    });
    expect(screen.queryByText('Connection failed (500).')).toBeNull();
    expect(screen.getByText(/Provider quota cooldown \(daily\)/i)).toBeTruthy();
  });

  it('maps JSON disconnect errors to user-facing copy', async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({ error: 'forbidden' }), {
          status: 403,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    render(<ConnectedIntegrations connected={[connectedRow()]} />);

    await chooseDisconnect();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm disconnect' }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith('/api/integrations/manage/integration-1/disconnect', {
        method: 'POST',
      });
    });
    expect(screen.queryByText('Only an admin can do this. Ask a team admin to help.')).toBeNull();
    expect(screen.getAllByText('Monday.com — Acme').length).toBeGreaterThan(0);
  });
});
