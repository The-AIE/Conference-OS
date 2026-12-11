/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * The public event header's navigation model.
 *
 * Kept out of the layout component so it can be asserted in a node-environment
 * unit test, matching `src/lib/admin-site-nav.ts`.
 */

export interface NavLink {
  href: string;
  label: string;
  title?: string;
  /**
   * Use exact path matching when a child destination lives beneath another top-level section,
   * preventing both items from appearing active.
   */
  exact?: boolean;
  /**
   * Open third-party ticket URLs in a new tab with rel=noopener. External links must be absolute
   * HTTPS URLs.
   */
  external?: boolean;
}

export interface NavGroup {
  label: string;
  children: NavLink[];
}

export type NavEntry = NavLink | NavGroup;

export const isNavGroup = (entry: NavEntry): entry is NavGroup =>
  'children' in entry;

export type PublicEventNavOptions = {
  /**
   * When configured, point Participate > Register to the absolute HTTPS third-party ticket page
   * instead of /register.
   */
  externalTicketUrl?: string | null;
  /** When false, Register is omitted (closed/past or sales paused). */
  showRegister?: boolean;
  /**
   * Include Submit a Talk only when cfpOpen is explicitly true, so a closed CFP cannot expose a dead
   * link.
   */
  cfpOpen?: boolean;
};

/**
 * Keep Schedule, Speakers, Sponsors, and Partners top-level; group actions under Participate and
 * informational pages under Event Info, with the logo serving as Home. These labels avoid
 * duplicating the parent-site bar, while saved organizer navigation overrides remain authoritative.
 */
export const publicEventNav = (
  eventSlug: string,
  options: PublicEventNavOptions = {}
): NavEntry[] => {
  const participateChildren = publicEventParticipateLinks(eventSlug, options);
  return [
    {
      label: 'Participate',
      children: participateChildren,
    },
    // Use Schedule as the single session-listing destination; the legacy sessions path redirects there.
    { href: `/events/${eventSlug}/schedule`, label: 'Schedule' },
    { href: `/events/${eventSlug}/speakers`, label: 'Speakers' },
    // exact: /sponsors/prospectus belongs to Participate now, and a prefix
    // match here would light both up on that page.
    { href: `/events/${eventSlug}/sponsors`, label: 'Sponsors', exact: true },
    // Add the dedicated Partners destination for community-partner logos.
    { href: `/events/${eventSlug}/partners`, label: 'Partners' },
    {
      label: 'Event Info',
      children: [
        { href: `/events/${eventSlug}/venue`, label: 'Venue & Travel' },
        { href: `/events/${eventSlug}/faq`, label: 'FAQ' },
      ],
    },
  ];
};

export function publicEventParticipateLinks(
  eventSlug: string,
  options: PublicEventNavOptions = {}
): NavLink[] {
  const showRegister = options.showRegister !== false;
  const cfpOpen = options.cfpOpen === true;
  const external = options.externalTicketUrl?.trim() || null;
  const registerLink: NavLink | null = showRegister
    ? external
      ? {
          href: external,
          label: 'Register',
          external: true,
        }
      : { href: `/events/${eventSlug}/register`, label: 'Register', title: 'View ticket pricing and tiers' }
    : null;
  // Place Submit a Talk first in Participate while the CFP is open, ahead of Register.
  const cfpLink: NavLink | null = cfpOpen
    ? { href: `/events/${eventSlug}/cfp`, label: 'Submit a Talk' }
    : null;

  const participateChildren: NavLink[] = [
    ...(cfpLink ? [cfpLink] : []),
    ...(registerLink ? [registerLink] : []),
    {
      href: `/events/${eventSlug}/scholarships`,
      label: 'Apply for a Scholarship',
    },
    { href: `/events/${eventSlug}/volunteers`, label: 'Volunteer' },
    // exact: this lives under /sponsors, and a prefix match would make the
    // Sponsors tab and this item read as current at the same time.
    {
      href: `/events/${eventSlug}/sponsors/prospectus`,
      label: 'Sponsor the event',
      exact: true,
    },
  ];

  return participateChildren;
}

export function isNavItemActive(
  pathname: string,
  item: { href: string; exact?: boolean }
): boolean {
  if (item.exact) {
    return pathname === item.href || pathname === `${item.href}/`;
  }
  return pathname === item.href || pathname.startsWith(`${item.href}/`);
}

/** A group reads as current when the visitor is on any page inside it. */
export function isNavGroupActive(pathname: string, group: NavGroup): boolean {
  return group.children.some((child) => isNavItemActive(pathname, child));
}
