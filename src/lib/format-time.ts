/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
/**
 * Timezone-aware formatting for public-facing session times.
 * Events store times in UTC; display should always use the event's
 * timezone so server and client render identically.
 */

import {
  calendarDateInTimeZone,
  formatCalendarDateLong,
  type CalendarDate,
} from '@/lib/ticket-refund-deadline';

export function tzTime(date: Date | string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    timeZone,
  }).format(new Date(date));
}

/** Short TZ abbreviation for a moment (e.g. "EDT", "EST", "PDT"). */
export function timezoneAbbreviation(
  date: Date | string,
  timeZone: string
): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    timeZoneName: 'short',
  }).formatToParts(new Date(date));
  return (
    parts.find((part) => part.type === 'timeZoneName')?.value ?? timeZone
  );
}

/**
 * Include the time-zone abbreviation, such as 3:15 PM EDT, on public schedule, session, and
 * volunteer surfaces.
 */
export function tzTimeWithZone(date: Date | string, timeZone: string): string {
  return `${tzTime(date, timeZone)} ${timezoneAbbreviation(date, timeZone)}`;
}

/**
 * One-line banner for a surface: "All times EDT".
 * Prefer a real event-local reference date so DST is correct.
 */
export function allTimesInZoneLabel(
  timeZone: string,
  referenceDate?: Date | string | null
): string {
  const when = referenceDate ? new Date(referenceDate) : new Date();
  const abbr = timezoneAbbreviation(when, timeZone);
  return `All times ${abbr}`;
}

export function tzDateTime(date: Date | string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone,
  }).format(new Date(date));
}

/** Date+time with zone abbreviation, e.g. "Jun 15, 3:15 PM EDT". */
export function tzDateTimeWithZone(
  date: Date | string,
  timeZone: string
): string {
  return `${tzDateTime(date, timeZone)} ${timezoneAbbreviation(date, timeZone)}`;
}

/** Calendar date only in the event timezone (e.g. "Jun 15, 2027"). */
export function tzDate(date: Date | string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone,
  }).format(new Date(date));
}

/**
 * Shift window for volunteer needs: "Jun 15, 2027 · 11:30 AM – 3:00 PM"
 * when same calendar day; otherwise full date on both ends.
 */
export function tzShiftRange(
  start: Date | string | null | undefined,
  end: Date | string | null | undefined,
  timeZone: string
): string | null {
  if (!start) return null;
  const startDate = new Date(start);
  if (Number.isNaN(startDate.getTime())) return null;

  const datePart = tzDate(startDate, timeZone);
  const startTime = tzTime(startDate, timeZone);

  if (!end) return `${datePart} · ${startTime}`;

  const endDate = new Date(end);
  if (Number.isNaN(endDate.getTime())) return `${datePart} · ${startTime}`;

  const sameDay =
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(startDate) ===
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(endDate);

  const endTime = tzTime(endDate, timeZone);
  if (sameDay) {
    return `${datePart} · ${startTime} – ${endTime}`;
  }
  return `${datePart} · ${startTime} – ${tzDate(endDate, timeZone)} · ${endTime}`;
}

/** Format a Date for datetime-local inputs (local wall clock). */
export function toDateTimeLocalValue(
  value: Date | string | null | undefined
): string {
  if (value == null || value === '') return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

function isUtcMidnight(date: Date): boolean {
  return (
    date.getUTCHours() === 0 &&
    date.getUTCMinutes() === 0 &&
    date.getUTCSeconds() === 0 &&
    date.getUTCMilliseconds() === 0
  );
}

function utcCalendarDate(date: Date): CalendarDate {
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
}

function compareCalendarDates(a: CalendarDate, b: CalendarDate): number {
  return a.year - b.year || a.month - b.month || a.day - b.day;
}

export type EventDisplayDays = { start: CalendarDate; end: CalendarDate };

/**
 * The calendar days an event runs on, for public display (#147, display
 * half). Each boundary is read in the event's own timezone, never the
 * server's, so an evening event whose end crosses midnight UTC stays on one
 * local day: Dec 15, 6:00–8:30 PM ET is stored 23:00Z → 01:30Z, and shows as
 * December 15 rather than December 15 – December 16.
 *
 * Two fallbacks keep today's rows on the day they already show:
 * - Date-only rows. Event Details, the new-event form and bare `YYYY-MM-DD`
 *   REST/MCP writes store each date as midnight UTC (#147). When both
 *   boundaries sit exactly on midnight UTC, that UTC day is the organizer's
 *   day, and reading it in a zone west of UTC would show the day before, so
 *   the UTC calendar day is used. A timed event whose start and end both fall
 *   exactly on midnight UTC (7 PM EST to 7 PM EST on a later day) is read the
 *   same way; that collision is accepted.
 * - An empty or invalid stored zone falls back to the UTC calendar day.
 *
 * A missing or unparseable end is treated as the start, and the end never
 * precedes the start. Returns null only when the start is unparseable.
 */
export function eventDisplayDays(
  start: Date | string,
  end: Date | string | null | undefined,
  timeZone: string | null | undefined
): EventDisplayDays | null {
  const startDate = new Date(start);
  if (Number.isNaN(startDate.getTime())) return null;
  const parsedEnd = end ? new Date(end) : startDate;
  const endDate = Number.isNaN(parsedEnd.getTime()) ? startDate : parsedEnd;

  const dateOnly = isUtcMidnight(startDate) && isUtcMidnight(endDate);
  const zone = dateOnly ? null : timeZone;
  const localStart = zone ? calendarDateInTimeZone(startDate, zone) : null;
  const localEnd = zone ? calendarDateInTimeZone(endDate, zone) : null;
  const days =
    localStart && localEnd
      ? { start: localStart, end: localEnd }
      : { start: utcCalendarDate(startDate), end: utcCalendarDate(endDate) };
  if (compareCalendarDates(days.end, days.start) < 0) days.end = days.start;
  return days;
}

/**
 * Local midnight of a calendar day in the runtime's own zone: the Date to
 * hand date-fns `format` (which reads the runtime zone) so a server in UTC and
 * a browser anywhere print the same day.
 */
export function calendarDateForFormat(date: CalendarDate): Date {
  return new Date(date.year, date.month - 1, date.day);
}

/**
 * `eventDisplayDays` as Dates ready for date-fns `format`. An unparseable
 * start comes back as-is, so callers keep their current behavior for it.
 */
export function eventDisplayDates(
  start: Date | string,
  end: Date | string | null | undefined,
  timeZone: string | null | undefined
): { start: Date; end: Date } {
  const days = eventDisplayDays(start, end, timeZone);
  if (!days) {
    const raw = new Date(start);
    return { start: raw, end: raw };
  }
  return {
    start: calendarDateForFormat(days.start),
    end: calendarDateForFormat(days.end),
  };
}

/**
 * Event landing hero and Date card label: "December 15, 2026" for one local
 * day, "April 18, 2027 – April 20, 2027" across days. Null for an
 * unparseable start.
 */
export function formatEventDateRange(
  start: Date | string,
  end: Date | string | null | undefined,
  timeZone: string | null | undefined
): string | null {
  const days = eventDisplayDays(start, end, timeZone);
  if (!days) return null;
  const first = formatCalendarDateLong(days.start);
  const last = formatCalendarDateLong(days.end);
  return first === last ? first : `${first} – ${last}`;
}
