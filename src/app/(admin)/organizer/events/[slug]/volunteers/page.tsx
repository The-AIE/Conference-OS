/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { notFound } from 'next/navigation';
import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { countActiveSignups } from '@/lib/volunteers-core';
import VolunteersManager from './volunteers-manager';

interface VolunteersPageProps {
  params: Promise<{ slug: string }>;
}

export default async function VolunteersPage({ params }: VolunteersPageProps) {
  const { slug } = await params;
  await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true },
  });

  if (!event) {
    notFound();
  }

  const needs = await prisma.volunteerNeed.findMany({
    where: { eventId: event.id },
    orderBy: [{ displayOrder: 'asc' }, { createdAt: 'asc' }],
    include: {
      signups: {
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          notes: true,
          status: true,
          createdAt: true,
        },
      },
    },
  });

  return (
    <VolunteersManager
      eventId={event.id}
      slug={event.slug}
      eventName={event.name}
      needs={needs.map((need) => {
        const activeCount = countActiveSignups(need.signups);
        return {
          id: need.id,
          title: need.title,
          description: need.description,
          slotsNeeded: need.slotsNeeded,
          location: need.location,
          startTime: need.startTime ? need.startTime.toISOString() : null,
          endTime: need.endTime ? need.endTime.toISOString() : null,
          displayOrder: need.displayOrder,
          isPublished: need.isPublished,
          activeCount,
          signups: need.signups.map((s) => ({
            id: s.id,
            name: s.name,
            email: s.email,
            phone: s.phone,
            notes: s.notes,
            status: s.status,
            createdAt: s.createdAt.toISOString(),
          })),
        };
      })}
    />
  );
}
