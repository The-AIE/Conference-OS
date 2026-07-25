/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #520 anomaly detectors over the active SessionAttendanceEvidence chain.
 * Registration.checkInAt and SessionSignup are inputs only — never evidence.
 *
 * Exception kinds: OVERLAP | DUPLICATE | SCAN_AND_LEAVE | LATE_ENTRY |
 * EARLY_EXIT | IMPOSSIBLE | SIGNUP_NO_SCAN (signup without session evidence).
 */

import type {
  AttendanceEvidenceKind,
  SessionAttendanceEvidence,
} from '@prisma/client';

export const EXCEPTION_KINDS = [
  'OVERLAP',
  'DUPLICATE',
  'SCAN_AND_LEAVE',
  'LATE_ENTRY',
  'EARLY_EXIT',
  'IMPOSSIBLE',
  'SIGNUP_NO_SCAN',
] as const;

export type ExceptionKind = (typeof EXCEPTION_KINDS)[number];

export type EvidenceFact = Pick<
  SessionAttendanceEvidence,
  | 'id'
  | 'eventId'
  | 'sessionId'
  | 'registrationId'
  | 'kind'
  | 'occurredAt'
  | 'source'
  | 'supersededId'
  | 'clientEventId'
  | 'confidence'
>;

export type SessionWindow = {
  id: string;
  startTime: Date;
  endTime: Date;
};

export type SessionSignupHint = {
  sessionId: string;
  registrationId: string;
  email: string;
  status: string;
};

export type DetectedException = {
  eventId: string;
  sessionId: string | null;
  registrationId: string;
  kind: ExceptionKind;
  detail: Record<string, unknown>;
};

const ENTRY_KINDS: AttendanceEvidenceKind[] = [
  'ENTRY_SCAN',
  'VIRTUAL_JOIN',
  'MANUAL',
];
const EXIT_KINDS: AttendanceEvidenceKind[] = [
  'EXIT_SCAN',
  'VIRTUAL_LEAVE',
];

/** Default grace for late entry / early exit (minutes). */
export const DEFAULT_LATE_GRACE_MINUTES = 15;
export const DEFAULT_EARLY_EXIT_GRACE_MINUTES = 10;
/** Scan-and-leave: exit within this many minutes of entry. */
export const SCAN_AND_LEAVE_MINUTES = 5;

function isActive(
  row: EvidenceFact,
  all: EvidenceFact[]
): boolean {
  return !all.some((other) => other.supersededId === row.id);
}

function minutesBetween(a: Date, b: Date): number {
  return (b.getTime() - a.getTime()) / 60_000;
}

/**
 * Pure detector suite. Call after evidence writes / virtual sync / on demand.
 * Deduplication of OPEN exceptions is the caller's responsibility.
 */
