/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * The track record ribbon's one motion moment: prepared hidden, played once
 * when it comes into view, and never animated under reduced motion.
 */
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TrackRecordWeek } from '@/components/homepage/track-record-data';
import { TrackRecordRibbon } from '@/components/homepage/track-record-ribbon';
import { render } from '../helpers/component-render';

const WEEKS: TrackRecordWeek[] = Array.from({ length: 52 }, (_, index) => ({
  start: new Date(Date.UTC(2025, 0, 13 + index * 7)).toISOString().slice(0, 10),
  label: `Week ${index}`,
  meetupCount: index % 3 === 0 ? 1 : 0,
  conference: index === 10,
}));

type FakeAnimation = { pause: Mock; play: Mock; cancel: Mock };
type Mock = ReturnType<typeof vi.fn>;

function setup({ reduced, observer = true }: { reduced: boolean; observer?: boolean }) {
  const callbacks: IntersectionObserverCallback[] = [];
  const disconnect = vi.fn();
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: reduced, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  );
  if (observer) {
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback: IntersectionObserverCallback) {
          callbacks.push(callback);
        }
        observe() {}
        disconnect = disconnect;
      },
    );
  } else {
    vi.stubGlobal('IntersectionObserver', undefined);
  }
  const animate = vi.fn(
    (_keyframes: Keyframe[], _options: KeyframeAnimationOptions): FakeAnimation => ({
      pause: vi.fn(),
      play: vi.fn(),
      cancel: vi.fn(),
    }),
  );
  Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, writable: true, value: animate });
  const view = render(createElement(TrackRecordRibbon, { weeks: WEEKS, sentence: '18 events in the last 52 weeks.' }));
  const animations = () => animate.mock.results.map((result) => result.value as FakeAnimation);
  const enter = (isIntersecting: boolean) =>
    callbacks[0]([{ isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver);
  return { view, animate, animations, enter, disconnect };
}

describe('TrackRecordRibbon', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(HTMLElement.prototype, 'animate');
  });

  it.each([
    { name: 'reduced motion', reduced: true, observer: true },
    { name: 'no IntersectionObserver', reduced: false, observer: false },
  ])('renders the final state without animating under $name', ({ reduced, observer }) => {
    const { view, animate } = setup({ reduced, observer });
    const ribbon = view.container.querySelector('[data-track-record-ribbon]');

    expect(animate).not.toHaveBeenCalled();
    expect(ribbon?.getAttribute('aria-hidden')).toBe('true');
    expect(view.container.querySelectorAll('[data-ribbon-cell]')).toHaveLength(52);
    expect(view.container.querySelectorAll('[data-week-state="conference"]')).toHaveLength(1);
    expect(view.container.querySelectorAll('[data-ribbon-light]')).toHaveLength(18);
    expect(view.container.querySelector('[style]')).toBeNull();
    expect(view.container.querySelector('p.sr-only')?.textContent).toBe('18 events in the last 52 weeks.');
    expect(view.container.querySelectorAll('ul.sr-only li')).toHaveLength(19);
  });

  it('assembles once when it first comes into view, then stays', () => {
    const { view, animate, animations, enter, disconnect } = setup({ reduced: false });

    expect(animate).toHaveBeenCalledTimes(52 + 18);
    expect(animations().every((animation) => animation.pause.mock.calls.length === 1)).toBe(true);

    enter(false);
    expect(animations().some((animation) => animation.play.mock.calls.length > 0)).toBe(false);

    enter(true);
    expect(animations().every((animation) => animation.play.mock.calls.length === 1)).toBe(true);
    expect(disconnect).toHaveBeenCalled();
    // No looping: every animation runs its single default iteration.
    expect(animate.mock.calls.every(([, options]) => options.iterations === undefined)).toBe(true);

    view.unmount();
    expect(animations().every((animation) => animation.cancel.mock.calls.length === 1)).toBe(true);
  });
});
