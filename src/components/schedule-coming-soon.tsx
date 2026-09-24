/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import Link from "next/link";
import { CalendarClock } from "lucide-react";

interface ScheduleComingSoonProps {
  eventName: string;
  eventSlug: string;
}

export function ScheduleComingSoon({
  eventName,
  eventSlug,
}: ScheduleComingSoonProps) {
  return (
    <main className="min-h-screen bg-gray-50 px-4 py-16 sm:px-6">
      <div className="mx-auto max-w-2xl rounded-2xl border border-gray-200 bg-white p-8 text-center shadow-sm sm:p-12">
        <span className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-full bg-nebula-50 text-nebula-700">
          <CalendarClock className="h-7 w-7" aria-hidden="true" />
        </span>
        <p className="mb-2 font-mono text-sm font-semibold uppercase tracking-wider text-nebula-700">
          {eventName}
        </p>
        <h1 className="text-3xl font-bold text-gray-900 sm:text-4xl">
          Schedule coming soon
        </h1>
        <p className="mx-auto mt-4 max-w-xl text-base leading-7 text-gray-600">
          The organizers are still finalizing sessions, speakers, rooms, and
          times. Check back soon for the published schedule.
        </p>
        {eventSlug === "all-things-ai-2027" && (
          <div className="mt-6 flex flex-wrap justify-center gap-4 text-sm font-semibold text-nebula-700">
            <Link
              href={`/events/${eventSlug}/sponsors/prospectus#program`}
              className="underline underline-offset-4"
            >
              Explore the 2027 program overview
            </Link>
            <Link
              href={`/events/${eventSlug}/save-the-date`}
              className="underline underline-offset-4"
            >
              Get program announcements
            </Link>
          </div>
        )}
        <Link
          href={`/events/${eventSlug}`}
          className="mt-8 inline-flex rounded-full bg-nebula-600 px-5 py-3 text-sm font-semibold text-white hover:bg-nebula-700"
        >
          Back to event home
        </Link>
      </div>
    </main>
  );
}
