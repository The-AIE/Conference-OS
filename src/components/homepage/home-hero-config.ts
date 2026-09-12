/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * HOME_HERO config (#1983): the site root's hero, about the region rather
 * than one event. Pure parser, shared by the renderer and the config-schema
 * registry.
 *
 * Foundation scope: only `headline` is accepted. The home hero lane extends
 * the shape (eyebrow, subhead, calls to action, media, next-event strip) and
 * updates HOME_HERO_ACCEPTED_SHAPE with it.
 */

export const HOME_HERO_ACCEPTED_SHAPE = '{ headline: string }';

export interface HomeHeroConfig {
  headline: string;
}

function ownString(config: unknown, key: string): string | null {
  try {
    if (config === null || typeof config !== 'object' || Array.isArray(config)) return null;
    if (!Object.prototype.hasOwnProperty.call(config, key)) return null;
    const value = Reflect.get(config, key);
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

/** A hero without a headline is not renderable, so it fails closed. */
export function parseHomeHeroConfig(config: unknown): HomeHeroConfig | null {
  const headline = ownString(config, 'headline');
  return headline ? { headline } : null;
}
