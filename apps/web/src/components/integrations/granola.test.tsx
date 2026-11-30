import { expect, vi } from '@timeline/test-support';
import { afterEach, it } from 'bun:test';

await vi.mock(
  import.meta.resolve('next/navigation'),
  async () => ({
    ...(await import('next/navigation')),
    useRouter: () => ({ refresh: vi.fn() }),
  }),
  () => import('next/navigation'),
);
const { cleanup, render, screen } = await import('@testing-library/react');
const { default: userEvent } = await import('@testing-library/user-event');
const { IntegrationsCatalog } = await import('@/components/integrations/catalog');
const { GranolaSharing } = await import('@/components/integrations/granola-sharing');
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it('opens the Granola API-key form without attempting OAuth', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const user = userEvent.setup();
  render(
    <IntegrationsCatalog
      catalog={[
        {
          id: 'granola',
          label: 'Granola',
          description: 'Meeting capture',
          logo: '/connectors/granola.svg',
          available: true,
        },
      ]}
    />,
  );
  await user.click(screen.getByRole('button', { name: 'Connect account' }));
  const key = screen.getByLabelText<HTMLInputElement>('API key');
  expect(key.type).toBe('password');
  expect(screen.getByLabelText('Key type')).toBeTruthy();
  expect(screen.getByText('Access scopes enabled on this key')).toBeTruthy();
  await user.selectOptions(screen.getByLabelText('Key type'), 'workspace');
  expect(screen.getByText(/Settings → Connectors → Workspace API keys/)).toBeTruthy();
  expect(screen.getByText(/Notes by ID/)).toBeTruthy();
  expect(fetch).not.toHaveBeenCalled();
});
it('explains team visibility and retained history before accepting the selected cutoff', async () => {
  const confirm = vi.fn();
  const user = userEvent.setup();
  render(
    <GranolaSharing
      open
      onOpenChange={vi.fn()}
      folders={['Sales / Customers']}
      onConfirm={confirm}
    />,
  );
  expect(screen.getByText(/visible to your team/)).toBeTruthy();
  expect(
    screen.getByText(/summaries can include information from your private notes/),
  ).toBeTruthy();
  expect(screen.getByText(/previously captured history stays/)).toBeTruthy();
  await user.selectOptions(
    screen.getByLabelText('History for newly activated folders'),
    'new_only',
  );
  expect(confirm).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Confirm sharing' }));
  expect(confirm).toHaveBeenCalledWith('new_only');
});
