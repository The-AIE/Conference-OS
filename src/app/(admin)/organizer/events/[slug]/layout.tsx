/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import type { ReactNode } from 'react';
import { prisma } from '@/lib/db';
import { requireAdminOrDemoEvent } from '@/lib/auth';
import { DemoRoleSelector } from '@/components/demo-discovery';
import EventWorkspaceShell from './event-workspace-shell';

interface EventLayoutProps {
  children: ReactNode;
  params: Promise<{ slug: string }>;
}

/**
 * Event-scoped admin chrome (#274): server layout loads the event name so the
 * sidebar can label the workspace and offer a back path to sitewide Events.
 * Nav tabs remain auto-discovered via organizer/_nav ( #254 / #306 ).
 *
 * Auth: requireAdminOrDemoEvent — admins full access; demoMode events are
 * readable without login. Mutations stay requireAdmin on server actions.
 */
export default async function EventLayout({ children, params }: EventLayoutProps) {
  const { slug } = await params;
  const access = await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { name: true, slug: true, demoMode: true, eventType: true },
  });

  const eventSlug = event?.slug ?? slug;

  return (
    <>
      {/* Demo banner on read-only demo backend pages (demoMode events only). */}
      {event?.demoMode === true && <DemoRoleSelector eventSlug={eventSlug} />}
      <EventWorkspaceShell
        eventName={event?.name ?? slug}
        eventSlug={eventSlug}
        eventType={event?.eventType ?? 'CONFERENCE'}
        readOnly={access.readOnly}
      >
        {children}
      </EventWorkspaceShell>
    </>
  );
}
