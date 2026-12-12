import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';
// Test environment: happy-dom

const fakes = vi.hoisted(() => ({ searchObjectsAction: vi.fn() }));

await vi.mock(
  import.meta.resolve('@/app/actions/objects'),
  () => ({ searchObjectsAction: fakes.searchObjectsAction }),
  () => import('@/app/actions/objects'),
);

const { act, cleanup, fireEvent, render, screen } = await import('@testing-library/react');

const { useObjectSearch } = await import('./use-object-search.js');

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function Harness() {
  const { query, setQuery, options: projects } = useObjectSearch('project');
  return (
    <>
      <input
        aria-label="Project query"
        value={query}
        onChange={(event) => {
          setQuery(event.currentTarget.value);
        }}
      />
      <output>{projects.map((project) => project.label).join(',')}</output>
    </>
  );
}

describe('useObjectSearch', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    fakes.searchObjectsAction.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('returns remote projects and ignores a stale request', async () => {
    const first = deferred<{ results: { id: string; type: string; canonicalName: string }[] }>();
    const second = deferred<{ results: { id: string; type: string; canonicalName: string }[] }>();
    fakes.searchObjectsAction
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    render(<Harness />);

    fireEvent.change(screen.getByLabelText('Project query'), { target: { value: 'Fa' } });
    await act(() => vi.advanceTimersByTimeAsync(250));
    fireEvent.change(screen.getByLabelText('Project query'), { target: { value: 'Clover' } });
    await act(() => vi.advanceTimersByTimeAsync(250));

    await act(async () => {
      second.resolve({
        results: [{ id: 'project-new', type: 'project', canonicalName: 'Clover redesign' }],
      });
      await second.promise;
    });
    expect(screen.getByText('Clover redesign')).toBeTruthy();

    await act(async () => {
      first.resolve({
        results: [{ id: 'project-old', type: 'project', canonicalName: 'Old result' }],
      });
      await first.promise;
    });
    expect(screen.queryByText('Old result')).toBeNull();
    expect(fakes.searchObjectsAction).toHaveBeenNthCalledWith(2, {
      query: 'Clover',
      type: 'project',
    });
  });
});
