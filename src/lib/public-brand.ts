/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { publicEventListingWhere } from '@/lib/public-event-listing';


/**
 * Server-side public brand payload for the shared public shell header.
 *
 * Used by:
 * - GET /api/public/brand (JSON for any leftover clients / external consumers)
 * - (public)/layout.tsx server component (SSR initial brand — no client-fetch flash)
 *
 * Keep this module free of next/server Response helpers so both the route and
 * the layout can share the same query + shape.
 */

import { prisma } from '@/lib/db';
import { occupyingInventoryWhere } from '@/app/(public)/events/[eventSlug]/register/inventory-core';
import {
  isEventCapacityExhausted,
  isEventSellableTicketsSoldOut,
  publicTicketCtaLabel,
  readExternalTicketUrl,
  resolvePublicTicketCta,
} from '@/lib/external-ticket';
import {
  getEventHeaderNavOverride,
  getSiteHeaderNav,
  getSiteParentBarNav,
} from '@/lib/nav-items-query';
import { resolveOrganizationMark } from '@/lib/organization-mark';
import type { NavEntry } from '@/lib/public-event-nav';
import { loadPastEventsNav } from '@/lib/public-family-nav-query';
import {
  featuredEventBarState,
  formatEventBarDates,
  readParentSiteUrl,
  type PublicFamilyEvent,
  type PublicFamilyNav,
} from '@/lib/public-header-nav';
import {
  resolveVisualTemplate,
  type VisualTemplateId,
} from '@/lib/visual-templates';
import { viewerHoldsEventTicket } from '@/lib/workshop-access-server';

/** Brand fields the public header/nav needs, keyed by route event slug. */
export type PublicBrandPayload = {
  /**
   * Route key: event slug when on `/events/{slug}/…`, or `''` for site-level
   * pages. Clients match this against `useParams().eventSlug` so a soft-nav
   * that has not yet received the next RSC payload does not paint the wrong
   * mark.
   */
  eventSlug: string;
  name: string | null;
  logoUrl: string | null;
  /**
   * Describe the public ticket action: Buy Tickets for open native sales and Register for external
   * ticketing.
   */
  registerCta: { href: string; external: boolean; label: string } | null;
  externalTicketUrl: string | null;
  showRegisterCta: boolean;
  /** Include Submit a Talk in Participate only while the CFP is open. */
  cfpOpen: boolean;
  /** Choose Orbit or Broadside to drive public header, navigation, and footer structure. */
  visualTemplate: VisualTemplateId;
  /** Site-level payload containing organizer-configured header links. */
  siteNav?: NavEntry[];
  /** Event-level header override; null uses publicEventNav(). */
  eventNavOverride?: NavEntry[] | null;
  /**
   * Include the parent and events bars only when requested and Organization.parentSiteUrl is valid
   * HTTPS; otherwise use one header.
   */
  family?: PublicFamilyNav;
};

/** Options for {@link getPublicBrand}. */
export type GetPublicBrandOptions = {
  /**
   * Allow only the SSR public layout to hide the ticket action for a viewer with a non-cancelled
   * registration. Never embed per-viewer state in the publicly cached JSON brand response.
   */
  respectViewerRegistration?: boolean;
  /**
   * Load the parent and events bars only for SSR layouts. Keep the cached JSON brand API free of
   * featured-event ticket state.
   */
  includeFamilyNav?: boolean;
};

/**
 * Extract the public event slug from a pathname (middleware `x-pathname`).
 * Returns `''` for site-level routes (including `/events` directory).
 */
export function eventSlugFromPathname(pathname: string): string {
  const trimmed = pathname.trim();
  if (!trimmed) return '';
  // Match /events/{slug} or /events/{slug}/…
  const match = /^\/events\/([^/]+)/.exec(trimmed);
  if (!match) return '';
  const slug = match[1];
  return slug && slug.length > 0 ? slug : '';
}

