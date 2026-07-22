/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { SessionType } from '@prisma/client';
import { hasTimeOverlap, isSessionWithinEventWindow } from '@/lib/schedule-editor';

type ScheduleTime = string | Date | null | undefined;

export interface ScheduleLintSession {
  id: string;
  eventId: string;
  title: string;
  roomId: string | null;
  trackId: string | null;
  startTime: ScheduleTime;
  endTime: ScheduleTime;
  speakerName: string | null;
  speakers?: readonly { id: string; name: string }[];
  sessionType: SessionType;
  capacityOverride: number | null;
}

export interface ScheduleLintRoom {
  id: string;
  name: string;
  capacity: number;
}

export interface ScheduleLintTrack {
  id: string;
  eventId: string;
  name: string;
}

export interface ScheduleLintInput {
  eventId: string;
  sessions: readonly ScheduleLintSession[];
  rooms: readonly ScheduleLintRoom[];
  tracks: readonly ScheduleLintTrack[];
  /** ISO or Date — when set, sessions outside this window are warned. */
  eventStartDate?: string | Date | null;
  eventEndDate?: string | Date | null;
}

export type ScheduleLintSeverity = 'error' | 'warning';

export type ScheduleLintCode =
  | 'invalid-time'
  | 'outside-event-window'
  | 'room-overlap'
  | 'speaker-overlap'
  | 'missing-room'
  | 'missing-speaker'
  | 'missing-title'
  | 'room-capacity'
  | 'track-audience-overlap';

export interface ScheduleLintFinding {
  id: string;
  code: ScheduleLintCode;
  severity: ScheduleLintSeverity;
  message: string;
  sessionIds: string[];
  sessionTitles: string[];
  startsAt: number | null;
}

const SPEAKER_REQUIRED_TYPES = new Set<SessionType>([
  'TALK',
  'KEYNOTE',
  'WORKSHOP',
  'PANEL',
  'LIGHTNING',
]);

const SEVERITY_ORDER: Record<ScheduleLintSeverity, number> = {
  error: 0,
  warning: 1,
};

function asTime(value: ScheduleTime): number | null {
  if (value === null || value === undefined || value === '') return null;
  const timestamp = new Date(value).getTime();
  return Number.isFinite(timestamp) ? timestamp : null;
}

function validTimeRange(
  session: ScheduleLintSession
): { startTime: Date; endTime: Date } | null {
  const startsAt = asTime(session.startTime);
  const endsAt = asTime(session.endTime);
  if (startsAt === null || endsAt === null || endsAt <= startsAt) return null;
  return { startTime: new Date(startsAt), endTime: new Date(endsAt) };
}

function displayTitle(session: ScheduleLintSession): string {
  return session.title.trim() || 'Untitled session';
}

function normalizeLintSpeakerName(value: string | null | undefined): string {
  return value?.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLocaleLowerCase('en-US') ?? '';
}

function pairKey(left: ScheduleLintSession, right: ScheduleLintSession): string {
  return [left.id, right.id].sort((a, b) => a.localeCompare(b)).join(':');
}

function pairDetails(left: ScheduleLintSession, right: ScheduleLintSession) {
  const sessions = [left, right].sort((a, b) => a.id.localeCompare(b.id));
  return {
    sessionIds: sessions.map((session) => session.id),
    sessionTitles: sessions.map(displayTitle),
    startsAt: Math.min(
      ...sessions.map((session) => asTime(session.startTime) ?? Number.POSITIVE_INFINITY)
    ),
  };
}

function normalizedSpeakers(session: ScheduleLintSession): string[] {
  const speakers = [session.speakerName, ...(session.speakers ?? []).map((speaker) => speaker.name)]
    .map(normalizeLintSpeakerName)
    .filter(Boolean);
  return [...new Set(speakers)].sort((a, b) => a.localeCompare(b));
}

function speakerDisplayName(normalized: string, sessions: readonly ScheduleLintSession[]): string {
  for (const session of sessions) {
    const candidates = [
      session.speakerName,
      ...(session.speakers ?? []).map((speaker) => speaker.name),
    ];
    const match = candidates.find(
      (candidate) => normalizeLintSpeakerName(candidate) === normalized
    );
    if (match?.trim()) return match.trim();
  }
  return normalized;
}

function compareFindings(left: ScheduleLintFinding, right: ScheduleLintFinding): number {
  return (
    SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity] ||
    (left.startsAt ?? Number.POSITIVE_INFINITY) -
      (right.startsAt ?? Number.POSITIVE_INFINITY) ||
    left.sessionTitles.join('\u0000').localeCompare(right.sessionTitles.join('\u0000')) ||
    left.code.localeCompare(right.code) ||
    left.id.localeCompare(right.id)
  );
}

function relevantSessions(input: ScheduleLintInput): ScheduleLintSession[] {
  return input.sessions
    .filter((session) => session.eventId === input.eventId)
    .slice()
    .sort((left, right) => left.id.localeCompare(right.id));
}

