/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import { toSlackSettingsDto } from '@/lib/integrations/slack';
import SettingsPageClient from './settings-client';

interface SettingsPageProps {
  params: Promise<{
    slug: string;
  }>;
  searchParams?: Promise<{
    tab?: string | string[];
  }>;
}

export default async function SettingsPage({ params, searchParams }: SettingsPageProps) {
  const { slug } = await params;
  await requireAdminOrDemoEvent(slug);
  const requestedTab = (await searchParams)?.tab;
  const initialTab = Array.isArray(requestedTab) ? requestedTab[0] : requestedTab;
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
      faqItems: {
        orderBy: [{ displayOrder: 'asc' }, { createdAt: 'asc' }],
      },
      pageConfig: true,
    },
  });

  if (!event) {
    notFound();
  }

  const [venues, slackIntegration, testimonials] = await Promise.all([
    prisma.venue.findMany({
      include: {
        rooms: {
          where: { isActive: true },
          orderBy: { name: 'asc' },
        },
      },
      orderBy: { name: 'asc' },
    }),
    // Never select webhookUrl in the render path. React receives only the
    // redacted status DTO produced below.
    prisma.slackIntegration.findUnique({
      where: { eventId: event.id },
      select: { enabled: true, triggers: true },
    }),
    prisma.eventTestimonial.findMany({
      where: { eventId: event.id },
      orderBy: [{ isHighlighted: 'desc' }, { createdAt: 'desc' }],
    }),
  ]);

  return (
    <SettingsPageClient
      event={event}
      venues={venues}
      slackSettings={toSlackSettingsDto(slackIntegration)}
      testimonials={testimonials}
      initialTab={initialTab}
    />
  );
}
