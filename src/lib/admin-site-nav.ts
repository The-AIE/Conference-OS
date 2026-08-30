/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Sitewide admin top-nav config (#274).
 * Pure data + match helpers so unit tests can assert IA without mounting React/Clerk.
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
 * True when the user is inside Site Administration (`/organizer/admin` or a
 * descendant). Those routes bring their own second-level sidebar (#1729), so
 * the sitewide admin layout skips its page padding — same as event workspaces.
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
