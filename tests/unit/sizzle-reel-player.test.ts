/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createElement } from 'react';
import { fireEvent } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { render, screen } from '../helpers/component-render';
import { SizzleReelPlayer } from '@/components/sizzle-reel-player';

const VIDEO = 'https://abc123.public.blob.vercel-storage.com/sizzle.mp4';
const POSTER = 'https://cdn.example.com/poster.jpg';

function mount(videoUrl = VIDEO, playInline = true) {
  return render(
    createElement(SizzleReelPlayer, { videoUrl, posterUrl: POSTER, frameClassName: 'frame', playInline }),
  );
}

describe('SizzleReelPlayer', () => {
  it('shows a same-tab link to the file before play and loads no video', () => {
    const { container } = mount();
    const link = screen.getByRole('link', { name: 'Play sizzle reel' });
    expect(link.getAttribute('href')).toBe(VIDEO);
    expect(link.getAttribute('target')).toBeNull();
    expect(container.querySelector('video')).toBeNull();
  });

  it('plays inline on click instead of navigating away', () => {
    const { container } = mount();
    const link = screen.getByRole('link', { name: 'Play sizzle reel' });
    const notCancelled = fireEvent.click(link);
    expect(notCancelled).toBe(false);
    const video = container.querySelector('video');
    expect(video?.getAttribute('src')).toBe(VIDEO);
    expect(video?.getAttribute('poster')).toBe(POSTER);
    expect(video?.hasAttribute('controls')).toBe(true);
    expect(video?.hasAttribute('playsinline')).toBe(true);
    expect((video as HTMLVideoElement | null)?.autoplay).toBe(true);
    expect(screen.queryByRole('link', { name: 'Play sizzle reel' })).toBeNull();
  });

  it('offers a same-tab link to the file if the video fails to load', () => {
    const { container } = mount();
    fireEvent.click(screen.getByRole('link', { name: 'Play sizzle reel' }));
    fireEvent.error(container.querySelector('video')!);
    const fallback = screen.getByRole('link', { name: 'Open the video' });
    expect(fallback.getAttribute('href')).toBe(VIDEO);
    expect(fallback.getAttribute('target')).toBeNull();
  });

  it('leaves modified clicks to the browser', () => {
    const { container } = mount();
    const link = screen.getByRole('link', { name: 'Play sizzle reel' });
    expect(fireEvent.click(link, { metaKey: true })).toBe(true);
    expect(container.querySelector('video')).toBeNull();
  });

  it('keeps the new-tab link when the server says CSP media-src does not allow the URL', () => {
    const { container } = mount('https://cdn.example.com/sizzle.mp4', false);
    const link = screen.getByRole('link', { name: 'Play sizzle reel (opens in a new tab)' });
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(fireEvent.click(link)).toBe(true);
    expect(container.querySelector('video')).toBeNull();
  });
});
