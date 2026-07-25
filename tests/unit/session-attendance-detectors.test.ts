/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  detectAttendanceExceptions,
  SCAN_AND_LEAVE_MINUTES,
} from '../../src/lib/session-attendance-detectors';
import type { EvidenceFact } from '../../src/lib/session-attendance-detectors';
import { isActiveEvidence } from '../../src/lib/session-attendance-evidence-pure';
import {
  virtualEvidenceClientEventId,
} from '../../src/lib/session-attendance-evidence-pure';

function fact(
  overrides: Partial<EvidenceFact> & Pick<EvidenceFact, 'id' | 'kind' | 'occurredAt'>
): EvidenceFact {
  return {
    eventId: 'event-1',
    sessionId: 'session-a',
    registrationId: 'reg-1',
    source: 'scanner',
    supersededId: null,
    clientEventId: null,
    confidence: 'HIGH',
    ...overrides,
  };
}

const sessionA = {
  id: 'session-a',
  startTime: new Date('2026-07-24T14:00:00.000Z'),
  endTime: new Date('2026-07-24T15:00:00.000Z'),
};
const sessionB = {
  id: 'session-b',
  startTime: new Date('2026-07-24T14:00:00.000Z'),
  endTime: new Date('2026-07-24T15:00:00.000Z'),
};

describe('detectAttendanceExceptions', () => {
  it('flags DUPLICATE active entry rows', () => {
    const evidence = [
      fact({
        id: 'e1',
        kind: 'ENTRY_SCAN',
        occurredAt: new Date('2026-07-24T14:05:00.000Z'),
      }),
      fact({
        id: 'e2',
        kind: 'ENTRY_SCAN',
        occurredAt: new Date('2026-07-24T14:06:00.000Z'),
      }),
    ];
    const findings = detectAttendanceExceptions({
      eventId: 'event-1',
      evidence,
      sessions: [sessionA],
    });
    expect(findings.some((f) => f.kind === 'DUPLICATE')).toBe(true);
  });

  it('flags SCAN_AND_LEAVE for quick exit', () => {
    const entryAt = new Date('2026-07-24T14:05:00.000Z');
    const exitAt = new Date(
      entryAt.getTime() + (SCAN_AND_LEAVE_MINUTES - 1) * 60_000
    );
    const findings = detectAttendanceExceptions({
      eventId: 'event-1',
      evidence: [
        fact({ id: 'e1', kind: 'ENTRY_SCAN', occurredAt: entryAt }),
        fact({ id: 'e2', kind: 'EXIT_SCAN', occurredAt: exitAt }),
      ],
      sessions: [sessionA],
    });
    expect(findings.some((f) => f.kind === 'SCAN_AND_LEAVE')).toBe(true);
  });

  it('flags LATE_ENTRY past grace', () => {
    const findings = detectAttendanceExceptions({
      eventId: 'event-1',
      evidence: [
        fact({
          id: 'e1',
          kind: 'ENTRY_SCAN',
          occurredAt: new Date('2026-07-24T14:30:00.000Z'),
        }),
      ],
      sessions: [sessionA],
      lateGraceMinutes: 15,
    });
    expect(findings.some((f) => f.kind === 'LATE_ENTRY')).toBe(true);
  });

  it('flags EARLY_EXIT past grace', () => {
    const findings = detectAttendanceExceptions({
      eventId: 'event-1',
      evidence: [
        fact({
          id: 'e1',
          kind: 'ENTRY_SCAN',
          occurredAt: new Date('2026-07-24T14:02:00.000Z'),
        }),
        fact({
          id: 'e2',
          kind: 'EXIT_SCAN',
          occurredAt: new Date('2026-07-24T14:20:00.000Z'),
        }),
      ],
      sessions: [sessionA],
      earlyExitGraceMinutes: 10,
    });
    expect(findings.some((f) => f.kind === 'EARLY_EXIT')).toBe(true);
  });

  it('flags IMPOSSIBLE when exit precedes entry', () => {
    const findings = detectAttendanceExceptions({
      eventId: 'event-1',
      evidence: [
        fact({
          id: 'e1',
          kind: 'ENTRY_SCAN',
          occurredAt: new Date('2026-07-24T14:20:00.000Z'),
        }),
        fact({
          id: 'e2',
          kind: 'EXIT_SCAN',
          occurredAt: new Date('2026-07-24T14:10:00.000Z'),
        }),
      ],
      sessions: [sessionA],
    });
    expect(findings.some((f) => f.kind === 'IMPOSSIBLE')).toBe(true);
  });

  it('flags OVERLAP across concurrent sessions', () => {
    const findings = detectAttendanceExceptions({
      eventId: 'event-1',
      evidence: [
        fact({
          id: 'e1',
          kind: 'ENTRY_SCAN',
          sessionId: 'session-a',
          occurredAt: new Date('2026-07-24T14:05:00.000Z'),
        }),
        fact({
          id: 'e2',
          kind: 'ENTRY_SCAN',
          sessionId: 'session-b',
          occurredAt: new Date('2026-07-24T14:10:00.000Z'),
        }),
      ],
      sessions: [sessionA, sessionB],
    });
    expect(findings.some((f) => f.kind === 'OVERLAP')).toBe(true);
  });

  it('uses SessionSignup as detector input only (SIGNUP_NO_SCAN)', () => {
    const findings = detectAttendanceExceptions({
      eventId: 'event-1',
      evidence: [],
      sessions: [sessionA],
      signups: [
        {
          sessionId: 'session-a',
          registrationId: 'reg-1',
          email: 'ada@example.com',
          status: 'SIGNED_UP',
        },
      ],
      eventCheckInByRegistrationId: new Map([
        ['reg-1', new Date('2026-07-24T13:00:00.000Z')],
      ]),
    });
    const hit = findings.find((f) => f.kind === 'SIGNUP_NO_SCAN');
    expect(hit).toBeTruthy();
    expect(hit?.detail.eventCheckedIn).toBe(true);
    // Still no evidence invented from check-in or signup — only detector kinds.
    expect(findings.every((f) => f.kind === 'SIGNUP_NO_SCAN')).toBe(true);
  });

  it('ignores superseded evidence when detecting duplicates', () => {
    const evidence = [
      fact({
        id: 'e1',
        kind: 'ENTRY_SCAN',
        occurredAt: new Date('2026-07-24T14:05:00.000Z'),
      }),
      fact({
        id: 'e2',
        kind: 'ENTRY_SCAN',
        occurredAt: new Date('2026-07-24T14:06:00.000Z'),
        supersededId: 'e1',
      }),
    ];
    const findings = detectAttendanceExceptions({
      eventId: 'event-1',
      evidence,
      sessions: [sessionA],
    });
    expect(findings.some((f) => f.kind === 'DUPLICATE')).toBe(false);
  });
});

describe('correction chain helpers (pure)', () => {
  it('treats superseded rows as inactive', () => {
    const rows = [
      { id: 'a', supersededId: null },
      { id: 'b', supersededId: 'a' },
    ];
    expect(isActiveEvidence(rows[0], rows)).toBe(false);
    expect(isActiveEvidence(rows[1], rows)).toBe(true);
  });

  it('builds deterministic virtual clientEventIds for idempotent sync', () => {
    expect(virtualEvidenceClientEventId('vr-1', 'VIRTUAL_JOIN')).toBe(
      'virtual:vr-1:virtual_join'
    );
    expect(virtualEvidenceClientEventId('vr-1', 'VIRTUAL_LEAVE')).toBe(
      'virtual:vr-1:virtual_leave'
    );
  });
});