export function detectAttendanceExceptions(input: {
  eventId: string;
  evidence: EvidenceFact[];
  sessions: SessionWindow[];
  /**
   * SessionSignup rows (SIGNED_UP only) — detector input, never converted
   * to evidence. Flags signup-but-no-scan.
   */
  signups?: SessionSignupHint[];
  /**
   * Event-level check-in times keyed by registrationId — detector input only.
   * Not used as proof of session attendance.
   */
  eventCheckInByRegistrationId?: Map<string, Date | null>;
  lateGraceMinutes?: number;
  earlyExitGraceMinutes?: number;
  now?: Date;
}): DetectedException[] {
  const lateGrace = input.lateGraceMinutes ?? DEFAULT_LATE_GRACE_MINUTES;
  const earlyGrace =
    input.earlyExitGraceMinutes ?? DEFAULT_EARLY_EXIT_GRACE_MINUTES;
  const sessionsById = new Map(input.sessions.map((s) => [s.id, s]));
  const active = input.evidence.filter((e) => isActive(e, input.evidence));
  const found: DetectedException[] = [];

  // Group active evidence by registration + session
  const byRegSession = new Map<string, EvidenceFact[]>();
  for (const row of active) {
    const key = `${row.registrationId}::${row.sessionId}`;
    const list = byRegSession.get(key) ?? [];
    list.push(row);
    byRegSession.set(key, list);
  }

  // DUPLICATE: two active ENTRY (or EXIT) of same kind within a session
  for (const [, rows] of byRegSession) {
    const entries = rows.filter((r) => ENTRY_KINDS.includes(r.kind));
    if (entries.length > 1) {
      found.push({
        eventId: input.eventId,
        sessionId: entries[0].sessionId,
        registrationId: entries[0].registrationId,
        kind: 'DUPLICATE',
        detail: {
          message: 'Multiple active entry evidence rows for the same session',
          evidenceIds: entries.map((e) => e.id),
          kinds: entries.map((e) => e.kind),
          occurredAt: entries.map((e) => e.occurredAt.toISOString()),
        },
      });
    }
    const exits = rows.filter((r) => EXIT_KINDS.includes(r.kind));
    if (exits.length > 1) {
      found.push({
        eventId: input.eventId,
        sessionId: exits[0].sessionId,
        registrationId: exits[0].registrationId,
        kind: 'DUPLICATE',
        detail: {
          message: 'Multiple active exit evidence rows for the same session',
          evidenceIds: exits.map((e) => e.id),
          kinds: exits.map((e) => e.kind),
          occurredAt: exits.map((e) => e.occurredAt.toISOString()),
        },
      });
    }
  }

  // Per registration: OVERLAP when open intervals across concurrent sessions
  const byReg = new Map<string, EvidenceFact[]>();
  for (const row of active) {
    const list = byReg.get(row.registrationId) ?? [];
    list.push(row);
    byReg.set(row.registrationId, list);
  }

  for (const [registrationId, rows] of byReg) {
    const intervals: Array<{
      sessionId: string;
      start: Date;
      end: Date | null;
      entryId: string;
    }> = [];

    const bySession = new Map<string, EvidenceFact[]>();
    for (const r of rows) {
      const list = bySession.get(r.sessionId) ?? [];
      list.push(r);
      bySession.set(r.sessionId, list);
    }

    for (const [sessionId, sessionRows] of bySession) {
      const sorted = [...sessionRows].sort(
        (a, b) => a.occurredAt.getTime() - b.occurredAt.getTime()
      );
      const entry = sorted.find((r) => ENTRY_KINDS.includes(r.kind));
      const exit = [...sorted].reverse().find((r) => EXIT_KINDS.includes(r.kind));
      if (entry) {
        intervals.push({
          sessionId,
          start: entry.occurredAt,
          end: exit && exit.occurredAt > entry.occurredAt ? exit.occurredAt : null,
          entryId: entry.id,
        });
      }

      // IMPOSSIBLE: exit before entry, or exit without entry
      if (exit && entry && exit.occurredAt < entry.occurredAt) {
        found.push({
          eventId: input.eventId,
          sessionId,
          registrationId,
          kind: 'IMPOSSIBLE',
          detail: {
            message: 'Exit occurred before entry',
            entryId: entry.id,
            exitId: exit.id,
            entryAt: entry.occurredAt.toISOString(),
            exitAt: exit.occurredAt.toISOString(),
          },
        });
      }
      if (exit && !entry) {
        found.push({
          eventId: input.eventId,
          sessionId,
          registrationId,
          kind: 'IMPOSSIBLE',
          detail: {
            message: 'Exit without entry evidence',
            exitId: exit.id,
            exitAt: exit.occurredAt.toISOString(),
          },
        });
      }

      // SCAN_AND_LEAVE
      if (entry && exit) {
        const mins = minutesBetween(entry.occurredAt, exit.occurredAt);
        if (mins >= 0 && mins <= SCAN_AND_LEAVE_MINUTES) {
          found.push({
            eventId: input.eventId,
            sessionId,
            registrationId,
            kind: 'SCAN_AND_LEAVE',
            detail: {
              message: `Exit within ${SCAN_AND_LEAVE_MINUTES} minutes of entry`,
              minutesPresent: Math.round(mins * 10) / 10,
              entryId: entry.id,
              exitId: exit.id,
              entryAt: entry.occurredAt.toISOString(),
              exitAt: exit.occurredAt.toISOString(),
            },
          });
        }
      }

      // LATE_ENTRY / EARLY_EXIT vs session window
      const window = sessionsById.get(sessionId);
      if (window && entry) {
        const lateMins = minutesBetween(window.startTime, entry.occurredAt);
        if (lateMins > lateGrace) {
          found.push({
            eventId: input.eventId,
            sessionId,
            registrationId,
            kind: 'LATE_ENTRY',
            detail: {
              message: `Entry more than ${lateGrace} minutes after session start`,
              minutesLate: Math.round(lateMins),
              entryId: entry.id,
              entryAt: entry.occurredAt.toISOString(),
              sessionStart: window.startTime.toISOString(),
            },
          });
        }
      }
      if (window && exit) {
        const earlyMins = minutesBetween(exit.occurredAt, window.endTime);
        if (earlyMins > earlyGrace) {
          found.push({
            eventId: input.eventId,
            sessionId,
            registrationId,
            kind: 'EARLY_EXIT',
            detail: {
              message: `Exit more than ${earlyGrace} minutes before session end`,
              minutesEarly: Math.round(earlyMins),
              exitId: exit.id,
              exitAt: exit.occurredAt.toISOString(),
              sessionEnd: window.endTime.toISOString(),
            },
          });
        }
      }
    }

    // OVERLAP between open intervals for the same registration
    for (let i = 0; i < intervals.length; i++) {
      for (let j = i + 1; j < intervals.length; j++) {
        const a = intervals[i];
        const b = intervals[j];
        const aEnd = a.end?.getTime() ?? Number.POSITIVE_INFINITY;
        const bEnd = b.end?.getTime() ?? Number.POSITIVE_INFINITY;
        const overlaps =
          a.start.getTime() < bEnd && b.start.getTime() < aEnd;
        if (overlaps) {
          found.push({
            eventId: input.eventId,
            sessionId: a.sessionId,
            registrationId,
            kind: 'OVERLAP',
            detail: {
              message: 'Overlapping attendance intervals across sessions',
              sessionIds: [a.sessionId, b.sessionId],
              intervalA: {
                sessionId: a.sessionId,
                start: a.start.toISOString(),
                end: a.end?.toISOString() ?? null,
              },
              intervalB: {
                sessionId: b.sessionId,
                start: b.start.toISOString(),
                end: b.end?.toISOString() ?? null,
              },
            },
          });
        }
      }
    }
  }

  // SIGNUP_NO_SCAN: SessionSignup without any active session evidence.
  // SessionSignup is never itself evidence.
  if (input.signups?.length) {
    const evidenceKeys = new Set(
      active.map((e) => `${e.registrationId}::${e.sessionId}`)
    );
    for (const signup of input.signups) {
      if (signup.status !== 'SIGNED_UP') continue;
      if (!signup.registrationId) continue;
      const key = `${signup.registrationId}::${signup.sessionId}`;
      if (!evidenceKeys.has(key)) {
        found.push({
          eventId: input.eventId,
          sessionId: signup.sessionId,
          registrationId: signup.registrationId,
          kind: 'SIGNUP_NO_SCAN',
          detail: {
            message:
              'Session signup exists but no session attendance evidence (signup is not proof of attendance)',
            email: signup.email,
            // Event check-in is contextual only — not session attendance.
            eventCheckedIn: Boolean(
              input.eventCheckInByRegistrationId?.get(signup.registrationId)
            ),
          },
        });
      }
    }
  }

  return found;
}
