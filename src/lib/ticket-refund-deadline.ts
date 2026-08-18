/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Ticket refund / transfer deadline (#1129).
 *
 * Computed, never stored: always the event's local start calendar date minus
 * one week, in `Event.timezone`. Organizers do not edit this date; a hardcoded
 * calendar day in legal copy goes stale the next year.
 *
 * Week-arithmetic rule (explicit):
 *   Subtract exactly 7 calendar days from the event's local Y/M/D. Unlike
 *   calendar-month arithmetic this needs no clamping — every date has a
 *   well-defined day 7 earlier, across month, year, and leap-day boundaries.
 *
 *   "One week before March 3, 2026" is February 24, 2026. "One week before
 *   January 4, 2027" is December 28, 2026. "One week before March 5, 2024"
 *   (leap year) is February 27, 2024.
 *
 * Calendar arithmetic is done on Y/M/D parts extracted with Intl in the event
 * timezone so a UTC instant that falls on a different date than the local
 * calendar day still produces the attendee's local deadline. The subtraction
 * runs through a UTC-anchored Date so month/year rollback is handled by the
 * platform, and the result is read back as UTC parts — independent of the
 * server's own timezone. The formatted label is built from those parts (not by
 * formatting a UTC-midnight Date through the event zone), so the same calendar
 * day is shown regardless of the server's TZ.
 *
 * Date library: the repo already uses `date-fns` for naive `format()` and
 * `Intl.DateTimeFormat` for timezone-aware display (`src/lib/format-time.ts`).
 * This helper uses Intl + Y/M/D math and does not add a dependency.
 */

export type CalendarDate = {
  year: number;
  /** 1–12 */
  month: number;
  /** 1–31 */
  day: number;
};

/** Mustache token legal markdown may use; the renderer substitutes it. */
export const REFUND_DEADLINE_TOKEN = '{{REFUND_DEADLINE}}';

/** Token name without braces — used by the placeholder-guard inventory. */
export const REFUND_DEADLINE_TOKEN_NAME = 'REFUND_DEADLINE';

/**
 * Site-wide / no-event wording when the token cannot resolve to a calendar
 * day. Multi-event installs that do not want the featured event's date should
 * write this phrase in prose instead of the token.
 */
export const REFUND_DEADLINE_GENERIC_LABEL =
  'one week before the event start date';

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

const TOKEN_PATTERN = /\{\{([A-Z][A-Z0-9_]*)\}\}/g;

function asDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

/**
 * Event-local calendar date of an instant. Returns null when the instant or
 * IANA timezone is invalid (Intl throws RangeError for unknown zones).
 */
export function calendarDateInTimeZone(
  instant: Date | string,
  timeZone: string
): CalendarDate | null {
  const date = asDate(instant);
  if (Number.isNaN(date.getTime())) return null;
  if (!timeZone || typeof timeZone !== 'string') return null;

  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
    }).formatToParts(date);
  } catch {
    return null;
  }

  const year = Number(parts.find((part) => part.type === 'year')?.value);
  const month = Number(parts.find((part) => part.type === 'month')?.value);
  const day = Number(parts.find((part) => part.type === 'day')?.value);
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return null;
  }
  return { year, month, day };
}

/** Number of days in the refund/transfer window before the event start. */
export const REFUND_DEADLINE_DAYS_BEFORE_EVENT = 7;

/**
 * `Date.UTC` maps two-digit years into 1900-1999 (year 99 becomes 1999), so
 * every UTC anchor in this module goes through here instead. Years outside
 * 0-99 are unaffected; `setUTCFullYear` restores the literal year.
 */
function utcAnchor(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
  ms = 0
): number {
  const anchor = new Date(Date.UTC(2000, month - 1, day, hour, minute, second, ms));
  anchor.setUTCFullYear(year);
  return anchor.getTime();
}

/**
 * One week (7 calendar days) earlier. Anchored to a UTC Date so month, year,
 * and leap-day rollback are handled by the platform rather than by hand; the
 * parts are read back as UTC, so the result never depends on the server's TZ.
 */
export function subtractOneWeek(date: CalendarDate): CalendarDate {
  const anchor = new Date(utcAnchor(date.year, date.month, date.day));
  anchor.setUTCDate(anchor.getUTCDate() - REFUND_DEADLINE_DAYS_BEFORE_EVENT);
  return {
    year: anchor.getUTCFullYear(),
    month: anchor.getUTCMonth() + 1,
    day: anchor.getUTCDate(),
  };
}

/** Offset (ms) between `timeZone` wall time and UTC at `instant`. */
function zoneOffsetMs(instant: Date, timeZone: string): number | null {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(instant);
  } catch {
    return null;
  }
  const get = (type: string) =>
    Number(parts.find((part) => part.type === type)?.value);
  const hour = get('hour') === 24 ? 0 : get('hour');
  const wall = utcAnchor(
    get('year'),
    get('month'),
    get('day'),
    hour,
    get('minute'),
    get('second')
  );
  if (!Number.isFinite(wall)) return null;
  // `wall` is reconstructed from formatted parts, which carry no milliseconds.
  // Compare it against the instant truncated to the same precision, or the
  // sub-second remainder leaks into the offset and shifts the result.
  const instantAtSecond = instant.getTime() - instant.getUTCMilliseconds();
  return wall - instantAtSecond;
}

/**
 * The last instant of `date` in `timeZone` (23:59:59.999 local).
 *
 * Attendee-facing copy promises transfers and refunds are available *through*
 * the deadline date, so eligibility must run to the end of that local day —
 * not to its midnight boundary, which would silently cost attendees a day.
 *
 * The offset is resolved twice because the first guess can land on the far
 * side of a DST transition; the second pass re-resolves against the corrected
 * instant. Returns null for an invalid date or IANA zone.
 */
