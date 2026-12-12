/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
/**
 * Add-to-calendar builders for public event pages (save-the-date).
 *
 * Everything here is pure: the ICS route and the save-the-date page pass in
 * the event's own DB fields, so the calendar entry can never drift from the
 * dates and venue the event page shows.
 *
 * Calendar entries are all-day. The calendar day of startDate/endDate is
 * read exactly the way the rest of the public site renders an event's date
 * label (event hero, directory card, events bar): `eventDisplayDays` in
 * `src/lib/format-time.ts`, which reads each boundary in the event's own
 * timezone and keeps date-only rows (both boundaries at midnight UTC) on
 * their UTC day (#147). So the .ics, the save-the-date label and the
 * Google/Outlook links always agree with the dates the site shows. The end is
 * made exclusive (the day after the last day) as RFC 5545 §3.6.1, Google
 * Calendar and Outlook all expect for all-day events.
 */

import { calendarDayUtc } from '@/lib/event-date-change';
import { eventDisplayDays } from '@/lib/format-time';
import { formatCalendarDateIso } from '@/lib/ticket-refund-deadline';

export type CalendarDays = {
  /** First day, YYYY-MM-DD (UTC calendar day, as the site renders it). */
  start: string;
  /** Last day (inclusive), YYYY-MM-DD. */
  endInclusive: string;
  /** Day after the last day (exclusive end), YYYY-MM-DD. */
  endExclusive: string;
};

export type CalendarVenue = {
  name?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
};

export type EventCalendarEntry = {
  /** Stable unique id, e.g. `example-conf-2027@events.example.org`. */
  uid: string;
  title: string;
  days: CalendarDays;
  description?: string | null;
  location?: string | null;
  url?: string | null;
  /** DTSTAMP — use the event row's updatedAt so the file is stable. */
  stamp: Date;
  cancelled?: boolean;
};

/** YYYY-MM-DD plus `days` calendar days (UTC arithmetic, no DST effects). */
export function addCalendarDays(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * All-day span of an event, with an exclusive end. Days are the event-local
 * calendar days the event hero and directory card print (see the module
 * comment); an unparseable start falls back to its UTC day as before.
 */
export function eventCalendarDays(event: {
  startDate: Date;
  endDate: Date;
  timezone?: string | null;
}): CalendarDays {
  const days = eventDisplayDays(event.startDate, event.endDate, event.timezone);
  const start = days ? formatCalendarDateIso(days.start) : calendarDayUtc(event.startDate);
  let endInclusive = days ? formatCalendarDateIso(days.end) : calendarDayUtc(event.endDate);
  if (endInclusive < start) endInclusive = start;
  return { start, endInclusive, endExclusive: addCalendarDays(endInclusive, 1) };
}

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/** "April 21, 2027", "April 18–20, 2027", "April 30 – May 2, 2027". */
export function formatCalendarDaysLabel(days: CalendarDays): string {
  const parse = (day: string) => {
    const [y, m, d] = day.split('-').map(Number);
    return { y, m: MONTHS[m - 1], d };
  };
  const a = parse(days.start);
  const b = parse(days.endInclusive);
  if (days.start === days.endInclusive) return `${a.m} ${a.d}, ${a.y}`;
  if (a.y === b.y && a.m === b.m) return `${a.m} ${a.d}\u2013${b.d}, ${a.y}`;
  if (a.y === b.y) return `${a.m} ${a.d} \u2013 ${b.m} ${b.d}, ${a.y}`;
  return `${a.m} ${a.d}, ${a.y} \u2013 ${b.m} ${b.d}, ${b.y}`;
}

const compactDay = (day: string) => day.replace(/-/g, '');

/** "Venue, 500 S Salisbury St, Raleigh, NC 27601" — blank parts skipped. */
export function eventCalendarLocation(
  venue: CalendarVenue | null | undefined
): string | null {
  if (!venue) return null;
  const clean = (v: string | null | undefined) => (v ?? '').trim();
  const cityState = [clean(venue.city), clean(venue.state)].filter(Boolean).join(', ');
  const cityStateZip = [cityState, clean(venue.zip)].filter(Boolean).join(' ');
  const parts = [clean(venue.name), clean(venue.address), cityStateZip].filter(Boolean);
  return parts.length > 0 ? parts.join(', ') : null;
}

/** Escape an RFC 5545 TEXT value (§3.3.11). */
export function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

/**
 * Fold a content line at 75 octets (RFC 5545 §3.1). Continuation lines start
 * with a single space. Never splits a UTF-8 multi-byte character.
 */
export function foldIcsLine(line: string): string {
  const encoder = new TextEncoder();
  if (encoder.encode(line).length <= 75) return line;
  const out: string[] = [];
  let current = '';
  let currentBytes = 0;
  let limit = 75;
  for (const ch of line) {
    const bytes = encoder.encode(ch).length;
    if (currentBytes + bytes > limit) {
      out.push(current);
      current = '';
      currentBytes = 0;
      limit = 74; // the leading space counts toward the 75 octets
    }
    current += ch;
    currentBytes += bytes;
  }
  out.push(current);
  return out.join('\r\n ');
}

function icsTimestamp(instant: Date): string {
  return instant.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

/** Full VCALENDAR document with one all-day VEVENT, CRLF line endings. */
export function buildEventIcs(entry: EventCalendarEntry): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//ConferenceOS//Save the Date//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${escapeIcsText(entry.uid)}`,
    `DTSTAMP:${icsTimestamp(entry.stamp)}`,
    `DTSTART;VALUE=DATE:${compactDay(entry.days.start)}`,
    `DTEND;VALUE=DATE:${compactDay(entry.days.endExclusive)}`,
    `SUMMARY:${escapeIcsText(entry.title)}`,
  ];
  if (entry.description?.trim()) {
    lines.push(`DESCRIPTION:${escapeIcsText(entry.description.trim())}`);
  }
  if (entry.location?.trim()) {
    lines.push(`LOCATION:${escapeIcsText(entry.location.trim())}`);
  }
  if (entry.url?.trim()) {
    // URL is a URI value, not TEXT — no TEXT escaping.
    lines.push(`URL:${entry.url.trim()}`);
  }
  lines.push('TRANSP:TRANSPARENT');
  if (entry.cancelled) lines.push('STATUS:CANCELLED');
  lines.push('END:VEVENT', 'END:VCALENDAR');
  return lines.map(foldIcsLine).join('\r\n') + '\r\n';
}

