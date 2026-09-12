/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #832: organizer-configurable public navigation — the Prisma-backed read
 * side. Kept separate from `nav-items.ts` (the pure types/defaults/tree
 * module) specifically so a Client Component can import the defaults
 * without this file's `@/lib/db` import dragging Prisma's `pg` driver (and
 * transitively `net`/`tls`/`util/types`) into the browser bundle — that
 * exact breakage is why the split exists, not a style preference.
 *
 * Only import this module from Server Components and route handlers.
 */

import type { NavPlacement, NavScope } from '@prisma/client';
import { prisma } from '@/lib/db';
import {
  buildNavTree,
  flattenToLinks,
  DEFAULT_SITE_FOOTER_EVENTS_LINKS,
  DEFAULT_SITE_FOOTER_LEGAL_LINKS,
  DEFAULT_SITE_HEADER_LINKS,
  type NavEntry,
  type NavItemRow,
  type NavLink,
} from '@/lib/nav-items';

const ROW_SELECT = {
  id: true,
  label: true,
  href: true,
  visible: true,
  external: true,
  order: true,
  parentId: true,
} as const;

async function fetchRows(where: {
  scope: NavScope;
  placement: NavPlacement;
  eventId?: string | null;
}): Promise<NavItemRow[] | null> {
  try {
    return await prisma.navItem.findMany({
      where,
      select: ROW_SELECT,
      orderBy: { order: 'asc' },
    });
  } catch {
    // A DB hiccup must degrade to the shipped defaults, not fail the page.
    return null;
  }
}

export async function getSiteHeaderNav(): Promise<NavEntry[]> {
  const rows = await fetchRows({ scope: 'SITE', placement: 'HEADER' });
  if (rows === null || rows.length === 0) {
    return [...DEFAULT_SITE_HEADER_LINKS];
  }
  const tree = buildNavTree(rows);
  // Existing rows are an explicit organizer configuration. If every row is
  // hidden (or otherwise renders away), preserve that intentional empty nav
  // instead of resurrecting the shipped defaults.
  return tree;
}

/**
 * #1983: links for the parent-site bar. `null` means no PARENT_BAR rows (or
 * the read failed), so the shell falls back to the site header links; an
 * array, possibly empty, is the organizer's configuration.
 */
export async function getSiteParentBarNav(): Promise<NavEntry[] | null> {
  const rows = await fetchRows({ scope: 'SITE', placement: 'PARENT_BAR' });
  if (rows === null || rows.length === 0) {
    return null;
  }
  return buildNavTree(rows);
}

export async function getSiteFooterLegalLinks(): Promise<NavLink[]> {
  const rows = await fetchRows({ scope: 'SITE', placement: 'FOOTER_LEGAL' });
  if (rows === null || rows.length === 0) {
    return [...DEFAULT_SITE_FOOTER_LEGAL_LINKS];
  }
  return flattenToLinks(buildNavTree(rows));
}

export async function getSiteFooterEventsLinks(): Promise<NavLink[]> {
  const rows = await fetchRows({ scope: 'SITE', placement: 'FOOTER_EVENTS' });
  if (rows === null || rows.length === 0) {
    return [...DEFAULT_SITE_FOOTER_EVENTS_LINKS];
  }
  return flattenToLinks(buildNavTree(rows));
}

/**
 * Returns the organizer's override for one event's header nav. `null` means
 * no configuration exists (or the database read failed), so the caller uses
 * `publicEventNav()`. An empty array is a real override: rows exist, but the
 * organizer chose to hide every reachable entry.
 */
export async function getEventHeaderNavOverride(
  eventId: string
): Promise<NavEntry[] | null> {
  const rows = await fetchRows({ scope: 'EVENT', placement: 'HEADER', eventId });
  if (rows === null || rows.length === 0) {
    return null;
  }
  return buildNavTree(rows);
}

/**
 * #1232: organizer override for one event's footer link columns. Same
 * null-vs-rows contract as `getEventHeaderNavOverride`:
 * - `null` → no EVENT FOOTER rows (or DB read failed); `EventPublicFooter`
 *   falls back to its hardcoded flat links
 * - `NavEntry[]` (possibly empty) → rows exist; groups are columns, children
 *   are the links under each column
 */
export async function getEventFooterOverride(
  eventId: string
): Promise<NavEntry[] | null> {
  const rows = await fetchRows({ scope: 'EVENT', placement: 'FOOTER', eventId });
  if (rows === null || rows.length === 0) {
    return null;
  }
  return buildNavTree(rows);
}

// ─── Editor read side (includes hidden rows, needs ids to edit) ───────────

export async function listNavItemRows(where: {
  scope: NavScope;
  placement: NavPlacement;
  eventId?: string | null;
}): Promise<NavItemRow[]> {
  try {
    return await prisma.navItem.findMany({
      where,
      select: ROW_SELECT,
      orderBy: { order: 'asc' },
    });
  } catch {
    return [];
  }
}
