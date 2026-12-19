import { act, cleanup, render } from '@testing-library/react';
import { expect, vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';

import { StepLoop } from '@/components/marketing/kit/step-loop';
// Test environment: happy-dom

class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = [];

  readonly callback: IntersectionObserverCallback;
  readonly observed = new Set<Element>();
  readonly observe = (target: Element) => {
    this.observed.add(target);
  };
  readonly disconnect = () => {
    this.observed.clear();
  };
  readonly unobserve = (target: Element) => {
    this.observed.delete(target);
  };

  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
    FakeIntersectionObserver.instances.push(this);
  }

  trigger(target: Element, isIntersecting: boolean): void {
    this.callback(
      [{ isIntersecting, target } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver,
    );
  }
}

describe('StepLoop', () => {
  let hidden = false;

  beforeEach(() => {
    hidden = false;
    FakeIntersectionObserver.instances = [];
    vi.useFakeTimers();
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('resumes the figure after a hidden tab skips a tick', async () => {
    const view = render(
      <StepLoop steps={3} interval={1000} hold={3000}>
        <p>Figure</p>
      </StepLoop>,
    );
    const root = view.container.querySelector<HTMLElement>('[data-step-loop]');
    if (!root) throw new Error('Missing step loop');
    const observer = FakeIntersectionObserver.instances[0];
    if (!observer) throw new Error('Missing intersection observer');

    act(() => {
      observer.trigger(root, true);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(root.dataset.step).toBe('0');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(root.dataset.step).toBe('1');

    hidden = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(root.dataset.step).toBe('1');

    hidden = false;
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(999);
    });
    expect(root.dataset.step).toBe('1');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(root.dataset.step).toBe('2');
  });
});
