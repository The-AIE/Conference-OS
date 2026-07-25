/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import 'server-only';

/**
 * #520 session roster + CSV export for reconciliation.
 * Reconstructs entry/exit from the active evidence chain. Does not store
 * eligible minutes (those are computed by #521).
 */

import type { AttendanceEvidenceKind } from '@prisma/client';
import { prisma } from '@/lib/db';
import { isActiveEvidence } from '@/lib/session-attendance-evidence-pure';

export type RosterEvidenceCell = {
  id: string;
  kind: AttendanceEvidenceKind;
  occurredAt: string;
  source: string;
  confidence: string;
  clientEventId: string | null;
  virtualRegistrationId: string | null;
  recordedByClerkId: string | null;
  reason: string | null;
  supersededId: string | null;
  active: boolean;
};

export type SessionRosterRow = {
  registrationId: string;
  firstName: string;
  lastName: string;
  email: string;
  /** Event-level check-in — NOT session attendance proof. */
  eventCheckInAt: string | null;
  /** SessionSignup status when present — NOT attendance proof. */
  sessionSignupStatus: string | null;
  entryAt: string | null;
  exitAt: string | null;
  /** Minutes between active entry and exit when both exist. */
  presentMinutes: number | null;
  virtualWatchSeconds: number | null;
  evidence: RosterEvidenceCell[];
  openExceptionKinds: string[];
};

export type SessionRoster = {
  session: {
    id: string;
    title: string;
    startTime: string;
    endTime: string;
  };
  rows: SessionRosterRow[];
};

const ENTRY_KINDS: AttendanceEvidenceKind[] = [
  'ENTRY_SCAN',
  'VIRTUAL_JOIN',
  'MANUAL',
];
const EXIT_KINDS: AttendanceEvidenceKind[] = ['EXIT_SCAN', 'VIRTUAL_LEAVE'];

