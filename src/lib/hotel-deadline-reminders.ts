/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Hotel booking-deadline reminders (#9) — pure helpers.
 *
 * Unlike session reminders (scheduled once per signup via an Inngest
 * `sleepUntil`), a hotel deadline is organizer-editable content, not an
 * event tied to one attendee action, and an event can have many registered
 * attendees who all need the same nudge. The dispatch side
 * (`@/inngest/hotel-deadline-reminders.ts`) therefore runs a daily cron scan
 * rather than scheduling a sleep per registration: it looks for hotel
 * blocks whose deadline is exactly N days away *today* and emails every
 * registered attendee who is opted into `event_updates` email — mirroring
 * the same `canSend` gate session/project-task reminders use.
 *
 * Sending exactly once per (hotel, day) is enforced by comparing calendar
 * dates (a deadline matches on exactly one day), plus a per-recipient
 * `sendEmail` idempotency key (`@/lib/resend`) as a belt-and-suspenders
 * guard against a retried/overlapping cron run — no extra "already sent"
 * tracking table is needed for content that lives in one JSON blob.
 */

import type { TravelHotelBlock, EventTravelContent } from '@/lib/event-travel-content';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Default lead time when env is unset or invalid. */
export const DEFAULT_HOTEL_DEADLINE_REMINDER_DAYS_BEFORE = 7;

/** Env key for the lead-time window (calendar days before the deadline). */
const REMINDER_DAYS_ENV = 'HOTEL_DEADLINE_REMINDER_DAYS_BEFORE';

/**
 * Resolve the reminder lead time from env or an explicit override.
 * Clamps to a sane range [1, 90] days.
 */
export function resolveHotelReminderDaysBefore(
  override?: number | null,
  envValue: string | undefined = process.env[REMINDER_DAYS_ENV]
): number {
  if (
    override != null &&
    Number.isFinite(override) &&
    Number.isInteger(override) &&
    override > 0
  ) {
    return Math.min(override, 90);
  }
  const parsed = envValue != null ? Number.parseInt(envValue, 10) : NaN;
  if (Number.isFinite(parsed) && parsed > 0) {
    return Math.min(parsed, 90);
  }
  return DEFAULT_HOTEL_DEADLINE_REMINDER_DAYS_BEFORE;
}

/** Parse a `YYYY-MM-DD` string into a UTC-midnight Date, or null. */
function parseDateOnlyUtc(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const [, y, m, d] = match;
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  return Number.isNaN(date.getTime()) ? null : date;
}

function toUtcDateOnly(value: Date): number {
  return Date.UTC(
    value.getUTCFullYear(),
    value.getUTCMonth(),
    value.getUTCDate()
  );
}

/**
 * True when `hotel.bookingDeadline` is exactly `daysBefore` calendar days
 * ahead of `now` (UTC calendar date, time-of-day ignored). A hotel with no
 * deadline never matches — nothing to remind about.
 */
export function isHotelDueForReminder(
  hotel: Pick<TravelHotelBlock, 'bookingDeadline'>,
  now: Date,
  daysBefore: number
): boolean {
  if (!hotel.bookingDeadline) return false;
  const deadline = parseDateOnlyUtc(hotel.bookingDeadline);
  if (!deadline) return false;
  const target = toUtcDateOnly(deadline) - daysBefore * DAY_MS;
  return target === toUtcDateOnly(now);
}

/** Every hotel block in `content` whose deadline reminder fires today. */
export function getHotelsDueForReminder(
  content: EventTravelContent,
  now: Date,
  daysBefore: number
): TravelHotelBlock[] {
  return content.hotels.filter((hotel) =>
    isHotelDueForReminder(hotel, now, daysBefore)
  );
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatDeadline(dateOnly: string): string {
  const date = parseDateOnlyUtc(dateOnly);
  if (!date) return dateOnly;
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(date);
}

/** Pure subject line for the hotel booking-deadline reminder email. */
export function buildHotelDeadlineReminderSubject(input: {
  hotelName: string;
  eventName: string;
  daysBefore: number;
}): string {
  const days = Math.max(1, Math.floor(input.daysBefore));
  const unit = days === 1 ? 'day' : 'days';
  return `${days} ${unit} left to book: ${input.hotelName} · ${input.eventName}`;
}

/** Build HTML + text bodies for the hotel booking-deadline reminder. */
export function buildHotelDeadlineReminderBodies(input: {
  attendeeName: string;
  hotelName: string;
  rate: string | null;
  bookingDeadline: string;
  bookingUrl: string | null;
  eventName: string;
  eventSlug: string;
  daysBefore: number;
  baseUrl?: string | null;
}): { html: string; text: string } {
  const name = input.attendeeName.trim() || 'there';
  const days = Math.max(1, Math.floor(input.daysBefore));
  const deadline = formatDeadline(input.bookingDeadline);
  const base =
    input.baseUrl?.replace(/\/$/, '') ||
    process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, '') ||
    '';
  // #9 round 2 review, blocking finding 1: this PR adds the Travel content
  // as a section on the existing event landing page (per the "extend the
  // section pattern" scope decision), not a standalone `/travel` route —
  // linking to a route that doesn't exist 404'd on every email. Deep-link
  // to the section's heading id on the real page instead.
  const travelUrl = base
    ? `${base}/events/${encodeURIComponent(input.eventSlug)}#travel-heading`
    : `/events/${input.eventSlug}#travel-heading`;
  const bookingUrl = input.bookingUrl || travelUrl;

  const lines = [
    `Hi ${name},`,
    '',
    `The room block rate at ${input.hotelName} for ${input.eventName} closes in about ${days} ${days === 1 ? 'day' : 'days'} — ${deadline}.`,
    '',
    input.rate ? `Rate: ${input.rate}` : null,
    `Deadline: ${deadline}`,
    '',
    `Book now: ${bookingUrl}`,
    '',
    `All travel details: ${travelUrl}`,
    '',
    '— Conference OS',
  ].filter((line): line is string => line != null);

  const text = lines.join('\n');

  const html = `
<!DOCTYPE html>
<html>
<body style="font-family: system-ui, -apple-system, Segoe UI, sans-serif; line-height: 1.5; color: #111;">
  <p>Hi ${escapeHtml(name)},</p>
  <p>The room block rate at <strong>${escapeHtml(input.hotelName)}</strong> for ${escapeHtml(input.eventName)} closes in about ${days} ${days === 1 ? 'day' : 'days'} — ${escapeHtml(deadline)}.</p>
  <ul>
    ${input.rate ? `<li><strong>Rate:</strong> ${escapeHtml(input.rate)}</li>` : ''}
    <li><strong>Deadline:</strong> ${escapeHtml(deadline)}</li>
  </ul>
  <p><a href="${escapeHtml(bookingUrl)}">Book your room</a></p>
  <p><a href="${escapeHtml(travelUrl)}">All travel details</a></p>
  <p style="color:#666;font-size:12px;">You received this because you're registered for ${escapeHtml(input.eventName)}. Manage email preferences from your event privacy page.</p>
</body>
</html>`.trim();

  return { html, text };
}
