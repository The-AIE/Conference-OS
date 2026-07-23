/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import Link from 'next/link';
import { CalendarDays, Sunrise } from 'lucide-react';
import type { MorningBrief } from '@/lib/morning-brief';

const ROLE_LABELS: Record<MorningBrief['role'], string> = {
  attendee: 'Attendee',
  speaker: 'Speaker',
  sponsor: 'Sponsor',
  volunteer: 'Volunteer',
  vendor: 'Vendor',
  organizer: 'Organizer',
  reviewer: 'Reviewer',
};

/**
 * In-app "today" morning brief card (B27 primary surface).
 * Server component — content is assembled server-side.
 */
export function MorningBriefCard({ brief }: { brief: MorningBrief }) {
  return (
    <section
      aria-labelledby="morning-brief-heading"
      className="rounded-xl border border-amber-200 bg-gradient-to-br from-amber-50 via-white to-orange-50 p-6 shadow-sm"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-widest text-amber-800">
            <Sunrise className="h-3.5 w-3.5" aria-hidden="true" />
            Morning brief · {ROLE_LABELS[brief.role]}
          </p>
          <h2
            id="morning-brief-heading"
            className="mt-1 text-xl font-bold text-gray-900"
          >
            {brief.headline}
          </h2>
          <p className="mt-1 flex items-center gap-1.5 text-sm text-gray-600">
            <CalendarDays className="h-4 w-4 shrink-0" aria-hidden="true" />
            {brief.dayLabel}
          </p>
        </div>
      </div>

      <div className="mt-5 space-y-4">
        {brief.sections.map((section) => (
          <div key={section.id}>
            <h3 className="text-sm font-semibold text-gray-900">
              {section.title}
            </h3>
            <ul className="mt-1.5 list-disc space-y-1 pl-5 text-sm text-gray-700">
              {section.lines.map((line, i) => (
                <li key={`${section.id}-${i}`}>{line}</li>
              ))}
            </ul>
          </div>
        ))}
      </div>

      <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        <Link
          href={brief.deepLinkPath}
          className="inline-flex items-center justify-center rounded-lg bg-amber-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-amber-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2"
        >
          Open your hub
        </Link>
        <Link
          href={`/events/${brief.eventSlug}/me/agenda`}
          className="inline-flex items-center justify-center rounded-lg border-2 border-amber-200 bg-white px-5 py-2.5 text-sm font-semibold text-amber-900 hover:bg-amber-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2"
        >
          My agenda
        </Link>
        <Link
          href={`/events/${brief.eventSlug}/schedule`}
          className="inline-flex items-center justify-center rounded-lg border-2 border-gray-200 bg-white px-5 py-2.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2"
        >
          Full schedule
        </Link>
      </div>
    </section>
  );
}
