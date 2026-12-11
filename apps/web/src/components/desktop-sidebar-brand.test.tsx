import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, describe, it } from 'bun:test';
// Test environment: happy-dom

await vi.mock(
  import.meta.resolve('@/components/rail-nav'),
  () => ({
    RailNav: () => createElement('nav', null, 'Primary navigation'),
  }),
  () => import('@/components/rail-nav'),
);

await vi.mock(
  import.meta.resolve('@/components/team/team-switcher'),
  () => ({
    TeamSwitcher: () => createElement('div', null, 'Team switcher'),
  }),
  () => import('@/components/team/team-switcher'),
);

const { cleanup, render, screen } = await import('@testing-library/react');
const { default: userEvent } = await import('@testing-library/user-event');
const { createElement } = await import('react');

const { DesktopSidebar } = await import('./desktop-sidebar.js');
const { TooltipProvider } = await import('./ui/tooltip.js');

const active = {
  teamId: 'team-1',
  teamName: 'CedarAI',
  teamSlug: 'cedarai',
  role: 'admin' as const,
};

afterEach(() => {
  cleanup();
});

describe('DesktopSidebar branding', () => {
  it('uses a quiet chevron to fold and unfold the sidebar', async () => {
    const user = userEvent.setup();
    render(
      <TooltipProvider delayDuration={0}>
        <DesktopSidebar
          active={active}
          memberships={[active]}
          recipientInvites={[]}
          initialExpanded
        />
      </TooltipProvider>,
    );

    const collapse = screen.getByRole('button', { name: 'Collapse sidebar' });
    expect(collapse.getAttribute('aria-expanded')).toBe('true');
    expect(collapse.querySelector('svg.lucide-chevron-left')).not.toBeNull();
    expect(collapse.querySelector('svg.lucide-panel-left-close')).toBeNull();

    await user.click(collapse);

    const expand = screen.getByRole('button', { name: 'Expand sidebar' });
    expect(expand.getAttribute('aria-expanded')).toBe('false');
    expect(expand.querySelector('svg.lucide-chevron-right')).not.toBeNull();
    expect(expand.querySelector('svg.lucide-panel-left-open')).toBeNull();
  });
});
