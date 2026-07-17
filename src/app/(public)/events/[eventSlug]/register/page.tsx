/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import RegisterClient from './register-client';

interface RegisterPageProps {
  params: Promise<{
    eventSlug: string;
  }>;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ eventSlug: string }>;
}) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({ where: { slug: eventSlug } });
  return {
    title: event ? `Register — ${event.name}` : 'Register',
  };
}

export default async function RegisterPage({ params }: RegisterPageProps) {
  const { eventSlug } = await params;

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    include: {
      ticketTypes: {
        where: {
          saleStartsAt: { lte: new Date() },
          OR: [{ saleEndsAt: null }, { saleEndsAt: { gte: new Date() } }],
        },
        orderBy: { createdAt: 'asc' },
      },
      discountCodes: {
        where: {
          OR: [{ expiresAt: null }, { expiresAt: { gte: new Date() } }],
        },
      },
      registrations: true,
    },
  });

  if (!event) {
    notFound();
  }

  if (!event.ticketSaleOpen) {
    notFound();
  }

  if (event.ticketTypes.length === 0) {
    notFound();
  }

  return (
    <RegisterClient
      event={event}
      ticketTypes={event.ticketTypes}
      discountCodes={event.discountCodes}
      registrationCount={event.registrations.length}
      totalCapacity={event.totalCapacity || 0}
    />
  );
}
