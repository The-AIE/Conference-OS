/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #832: organizer-configurable public navigation — the pure, client-safe
 * half. Types, shipped defaults, and tree-building are plain data/logic
 * with no server-only dependency, so this file can be imported from a
 * Client Component (`src/app/(public)/layout.tsx` imports
 * `DEFAULT_SITE_HEADER_LINKS` from here) without pulling Prisma's `pg`
 * driver into the browser bundle.
 *
 * The Prisma-backed fetchers (`getSiteHeaderNav()` and friends) live in
 * `nav-items-query.ts` instead — a separate module specifically so this one
 * never imports `@/lib/db`. Mutations live in `nav-items-actions.ts`
 * ('use server', its own bundle already).
 */

import type { NavEntry, NavGroup, NavLink } from '@/lib/public-event-nav';
import { isNavGroup } from '@/lib/public-event-nav';

export type { NavEntry, NavGroup, NavLink };

/** One row as the editor and the tree-builder both need it. */
export interface NavItemRow {
  id: string;
  label: string;
  href: string;
  visible: boolean;
  external: boolean;
  order: number;
  parentId: string | null;
}

// ─── Defaults — must match what main renders today with zero rows ────────

/** Site header (`src/app/(public)/layout.tsx`'s old `SITE_NAV_LINKS`). */
export const DEFAULT_SITE_HEADER_LINKS: readonly NavLink[] = [
  { href: '/news', label: 'News' },
  { href: '/about', label: 'About' },
];

/** Footer "Legal" column (`src/app/(public)/page.tsx`'s old `LEGAL_LINKS`). */
export const DEFAULT_SITE_FOOTER_LEGAL_LINKS: readonly NavLink[] = [
  { href: '/terms', label: 'Terms of Service' },
  { href: '/privacy', label: 'Privacy Policy' },
  { href: '/cookies', label: 'Cookie Policy' },
  { href: '/code-of-conduct', label: 'Code of Conduct' },
  { href: '/accessibility', label: 'Accessibility' },
  { href: '/refunds', label: 'Refunds & Transfers' },
];

/**
 * Footer "Events" column. The listing lives on `/` itself (#657), so these
 * are in-page anchors rather than links to `/events`, which 308s there.
 */
export const DEFAULT_SITE_FOOTER_EVENTS_LINKS: readonly NavLink[] = [
  { href: '/#events', label: 'Upcoming Events' },
  { href: '/#past', label: 'Past Events' },
  { href: '/speakers', label: 'Speakers' },
];

// ─── Tree building ─────────────────────────────────────────────────────────

function bySiblingOrder(a: NavItemRow, b: NavItemRow): number {
  return a.order - b.order;
}

/**
 * Builds the public-facing `NavEntry[]` shape from a flat list of rows for
 * one scope+placement(+event). Hidden rows are dropped entirely — hiding a
 * parent hides its children with it, matching "hide" reading as "remove
 * from the visible menu," not "keep the group but empty it."
 *
 * Depth is capped at one group level by construction: only top-level rows
 * (`parentId === null`) are checked for children; a child's own children
 * (if any exist through a data bug or a since-relaxed guard) are ignored
 * rather than recursed into, so a corrupt 3-level chain degrades to a
 * 2-level one instead of infinite-looping or crashing the renderer.
 */
export function buildNavTree(rows: readonly NavItemRow[]): NavEntry[] {
  const visible = rows.filter((r) => r.visible);
  const childrenByParent = new Map<string, NavItemRow[]>();
  for (const row of visible) {
    if (row.parentId === null) continue;
    const list = childrenByParent.get(row.parentId) ?? [];
    list.push(row);
    childrenByParent.set(row.parentId, list);
  }

  const tops = visible.filter((r) => r.parentId === null).sort(bySiblingOrder);

  return tops.flatMap((top): NavEntry[] => {
    const children = (childrenByParent.get(top.id) ?? []).sort(bySiblingOrder);
    if (children.length === 0) {
      // `#` is an editor-only group sentinel, never a public destination.
      // A new or emptied group should disappear until it has a real child.
      if (top.href === '#') return [];
      const link: NavLink = { href: top.href, label: top.label };
      if (top.external) link.external = true;
      return [link];
    }
    const childLinks = children.flatMap((child): NavLink[] => {
      // Defensive degradation for corrupt data: nested group placeholders
      // are not clickable links and the mutation layer rejects creating new
      // ones. Do not leak a dead `#` destination onto the public nav.
      if (child.href === '#') return [];
      const link: NavLink = { href: child.href, label: child.label };
      if (child.external) link.external = true;
      return [link];
    });
    if (childLinks.length === 0) return [];
    const group: NavGroup = {
      label: top.label,
      children: childLinks,
    };
    return [group];
  });
}

