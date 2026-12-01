/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export const dynamic = 'force-dynamic';

import { UNPAID_ORDER_HOLD_NOTICE } from "@/app/(public)/events/[eventSlug]/register/inventory-policy";
import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import TicketTypesManagerClient from './ticket-types-manager';
import { TicketingNav } from '../ticketing-ui';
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
  const { slug } = await params;
  await requireAdminOrDemoEvent(slug);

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
    select: {
      id: true,
      name: true,
      ticketTypes: {
        orderBy: { createdAt: 'asc' },
        include: { _count: { select: { registrations: true } } },
      },
    },
  });

  if (!event) {
    notFound();
  }

  const inventory = await getTicketInventoryCounts(event.ticketTypes, {
    eventId: event.id,
  });
  const ticketTypes = event.ticketTypes.map(({ _count, ...ticket }) => ({
    ...ticket,
    hasRegistrations: _count.registrations > 0,
    sold: inventory.get(ticket.id)?.sold ?? 0,
    held: inventory.get(ticket.id)?.held ?? 0,
    remaining: inventory.get(ticket.id)?.remaining ?? ticket.quantity,
  }));

  return (
    <div className="min-h-screen bg-gray-900 p-6 text-white">
      <div className="mx-auto max-w-7xl">
        <header className="mb-6">
          <p className="text-sm font-medium text-gray-400">Ticketing</p>
          <h1 className="mt-1 text-3xl font-bold tracking-tight">{event.name}</h1>
          <p className="mt-2 text-sm text-gray-400">
            Manage ticket types, pricing, and inventory for this event.
          </p>
          <p className="mt-2 text-sm text-gray-400">{UNPAID_ORDER_HOLD_NOTICE}</p>
        </header>
        <TicketingNav slug={slug} active="tickets" />
        <TicketTypesManagerClient
          event={{ id: event.id, name: event.name }}
          ticketTypes={ticketTypes}/>
      </div>
    </div>
  );
}
