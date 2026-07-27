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

export async function GET(request: NextRequest) {
  const slug = new URL(request.url).searchParams.get('slug');

  // No slug → site-level brand from the Organization singleton (#834). The
  // public header used to fall back to a generic rocket + the literal
  // "Conference" on every non-event page, ignoring the logo an organizer
  // had already set at /organizer/organization.
  if (!slug) {
    const organization = await prisma.organization
      .findFirst({ select: { name: true, logoUrl: true } })
      .catch(() => null);

    return NextResponse.json(
      {
        name: organization?.name ?? null,
        logoUrl: organization?.logoUrl ?? null,
        registerCta: null,
        externalTicketUrl: null,
        showRegisterCta: false,
        cfpOpen: false,
        visualTemplate: resolveVisualTemplate(null),
      },
      { headers: { 'Cache-Control': 'public, max-age=60' } }
    );
  }
  const event = await prisma.event.findUnique({
    where: { slug },
    select: {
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
    },
    {
      headers: { 'Cache-Control': 'public, max-age=60' },
    }
  );
}
