import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, vi } from '@timeline/test-support';
import { afterEach, describe, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import { CitedAnswer } from '@/components/marketing/home/cited-answer';
import { RolloutReplay } from '@/components/marketing/home/rollout-replay';
// Test environment: happy-dom

const LATEST_HEADLINE = 'The pilot is still on CSV import. The field mapping needs checking.';

function renderReplay() {
  return render(
    <RolloutReplay>
      <CitedAnswer />
    </RolloutReplay>,
  );
}

describe('RolloutReplay', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('server-renders the latest answer without needing the replay', () => {
    const html = renderToStaticMarkup(
      <RolloutReplay>
        <CitedAnswer />
      </RolloutReplay>,
    );
    expect(html).toContain(LATEST_HEADLINE);
    expect(html).toContain('data-rollout-as-of="2"');
    expect(html).not.toContain('data-rollout-touched');
    expect(html).not.toContain('Not captured yet');
  });

  it('answers as of an earlier event and marks later sources as not captured', async () => {
    const user = userEvent.setup();
    const { container } = renderReplay();

    await user.click(screen.getByRole('button', { name: /Mon/ }));

    expect(screen.getByRole('button', { name: /Mon/ }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('heading', { level: 3 }).textContent).toBe(
      'The pilot stays on CSV import. Nobody owns the mapping follow-up yet.',
    );
    expect(screen.getAllByText('Nothing yet')).toHaveLength(2);
    expect(screen.getAllByText('Not captured yet')).toHaveLength(2);
    expect(container.querySelector('[data-rollout-as-of="0"][data-rollout-touched]')).toBeTruthy();
    expect(screen.getByText('1 source linked')).toBeTruthy();
  });

  it('replays the week one event at a time and stops at the latest answer', () => {
    vi.useFakeTimers();
    renderReplay();

    act(() => {
      screen.getByRole('button', { name: 'Replay the week' }).click();
    });
    expect(screen.getByRole('button', { name: /Mon/ }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Replaying' }).getAttribute('aria-disabled')).toBe(
      'true',
    );

    act(() => {
      vi.advanceTimersByTime(2800);
    });
    expect(screen.getByRole('button', { name: /Tue/ }).getAttribute('aria-pressed')).toBe('true');

    act(() => {
      vi.advanceTimersByTime(2800);
    });
    expect(screen.getByRole('heading', { level: 3 }).textContent).toBe(LATEST_HEADLINE);
    expect(
      screen.getByRole('button', { name: 'Replay the week' }).getAttribute('aria-disabled'),
    ).toBe('false');
  });

  it('announces the selected answer, including a return to the latest one', async () => {
    const user = userEvent.setup();
    const { container } = renderReplay();
    const live = container.querySelector('[aria-live="polite"]');
    expect(live?.textContent).toBe('');

    await user.click(screen.getByRole('button', { name: /Mon/ }));
    await user.click(screen.getByRole('button', { name: /Fri/ }));

    expect(live?.textContent).toBe(`Answer as of Friday 3:22 PM: ${LATEST_HEADLINE}`);
  });

  it('stops the replay when focus moves to a citation', () => {
    vi.useFakeTimers();
    renderReplay();

    act(() => {
      screen.getByRole('button', { name: 'Replay the week' }).click();
    });
    act(() => {
      screen.getByRole('link', { name: /Source 01/ }).focus();
    });
    act(() => {
      vi.advanceTimersByTime(2800 * 2);
    });

    expect(screen.getByRole('button', { name: /Mon/ }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Replay the week' })).toBeTruthy();
  });
});
