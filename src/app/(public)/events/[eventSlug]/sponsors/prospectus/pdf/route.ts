/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from '@/lib/db';
import { buildBenefitMatrix, renderProspectusPdf } from '@/lib/prospectus-pdf';
import { publicContactEmail } from '@/lib/placeholder-contact';

export const dynamic = 'force-dynamic';

function htmlNotFound(eventSlug: string): Response {
  const safe = eventSlug
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
  const body = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Event not found</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; margin: 0; padding: 3rem 1.5rem;
      background: #f8fafc; color: #0f172a; line-height: 1.5; }
    main { max-width: 32rem; margin: 0 auto; }
    h1 { font-size: 1.5rem; margin: 0 0 0.75rem; }
    p { margin: 0 0 1rem; color: #475569; }
    a { color: #2563eb; }
    code { font-size: 0.9em; background: #e2e8f0; padding: 0.1em 0.35em; border-radius: 0.25rem; }
  </style>
</head>
<body>
  <main>
    <h1>Event not found</h1>
    <p>We could not find an event for <code>${safe}</code>, so there is no sponsorship prospectus PDF to download.</p>
    <p><a href="/events">Browse events</a></p>
  </main>
</body>
</html>`;
  return new Response(body, {
    status: 404,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
    },
  });
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ eventSlug: string }> }
) {
  const { eventSlug } = await context.params;
  // Retire the public download, including requests using an old bookmark.
  if (eventSlug === 'all-things-ai-2027') {
    return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sponsorship opportunities — All Things AI 2027</title></head><body><main><h1>Explore All Things AI 2027 sponsorships</h1><p>Our team shares package details directly.</p><p><a href="/events/all-things-ai-2027/sponsors/prospectus">View sponsorship opportunities</a></p><p><a href="mailto:sponsors@allthingsai.org">Contact the sponsorship team</a></p></main></body></html>`, {
      status: 410,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'private, no-store',
        'X-Robots-Tag': 'noindex',
      },
    });
  }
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
    // Browser-facing download URL — return a human HTML page, not raw JSON.
    return htmlNotFound(eventSlug);
  }

  const levels = event.sponsorTiers;
  const { benefitNames, matrix } = buildBenefitMatrix(levels);
  const showAvailability = event.showProspectusAvailability === true;
  const contactEmail = publicContactEmail(event.supportEmail);

  const pdf = renderProspectusPdf({
    eventName: event.name,
    brandColor: event.themePrimaryColor,
    supportEmail: contactEmail,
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
