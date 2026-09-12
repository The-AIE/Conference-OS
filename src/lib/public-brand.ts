/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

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
import {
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
   * Header ticket CTA destination + label (#784 / #1231).
   * `label` is "Buy Tickets" for native sales-open, "Register" for external.
   */
  registerCta: { href: string; external: boolean; label: string } | null;
  externalTicketUrl: string | null;
  showRegisterCta: boolean;
  /** #851: when true, Get Involved includes Submit a Talk. */
  cfpOpen: boolean;
  /** #661: Orbit | Broadside — drives header/nav/footer structure. */
  visualTemplate: VisualTemplateId;
  /** #832: site-level payload only — organizer-configured header links. */
  siteNav?: NavEntry[];
  /** #832: event-level payload only. Null = no override, use publicEventNav(). */
  eventNavOverride?: NavEntry[] | null;
  /**
   * #1983: parent bar + events bar. Set only when the caller asked for it and
   * Organization.parentSiteUrl is a valid https URL; absent = single header.
   */
  family?: PublicFamilyNav;
};

/** Options for {@link getPublicBrand}. */
export type GetPublicBrandOptions = {
  /**
   * When true, hide the register/buy CTA if the signed-in viewer already has a
   * non-cancelled Registration for this event (#1231 / #1211).
   *
   * Only the SSR public layout should pass this. The public JSON brand API is
   * cached (`public, max-age=5`) and must not embed per-viewer state.
   */
  respectViewerRegistration?: boolean;
  /**
   * #1983: load the parent-site bar and events bar. SSR layout only: the JSON
   * brand API keeps its shape, and its 60s site-level cache must not carry the
   * featured event's live ticket state.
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
 * Load the brand payload for the public shell.
 *
 * @param eventSlug empty string → Organization singleton (site header)
 * @param options.respectViewerRegistration SSR-only per-viewer hide for the
 *        ticket CTA (see {@link GetPublicBrandOptions})
 * @param options.includeFamilyNav SSR-only parent bar + events bar (#1983)
 * @returns payload, or `null` when a non-empty slug does not match any Event
 *          (API maps null → 404; layout maps null → emptyPublicBrand).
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
      // #832: organizer-configured site header links, falling back to the
      // shipped defaults (News, About) inside getSiteHeaderNav() itself.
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
 * #1983: the family payload on its own, for a route whose brand did not load
 * (an unknown event slug), so a tenant with a parent site keeps both bars.
 */
export function getPublicFamilyNav(
  options: GetPublicBrandOptions = {}
): Promise<PublicFamilyNav | null> {
  return loadFamilyNav(null, options, null);
}

type LoadedEventBrand = { payload: PublicBrandPayload; event: PublicFamilyEvent };

/**
 * #1983: parent bar + events bar for tenants with a parent site. Null (the
 * single header) when the organization has no valid parent URL or its read
 * fails, e.g. before the migration is applied.
 *
 * Route-independent on purpose: Next keeps the public layout and this seed
 * across soft navigations, so the featured event's bar ships on every route.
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
        featuredEvent: { select: { slug: true } },
      },
    })
    .catch(() => null);
  const parentSiteUrl = readParentSiteUrl(organization?.parentSiteUrl);
  if (!organization || !parentSiteUrl) {
    return null;
  }

  // The featured event's identity, nav and ticket CTA, reusing the route's
  // own load when the route is the featured event.
  const featuredSlug = organization.featuredEvent?.slug ?? null;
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
      externalTicketUrl: true,
      status: true,
      startDate: true,
      endDate: true,
      timezone: true,
      venue: { select: { city: true } },
      features: true,
      // #851: gate Get Involved → Submit a Talk on the public nav.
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
    externalTicketUrl: event.externalTicketUrl,
    status: event.status,
    endDate: event.endDate,
  });

  // #1231: native path only — sold-out is meaningless for external ticketing.
  // #1231/#1211: already-registered only when the SSR layout asks for it
  // (never on the publicly cached brand API).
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
      // #832: organizer override for this event's header nav. Null when the
      // organizer hasn't configured any rows — the client falls back to the
      // computed publicEventNav() in that case, unchanged from before #832.
      getEventHeaderNavOverride(event.id),
    ]);

  const ticketCta = resolvePublicTicketCta({
    eventSlug: event.slug,
    ticketSaleOpen: event.ticketSaleOpen,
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
    // #784 / #1231: public header ticket CTA destination, label, visibility.
    registerCta:
      ticketCta.kind === 'hidden' || !label
        ? null
        : {
            href: ticketCta.href,
            external: ticketCta.kind === 'external',
            label,
          },
    // Sanitized URL for nav "Get Involved → Register" rewrite when sales open.
    externalTicketUrl:
      ticketCta.kind === 'external'
        ? readExternalTicketUrl(event.externalTicketUrl)
        : null,
    showRegisterCta: ticketCta.kind !== 'hidden',
    // #851: client publicEventNav omits Submit a Talk unless true.
    cfpOpen: event.cfpOpen === true,
    // #661: public header/nav must be template-aware.
    visualTemplate: resolveVisualTemplate(event.features),
    eventNavOverride,
  };

  return {
    payload,
    event: {
      slug: event.slug,
      name: event.name,
      dates: formatEventBarDates(event.startDate, event.endDate, event.timezone),
      city: event.venue?.city?.trim() || null,
    },
  };
}
