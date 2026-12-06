/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Build the parent-site and events bars with pure client-safe helpers. Database queries stay in
 * public-family-nav-query.ts, and public-brand.ts assembles the payload.
 */

import { validateExternalHref } from '@/lib/nav-href-validate';
import {
  isNavGroup,
  publicEventNav,
  type NavEntry,
  type NavLink,
} from '@/lib/public-event-nav';
import type { PublicBrandPayload } from '@/lib/public-brand';
import { eventDisplayDays } from '@/lib/format-time';
import type { CalendarDate } from '@/lib/ticket-refund-deadline';

/** The event the events bar is about: its identity line links to its page. */
export type PublicFamilyEvent = {
  slug: string;
  name: string;
  logoUrl?: string | null;
  /** "Apr 18–21" in the event's own timezone; null when dates are unusable. */
  dates: string | null;
  city: string | null;
};

/** Present on the brand payload only when Organization.parentSiteUrl is set. */
export type PublicFamilyNav = {
  parentSiteUrl: string;
  parentSiteName: string;
  parentLogoUrl: string | null;
  /** PARENT_BAR rows, or the site header links when there are none. */
  parentNav: NavEntry[];
  /** The SSR route's event on event pages; null on site-level pages. */
  routeEvent: PublicFamilyEvent | null;
  /**
   * The featured event's bar, on every route, event routes included. Next
   * keeps the public layout and this seed across soft navigations, so a site
   * page reached from an event page (and the reverse) still needs it.
   * Pre-derived rather than the full brand payload, to keep the seed small.
   */
  featured: FeaturedEventsBar | null;
  /** Recent public event identities for soft navigation; does not add menu entries. */
  pastEvents: Array<{ slug: string; name: string; logoUrl?: string | null }>;
};

/** What the events bar shows: identity, the event's own nav, its ticket CTA. */
export type PublicFamilyEventsBar = {
  event: PublicFamilyEvent | null;
  eventNav: readonly NavEntry[];
  cta: EventBarCta | null;
};

export type FeaturedEventsBar = PublicFamilyEventsBar & { event: PublicFamilyEvent };

/** A stored parent URL is trusted only when it is still an absolute https URL. */
export function readParentSiteUrl(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  return validateExternalHref(trimmed).ok ? trimmed : null;
}

const FALLBACK_TIME_ZONE = 'America/New_York';

function calendarParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((candidate) => candidate.type === type)?.value ?? '';
  return { year: part('year'), month: part('month'), day: part('day') };
}

/** Bar parts of an event-local calendar day ("Apr", "18", "2027"). */
function barParts(date: CalendarDate) {
  return calendarParts(new Date(Date.UTC(date.year, date.month - 1, date.day, 12)), 'UTC');
}

