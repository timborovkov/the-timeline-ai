import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, describe, it } from 'bun:test';
// Test environment: happy-dom

const virtualizerOptions = vi.hoisted(() => ({
  window: null as null | [number, number],
  current: null as null | { getScrollElement: () => HTMLElement | null; scrollMargin: number },
}));

await vi.mock(
  import.meta.resolve('@tanstack/react-virtual'),
  async () => ({
    ...(await import('@tanstack/react-virtual')),
    useVirtualizer: (options: {
      count: number;
      overscan: number;
      rangeExtractor: (range: {
        count: number;
        startIndex: number;
        endIndex: number;
        overscan: number;
      }) => number[];
      getScrollElement: () => HTMLElement | null;
      scrollMargin: number;
    }) => {
      virtualizerOptions.current = options;
      const { count, scrollMargin } = options;
      return {
        getTotalSize: () => count * 40,
        getVirtualItems: () => {
          const [startIndex, end] = virtualizerOptions.window ?? [0, count];
          return options
            .rangeExtractor({ count, startIndex, endIndex: end - 1, overscan: options.overscan })
            .map((index) => ({
              key: String(index),
              index,
              start: index * 40 + scrollMargin,
              size: 40,
              end: (index + 1) * 40,
            }));
        },
        measureElement: vi.fn(),
      };
    },
  }),
  () => import('@tanstack/react-virtual'),
);

const { act, cleanup, render, screen } = await import('@testing-library/react');

const { VirtualList } = await import('./virtual-list.js');