export function lintSchedule(input: ScheduleLintInput): ScheduleLintFinding[] {
  const sessions = relevantSessions(input);
  const rooms = new Map(input.rooms.map((room) => [room.id, room]));
  const tracks = new Map(
    input.tracks
      .filter((track) => track.eventId === input.eventId)
      .map((track) => [track.id, track])
  );
  const findings: ScheduleLintFinding[] = [];

  for (const session of sessions) {
    const title = displayTitle(session);
    const startsAt = asTime(session.startTime);
    const endsAt = asTime(session.endTime);
    const details = {
      sessionIds: [session.id],
      sessionTitles: [title],
      startsAt,
    };

    if (!session.title.trim()) {
      findings.push({
        id: `missing-title:${session.id}`,
        code: 'missing-title',
        severity: 'warning',
        message: 'Add a title before publishing this session.',
        ...details,
      });
    }

    const room = session.roomId ? rooms.get(session.roomId) : undefined;
    if (!room) {
      findings.push({
        id: `missing-room:${session.id}`,
        code: 'missing-room',
        severity: 'warning',
        message: `${title} needs a room assigned from this event.`,
        ...details,
      });
    }

    if (startsAt === null || endsAt === null || endsAt <= startsAt) {
      findings.push({
        id: `invalid-time:${session.id}`,
        code: 'invalid-time',
        severity: 'error',
        message: `${title} needs a valid start and end time, with the end after the start.`,
        ...details,
      });
    } else if (
      input.eventStartDate != null &&
      input.eventEndDate != null &&
      session.startTime != null &&
      session.endTime != null &&
      session.startTime !== '' &&
      session.endTime !== '' &&
      !isSessionWithinEventWindow(
        session.startTime,
        session.endTime,
        input.eventStartDate,
        input.eventEndDate
      )
    ) {
      findings.push({
        id: `outside-event-window:${session.id}`,
        code: 'outside-event-window',
        severity: 'warning',
        message: `${title} is scheduled outside the event date range.`,
        ...details,
      });
    }

    if (SPEAKER_REQUIRED_TYPES.has(session.sessionType) && normalizedSpeakers(session).length === 0) {
      findings.push({
        id: `missing-speaker:${session.id}`,
        code: 'missing-speaker',
        severity: 'warning',
        message: `${title} needs at least one speaker.`,
        ...details,
      });
    }

    if (
      room &&
      session.capacityOverride !== null &&
      session.capacityOverride > room.capacity
    ) {
      findings.push({
        id: `room-capacity:${session.id}:${room.id}`,
        code: 'room-capacity',
        severity: 'warning',
        message: `${title} expects ${session.capacityOverride} people, above ${room.name}'s capacity of ${room.capacity}.`,
        ...details,
      });
    }
  }

  for (let leftIndex = 0; leftIndex < sessions.length; leftIndex += 1) {
    const left = sessions[leftIndex];
    const leftRange = validTimeRange(left);
    if (!leftRange) continue;

    for (let rightIndex = leftIndex + 1; rightIndex < sessions.length; rightIndex += 1) {
      const right = sessions[rightIndex];
      const rightRange = validTimeRange(right);
      if (!rightRange || !hasTimeOverlap(leftRange, rightRange)) continue;

      const details = pairDetails(left, right);
      const titles = details.sessionTitles.join(' and ');
      const key = pairKey(left, right);

      if (left.roomId && left.roomId === right.roomId && rooms.has(left.roomId)) {
        const room = rooms.get(left.roomId);
        findings.push({
          id: `room-overlap:${key}`,
          code: 'room-overlap',
          severity: 'error',
          message: `${titles} overlap in ${room?.name ?? 'the same room'}.`,
          ...details,
        });
      }

      const leftSpeakers = new Set(normalizedSpeakers(left));
      const sharedSpeakers = normalizedSpeakers(right).filter((speaker) =>
        leftSpeakers.has(speaker)
      );
      for (const speaker of sharedSpeakers) {
        const displayName = speakerDisplayName(speaker, [left, right]);
        findings.push({
          id: `speaker-overlap:${key}:${encodeURIComponent(speaker)}`,
          code: 'speaker-overlap',
          severity: 'warning',
          message: `${displayName} is double-booked across ${titles}.`,
          ...details,
        });
      }

      if (left.trackId && left.trackId === right.trackId && tracks.has(left.trackId)) {
        const track = tracks.get(left.trackId);
        findings.push({
          id: `track-audience-overlap:${key}`,
          code: 'track-audience-overlap',
          severity: 'warning',
          message: `${titles} overlap in ${track?.name ?? 'the same'} track. This is an audience-collision proxy, not measured popularity.`,
          ...details,
        });
      }
    }
  }

  return findings.sort(compareFindings);
}

function timeRevision(value: ScheduleTime): string {
  const timestamp = asTime(value);
  return timestamp === null ? `invalid:${String(value ?? '')}` : String(timestamp);
}

export function scheduleLintRevision(input: ScheduleLintInput): string {
  const sessions = relevantSessions(input).map((session) => ({
    id: session.id,
    title: session.title,
    roomId: session.roomId,
    trackId: session.trackId,
    startTime: timeRevision(session.startTime),
    endTime: timeRevision(session.endTime),
    speakerName: session.speakerName,
    speakers: (session.speakers ?? [])
      .map((speaker) => ({ id: speaker.id, name: speaker.name }))
      .sort((left, right) => left.id.localeCompare(right.id)),
    sessionType: session.sessionType,
    capacityOverride: session.capacityOverride,
  }));
  const rooms = input.rooms
    .map((room) => ({ id: room.id, name: room.name, capacity: room.capacity }))
    .sort((left, right) => left.id.localeCompare(right.id));
  const tracks = input.tracks
    .filter((track) => track.eventId === input.eventId)
    .map((track) => ({ id: track.id, name: track.name }))
    .sort((left, right) => left.id.localeCompare(right.id));

  return JSON.stringify({
    eventId: input.eventId,
    eventStartDate: input.eventStartDate
      ? timeRevision(input.eventStartDate)
      : null,
    eventEndDate: input.eventEndDate ? timeRevision(input.eventEndDate) : null,
    sessions,
    rooms,
    tracks,
  });
}
