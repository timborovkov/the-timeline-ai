import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, describe, it } from 'bun:test';
import { Suspense, use, useState } from 'react';

// Test environment: happy-dom

const linkStatus = vi.hoisted(() => ({ pending: false }));
const replace = vi.hoisted(() => vi.fn<(href: string) => void>());

await vi.mock(
  import.meta.resolve('next/link'),
  async () => ({
    ...(await import('next/link')),
    useLinkStatus: () => ({ pending: linkStatus.pending }),
  }),
  () => import('next/link'),
);
await vi.mock(
  import.meta.resolve('next/navigation'),
  async () => ({
    ...(await import('next/navigation')),
    useRouter: () => ({ replace }),
  }),
  () => import('next/navigation'),
);

const { act, cleanup, render, screen, waitFor } = await import('@testing-library/react');
const { default: userEvent } = await import('@testing-library/user-event');

const { NavigationPendingProvider, ParamLink, PendingRegion } =
  await import('./navigation-pending.js');
const { DebouncedFilterForm } = await import('./debounced-filter-form.js');

function LinkPage({ pendingRegion }: { pendingRegion?: boolean }) {
  return (
    <NavigationPendingProvider>
      <ParamLink href="/app/tasks?status=open" pendingRegion={pendingRegion}>
        Open
      </ParamLink>
      <PendingRegion data-testid="results">Results</PendingRegion>
    </NavigationPendingProvider>
  );
}

describe('navigation pending feedback', () => {
  afterEach(() => {
    cleanup();
    linkStatus.pending = false;
    replace.mockReset();
  });

  it('marks results busy while a query link navigation is pending', () => {
    const view = render(<LinkPage />);
    expect(screen.getByTestId('results').getAttribute('aria-busy')).toBeNull();

    linkStatus.pending = true;
    view.rerender(<LinkPage />);
    expect(screen.getByTestId('results').getAttribute('aria-busy')).toBe('true');

    linkStatus.pending = false;
    view.rerender(<LinkPage />);
    expect(screen.getByTestId('results').getAttribute('aria-busy')).toBeNull();
  });

  it('keeps results readable while a row selection link is pending', () => {
    linkStatus.pending = true;
    render(<LinkPage pendingRegion={false} />);

    expect(screen.getByTestId('results').getAttribute('aria-busy')).toBeNull();
  });

  it('clears the busy state when a pending link leaves the page', () => {
    linkStatus.pending = true;
    const view = render(<LinkPage />);
    expect(screen.getByTestId('results').getAttribute('aria-busy')).toBe('true');

    view.rerender(
      <NavigationPendingProvider>
        <PendingRegion data-testid="results">Results</PendingRegion>
      </NavigationPendingProvider>,
    );
    expect(screen.getByTestId('results').getAttribute('aria-busy')).toBeNull();
  });

  it('marks results busy until a filter navigation renders the new results', async () => {
    const user = userEvent.setup();
    let resolveResults: () => void = () => undefined;
    const results = new Map<string, Promise<void>>();
    function resultsFor(href: string): Promise<void> {
      let promise = results.get(href);
      if (!promise) {
        promise = href.includes('source=')
          ? new Promise<void>((resolve) => {
              resolveResults = resolve;
            })
          : Promise.resolve();
        results.set(href, promise);
      }
      return promise;
    }
    function Results({ href }: { href: string }) {
      use(resultsFor(href));
      return <p>Results for {href}</p>;
    }
    // The App Router suspends inside the navigation transition until the
    // server responds; a suspending state update reproduces that contract.
    function FilterPage() {
      const [href, setHref] = useState('/app/timeline');
      replace.mockImplementation(setHref);
      return (
        <NavigationPendingProvider>
          <DebouncedFilterForm basePath="/app/timeline">
            <label>
              Source
              <input name="source" />
            </label>
          </DebouncedFilterForm>
          <PendingRegion data-testid="results">
            <Suspense fallback={<p>Loading</p>}>
              <Results href={href} />
            </Suspense>
          </PendingRegion>
        </NavigationPendingProvider>
      );
    }
    await act(async () => {
      render(<FilterPage />);
      await resultsFor('/app/timeline');
    });
    expect(screen.getByText('Results for /app/timeline')).toBeTruthy();

    await user.type(screen.getByLabelText('Source'), 'slack');
    await waitFor(() => {
      expect(screen.getByTestId('results').getAttribute('aria-busy')).toBe('true');
    });
    expect(screen.getByText('Results for /app/timeline')).toBeTruthy();

    await act(async () => {
      resolveResults();
      await resultsFor('/app/timeline?source=slack');
    });
    await waitFor(() => {
      expect(screen.getByText('Results for /app/timeline?source=slack')).toBeTruthy();
    });
    expect(screen.getByTestId('results').getAttribute('aria-busy')).toBeNull();
  });
});
