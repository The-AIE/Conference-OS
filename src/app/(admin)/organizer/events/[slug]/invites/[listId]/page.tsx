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
import InviteListDetail from './invite-list-detail';

interface ListDetailPageProps {
  params: Promise<{ slug: string; listId: string }>;
}

export default async function InviteListDetailPage({
  params,
}: ListDetailPageProps) {
  const { slug, listId } = await params;
  await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true },
  });
  if (!event) notFound();

  const list = await prisma.inviteList.findFirst({
    where: { id: listId, eventId: event.id },
    select: {
      id: true,
      name: true,
      source: true,
      createdAt: true,
      invitees: {
        orderBy: [{ createdAt: 'desc' }],
        select: {
          id: true,
          email: true,
          name: true,
          status: true,
          suppressed: true,
          invitedAt: true,
          openedAt: true,
          registeredAt: true,
          registrationId: true,
          claimTokenExpiresAt: true,
        },
      },
    },
  });
  if (!list) notFound();

  const funnel = computeInviteFunnel(list.invitees);

  return (
    <InviteListDetail
      slug={event.slug}
      eventName={event.name}
      list={{
        id: list.id,
        name: list.name,
        source: list.source,
        createdAt: list.createdAt.toISOString(),
        funnel,
        invitees: list.invitees.map((inv) => ({
          id: inv.id,
          email: inv.email,
          name: inv.name,
          status: inv.status,
          suppressed: inv.suppressed,
          invitedAt: inv.invitedAt ? inv.invitedAt.toISOString() : null,
          openedAt: inv.openedAt ? inv.openedAt.toISOString() : null,
          registeredAt: inv.registeredAt
            ? inv.registeredAt.toISOString()
            : null,
          registrationId: inv.registrationId,
          claimTokenExpiresAt: inv.claimTokenExpiresAt
            ? inv.claimTokenExpiresAt.toISOString()
            : null,
        })),
      }}
    />
  );
}
