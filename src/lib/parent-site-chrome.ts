/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Parent-site chrome config surface.
 *
 * Every visible slot on the parent bar binds to a field that already exists
 * on `PublicFamilyNav`. Nothing else is invented, and no hostname is special.
 *
 * - `parentSiteUrl` — where the parent mark links, in the same tab. The brand
 *   payload only attaches `family` when `readParentSiteUrl` accepts the value
 *   (absolute https). This module applies that same check again: a missing or
 *   rejected URL yields no parent bar (the single header), never a fallback menu.
 * - `parentSiteName` — accessible name of the mark, and the text shown when
 *   `parentLogoUrl` is absent.
 * - `parentLogoUrl` — optional image in the parent bar.
 * - `parentNav` — the rows the parent bar and the phone menu render. Top-level
 *   links labelled Contact or Subscribe become utility icons
 *   (`splitParentBarIcons` in `public-header-nav.ts`). An empty list is a
 *   configured bar with no extra rows, not a missing bar.
 *
 * Footer columns, partner marks, and bar colours are not tenant fields. Site
 * pages use the product footer. Event pages use the event footer. There is
 * one parent bar.
 */

import { readParentSiteUrl, type PublicFamilyNav } from '@/lib/public-header-nav';

export type ParentSiteChrome = Pick<
  PublicFamilyNav,
  'parentSiteUrl' | 'parentSiteName' | 'parentLogoUrl' | 'parentNav'
>;

/**
 * The parent bar's inputs, or null when they cannot be resolved.
 * Null means "no parent bar", which is not a claim that a parent was configured.
 */
export function parentSiteChrome(
  family: PublicFamilyNav | null | undefined,
): ParentSiteChrome | null {
  if (!family || !Array.isArray(family.parentNav)) return null;
  const parentSiteUrl = readParentSiteUrl(family.parentSiteUrl);
  if (!parentSiteUrl) return null;
  return {
    parentSiteUrl,
    parentSiteName: family.parentSiteName,
    parentLogoUrl: family.parentLogoUrl ?? null,
    parentNav: family.parentNav,
  };
}
