/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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
  /** Match the path exactly rather than by prefix (used by Home). */
  exact?: boolean;
  /**
   * #784: open in a new tab with rel=noopener (third-party ticket URL).
   * External hrefs are absolute HTTPS URLs, not in-app paths.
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
   * #784: when set, Get Involved → Register points at the third-party ticket
   * page (absolute HTTPS URL) instead of native /register.
   */
  externalTicketUrl?: string | null;
  /** When false, Register is omitted (closed/past or sales paused). */
  showRegister?: boolean;
};

/**
 * Browse surfaces (Schedule, Speakers, Sponsors, Partners) stay top-level.
 * Info pages live under "About". Participation actions are grouped under
 * "Get Involved" (#720) so the hero can stay focused on Get Tickets +
 * Subscribe. The layout still renders a separate primary Register CTA.
 */
export const publicEventNav = (
  eventSlug: string,
  options: PublicEventNavOptions = {}
): NavEntry[] => {
  const showRegister = options.showRegister !== false;
  const external = options.externalTicketUrl?.trim() || null;
  const registerLink: NavLink | null = showRegister
    ? external
      ? {
          href: external,
          label: 'Register',
          external: true,
        }
      : { href: `/events/${eventSlug}/register`, label: 'Register' }
    : null;

  const getInvolvedChildren: NavLink[] = [
    ...(registerLink ? [registerLink] : []),
    { href: `/events/${eventSlug}/cfp`, label: 'Submit a Talk' },
    {
      href: `/events/${eventSlug}/scholarships`,
      label: 'Apply for a Scholarship',
    },
    { href: `/events/${eventSlug}/volunteers`, label: 'Volunteer' },
  ];

  return [
    { href: `/events/${eventSlug}`, label: 'Home', exact: true },
    // Schedule is the single entry point for session listings (#719).
    // /events/[slug]/sessions permanently redirects to /schedule.
    { href: `/events/${eventSlug}/schedule`, label: 'Schedule' },
    { href: `/events/${eventSlug}/speakers`, label: 'Speakers' },
    { href: `/events/${eventSlug}/sponsors`, label: 'Sponsors' },
    // #736: dedicated Partners destination (community-partner tier logos).
    { href: `/events/${eventSlug}/partners`, label: 'Partners' },
    {
      label: 'About',
      children: [
        { href: `/events/${eventSlug}/venue`, label: 'Venue & Travel' },
        { href: `/events/${eventSlug}/faq`, label: 'FAQ' },
      ],
    },
    {
      label: 'Get Involved',
      children: getInvolvedChildren,
    },
  ];
};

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
