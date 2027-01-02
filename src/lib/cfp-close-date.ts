/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { normalizeOptionalDate } from '@/lib/optional-date';
import {
  calendarDateInTimeZone,
  endOfDayInTimeZone,
  formatCalendarDateIso,
  type CalendarDate,
} from '@/lib/ticket-refund-deadline';

/**
 * Event.cfpCloseDate is an instant, but organizers pick it and speakers read it as a calendar day.
 * Both conversions run through the event's own timezone here, so the day an organizer picks is the
 * last day the form accepts proposals, and it is the day the public pages show. Converting through
 * UTC instead shows the next day for any cutoff late in the evening west of Greenwich.
 */

/** Last instant still accepted: the millisecond before the stored close. */
export function cfpLastAcceptedInstant(closeDate: Date): Date {
  return new Date(closeDate.getTime() - 1);
}

/** Event-local calendar day of the last accepted instant, or null for invalid input. */
export function cfpCloseCalendarDate(
  closeDate: Date | string | null | undefined,
  timeZone: string,
): CalendarDate | null {
  const date = normalizeOptionalDate(closeDate);
  return date ? calendarDateInTimeZone(cfpLastAcceptedInstant(date), timeZone) : null;
}

/** `YYYY-MM-DD` for the organizer's date input; empty when unset or invalid. */
export function cfpCloseDateInputValue(
  closeDate: Date | string | null | undefined,
  timeZone: string,
): string {
  const local = cfpCloseCalendarDate(closeDate, timeZone);
  return local ? formatCalendarDateIso(local) : '';
}

/**
 * Stored close instant for a `YYYY-MM-DD` the organizer picked: the end of that day in the event
 * timezone. Returns null for an empty or malformed value or an unknown IANA zone.
 */
export function cfpCloseInstantFromInput(value: string, timeZone: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const date: CalendarDate = {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
  };
  const check = new Date(Date.UTC(date.year, date.month - 1, date.day));
  if (
    check.getUTCFullYear() !== date.year ||
    check.getUTCMonth() !== date.month - 1 ||
    check.getUTCDate() !== date.day
  ) {
    return null;
  }
  return endOfDayInTimeZone(date, timeZone);
}
