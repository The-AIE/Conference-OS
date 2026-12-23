/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Keep Prisma-backed navigation reads separate from client-safe defaults and tree helpers so
 * browser bundles never pull in the PostgreSQL driver.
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
 * Load parent-site bar links. Null means no saved rows or a failed read, so the shell falls back to
 * site header links; an array, including an empty one, is explicit organizer configuration.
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

/**
 * Preserve null to mean no saved site-footer legal links, while an array, including an empty one,
 * represents explicit organizer configuration.
 */
export async function getSiteFooterLegalOverride(): Promise<NavLink[] | null> {
  const rows = await fetchRows({ scope: 'SITE', placement: 'FOOTER_LEGAL' });
  if (rows === null || rows.length === 0) {
    return null;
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
 * Load one event's footer override. Null means no saved rows or a failed read; an array, including
 * an empty one, is explicit organizer configuration whose groups become columns.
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

/**
 * Load the site footer override. Null means no saved rows or a failed read; an array, including an
 * empty one, is explicit organizer configuration whose visible groups become ordered columns.
 */
export async function getSiteFooterOverride(): Promise<NavEntry[] | null> {
  const rows = await fetchRows({ scope: 'SITE', placement: 'FOOTER' });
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
