import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { DailyUsage } from '@timeline/shared/billing';
import { expect } from '@timeline/test-support';
import { afterEach, describe, it } from 'bun:test';

import { DailyUsageChart } from '@/components/billing/daily-usage-chart';
// Test environment: happy-dom

afterEach(() => {
  cleanup();
});

const usage: DailyUsage = {
  periodYm: '2026-12',
  daysInMonth: 31,
  series: {
    ai: [0, 0, 0],
    recall_minutes: [0, 45, 10],
    email_units: [0, 0, 0],
    accepted_sources: [1200, 0, 400],
  },
};

describe('DailyUsageChart', () => {
  it('opens on the first meter with usage and switches meters', () => {
    const { container } = render(<DailyUsageChart usage={usage} />);
    expect(screen.getByRole('img').getAttribute('aria-label')).toContain('45 min on Dec 2');
    expect(container.querySelectorAll('[data-usage-day]')).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: 'Accepted sources' }));
    expect(screen.getByRole('img').getAttribute('aria-label')).toContain('1,200 on Dec 1');

    fireEvent.click(screen.getByRole('button', { name: 'Email' }));
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.getByText('No usage recorded on this meter this month.')).toBeTruthy();
  });

  it('lists every elapsed day in the table', () => {
    const { container } = render(<DailyUsageChart usage={usage} />);
    const table = container.querySelector('table');
    if (!table) throw new Error('Missing daily usage table');
    const rows = within(table).getAllByRole('row', { hidden: true });
    expect(rows).toHaveLength(4);
    expect(rows[1]?.textContent).toContain('1,200');
  });

  it('uses one number style along an axis that passes ten thousand', () => {
    render(
      <DailyUsageChart
        usage={{
          ...usage,
          series: { ...usage.series, recall_minutes: [0, 0, 0], accepted_sources: [18_000, 0, 0] },
        }}
      />,
    );
    expect(screen.getByText('5K')).toBeTruthy();
    expect(screen.getByText('20K')).toBeTruthy();
  });
});
