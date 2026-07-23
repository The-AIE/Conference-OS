/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { requireAdminOrDemoEvent } from '@/lib/auth';
import { buildSavedSegmentAudienceWhere } from '@/lib/broadcasts';
import { listTicketTypesWithCounts } from '@/lib/broadcast-recipients';
import { prisma } from '@/lib/db';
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
  const [ticketTypes, broadcasts, savedSegmentRows] = await Promise.all([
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
  ]);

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
      savedSegments={savedSegments}
      broadcasts={broadcasts.map((b) => ({
        ...b,
        sentAt: b.sentAt ? b.sentAt.toISOString() : null,
        createdAt: b.createdAt.toISOString(),
      }))}
      emailEnabled={isResendConfigured()}
      smsEnabled={isTwilioConfigured()}
    />
  );
}
