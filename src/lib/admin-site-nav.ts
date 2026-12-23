/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Keep sitewide admin navigation and path matching as pure data so tests can verify information
 * architecture without mounting React or Clerk.
 */

export type SiteNavItem = {
  href: string;
  label: string;
  /** When true, active if pathname equals href or is a descendant path. */
  matchPrefix: boolean;
};

/** Horizontal top menu for cross-event / site-admin surfaces. */
export const SITE_ADMIN_NAV: readonly SiteNavItem[] = [
  { href: '/organizer/events', label: 'Events', matchPrefix: true },
  { href: '/organizer/venues', label: 'Venues', matchPrefix: true },
  { href: '/organizer/reviews', label: 'Reviews', matchPrefix: true },
  { href: '/organizer/bug-reports', label: 'Bug reports', matchPrefix: true },
  { href: '/organizer/health', label: 'Health', matchPrefix: true },
  {
    href: '/organizer/compliance/data-requests',
    label: 'Compliance',
    matchPrefix: true,
  },
  { href: '/organizer/docs', label: 'API Docs', matchPrefix: true },
  { href: '/organizer/admin', label: 'Site Admin', matchPrefix: true },
] as const;

/**
 * Whether a sitewide nav item is the current section for `pathname`.
 * Longer/more-specific hrefs win when multiple items could match (e.g. events
 * list vs nested event workspace still both light up Events).
 */
export function isSiteNavItemActive(pathname: string, item: SiteNavItem): boolean {
  const path = pathname.split(/[?#]/, 1)[0] || '/';
  if (item.matchPrefix) {
    if (path === item.href) return true;
    if (path.startsWith(`${item.href}/`)) return true;
    return false;
  }
  return path === item.href;
}

/**
 * Recognize /organizer/admin and descendants as workspaces with their own sidebar. The outer layout
 * omits page padding so this shell controls its own spacing.
 */
export function isSiteAdminWorkspacePath(pathname: string): boolean {
  const path = pathname.split(/[?#]/, 1)[0] || '/';
  return path === '/organizer/admin' || path.startsWith('/organizer/admin/');
}

/**
 * True when the user is inside a single-event organizer workspace
 * (`/organizer/events/:slug` or a descendant), not the events list or new form.
 */
export function isEventWorkspacePath(pathname: string): boolean {
  const path = pathname.split(/[?#]/, 1)[0] || '/';
  // /organizer/events, /organizer/events/, /organizer/events/new → sitewide
  if (
    path === '/organizer/events' ||
    path === '/organizer/events/' ||
    path === '/organizer/events/new' ||
    path.startsWith('/organizer/events/new/')
  ) {
    return false;
  }
  return /^\/organizer\/events\/[^/]+(?:\/|$)/.test(path);
}
