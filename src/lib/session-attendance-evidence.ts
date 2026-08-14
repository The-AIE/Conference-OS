/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import 'server-only';

/**
 * #520 session attendance evidence — append-only facts, virtual derivation,
 * and correction chains. Eligible instructional minutes are NOT stored here;
 * #521 evaluates the active (non-superseded) chain.
 *
 * Design invariants (schema-batch-plan):
 * 1. No per-session attendance summary table.
 * 2. Virtual evidence is DERIVED from VirtualRegistration into this table
 *    (virtualRegistrationId preserves provenance).
 * 3. Registration.checkInAt and SessionSignup never become evidence rows —
 *    they are detector inputs only.
 */

import type {
  AttendanceEvidenceKind,
  SessionAttendanceEvidence,
} from '@prisma/client';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import {
  isActiveEvidence as isActiveEvidencePure,
  MAX_CLIENT_EVENT_ID_LENGTH,
  MAX_CLOCK_SKEW_MS,
  MAX_OFFLINE_AGE_MS,
  validateOccurredAt as validateOccurredAtPure,
  virtualEvidenceClientEventId as virtualEvidenceClientEventIdPure,
} from '@/lib/session-attendance-evidence-pure';

export {
  isActiveEvidencePure as isActiveEvidence,
  MAX_CLIENT_EVENT_ID_LENGTH,
  MAX_CLOCK_SKEW_MS,
  MAX_OFFLINE_AGE_MS,
  virtualEvidenceClientEventIdPure as virtualEvidenceClientEventId,
};

const ATTENDANCE_EVIDENCE_KINDS = [
  'ENTRY_SCAN',
  'EXIT_SCAN',
  'VIRTUAL_JOIN',
  'VIRTUAL_LEAVE',
  'CHECKPOINT',
  'MANUAL',
] as const satisfies readonly AttendanceEvidenceKind[];

export type AttendanceEvidenceKindValue =
  (typeof ATTENDANCE_EVIDENCE_KINDS)[number];

const ATTENDANCE_CONFIDENCE = ['HIGH', 'MEDIUM', 'LOW'] as const;
export type AttendanceConfidence = (typeof ATTENDANCE_CONFIDENCE)[number];

export class SessionAttendanceError extends Error {
  constructor(
    message: string,
    public readonly code:
      | 'invalid_input'
      | 'not_found'
      | 'conflict'
      | 'unauthorized'
  ) {
    super(message);
    this.name = 'SessionAttendanceError';
  }
}

export type RecordEvidenceInput = {
  eventId: string;
  sessionId: string;
  registrationId: string;
  kind: AttendanceEvidenceKindValue;
  occurredAt: Date;
  source: string;
  deviceId?: string | null;
  recordedByClerkId?: string | null;
  clientEventId?: string | null;
  virtualRegistrationId?: string | null;
  confidence?: AttendanceConfidence;
  reason?: string | null;
  /** Correction chain: id of the row this fact replaces (never edit prior). */
  supersededId?: string | null;
};

export type CorrectEvidenceInput = {
  eventId: string;
  supersedeId: string;
  kind: AttendanceEvidenceKindValue;
  occurredAt: Date;
  source: string;
  recordedByClerkId: string;
  reason: string;
  deviceId?: string | null;
  confidence?: AttendanceConfidence;
  clientEventId?: string | null;
};

export type RecordEvidenceResult =
  | { status: 'created'; evidence: SessionAttendanceEvidence }
  | { status: 'idempotent_replay'; evidence: SessionAttendanceEvidence };

function textOrNull(value: string | null | undefined): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function assertConfidence(
  value: string | undefined
): AttendanceConfidence {
  if (!value) return 'HIGH';
  if ((ATTENDANCE_CONFIDENCE as readonly string[]).includes(value)) {
    return value as AttendanceConfidence;
  }
  throw new SessionAttendanceError(
    'confidence must be HIGH, MEDIUM, or LOW',
    'invalid_input'
  );
}

function assertKind(kind: string): AttendanceEvidenceKindValue {
  if ((ATTENDANCE_EVIDENCE_KINDS as readonly string[]).includes(kind)) {
    return kind as AttendanceEvidenceKindValue;
  }
  throw new SessionAttendanceError(
    `Unknown evidence kind: ${kind}`,
    'invalid_input'
  );
}

/**
 * Bounded clock skew for offline scanner replay (mirrors check-in).
 */
export function validateOccurredAt(
  occurredAt: Date,
  now = new Date()
): void {
  const result = validateOccurredAtPure(occurredAt, now);
  if (!result.ok) {
    throw new SessionAttendanceError(result.message, 'invalid_input');
  }
}

/**
 * Record a new evidence fact. Offline scanners pass clientEventId; retries
 * with the same (eventId, clientEventId) are no-ops (idempotent replay).
 */
