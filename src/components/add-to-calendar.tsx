/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
/**
 * Add-to-calendar buttons: Apple / iCal (.ics download), Google Calendar,
 * Outlook.com and Microsoft 365. Plain links — no client JS — built from the
 * event row by src/lib/event-calendar.ts.
 */
import { ArrowUpRight, CalendarPlus } from 'lucide-react';
import type { EventCalendarLinks } from '@/lib/event-calendar';

export function AddToCalendar({
  links,
  eventName,
  tone = 'light',
  className = '',
}: {
  links: EventCalendarLinks;
  eventName: string;
  /** "light" on white cards, "dark" on the space hero. */
  tone?: 'light' | 'dark';
  className?: string;
}) {
  const secondary =
    tone === 'dark'
      ? 'border-white/25 text-white hover:bg-white/10'
      : 'border-nebula-300 bg-white text-nebula-700 hover:bg-nebula-50';
  const options = [
    { label: 'Google Calendar', href: links.google },
    { label: 'Outlook.com', href: links.outlookCom },
    { label: 'Microsoft 365', href: links.microsoft365 },
  ];

  return (
    <div
      className={`flex flex-wrap items-center gap-2 ${className}`}
      role="group"
      aria-label={`Add ${eventName} to your calendar`}
    >
      <a
        href={links.icsHref}
        download
        className="inline-flex items-center gap-2 rounded-lg bg-nebula-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-nebula-700"
      >
        <CalendarPlus className="h-4 w-4" aria-hidden />
        Apple / iCal (.ics)
      </a>
      {options.map((o) => (
        <a
          key={o.label}
          href={o.href}
          target="_blank"
          rel="noopener noreferrer"
          className={`inline-flex items-center gap-1.5 rounded-lg border px-4 py-2.5 text-sm font-semibold ${secondary}`}
        >
          {o.label}
          <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
          <span className="sr-only">(opens in a new tab)</span>
        </a>
      ))}
    </div>
  );
}
