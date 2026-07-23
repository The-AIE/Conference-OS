/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure helpers for the attendee "My Agenda" view (#421).
 * Aggregates SessionSignup rows into a day-ordered personal schedule.
 * No Prisma imports — shared by the page and unit tests.
 */

import { ACTIVE_SESSION_SIGNUP_STATUSES } from '@/lib/session-signups';

export type AgendaSignupStatus = 'SIGNED_UP' | 'WAITLISTED';

export type AgendaSessionInput = {
  signupId: string;
  status: string;
  session: {
    id: string;
    title: string;
    startTime: Date | string;
    endTime: Date | string;
    sessionType: string;
    speakerName: string | null;
    room: { name: string } | null;
    track: { name: string; color: string | null } | null;
    speakers: readonly { name: string; displayOrder: number }[];
  };
};

export type AgendaItem = {
  signupId: string;
  status: AgendaSignupStatus;
  sessionId: string;
  title: string;
  startTime: string;
  endTime: string;
  sessionType: string;
  roomName: string | null;
  trackName: string | null;
  trackColor: string | null;
  /** Comma-joined speaker names, or null when none. */
  speakerLabel: string | null;
};

export type AgendaDayGroup = {
  /** Stable day key in the event timezone (YYYY-MM-DD). */
  dayKey: string;
  /** Human-readable day label in the event timezone. */
  dayLabel: string;
  items: AgendaItem[];
};

/** Active agenda statuses (confirmed seat or waitlist). */
export const AGENDA_SIGNUP_STATUSES = ACTIVE_SESSION_SIGNUP_STATUSES;

export function isAgendaSignupStatus(
  status: string
): status is AgendaSignupStatus {
  return status === 'SIGNED_UP' || status === 'WAITLISTED';
}

/**
 * Resolve display speakers: prefer multi-speaker rows (ordered), then legacy
 * Session.speakerName.
 */
export function formatAgendaSpeakerLabel(input: {
  speakerName: string | null | undefined;
  speakers?: readonly { name: string; displayOrder: number }[] | null;
}): string | null {
  const multi = [...(input.speakers ?? [])]
    .filter((s) => s.name?.trim())
    .sort((a, b) => a.displayOrder - b.displayOrder || a.name.localeCompare(b.name))
    .map((s) => s.name.trim());
  if (multi.length > 0) return multi.join(', ');
  const legacy = input.speakerName?.trim();
  return legacy ? legacy : null;
}

export function toIso(value: Date | string): string {
  if (value instanceof Date) return value.toISOString();
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? String(value) : d.toISOString();
}

/**
 * Project raw signup+session rows into agenda items (active statuses only),
 * sorted by start time then title.
 */
export function projectAgendaItems(
  rows: readonly AgendaSessionInput[]
): AgendaItem[] {
  const items: AgendaItem[] = [];
  for (const row of rows) {
    if (!isAgendaSignupStatus(row.status)) continue;
    const s = row.session;
    items.push({
      signupId: row.signupId,
      status: row.status,
      sessionId: s.id,
      title: s.title,
      startTime: toIso(s.startTime),
      endTime: toIso(s.endTime),
      sessionType: s.sessionType,
      roomName: s.room?.name?.trim() || null,
      trackName: s.track?.name?.trim() || null,
      trackColor: s.track?.color ?? null,
      speakerLabel: formatAgendaSpeakerLabel({
        speakerName: s.speakerName,
        speakers: s.speakers,
      }),
    });
  }
  items.sort((a, b) => {
    const t = a.startTime.localeCompare(b.startTime);
    if (t !== 0) return t;
    return a.title.localeCompare(b.title);
  });
  return items;
}

export function agendaDayKey(startTime: string, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone: timezone,
  }).formatToParts(new Date(startTime));
  const values = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export function agendaDayLabel(startTime: string, timezone: string): string {
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    timeZone: timezone,
  }).format(new Date(startTime));
}

/** Group already-sorted agenda items by local calendar day. */
export function groupAgendaByDay(
  items: readonly AgendaItem[],
  timezone: string
): AgendaDayGroup[] {
  const groups: AgendaDayGroup[] = [];
  const indexByKey = new Map<string, number>();
  for (const item of items) {
    const key = agendaDayKey(item.startTime, timezone);
    let idx = indexByKey.get(key);
    if (idx === undefined) {
      idx = groups.length;
      indexByKey.set(key, idx);
      groups.push({
        dayKey: key,
        dayLabel: agendaDayLabel(item.startTime, timezone),
        items: [],
      });
    }
    groups[idx]!.items.push(item);
  }
  return groups;
}
