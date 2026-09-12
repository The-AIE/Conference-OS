/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1983: the site root and the featured event page read the same rows. `home-`
 * rows belong to the root alone; with none, both pages keep today's plan.
 */
import { describe, expect, it } from 'vitest';
import {
  HOME_SURFACE_KEY_PREFIX,
  isHomeSurfaceKey,
  splitHomepagePlanBySurface,
} from '@/lib/homepage-surfaces';

const row = (key: string, type = 'MANIFESTO') => ({ key, type, config: {} });

describe('splitHomepagePlanBySurface', () => {
  it('gives both pages the same plan when no home- row is planned', () => {
    const plan = [row('hero', 'HERO'), row('audience', 'AUDIENCE_BAND'), row('tracks', 'TRACKS')];
    const { home, event } = splitHomepagePlanBySurface(plan);
    expect(home).toEqual(plan);
    expect(event).toEqual(plan);
  });

  it('gives the root only home- rows and the event page everything else, in order', () => {
    const plan = [
      row('hero', 'HERO'),
      row('home-hero', 'HOME_HERO'),
      row('audience', 'AUDIENCE_BAND'),
      row('home-speakers', 'SPEAKERS'),
      row('home-track-record', 'TRACK_RECORD'),
    ];
    const { home, event } = splitHomepagePlanBySurface(plan);
    expect(home.map((entry) => entry.key)).toEqual(['home-hero', 'home-speakers', 'home-track-record']);
    expect(event.map((entry) => entry.key)).toEqual(['hero', 'audience']);
  });

  it('matches only the exact lowercase prefix', () => {
    expect(HOME_SURFACE_KEY_PREFIX).toBe('home-');
    expect(isHomeSurfaceKey('home-hero')).toBe(true);
    for (const key of ['home', 'homepage-hero', 'Home-hero', 'hero-home-', ' home-hero']) {
      expect(isHomeSurfaceKey(key), key).toBe(false);
    }
  });

  it('returns frozen plans so neither page can mutate the other', () => {
    const { home, event } = splitHomepagePlanBySurface([row('home-hero', 'HOME_HERO'), row('hero', 'HERO')]);
    expect(Object.isFrozen(home)).toBe(true);
    expect(Object.isFrozen(event)).toBe(true);
  });
});