export async function buildSessionRoster(options: {
  eventId: string;
  sessionId: string;
}): Promise<SessionRoster | null> {
  const session = await prisma.session.findFirst({
    where: { id: options.sessionId, eventId: options.eventId },
    select: {
      id: true,
      title: true,
      startTime: true,
      endTime: true,
    },
  });
  if (!session) return null;

  const [evidence, signups, exceptions, virtualRegs] = await Promise.all([
    prisma.sessionAttendanceEvidence.findMany({
      where: { eventId: options.eventId, sessionId: options.sessionId },
      orderBy: { occurredAt: 'asc' },
      include: {
        registration: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            checkInAt: true,
          },
        },
      },
    }),
    prisma.sessionSignup.findMany({
      where: {
        eventId: options.eventId,
        sessionId: options.sessionId,
        status: { in: ['SIGNED_UP', 'WAITLISTED'] },
      },
      select: {
        registrationId: true,
        email: true,
        status: true,
        name: true,
      },
    }),
    prisma.attendanceException.findMany({
      where: {
        eventId: options.eventId,
        sessionId: options.sessionId,
        status: 'OPEN',
      },
      select: { registrationId: true, kind: true },
    }),
    prisma.virtualRegistration.findMany({
      where: {
        virtualSession: { sessionId: options.sessionId },
        registrationId: { not: null },
      },
      select: {
        registrationId: true,
        watchTimeSeconds: true,
      },
    }),
  ]);

  const byReg = new Map<
    string,
    {
      registration: {
        id: string;
        firstName: string;
        lastName: string;
        email: string;
        checkInAt: Date | null;
      };
      evidence: typeof evidence;
    }
  >();

  for (const row of evidence) {
    const existing = byReg.get(row.registrationId);
    if (existing) {
      existing.evidence.push(row);
    } else {
      byReg.set(row.registrationId, {
        registration: row.registration,
        evidence: [row],
      });
    }
  }

  // Include signups that have no evidence yet (roster for reconciliation).
  const missingSignupRegIds = signups
    .map((s) => s.registrationId)
    .filter((id): id is string => typeof id === 'string' && !byReg.has(id));
  if (missingSignupRegIds.length > 0) {
    const regs = await prisma.registration.findMany({
      where: {
        id: { in: missingSignupRegIds },
        eventId: options.eventId,
      },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        checkInAt: true,
      },
    });
    for (const reg of regs) {
      byReg.set(reg.id, { registration: reg, evidence: [] });
    }
  }

  const signupByReg = new Map(
    signups
      .filter((s) => s.registrationId)
      .map((s) => [s.registrationId!, s.status] as const)
  );
  const exceptionsByReg = new Map<string, string[]>();
  for (const ex of exceptions) {
    const list = exceptionsByReg.get(ex.registrationId) ?? [];
    list.push(ex.kind);
    exceptionsByReg.set(ex.registrationId, list);
  }
  const watchByReg = new Map(
    virtualRegs
      .filter((v) => v.registrationId)
      .map((v) => [v.registrationId!, v.watchTimeSeconds] as const)
  );

  const rows: SessionRosterRow[] = [];
  for (const [registrationId, bundle] of byReg) {
    const all = bundle.evidence;
    const active = all.filter((e) => isActiveEvidence(e, all));
    const entry = active.find((e) => ENTRY_KINDS.includes(e.kind));
    const exit = [...active]
      .reverse()
      .find((e) => EXIT_KINDS.includes(e.kind));

    let presentMinutes: number | null = null;
    if (entry && exit && exit.occurredAt >= entry.occurredAt) {
      presentMinutes =
        Math.round(
          ((exit.occurredAt.getTime() - entry.occurredAt.getTime()) / 60_000) *
            10
        ) / 10;
    }

    rows.push({
      registrationId,
      firstName: bundle.registration.firstName,
      lastName: bundle.registration.lastName,
      email: bundle.registration.email,
      eventCheckInAt: bundle.registration.checkInAt
        ? bundle.registration.checkInAt.toISOString()
        : null,
      sessionSignupStatus: signupByReg.get(registrationId) ?? null,
      entryAt: entry ? entry.occurredAt.toISOString() : null,
      exitAt: exit ? exit.occurredAt.toISOString() : null,
      presentMinutes,
      virtualWatchSeconds: watchByReg.get(registrationId) ?? null,
      evidence: all.map((e) => ({
        id: e.id,
        kind: e.kind,
        occurredAt: e.occurredAt.toISOString(),
        source: e.source,
        confidence: e.confidence,
        clientEventId: e.clientEventId,
        virtualRegistrationId: e.virtualRegistrationId,
        recordedByClerkId: e.recordedByClerkId,
        reason: e.reason,
        supersededId: e.supersededId,
        active: isActiveEvidence(e, all),
      })),
      openExceptionKinds: exceptionsByReg.get(registrationId) ?? [],
    });
  }

  rows.sort((a, b) =>
    `${a.lastName} ${a.firstName}`.localeCompare(`${b.lastName} ${b.firstName}`)
  );

  return {
    session: {
      id: session.id,
      title: session.title,
      startTime: session.startTime.toISOString(),
      endTime: session.endTime.toISOString(),
    },
    rows,
  };
}

export function sessionRosterToCsv(roster: SessionRoster): string {
  const headers = [
    'registrationId',
    'firstName',
    'lastName',
    'email',
    'eventCheckInAt',
    'sessionSignupStatus',
    'entryAt',
    'exitAt',
    'presentMinutes',
    'virtualWatchSeconds',
    'openExceptions',
    'activeEvidenceKinds',
  ];
  const lines = [headers.join(',')];
  for (const row of roster.rows) {
    const activeKinds = row.evidence
      .filter((e) => e.active)
      .map((e) => e.kind)
      .join('|');
    const cells = [
      row.registrationId,
      row.firstName,
      row.lastName,
      row.email,
      row.eventCheckInAt ?? '',
      row.sessionSignupStatus ?? '',
      row.entryAt ?? '',
      row.exitAt ?? '',
      row.presentMinutes ?? '',
      row.virtualWatchSeconds ?? '',
      row.openExceptionKinds.join('|'),
      activeKinds,
    ].map(csvEscape);
    lines.push(cells.join(','));
  }
  return lines.join('\n') + '\n';
}

function csvEscape(value: string | number): string {
  const s = String(value);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}
