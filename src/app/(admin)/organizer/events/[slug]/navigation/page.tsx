/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { notFound } from 'next/navigation';
import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { listNavItemRows } from '@/lib/nav-items-query';
import { NavItemEditor } from '@/components/organizer/nav-item-editor';
import { resolvePublicTicketCta } from '@/lib/external-ticket';

interface EventNavigationPageProps {
  params: Promise<{ slug: string }>;
}

/**
 * #832: per-event navigation editor. Overrides `publicEventNav()`'s
 * computed header links for this one event when the organizer adds any
 * rows here; an empty section keeps the computed defaults (Get Involved,
 * Schedule, Speakers, Sponsors, Partners, About).
 */
export default async function EventNavigationPage({
  params,
}: EventNavigationPageProps) {
  const { slug } = await params;
  await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: {
      id: true,
      slug: true,
      ticketSaleOpen: true,
      externalTicketUrl: true,
      status: true,
      endDate: true,
    },
  });
  if (!event) notFound();

  const rows = await listNavItemRows({
    scope: 'EVENT',
    placement: 'HEADER',
    eventId: event.id,
  });

  // #832 guardrail input: only warn about a missing Register link when
  // registration is actually native + open right now — an external-ticket
  // or closed event has no native Register page to point at in the first
  // place, so there is nothing to orphan.
  const ticketCta = resolvePublicTicketCta({
    eventSlug: event.slug,
    ticketSaleOpen: event.ticketSaleOpen,
    externalTicketUrl: event.externalTicketUrl,
    status: event.status,
    endDate: event.endDate,
  });
  const registerHref = ticketCta.kind === 'native' ? ticketCta.href : undefined;

  return (
    <div>
      <div className="mb-8">
        <h1 className="text-2xl font-bold text-white">Navigation</h1>
        <p className="mt-2 max-w-2xl text-gray-400">
          Choose what appears in this event&apos;s public header. Leave it
          empty to keep the built-in defaults.
        </p>
      </div>
      <NavItemEditor
        scope="EVENT"
        placement="HEADER"
        eventId={event.id}
        title="Event header"
        allowGroups
        initialRows={rows}
        registerHref={registerHref}
      />
    </div>
  );
}