describe('VirtualList', () => {
  afterEach(() => {
    cleanup();
    virtualizerOptions.window = null;
    vi.restoreAllMocks();
  });

  it('renders the visible window of items through the shared row callback', () => {
    render(
      <VirtualList
        items={[
          { id: 'a', label: 'Alpha' },
          { id: 'b', label: 'Beta' },
        ]}
        getItemKey={(item) => item.id}
        estimateSize={40}
        renderItem={(item) => <p>{item.label}</p>}
      />,
    );
    expect(screen.getByText('Alpha')).toBeTruthy();
    expect(screen.getByText('Beta')).toBeTruthy();
  });

  it('keeps an offset list anchored to its own scrollport when preceding content resizes', () => {
    const root = document.createElement('div');
    root.id = 'nested-scrollport';
    root.scrollTop = 120;
    document.body.append(root);
    let listTop = 180;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      return {
        top: this === root ? 20 : listTop,
        left: 0,
        right: 400,
        bottom: 400,
        width: 400,
        height: 400,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      };
    });
    let resize: ResizeObserverCallback | undefined;
    const disconnect = vi.fn();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: ResizeObserverCallback) {
          resize = callback;
        }
        observe = vi.fn();
        disconnect() {
          disconnect();
        }
      },
    );
    const { container, unmount } = render(
      <VirtualList
        items={['one', 'two']}
        getItemKey={(item) => item}
        estimateSize={40}
        getScrollElement={() => root}
        offsetWithinScrollElement
        renderItem={(item) => <p>{item}</p>}
      />,
    );
    expect(virtualizerOptions.current?.getScrollElement()).toBe(root);
    expect(virtualizerOptions.current?.scrollMargin).toBe(280);
    expect(
      container.querySelector<HTMLElement>('[data-index="0"]')?.parentElement?.style.paddingTop,
    ).toBe('0px');
    listTop = 240;
    act(() => {
      resize?.([], {} as ResizeObserver);
    });
    expect(virtualizerOptions.current?.scrollMargin).toBe(340);
    expect(
      container.querySelector<HTMLElement>('[data-index="1"]')?.parentElement?.style.paddingTop,
    ).toBe('0px');
    unmount();
    expect(disconnect).toHaveBeenCalled();
    root.remove();
    vi.unstubAllGlobals();
  });

  it('re-measures its offset when preceding content resizes but not when its own rows grow', () => {
    const root = document.createElement('div');
    const header = document.createElement('header');
    const host = document.createElement('div');
    root.append(header, host);
    document.body.append(root);
    let listTop = 100;
    const rectReads = vi.fn();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      rectReads();
      const top = this === root ? 0 : listTop;
      return {
        top,
        left: 0,
        right: 0,
        bottom: 0,
        width: 0,
        height: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      };
    });
    const observers: { callback: ResizeObserverCallback; targets: Set<Element> }[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        private readonly entry: { callback: ResizeObserverCallback; targets: Set<Element> };
        constructor(callback: ResizeObserverCallback) {
          this.entry = { callback, targets: new Set() };
          observers.push(this.entry);
        }
        observe(target: Element) {
          this.entry.targets.add(target);
        }
        disconnect() {
          this.entry.targets.clear();
        }
      },
    );
    const resizeElement = (target: Element) => {
      act(() => {
        for (const { callback, targets } of observers) {
          if (targets.has(target)) callback([], {} as ResizeObserver);
        }
      });
    };
    const { container } = render(
      <VirtualList
        items={['one', 'two']}
        getItemKey={(item) => item}
        estimateSize={40}
        getScrollElement={() => root}
        offsetWithinScrollElement
        renderItem={(item) => <p>{item}</p>}
      />,
      { container: host },
    );
    expect(virtualizerOptions.current?.scrollMargin).toBe(100);

    rectReads.mockClear();
    const list = container.firstElementChild;
    if (!list) throw new Error('Expected the list to render.');
    resizeElement(list);
    resizeElement(host);
    expect(rectReads).not.toHaveBeenCalled();

    listTop = 160;
    resizeElement(header);
    expect(virtualizerOptions.current?.scrollMargin).toBe(160);
    root.remove();
    vi.unstubAllGlobals();
  });

  it('re-measures its offset when content is inserted before it after mount', async () => {
    const root = document.createElement('div');
    const host = document.createElement('div');
    root.append(host);
    document.body.append(root);
    let listTop = 100;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const top = this === root ? 0 : listTop;
      return {
        top,
        left: 0,
        right: 0,
        bottom: 0,
        width: 0,
        height: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      };
    });
    const targets = new Set<Element>();
    let resize: ResizeObserverCallback | undefined;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: ResizeObserverCallback) {
          resize = callback;
        }
        observe(target: Element) {
          targets.add(target);
        }
        disconnect() {
          targets.clear();
        }
      },
    );
    render(
      <VirtualList
        items={['one', 'two']}
        getItemKey={(item) => item}
        estimateSize={40}
        getScrollElement={() => root}
        offsetWithinScrollElement
        renderItem={(item) => <p>{item}</p>}
      />,
      { container: host },
    );
    expect(virtualizerOptions.current?.scrollMargin).toBe(100);

    const bar = document.createElement('div');
    listTop = 148;
    await act(async () => {
      root.insertBefore(bar, host);
      await Promise.resolve();
    });
    expect(virtualizerOptions.current?.scrollMargin).toBe(148);

    listTop = 172;
    act(() => {
      if (targets.has(bar)) resize?.([], {} as ResizeObserver);
    });
    expect(virtualizerOptions.current?.scrollMargin).toBe(172);
    root.remove();
    vi.unstubAllGlobals();
  });

  it('reserves space outside the rendered window without fixing row heights', () => {
    virtualizerOptions.window = [2, 5];
    const { container } = render(
      <VirtualList
        items={Array.from({ length: 10 }, (_, index) => String(index))}
        getItemKey={(item) => item}
        estimateSize={40}
        overscan={0}
        renderItem={(item) => <p>{item}</p>}
      />,
    );
    const row = container.querySelector<HTMLElement>('[data-index="2"]');
    expect(row?.parentElement?.style.paddingTop).toBe('80px');
    expect(row?.parentElement?.style.paddingBottom).toBe('200px');
    expect(row?.style.height).toBe('');
    expect(row?.className).not.toContain('absolute');
    expect(container.querySelector('[data-index="1"]')).toBeNull();
    expect(container.querySelector('[data-index="5"]')).toBeNull();
  });

  it('retains a group heading when the window starts mid-group', () => {
    virtualizerOptions.window = [3, 7];
    const { container } = render(
      <VirtualList
        items={['Newer', 'A', 'B', 'C', 'D', 'Older', 'E']}
        getItemKey={(item) => item}
        estimateSize={40}
        overscan={0}
        stickyGroupHeader={{
          isHeader: (item) => item === 'Newer' || item === 'Older',
          className: 'sticky',
        }}
        renderItem={(item) => <p>{item}</p>}
      />,
    );

    const newer = screen.getByText('Newer').closest('section');
    const older = screen.getByText('Older').closest('section');
    expect(newer?.textContent).toBe('NewerCD');
    expect(older?.textContent).toBe('OlderE');
    expect(newer?.querySelector<HTMLElement>('[aria-hidden]')?.style.height).toBe('80px');
    expect(container.querySelector('[data-index="2"]')).toBeNull();
  });

  it('waits for an explicit nested scrollport instead of binding to a fallback', () => {
    render(
      <VirtualList
        items={['one']}
        getItemKey={(item) => item}
        estimateSize={40}
        getScrollElement={() => null}
        offsetWithinScrollElement
        renderItem={(item) => <p>{item}</p>}
      />,
    );
    expect(virtualizerOptions.current?.getScrollElement()).toBeNull();
  });

  it('asks for the next page when the rendered window reaches the end', () => {
    const onEndReached = vi.fn();
    const { rerender } = render(
      <VirtualList
        items={[
          { id: 'a', label: 'Alpha' },
          { id: 'b', label: 'Beta' },
        ]}
        getItemKey={(item) => item.id}
        estimateSize={40}
        overscan={1}
        onEndReached={onEndReached}
        renderItem={(item) => <p>{item.label}</p>}
      />,
    );
    expect(onEndReached).toHaveBeenCalledOnce();

    onEndReached.mockClear();
    rerender(
      <VirtualList
        items={[
          { id: 'a', label: 'Alpha' },
          { id: 'b', label: 'Beta' },
        ]}
        getItemKey={(item) => item.id}
        estimateSize={40}
        overscan={1}
        onEndReached={onEndReached}
        renderItem={(item) => <p>{item.label}</p>}
      />,
    );
    expect(onEndReached).not.toHaveBeenCalled();

    rerender(
      <VirtualList
        items={[
          { id: 'a', label: 'Alpha' },
          { id: 'b', label: 'Beta' },
          { id: 'c', label: 'Gamma' },
        ]}
        getItemKey={(item) => item.id}
        estimateSize={40}
        overscan={1}
        onEndReached={onEndReached}
        renderItem={(item) => <p>{item.label}</p>}
      />,
    );
    expect(onEndReached).toHaveBeenCalledOnce();
  });
});