export function endOfDayInTimeZone(
  date: CalendarDate,
  timeZone: string
): Date | null {
  if (!timeZone || typeof timeZone !== 'string') return null;
  const wallMs = utcAnchor(date.year, date.month, date.day, 23, 59, 59, 999);
  const first = zoneOffsetMs(new Date(wallMs), timeZone);
  if (first === null) return null;
  let resolved = new Date(wallMs - first);
  const second = zoneOffsetMs(resolved, timeZone);
  if (second !== null && second !== first) {
    resolved = new Date(wallMs - second);
  }
  return Number.isNaN(resolved.getTime()) ? null : resolved;
}

/**
 * The refund/transfer deadline as a concrete instant: the end of the computed
 * deadline day in the event's own timezone.
 *
 * This is the single source of truth for BOTH the date shown to attendees and
 * the server-side eligibility check. Deriving display and enforcement from one
 * function is the point — an organizer-editable cutoff stored alongside the
 * advertised date lets the two disagree, which is exactly the defect this
 * replaces (the page could say transfers were closed while the server still
 * issued links, and the reverse).
 */
export function refundTransferDeadlineInstant(
  startDate: Date | string,
  timeZone: string
): Date | null {
  const deadline = computeTicketRefundTransferDeadline(startDate, timeZone);
  return deadline ? endOfDayInTimeZone(deadline, timeZone) : null;
}

/** Long event-local date label, e.g. "March 27, 2026", in `timeZone`. */
export function formatEventDateInTimeZone(
  instant: Date | string,
  timeZone: string
): string | null {
  const local = calendarDateInTimeZone(instant, timeZone);
  return local ? formatCalendarDateLong(local) : null;
}

export function formatCalendarDateLong(date: CalendarDate): string {
  const name = MONTH_NAMES[date.month - 1];
  if (!name) return `${date.year}-${String(date.month).padStart(2, '0')}-${String(date.day).padStart(2, '0')}`;
  return `${name} ${date.day}, ${date.year}`;
}

export function formatCalendarDateIso(date: CalendarDate): string {
  return `${date.year}-${String(date.month).padStart(2, '0')}-${String(date.day).padStart(2, '0')}`;
}

/**
 * Refund/transfer deadline as a local calendar date, or null if the inputs
 * cannot produce one.
 */
export function computeTicketRefundTransferDeadline(
  startDate: Date | string,
  timeZone: string
): CalendarDate | null {
  const local = calendarDateInTimeZone(startDate, timeZone);
  if (!local) return null;
  return subtractOneWeek(local);
}

/** Long attendee-facing label, e.g. "February 15, 2026". */
export function formatTicketRefundTransferDeadline(
  startDate: Date | string,
  timeZone: string
): string | null {
  const deadline = computeTicketRefundTransferDeadline(startDate, timeZone);
  return deadline ? formatCalendarDateLong(deadline) : null;
}

/**
 * Organizer-settings label for the computed transfer cutoff: event-local
 * date, time, and short zone name (e.g. "September 8, 2026 at 11:59 PM PDT").
 * Formats `refundTransferDeadlineInstant` — does not recompute the week.
 */
export function formatOrganizerTransferCutoffLabel(
  instant: Date,
  timeZone: string
): string {
  // Individual fields (not dateStyle/timeStyle) so timeZoneName is legal.
  return new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone,
    timeZoneName: 'short',
  }).format(instant);
}

export function findLegalMustacheTokens(body: string): string[] {
  const names = new Set<string>();
  TOKEN_PATTERN.lastIndex = 0;
  for (const match of body.matchAll(TOKEN_PATTERN)) {
    const name = match[1];
    if (name) names.add(name);
  }
  return [...names];
}

/**
 * Tokens present in `body` that have no non-empty substitution.
 * `{{REFUND_DEADLINE}}` is resolvable only when `resolved.REFUND_DEADLINE`
 * is a non-empty string (the computed date). Any other `{{TOKEN}}` is
 * unresolved until a later lane teaches the renderer about it (#1112).
 */
export function unresolvedLegalTemplateTokens(
  body: string,
  resolved: Readonly<Record<string, string | null | undefined>>
): string[] {
  return findLegalMustacheTokens(body).filter((name) => {
    const value = resolved[name];
    return typeof value !== 'string' || value.trim() === '';
  });
}

export function unpublishedLegalTemplateTokenError(
  body: string,
  resolved: Readonly<Record<string, string | null | undefined>>
): string | undefined {
  const unresolved = unresolvedLegalTemplateTokens(body, resolved);
  if (unresolved.length === 0) return undefined;
  const listed = unresolved.map((name) => `{{${name}}}`).join(', ');
  return (
    `Unsubstituted template tokens cannot be published: ${listed}. ` +
    `${REFUND_DEADLINE_TOKEN} resolves to one week before the featured ` +
    `event's start date in that event's timezone.`
  );
}

/**
 * Replace `{{REFUND_DEADLINE}}` with the computed label. When the label is
 * missing, fall back to the generic phrase so attendees never see the token.
 * Other mustache tokens are left untouched (the publish guard rejects them).
 */
export function substituteRefundDeadlineToken(
  body: string,
  formattedDeadline: string | null | undefined
): string {
  if (!body.includes(REFUND_DEADLINE_TOKEN)) return body;
  const value =
    formattedDeadline && formattedDeadline.trim() !== ''
      ? formattedDeadline.trim()
      : REFUND_DEADLINE_GENERIC_LABEL;
  return body.split(REFUND_DEADLINE_TOKEN).join(value);
}
