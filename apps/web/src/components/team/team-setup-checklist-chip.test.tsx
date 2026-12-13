import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';
// Test environment: happy-dom

const fakes = vi.hoisted(() => ({
  useOnboardingChecklistQuery: vi.fn(),
  pathname: '/app/connections',
}));

await vi.mock(
  import.meta.resolve('next/navigation'),
  async () => ({
    ...(await import('next/navigation')),
    usePathname: () => fakes.pathname,
  }),
  () => import('next/navigation'),
);

await vi.mock(
  import.meta.resolve('@/hooks/use-paginated-queries'),
  () => ({
    useOnboardingChecklistQuery: fakes.useOnboardingChecklistQuery,
  }),
  () => import('@/hooks/use-paginated-queries'),
);

const { cleanup, render, screen } = await import('@testing-library/react');
const { renderToStaticMarkup } = await import('react-dom/server');

const { TeamSetupChecklistChip } = await import('../team/team-setup-checklist-chip.js');

beforeEach(() => {
  vi.clearAllMocks();
  fakes.pathname = '/app/connections';
});

afterEach(() => {
  cleanup();
});

describe('TeamSetupChecklistChip', () => {
  it('links back to the Home checklist when setup is still open', () => {
    fakes.useOnboardingChecklistQuery.mockReturnValue({
      isPending: false,
      data: {
        dismissed: false,
        items: [
          { key: 'first_note', completed: true },
          { key: 'invite_teammate', completed: false },
        ],
      },
    });

    render(<TeamSetupChecklistChip />);

    expect(
      screen.getByRole('link', { name: 'Team setup checklist 1/2' }).getAttribute('href'),
    ).toBe('/app#team-setup-checklist-panel');
  });

  it('stays hidden on Home, after hide, and when every step is done', () => {
    fakes.useOnboardingChecklistQuery.mockReturnValue({
      isPending: false,
      data: {
        dismissed: false,
        items: [
          { key: 'first_note', completed: true },
          { key: 'invite_teammate', completed: false },
        ],
      },
    });
    fakes.pathname = '/app';
    const { rerender } = render(<TeamSetupChecklistChip />);
    expect(screen.queryByRole('link')).toBeNull();

    fakes.pathname = '/app/chat';
    fakes.useOnboardingChecklistQuery.mockReturnValue({
      isPending: false,
      data: { dismissed: true, items: [{ key: 'first_note', completed: false }] },
    });
    rerender(<TeamSetupChecklistChip />);
    expect(screen.queryByRole('link')).toBeNull();

    fakes.useOnboardingChecklistQuery.mockReturnValue({
      isPending: false,
      data: { dismissed: false, items: [{ key: 'first_note', completed: true }] },
    });
    rerender(<TeamSetupChecklistChip />);
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('stays empty during SSR even when checklist data is already available', () => {
    fakes.useOnboardingChecklistQuery.mockReturnValue({
      isPending: false,
      data: {
        dismissed: false,
        items: [
          { key: 'first_note', completed: true },
          { key: 'invite_teammate', completed: false },
        ],
      },
    });

    expect(renderToStaticMarkup(<TeamSetupChecklistChip />)).toBe('');
  });
});
