/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import { format } from 'date-fns';
import VirtualSessionClient from './virtual-session-client';
import VirtualLinkOnlyClient from './virtual-link-only-client';
import { PersonAvatar } from '@/components/person-avatar';
import { isSchedulePublished } from '@/lib/schedule-visibility';
import { getCurrentUser } from '@/lib/auth';
import { buildSignInUrl } from '@/lib/auth-redirect';
import {
  isVirtualLinkOnlyMode,
  isVirtualSessionPast,
  resolveVirtualLinkOnlyCta,
} from '@/lib/virtual-link-only';

interface VirtualSessionPageProps {
  params: Promise<{
    eventSlug: string;
    sessionId: string;
  }>;
}

export async function generateMetadata({ params }: VirtualSessionPageProps) {
  const { eventSlug, sessionId } = await params;

  const session = await prisma.session.findUnique({
    where: { id: sessionId },
    select: {
      title: true, description: true,
      event: { select: { slug: true, name: true, scheduleStatus: true } },
    },
  });

  if (
    !session ||
    session.event.slug !== eventSlug ||
    !isSchedulePublished(session.event.scheduleStatus)
  ) {
    return {
      title: 'Session Not Found',
    };
  }

  return {
    title: `${session.title} - ${session.event.name}`,
    description: session.description || `Join this virtual session at ${session.event.name}`,
  };
}

