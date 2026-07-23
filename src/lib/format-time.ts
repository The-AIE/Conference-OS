/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
/**
 * Timezone-aware formatting for public-facing session times.
 * Events store times in UTC; display should always use the event's
 * timezone so server and client render identically.
 */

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
 * Time with zone abbreviation, e.g. "3:15 PM EDT".
 * Use on public schedule / session / volunteer surfaces (#391).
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
