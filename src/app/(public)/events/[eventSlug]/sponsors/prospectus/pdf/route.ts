/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from '@/lib/db';
import { buildBenefitMatrix, renderProspectusPdf } from '@/lib/prospectus-pdf';

export const dynamic = 'force-dynamic';

export async function GET(
  _request: Request,
  context: { params: Promise<{ eventSlug: string }> }
) {
  const { eventSlug } = await context.params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: {
      name: true,
      supportEmail: true,
      themePrimaryColor: true,
      showProspectusAvailability: true,
      sponsorTiers: {
        where: { isPublished: true, kind: 'LEVEL' },
        orderBy: { displayOrder: 'asc' },
        include: {
          benefitItems: { orderBy: { displayOrder: 'asc' } },
          _count: { select: { eventSponsors: true } },
        },
      },
      sponsorAddOns: {
        where: { isActive: true },
        orderBy: { displayOrder: 'asc' },
        include: { _count: { select: { purchases: true } } },
      },
    },
  });

  if (!event) {
    return Response.json({ error: 'Event not found' }, { status: 404 });
  }

  const levels = event.sponsorTiers;
  const { benefitNames, matrix } = buildBenefitMatrix(levels);
  const showAvailability = event.showProspectusAvailability === true;

  const pdf = renderProspectusPdf({
    eventName: event.name,
    brandColor: event.themePrimaryColor,
    supportEmail: event.supportEmail,
    showAvailability,
    tiers: levels.map((t) => ({
      name: t.name,
      priceCents: t.price,
      description: t.description,
      maxSponsors: t.maxSponsors,
      soldCount: t._count.eventSponsors,
      benefits: t.benefitItems.map((b) => ({
        name: b.name,
        quantity: b.quantity,
        description: b.description,
      })),
    })),
    addOns: event.sponsorAddOns.map((a) => ({
      name: a.name,
      priceCents: a.price,
      description: a.description,
      inventory: a.inventory,
      soldCount: a._count.purchases,
    })),
    benefitNames,
    matrix,
  });

  const safeSlug = eventSlug.replace(/[^a-zA-Z0-9-_]/g, '-');
  return new Response(new Uint8Array(pdf), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${safeSlug}-sponsorship-prospectus.pdf"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
