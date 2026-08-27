/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * #1182: hero BACKGROUND video/poster resolution in resolveEventPageConfig.
 * These lock the two behaviours the public hero relies on:
 *  - a bare video (no poster) still gets a still, by falling back to the
 *    resolved hero image (so reduced-motion viewers never see a blank hero);
 *  - empty strings collapse to null so the renderer's "is anything set?" gate
 *    is not fooled by whitespace.
 */

import { describe, expect, it } from 'vitest';
import { resolveEventPageConfig } from '@/lib/event-page-config';

const FALLBACK = {
  name: 'All Things AI 2027',
  description: 'The friendliest AI conference.',
  logoUrl: 'https://cdn.example.com/event-logo.svg',
  bannerUrl: 'https://cdn.example.com/banner.jpg',
  themeAccentColor: '#ef8b39',
  themePrimaryColor: '#307fe2',
};

describe('resolveEventPageConfig — hero background media (#1182)', () => {
  it('resolves an explicit video + poster pair', () => {
    const resolved = resolveEventPageConfig(
      {
        heroImageUrl: 'https://cdn.example.com/hero.jpg',
        heroVideoUrl: 'https://cdn.example.com/hero.mp4',
        heroPosterUrl: 'https://cdn.example.com/hero-poster.jpg',
      },
      FALLBACK
    );
    expect(resolved.heroVideoUrl).toBe('https://cdn.example.com/hero.mp4');
    expect(resolved.heroPosterUrl).toBe('https://cdn.example.com/hero-poster.jpg');
    expect(resolved.heroImageUrl).toBe('https://cdn.example.com/hero.jpg');
  });

  it('falls the poster back to the config hero image when only a video is set', () => {
    const resolved = resolveEventPageConfig(
      {
        heroImageUrl: 'https://cdn.example.com/hero.jpg',
        heroVideoUrl: 'https://cdn.example.com/hero.mp4',
        heroPosterUrl: null,
      },
      FALLBACK
    );
    expect(resolved.heroVideoUrl).toBe('https://cdn.example.com/hero.mp4');
    // No explicit poster -> must reuse the hero image so a still always exists.
    expect(resolved.heroPosterUrl).toBe('https://cdn.example.com/hero.jpg');
  });

  it('falls the poster back through the event banner when neither poster nor config image is set', () => {
    const resolved = resolveEventPageConfig(
      { heroVideoUrl: 'https://cdn.example.com/hero.mp4' },
      FALLBACK
    );
    // heroImageUrl itself falls back to fallback.bannerUrl, and the poster
    // then reuses that resolved image.
    expect(resolved.heroImageUrl).toBe('https://cdn.example.com/banner.jpg');
    expect(resolved.heroPosterUrl).toBe('https://cdn.example.com/banner.jpg');
  });

  it('treats whitespace-only video/poster as unset (null)', () => {
    const resolved = resolveEventPageConfig(
      { heroVideoUrl: '   ', heroPosterUrl: '  ', heroImageUrl: null },
      { name: 'Solo Meetup' } // no banner fallback
    );
    expect(resolved.heroVideoUrl).toBeNull();
    // No poster, no image, no banner -> nothing to show.
    expect(resolved.heroPosterUrl).toBeNull();
  });

  it('leaves video null when no config is provided', () => {
    const resolved = resolveEventPageConfig(null, FALLBACK);
    expect(resolved.heroVideoUrl).toBeNull();
    // Poster still mirrors the resolved image (banner) even with no config.
    expect(resolved.heroPosterUrl).toBe('https://cdn.example.com/banner.jpg');
  });
});
