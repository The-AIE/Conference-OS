/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { NextResponse } from 'next/server';
import { isNextControlFlowError } from '@/lib/api-validation';
import { prisma } from '@/lib/db';
import { errorResponseFromUnknown } from '@/lib/errors';
import { getEventTypeCapabilities } from '@/lib/event-type';
import { resolvePublicTicketCta } from '@/lib/external-ticket';

export const dynamic = 'force-dynamic';

export interface NextEventCta {
  label: string;
  href: string;
  external: boolean;
}

export interface NextEventPayload {
  name: string;
  slug: string;
  startDate: Date;
  /** The bar's call to action; null when the event has none to offer. */
  cta: NextEventCta | null;
}

/**
 * Tickets when the public ticket CTA resolves (#784: hidden / native
 * /register / external), otherwise the owner's configured hero CTA from the
 * event page (e.g. a save-the-date page before sales open). The bar never
 * needs inventory detail: /register itself explains sold-out states.
 */
function resolveBarCta(event: {
  slug: string;
  eventType: string | null;
  ticketSaleOpen: boolean;
  externalTicketUrl: string | null;
  status: string;
  endDate: Date;
  pageConfig: { heroCtaLabel: string | null; heroCtaHref: string | null } | null;
}): NextEventCta | null {
  const tickets = resolvePublicTicketCta({
    eventSlug: event.slug,
    ticketSaleOpen: event.ticketSaleOpen,
    externalTicketUrl: event.externalTicketUrl,
    status: event.status,
    endDate: event.endDate,
  });
  if (tickets.kind !== 'hidden') {
    return {
      label: getEventTypeCapabilities(event.eventType).registerCtaLabel,
      href: tickets.href,
      external: tickets.kind === 'external',
    };
  }
  const label = event.pageConfig?.heroCtaLabel?.trim();
  const href = event.pageConfig?.heroCtaHref?.trim();
  if (label && href) {
    return { label, href, external: /^https?:\/\//i.test(href) };
  }
  return null;
}

// Backs the site-wide sticky countdown bar (StickyCountdownBar). Same
// "next published event, soonest first" query as the homepage's nextEvent
// lookup — kept as a tiny API route (rather than a server prop) because
// the bar itself lives in the root layout, which needs to stay a client
// component to read the current pathname and hide itself on
// /organizer, /sign-in, etc.
export async function GET() {
  try {
    const event = await prisma.event.findFirst({
      where: {
        status: 'PUBLISHED',
        startDate: { gte: new Date() },
        // #116: private events are unlisted (countdown bar is public marketing).
        OR: [{ visibility: null }, { visibility: 'PUBLIC' }],
      },
      orderBy: { startDate: 'asc' },
      select: {
        name: true,
        slug: true,
        startDate: true,
        endDate: true,
        status: true,
        eventType: true,
        ticketSaleOpen: true,
        externalTicketUrl: true,
        pageConfig: { select: { heroCtaLabel: true, heroCtaHref: true } },
      },
    });
    if (!event) {
      return NextResponse.json(null, {
        headers: { 'Cache-Control': 'public, max-age=300' },
      });
    }
    // Only public fields leave the route; ticketing/page-config internals do not.
    const payload: NextEventPayload = {
      name: event.name,
      slug: event.slug,
      startDate: event.startDate,
      cta: resolveBarCta(event),
    };
    return NextResponse.json(payload, {
      headers: { 'Cache-Control': 'public, max-age=300' },
    });
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}
