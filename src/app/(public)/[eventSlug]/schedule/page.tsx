'use client';

import { useEffect, useState } from 'react';
import { format } from 'date-fns';
import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import { Clock, MapPin, Users } from 'lucide-react';

interface SchedulePageProps {
  params: Promise<{
    eventSlug: string;
  }>;
}

interface Track {
  id: string;
  name: string;
  color: string | null;
}

interface SessionItem {
  id: string;
  title: string;
  speakerName: string | null;
  startTime: Date;
  endTime: Date;
  room: {
    name: string;
  } | null;
  track: Track | null;
}

interface GroupedSession extends SessionItem {
  trackName: string;
  timeSlot: string;
}

export default async function SchedulePage({ params }: SchedulePageProps) {
  const { eventSlug } = await params;

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    include: {
      tracks: {
        where: {
          sessions: {
            some: { isPublished: true },
          },
        },
        orderBy: { name: 'asc' },
      },
      sessions: {
        where: { isPublished: true },
        include: {
          track: true,
          room: true,
        },
        orderBy: [
          { startTime: 'asc' },
          { track: { name: 'asc' } },
        ],
      },
    },
  });

  if (!event) {
    notFound();
  }

  const ScheduleContent = () => {
    const [selectedTrackId, setSelectedTrackId] = useState<string | null>(null);

    const filteredSessions = selectedTrackId
      ? event.sessions.filter(
          (session) => session.trackId === selectedTrackId
        )
      : event.sessions;

    const groupedByTime = filteredSessions.reduce(
      (acc, session) => {
        const timeSlot = format(session.startTime, 'h:mm a');
        if (!acc[timeSlot]) {
          acc[timeSlot] = [];
        }
        acc[timeSlot].push(session);
        return acc;
      },
      {} as Record<string, typeof event.sessions>
    );

    const sortedTimeSlots = Object.keys(groupedByTime).sort((a, b) => {
      const timeA = new Date(`2000-01-01 ${a}`).getTime();
      const timeB = new Date(`2000-01-01 ${b}`).getTime();
      return timeA - timeB;
    });

    return (
      <div className="min-h-screen bg-gray-50">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-12">
          <h1 className="text-4xl font-bold text-gray-900 mb-8">
            Conference Schedule
          </h1>

          {/* Track Filter Buttons */}
          {event.tracks.length > 0 && (
            <div className="mb-8">
              <p className="text-sm font-medium text-gray-700 mb-3">
                Filter by Track:
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() => setSelectedTrackId(null)}
                  className={`px-4 py-2 rounded-lg font-medium transition-colors ${
                    selectedTrackId === null
                      ? 'bg-blue-600 text-white'
                      : 'bg-white border border-gray-300 text-gray-700 hover:bg-gray-50'
                  }`}
                >
                  All Tracks
                </button>
                {event.tracks.map((track) => (
                  <button
                    key={track.id}
                    onClick={() => setSelectedTrackId(track.id)}
                    className={`px-4 py-2 rounded-lg font-medium transition-colors ${
                      selectedTrackId === track.id
                        ? 'text-white'
                        : 'bg-white border text-gray-700 hover:bg-gray-50'
                    }`}
                    style={{
                      backgroundColor:
                        selectedTrackId === track.id
                          ? track.color || '#3b82f6'
                          : 'white',
                      borderColor:
                        selectedTrackId === track.id
                          ? 'transparent'
                          : '#d1d5db',
                    }}
                  >
                    {track.name}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Schedule Grid */}
          {filteredSessions.length > 0 ? (
            <div className="space-y-8">
              {sortedTimeSlots.map((timeSlot) => (
                <div key={timeSlot}>
                  <h2 className="text-2xl font-bold text-gray-900 mb-4 sticky top-0 bg-gray-50 py-2">
                    {timeSlot}
                  </h2>
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                    {groupedByTime[timeSlot].map((session) => (
                      <div
                        key={session.id}
                        className="rounded-lg border border-gray-200 bg-white p-6 hover:shadow-lg transition-shadow"
                      >
                        {/* Track Badge */}
                        {session.track && (
                          <div className="flex items-center gap-2 mb-3">
                            <div
                              className="h-3 w-3 rounded-full"
                              style={{
                                backgroundColor:
                                  session.track.color || '#3b82f6',
                              }}
                            />
                            <span className="text-xs font-medium text-gray-600">
                              {session.track.name}
                            </span>
                          </div>
                        )}

                        {/* Session Title */}
                        <h3 className="text-lg font-semibold text-gray-900 mb-2 leading-snug">
                          {session.title}
                        </h3>

                        {/* Speaker Info */}
                        {session.speakerName && (
                          <p className="text-sm text-gray-600 mb-4">
                            by {session.speakerName}
                          </p>
                        )}

                        {/* Meta Information */}
                        <div className="space-y-2 pt-4 border-t border-gray-100">
                          {/* Time */}
                          <div className="flex items-center gap-2 text-sm text-gray-600">
                            <Clock className="h-4 w-4 flex-shrink-0 text-gray-400" />
                            <span>
                              {format(session.startTime, 'h:mm a')} -{' '}
                              {format(session.endTime, 'h:mm a')}
                            </span>
                          </div>

                          {/* Room */}
                          {session.room && (
                            <div className="flex items-center gap-2 text-sm text-gray-600">
                              <MapPin className="h-4 w-4 flex-shrink-0 text-gray-400" />
                              <span>{session.room.name}</span>
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="rounded-lg border border-gray-200 bg-white p-12 text-center">
              <p className="text-gray-600">
                {selectedTrackId
                  ? 'No sessions found for this track'
                  : 'No sessions have been published yet'}
              </p>
            </div>
          )}
        </div>
      </div>
    );
  };

  return <ScheduleContent />;
}
