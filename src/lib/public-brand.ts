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
  readExternalTicketUrl,
  resolvePublicTicketCta,
} from '@/lib/external-ticket';
import { getEventHeaderNavOverride, getSiteHeaderNav } from '@/lib/nav-items-query';
import type { NavEntry } from '@/lib/public-event-nav';
import {
  resolveVisualTemplate,
  type VisualTemplateId,
} from '@/lib/visual-templates';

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
  registerCta: { href: string; external: boolean } | null;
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
 * @returns payload, or `null` when a non-empty slug does not match any Event
 *          (API maps null → 404; layout maps null → emptyPublicBrand).
 */
export async function getPublicBrand(
  eventSlug: string
): Promise<PublicBrandPayload | null> {
  const slug = eventSlug.trim();

  if (!slug) {
    const [organization, siteNav] = await Promise.all([
      prisma.organization
        .findFirst({ select: { name: true, logoUrl: true } })
        .catch(() => null),
      // #832: organizer-configured site header links, falling back to the
      // shipped defaults (News, About) inside getSiteHeaderNav() itself.
      getSiteHeaderNav(),
    ]);

    return {
      eventSlug: '',
      name: organization?.name ?? null,
      logoUrl: organization?.logoUrl ?? null,
      registerCta: null,
      externalTicketUrl: null,
      showRegisterCta: false,
      cfpOpen: false,
      visualTemplate: resolveVisualTemplate(null),
      siteNav,
    };
  }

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
      endDate: true,
      features: true,
      // #851: gate Get Involved → Submit a Talk on the public nav.
      cfpOpen: true,
    },
  });

  if (!event) {
    return null;
  }

  const ticketCta = resolvePublicTicketCta({
    eventSlug: event.slug,
    ticketSaleOpen: event.ticketSaleOpen,
    externalTicketUrl: event.externalTicketUrl,
    status: event.status,
    endDate: event.endDate,
  });

  // #832: organizer override for this event's header nav. Null when the
  // organizer hasn't configured any rows — the client falls back to the
  // computed publicEventNav() in that case, unchanged from before #832.
  const eventNavOverride = await getEventHeaderNavOverride(event.id);

  return {
    eventSlug: event.slug,
    name: event.name,
    logoUrl: event.logoUrl,
    // #784: public header Register CTA destination + visibility.
    registerCta:
      ticketCta.kind === 'hidden'
        ? null
        : {
            href: ticketCta.href,
            external: ticketCta.kind === 'external',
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
}
