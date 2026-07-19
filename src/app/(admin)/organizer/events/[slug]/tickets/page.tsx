/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { requireAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import TicketsManagerClient from './tickets-manager';
import {
  cleanupExpiredPendingRegistrations,
  getTicketInventoryCounts,
} from '@/app/(public)/events/[eventSlug]/register/inventory';

interface TicketsPageProps {
  params: Promise<{
    slug: string;
  }>;
}

export default async function TicketsPage({ params }: TicketsPageProps) {
  await requireAdmin();

  const { slug } = await params;

  const eventIdentity = await prisma.event.findUnique({
    where: { slug },
    select: { id: true },
  });
  if (!eventIdentity) {
    notFound();
  }
  await cleanupExpiredPendingRegistrations({ eventId: eventIdentity.id });

  const event = await prisma.event.findUnique({
    where: { slug },
    include: {
      ticketTypes: {
        orderBy: { createdAt: 'asc' },
      },
      discountCodes: {
        orderBy: { createdAt: 'desc' },
      },
      registrations: {
        include: {
          ticketType: true,
          discountCode: true,
        },
        orderBy: { createdAt: 'desc' },
      },
      ticketOrders: {
        where: { paymentMethod: 'INVOICE' },
        include: { invoice: true, registrations: { select: { id: true } } },
        orderBy: { createdAt: 'desc' },
      },
      registrationQuestions: {
        orderBy: [{ displayOrder: 'asc' }, { createdAt: 'asc' }],
      },
    },
  });

  if (!event) {
    notFound();
  }

  const inventory = await getTicketInventoryCounts(event.ticketTypes, {
    eventId: event.id,
  });
  const ticketTypes = event.ticketTypes.map((ticket) => ({
    ...ticket,
    sold: inventory.get(ticket.id)?.sold ?? 0,
    held: inventory.get(ticket.id)?.held ?? 0,
    remaining: inventory.get(ticket.id)?.remaining ?? ticket.quantity,
  }));

  return (
    <TicketsManagerClient
      event={event}
      ticketTypes={ticketTypes}
      registrations={event.registrations}
      discountCodes={event.discountCodes}
      invoiceOrders={event.ticketOrders}
      stripeConfigured={Boolean(process.env.STRIPE_SECRET_KEY)}
      registrationQuestions={event.registrationQuestions}
    />
  );
}
