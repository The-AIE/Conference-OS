/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export const dynamic = 'force-dynamic';

import { notFound } from 'next/navigation';
import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { listNavItemRows } from '@/lib/nav-items-query';
import {
  defaultEventFooterNav,
  seedRowsFromNavEntries,
} from '@/lib/nav-items';
import { NavItemEditor } from '@/components/organizer/nav-item-editor';
import { EventFooterEditor } from '@/components/organizer/event-footer-editor';
import { resolvePublicTicketCta } from '@/lib/external-ticket';
import { publicEventNav } from '@/lib/public-event-nav';

interface EventNavigationPageProps {
  params: Promise<{ slug: string }>;
}

/**
 * Seed an empty header editor from the public navigation defaults and an empty footer editor from
 * code-derived columns. Until footer rows are saved, the public footer keeps its built-in flat link
 * list; the first save persists the full visible editor set.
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
      // Same field the public brand path uses for Participate → Submit a Talk.
      cfpOpen: true,
    },
  });
  if (!event) notFound();

  const [dbRows, footerDbRows] = await Promise.all([
    listNavItemRows({
      scope: 'EVENT',
      placement: 'HEADER',
      eventId: event.id,
    }),
    listNavItemRows({
      scope: 'EVENT',
      placement: 'FOOTER',
      eventId: event.id,
    }),
  ]);

  // Same ticket CTA resolution the public brand payload uses
  // (`public-brand.ts` → `public-layout-client.tsx` → `publicEventNav`).
  const ticketCta = resolvePublicTicketCta({
    eventSlug: event.slug,
    ticketSaleOpen: event.ticketSaleOpen,
    externalTicketUrl: event.externalTicketUrl,
    status: event.status,
    endDate: event.endDate,
  });
  // Warn about a missing Register link only while native registration is open. External ticketing and
  // closed events have no active native destination to preserve.
  const registerHref = ticketCta.kind === 'native' ? ticketCta.href : undefined;

  // Seed an empty header editor from the exact publicEventNav inputs so its preview matches the live
  // default tree.
  const rows =
    dbRows.length > 0
      ? dbRows
      : seedRowsFromNavEntries(
          publicEventNav(event.slug, {
            externalTicketUrl:
              ticketCta.kind === 'external' ? ticketCta.href : null,
            showRegister: ticketCta.kind !== 'hidden',
            cfpOpen: event.cfpOpen === true,
          })
        );
  const showingSeededDefaults = dbRows.length === 0;

  // Seed the empty footer editor from code-derived columns; storage changes only on save.
  const footerRows =
    footerDbRows.length > 0
      ? footerDbRows
      : seedRowsFromNavEntries(defaultEventFooterNav(event.slug));
  const showingSeededFooter = footerDbRows.length === 0;

  return (
    <div>
      <div className="mb-8">
        <h1 className="text-2xl font-bold text-white">Navigation</h1>
        <p className="mt-2 max-w-2xl text-gray-400">
          Choose what appears in this event&apos;s public header and footer.
          Leave a section empty (or unsaved) to keep its built-in defaults.
        </p>
      </div>

      <div className="space-y-8">
        <NavItemEditor
          scope="EVENT"
          placement="HEADER"
          eventId={event.id}
          title="Event header"
          description={
            showingSeededDefaults
              ? 'Default items are a preview of what visitors see today. Editing any of them saves the entire list so nothing is dropped.'
              : undefined
          }
          allowGroups
          initialRows={rows}
          registerHref={registerHref}
        />

        <EventFooterEditor
          eventId={event.id}
          eventSlug={event.slug}
          title="Event footer columns"
          description={
            showingSeededFooter
              ? 'Default columns are a preview of a multi-column footer. Editing any of them saves the entire list so nothing is dropped. Until then, the public site still shows the built-in flat link list.'
              : 'These columns replace the built-in flat links on the public event footer. Branding, socials, and the ConferenceOS bar stay fixed.'
          }
          initialRows={footerRows}
        />
      </div>
    </div>
  );
}
