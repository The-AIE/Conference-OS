/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Home and featured-event surfaces (#1983).
 *
 * One organization's HomepageSection rows feed two public pages: the site
 * root and the featured event's page (#1973). A row whose key starts with
 * `home-` belongs to the root only. While at least one such row is in the
 * effective plan, the root renders only those rows and the featured event
 * page renders only the others. With none, both pages render the same plan
 * exactly as before, so installs that never add a `home-` row are unchanged.
 *
 * Pure: no I/O, no React, safe for tests and any caller.
 */

export const HOME_SURFACE_KEY_PREFIX = 'home-';

export interface HomepageSurfacePlans<T> {
  /** What `/` renders. */
  readonly home: readonly T[];
  /** What the featured event's composed page renders. */
  readonly event: readonly T[];
}

export function isHomeSurfaceKey(key: string): boolean {
  return key.startsWith(HOME_SURFACE_KEY_PREFIX);
}

/**
 * Split an effective plan (already filtered for visibility and campaign
 * phase) into the two surfaces, preserving order within each.
 */
export function splitHomepagePlanBySurface<T extends { readonly key: string }>(
  plan: readonly T[],
): HomepageSurfacePlans<T> {
  const home = plan.filter((entry) => isHomeSurfaceKey(entry.key));
  const event = plan.filter((entry) => !isHomeSurfaceKey(entry.key));
  return Object.freeze({
    home: Object.freeze(home.length > 0 ? home : event),
    event: Object.freeze(event),
  });
}
