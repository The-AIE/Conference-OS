/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { RoomType, SessionType, TalkFormat } from '@prisma/client';

export const SCHEDULE_SLOT_MINUTES = 15;
export const SCHEDULE_SLOT_MS = SCHEDULE_SLOT_MINUTES * 60_000;

export interface ScheduleSessionSnapshot {
  id: string;
  /** Optional title for clearer room-conflict error messages. */
  title?: string | null;
  roomId: string | null;
  startTime: string | Date;
  endTime: string | Date;
  speakerName: string | null;
  sessionType: SessionType;
  capacityOverride: number | null;
}

export interface ScheduleRoomSnapshot {
  id: string;
  name: string;
  /** Null = unlimited / unknown — skip capacity-exceeded warnings. */
  capacity: number | null;
  roomType: RoomType;
}

export interface SchedulePlacement {
  roomId: string | null;
  startTime: string | Date;
  endTime: string | Date;
}

export interface ScheduledRoomPlacement extends SchedulePlacement {
  roomId: string;
}

export interface ScheduleGuardResult {
  blocked: boolean;
  errors: string[];
  warnings: string[];
}

function asTime(value: string | Date): number {
  return new Date(value).getTime();
}

export function hasTimeOverlap(
  left: Pick<SchedulePlacement, 'startTime' | 'endTime'>,
  right: Pick<SchedulePlacement, 'startTime' | 'endTime'>
): boolean {
  return (
    asTime(left.startTime) < asTime(right.endTime) &&
    asTime(left.endTime) > asTime(right.startTime)
  );
}

/**
 * True when a session's full span falls inside the event window.
 * Used by public surfaces (hide misleading out-of-range times) and the
 * organizer schedule lint (warn before publish).
 */
export function isSessionWithinEventWindow(
  sessionStart: string | Date,
  sessionEnd: string | Date,
  eventStart: string | Date,
  eventEnd: string | Date
): boolean {
  const start = asTime(sessionStart);
  const end = asTime(sessionEnd);
  const windowStart = asTime(eventStart);
  const windowEnd = asTime(eventEnd);
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    !Number.isFinite(windowStart) ||
    !Number.isFinite(windowEnd) ||
    end <= start ||
    windowEnd < windowStart
  ) {
    return false;
  }
  return start >= windowStart && end <= windowEnd;
}

export function normalizeSpeakerName(value: string | null | undefined): string {
  return value?.trim().toLocaleLowerCase('en-US') ?? '';
}

export function isRoomTypeMismatch(
  sessionType: SessionType,
  roomType: RoomType
): boolean {
  const preferred: Partial<Record<SessionType, readonly RoomType[]>> = {
    KEYNOTE: ['MAIN_STAGE', 'KEYNOTE'],
    WORKSHOP: ['WORKSHOP'],
    NETWORKING: ['NETWORKING', 'EXPO'],
  };
  const roomTypes = preferred[sessionType];
  return Boolean(roomTypes && !roomTypes.includes(roomType));
}

/**
 * Hard guards for schedule save / drag placement (#390 room, #743 speaker).
 * Room and speaker time overlaps block; capacity / room-type mismatches warn only.
 * `placement.roomId` may be null (unassigned) — speaker overlap is still enforced.
 */