/** Empty keyed brand used when an event slug is unknown or still resolving. */
export function emptyPublicBrand(eventSlug: string): PublicBrandPayload {
  return {
    eventSlug,
    name: null,
    logoUrl: null,
    registerCta: null,
    externalTicketUrl: null,
    // Match prior client default: show native Register until brand resolves.
    showRegisterCta: Boolean(eventSlug),
    cfpOpen: false,
    visualTemplate: resolveVisualTemplate(null),
    eventNavOverride: eventSlug ? null : undefined,
  };
}

/**
 * Load the site or event public brand, with optional SSR-only viewer and family-navigation state.
 * Return null for an unknown event so the API can return 404 and the layout can use its empty brand
 * fallback.
 */
export async function getPublicBrand(
  eventSlug: string,
  options: GetPublicBrandOptions = {}
): Promise<PublicBrandPayload | null> {
  const slug = eventSlug.trim();

  if (!slug) {
    const [organization, siteNav] = await Promise.all([
      prisma.organization
        .findFirst({ select: { name: true, markSvgUrl: true, logoUrl: true } })
        .catch(() => null),
      // Load organizer-configured site header links, falling back to the shipped News and About defaults.
      getSiteHeaderNav(),
    ]);

    const payload: PublicBrandPayload = {
      eventSlug: '',
      name: organization?.name ?? null,
      logoUrl: resolveOrganizationMark(organization),
      registerCta: null,
      externalTicketUrl: null,
      showRegisterCta: false,
      cfpOpen: false,
      visualTemplate: resolveVisualTemplate(null),
      siteNav,
    };
    if (options.includeFamilyNav) {
      const family = await loadFamilyNav(null, options, siteNav);
      if (family) payload.family = family;
    }
    return payload;
  }

  const loaded = await loadEventBrand(slug, options);
  if (!loaded) {
    return null;
  }
  if (options.includeFamilyNav) {
    const family = await loadFamilyNav(loaded, options, null);
    if (family) loaded.payload.family = family;
  }
  return loaded.payload;
}

/**
 * Load the family navigation independently when a route brand is unavailable, so an unknown event
 * still retains the tenant bars.
 */
export function getPublicFamilyNav(
  options: GetPublicBrandOptions = {}
): Promise<PublicFamilyNav | null> {
  return loadFamilyNav(null, options, null);
}

type LoadedEventBrand = { payload: PublicBrandPayload; event: PublicFamilyEvent };

/**
 * Return parent and events bars for tenants with a valid parent site, independent of the current
 * route because Next preserves the public layout across soft navigation. Return null for a single
 * header when the parent URL is absent, invalid, or unreadable.
 */
async function loadFamilyNav(
  route: LoadedEventBrand | null,
  options: GetPublicBrandOptions,
  siteNav: NavEntry[] | null
): Promise<PublicFamilyNav | null> {
  const organization = await prisma.organization
    .findFirst({
      select: {
        name: true,
        markSvgUrl: true,
        logoUrl: true,
        parentSiteUrl: true,
        parentSiteName: true,
        featuredEventId: true,
        featuredEvent: { where: publicEventListingWhere(), select: { slug: true, visibility: true } },
      },
    })
    .catch(() => null);
  const parentSiteUrl = readParentSiteUrl(organization?.parentSiteUrl);
  if (!organization || !parentSiteUrl) {
    return null;
  }

  // The featured event's identity, nav and ticket CTA, reusing the route's
  // own load when the route is the featured event.
  const featuredSlug = organization.featuredEvent
    ? organization.featuredEvent?.slug ?? null : null;
  const [parentBarNav, pastEvents, featured] = await Promise.all([
    getSiteParentBarNav(),
    loadPastEventsNav(organization.featuredEventId),
    !featuredSlug
      ? Promise.resolve(null)
      : route?.event.slug === featuredSlug
        ? Promise.resolve(route)
        : loadEventBrand(featuredSlug, {
            respectViewerRegistration: options.respectViewerRegistration,
          }),
  ]);

  return {
    parentSiteUrl,
    parentSiteName: organization.parentSiteName?.trim() || organization.name,
    parentLogoUrl: resolveOrganizationMark(organization),
    // With no PARENT_BAR rows, the site header links (News, About by
    // default) move up into the parent bar: still reachable, never twice.
    parentNav: parentBarNav ?? siteNav ?? (await getSiteHeaderNav()),
    routeEvent: route?.event ?? null,
    featured: featured
      ? { event: featured.event, ...featuredEventBarState(featured.payload) }
      : null,
    pastEvents,
  };
}

