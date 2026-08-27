/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import Link from "next/link";
import { Video } from "lucide-react";
import { getReadableTextColor } from "@/lib/theme";
import { PrimaryCta, type EventLandingSectionsProps } from "./_shared";

export function ScheduleSection(props: EventLandingSectionsProps) {
  const {
    eventSlug,
    featuredSessions,
    formatSessionTime,
    resolved,
    scheduleSectionTitle = 'Featured Sessions',
    scheduleCtaLabel = 'View Full Schedule',
  } = props;
  if (featuredSessions.length === 0) return null;
  return (
    <section className="py-16" aria-labelledby="featured-sessions-heading">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <h2
          id="featured-sessions-heading"
          className="mb-12 text-3xl font-bold text-gray-900"
        >
          {scheduleSectionTitle}
        </h2>
        <div className="space-y-4">
          {featuredSessions.map((session) => (
            <div
              key={session.id}
              className="rounded-lg border border-gray-200 bg-white p-6 transition-shadow hover:shadow-md"
            >
              <div className="flex items-start justify-between gap-4">
                <div className="flex-1">
                  <h3 className="mb-2 text-xl font-semibold text-gray-900">
                    {session.title}
                  </h3>
                  {session.speakerName && (
                    <p className="mb-2 text-gray-600">by {session.speakerName}</p>
                  )}
                  {session.description && (
                    <p className="text-sm text-gray-600">{session.description}</p>
                  )}
                  {session.virtualSession && (
                    <Link
                      href={`/events/${eventSlug}/virtual/${session.id}`}
                      className="mt-3 inline-flex items-center gap-1.5 text-sm font-semibold text-rocket-600 hover:text-rocket-700"
                    >
                      <Video className="h-4 w-4" aria-hidden="true" />
                      Join virtually
                    </Link>
                  )}
                </div>
                <div className="text-right">
                  {session.track && (
                    <div
                      className="mb-2 inline-block rounded-full px-3 py-1 text-xs font-medium"
                      style={{
                        backgroundColor: session.track.color || '#3b82f6',
                        color: getReadableTextColor(
                          session.track.color || '#3b82f6'
                        ),
                      }}
                    >
                      {session.track.name}
                    </div>
                  )}
                  {session.room && (
                    <p className="text-sm text-gray-500">{session.room.name}</p>
                  )}
                  <p className="mt-1 text-sm text-gray-500">
                    {formatSessionTime(session.startTime)}
                  </p>
                </div>
              </div>
            </div>
          ))}
        </div>
        <div className="mt-8 text-center">
          <PrimaryCta href={`/events/${eventSlug}/schedule`} resolved={resolved}>
            {scheduleCtaLabel}
          </PrimaryCta>
        </div>
      </div>
    </section>
  );
}
