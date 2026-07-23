/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { requireAdminOrDemoEvent } from '@/lib/auth';
import { buildSavedSegmentAudienceWhere } from '@/lib/broadcasts';
import { prisma } from '@/lib/db';
import { isResendConfigured } from '@/lib/resend';
import { compileSegmentFilter } from '@/lib/segments';
import { isTwilioConfigured, normalizePhone } from '@/lib/twilio';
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

  const [ticketTypes, registrations, broadcasts, savedSegmentRows] =
    await Promise.all([
      prisma.ticketType.findMany({
        where: { eventId: event.id },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          name: true,
          isVendor: true,
          isVirtual: true,
          roleKind: true,
        },
      }),
      prisma.registration.findMany({
        where: { eventId: event.id, status: { not: 'CANCELLED' } },
        orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          phone: true,
          smsConsent: true,
          status: true,
          checkInAt: true,
          ticketTypeId: true,
        },
      }),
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

  const attendees = registrations.map((r) => ({
    id: r.id,
    name: `${r.firstName} ${r.lastName}`.trim(),
    email: r.email,
    smsEligible: r.smsConsent === true && normalizePhone(r.phone) !== null,
    status: r.status,
    checkedIn: r.checkInAt != null,
    ticketTypeId: r.ticketTypeId,
  }));

  // Live recipient counts from the #423 compiler (messageability statuses applied).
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
      const matches = await prisma.registration.findMany({
        where,
        select: {
          id: true,
          phone: true,
          smsConsent: true,
        },
      });
      const smsEligibleCount = matches.filter(
        (row) => row.smsConsent === true && normalizePhone(row.phone) !== null
      ).length;
      return {
        id: segment.id,
        name: segment.name,
        recipientCount: matches.length,
        smsEligibleCount,
        compileError: null as string | null,
      };
    })
  );

  return (
    <MessagingClient
      event={{ id: event.id, name: event.name, slug: event.slug }}
      ticketTypes={ticketTypes.map((ticketType) => ({
        ...ticketType,
        isVendor: ticketType.isVendor === true || ticketType.roleKind === 'VENDOR',
        roleKind: ticketType.roleKind,
      }))}
      attendees={attendees}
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
