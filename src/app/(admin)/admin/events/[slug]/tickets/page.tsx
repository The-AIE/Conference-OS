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

interface TicketsPageProps {
  params: Promise<{
    slug: string;
  }>;
}

export default async function TicketsPage({ params }: TicketsPageProps) {
  await requireAdmin();

  const { slug } = await params;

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
    },
  });

  if (!event) {
    notFound();
  }

  return (
    <TicketsManagerClient
      event={event}
      ticketTypes={event.ticketTypes}
      registrations={event.registrations}
      discountCodes={event.discountCodes}
    />
  );
}
