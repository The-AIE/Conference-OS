/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import 'server-only';

import { RegistrationStatus } from '@prisma/client';
import { prisma } from '@/lib/db';
import type {
  CheckInAttendee,
  CheckInScanInput,
  CheckInScanResult,
} from '@/lib/checkin-contract';
import { ACTIVITY_EVENT_NAMES } from '@/lib/activity-write';
import { recordActivity } from '@/lib/activity-write-server';
import { mirrorCosCheckInToLuma } from '@/lib/luma-checkin-sync';
import { logError } from '@/lib/logger';

const MAX_IDENTIFIER_LENGTH = 512;
const MAX_OFFLINE_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

interface RegistrationSnapshot {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  avatarUrl: string | null;
  status: RegistrationStatus;
  checkInAt: Date | null;
  /** Synthetic luma:{guestId} when imported via A2 (#782/#783). */
  clerkUserId: string | null;
  ticketType: { name: string };
}

export type ParsedCheckInScan =
  | { ok: true; value: CheckInScanInput; checkInAt: Date }
  | { ok: false; result: CheckInScanResult };

function textValue(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

export function parseCheckInScan(
  input: unknown,
  now = new Date()
): ParsedCheckInScan {
  const candidate =
    input && typeof input === 'object'
      ? (input as Record<string, unknown>)
      : {};
  const requestedClientScanId = textValue(candidate.clientScanId);
  const clientScanId = requestedClientScanId ?? 'unknown';
  const qrCode = textValue(candidate.qrCode);
  const registrationId = textValue(candidate.registrationId);
  const scannedAtText = textValue(candidate.scannedAt);
  const scannedAt = scannedAtText ? new Date(scannedAtText) : new Date(Number.NaN);

  const hasExactlyOneLookup = Boolean(qrCode) !== Boolean(registrationId);
  const timestampIsValid =
    !Number.isNaN(scannedAt.getTime()) &&
    scannedAt.getTime() >= now.getTime() - MAX_OFFLINE_AGE_MS &&
    scannedAt.getTime() <= now.getTime() + MAX_CLOCK_SKEW_MS;
  const identifiersAreBounded =
    Boolean(requestedClientScanId) &&
    clientScanId.length <= MAX_IDENTIFIER_LENGTH &&
    (!qrCode || qrCode.length <= MAX_IDENTIFIER_LENGTH) &&
    (!registrationId || registrationId.length <= MAX_IDENTIFIER_LENGTH);

  if (!hasExactlyOneLookup || !timestampIsValid || !identifiersAreBounded) {
    return {
      ok: false,
      result: {
        clientScanId,
        status: 'invalid',
        code: 'INVALID_SCAN',
        message:
          'Scan must include one registration identifier and a timestamp from the last seven days.',
      },
    };
  }

  return {
    ok: true,
    value: {
      clientScanId: requestedClientScanId!,
      scannedAt: scannedAt.toISOString(),
      ...(qrCode ? { qrCode } : { registrationId: registrationId! }),
    },
    checkInAt: scannedAt,
  };
}

function attendeeData(
  registration: RegistrationSnapshot,
  checkInAt = registration.checkInAt,
  status: RegistrationStatus = registration.status
): CheckInAttendee {
  return {
    id: registration.id,
    firstName: registration.firstName,
    lastName: registration.lastName,
    email: registration.email,
    avatarUrl: registration.avatarUrl,
    ticketTypeName: registration.ticketType.name,
    status,
    checkInAt: checkInAt?.toISOString() ?? '',
  };
}

function classifyRegistration(
  clientScanId: string,
  registration: RegistrationSnapshot
): CheckInScanResult | null {
  if (
    registration.status === RegistrationStatus.CANCELLED
  ) {
    return {
      clientScanId,
      status: 'conflict',
      code: 'REGISTRATION_CANCELLED',
      message:
        'Registration is cancelled or refunded. Do not admit until an organizer restores it.',
      attendee: attendeeData(registration),
    };
  }

  if (
    registration.status === RegistrationStatus.CHECKED_IN ||
    registration.checkInAt
  ) {
    return {
      clientScanId,
      status: 'already_checked_in',
      message: 'Attendee was already checked in.',
      attendee: attendeeData(
        registration,
        registration.checkInAt,
        RegistrationStatus.CHECKED_IN
      ),
    };
  }

  if (registration.status !== RegistrationStatus.CONFIRMED) {
    return {
      clientScanId,
      status: 'conflict',
      code: 'REGISTRATION_NOT_CONFIRMED',
      message: `Registration is ${registration.status.toLowerCase().replace('_', ' ')} and cannot be checked in.`,
      attendee: attendeeData(registration),
    };
  }

  return null;
}

export async function reconcileCheckInScan(
  eventId: string,
  input: unknown,
  now = new Date()
): Promise<CheckInScanResult> {
  const parsed = parseCheckInScan(input, now);
  if (!parsed.ok) return parsed.result;

  const { value, checkInAt } = parsed;
  const lookup = value.qrCode
    ? { qrCode: value.qrCode }
    : { id: value.registrationId! };
  const registration = await prisma.registration.findFirst({
    where: { eventId, ...lookup },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      avatarUrl: true,
      status: true,
      checkInAt: true,
      clerkUserId: true,
      ticketType: { select: { name: true } },
    },
  });

  if (!registration) {
    return {
      clientScanId: value.clientScanId,
      status: 'not_found',
      code: 'REGISTRATION_NOT_FOUND',
      message: 'Registration was not found for this event.',
    };
  }

  const existingState = classifyRegistration(value.clientScanId, registration);
  if (existingState) return existingState;

  const updated = await prisma.registration.updateMany({
    where: {
      id: registration.id,
      eventId,
      status: RegistrationStatus.CONFIRMED,
      checkInAt: null,
    },
    data: {
      status: RegistrationStatus.CHECKED_IN,
      checkInAt,
    },
  });

  if (updated.count === 1) {
    // #789: feed-visible check-in activity. Never fails the scan.
    const fullName = `${registration.firstName} ${registration.lastName}`.trim();
    await recordActivity({
      eventId,
      name: ACTIVITY_EVENT_NAMES.checkInCompleted,
      summary: fullName
        ? `${fullName} checked in`
        : 'Attendee checked in',
      subject: { kind: 'registration', id: registration.id },
      fields: {
        email: registration.email,
        firstName: registration.firstName,
        lastName: registration.lastName,
        attendeeName: fullName || null,
        ticketTypeName: registration.ticketType.name,
        checkInAt: checkInAt.toISOString(),
        // #783: mark Luma-imported door scans for operators / audit.
        source: registration.clerkUserId?.startsWith('luma:')
          ? 'conference-os-door'
          : 'conference-os',
      },
      actorType: 'SYSTEM',
      idempotencyKey: `${ACTIVITY_EVENT_NAMES.checkInCompleted}:${registration.id}`,
    });

    // #783: fail-soft COS→Luma mirror (no public check-in write API today).
    // Never blocks or fails the door scan.
    try {
      await mirrorCosCheckInToLuma({
        clerkUserId: registration.clerkUserId,
        status: RegistrationStatus.CHECKED_IN,
        checkInAt,
        eventId,
        registrationId: registration.id,
      });
    } catch (error) {
      // Mirror is best-effort and never blocks the door scan, but the failure
      // must stay observable so a persistently broken mirror is not invisible.
      logError('COS→Luma check-in mirror failed', error, {
        scope: 'checkin-reconciliation',
        eventId,
        registrationId: registration.id,
      });
    }

    return {
      clientScanId: value.clientScanId,
      status: 'checked_in',
      message: 'Attendee checked in successfully.',
      attendee: attendeeData(
        registration,
        checkInAt,
        RegistrationStatus.CHECKED_IN
      ),
    };
  }

  // Another scanner or a cancellation may have won the atomic update. Read
  // the current state and return a deterministic duplicate/conflict result.
  const current = await prisma.registration.findFirst({
    where: { id: registration.id, eventId },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      avatarUrl: true,
      status: true,
      checkInAt: true,
      clerkUserId: true,
      ticketType: { select: { name: true } },
    },
  });

  if (!current) {
    return {
      clientScanId: value.clientScanId,
      status: 'not_found',
      code: 'REGISTRATION_NOT_FOUND',
      message: 'Registration was removed before the scan synchronized.',
    };
  }

  return (
    classifyRegistration(value.clientScanId, current) ?? {
      clientScanId: value.clientScanId,
      status: 'conflict',
      code: 'REGISTRATION_NOT_CONFIRMED',
      message: 'Registration changed while the scan synchronized. Review it before admitting.',
    }
  );
}

export async function reconcileCheckInBatch(
  eventId: string,
  scans: unknown[],
  now = new Date()
): Promise<CheckInScanResult[]> {
  const results: CheckInScanResult[] = [];

  // A small concurrency window prevents a reconnecting device from opening
  // dozens of simultaneous serverless database requests while still keeping
  // a full offline queue sync fast.
  for (let index = 0; index < scans.length; index += 5) {
    const chunk = scans.slice(index, index + 5);
    results.push(
      ...(await Promise.all(
        chunk.map((scan) => reconcileCheckInScan(eventId, scan, now))
      ))
    );
  }

  return results;
}
