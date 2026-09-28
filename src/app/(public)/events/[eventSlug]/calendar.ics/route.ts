/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
/**
 * GET /events/[eventSlug]/calendar.ics — save-the-date calendar file.
 *
 * One all-day VEVENT built from the event row (the UTC calendar days the site
 * renders, venue, description), so Apple Calendar and desktop clients get the same
 * entry the Google / Outlook buttons on the save-the-date page open.
 * Password-gated private events fail closed like other public event content;
 * DRAFT events are not public and 404. Every response is `private, no-store`.
 */
import type { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { buildEventIcs, eventCalendarEntry } from '@/lib/event-calendar';
import { resolvePublicAppOrigin } from '@/lib/public-app-url';
import { requirePublicEventAccess } from '@/lib/public-event-access';

export const dynamic = 'force-dynamic';

function notFound(): Response {
  return new Response('Event not found\n', {
    status: 404,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'private, no-store',
    },
  });
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ eventSlug: string }> }
) {
  const { eventSlug } = await context.params;

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: {
      slug: true,
      name: true,
      description: true,
      startDate: true,
      endDate: true,
      timezone: true,
      status: true,
      updatedAt: true,
      venue: {
        select: { name: true, address: true, city: true, state: true, zip: true },
      },
    },
  });

  // Status first: a DRAFT (non-public) event 404s before any password
  // challenge, so the 401 cannot reveal that the slug exists.
  if (!event || event.status === 'DRAFT') return notFound();

  const access = await requirePublicEventAccess(request, eventSlug);
  if (!access.ok) {
    if (access.response.status === 404) return notFound();
    access.response.headers.set('Cache-Control', 'private, no-store');
    return access.response;
  }

  // Same replacement as the prospectus PDF route: no CR/LF, quotes or other
  // header-breaking characters can reach Content-Disposition.
  const safeSlug = event.slug.replace(/[^a-zA-Z0-9-_]/g, '-');
  const ics = buildEventIcs(eventCalendarEntry(event, resolvePublicAppOrigin()));

  return new Response(ics, {
    status: 200,
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': `attachment; filename="${safeSlug}.ics"`,
      // Never shared-cacheable, public events included: if an organizer
      // makes the event private or password-gated, a CDN copy must not keep
      // serving its details (visibility changes only revalidate the page).
      'Cache-Control': 'private, no-store',
    },
  });
}