export async function recordSessionAttendanceEvidence(
  input: RecordEvidenceInput,
  now = new Date()
): Promise<RecordEvidenceResult> {
  const kind = assertKind(input.kind);
  const confidence = assertConfidence(input.confidence);
  const source = textOrNull(input.source);
  if (!source) {
    throw new SessionAttendanceError('source is required', 'invalid_input');
  }
  if (!input.eventId || !input.sessionId || !input.registrationId) {
    throw new SessionAttendanceError(
      'eventId, sessionId, and registrationId are required',
      'invalid_input'
    );
  }

  validateOccurredAt(input.occurredAt, now);

  const clientEventId = textOrNull(input.clientEventId);
  if (clientEventId && clientEventId.length > MAX_CLIENT_EVENT_ID_LENGTH) {
    throw new SessionAttendanceError(
      'clientEventId is too long',
      'invalid_input'
    );
  }

  // Idempotent offline replay before any writes.
  if (clientEventId) {
    const existing = await prisma.sessionAttendanceEvidence.findUnique({
      where: {
        eventId_clientEventId: {
          eventId: input.eventId,
          clientEventId,
        },
      },
    });
    if (existing) {
      return { status: 'idempotent_replay', evidence: existing };
    }
  }

  // Ownership: registration + session must belong to the event.
  const [registration, session] = await Promise.all([
    prisma.registration.findFirst({
      where: { id: input.registrationId, eventId: input.eventId },
      select: { id: true },
    }),
    prisma.session.findFirst({
      where: { id: input.sessionId, eventId: input.eventId },
      select: { id: true },
    }),
  ]);
  if (!registration) {
    throw new SessionAttendanceError(
      'Registration not found for this event',
      'not_found'
    );
  }
  if (!session) {
    throw new SessionAttendanceError(
      'Session not found for this event',
      'not_found'
    );
  }

  try {
    const evidence = await prisma.sessionAttendanceEvidence.create({
      data: {
        eventId: input.eventId,
        sessionId: input.sessionId,
        registrationId: input.registrationId,
        kind,
        occurredAt: input.occurredAt,
        source,
        deviceId: textOrNull(input.deviceId),
        recordedByClerkId: textOrNull(input.recordedByClerkId),
        clientEventId,
        virtualRegistrationId: textOrNull(input.virtualRegistrationId),
        confidence,
        reason: textOrNull(input.reason),
        supersededId: textOrNull(input.supersededId),
      },
    });
    return { status: 'created', evidence };
  } catch (err) {
    // Race on unique (eventId, clientEventId) — treat as idempotent replay.
    if (
      clientEventId &&
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === 'P2002'
    ) {
      const existing = await prisma.sessionAttendanceEvidence.findUnique({
        where: {
          eventId_clientEventId: {
            eventId: input.eventId,
            clientEventId,
          },
        },
      });
      if (existing) {
        return { status: 'idempotent_replay', evidence: existing };
      }
    }
    throw err;
  }
}

/**
 * Correction chain: append a NEW row that supersedes an existing one.
 * Prior row is never edited. reason is required (audit).
 */
export async function correctSessionAttendanceEvidence(
  input: CorrectEvidenceInput,
  now = new Date()
): Promise<SessionAttendanceEvidence> {
  const reason = textOrNull(input.reason);
  if (!reason) {
    throw new SessionAttendanceError(
      'Corrections require a reason',
      'invalid_input'
    );
  }
  if (!textOrNull(input.recordedByClerkId)) {
    throw new SessionAttendanceError(
      'Corrections require an actor (recordedByClerkId)',
      'invalid_input'
    );
  }

  const prior = await prisma.sessionAttendanceEvidence.findFirst({
    where: { id: input.supersedeId, eventId: input.eventId },
  });
  if (!prior) {
    throw new SessionAttendanceError(
      'Evidence row to correct was not found',
      'not_found'
    );
  }

  // Already superseded? Still allow stacking a newer correction on the chain.
  const kind = assertKind(input.kind);
  const confidence = assertConfidence(input.confidence);
  validateOccurredAt(input.occurredAt, now);

  const result = await recordSessionAttendanceEvidence(
    {
      eventId: prior.eventId,
      sessionId: prior.sessionId,
      registrationId: prior.registrationId,
      kind,
      occurredAt: input.occurredAt,
      source: input.source,
      deviceId: input.deviceId,
      recordedByClerkId: input.recordedByClerkId,
      clientEventId: input.clientEventId,
      virtualRegistrationId: prior.virtualRegistrationId,
      confidence,
      reason,
      supersededId: prior.id,
    },
    now
  );

  return result.evidence;
}

export type VirtualRegistrationTelemetry = {
  id: string;
  registrationId: string | null;
  joinedAt: Date | null;
  leftAt: Date | null;
  watchTimeSeconds: number | null;
  virtualSessionId: string;
};

export type DeriveVirtualResult = {
  created: number;
  replayed: number;
  skipped: number;
};

/**
 * Derive VirtualRegistration join/leave/watch telemetry into the shared
 * SessionAttendanceEvidence table so #521 evaluates one shape for in-person
 * and virtual. Does NOT invent rows for VirtualRegistration without a linked
 * COS registrationId (guest-only webinar rows).
 */
