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
  /**
   * Match the path exactly rather than by prefix. No top-level item needs
   * this since Home left the bar (#835), but children can: "Sponsor the
   * event" points inside /sponsors, which a prefix match would light up
   * from the Sponsors tab as well.
   */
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
   * #784: when set, Participate → Register points at the third-party ticket
   * page (absolute HTTPS URL) instead of native /register.
   */
  externalTicketUrl?: string | null;
  /** When false, Register is omitted (closed/past or sales paused). */
  showRegister?: boolean;
  /**
   * #851: when true, Participate includes "Submit a Talk". Default omit
   * (fail-closed) so a closed CFP never surfaces a dead link unless the
   * caller explicitly opts in with Event.cfpOpen.
   */
  cfpOpen?: boolean;
};

/**
 * Browse surfaces (Schedule, Speakers, Sponsors, Partners) stay top-level.
 * Info pages live under "Event Info". Participation actions are grouped under
 * "Participate" (#720) so the hero can stay focused on Get Tickets +
 * Subscribe. The layout still renders a separate primary Register CTA.
 *
 * #835 changed the shape of this bar:
 *   - "Home" is gone. The header logo is the home link, as it is on every
 *     site, so a Home tab spent scarce horizontal space on a duplicate.
 *   - "Participate" leads. It is where we want visitors to go, and it was
 *     sitting far right next to Register where it read as an afterthought.
 *   - "Sponsor the event" joins that menu. The prospectus was previously
 *     reachable only from a link at the bottom of the sponsors page, so
 *     prospective sponsors had to already be browsing sponsors to find it.
 *
 * #1983: the menus were "Get Involved" and "About" until the events site
 * gained a parent-site bar above this one, whose own menus are also
 * "Get Involved ▾" and "About ▾". "Participate" and "Event Info" avoid
 * repeating the parent-site bar's labels directly beneath it. These are
 * code defaults only: an event that saved its own header rows in the
 * Navigation editor keeps whatever labels it saved.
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
    // Schedule is the single entry point for session listings (#719).
    // /events/[slug]/sessions permanently redirects to /schedule.
    { href: `/events/${eventSlug}/schedule`, label: 'Schedule' },
    { href: `/events/${eventSlug}/speakers`, label: 'Speakers' },
    // exact: /sponsors/prospectus belongs to Participate now, and a prefix
    // match here would light both up on that page.
    { href: `/events/${eventSlug}/sponsors`, label: 'Sponsors', exact: true },
    // #736: dedicated Partners destination (community-partner tier logos).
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
      : { href: `/events/${eventSlug}/register`, label: 'Register' }
    : null;
  // #851: lead with Submit a Talk while CFP is live so the conversion path
  // is the first Participate child, ahead of Register.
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
