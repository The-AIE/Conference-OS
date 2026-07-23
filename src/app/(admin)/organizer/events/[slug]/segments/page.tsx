/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { notFound } from 'next/navigation';
import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import SegmentsManager from './segments-manager';

interface SegmentsPageProps {
  params: Promise<{ slug: string }>;
}

export default async function SegmentsPage({ params }: SegmentsPageProps) {
  const { slug } = await params;
  await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true },
  });

  if (!event) {
    notFound();
  }

  const [segments, ticketTypes] = await Promise.all([
    prisma.savedSegment.findMany({
      where: { eventId: event.id },
      orderBy: [{ updatedAt: 'desc' }],
      select: {
        id: true,
        name: true,
        definition: true,
        createdBy: true,
        createdAt: true,
        updatedAt: true,
      },
    }),
    prisma.ticketType.findMany({
      where: { eventId: event.id },
      orderBy: [{ name: 'asc' }],
      select: { id: true, name: true },
    }),
  ]);

  return (
    <SegmentsManager
      eventId={event.id}
      slug={event.slug}
      eventName={event.name}
      ticketTypes={ticketTypes}
      segments={segments.map((s) => ({
        id: s.id,
        name: s.name,
        definition: s.definition,
        createdBy: s.createdBy,
        createdAt: s.createdAt.toISOString(),
        updatedAt: s.updatedAt.toISOString(),
      }))}
    />
  );
}