type LinkEntry = Pick<EventCalendarEntry, 'title' | 'days' | 'description' | 'location'>;

/** Google Calendar "create event" template link (all-day, exclusive end). */
export function googleCalendarUrl(entry: LinkEntry): string {
  const q = new URLSearchParams({
    action: 'TEMPLATE',
    text: entry.title,
    dates: `${compactDay(entry.days.start)}/${compactDay(entry.days.endExclusive)}`,
  });
  if (entry.description?.trim()) q.set('details', entry.description.trim());
  if (entry.location?.trim()) q.set('location', entry.location.trim());
  return `https://calendar.google.com/calendar/render?${q}`;
}

export type OutlookHost = 'outlook.live.com' | 'outlook.office.com';

/**
 * Outlook on the web compose deeplink. `outlook.live.com` is Outlook.com
 * (personal accounts); `outlook.office.com` is Microsoft 365 (work/school).
 */
export function outlookCalendarUrl(entry: LinkEntry, host: OutlookHost): string {
  const q = new URLSearchParams({
    path: '/calendar/action/compose',
    rru: 'addevent',
    allday: 'true',
    subject: entry.title,
    startdt: entry.days.start,
    enddt: entry.days.endExclusive,
  });
  if (entry.description?.trim()) q.set('body', entry.description.trim());
  if (entry.location?.trim()) q.set('location', entry.location.trim());
  return `https://${host}/calendar/0/deeplink/compose?${q}`;
}

/** Path of the ICS route for an event. */
export function eventIcsPath(eventSlug: string): string {
  return `/events/${encodeURIComponent(eventSlug)}/calendar.ics`;
}

export type EventCalendarSource = {
  slug: string;
  name: string;
  description?: string | null;
  startDate: Date;
  endDate: Date;
  timezone?: string | null;
  status?: string | null;
  updatedAt: Date;
  venue?: CalendarVenue | null;
};

/** Absolute event page URL used as the calendar entry's link. */
export function eventPageUrl(origin: string, eventSlug: string): string {
  return `${origin.replace(/\/+$/, '')}/events/${encodeURIComponent(eventSlug)}`;
}

/** One place that turns an Event row into a calendar entry. */
export function eventCalendarEntry(
  event: EventCalendarSource,
  origin: string
): EventCalendarEntry {
  const url = eventPageUrl(origin, event.slug);
  let host = 'conferenceos';
  try {
    host = new URL(origin).hostname || host;
  } catch {
    // keep default
  }
  const summary = event.description?.trim();
  return {
    uid: `${event.slug}@${host}`,
    title: event.name,
    days: eventCalendarDays(event),
    description: summary ? `${summary}\n\nDetails: ${url}` : `Details: ${url}`,
    location: eventCalendarLocation(event.venue),
    url,
    stamp: event.updatedAt,
    cancelled: event.status === 'CANCELLED',
  };
}

export type EventCalendarLinks = {
  icsHref: string;
  google: string;
  outlookCom: string;
  microsoft365: string;
};

export function eventCalendarLinks(
  event: EventCalendarSource,
  origin: string
): EventCalendarLinks {
  const entry = eventCalendarEntry(event, origin);
  return {
    icsHref: eventIcsPath(event.slug),
    google: googleCalendarUrl(entry),
    outlookCom: outlookCalendarUrl(entry, 'outlook.live.com'),
    microsoft365: outlookCalendarUrl(entry, 'outlook.office.com'),
  };
}
