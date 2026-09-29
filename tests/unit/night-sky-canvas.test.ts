/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fireEvent } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';
import {
  AmbientNightSky,
  NightSkyCanvas,
} from '@/components/night-sky-canvas';
import { SpaceHeroBg } from '@/components/space-hero-bg';

type RafCallback = FrameRequestCallback;

class IntersectionObserverHarness {
  static instances: IntersectionObserverHarness[] = [];

  readonly observe = vi.fn();
  readonly disconnect = vi.fn();

  constructor(
    private readonly callback: IntersectionObserverCallback,
  ) {
    IntersectionObserverHarness.instances.push(this);
  }

  trigger(isIntersecting: boolean) {
    this.callback(
      [{ isIntersecting } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver,
    );
  }
}

class ResizeObserverHarness {
  static instances: ResizeObserverHarness[] = [];

  readonly observe = vi.fn();
  readonly disconnect = vi.fn();

  constructor(private readonly callback: ResizeObserverCallback) {
    ResizeObserverHarness.instances.push(this);
  }

  trigger() {
    this.callback([], this as unknown as ResizeObserver);
  }
}

function createCanvasContext(): CanvasRenderingContext2D {
  const gradient = { addColorStop: vi.fn() };
  return {
    arc: vi.fn(),
    beginPath: vi.fn(),
    clearRect: vi.fn(),
    createRadialGradient: vi.fn(() => gradient),
    drawImage: vi.fn(),
    fill: vi.fn(),
    fillRect: vi.fn(),
    lineTo: vi.fn(),
    moveTo: vi.fn(),
    setTransform: vi.fn(),
    stroke: vi.fn(),
    fillStyle: '',
    filter: '',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    lineCap: 'butt',
    lineJoin: 'miter',
    lineWidth: 1,
    shadowBlur: 0,
    shadowColor: '',
    strokeStyle: '',
  } as unknown as CanvasRenderingContext2D;
}

function installMotionPreference(initiallyReduced = false) {
  let reduced = initiallyReduced;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  const query = {
    get matches() {
      return reduced;
    },
    media: '(prefers-reduced-motion: reduce)',
    onchange: null,
    addEventListener: vi.fn((_type: string, listener: (event: MediaQueryListEvent) => void) => {
      listeners.add(listener);
    }),
    removeEventListener: vi.fn((_type: string, listener: (event: MediaQueryListEvent) => void) => {
      listeners.delete(listener);
    }),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  } as unknown as MediaQueryList;

  vi.stubGlobal('matchMedia', vi.fn(() => query));

  return {
    listenerCount: () => listeners.size,
    set(reduce: boolean) {
      reduced = reduce;
      const event = { matches: reduce, media: query.media } as MediaQueryListEvent;
      for (const listener of [...listeners]) listener(event);
    },
  };
}

let rafCallbacks: Map<number, RafCallback>;
let nextRafId: number;
let requestAnimationFrameSpy: ReturnType<typeof vi.fn>;
let cancelAnimationFrameSpy: ReturnType<typeof vi.fn>;
let getContextSpy: ReturnType<typeof vi.spyOn>;
let widthSpy: ReturnType<typeof vi.spyOn>;
let heightSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  rafCallbacks = new Map();
  nextRafId = 1;
  IntersectionObserverHarness.instances = [];
  ResizeObserverHarness.instances = [];

  requestAnimationFrameSpy = vi.fn((callback: RafCallback) => {
    const id = nextRafId++;
    rafCallbacks.set(id, callback);
    return id;
  });
  cancelAnimationFrameSpy = vi.fn((id: number) => {
    rafCallbacks.delete(id);
  });

  vi.stubGlobal('requestAnimationFrame', requestAnimationFrameSpy);
  vi.stubGlobal('cancelAnimationFrame', cancelAnimationFrameSpy);
  vi.stubGlobal(
    'IntersectionObserver',
    IntersectionObserverHarness as unknown as typeof IntersectionObserver,
  );
  vi.stubGlobal(
    'ResizeObserver',
    ResizeObserverHarness as unknown as typeof ResizeObserver,
  );
  installMotionPreference(false);

  getContextSpy = vi
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockImplementation(() => createCanvasContext());
  widthSpy = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
  heightSpy = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400);
});

afterEach(() => {
  getContextSpy.mockRestore();
  widthSpy.mockRestore();
  heightSpy.mockRestore();
  vi.unstubAllGlobals();
});

