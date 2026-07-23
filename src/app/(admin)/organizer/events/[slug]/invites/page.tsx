/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { notFound } from 'next/navigation';
import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { computeInviteFunnel } from '@/lib/invite-lists';
import InvitesManager from './invites-manager';

interface InvitesPageProps {
  params: Promise<{ slug: string }>;
}

export default async function InvitesPage({ params }: InvitesPageProps) {
  const { slug } = await params;
  await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true },
  });

  if (!event) {
    notFound();
  }

  const lists = await prisma.inviteList.findMany({
    where: { eventId: event.id },
    orderBy: [{ createdAt: 'desc' }],
    select: {
      id: true,
      name: true,
      source: true,
      createdAt: true,
      invitees: {
        select: {
          status: true,
          suppressed: true,
          invitedAt: true,
          openedAt: true,
          registeredAt: true,
          registrationId: true,
        },
      },
    },
  });

  return (
    <InvitesManager
      eventId={event.id}
      slug={event.slug}
      eventName={event.name}
      lists={lists.map((list) => {
        const funnel = computeInviteFunnel(list.invitees);
        return {
          id: list.id,
          name: list.name,
          source: list.source,
          createdAt: list.createdAt.toISOString(),
          funnel,
        };
      })}
    />
  );
}
