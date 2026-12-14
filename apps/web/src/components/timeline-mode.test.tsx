import { act, cleanup, render, screen } from '@testing-library/react';
import { expect, vi } from '@timeline/test-support';
import { afterEach, describe, it } from 'bun:test';

import {
  TimelineModeProvider,
  TimelineModeToggle,
  useTimelineMode,
} from '@/components/timeline-mode';
// Test environment: happy-dom

let address = '';
await vi.mock(
  import.meta.resolve('next/navigation'),
  async () => ({
    ...(await import('next/navigation')),
    useSearchParams: () => new URLSearchParams(address),
  }),
  () => import('next/navigation'),
);

afterEach(() => {
  cleanup();
  address = '';
});

function Shown() {
  return <output>{useTimelineMode()?.mode}</output>;
}

function Timeline() {
  return (
    <TimelineModeProvider>
      <TimelineModeToggle />
      <Shown />
    </TimelineModeProvider>
  );
}

describe('TimelineModeProvider', () => {
  it('follows the address when navigation changes the view', () => {
    const view = render(<Timeline />);
    expect(screen.getByRole('status').textContent).toBe('moments');

    act(() => {
      screen.getByRole('button', { name: /All events/ }).click();
    });
    expect(screen.getByRole('status').textContent).toBe('events');
    // The router reports the rewritten address on its next render.
    address = 'mode=events';
    view.rerender(<Timeline />);
    expect(screen.getByRole('status').textContent).toBe('events');

    // A pinned moment link (or Back) lands on an address without a mode.
    address = 'moment=moment:abc';
    view.rerender(<Timeline />);
    expect(screen.getByRole('status').textContent).toBe('moments');
  });
});
