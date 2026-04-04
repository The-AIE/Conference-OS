export const dynamic = 'force-dynamic';

import { requireAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import SettingsPageClient from './settings-client';

interface SettingsPageProps {
  params: Promise<{
    slug: string;
  }>;
}

export default async function SettingsPage({ params }: SettingsPageProps) {
  const { slug } = await params;
  await requireAdmin();

  const event = await prisma.event.findUnique({
    where: { slug },
    include: {
      venue: {
        include: {
          rooms: {
            where: { isActive: true },
            orderBy: { name: 'asc' },
          },
        },
      },
      ticketTypes: {
        orderBy: { createdAt: 'asc' },
      },
      tracks: {
        include: {
          room: true,
        },
        orderBy: { name: 'asc' },
      },
      customPolicies: {
        orderBy: { displayOrder: 'asc' },
      },
    },
  });

  if (!event) {
    notFound();
  }

  const venues = await prisma.venue.findMany({
    include: {
      rooms: {
        where: { isActive: true },
        orderBy: { name: 'asc' },
      },
    },
    orderBy: { name: 'asc' },
  });

  return (
    <SettingsPageClient
      event={event}
      venues={venues}
    />
  );
}
