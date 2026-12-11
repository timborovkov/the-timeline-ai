import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { expect } from '@timeline/test-support';
import { afterEach, it } from 'bun:test';

import { TeamValueNudge } from '@/components/team/team-value-nudge';

afterEach(() => {
  cleanup();
  localStorage.clear();
});
it('remembers dismissal for this user/team without hiding another team suggestion', () => {
  const view = render(<TeamValueNudge storageKey="test:user:team-a" />);
  expect(screen.getByRole('link', { name: 'Explore Team' }).getAttribute('href')).toContain(
    'plan=team',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
  expect(screen.queryByRole('complementary')).toBeNull();
  view.unmount();
  const same = render(<TeamValueNudge storageKey="test:user:team-a" />);
  expect(screen.queryByRole('complementary')).toBeNull();
  same.unmount();
  render(<TeamValueNudge storageKey="test:user:team-b" />);
  expect(screen.getByRole('complementary')).toBeTruthy();
});
