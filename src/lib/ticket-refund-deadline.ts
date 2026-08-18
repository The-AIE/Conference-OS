/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Ticket refund / transfer deadline (#1129).
 *
 * Computed, never stored: always the event's local start calendar date minus
 * one month, in `Event.timezone`. Organizers do not edit this date; a hardcoded
 * calendar day in legal copy goes stale the next year.
 *
 * Month-arithmetic rule (explicit):
 *   Subtract one calendar month from the event's local Y/M/D. If the start
 *   day does not exist in the destination month, clamp to that month's last
 *   day. Do not roll forward into the following month.
 *
 *   "One month before March 31" is February 28 (or February 29 in a leap
 *   year), never March 2/3. January 31 becomes December 31 of the prior year.
 *
 * Calendar arithmetic is done on Y/M/D parts extracted with Intl in the event
 * timezone so a UTC instant that falls on a different date than the local
 * calendar day still produces the attendee's local deadline. The formatted
 * label is built from those parts (not by formatting a UTC-midnight Date
 * through the event zone), so the same calendar day is shown regardless of
 * the server's TZ.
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
  'one month before the event start date';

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
 * Last calendar day of `month` (1–12) in `year`.
 * Uses UTC day-0 of the next month so the result is independent of server TZ.
 */
export function lastDayOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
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

/**
 * One calendar month earlier, clamping an overflow day to the last day of
 * the shorter month (see file-level month-arithmetic rule).
 */
export function subtractOneCalendarMonth(date: CalendarDate): CalendarDate {
  let { year, month, day } = date;
  month -= 1;
  if (month < 1) {
    month = 12;
    year -= 1;
  }
  const last = lastDayOfMonth(year, month);
  if (day > last) {
    day = last;
  }
  return { year, month, day };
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
  return subtractOneCalendarMonth(local);
}

/** Long attendee-facing label, e.g. "February 15, 2026". */
export function formatTicketRefundTransferDeadline(
  startDate: Date | string,
  timeZone: string
): string | null {
  const deadline = computeTicketRefundTransferDeadline(startDate, timeZone);
  return deadline ? formatCalendarDateLong(deadline) : null;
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
    `${REFUND_DEADLINE_TOKEN} resolves to one month before the featured ` +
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
