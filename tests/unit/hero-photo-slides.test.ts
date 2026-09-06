/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { act, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';
import {
  HERO_PHOTO_SLIDE_INTERVAL_MS,
  HeroPhotoSlides,
} from '@/components/hero-photo-slides';
import { HeroBackgroundMedia } from '@/components/hero-background-media';
import {
  MAX_HERO_PHOTO_SLIDES,
  parseHeroPhotoSlides,
} from '@/lib/homepage-hero-slides';

const slides = [
  {
    imageUrl: 'https://cdn.example.test/arrival.webp',
    alt: 'Attendees arriving at the conference',
  },
  {
    imageUrl: '/uploads/keynote.jpg',
    alt: 'A keynote speaker on stage',
  },
  {
    imageUrl: 'https://cdn.example.test/workshop.png',
    alt: 'Participants collaborating in a workshop',
  },
] as const;

function installReducedMotion(initial: boolean) {
  let matches = initial;
  const listeners = new Set<() => void>();
  const query = {
    get matches() {
      return matches;
    },
    media: '(prefers-reduced-motion: reduce)',
    onchange: null,
    addEventListener: (_type: string, listener: () => void) => {
      listeners.add(listener);
    },
    removeEventListener: (_type: string, listener: () => void) => {
      listeners.delete(listener);
    },
    addListener: (listener: () => void) => listeners.add(listener),
    removeListener: (listener: () => void) => listeners.delete(listener),
    dispatchEvent: () => false,
  };
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn(() => query),
  });

  return {
    set(next: boolean) {
      matches = next;
      act(() => {
        for (const listener of listeners) listener();
      });
    },
    listenerCount: () => listeners.size,
  };
}