function visibleObserver(): IntersectionObserverHarness {
  const observer = IntersectionObserverHarness.instances.at(-1);
  if (!observer) throw new Error('NightSkyCanvas did not install IntersectionObserver');
  return observer;
}

function runNextAnimationFrame(now = 16) {
  const next = rafCallbacks.entries().next().value as
    | [number, RafCallback]
    | undefined;
  if (!next) throw new Error('No pending animation frame');
  const [id, callback] = next;
  rafCallbacks.delete(id);
  callback(now);
}

describe('AmbientNightSky per-section opt-in (#1836)', () => {
  it('keeps bare canvases control-free while the shared SpaceHeroBg is controlled', () => {
    const view = render(createElement(NightSkyCanvas));
    expect(view.container.querySelector('canvas')).not.toBeNull();
    expect(screen.queryByRole('button')).toBeNull();

    view.rerender(createElement(SpaceHeroBg));
    const canvas = view.container.querySelector('canvas');
    const button = screen.getByRole('button', { name: 'Pause animation' });
    expect(canvas).not.toBeNull();
    expect(canvas?.getAttribute('aria-hidden')).toBe('true');
    expect(button.getAttribute('aria-controls')).toBe(canvas?.id);
    expect(button.getAttribute('aria-pressed')).toBe('false');
    expect(button.className).toContain('left-4');
    expect(button.className).not.toContain('right-4');
  });

  it('is off by default and mounts the controlled decorative canvas only when enabled', () => {
    const view = render(createElement(AmbientNightSky));
    expect(view.container.querySelector('canvas')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();

    view.rerender(createElement(AmbientNightSky, { enabled: true }));

    const canvas = view.container.querySelector('canvas');
    const button = screen.getByRole('button', { name: 'Pause animation' });
    expect(canvas).not.toBeNull();
    expect(canvas?.getAttribute('aria-hidden')).toBe('true');
    expect(button.getAttribute('aria-controls')).toBe(canvas?.id);
    expect(button.getAttribute('aria-pressed')).toBe('false');
    expect(button.className).toContain('right-4');
  });
});

describe('SpaceHeroBg motion control (#1929)', () => {
  it('persists manual pause through offscreen and live reduced-motion changes', () => {
    const motion = installMotionPreference(false);
    render(createElement(SpaceHeroBg));
    const observer = visibleObserver();

    act(() => observer.trigger(true));
    expect(rafCallbacks.size).toBe(1);

    fireEvent.click(screen.getByRole('button', { name: 'Pause animation' }));
    expect(rafCallbacks.size).toBe(0);
    expect(
      screen.getByRole('button', { name: 'Resume animation' })
        .getAttribute('aria-pressed'),
    ).toBe('true');

    act(() => {
      observer.trigger(false);
      observer.trigger(true);
      motion.set(true);
      motion.set(false);
    });
    expect(rafCallbacks.size).toBe(0);

    fireEvent.click(screen.getByRole('button', { name: 'Resume animation' }));
    expect(rafCallbacks.size).toBe(1);
  });

  it('keeps page content and the accessible control in static markup at every public call path', () => {
    const html = renderToStaticMarkup(
      createElement(
        'main',
        null,
        createElement('h1', null, 'Conference details'),
        createElement(SpaceHeroBg),
      ),
    );
    const canvasId = html.match(/<canvas id="([^"]+)"/)?.[1];

    expect(html).toContain('Conference details');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('Pause animation');
    expect(html).toContain('aria-pressed="false"');
    expect(canvasId).toBeTruthy();
    expect(html).toContain(`aria-controls="${canvasId}"`);

    const homepageSource = readFileSync(
      join(process.cwd(), 'src/components/homepage-renderers.tsx'),
      'utf8',
    );
    const eventHeroSource = readFileSync(
      join(
        process.cwd(),
        'src/app/(public)/events/[eventSlug]/components/landing-sections/hero.tsx',
      ),
      'utf8',
    );

    const featuredHeroSource = readFileSync(
      join(process.cwd(), 'src/components/homepage/featured-event-hero.tsx'),
      'utf8',
    );
    // #2104 moved the composed HERO out of homepage-renderers. The starfield
    // call moved with it; the other two public backgrounds stayed.
    expect(homepageSource.match(/<SpaceHeroBg\b/g)).toHaveLength(2);
    expect(featuredHeroSource.match(/<SpaceHeroBg\b/g)).toHaveLength(1);
    expect(featuredHeroSource).not.toContain('NightSkyCanvas');
    expect(eventHeroSource.match(/<SpaceHeroBg\b/g)).toHaveLength(1);
    expect(homepageSource).not.toContain('NightSkyCanvas');
    expect(eventHeroSource).not.toContain('NightSkyCanvas');
  });
});