async function deriveVirtualAttendanceEvidence(options: {
  eventId: string;
  sessionId: string;
  provider: string;
  rows: VirtualRegistrationTelemetry[];
  now?: Date;
}): Promise<DeriveVirtualResult> {
  const now = options.now ?? new Date();
  const source = `virtual:${options.provider.toLowerCase()}`;
  let created = 0;
  let replayed = 0;
  let skipped = 0;

  for (const row of options.rows) {
    if (!row.registrationId) {
      skipped += 1;
      continue;
    }

    if (row.joinedAt) {
      const result = await recordSessionAttendanceEvidence(
        {
          eventId: options.eventId,
          sessionId: options.sessionId,
          registrationId: row.registrationId,
          kind: 'VIRTUAL_JOIN',
          occurredAt: row.joinedAt,
          source,
          virtualRegistrationId: row.id,
          clientEventId: virtualEvidenceClientEventIdPure(row.id, 'VIRTUAL_JOIN'),
          confidence: 'HIGH',
        },
        // Skip clock-skew for historical provider telemetry
        row.joinedAt.getTime() > now.getTime()
          ? new Date(row.joinedAt.getTime() + MAX_CLOCK_SKEW_MS)
          : now
      );
      if (result.status === 'created') created += 1;
      else replayed += 1;
    }

    if (row.leftAt) {
      const result = await recordSessionAttendanceEvidence(
        {
          eventId: options.eventId,
          sessionId: options.sessionId,
          registrationId: row.registrationId,
          kind: 'VIRTUAL_LEAVE',
          occurredAt: row.leftAt,
          source,
          virtualRegistrationId: row.id,
          clientEventId: virtualEvidenceClientEventIdPure(row.id, 'VIRTUAL_LEAVE'),
          confidence: 'HIGH',
        },
        row.leftAt.getTime() > now.getTime()
          ? new Date(row.leftAt.getTime() + MAX_CLOCK_SKEW_MS)
          : now
      );
      if (result.status === 'created') created += 1;
      else replayed += 1;
    }

    // Watch-time checkpoint when provider reports active time but no leave yet
    // (or as a supplemental fact). Distinguishes active/watch from mere join.
    if (
      row.watchTimeSeconds != null &&
      Number.isFinite(row.watchTimeSeconds) &&
      row.watchTimeSeconds > 0
    ) {
      const checkpointAt = row.leftAt ?? row.joinedAt ?? now;
      const result = await recordSessionAttendanceEvidence(
        {
          eventId: options.eventId,
          sessionId: options.sessionId,
          registrationId: row.registrationId,
          kind: 'CHECKPOINT',
          occurredAt: checkpointAt,
          source,
          virtualRegistrationId: row.id,
          clientEventId: virtualEvidenceClientEventIdPure(row.id, 'CHECKPOINT'),
          confidence: 'MEDIUM',
          reason: `watchTimeSeconds=${Math.round(row.watchTimeSeconds)}`,
        },
        checkpointAt.getTime() > now.getTime()
          ? new Date(checkpointAt.getTime() + MAX_CLOCK_SKEW_MS)
          : now
      );
      if (result.status === 'created') created += 1;
      else replayed += 1;
    }

    if (!row.joinedAt && !row.leftAt && !(row.watchTimeSeconds && row.watchTimeSeconds > 0)) {
      // Registered on webinar but no participation telemetry yet.
      skipped += 1;
    }
  }

  return { created, replayed, skipped };
}

/**
 * Sync all VirtualRegistration rows for an event into evidence.
 */
export async function syncVirtualEvidenceForEvent(
  eventId: string,
  now = new Date()
): Promise<DeriveVirtualResult> {
  const virtualSessions = await prisma.virtualSession.findMany({
    where: { session: { eventId } },
    select: {
      id: true,
      provider: true,
      sessionId: true,
      registrations: {
        select: {
          id: true,
          registrationId: true,
          joinedAt: true,
          leftAt: true,
          watchTimeSeconds: true,
          virtualSessionId: true,
        },
      },
    },
  });

  const totals: DeriveVirtualResult = {
    created: 0,
    replayed: 0,
    skipped: 0,
  };

  for (const vs of virtualSessions) {
    const result = await deriveVirtualAttendanceEvidence({
      eventId,
      sessionId: vs.sessionId,
      provider: vs.provider,
      rows: vs.registrations,
      now,
    });
    totals.created += result.created;
    totals.replayed += result.replayed;
    totals.skipped += result.skipped;
  }

  return totals;
}

/**
 * List active evidence for a session (or whole event), ordered by occurredAt.
 */
export async function listActiveEvidence(options: {
  eventId: string;
  sessionId?: string;
  registrationId?: string;
}) {
  const rows = await prisma.sessionAttendanceEvidence.findMany({
    where: {
      eventId: options.eventId,
      ...(options.sessionId ? { sessionId: options.sessionId } : {}),
      ...(options.registrationId
        ? { registrationId: options.registrationId }
        : {}),
    },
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
      session: {
        select: {
          id: true,
          title: true,
          startTime: true,
          endTime: true,
        },
      },
    },
  });

  const active = rows.filter((row) => isActiveEvidencePure(row, rows));
  return { all: rows, active };
}
