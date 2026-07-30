/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Follow-up to #915/#922: youtubeVideoId/vimeoVideoId extraction is not
 * exported, so this exercises the security-relevant behavior through the
 * public component — a well-formed URL embeds via youtube-nocookie/vimeo,
 * and anything that doesn't extract to a clean, validated id falls back to
 * the safe external-link affordance rather than ever building an iframe
 * `src` out of unvalidated characters.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SessionRecordingEmbed } from '../../src/components/session-recording-embed';

describe('SessionRecordingEmbed video-id validation', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function render(url: string) {
    await act(async () => {
      root.render(
        createElement(SessionRecordingEmbed, { url, title: 'Test session' })
      );
    });
  }

  it('embeds a well-formed youtube.com URL via the nocookie host with the exact 11-char id', async () => {
    await render('https://www.youtube.com/watch?v=aircAruvnKk');
    const iframe = container.querySelector('iframe');
    expect(iframe?.src).toBe(
      'https://www.youtube-nocookie.com/embed/aircAruvnKk'
    );
  });

  it('embeds a well-formed youtu.be short URL', async () => {
    await render('https://youtu.be/aircAruvnKk?si=abc');
    const iframe = container.querySelector('iframe');
    expect(iframe?.src).toBe(
      'https://www.youtube-nocookie.com/embed/aircAruvnKk'
    );
  });

  it('falls back to the safe external link when the extracted id has extra characters (no iframe built from unvalidated input)', async () => {
    // Crafted so a naive extraction would grab everything after `v=`,
    // including characters that don't belong in a bare video id.
    await render(
      'https://www.youtube.com/watch?v=abc"><script>alert(1)</script>'
    );
    expect(container.querySelector('iframe')).toBeNull();
    const link = container.querySelector('a');
    expect(link).not.toBeNull();
    expect(link?.textContent).toContain('Watch Recording');
  });

  it('falls back to the safe external link for a non-numeric vimeo id', async () => {
    await render('https://vimeo.com/not-a-number');
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.querySelector('a')).not.toBeNull();
  });

  it('embeds a well-formed vimeo.com URL with the exact numeric id', async () => {
    await render('https://vimeo.com/123456789');
    const iframe = container.querySelector('iframe');
    expect(iframe?.src).toBe('https://player.vimeo.com/video/123456789?dnt=1');
  });

  it('renders the generic external-link fallback for a non-YouTube/Vimeo host', async () => {
    await render('https://example.com/recording.mp4');
    expect(container.querySelector('iframe')).toBeNull();
    const link = container.querySelector('a');
    expect(link?.getAttribute('href')).toBe(
      'https://example.com/recording.mp4'
    );
  });
});
