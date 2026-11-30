import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, describe, it } from 'bun:test';

import { NativeProviderConnectButton } from '@/components/native-provider-connect-button';

await vi.mock(
  import.meta.resolve('next/navigation'),
  async () => ({
    ...(await import('next/navigation')),
    useRouter: () => ({ refresh: vi.fn() }),
  }),
  () => import('next/navigation'),
);

afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
});

describe('NativeProviderConnectButton', () => {
  it('starts other OAuth providers immediately', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(() =>
      Promise.resolve(new Response(JSON.stringify({ url: 'https://github.com/login' }))),
    );
    vi.stubGlobal('fetch', fetchMock);

    render(<NativeProviderConnectButton providerId="github" label="Connect" />);
    await user.click(screen.getByRole('button', { name: 'Connect: github' }));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: 'Connect Google Drive' })).toBeNull();
  });

  it('collects a Granola API key instead of starting OAuth', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(() => Promise.resolve(Response.json({ ok: true })));
    vi.stubGlobal('fetch', fetchMock);

    render(<NativeProviderConnectButton providerId="granola" label="Connect" />);
    await user.click(screen.getByRole('button', { name: 'Connect: granola' }));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Connect Granola' })).toBeTruthy();
    await user.type(screen.getByLabelText('API key'), 'synthetic-test-key');
    await user.click(screen.getByRole('button', { name: 'Connect Granola' }));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('/api/integrations/granola/connect', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        credentials: {
          apiKey: 'synthetic-test-key',
          keyType: 'personal',
          scopes: ['personal', 'public'],
        },
      }),
    });
    expect(screen.getByRole('status').textContent).toContain('Choose the folders');
  });

  it('requires Continue to Google before Drive OAuth starts', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(() =>
      Promise.resolve(new Response(JSON.stringify({ url: 'https://accounts.google.com/o' }))),
    );
    vi.stubGlobal('fetch', fetchMock);

    render(<NativeProviderConnectButton providerId="google_drive" label="Connect" />);
    await user.click(screen.getByRole('button', { name: 'Connect: google_drive' }));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Connect Google Drive' })).toBeTruthy();
    expect(screen.getByText(/Cited timeline events already captured stay/)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Continue to Google' }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('/api/integrations/google_drive/start', {
      method: 'POST',
    });
  });
});