export default async function VirtualSessionPage({ params }: VirtualSessionPageProps) {
  const { eventSlug, sessionId } = await params;
  const returnPath = `/events/${eventSlug}/virtual/${sessionId}`;
  const user = await getCurrentUser();

  const session = await prisma.session.findUnique({
    where: { id: sessionId },
    select: {
      id: true, title: true, description: true, isPublished: true,
      startTime: true, endTime: true, recordingUrl: true, slidesUrl: true,
      speakerName: true, speakerPhoto: true, speakerBio: true,
      event: {
        select: {
          id: true,
          slug: true,
          name: true,
          eventFormat: true,
          scheduleStatus: true,
          features: true,
          endDate: true,
          status: true,
        },
      },
      virtualSession: { select: {
        id: true, provider: true, status: true, recordingUrl: true,
        attendeeCount: true, peakConcurrent: true, avgWatchTime: true,
      } },
      track: { select: { name: true, color: true } },
      room: { select: { name: true } },
    },
  });

  if (
    !session ||
    session.event.slug !== eventSlug ||
    !session.virtualSession ||
    !isSchedulePublished(session.event.scheduleStatus)
  ) {
    notFound();
  }

  if (!session.isPublished) {
    notFound();
  }

  const linkOnly = isVirtualLinkOnlyMode(session.event);

  // Live access requires identity in both layouts; public recordings remain visible.
  const signInUrl = buildSignInUrl(returnPath);
  const signedOutBanner =
    !user ? (
      <div className="mb-6 rounded-lg border border-nebula-200 bg-nebula-50 px-4 py-3 text-sm text-nebula-900">
        <p className="font-medium">Sign in to join live sessions</p>
        <p className="mt-1 text-nebula-800/90">
          A confirmed event registration is required to join live sessions. Event staff can also join.{' '}
          <Link href={signInUrl} className="font-semibold underline underline-offset-2">
            Sign in to continue
          </Link>

        </p>
      </div>
    ) : null;

  // Match the legacy client's replay window before crossing the client boundary.
  const publicLegacyRecording = isVirtualSessionPast({ endTime: session.endTime }) &&
    session.virtualSession.status !== 'CANCELLED';
  // Serialize dates
  const serializedSession = {
    id: session.id,
    title: session.title,
    recordingUrl: publicLegacyRecording ? session.recordingUrl : null,
    event: { name: session.event.name },
    startTime: session.startTime.toISOString(),
    endTime: session.endTime.toISOString(),
    // Guaranteed non-null: the guard above calls notFound() when absent.
    virtualSession: {
      id: session.virtualSession.id,
      provider: session.virtualSession.provider,
      status: session.virtualSession.status,
      attendeeCount: session.virtualSession.attendeeCount,
      peakConcurrent: session.virtualSession.peakConcurrent,
      avgWatchTime: session.virtualSession.avgWatchTime,
      recordingUrl: publicLegacyRecording ? session.virtualSession.recordingUrl : null,
    },
  };

  const sessionStartDate = format(session.startTime, 'MMMM d, yyyy');
  const sessionStartTime = format(session.startTime, 'h:mm a');
  const sessionEndTime = format(session.endTime, 'h:mm a');

  const linkOnlyCta = linkOnly
    ? resolveVirtualLinkOnlyCta({
        session: {
          provider: session.virtualSession!.provider,
          recordingUrl: session.virtualSession!.recordingUrl,
          status: session.virtualSession!.status,
          startTime: session.startTime,
          endTime: session.endTime,
        },
        event: {
          endDate: session.event.endDate,
          status: session.event.status,
        },
      })
    : null;

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
        {signedOutBanner}
        {/* Breadcrumb */}
        <div className="mb-8">
          <a
            href={`/events/${eventSlug}`}
            className="text-sm font-medium text-nebula-600 hover:text-nebula-700"
          >
            {session.event.name}
          </a>
          <h1 className="text-4xl font-bold text-gray-900 mt-4">{session.title}</h1>
        </div>

        {/* Session Info Card */}
        <div className="bg-white rounded-lg shadow-sm p-8 mb-8">
          <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
            {/* Speaker Info */}
            <div>
              {session.speakerName && (
                <PersonAvatar
                  name={session.speakerName}
                  uploadedAvatarUrl={session.speakerPhoto}
                  className="mb-4 h-24 w-24 text-2xl"
                />
              )}
              {session.speakerName && (
                <div>
                  <p className="text-sm font-medium text-gray-600">Speaker</p>
                  <p className="text-lg font-semibold text-gray-900">{session.speakerName}</p>
                  {session.speakerBio && (
                    <p className="text-sm text-gray-600 mt-2">{session.speakerBio}</p>
                  )}
                </div>
              )}
            </div>

            {/* Session Details */}
            <div className="space-y-4">
              <div>
                <p className="text-sm font-medium text-gray-600">Date & Time</p>
                <p className="text-lg font-semibold text-gray-900">
                  {sessionStartDate}, {sessionStartTime} - {sessionEndTime}
                </p>
              </div>

              {session.track && (
                <div>
                  <p className="text-sm font-medium text-gray-600">Track</p>
                  <div
                    className="inline-block px-3 py-1 rounded-full text-sm font-medium text-white"
                    style={{ backgroundColor: session.track.color || '#3b82f6' }}
                  >
                    {session.track.name}
                  </div>
                </div>
              )}

              {session.room && (
                <div>
                  <p className="text-sm font-medium text-gray-600">Room</p>
                  <p className="text-lg font-semibold text-gray-900">{session.room.name}</p>
                </div>
              )}
            </div>
          </div>

          {/* Description */}
          {session.description && (
            <div className="mt-8 pt-8 border-t border-gray-200">
              <p className="text-gray-700 leading-relaxed whitespace-pre-wrap">
                {session.description}
              </p>
            </div>
          )}

          {/* Session Links */}
          {session.slidesUrl && (
            <div className="mt-8 pt-8 border-t border-gray-200">
              <a
                href={session.slidesUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-nebula-600 hover:text-nebula-700 font-medium"
              >
                View Slides
              </a>
            </div>
          )}
        </div>

        {/* Virtual Session: link-only (1.0 default) or legacy in-app surface */}
        {linkOnly && linkOnlyCta ? (
          <VirtualLinkOnlyClient
            session={{
              provider: session.virtualSession!.provider,
              recordingUrl: linkOnlyCta.kind === 'recording' ? linkOnlyCta.href : null,
              status: session.virtualSession!.status,
              startTime: session.startTime.toISOString(),
              endTime: session.endTime.toISOString(),
              title: session.title,
              eventName: session.event.name,
            }}
            event={{
              endDate: session.event.endDate.toISOString(),
              status: session.event.status,
            }}
            initialCta={linkOnlyCta}
            eventSlug={eventSlug}
            sessionId={session.id}
          />
        ) : (
          <VirtualSessionClient session={serializedSession} eventSlug={eventSlug} />
        )}
      </div>
    </div>
  );
}
