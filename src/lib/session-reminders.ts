/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Session agenda reminders (#422 / #1047) — pure helpers + event name constants.
 *
 * Scheduling / cancel side-effects live in session-reminders-dispatch.ts
 * (Inngest + Prisma) so unit tests can import this module without a DB.
 *
 * CommPreference: reminders map to event_updates on each channel (email,
 * sms, push). Opt-outs are enforced at send time in the Inngest function.
 * SMS additionally requires Registration.smsConsent === true (TCPA) —
 * session signup alone never implies SMS consent. Provider unconfigured →
 * log + skip (never throw for config).
 */

/** Inngest event: schedule (or re-schedule) a session reminder. */
export const SESSION_REMINDER_REQUESTED = 'session-signup/reminder.requested' as const;

/** Inngest event: cancel a pending reminder for a signup. */
export const SESSION_REMINDER_CANCELLED = 'session-signup/reminder.cancelled' as const;

/** Default lead time when env is unset or invalid. */
export const DEFAULT_REMINDER_MINUTES_BEFORE = 15;

/** Env key for the lead-time window (minutes before session start). */
export const REMINDER_MINUTES_ENV = 'SESSION_REMINDER_MINUTES_BEFORE';

export type SessionReminderRequestData = {
  signupId: string;
  sessionId: string;
  eventId: string;
  eventSlug: string;
  eventName: string;
  /** ISO session start (UTC). */
  sessionStartTime: string;
  /** ISO session end (UTC), optional for email copy. */
  sessionEndTime?: string | null;
  sessionTitle: string;
  roomName?: string | null;
  speakerLabel?: string | null;
  attendeeEmail: string;
  attendeeName: string;
  /** Minutes before start; defaults applied if omitted. */
  minutesBefore?: number;
  /** IANA timezone for display in the email. */
  timezone?: string | null;
};

export type SessionReminderCancelData = {
  signupId: string;
};

/**
 * Resolve the reminder window from env or an explicit override.
 * Clamps to a sane range [1, 24*60] minutes.
 */
export function resolveReminderMinutesBefore(
  override?: number | null,
  envValue: string | undefined = process.env[REMINDER_MINUTES_ENV]
): number {
  if (
    override != null &&
    Number.isFinite(override) &&
    Number.isInteger(override) &&
    override > 0
  ) {
    return Math.min(override, 24 * 60);
  }
  const parsed = envValue != null ? Number.parseInt(envValue, 10) : NaN;
  if (Number.isFinite(parsed) && parsed > 0) {
    return Math.min(parsed, 24 * 60);
  }
  return DEFAULT_REMINDER_MINUTES_BEFORE;
}

/**
 * Instant at which the reminder should fire: sessionStart − minutesBefore.
 * Returns null when sessionStart is not a valid date.
 */
export function computeReminderAt(
  sessionStartTime: Date | string,
  minutesBefore: number = DEFAULT_REMINDER_MINUTES_BEFORE
): Date | null {
  const start =
    sessionStartTime instanceof Date
      ? sessionStartTime
      : new Date(sessionStartTime);
  if (Number.isNaN(start.getTime())) return null;
  const ms = Math.max(1, Math.floor(minutesBefore)) * 60_000;
  return new Date(start.getTime() - ms);
}

/**
 * Whether a SIGNED_UP row should receive a scheduled reminder.
 * Waitlisted / cancelled / past sessions are not scheduled.
 */
export function shouldScheduleReminder(input: {
  status: string;
  sessionStartTime: Date | string;
  now?: Date;
}): boolean {
  if (input.status !== 'SIGNED_UP') return false;
  const start =
    input.sessionStartTime instanceof Date
      ? input.sessionStartTime
      : new Date(input.sessionStartTime);
  if (Number.isNaN(start.getTime())) return false;
  const now = input.now ?? new Date();
  return start.getTime() > now.getTime();
}

/** Pure subject line for the reminder email. */
export function buildReminderEmailSubject(input: {
  sessionTitle: string;
  eventName: string;
  minutesBefore: number;
}): string {
  const title = input.sessionTitle.trim() || 'your session';
  const mins = Math.max(1, Math.floor(input.minutesBefore));
  return `Starting in ${mins} min: ${title} · ${input.eventName}`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatWhen(
  iso: string,
  timezone: string | null | undefined
): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const opts: Intl.DateTimeFormatOptions = {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  };
  if (timezone) {
    try {
      return new Intl.DateTimeFormat('en-US', {
        ...opts,
        timeZone: timezone,
        timeZoneName: 'short',
      }).format(d);
    } catch {
      // fall through
    }
  }
  return new Intl.DateTimeFormat('en-US', opts).format(d);
}

/** Build HTML + text bodies for the session reminder. */
export function buildReminderEmailBodies(input: {
  attendeeName: string;
  sessionTitle: string;
  eventName: string;
  eventSlug: string;
  sessionStartTime: string;
  sessionEndTime?: string | null;
  roomName?: string | null;
  speakerLabel?: string | null;
  minutesBefore: number;
  timezone?: string | null;
  baseUrl?: string | null;
}): { html: string; text: string } {
  const name = input.attendeeName.trim() || 'there';
  const when = formatWhen(input.sessionStartTime, input.timezone);
  const room = input.roomName?.trim() || null;
  const speaker = input.speakerLabel?.trim() || null;
  const mins = Math.max(1, Math.floor(input.minutesBefore));
  const base =
    input.baseUrl?.replace(/\/$/, '') ||
    process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, '') ||
    '';
  const agendaUrl = base
    ? `${base}/events/${encodeURIComponent(input.eventSlug)}/me/agenda`
    : `/events/${input.eventSlug}/me/agenda`;

  const lines = [
    `Hi ${name},`,
    '',
    `"${input.sessionTitle}" starts in about ${mins} minutes.`,
    '',
    `When: ${when}`,
    room ? `Where: ${room}` : null,
    speaker ? `Speaker: ${speaker}` : null,
    `Event: ${input.eventName}`,
    '',
    `Your agenda: ${agendaUrl}`,
    '',
    '— Conference OS',
  ].filter((line): line is string => line != null);

  const text = lines.join('\n');

  const html = `
<!DOCTYPE html>
<html>
<body style="font-family: system-ui, -apple-system, Segoe UI, sans-serif; line-height: 1.5; color: #111;">
  <p>Hi ${escapeHtml(name)},</p>
  <p><strong>${escapeHtml(input.sessionTitle)}</strong> starts in about ${mins} minutes.</p>
  <ul>
    <li><strong>When:</strong> ${escapeHtml(when)}</li>
    ${room ? `<li><strong>Where:</strong> ${escapeHtml(room)}</li>` : ''}
    ${speaker ? `<li><strong>Speaker:</strong> ${escapeHtml(speaker)}</li>` : ''}
    <li><strong>Event:</strong> ${escapeHtml(input.eventName)}</li>
  </ul>
  <p><a href="${escapeHtml(agendaUrl)}">Open your agenda</a></p>
  <p style="color:#666;font-size:12px;">You received this because you signed up for this session. Manage email preferences from your event privacy page.</p>
</body>
</html>`.trim();

  return { html, text };
}

