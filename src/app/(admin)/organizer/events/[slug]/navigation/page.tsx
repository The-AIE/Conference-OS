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
 * #832 / #1223 / #1232: per-event navigation editor. Header section
 * overrides `publicEventNav()` when EVENT HEADER rows exist; with zero rows
 * the editor seeds that same `publicEventNav()` tree so the organizer sees
 * (and first-saves) the live header instead of an empty list. Footer section
 * overrides `EventPublicFooter`'s link area when EVENT FOOTER rows exist;
 * with zero footer rows the editor seeds the Conference / Community /
 * Connect defaults. Both sections share the #1223 seed+materialize pattern:
 * the first save persists the full visible set, not just the touched item.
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
      // Same field the public brand path uses for Get Involved → Submit a Talk.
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
  // #832 guardrail input: only warn about a missing Register link when
  // registration is actually native + open right now — an external-ticket
  // or closed event has no native Register page to point at in the first
  // place, so there is nothing to orphan.
  const registerHref = ticketCta.kind === 'native' ? ticketCta.href : undefined;

  // #1223: zero DB rows → seed editor with the exact live defaults. Do not
  // invent options; mirror the public client's publicEventNav call.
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

  // #1232: zero FOOTER rows → seed editor with code-derived columns.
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
