/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import 'server-only';

/**
 * #520 AttendanceException queue — persist detector findings, resolve /
 * dismiss with actor + reason (audit).
 */

import type { AttendanceException, Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import {
  detectAttendanceExceptions,
  type DetectedException,
  type ExceptionKind,
} from '@/lib/session-attendance-detectors';

export type ExceptionStatus = 'OPEN' | 'RESOLVED' | 'DISMISSED';

export class AttendanceExceptionError extends Error {
  constructor(
    message: string,
    public readonly code: 'invalid_input' | 'not_found' | 'conflict'
  ) {
    super(message);
    this.name = 'AttendanceExceptionError';
  }
}

/**
 * Fingerprint for de-duping OPEN exceptions of the same kind/subject.
 */
export function exceptionFingerprint(ex: DetectedException): string {
  return [
    ex.eventId,
    ex.sessionId ?? '',
    ex.registrationId,
    ex.kind,
  ].join('::');
}

/**
 * Upsert detector findings as OPEN AttendanceException rows. Existing OPEN
 * rows with the same fingerprint are left alone; detail is refreshed.
 * Does not re-open RESOLVED/DISMISSED rows.
 */
export async function persistDetectedExceptions(
  findings: DetectedException[]
): Promise<{ created: number; updated: number }> {
  let created = 0;
  let updated = 0;

  for (const finding of findings) {
    const open = await prisma.attendanceException.findFirst({
      where: {
        eventId: finding.eventId,
        sessionId: finding.sessionId,
        registrationId: finding.registrationId,
        kind: finding.kind,
        status: 'OPEN',
      },
    });

    if (open) {
      await prisma.attendanceException.update({
        where: { id: open.id },
        data: {
          detail: finding.detail as Prisma.InputJsonValue,
        },
      });
      updated += 1;
    } else {
      // Skip if a closed row already handled this fingerprint recently?
      // Policy: always allow a new OPEN if none is open (re-detection after fix).
      await prisma.attendanceException.create({
        data: {
          eventId: finding.eventId,
          sessionId: finding.sessionId,
          registrationId: finding.registrationId,
          kind: finding.kind,
          status: 'OPEN',
          detail: finding.detail as Prisma.InputJsonValue,
        },
      });
      created += 1;
    }
  }

  return { created, updated };
}

/**
 * Run detectors for an event and persist OPEN exceptions.
 */
export async function runExceptionDetectorsForEvent(
  eventId: string
): Promise<{ findings: number; created: number; updated: number }> {
  const [evidence, sessions, signups, registrations] = await Promise.all([
    prisma.sessionAttendanceEvidence.findMany({
      where: { eventId },
      select: {
        id: true,
        eventId: true,
        sessionId: true,
        registrationId: true,
        kind: true,
        occurredAt: true,
        source: true,
        supersededId: true,
        clientEventId: true,
        confidence: true,
      },
    }),
    prisma.session.findMany({
      where: { eventId },
      select: { id: true, startTime: true, endTime: true },
    }),
    prisma.sessionSignup.findMany({
      where: { eventId, status: 'SIGNED_UP', registrationId: { not: null } },
      select: {
        sessionId: true,
        registrationId: true,
        email: true,
        status: true,
      },
    }),
    prisma.registration.findMany({
      where: { eventId },
      select: { id: true, checkInAt: true },
    }),
  ]);

  const eventCheckInByRegistrationId = new Map(
    registrations.map((r) => [r.id, r.checkInAt] as const)
  );

  const findings = detectAttendanceExceptions({
    eventId,
    evidence,
    sessions,
    signups: signups
      .filter((s): s is typeof s & { registrationId: string } =>
        Boolean(s.registrationId)
      )
      .map((s) => ({
        sessionId: s.sessionId,
        registrationId: s.registrationId,
        email: s.email,
        status: s.status,
      })),
    eventCheckInByRegistrationId,
  });

  const { created, updated } = await persistDetectedExceptions(findings);
  return { findings: findings.length, created, updated };
}

export async function resolveAttendanceException(input: {
  eventId: string;
  exceptionId: string;
  status: 'RESOLVED' | 'DISMISSED';
  resolutionNote: string;
  resolvedByClerkId: string;
}): Promise<AttendanceException> {
  const note = input.resolutionNote?.trim();
  if (!note) {
    throw new AttendanceExceptionError(
      'Resolution requires a note/reason',
      'invalid_input'
    );
  }
  if (!input.resolvedByClerkId?.trim()) {
    throw new AttendanceExceptionError(
      'Resolution requires an actor',
      'invalid_input'
    );
  }

  const existing = await prisma.attendanceException.findFirst({
    where: { id: input.exceptionId, eventId: input.eventId },
  });
  if (!existing) {
    throw new AttendanceExceptionError('Exception not found', 'not_found');
  }
  if (existing.status !== 'OPEN') {
    throw new AttendanceExceptionError(
      `Exception is already ${existing.status}`,
      'conflict'
    );
  }

  return prisma.attendanceException.update({
    where: { id: existing.id },
    data: {
      status: input.status,
      resolutionNote: note,
      resolvedByClerkId: input.resolvedByClerkId,
      resolvedAt: new Date(),
    },
  });
}

export async function listAttendanceExceptions(options: {
  eventId: string;
  status?: ExceptionStatus | 'ALL';
  take?: number;
}) {
  const status =
    !options.status || options.status === 'ALL' ? undefined : options.status;

  return prisma.attendanceException.findMany({
    where: {
      eventId: options.eventId,
      ...(status ? { status } : {}),
    },
    orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
    take: options.take ?? 200,
  });
}

export function isExceptionKind(value: string): value is ExceptionKind {
  return (
    value === 'OVERLAP' ||
    value === 'DUPLICATE' ||
    value === 'SCAN_AND_LEAVE' ||
    value === 'LATE_ENTRY' ||
    value === 'EARLY_EXIT' ||
    value === 'IMPOSSIBLE' ||
    value === 'SIGNUP_NO_SCAN'
  );
}