export function evaluateSchedulePlacement(
  candidate: ScheduleSessionSnapshot,
  placement: SchedulePlacement,
  sessions: readonly ScheduleSessionSnapshot[],
  rooms: readonly ScheduleRoomSnapshot[]
): ScheduleGuardResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const room = placement.roomId
    ? rooms.find((item) => item.id === placement.roomId)
    : undefined;

  if (placement.roomId && !room) {
    errors.push('The selected room is not available for this event.');
  }
  if (asTime(placement.endTime) <= asTime(placement.startTime)) {
    errors.push('A session must end after it starts.');
  }

  const otherSessions = sessions.filter((session) => session.id !== candidate.id);

  if (placement.roomId) {
    const roomConflict = otherSessions.find(
      (session) =>
        session.roomId === placement.roomId &&
        hasTimeOverlap(session, placement)
    );
    if (roomConflict) {
      const roomLabel = room?.name?.trim() || 'That room';
      const conflictTitle = roomConflict.title?.trim();
      errors.push(
        conflictTitle
          ? `${roomLabel} is already booked for "${conflictTitle}" in this time slot.`
          : `${roomLabel} already has a session in this time slot.`
      );
    }
  }

  const speaker = normalizeSpeakerName(candidate.speakerName);
  if (speaker) {
    const speakerConflict = otherSessions.find(
      (session) =>
        normalizeSpeakerName(session.speakerName) === speaker &&
        hasTimeOverlap(session, placement)
    );
    if (speakerConflict) {
      const displayName = candidate.speakerName?.trim() || 'This speaker';
      const conflictTitle = speakerConflict.title?.trim();
      errors.push(
        conflictTitle
          ? `${displayName} is already scheduled for "${conflictTitle}" in this time slot.`
          : `${displayName} is already scheduled in an overlapping slot.`
      );
    }
  }

  // Null room.capacity = unlimited/unknown (session-signups semantic).
  if (
    room &&
    room.capacity != null &&
    candidate.capacityOverride !== null &&
    candidate.capacityOverride > room.capacity
  ) {
    warnings.push(
      `Expected capacity (${candidate.capacityOverride}) exceeds ${room.name} (${room.capacity}).`
    );
  }
  if (room && isRoomTypeMismatch(candidate.sessionType, room.roomType)) {
    warnings.push(
      `${candidate.sessionType.toLocaleLowerCase('en-US')} sessions are not a typical fit for ${room.name}.`
    );
  }

  return { blocked: errors.length > 0, errors, warnings };
}

export function durationForTalkFormat(format: TalkFormat): number {
  const durations: Record<TalkFormat, number> = {
    KEYNOTE: 60,
    SESSION: 45,
    LIGHTNING: 15,
    WORKSHOP: 90,
    PANEL: 60,
  };
  return durations[format];
}

export function sessionTypeForTalkFormat(format: TalkFormat): SessionType {
  return format === 'SESSION' ? 'TALK' : format;
}

export function clampDurationMinutes(durationMinutes: number): number {
  const rounded =
    Math.round(durationMinutes / SCHEDULE_SLOT_MINUTES) * SCHEDULE_SLOT_MINUTES;
  return Math.min(8 * 60, Math.max(SCHEDULE_SLOT_MINUTES, rounded));
}

export function moveEndTime(
  startTime: string | Date,
  originalStartTime: string | Date,
  originalEndTime: string | Date
): Date {
  const duration = Math.max(
    SCHEDULE_SLOT_MS,
    asTime(originalEndTime) - asTime(originalStartTime)
  );
  return new Date(asTime(startTime) + duration);
}

export function resizeEndTime(
  startTime: string | Date,
  endTime: string | Date,
  deltaMinutes: number
): Date {
  const currentDuration = (asTime(endTime) - asTime(startTime)) / 60_000;
  const duration = clampDurationMinutes(currentDuration + deltaMinutes);
  return new Date(asTime(startTime) + duration * 60_000);
}

export function buildScheduleChangeEvents(
  before: SchedulePlacement,
  after: SchedulePlacement
): Array<'session.room_changed' | 'session.time_changed'> {
  const events: Array<'session.room_changed' | 'session.time_changed'> = [];
  if (before.roomId !== after.roomId) events.push('session.room_changed');
  if (
    asTime(before.startTime) !== asTime(after.startTime) ||
    asTime(before.endTime) !== asTime(after.endTime)
  ) {
    events.push('session.time_changed');
  }
  return events;
}

export function scheduleDateKey(value: string | Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(value));
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function zonedScheduleTime(
  dateKey: string,
  hour: number,
  minute: number,
  timeZone: string
): Date {
  const [year, month, day] = dateKey.split('-').map(Number);
  const desiredUtc = Date.UTC(year, month - 1, day, hour, minute);
  let candidate = desiredUtc;

  // Two passes account for offset changes close to a daylight-saving boundary.
  for (let pass = 0; pass < 2; pass += 1) {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(candidate));
    const get = (type: Intl.DateTimeFormatPartTypes) =>
      Number(parts.find((part) => part.type === type)?.value ?? 0);
    const representedUtc = Date.UTC(
      get('year'),
      get('month') - 1,
      get('day'),
      get('hour'),
      get('minute')
    );
    candidate -= representedUtc - desiredUtc;
  }
  return new Date(candidate);
}