/**
 * Build a web-push payload for the session reminder (#74 B33 — push is a
 * first-class channel alongside email/SMS in B8's preference matrix). The
 * caller is responsible for the actual send + CommPreference check
 * (`sendPushToEmail` in push-subscriptions.ts already enforces the latter).
 */
export function buildReminderPushPayload(input: {
  sessionTitle: string;
  eventName: string;
  eventSlug: string;
  minutesBefore: number;
  roomName?: string | null;
  baseUrl?: string | null;
  /** Session-signup id, for a stable per-reminder tag (avoids collapsing
   * with an unrelated reminder in the notification tray). */
  signupId: string;
}): { title: string; body: string; url: string; tag: string } {
  const title = buildReminderEmailSubject({
    sessionTitle: input.sessionTitle,
    eventName: input.eventName,
    minutesBefore: input.minutesBefore,
  });
  const room = input.roomName?.trim();
  const body = room ? `${input.eventName} · ${room}` : input.eventName;
  const base =
    input.baseUrl?.replace(/\/$/, '') ||
    process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, '') ||
    '';
  const url = base
    ? `${base}/events/${encodeURIComponent(input.eventSlug)}/me/agenda`
    : `/events/${input.eventSlug}/me/agenda`;
  return { title, body, url, tag: `session-reminder-${input.signupId}` };
}

/**
 * Build a short SMS body for the session reminder (#1047).
 * Keeps the payload under ~320 chars so a single GSM segment is typical;
 * hard-caps at 480 to match morning-brief SMS hygiene.
 */
export function buildReminderSmsBody(input: {
  sessionTitle: string;
  eventName: string;
  eventSlug: string;
  minutesBefore: number;
  roomName?: string | null;
  baseUrl?: string | null;
}): string {
  const mins = Math.max(1, Math.floor(input.minutesBefore));
  const title = input.sessionTitle.trim() || 'your session';
  const room = input.roomName?.trim() || null;
  const base =
    input.baseUrl?.replace(/\/$/, '') ||
    process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, '') ||
    '';
  const agendaUrl = base
    ? `${base}/events/${encodeURIComponent(input.eventSlug)}/me/agenda`
    : `/events/${input.eventSlug}/me/agenda`;

  const parts = [
    `Starting in ${mins} min: ${title}`,
    room ? `Where: ${room}` : null,
    input.eventName.trim() || null,
    `Agenda: ${agendaUrl}`,
  ].filter((line): line is string => line != null);

  let body = parts.join('\n');
  if (body.length > 480) {
    body = `${body.slice(0, 477)}…`;
  }
  return body;
}
