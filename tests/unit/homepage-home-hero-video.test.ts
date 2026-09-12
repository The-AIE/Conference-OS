/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';
import { HomeHeroVideo } from '@/components/homepage/home-hero-video';

const VIDEO = 'https://cdn.example.com/sizzle.mp4';
const POSTER = '/brand/hero-poster.webp';

function setMedia({ reduce, wide }: { reduce: boolean; wide: boolean }) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: query.includes('prefers-reduced-motion')
        ? reduce
        : query.includes('min-width')
          ? wide
          : false,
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

function mount() {
  return render(createElement(HomeHeroVideo, { videoUrl: VIDEO, posterUrl: POSTER }));
}

let play: ReturnType<typeof vi.fn<() => Promise<void>>>;
let pause: ReturnType<typeof vi.fn<() => void>>;

beforeEach(() => {
  play = vi.fn<() => Promise<void>>(() => Promise.resolve());
  pause = vi.fn<() => void>();
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(play);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(pause);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('HomeHeroVideo (#1983)', () => {
  it('mounts no video and no control under reduced motion', () => {
    setMedia({ reduce: true, wide: true });
    const { container } = mount();
    expect(container.querySelector('video')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(play).not.toHaveBeenCalled();
  });

  it('mounts no video on a narrow viewport', () => {
    setMedia({ reduce: false, wide: false });
    expect(mount().container.querySelector('video')).toBeNull();
  });

  it('starts a muted looping inline video from script, without the autoplay attribute', async () => {
    setMedia({ reduce: false, wide: true });
    const { container } = mount();
    await act(async () => {});
    const video = container.querySelector('video');
    expect(video).not.toBeNull();
    expect(video?.hasAttribute('autoplay')).toBe(false);
    expect(video?.muted).toBe(true);
    expect(video?.hasAttribute('loop')).toBe(true);
    expect(video?.hasAttribute('playsinline')).toBe(true);
    expect(video?.getAttribute('poster')).toBe(POSTER);
    expect(video?.querySelector('source')?.getAttribute('src')).toBe(VIDEO);
    expect(video?.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(play).toHaveBeenCalledTimes(1);
  });

  it('offers a named pause control that pauses and resumes', async () => {
    setMedia({ reduce: false, wide: true });
    mount();
    await act(async () => {});
    const pauseButton = screen.getByRole('button', { name: 'Pause motion' });
    expect(pauseButton.getAttribute('aria-pressed')).toBe('false');

    await act(async () => pauseButton.click());
    expect(pause).toHaveBeenCalledTimes(1);
    const resumeButton = screen.getByRole('button', { name: 'Resume motion' });
    expect(resumeButton.getAttribute('aria-pressed')).toBe('true');

    await act(async () => resumeButton.click());
    expect(play).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: 'Pause motion' })).toBeTruthy();
  });

  it('shows the resume state when the browser blocks playback', async () => {
    setMedia({ reduce: false, wide: true });
    play.mockImplementation(() => Promise.reject(new Error('NotAllowedError')));
    mount();
    await act(async () => {});
    expect(screen.getByRole('button', { name: 'Resume motion' })).toBeTruthy();
  });
});
