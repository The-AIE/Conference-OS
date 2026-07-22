/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { prisma } from '@/lib/db';
import { isSchedulePublished } from '@/lib/schedule-visibility';
import { projectWorkshopMaterialsForViewer } from '@/lib/workshop-access';
import { viewerHoldsEventTicket } from '@/lib/workshop-access-server';
import {
  SessionDetail,
  sessionDayKey,
  sessionDayLabel,
  type ScheduleSessionDetail,
} from '../session-detail';

interface SessionPageProps {
  params: Promise<{
    eventSlug: string;
    sessionId: string;
  }>;
}

const sessionSelect = {
  id: true,
  title: true,
  description: true,
  speakerName: true,
  speakerTitle: true,
  speakerCompany: true,
  sessionType: true,
  startTime: true,
  endTime: true,
  room: { select: { name: true } },
  track: { select: { name: true, color: true } },
  virtualSession: { select: { id: true } },
  workshopMaterials: {
    orderBy: [{ displayOrder: 'asc' as const }, { id: 'asc' as const }],
    select: {
      id: true,
      title: true,
      description: true,
      url: true,
      kind: true,
      isGated: true,
      displayOrder: true,
    },
  },
  event: {
    select: {
      id: true,
      name: true,
      slug: true,
      timezone: true,
      scheduleStatus: true,
    },
  },
};

const findPublishedSession = cache(async (eventSlug: string, sessionId: string) => {
  const session = await prisma.session.findFirst({
    where: {
      id: sessionId,
      isPublished: true,
      event: { slug: eventSlug },
    },
    select: sessionSelect,
  });
  return session && isSchedulePublished(session.event.scheduleStatus) ? session : null;
});

export async function generateMetadata({ params }: SessionPageProps) {
  const { eventSlug, sessionId } = await params;
  const session = await findPublishedSession(eventSlug, sessionId);
  return {
    title: session ? `${session.title} — ${session.event.name}` : 'Session',
    description: session?.description ?? undefined,
  };
}

export default async function ScheduleSessionPage({ params }: SessionPageProps) {
  const { eventSlug, sessionId } = await params;
  const session = await findPublishedSession(eventSlug, sessionId);
  if (!session) notFound();

  const isWorkshop = session.sessionType === 'WORKSHOP';
  // Ticket check only matters for workshops with materials; still fail-closed
  // server-side so gated URLs never reach the client.
  const hasTicketAccess = isWorkshop
    ? await viewerHoldsEventTicket(session.event.id)
    : false;
  const workshopMaterials = isWorkshop
    ? projectWorkshopMaterialsForViewer(session.workshopMaterials, hasTicketAccess)
    : undefined;

  const detail: ScheduleSessionDetail = {
    id: session.id,
    title: session.title,
    description: session.description,
    speakerName: session.speakerName,
    speakerTitle: session.speakerTitle,
    speakerCompany: session.speakerCompany,
    sessionType: session.sessionType,
    startTime: session.startTime.toISOString(),
    endTime: session.endTime.toISOString(),
    roomName: session.room?.name ?? null,
    trackName: session.track?.name ?? null,
    trackColor: session.track?.color ?? null,
    hasVirtualSession: !!session.virtualSession,
    workshopMaterials,
    hasTicketAccess: isWorkshop ? hasTicketAccess : undefined,
  };
  const dayKey = sessionDayKey(detail.startTime, session.event.timezone);
  const dayLabel = sessionDayLabel(detail.startTime, session.event.timezone);
  const scheduleHref = `/events/${session.event.slug}/schedule`;

  return (
    <main className="min-h-screen bg-gray-50 px-4 py-8 sm:px-6 sm:py-12">
      <div className="mx-auto max-w-4xl">
        <nav aria-label="Breadcrumb" className="mb-8 text-sm text-gray-600">
          <ol className="flex flex-wrap items-center gap-2">
            <li>
              <Link href={`/events/${session.event.slug}`} className="hover:text-nebula-700 hover:underline">
                {session.event.name}
              </Link>
            </li>
            <li aria-hidden="true">
              <ChevronRight className="h-4 w-4" />
            </li>
            <li>
              <Link href={scheduleHref} className="hover:text-nebula-700 hover:underline">
                Schedule
              </Link>
            </li>
            <li aria-hidden="true">
              <ChevronRight className="h-4 w-4" />
            </li>
            <li>
              <Link
                href={`${scheduleHref}#day-${dayKey}`}
                className="hover:text-nebula-700 hover:underline"
              >
                {dayLabel}
              </Link>
            </li>
            <li aria-hidden="true">
              <ChevronRight className="h-4 w-4" />
            </li>
            <li aria-current="page" className="font-semibold text-gray-900">
              {session.title}
            </li>
          </ol>
        </nav>

        <article className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm sm:p-10">
          <SessionDetail
            eventSlug={eventSlug}
            session={detail}
            timezone={session.event.timezone}
            headingLevel={1}
          />
        </article>

        <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-3">
          <Link
            href={scheduleHref}
            className="inline-flex text-sm font-semibold text-nebula-700 hover:underline"
          >
            ← Back to the full schedule
          </Link>
          {session.speakerName && (
            <Link
              href={`/events/${session.event.slug}/speakers/${session.id}/share`}
              className="inline-flex text-sm font-semibold text-nebula-700 hover:underline"
            >
              Speaker share kit →
            </Link>
          )}
        </div>
      </div>
    </main>
  );
}
