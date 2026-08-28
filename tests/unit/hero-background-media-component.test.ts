/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * #1182: HeroBackgroundMedia rendering contract.
 *  - Nothing configured -> renders nothing (callers keep their own background).
 *  - prefers-reduced-motion: reduce -> the <video> is never mounted; the still
 *    (poster/image) carries the hero instead.
 *  - Motion allowed on a wide viewport -> the <video> mounts, muted + looped +
 *    inline + autoplay, over the still.
 */

import { act, createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { render } from '../helpers/component-render';
import { HeroBackgroundMedia } from '@/components/hero-background-media';

/** Install a matchMedia stub whose reduce-motion answer we control. */
function setReducedMotion(reduce: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: reduce && query.includes('prefers-reduced-motion'),
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

afterEach(() => {
  // Reset viewport + matchMedia between cases.
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: 1024,
  });
  // Drop any per-test navigator.connection stub.
  Reflect.deleteProperty(navigator as object, 'connection');
});

describe('HeroBackgroundMedia (#1182)', () => {
  it('renders nothing when no media is configured', () => {
    const { container } = render(
      createElement(HeroBackgroundMedia, {
        imageUrl: null,
        videoUrl: null,
        posterUrl: null,
      })
    );
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('video')).toBeNull();
  });

  it('shows the poster still and no video under reduced motion', () => {
    setReducedMotion(true);
    const { container } = render(
      createElement(HeroBackgroundMedia, {
        imageUrl: null,
        videoUrl: 'https://cdn.example.com/hero.mp4',
        posterUrl: 'https://cdn.example.com/hero-poster.jpg',
      })
    );
    const img = container.querySelector('img');
    expect(img).not.toBeNull();
    expect(img?.getAttribute('src')).toBe('https://cdn.example.com/hero-poster.jpg');
    // Motion suppressed -> the heavy video must not be mounted at all.
    expect(container.querySelector('video')).toBeNull();
  });

  it('mounts an autoplay muted loop video on a wide viewport when motion is allowed', () => {
    setReducedMotion(false);
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 1280,
    });
    const { container } = render(
      createElement(HeroBackgroundMedia, {
        imageUrl: null,
        videoUrl: 'https://cdn.example.com/hero.mp4',
        posterUrl: 'https://cdn.example.com/hero-poster.jpg',
      })
    );
    const video = container.querySelector('video');
    expect(video).not.toBeNull();
    expect(video?.hasAttribute('autoplay')).toBe(true);
    expect(video?.hasAttribute('loop')).toBe(true);
    expect(video?.hasAttribute('playsinline')).toBe(true);
    // Muted is set both as attribute and via the ref for stubborn browsers.
    expect((video as HTMLVideoElement | null)?.muted).toBe(true);
    expect(video?.getAttribute('poster')).toBe('https://cdn.example.com/hero-poster.jpg');
    const source = video?.querySelector('source');
    expect(source?.getAttribute('src')).toBe('https://cdn.example.com/hero.mp4');
  });

  it('renders no video and no still for a video-only config under reduced motion (caller keeps its own background)', () => {
    // The condition finding #1 was about: a bare video, suppressed, with no
    // still. The component must not fabricate an empty image — it renders only
    // the scrim, so the caller's base layer (homepage starfield) shows through.
    setReducedMotion(true);
    const { container } = render(
      createElement(HeroBackgroundMedia, {
        imageUrl: null,
        videoUrl: 'https://cdn.example.com/hero.mp4',
        posterUrl: null,
      })
    );
    expect(container.querySelector('video')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
  });

  it('unmounts the video when the connection later degrades to 2g mid-session', () => {
    setReducedMotion(false);
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 1280,
    });
    // Emitter-style connection stub we can mutate + fire.
    const listeners: Record<string, (() => void) | undefined> = {};
    const connection = {
      effectiveType: '4g',
      saveData: false,
      addEventListener: (type: string, listener: () => void) => {
        listeners[type] = listener;
      },
      removeEventListener: (type: string) => {
        listeners[type] = undefined;
      },
    };
    Object.defineProperty(navigator, 'connection', {
      configurable: true,
      value: connection,
    });

    const { container } = render(
      createElement(HeroBackgroundMedia, {
        imageUrl: 'https://cdn.example.com/hero.jpg',
        videoUrl: 'https://cdn.example.com/hero.mp4',
        posterUrl: null,
      })
    );
    // Fast connection + wide viewport + motion allowed -> video mounted.
    expect(container.querySelector('video')).not.toBeNull();

    // Degrade to 2g and fire the connection 'change' the component subscribed to.
    act(() => {
      connection.effectiveType = '2g';
      listeners.change?.();
    });
    expect(container.querySelector('video')).toBeNull();
    // The still image remains, so the hero is never blank.
    expect(container.querySelector('img')).not.toBeNull();
  });

  it('suppresses the video on a narrow (mobile) viewport, keeping the still', () => {
    setReducedMotion(false);
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 390,
    });
    const { container } = render(
      createElement(HeroBackgroundMedia, {
        imageUrl: 'https://cdn.example.com/hero.jpg',
        videoUrl: 'https://cdn.example.com/hero.mp4',
        posterUrl: null,
      })
    );
    expect(container.querySelector('video')).toBeNull();
    const img = container.querySelector('img');
    expect(img?.getAttribute('src')).toBe('https://cdn.example.com/hero.jpg');
  });
});