async function loadEventBrand(
  slug: string,
  options: GetPublicBrandOptions
): Promise<LoadedEventBrand | null> {
  const event = await prisma.event.findUnique({
    where: { slug },
    select: {
      id: true,
      name: true,
      logoUrl: true,
      slug: true,
      ticketSaleOpen: true,
      totalCapacity: true,
      _count: { select: { registrations: { where: occupyingInventoryWhere({}) } } },
      externalTicketUrl: true,
      status: true,
      startDate: true,
      endDate: true,
      timezone: true,
      venue: { select: { city: true } },
      features: true,
      // Show Submit a Talk in public navigation only while the CFP is open.
      cfpOpen: true,
    },
  });

  if (!event) {
    return null;
  }

  // Pre-resolve without sold-out / viewer so we can skip expensive queries when
  // the CTA is already hidden (closed event, sales off, corrupt external URL).
  const preliminaryCta = resolvePublicTicketCta({
    eventSlug: event.slug,
    ticketSaleOpen: event.ticketSaleOpen,
    capacityExhausted: isEventCapacityExhausted(event),
    externalTicketUrl: event.externalTicketUrl,
    status: event.status,
    endDate: event.endDate,
  });

  // Check sold-out state only for native ticketing, and check viewer registration only for the SSR
  // layout. Never put viewer state in the public brand cache.
  const [allSellableTicketsSoldOut, alreadyRegistered, eventNavOverride] =
    await Promise.all([
      preliminaryCta.kind === 'native'
        ? prisma.ticketType
            .findMany({
              where: {
                eventId: event.id,
                isComped: false,
                isScholarship: false,
              },
              select: { quantity: true, sold: true },
            })
            .then(isEventSellableTicketsSoldOut)
        : Promise.resolve(false),
      options.respectViewerRegistration === true &&
      preliminaryCta.kind !== 'hidden'
        ? viewerHoldsEventTicket(event.id)
        : Promise.resolve(false),
      // Load this event's organizer header override. Null means no saved rows, so the client uses
      // publicEventNav().
      getEventHeaderNavOverride(event.id),
    ]);

  const ticketCta = resolvePublicTicketCta({
    eventSlug: event.slug,
    ticketSaleOpen: event.ticketSaleOpen,
    capacityExhausted: isEventCapacityExhausted(event),
    externalTicketUrl: event.externalTicketUrl,
    status: event.status,
    endDate: event.endDate,
    alreadyRegistered,
    allSellableTicketsSoldOut,
  });

  const label = publicTicketCtaLabel(ticketCta);

  const payload: PublicBrandPayload = {
    eventSlug: event.slug,
    name: event.name,
    logoUrl: event.logoUrl,
    // Resolve the public header ticket action, label, and visibility.
    registerCta:
      ticketCta.kind === 'hidden' || !label
        ? null
        : {
            href: ticketCta.href,
            external: ticketCta.kind === 'external',
            label,
          },
    // Sanitized URL for nav "Participate → Register" rewrite when sales open.
    externalTicketUrl:
      ticketCta.kind === 'external'
        ? readExternalTicketUrl(event.externalTicketUrl)
        : null,
    showRegisterCta: ticketCta.kind !== 'hidden',
    // Tell publicEventNav whether the CFP is open so it can omit unavailable submission links.
    cfpOpen: event.cfpOpen === true,
    // Resolve public header and navigation structure from the selected visual template.
    visualTemplate: resolveVisualTemplate(event.features),
    eventNavOverride,
  };

  return {
    payload,
    event: {
      slug: event.slug,
      name: event.name,
      logoUrl: event.logoUrl,
      dates: formatEventBarDates(event.startDate, event.endDate, event.timezone),
      city: event.venue?.city?.trim() || null,
    },
  };
}