/** Flattens a built tree back to `NavLink[]`, dropping any group wrapper — used by the two flat footer columns, which never nest. */
export function flattenToLinks(entries: readonly NavEntry[]): NavLink[] {
  const links: NavLink[] = [];
  for (const entry of entries) {
    if (isNavGroup(entry)) {
      links.push(...entry.children);
    } else {
      links.push(entry);
    }
  }
  return links;
}

/** Whether a href is reachable in the public tree produced from these rows. */
export function hasRenderedNavHref(
  rows: readonly NavItemRow[],
  href: string
): boolean {
  return flattenToLinks(buildNavTree(rows)).some((link) => link.href === href);
}

// ─── #1223 / #1232: editor preview of code-derived event defaults ──────────

/**
 * Synthetic id prefix for rows the event navigation/footer editors show when
 * the organizer has not yet saved any matching `NavItem` rows. These ids
 * never exist in the database; the first editor mutation materializes the
 * full working set via `materializeEventHeaderNav` / `materializeEventFooterNav`.
 */
export const SEEDED_NAV_ID_PREFIX = 'seed:' as const;

export function isSeededNavItemId(id: string): boolean {
  return id.startsWith(SEEDED_NAV_ID_PREFIX);
}

export function rowsAreSeededDefaults(rows: readonly NavItemRow[]): boolean {
  return rows.length > 0 && rows.every((row) => isSeededNavItemId(row.id));
}

/**
 * Converts a `NavEntry[]` tree into flat editor rows so the organizer sees
 * live defaults instead of an empty list. Groups become `href: '#'` parents
 * with children nested under them — the same shape the editors already edit.
 *
 * Does not write to the database; ids are synthetic (`seed:…`).
 */
export function seedRowsFromNavEntries(
  entries: readonly NavEntry[]
): NavItemRow[] {
  const rows: NavItemRow[] = [];
  let topOrder = 0;

  for (const entry of entries) {
    if (isNavGroup(entry)) {
      const parentId = `${SEEDED_NAV_ID_PREFIX}top:${topOrder}`;
      rows.push({
        id: parentId,
        label: entry.label,
        href: '#',
        visible: true,
        external: false,
        order: topOrder,
        parentId: null,
      });
      entry.children.forEach((child, childOrder) => {
        rows.push({
          id: `${SEEDED_NAV_ID_PREFIX}top:${topOrder}:child:${childOrder}`,
          label: child.label,
          href: child.href,
          visible: true,
          external: Boolean(child.external),
          order: childOrder,
          parentId,
        });
      });
    } else {
      rows.push({
        id: `${SEEDED_NAV_ID_PREFIX}top:${topOrder}`,
        label: entry.label,
        href: entry.href,
        visible: true,
        external: Boolean(entry.external),
        order: topOrder,
        parentId: null,
      });
    }
    topOrder += 1;
  }

  return rows;
}

/**
 * Hardcoded flat links `EventPublicFooter` renders when no EVENT FOOTER
 * override exists. Kept here so the public component and the editor seed
 * share one source of truth for the pre-override surface.
 */
export function defaultEventFooterFlatLinks(eventSlug: string): NavLink[] {
  const base = `/events/${eventSlug}`;
  return [
    { href: base, label: 'Overview' },
    { href: `${base}/schedule`, label: 'Schedule' },
    { href: `${base}/speakers`, label: 'Speakers' },
    { href: `${base}/sponsors`, label: 'Sponsors' },
    { href: `${base}/policies`, label: 'Policies' },
  ];
}

/**
 * #1232: code-derived default footer columns for the event footer editor.
 * Split loosely from `defaultEventFooterFlatLinks` into Conference /
 * Community / Connect groups so the first save materializes a multi-column
 * structure instead of a flat list.
 */
export function defaultEventFooterNav(eventSlug: string): NavGroup[] {
  const base = `/events/${eventSlug}`;
  return [
    {
      label: 'Conference',
      children: [
        { href: base, label: 'Overview' },
        { href: `${base}/schedule`, label: 'Schedule' },
        { href: `${base}/speakers`, label: 'Speakers' },
      ],
    },
    {
      label: 'Community',
      children: [
        { href: `${base}/sponsors`, label: 'Sponsors' },
        { href: `${base}/partners`, label: 'Partners' },
      ],
    },
    {
      label: 'Connect',
      children: [{ href: `${base}/policies`, label: 'Policies' }],
    },
  ];
}