function activeImage(container: HTMLElement): HTMLImageElement | null {
  return container.querySelector('img:not([aria-hidden="true"])');
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('parseHeroPhotoSlides', () => {
  it('accepts only the own slides array and normalizes the existing organization-image URL shapes', () => {
    const config = Object.assign(
      Object.create({ slides: [{ imageUrl: '/inherited.jpg', alt: 'No' }] }),
      {
        slides: [
          { imageUrl: '  /uploads/arrival.webp  ', alt: '  Arrival hall  ' },
          {
            imageUrl: 'images.example.test/keynote.jpg',
            alt: 'Keynote',
          },
        ],
        unknown: 'ignored',
      },
    ) as Record<string, unknown>;

    expect(parseHeroPhotoSlides(config)).toEqual([
      { imageUrl: '/uploads/arrival.webp', alt: 'Arrival hall' },
      { imageUrl: 'https://images.example.test/keynote.jpg', alt: 'Keynote' },
    ]);
    expect(
      parseHeroPhotoSlides(
        Object.create({ slides: config.slides }) as Record<string, unknown>,
      ),
    ).toEqual([]);
  });

  it('caps the configured array at eight entries without reading a ninth item', () => {
    const configured = Array.from(
      { length: MAX_HERO_PHOTO_SLIDES },
      (_, index) => ({
        imageUrl: `/uploads/slide-${index + 1}.jpg`,
        alt: `Slide ${index + 1}`,
      }),
    );
    const ninth = vi.fn(() => ({
      imageUrl: '/uploads/slide-9.jpg',
      alt: 'Slide 9',
    }));
    Object.defineProperty(configured, MAX_HERO_PHOTO_SLIDES, {
      configurable: true,
      enumerable: true,
      get: ninth,
    });

    const parsed = parseHeroPhotoSlides({ slides: configured });

    expect(parsed).toHaveLength(MAX_HERO_PHOTO_SLIDES);
    expect(parsed.at(-1)?.alt).toBe('Slide 8');
    expect(ninth).not.toHaveBeenCalled();
  });

  it('drops malformed and unsafe entries without throwing or inventing copy', () => {
    const throwingEntry = Object.create(null) as Record<string, unknown>;
    Object.defineProperty(throwingEntry, 'imageUrl', {
      enumerable: true,
      get() {
        throw new Error('hostile getter');
      },
    });
    throwingEntry.alt = 'Never read';

    const config = {
      slides: [
        throwingEntry,
        null,
        [],
        {},
        { imageUrl: '', alt: 'Missing image' },
        { imageUrl: 'data:image/png;base64,abc', alt: 'Inline data' },
        { imageUrl: 'javascript:alert(1)', alt: 'Script' },
        { imageUrl: '//evil.example.test/image.jpg', alt: 'Protocol relative' },
      ],
    };

    expect(() => parseHeroPhotoSlides(config)).not.toThrow();
    expect(parseHeroPhotoSlides(config)).toEqual([]);
    expect(
      parseHeroPhotoSlides({
        slides: [
          { imageUrl: '/uploads/no-alt.jpg' },
          { imageUrl: '/uploads/wrong-alt.jpg', alt: 42 },
        ],
      }),
    ).toEqual([]);
    expect(parseHeroPhotoSlides({ slides: 'not-an-array' })).toEqual([]);
    expect(
      parseHeroPhotoSlides(null as unknown as Record<string, unknown>),
    ).toEqual([]);
  });

  it('rejects backslash authority confusion while preserving encoded site paths', () => {
    expect(
      parseHeroPhotoSlides({
        slides: [
          {
            imageUrl: '/\\evil.example.test/authority.jpg',
            alt: 'Must not render',
          },
          {
            imageUrl: 'https:\\\\evil.example.test/authority.jpg',
            alt: 'Must not normalize',
          },
          {
            imageUrl: '/\n/evil.example.test/authority.jpg',
            alt: 'Stripped controls must not change authority',
          },
          {
            imageUrl: '/%5cbrand/encoded-backslash.jpg',
            alt: 'Encoded backslash stays in a same-origin path',
          },
          {
            imageUrl: '/%0Abrand/encoded-line-feed.jpg',
            alt: 'Encoded line feed stays in a same-origin path',
          },
        ],
      }),
    ).toEqual([
      {
        imageUrl: '/%5cbrand/encoded-backslash.jpg',
        alt: 'Encoded backslash stays in a same-origin path',
      },
      {
        imageUrl: '/%0Abrand/encoded-line-feed.jpg',
        alt: 'Encoded line feed stays in a same-origin path',
      },
    ]);
  });
});

describe('HeroPhotoSlides', () => {
  it('renders nothing for the empty config so the existing hero path stays untouched', () => {
    installReducedMotion(false);
    const { container } = render(
      createElement(HeroPhotoSlides, { slides: [] }),
    );

    expect(container.innerHTML).toBe('');
  });

  it('renders the first slide as the no-JS frame with later slides hidden', () => {
    const html = renderToStaticMarkup(
      createElement(HeroPhotoSlides, { slides }),
    );

    expect(html).toContain(`src="${slides[0].imageUrl}"`);
    expect(html).toContain(`alt="${slides[0].alt}"`);
    expect(html).toContain('opacity-100');
    expect(html.match(/<img/g)).toHaveLength(3);
    expect(html.match(/<img[^>]*aria-hidden="true"/g)).toHaveLength(2);
    expect(html.match(/opacity-0/g)).toHaveLength(2);
  });

  it('crossfades on the fixed interval while motion is allowed', () => {
    vi.useFakeTimers();
    installReducedMotion(false);
    const { container } = render(createElement(HeroPhotoSlides, { slides }));

    expect(activeImage(container)?.getAttribute('src')).toBe(slides[0].imageUrl);

    void act(() => vi.advanceTimersByTime(HERO_PHOTO_SLIDE_INTERVAL_MS));
    expect(activeImage(container)?.getAttribute('src')).toBe(slides[1].imageUrl);
    expect(activeImage(container)?.getAttribute('alt')).toBe(slides[1].alt);

    void act(() =>
      vi.advanceTimersByTime(HERO_PHOTO_SLIDE_INTERVAL_MS * 2),
    );
    expect(activeImage(container)?.getAttribute('src')).toBe(slides[0].imageUrl);
  });

  it('stays stable while manually paused and resumes on demand', () => {
    vi.useFakeTimers();
    installReducedMotion(false);
    const { container } = render(createElement(HeroPhotoSlides, { slides }));

    const pause = screen.getByRole('button', { name: 'Pause motion' });
    const controlledId = pause.getAttribute('aria-controls');
    expect(pause.getAttribute('aria-pressed')).toBe('false');
    expect(pause.getAttribute('aria-label')).toBeNull();
    expect(pause.textContent).toBe('Pause motion');
    expect(pause.getAttribute('type')).toBe('button');
    expect(controlledId).not.toBeNull();
    expect(document.getElementById(controlledId ?? '')).not.toBeNull();

    fireEvent.click(pause);
    const resume = screen.getByRole('button', { name: 'Resume motion' });
    expect(resume.getAttribute('aria-pressed')).toBe('true');
    expect(resume.textContent).toBe('Resume motion');

    void act(() => vi.advanceTimersByTime(HERO_PHOTO_SLIDE_INTERVAL_MS));
    expect(activeImage(container)?.getAttribute('src')).toBe(slides[0].imageUrl);

    fireEvent.click(resume);
    void act(() => vi.advanceTimersByTime(HERO_PHOTO_SLIDE_INTERVAL_MS));
    expect(activeImage(container)?.getAttribute('src')).toBe(slides[1].imageUrl);
  });

  it('omits a motion control and timer for a single still photo', () => {
    vi.useFakeTimers();
    installReducedMotion(false);
    const interval = vi.spyOn(window, 'setInterval');
    render(createElement(HeroPhotoSlides, { slides: slides.slice(0, 1) }));

    expect(screen.queryByRole('button')).toBeNull();
    expect(interval).not.toHaveBeenCalled();
  });

  it('stays on the first frame when reduced motion is already requested', () => {
    vi.useFakeTimers();
    installReducedMotion(true);
    const interval = vi.spyOn(window, 'setInterval');
    const { container } = render(createElement(HeroPhotoSlides, { slides }));

    void act(() =>
      vi.advanceTimersByTime(HERO_PHOTO_SLIDE_INTERVAL_MS * 3),
    );

    expect(activeImage(container)?.getAttribute('src')).toBe(slides[0].imageUrl);
    expect(interval).not.toHaveBeenCalled();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('stops on the current frame while reduced motion is live and resumes only after it clears', () => {
    vi.useFakeTimers();
    const motion = installReducedMotion(false);
    const { container } = render(createElement(HeroPhotoSlides, { slides }));

    expect(screen.getByRole('button', { name: 'Pause motion' })).not.toBeNull();

    void act(() => vi.advanceTimersByTime(HERO_PHOTO_SLIDE_INTERVAL_MS));
    expect(activeImage(container)?.getAttribute('src')).toBe(slides[1].imageUrl);

    motion.set(true);
    expect(screen.queryByRole('button')).toBeNull();
    void act(() =>
      vi.advanceTimersByTime(HERO_PHOTO_SLIDE_INTERVAL_MS * 3),
    );

    expect(activeImage(container)?.getAttribute('src')).toBe(slides[1].imageUrl);

    motion.set(false);
    expect(screen.getByRole('button', { name: 'Pause motion' })).not.toBeNull();
    void act(() => vi.advanceTimersByTime(HERO_PHOTO_SLIDE_INTERVAL_MS));
    expect(activeImage(container)?.getAttribute('src')).toBe(slides[2].imageUrl);
  });

  it('cleans up its timer and media-query subscription on unmount', () => {
    vi.useFakeTimers();
    const motion = installReducedMotion(false);
    const clearInterval = vi.spyOn(window, 'clearInterval');
    const { unmount } = render(createElement(HeroPhotoSlides, { slides }));

    expect(motion.listenerCount()).toBe(1);
    unmount();

    expect(clearInterval).toHaveBeenCalledTimes(1);
    expect(motion.listenerCount()).toBe(0);
  });
});

describe('unified hero motion control', () => {
  it('renders stable video no-JS markup without mounting motion or its control', () => {
    const html = renderToStaticMarkup(
      createElement(HeroBackgroundMedia, {
        imageUrl: 'https://cdn.example.test/hero.jpg',
        videoUrl: 'https://cdn.example.test/hero.mp4',
      }),
    );

    expect(html).toContain('src="https://cdn.example.test/hero.jpg"');
    expect(html).not.toContain('<video');
    expect(html).not.toContain('Pause motion');
    expect(html).not.toContain('Resume motion');
  });

  it('pauses a video on its current frame and exposes the visible action in its accessible name', async () => {
    const pause = vi
      .spyOn(HTMLMediaElement.prototype, 'pause')
      .mockImplementation(() => undefined);
    const play = vi
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockResolvedValue(undefined);
    installReducedMotion(false);
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 1280,
    });

    const { container } = render(
      createElement(HeroBackgroundMedia, {
        imageUrl: 'https://cdn.example.test/hero.jpg',
        videoUrl: 'https://cdn.example.test/hero.mp4',
      }),
    );
    const video = container.querySelector('video');
    expect(video).not.toBeNull();
    if (!video) throw new Error('Expected video motion source');
    Object.defineProperty(video, 'currentTime', {
      configurable: true,
      writable: true,
      value: 12,
    });

    const control = screen.getByRole('button', { name: 'Pause motion' });
    const controlledId = control.getAttribute('aria-controls');
    expect(control.textContent).toBe('Pause motion');
    expect(control.getAttribute('aria-label')).toBeNull();
    expect(control.getAttribute('aria-pressed')).toBe('false');
    expect(document.getElementById(controlledId ?? '')?.contains(video)).toBe(
      true,
    );
    control.focus();
    expect(document.activeElement).toBe(control);

    fireEvent.click(control);
    expect(pause).toHaveBeenCalledTimes(1);
    expect(container.querySelector('video')).toBe(video);
    expect(video.currentTime).toBe(12);
    expect(screen.getByRole('button', { name: 'Resume motion' })).toBe(control);
    expect(control.textContent).toBe('Resume motion');
    expect(control.getAttribute('aria-pressed')).toBe('true');

    await act(async () => {
      fireEvent.click(control);
      await Promise.resolve();
    });
    expect(play).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Pause motion' })).toBe(control);
    expect(control.textContent).toBe('Pause motion');
    expect(control.getAttribute('aria-pressed')).toBe('false');
  });

  it('keeps reporting paused state when an async video resume is rejected', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(
      () => undefined,
    );
    let rejectPlayback: ((reason?: unknown) => void) | undefined;
    const playback = new Promise<void>((_resolve, reject) => {
      rejectPlayback = reject;
    });
    const play = vi
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockReturnValue(playback);
    installReducedMotion(false);
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 1280,
    });

    render(
      createElement(HeroBackgroundMedia, {
        imageUrl: 'https://cdn.example.test/hero.jpg',
        videoUrl: 'https://cdn.example.test/hero.mp4',
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Pause motion' }));
    const resume = screen.getByRole('button', { name: 'Resume motion' });
    fireEvent.click(resume);
    expect(play).toHaveBeenCalledTimes(1);
    expect(resume.getAttribute('aria-pressed')).toBe('true');

    await act(async () => {
      rejectPlayback?.(new Error('Autoplay denied'));
      await playback.catch(() => undefined);
    });

    expect(screen.getByRole('button', { name: 'Resume motion' })).toBe(resume);
    expect(resume.getAttribute('aria-pressed')).toBe('true');
  });

  it('accepts a legacy void video play result without throwing or staying paused', () => {
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(
      () => undefined,
    );
    const play = vi
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockImplementation(() => undefined as never);
    installReducedMotion(false);
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 1280,
    });

    render(
      createElement(HeroBackgroundMedia, {
        imageUrl: 'https://cdn.example.test/hero.jpg',
        videoUrl: 'https://cdn.example.test/hero.mp4',
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Pause motion' }));
    fireEvent.click(screen.getByRole('button', { name: 'Resume motion' }));

    expect(play).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole('button', { name: 'Pause motion' }).getAttribute(
        'aria-pressed',
      ),
    ).toBe('false');
  });

  it('starts on the video still and stops active video motion on a live preference change', () => {
    const motion = installReducedMotion(true);
    const connectionListeners = new Set<() => void>();
    Object.defineProperty(navigator, 'connection', {
      configurable: true,
      value: {
        effectiveType: '4g',
        saveData: false,
        addEventListener: (_type: string, listener: () => void) => {
          connectionListeners.add(listener);
        },
        removeEventListener: (_type: string, listener: () => void) => {
          connectionListeners.delete(listener);
        },
      },
    });
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 1280,
    });
    const { container, unmount } = render(
      createElement(HeroBackgroundMedia, {
        imageUrl: 'https://cdn.example.test/hero.jpg',
        videoUrl: 'https://cdn.example.test/hero.mp4',
      }),
    );

    expect(container.querySelector('img')?.getAttribute('src')).toBe(
      'https://cdn.example.test/hero.jpg',
    );
    expect(container.querySelector('video')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Pause motion' })).toBeNull();

    motion.set(false);
    expect(container.querySelector('video')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Pause motion' })).not.toBeNull();

    motion.set(true);
    expect(container.querySelector('video')).toBeNull();
    expect(container.querySelector('img')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Pause motion' })).toBeNull();

    expect(motion.listenerCount()).toBe(1);
    expect(connectionListeners.size).toBe(1);
    unmount();
    expect(motion.listenerCount()).toBe(0);
    expect(connectionListeners.size).toBe(0);
  });
});
