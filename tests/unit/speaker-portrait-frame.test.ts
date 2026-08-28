/** @vitest-environment jsdom */

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #918 round-2 review: a broken organizer-hosted photo URL rendered a
 * permanently-broken <img> — the initials placeholder only ever appeared
 * when no photo was supplied at all. SpeakerPortraitFrame now falls back to
 * the initials placeholder on the img's error event.
 */

import { createElement } from 'react';
import { fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';
import { SpeakerPortraitFrame } from '../../src/components/speaker-portrait-frame';

describe('SpeakerPortraitFrame (#918)', () => {
  it('renders the photo when it loads successfully', () => {
    render(
      createElement(SpeakerPortraitFrame, {
        name: 'Ada Lovelace',
        photo: 'https://example.com/ada.jpg',
      })
    );
    const img = screen.getByRole('presentation', { hidden: true }) as HTMLImageElement | null;
    expect(img ?? document.querySelector('img')).toBeTruthy();
    expect(screen.queryByRole('img', { name: /portrait placeholder/i })).toBeNull();
  });

  it('falls back to the initials placeholder when the photo fails to load', () => {
    render(
      createElement(SpeakerPortraitFrame, {
        name: 'Ada Lovelace',
        photo: 'https://example.com/broken.jpg',
      })
    );
    const img = document.querySelector('img');
    expect(img).toBeTruthy();
    fireEvent.error(img as HTMLImageElement);

    expect(document.querySelector('img')).toBeNull();
    expect(
      screen.getByRole('img', { name: 'Ada Lovelace portrait placeholder' })
    ).toBeTruthy();
    expect(screen.getByText('AL')).toBeTruthy();
  });

  it('renders the initials placeholder directly when there is no photo at all', () => {
    render(createElement(SpeakerPortraitFrame, { name: 'Ada Lovelace' }));
    expect(document.querySelector('img')).toBeNull();
    expect(
      screen.getByRole('img', { name: 'Ada Lovelace portrait placeholder' })
    ).toBeTruthy();
  });

  describe('a photo that already 404\'d before hydration attached onError', () => {
    // jsdom never actually loads an <img>, so `complete`/`naturalWidth` stay
    // at their unloaded defaults (false / 0) for every test in this file -
    // exactly what a real browser also reports for an image whose request
    // resolved as a failure before hydration got a listener on it. Stubbing
    // `complete` to true reproduces that already-failed state without ever
    // dispatching a synthetic error event, the case a plain onError handler
    // cannot see.
    let completeSpy: ReturnType<typeof vi.spyOn>;

    afterEach(() => {
      completeSpy?.mockRestore();
    });

    it('still falls back to the initials placeholder', () => {
      completeSpy = vi
        .spyOn(HTMLImageElement.prototype, 'complete', 'get')
        .mockReturnValue(true);

      render(
        createElement(SpeakerPortraitFrame, {
          name: 'Ada Lovelace',
          photo: 'https://example.com/already-broken.jpg',
        })
      );

      expect(document.querySelector('img')).toBeNull();
      expect(
        screen.getByRole('img', { name: 'Ada Lovelace portrait placeholder' })
      ).toBeTruthy();
    });
  });
});
