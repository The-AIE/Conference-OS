/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { isResendConfigured } from '@/lib/resend';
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

  const [ticketTypes, registrations, broadcasts] = await Promise.all([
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

  return (
    <MessagingClient
      event={{ id: event.id, name: event.name, slug: event.slug }}
      ticketTypes={ticketTypes.map((ticketType) => ({
        ...ticketType,
        isVendor: ticketType.isVendor === true || ticketType.roleKind === 'VENDOR',
        roleKind: ticketType.roleKind,
      }))}
      attendees={attendees}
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