function isValidTimeZone(zone: string | null | undefined): zone is string {
  if (!zone) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/**
 * Compact range for the identity line: "Apr 18–21", "Apr 30 – May 2", and
 * years only when the range crosses one. Read in the event's timezone, never
 * the server's, falling back when the stored zone is invalid.
 */
export function formatEventBarDates(
  start: Date | string | null | undefined,
  end: Date | string | null | undefined,
  timeZone?: string | null
): string | null {
  if (!start) return null;
  // Same local days as the event hero and directory card (#147): the event's
  // zone, with date-only rows (midnight UTC) kept on their UTC day.
  const zone = isValidTimeZone(timeZone) ? timeZone : FALLBACK_TIME_ZONE;
  const days = eventDisplayDays(start, end, zone);
  if (!days) return null;
  const a = barParts(days.start);
  const b = barParts(days.end);
  if (a.year !== b.year) {
    return `${a.month} ${a.day}, ${a.year} – ${b.month} ${b.day}, ${b.year}`;
  }
  if (a.month !== b.month) return `${a.month} ${a.day} – ${b.month} ${b.day}`;
  return a.day === b.day ? `${a.month} ${a.day}` : `${a.month} ${a.day}–${b.day}`;
}

/** "Apr 18–21, Raleigh" — whatever of dates and city is known. */
export function eventBarDetails(event: PublicFamilyEvent): string {
  return [event.dates, event.city].filter(Boolean).join(', ');
}

function hostWithoutWww(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

/**
 * True for an https link to the parent site or any of its subdomains (this
 * events site included). Those are one family, so they open in the same tab,
 * like the logo. A lookalike such as `evil-example.org` never matches.
 */
export function isFamilyHref(href: string, parentSiteUrl: string): boolean {
  const parent = hostWithoutWww(parentSiteUrl);
  if (!parent) return false;
  try {
    const url = new URL(href);
    if (url.protocol !== 'https:') return false;
    const host = url.hostname.toLowerCase();
    return host === parent || host.endsWith(`.${parent}`);
  } catch {
    return false;
  }
}

/** Parent-bar entries with family links switched to same-tab; others keep `external`. */
export function familyParentEntries(
  entries: readonly NavEntry[],
  parentSiteUrl: string
): NavEntry[] {
  const inPlace = (link: NavLink): NavLink =>
    link.external && isFamilyHref(link.href, parentSiteUrl)
      ? { ...link, external: false }
      : link;
  return entries.map((entry) =>
    isNavGroup(entry)
      ? { ...entry, children: entry.children.map(inPlace) }
      : inPlace(entry)
  );
}

/** Every event's bar links back to the calendar-first root (`/events` redirects there). */
export const ALL_EVENTS_HREF = '/';

export type ParentBarIcon = 'contact' | 'subscribe';
export type ParentBarIconLink = NavLink & { icon: ParentBarIcon };

const PARENT_BAR_ICON_LABELS: Record<string, ParentBarIcon> = {
  contact: 'contact',
  subscribe: 'subscribe',
};

/**
 * Top-level parent-bar links labelled Contact or Subscribe render as icons in
 * the utility cluster beside search; everything else stays a text link. The
 * rows stay organizer data, so relabelling one turns it back into text.
 */
export function splitParentBarIcons(entries: readonly NavEntry[]): {
  links: NavEntry[];
  icons: ParentBarIconLink[];
} {
  const links: NavEntry[] = [];
  const icons: ParentBarIconLink[] = [];
  for (const entry of entries) {
    const icon = isNavGroup(entry)
      ? undefined
      : PARENT_BAR_ICON_LABELS[entry.label.trim().toLowerCase()];
    if (icon) icons.push({ ...(entry as NavLink), icon });
    else links.push(entry);
  }
  return { links, icons };
}

export type EventBarCta = {
  href: string;
  external: boolean;
  label: string;
  ariaLabel: string;
};

/**
 * Nav and ticket CTA for the featured event on site-level pages. Mirrors the
 * event-page computation in `public-layout-client.tsx` so the events bar on
 * `/` offers exactly what the event's own header would.
 */
export function featuredEventBarState(brand: PublicBrandPayload | null): {
  eventNav: NavEntry[];
  cta: EventBarCta | null;
} {
  if (!brand?.eventSlug) return { eventNav: [], cta: null };
  const show = brand.showRegisterCta !== false && brand.registerCta != null;
  const cta = show && brand.registerCta ? brand.registerCta : null;
  const eventNav =
    brand.eventNavOverride ??
    publicEventNav(brand.eventSlug, {
      externalTicketUrl: cta?.external ? cta.href : null,
      showRegister: show,
      cfpOpen: brand.cfpOpen === true,
    });
  return {
    eventNav,
    cta: cta
      ? {
          href: cta.href,
          external: cta.external,
          label: cta.label,
          ariaLabel:
            cta.label === 'Buy Tickets'
              ? 'Buy tickets for this event'
              : 'Register for this event',
        }
      : null,
  };
}

const NO_EVENTS_BAR: PublicFamilyEventsBar = { event: null, eventNav: [], cta: null };

/**
 * The events bar for the live route. The public layout's seed is fixed at the
 * last hard load (Next keeps shared layouts across soft navigations), so the
 * seed's route event is used only while it still matches the route:
 * - a site-level route has no event bar;
 * - the seeded event route gets its own identity, route nav and CTA;
 * - the featured event's route gets the featured bar;
 * - any other event route keeps its own nav and CTA, named from recent events
 *   when listed there. It never shows another event's nav or CTA.
 */
export function resolveEventsBar(
  family: PublicFamilyNav,
  route: { slug: string; seedSlug: string; nav: readonly NavEntry[]; cta: EventBarCta | null }
): PublicFamilyEventsBar {
  const { featured, routeEvent } = family;
  if (!route.slug) return NO_EVENTS_BAR;
  if (route.slug === route.seedSlug && routeEvent?.slug === route.slug) {
    return { event: routeEvent, eventNav: route.nav, cta: route.cta };
  }
  if (featured && featured.event.slug === route.slug) return featured;
  const listed = family.pastEvents.find((event) => event.slug === route.slug);
  return {
    event: listed ? { ...listed, dates: null, city: null } : null,
    eventNav: route.nav,
    cta: route.cta,
  };
}
