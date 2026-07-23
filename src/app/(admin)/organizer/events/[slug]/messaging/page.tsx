/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { requireAdminOrDemoEvent } from '@/lib/auth';
import {
  MESSAGEABLE_STATUSES,
  MESSAGEABLE_VOLUNTEER_STATUSES,
  buildSavedSegmentAudienceWhere,
} from '@/lib/broadcasts';
import { listTicketTypesWithCounts } from '@/lib/broadcast-recipients';
import { prisma } from '@/lib/db';
import { BEEHIIV_COMMUNITY_INTEGRATION_ID } from '@/lib/esp/beehiiv-community-config';
import { isResendConfigured } from '@/lib/resend';
import { compileSegmentFilter } from '@/lib/segments';
import { isTwilioConfigured } from '@/lib/twilio';
import { notFound } from 'next/navigation';
import MessagingClient from './messaging-client';

interface MessagingPageProps {
  params: Promise<{ slug: string }>;
}

export default async function MessagingPage({ params }: MessagingPageProps) {
  const { slug } = await params;
  await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, name: true, slug: true },
  });
  if (!event) notFound();

  // #450: do not load the full registration table. Ticket-type counts come from
  // groupBy; individual pick uses server-side cursor search; send path resolves
  // recipients on the server with a hard take cap. Saved-segment counts use
  // prisma.count (not findMany of every matching row).
  //
  // #178: load sponsor-tier + volunteer aggregates only (small, event-scoped)
  // for group toggles / filter labels — never ship full contact tables for
  // audience math; live mixed counts go through previewBroadcastAudience.
  const [
    ticketTypes,
    broadcasts,
    savedSegmentRows,
    sponsorTiers,
    sponsorContactsByTier,
    volunteerStatusGroups,
    attendeeCount,
    sponsorCount,
    volunteerCount,
    communityIntegration,
  ] = await Promise.all([
    listTicketTypesWithCounts(event.id),
    prisma.broadcast.findMany({
      where: { eventId: event.id },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: {
        id: true,
        channel: true,
        subject: true,
        audienceLabel: true,
        recipientCount: true,
        emailSent: true,
        smsSent: true,
        failedCount: true,
        status: true,
        createdBy: true,
        sentAt: true,
        createdAt: true,
      },
    }),
    prisma.savedSegment.findMany({
      where: { eventId: event.id },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, definition: true },
    }),
    prisma.sponsorTier.findMany({
      where: {
        OR: [
          { eventId: event.id },
          { eventSponsors: { some: { eventId: event.id } } },
        ],
      },
      orderBy: { displayOrder: 'asc' },
      select: { id: true, name: true },
    }),
    prisma.eventSponsor.groupBy({
      by: ['tierId'],
      where: {
        eventId: event.id,
        sponsor: { contactEmail: { not: '' } },
      },
      _count: { _all: true },
    }),
    prisma.volunteerSignup.groupBy({
      by: ['status'],
      where: {
        eventId: event.id,
        status: { in: [...MESSAGEABLE_VOLUNTEER_STATUSES] },
        email: { not: '' },
      },
      _count: { _all: true },
    }),
    prisma.registration.count({
      where: {
        eventId: event.id,
        status: { in: [...MESSAGEABLE_STATUSES] },
      },
    }),
    prisma.eventSponsor.count({
      where: {
        eventId: event.id,
        sponsor: { contactEmail: { not: '' } },
      },
    }),
    prisma.volunteerSignup.count({
      where: {
        eventId: event.id,
        status: { in: [...MESSAGEABLE_VOLUNTEER_STATUSES] },
        email: { not: '' },
      },
    }),
    prisma.eventIntegration.findUnique({
      where: {
        eventId_integrationId: {
          eventId: event.id,
          integrationId: BEEHIIV_COMMUNITY_INTEGRATION_ID,
        },
      },
      select: { enabled: true },
    }),
  ]);

  const tierCountMap = new Map(
    sponsorContactsByTier.map((row) => [row.tierId, row._count._all])
  );
  // volunteerStatusGroups kept for future per-status badges; total is enough for now.
  void volunteerStatusGroups;

  const savedSegments = await Promise.all(
    savedSegmentRows.map(async (segment) => {
      let compiled;
      try {
        compiled = compileSegmentFilter(segment.definition);
      } catch (err) {
        return {
          id: segment.id,
          name: segment.name,
          recipientCount: 0,
          smsEligibleCount: 0,
          compileError:
            err instanceof Error ? err.message : 'Invalid saved segment filter',
        };
      }
      const where = buildSavedSegmentAudienceWhere(event.id, compiled);
      const [recipientCount, smsEligibleCount] = await Promise.all([
        prisma.registration.count({ where }),
        prisma.registration.count({
          where: {
            AND: [where, { smsConsent: true }, { phone: { not: null } }],
          },
        }),
      ]);
      return {
        id: segment.id,
        name: segment.name,
        recipientCount,
        smsEligibleCount,
        compileError: null as string | null,
      };
    })
  );

  return (
    <MessagingClient
      event={{ id: event.id, name: event.name, slug: event.slug }}
      ticketTypes={ticketTypes.map((ticketType) => ({
        id: ticketType.id,
        name: ticketType.name,
        isVendor: ticketType.isVendor,
        isVirtual: ticketType.isVirtual,
        roleKind: ticketType.roleKind ?? undefined,
        activeCount: ticketType.activeCount,
      }))}
      sponsorTiers={sponsorTiers.map((tier) => ({
        id: tier.id,
        name: tier.name,
        contactCount: tierCountMap.get(tier.id) ?? 0,
      }))}
      groupCounts={{
        attendees: attendeeCount,
        sponsors: sponsorCount,
        volunteers: volunteerCount,
      }}
      savedSegments={savedSegments}
      broadcasts={broadcasts.map((b) => ({
        ...b,
        sentAt: b.sentAt ? b.sentAt.toISOString() : null,
        createdAt: b.createdAt.toISOString(),
      }))}
      emailEnabled={isResendConfigured()}
      smsEnabled={isTwilioConfigured()}
      communityPostAvailable={communityIntegration?.enabled === true}
    />
  );
}
