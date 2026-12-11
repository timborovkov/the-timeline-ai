import { cleanup, render, screen, within } from '@testing-library/react';
import { expect } from '@timeline/test-support';
import { afterEach, describe, it } from 'bun:test';

import { TimelineFlowDiagram } from '@/components/marketing/home/timeline-flow-diagram';
// Test environment: happy-dom

// Guards the public explanation from regressing into decorative motion without a complete static story.

describe('TimelineFlowDiagram', () => {
  afterEach(cleanup);

  it('restores the compact observatory and keeps every packet on its visible path', () => {
    const { container } = render(<TimelineFlowDiagram variant="hero" />);

    const figure = screen.getByRole('figure');
    expect(figure.getAttribute('aria-label')).toBe(
      'Work events stream from nine sources into The Timeline, where the work record keeps decisions, promises and next steps connected to their sources.',
    );
    expect(within(figure).queryByText('The Timeline')).toBeNull();
    expect(within(figure).queryByText('Work record')).toBeNull();
    expect(within(figure).queryByText('one timeline')).toBeNull();
    expect(within(figure).getByText('What changed & what’s next')).toBeTruthy();
    expect(within(figure).getByText('Sources attached')).toBeTruthy();
    expect(within(figure).queryByText(/Fictional Acme example/i)).toBeNull();
    expect(within(figure).queryByText(/not used in this answer/i)).toBeNull();

    const sourceList = within(figure).getByRole('list', {
      name: 'Example sources entering The Timeline',
    });
    expect(within(sourceList).getAllByRole('listitem')).toHaveLength(9);
    for (const source of [
      'Telegram',
      'Slack',
      'Meeting',
      'GitHub',
      'Documents',
      'Sentry',
      'Email',
      'Google Drive',
      'Linear',
    ]) {
      expect(within(sourceList).getByText(source)).toBeTruthy();
    }

    expect(figure.querySelector('[data-hero-record-mesh]')).not.toBeNull();

    const ingestPaths = [...container.querySelectorAll('[data-hero-flow-path="ingest"]')].map(
      (path) => path.getAttribute('d'),
    );
    const ingestMotions = [
      ...container.querySelectorAll('[data-hero-flow-packet="ingest"] animateMotion'),
    ].map((motion) => motion.getAttribute('path'));
    expect(ingestPaths).toHaveLength(9);
    expect(ingestMotions).toEqual(ingestPaths);
    expect(within(figure).queryByText('Person')).toBeNull();
    expect(within(figure).queryByText('Claude / Codex')).toBeNull();
    expect(within(figure).queryByText('via MCP')).toBeNull();
    expect(container.querySelector('[data-hero-flow-path="write"]')).toBeNull();
    expect(container.querySelector('[data-hero-flow-path="read"]')).toBeNull();

    const outcomePath = container
      .querySelector('[data-hero-flow-path="outcome"]')
      ?.getAttribute('d');
    const outcomeMotion = container
      .querySelector('[data-hero-flow-packet="outcome"] animateMotion')
      ?.getAttribute('path');
    expect(outcomeMotion).toBe(outcomePath);
    expect(container.querySelectorAll('animateMotion')).toHaveLength(10);
    expect(container.querySelector('[data-flow-motion]')).not.toBeNull();
  });
});
