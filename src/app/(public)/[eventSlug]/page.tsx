export const dynamic = 'force-dynamic';

import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import { format } from 'date-fns';
import { Calendar, MapPin, Users, Clock } from 'lucide-react';
import { EventWrapper } from './event-wrapper';

interface EventPageProps {
  params: Promise<{
    eventSlug: string;
  }>;
}

export async function generateMetadata({ params }: EventPageProps) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
  });

  if (!event) {
    return {
      title: 'Event Not Found',
    };
  }

  return {
    title: event.name,
    description: event.description || 'Join us at this amazing conference',
  };
}

export default async function EventPage({ params }: EventPageProps) {
  const { eventSlug } = await params;

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    include: {
      venue: true,
      tracks: {
        where: { sessions: { some: { isPublished: true } } },
        include: {
          sessions: {
            where: { isPublished: true },
            take: 1,
          },
        },
      },
      sessions: {
        where: { isPublished: true },
        include: { track: true, room: true },
        take: 6,
        orderBy: { startTime: 'asc' },
      },
    },
  });

  if (!event) {
    notFound();
  }

  const eventStartDate = format(event.startDate, 'MMMM d, yyyy');
  const eventEndDate = format(event.endDate, 'MMMM d, yyyy');
  const dateRange =
    eventStartDate === eventEndDate
      ? eventStartDate
      : `${eventStartDate} – ${eventEndDate}`;

  return (
    <EventWrapper
      eventSlug={eventSlug}
      agentName={event.agentName}
      agentEnabled={event.agentEnabled}
    >
      <div className="flex flex-col">
      {/* Hero Section */}
      {event.bannerUrl && (
        <div className="relative h-64 sm:h-80 md:h-96 w-full overflow-hidden bg-gray-900">
          <img
            src={event.bannerUrl}
            alt={event.name}
            className="h-full w-full object-cover"
          />
          <div className="absolute inset-0 bg-black/40" />
        </div>
      )}

      {/* Event Header */}
      <div className={`${event.bannerUrl ? '-mt-20' : ''} relative z-10`}>
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-12">
          <div className={event.bannerUrl ? 'bg-white rounded-lg shadow-lg p-8' : ''}>
            <h1 className="text-4xl font-bold text-gray-900 mb-4">{event.name}</h1>

            {/* Event Info Grid */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4 mb-8">
              {/* Date */}
              <div className="flex items-start gap-3">
                <Calendar className="h-6 w-6 text-blue-600 flex-shrink-0 mt-1" />
                <div>
                  <p className="text-sm font-medium text-gray-600">Date</p>
                  <p className="text-lg font-semibold text-gray-900">{dateRange}</p>
                </div>
              </div>

              {/* Venue */}
              {event.venue && (
                <div className="flex items-start gap-3">
                  <MapPin className="h-6 w-6 text-blue-600 flex-shrink-0 mt-1" />
                  <div>
                    <p className="text-sm font-medium text-gray-600">Location</p>
                    <p className="text-lg font-semibold text-gray-900">{event.venue.name}</p>
                    <p className="text-sm text-gray-600">
                      {event.venue.city}, {event.venue.state}
                    </p>
                  </div>
                </div>
              )}

              {/* Capacity */}
              {event.totalCapacity && (
                <div className="flex items-start gap-3">
                  <Users className="h-6 w-6 text-blue-600 flex-shrink-0 mt-1" />
                  <div>
                    <p className="text-sm font-medium text-gray-600">Capacity</p>
                    <p className="text-lg font-semibold text-gray-900">
                      {event.totalCapacity} attendees
                    </p>
                  </div>
                </div>
              )}

              {/* Format */}
              <div className="flex items-start gap-3">
                <Clock className="h-6 w-6 text-blue-600 flex-shrink-0 mt-1" />
                <div>
                  <p className="text-sm font-medium text-gray-600">Format</p>
                  <p className="text-lg font-semibold text-gray-900 capitalize">
                    {event.eventFormat.replace(/_/g, ' ').toLowerCase()}
                  </p>
                </div>
              </div>
            </div>

            {/* Description */}
            {event.description && (
              <div className="mb-8">
                <p className="text-lg text-gray-700 leading-relaxed">{event.description}</p>
              </div>
            )}

            {/* CTA Buttons */}
            <div className="flex flex-wrap gap-3 mb-8">
              {event.ticketSaleOpen && (
                <Link
                  href={`/${eventSlug}/tickets`}
                  className="inline-flex items-center justify-center rounded-lg bg-blue-600 px-6 py-3 font-semibold text-white hover:bg-blue-700 transition-colors"
                >
                  Get Tickets
                </Link>
              )}
              {event.cfpOpen && (
                <Link
                  href={`/${eventSlug}/cfp`}
                  className="inline-flex items-center justify-center rounded-lg bg-purple-600 px-6 py-3 font-semibold text-white hover:bg-purple-700 transition-colors"
                >
                  Submit a Talk
                </Link>
              )}
              {event.scholarshipOpen && (
                <Link
                  href={`/${eventSlug}/scholarships`}
                  className="inline-flex items-center justify-center rounded-lg bg-green-600 px-6 py-3 font-semibold text-white hover:bg-green-700 transition-colors"
                >
                  Apply for Scholarship
                </Link>
              )}
              <Link
                href={`/${eventSlug}/schedule`}
                className="inline-flex items-center justify-center rounded-lg border-2 border-gray-300 px-6 py-3 font-semibold text-gray-700 hover:bg-gray-50 transition-colors"
              >
                View Schedule
              </Link>
            </div>

            {/* Social Links */}
            {(event.xHandle || event.linkedinUrl || event.websiteUrl) && (
              <div className="flex gap-4 pb-8 border-b border-gray-200">
                {event.xHandle && (
                  <a
                    href={`https://twitter.com/${event.xHandle}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-sm font-medium text-blue-600 hover:text-blue-700"
                  >
                    Twitter
                  </a>
                )}
                {event.linkedinUrl && (
                  <a
                    href={event.linkedinUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-sm font-medium text-blue-600 hover:text-blue-700"
                  >
                    LinkedIn
                  </a>
                )}
                {event.websiteUrl && (
                  <a
                    href={event.websiteUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-sm font-medium text-blue-600 hover:text-blue-700"
                  >
                    Website
                  </a>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Tracks Section */}
      {event.tracks.length > 0 && (
        <div className="bg-gray-50 py-16">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <h2 className="text-3xl font-bold text-gray-900 mb-12">Conference Tracks</h2>
            <div className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
              {event.tracks.map((track) => (
                <div key={track.id} className="rounded-lg border border-gray-200 bg-white p-6">
                  <div
                    className="h-2 w-12 rounded-full mb-4"
                    style={{ backgroundColor: track.color || '#3b82f6' }}
                  />
                  <h3 className="text-xl font-semibold text-gray-900 mb-2">{track.name}</h3>
                  {track.description && (
                    <p className="text-gray-600">{track.description}</p>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Featured Sessions */}
      {event.sessions.length > 0 && (
        <div className="py-16">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <h2 className="text-3xl font-bold text-gray-900 mb-12">Featured Sessions</h2>
            <div className="space-y-4">
              {event.sessions.map((session) => (
                <div
                  key={session.id}
                  className="rounded-lg border border-gray-200 bg-white p-6 hover:shadow-md transition-shadow"
                >
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex-1">
                      <h3 className="text-xl font-semibold text-gray-900 mb-2">
                        {session.title}
                      </h3>
                      {session.speakerName && (
                        <p className="text-gray-600 mb-2">by {session.speakerName}</p>
                      )}
                      {session.description && (
                        <p className="text-gray-600 text-sm">{session.description}</p>
                      )}
                    </div>
                    <div className="text-right">
                      {session.track && (
                        <div
                          className="inline-block px-3 py-1 rounded-full text-xs font-medium text-white mb-2"
                          style={{
                            backgroundColor: session.track.color || '#3b82f6',
                          }}
                        >
                          {session.track.name}
                        </div>
                      )}
                      {session.room && (
                        <p className="text-sm text-gray-500">{session.room.name}</p>
                      )}
                      <p className="text-sm text-gray-500 mt-1">
                        {format(session.startTime, 'MMM d, h:mm a')}
                      </p>
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-8 text-center">
              <Link
                href={`/${eventSlug}/schedule`}
                className="inline-flex items-center justify-center rounded-lg bg-blue-600 px-6 py-3 font-semibold text-white hover:bg-blue-700 transition-colors"
              >
                View Full Schedule
              </Link>
            </div>
          </div>
        </div>
      )}
    </div>
    </EventWrapper>
  );
}
