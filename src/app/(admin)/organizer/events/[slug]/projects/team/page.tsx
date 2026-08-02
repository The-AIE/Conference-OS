/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { notFound } from 'next/navigation';
import { requireAdminOrDemoEvent } from '@/lib/auth';
import { EVENT_MEMBER_ROLES } from '@/lib/authz';
import { prisma } from '@/lib/db';
import { listEventMembers } from '@/lib/event-member';
import TeamManager from './team-manager';

interface TeamPageProps {
  params: Promise<{ slug: string }>;
}

export default async function TeamPage({ params }: TeamPageProps) {
  const { slug } = await params;
  const access = await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true },
  });
  if (!event) notFound();

  const members = await listEventMembers(event.id);

  return (
    <TeamManager
      eventId={event.id}
      slug={event.slug}
      readOnly={access.readOnly}
      roles={EVENT_MEMBER_ROLES}
      members={members.map((m) => ({
        email: m.email,
        role: m.role,
        userId: m.userId,
      }))}
    />
  );
}
