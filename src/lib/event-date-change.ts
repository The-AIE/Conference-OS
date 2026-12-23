/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Share calendar-day change planning across organizer and MCP writes, requiring an explicit
 * keep/clear decision for at-risk schedules and auditing any purge within the caller's transaction.
 * Project tasks are re-anchored only after the page derives drift from Event.startDate and an
 * organizer confirms the proposal.
 */

import type { Prisma } from '@prisma/client';

export type ScheduleOnDateChange = 'keep' | 'clear';

export interface EventDates {
  startDate: Date;
  endDate: Date;
}

/** Calendar-day key in UTC — matches the date-only form inputs. */
export function calendarDayUtc(value: Date): string {
  return value.toISOString().slice(0, 10);
}

export interface EventDateChangePlan {
  sessionCount: number;
  /** Dates move to other calendar days while Session rows exist. */
  needsScheduleConfirmation: boolean;
  shouldClearSchedule: boolean;
}

export function planEventDateChange(
  existing: EventDates & { sessionCount: number },
  next: EventDates,
  scheduleOnDateChange: ScheduleOnDateChange | undefined,
): EventDateChangePlan {
  const datesChanging =
    calendarDayUtc(existing.startDate) !== calendarDayUtc(next.startDate) ||
    calendarDayUtc(existing.endDate) !== calendarDayUtc(next.endDate);
  // Request confirmation only when changed dates put existing sessions at risk. With no sessions,
  // retain a one-step save.
  const needsScheduleConfirmation = datesChanging && existing.sessionCount > 0;
  return {
    sessionCount: existing.sessionCount,
    needsScheduleConfirmation,
    // Never honor clear/keep unless confirmation was actually required —
    // prevents a stale client from purging on a no-date-change save.
    shouldClearSchedule: needsScheduleConfirmation && scheduleOnDateChange === 'clear',
  };
}

/** Delete the event's schedule inside the date-write transaction, audited. */
export async function purgeScheduleForDateChange(
  tx: Prisma.TransactionClient,
  input: { eventId: string; actorId: string; previous: EventDates; next: EventDates },
): Promise<void> {
  const { eventId, actorId, previous, next } = input;
  // CfpSubmission.session has no onDelete (defaults to Restrict) — null
  // the FK first or session deleteMany fails when any talk is linked.
  // Cascades cover SessionSpeaker, VirtualSession (+ attendees),
  // SessionReview, SessionSignup, WorkshopMaterial, SessionPullQuote,
  // SessionAttendanceEvidence. AttendanceException.sessionId is a plain
  // string (no FK) so orphans are harmless and left alone.
  await tx.cfpSubmission.updateMany({
    where: { eventId, sessionId: { not: null } },
    data: { sessionId: null },
  });
  const deleted = await tx.session.deleteMany({ where: { eventId } });
  await tx.auditLog.create({
    data: {
      actorType: 'HUMAN',
      actorId,
      action: 'event.schedule_purged_on_date_change',
      entityType: 'Event',
      entityId: eventId,
      diff: {
        deletedSessionCount: deleted.count,
        previousStartDate: previous.startDate.toISOString(),
        previousEndDate: previous.endDate.toISOString(),
        newStartDate: next.startDate.toISOString(),
        newEndDate: next.endDate.toISOString(),
      },
    },
  });
}

/** YYYY-MM-DD, or a date-time that names its offset (Z or ±HH:MM). */
const ISO_DATE_OR_OFFSET_DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2}))?$/;

function readIsoDate(value: unknown, field: string): Date | undefined {
  if (value === undefined) return undefined;
  const text = typeof value === 'string' ? value.trim() : '';
  const match = ISO_DATE_OR_OFFSET_DATE_TIME.exec(text);
  const parsed = match ? new Date(text) : null;
  if (!match || !parsed || Number.isNaN(parsed.getTime())) {
    throw new Error(
      `${field} must be an ISO date (YYYY-MM-DD) or a date-time with Z or an offset`,
    );
  }
  // new Date() rolls impossible days forward ("2027-04-31" becomes May 1), so
  // the calendar parts must survive a round trip before the value is used.
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const calendar = new Date(Date.UTC(year, month - 1, day));
  if (
    calendar.getUTCFullYear() !== year ||
    calendar.getUTCMonth() !== month - 1 ||
    calendar.getUTCDate() !== day
  ) {
    throw new Error(`${field} is not a real calendar date: ${text}`);
  }
  return parsed;
}

/** Parse optional ISO `startDate` / `endDate` inputs; null when neither was sent. */
export function readEventDatePatch(input: {
  startDate?: unknown;
  endDate?: unknown;
}): Partial<EventDates> | null {
  const startDate = readIsoDate(input.startDate, 'startDate');
  const endDate = readIsoDate(input.endDate, 'endDate');
  if (!startDate && !endDate) return null;
  return { ...(startDate ? { startDate } : {}), ...(endDate ? { endDate } : {}) };
}

/** Merge a partial date patch over the stored dates and require end >= start. */
export function resolveEventDates(stored: EventDates, patch: Partial<EventDates>): EventDates {
  const next = {
    startDate: patch.startDate ?? stored.startDate,
    endDate: patch.endDate ?? stored.endDate,
  };
  if (next.endDate.getTime() < next.startDate.getTime()) {
    const source = (sent: boolean) => (sent ? 'sent' : 'stored');
    throw new Error(
      `endDate (${source(!!patch.endDate)} ${next.endDate.toISOString()}) must not be before startDate (${source(!!patch.startDate)} ${next.startDate.toISOString()})`,
    );
  }
  return next;
}