describe('NightSkyCanvas motion controller (#1836)', () => {
  it('keeps one RAF, persists a manual pause across offscreen transitions, and resumes on demand', () => {
    render(createElement(NightSkyCanvas, { showMotionControl: true }));
    const observer = visibleObserver();

    act(() => observer.trigger(true));
    expect(rafCallbacks.size).toBe(1);
    expect(requestAnimationFrameSpy).toHaveBeenCalledTimes(1);

    act(() => runNextAnimationFrame());
    expect(rafCallbacks.size).toBe(1);
    expect(requestAnimationFrameSpy).toHaveBeenCalledTimes(2);

    act(() => observer.trigger(true));
    expect(rafCallbacks.size).toBe(1);
    expect(requestAnimationFrameSpy).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: 'Pause animation' }));
    expect(rafCallbacks.size).toBe(0);
    expect(cancelAnimationFrameSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Resume animation' }).getAttribute('aria-pressed')).toBe('true');

    act(() => {
      observer.trigger(false);
      observer.trigger(true);
    });
    expect(rafCallbacks.size).toBe(0);
    expect(requestAnimationFrameSpy).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: 'Resume animation' }));
    expect(rafCallbacks.size).toBe(1);
    expect(requestAnimationFrameSpy).toHaveBeenCalledTimes(3);
  });

  it('starts still when reduced motion is already set and begins only after it clears', () => {
    const motion = installMotionPreference(true);
    render(createElement(NightSkyCanvas, { showMotionControl: true }));
    const observer = visibleObserver();

    act(() => observer.trigger(true));
    expect(rafCallbacks.size).toBe(0);
    expect(requestAnimationFrameSpy).not.toHaveBeenCalled();

    act(() => motion.set(false));
    expect(rafCallbacks.size).toBe(1);
    expect(requestAnimationFrameSpy).toHaveBeenCalledTimes(1);
  });

  it('stops immediately for live reduced motion and restarts only when visible and not manually paused', () => {
    const motion = installMotionPreference(false);
    render(createElement(NightSkyCanvas, { showMotionControl: true }));
    const observer = visibleObserver();

    act(() => observer.trigger(true));
    expect(rafCallbacks.size).toBe(1);
    expect(motion.listenerCount()).toBe(1);

    act(() => motion.set(true));
    expect(rafCallbacks.size).toBe(0);

    act(() => {
      observer.trigger(false);
      observer.trigger(true);
    });
    expect(rafCallbacks.size).toBe(0);

    fireEvent.click(screen.getByRole('button', { name: 'Pause animation' }));
    act(() => motion.set(false));
    expect(rafCallbacks.size).toBe(0);

    fireEvent.click(screen.getByRole('button', { name: 'Resume animation' }));
    expect(rafCallbacks.size).toBe(1);
  });

  it('cleans up observers, listeners, timers, and stale callbacks across adversarial remounts', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const motion = installMotionPreference(false);
      const view = render(createElement(NightSkyCanvas, {
        seed: 42,
        showMotionControl: true,
      }));
      const firstObserver = visibleObserver();

      act(() => firstObserver.trigger(true));
      const firstRaf = [...rafCallbacks.values()][0];
      expect(firstRaf).toBeTypeOf('function');

      view.rerender(createElement(NightSkyCanvas, {
        seed: 99,
        showMotionControl: true,
      }));
      const secondObserver = visibleObserver();
      expect(firstObserver.disconnect).toHaveBeenCalledTimes(1);
      expect(ResizeObserverHarness.instances[0]?.disconnect).toHaveBeenCalledTimes(1);
      expect(rafCallbacks.size).toBe(0);
      expect(motion.listenerCount()).toBe(1);

      act(() => {
        firstObserver.trigger(true);
        firstRaf?.(16);
      });
      expect(rafCallbacks.size).toBe(0);

      act(() => {
        secondObserver.trigger(true);
        ResizeObserverHarness.instances[1]?.trigger();
      });
      expect(rafCallbacks.size).toBe(1);
      expect(vi.getTimerCount()).toBe(1);

      view.unmount();
      expect(rafCallbacks.size).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
      expect(secondObserver.disconnect).toHaveBeenCalledTimes(1);
      expect(ResizeObserverHarness.instances[1]?.disconnect).toHaveBeenCalledTimes(1);
      expect(motion.listenerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
