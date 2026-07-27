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
  if (!slug) {
    return NextResponse.json({ error: 'Missing slug' }, { status: 400 });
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
      // #661: public header/nav must be template-aware.
      visualTemplate: resolveVisualTemplate(event.features),
    },
    {
      headers: { 'Cache-Control': 'public, max-age=60' },
    }
  );
}
