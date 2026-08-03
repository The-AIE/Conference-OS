/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import {
  readExternalTicketUrl,
  resolvePublicTicketCta,
} from '@/lib/external-ticket';
import { resolveVisualTemplate } from '@/lib/visual-templates';
import { getEventHeaderNavOverride, getSiteHeaderNav } from '@/lib/nav-items-query';

export async function GET(request: NextRequest) {
  const slug = new URL(request.url).searchParams.get('slug');

  // No slug → site-level brand from the Organization singleton (#834). The
  // public header used to fall back to a generic rocket + the literal
  // "Conference" on every non-event page, ignoring the logo an organizer
  // had already set at /organizer/organization.
  if (!slug) {
    const [organization, siteNav] = await Promise.all([
      prisma.organization
        .findFirst({ select: { name: true, logoUrl: true } })
        .catch(() => null),
      // #832: organizer-configured site header links, falling back to the
      // shipped defaults (News, About) inside getSiteHeaderNav() itself.
      getSiteHeaderNav(),
    ]);

    return NextResponse.json(
      {
        name: organization?.name ?? null,
        logoUrl: organization?.logoUrl ?? null,
        registerCta: null,
        externalTicketUrl: null,
        showRegisterCta: false,
        cfpOpen: false,
        visualTemplate: resolveVisualTemplate(null),
        siteNav,
      },
      // Safe to cache longer than the event-slug branch below only because
      // every field here is either hardcoded (registerCta/showRegisterCta/
      // cfpOpen are always null/false/false on this branch) or slow-changing
      // org branding — there is no organizer-decision field whose staleness
      // would matter. If this branch ever starts returning a real live
      // decision field, shorten its cache to match the event-slug branch's
      // reasoning, not this one's.
      { headers: { 'Cache-Control': 'public, max-age=60' } }
    );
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
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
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

  return NextResponse.json(
    {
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
    },
    {
      // A 60s cache here (matching the site-level branch above) let an
      // organizer flip externalTicketUrl/ticketSaleOpen/cfpOpen and have the
      // nav-fetched header keep showing the pre-change CTA for up to a full
      // minute after a page revalidation already reflected the new value
      // server-side elsewhere (hero, register page) — a real, observed
      // staleness gap (#784 follow-up). This payload carries organizer
      // decisions that must read as live, not branding that rarely changes;
      // shorten it substantially rather than caching it like the site-level
      // response. No `stale-while-revalidate`: that directive lets a client
      // serve an already-stale response *while* refetching in the
      // background, which would push the real worst case past max-age
      // (a Devin review of this exact fix caught that a 30s SWR window
      // means up to 35s of staleness, not the 5s this comment claims) — for
      // organizer-decision state, bound the worst case exactly at max-age.
      headers: { 'Cache-Control': 'public, max-age=5' },
    }
  );
}
