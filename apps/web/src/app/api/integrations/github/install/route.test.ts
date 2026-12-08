import { expect, vi } from '@timeline/test-support';
import { beforeEach, it } from 'bun:test';

const fakes = vi.hoisted(() => ({ auth: vi.fn(), installationUrl: vi.fn() }));
await vi.mock(
  import.meta.resolve('@/lib/auth'),
  () => ({ auth: fakes.auth }),
  () => import('@/lib/auth'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/integrations'),
  () => ({ githubAppInstallationUrl: fakes.installationUrl }),
  () => import('@timeline/shared/integrations'),
);
const { GET } = await import('./route.js');

beforeEach(() => {
  fakes.auth.mockReset();
  fakes.installationUrl.mockReset();
});

it('requires sign-in before looking up the installation', async () => {
  fakes.auth.mockResolvedValue(null);
  expect((await GET()).status).toBe(401);
  expect(fakes.installationUrl).not.toHaveBeenCalled();
});

it('opens the installation for the configured app', async () => {
  fakes.auth.mockResolvedValue({ user: { id: 'user' } });
  const url = 'https://github.com/apps/example-app/installations/new';
  fakes.installationUrl.mockResolvedValue(url);
  const response = await GET();
  expect(response.status).toBe(307);
  expect(response.headers.get('location')).toBe(url);
});

it('gives an administrator a recovery step when the app lookup fails', async () => {
  fakes.auth.mockResolvedValue({ user: { id: 'user' } });
  fakes.installationUrl.mockRejectedValue(new Error('lookup failed'));
  const response = await GET();
  expect(response.status).toBe(503);
  expect(await response.text()).toContain('check the GitHub App credentials');
});
