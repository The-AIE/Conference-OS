/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { getCurrentUser } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { isSchedulePublished } from '@/lib/schedule-visibility';
import { isSessionWithinEventWindow } from '@/lib/schedule-editor';
import {
  resolveSignupCapacity,
  sessionEnforcesOnePerTimeslot,
  shouldOfferSessionSignup,
  waitlistPosition,
} from '@/lib/session-signups';
import { projectWorkshopMaterialsForViewer } from '@/lib/workshop-access';
import { viewerHoldsEventTicket } from '@/lib/workshop-access-server';
import {
  SessionDetail,
  sessionDayKey,
  sessionDayLabel,
  type ScheduleSessionDetail,
} from '../session-detail';
import SessionSignupForm from '../session-signup-form';
import { occupyingInventoryWhere } from '../../register/inventory-core';
import { isEventCapacityExhausted, isEventSellableTicketsSoldOut, resolvePublicTicketCta } from '@/lib/external-ticket';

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
  speakerPhoto: true,
  sessionType: true,
  startTime: true,
  endTime: true,
  capacityOverride: true,
  signupsEnabled: true,
  tags: true,
  room: { select: { name: true, capacity: true } },
  track: { select: { name: true, color: true } },
  virtualSession: { select: { id: true } },
  speakers: {
    orderBy: [{ displayOrder: 'asc' as const }, { name: 'asc' as const }],
    select: {
      name: true,
      title: true,
      company: true,
      imageUrl: true,
      displayOrder: true,
    },
  },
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
  signups: {
    where: { status: { in: ['SIGNED_UP' as const, 'WAITLISTED' as const] } },
    select: {
      id: true,
      status: true,
      email: true,
      clerkUserId: true,
      createdAt: true,
    },
    orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }],
  },
  event: {
    select: {
      id: true,
      name: true,
      slug: true,
      timezone: true,
      scheduleStatus: true,
      startDate: true,
      endDate: true,
      status: true,
      ticketSaleOpen: true,
      totalCapacity: true,
      externalTicketUrl: true,
      ticketTypes: { select: { quantity: true, sold: true, isComped: true, isScholarship: true } },
      sessionSignupsEnabled: true,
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
    select: { ...sessionSelect, event: { select: { ...sessionSelect.event.select,
      _count: { select: { registrations: { where: occupyingInventoryWhere({}) } } },
    } } },
  });
  if (!session || !isSchedulePublished(session.event.scheduleStatus)) return null;
  // Keep parity with the schedule list — out-of-window talks are not public.
  if (
    !isSessionWithinEventWindow(
      session.startTime,
      session.endTime,
      session.event.startDate,
      session.event.endDate,
    )
  ) {
    return null;
  }
  return session;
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

  const ticketCta = resolvePublicTicketCta({
    eventSlug: session.event.slug,
    ticketSaleOpen: session.event.ticketSaleOpen,
    capacityExhausted: isEventCapacityExhausted(session.event),
    allSellableTicketsSoldOut: isEventSellableTicketsSoldOut(session.event.ticketTypes),
    externalTicketUrl: session.event.externalTicketUrl,
    status: session.event.status,
    endDate: session.event.endDate,
  });

  const detail: ScheduleSessionDetail = {
    id: session.id,
    title: session.title,
    description: session.description,
    speakerName: session.speakerName,
    speakerTitle: session.speakerTitle,
    speakerCompany: session.speakerCompany,
    speakerPhoto: session.speakerPhoto,
    speakers: session.speakers.map((s) => ({
      name: s.name,
      title: s.title,
      company: s.company,
      imageUrl: s.imageUrl,
      displayOrder: s.displayOrder,
    })),
    sessionType: session.sessionType,
    startTime: session.startTime.toISOString(),
    endTime: session.endTime.toISOString(),
    roomName: session.room?.name ?? null,
    trackName: session.track?.name ?? null,
    trackColor: session.track?.color ?? null,
    hasVirtualSession: !!session.virtualSession,
    workshopMaterials,
    hasTicketAccess: isWorkshop ? hasTicketAccess : undefined,
    ticketCtaHref: ticketCta.kind === 'hidden' ? null : ticketCta.href,
    ticketCtaExternal: ticketCta.kind === 'external',
  };
  const dayKey = sessionDayKey(detail.startTime, session.event.timezone);
  const dayLabel = sessionDayLabel(detail.startTime, session.event.timezone);
  const scheduleHref = `/events/${session.event.slug}/schedule`;

  const capacity = resolveSignupCapacity(session.capacityOverride);
  const offerSignup = shouldOfferSessionSignup({
    eventSessionSignupsEnabled: session.event.sessionSignupsEnabled,
    sessionSignupsEnabled: session.signupsEnabled,
    capacityOverride: session.capacityOverride,
  });
  const signedUpCount = session.signups.filter((s) => s.status === 'SIGNED_UP').length;
  const waitlistedCount = session.signups.filter((s) => s.status === 'WAITLISTED').length;
  const waitlisted = session.signups.filter((s) => s.status === 'WAITLISTED');
  const enforceOnePerTimeslot = sessionEnforcesOnePerTimeslot(session.tags);

  const user = await getCurrentUser();
  let mySignup: {
    id: string;
    status: 'SIGNED_UP' | 'WAITLISTED';
    waitlistPosition: number | null;
  } | null = null;

  if (user) {
    const mine = session.signups.find(
      (s) => s.clerkUserId && s.clerkUserId === user.id
    );
    if (mine && (mine.status === 'SIGNED_UP' || mine.status === 'WAITLISTED')) {
      mySignup = {
        id: mine.id,
        status: mine.status,
        waitlistPosition:
          mine.status === 'WAITLISTED'
            ? waitlistPosition(waitlisted, mine.id)
            : null,
      };
    }
  }

  const defaultName = user
    ? [user.firstName, user.lastName].filter(Boolean).join(' ').trim()
    : '';
  const defaultEmail = user?.email ?? '';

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

          {offerSignup && capacity != null ? (
            <SessionSignupForm
              eventSlug={session.event.slug}
              sessionId={session.id}
              sessionTitle={session.title}
              view={{
                capacity,
                signedUpCount,
                waitlistedCount,
                mySignup,
                defaultName,
                defaultEmail,
                isSignedIn: !!user?.id,
                enforceOnePerTimeslot,
              }}
            />
          ) : null}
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
