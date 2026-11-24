'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import { revalidatePath } from 'next/cache';
import { requireEventPermission } from '@/lib/event-permission';
import { prisma } from '@/lib/db';
import { assertNotDemoEvent } from '@/lib/demo-mode-guard';
import {
  correctSessionAttendanceEvidence,
  recordSessionAttendanceEvidence,
  SessionAttendanceError,
  syncVirtualEvidenceForEvent,
  type AttendanceEvidenceKindValue,
} from '@/lib/session-attendance-evidence';
import {
  AttendanceExceptionError,
  resolveAttendanceException,
  runExceptionDetectorsForEvent,
} from '@/lib/session-attendance-exceptions';
import { buildSessionRoster } from '@/lib/session-attendance-roster';

const log = createLogger("slug-attendance-actions");

type ActionResult =
  | { ok: true; message?: string; id?: string; stats?: Record<string, number> }
  | { ok: false; error: string; code?: string };

function refresh(slug: string) {
  revalidatePath(`/organizer/events/${slug}/attendance`);
}

async function resolveEvent(slug: string) {
  return prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true },
  });
}

export async function recordSessionScanAction(input: {
  eventSlug: string;
  sessionId: string;
  registrationId: string;
  kind: 'ENTRY_SCAN' | 'EXIT_SCAN' | 'CHECKPOINT' | 'MANUAL';
  occurredAt?: string;
  clientEventId?: string;
  deviceId?: string;
  reason?: string;
  confidence?: 'HIGH' | 'MEDIUM' | 'LOW';
}): Promise<ActionResult> {
  try {
    const clerkUserId = await requireEventPermission('event:manage', { eventSlug: input.eventSlug });
    const event = await resolveEvent(input.eventSlug);
    if (!event) return { ok: false, error: 'Event not found', code: 'not_found' };
    await assertNotDemoEvent(event.id);

    const kind = input.kind as AttendanceEvidenceKindValue;
    const source = kind === 'MANUAL' ? 'manual' : 'scanner';
    const occurredAt = input.occurredAt
      ? new Date(input.occurredAt)
      : new Date();

    const result = await recordSessionAttendanceEvidence({
      eventId: event.id,
      sessionId: input.sessionId,
      registrationId: input.registrationId,
      kind,
      occurredAt,
      source,
      deviceId: input.deviceId,
      recordedByClerkId: clerkUserId,
      clientEventId: input.clientEventId,
      confidence: input.confidence ?? 'HIGH',
      reason: input.reason,
    });

    // Best-effort detector pass after writes
    await runExceptionDetectorsForEvent(event.id).catch(() => undefined);

    refresh(event.slug);
    return {
      ok: true,
      id: result.evidence.id,
      message:
        result.status === 'idempotent_replay'
          ? 'Scan already recorded (offline replay)'
          : 'Evidence recorded',
    };
  } catch (err) {
    if (err instanceof SessionAttendanceError) {
      return { ok: false, error: err.message, code: err.code };
    }
    log.error('[attendance] recordSessionScanAction failed', err);
    return { ok: false, error: 'Could not record evidence', code: 'unexpected' };
  }
}

export async function correctEvidenceAction(input: {
  eventSlug: string;
  supersedeId: string;
  kind: AttendanceEvidenceKindValue;
  occurredAt: string;
  reason: string;
  confidence?: 'HIGH' | 'MEDIUM' | 'LOW';
}): Promise<ActionResult> {
  try {
    const clerkUserId = await requireEventPermission('event:manage', { eventSlug: input.eventSlug });
    const event = await resolveEvent(input.eventSlug);
    if (!event) return { ok: false, error: 'Event not found', code: 'not_found' };
    await assertNotDemoEvent(event.id);

    const evidence = await correctSessionAttendanceEvidence({
      eventId: event.id,
      supersedeId: input.supersedeId,
      kind: input.kind,
      occurredAt: new Date(input.occurredAt),
      source: 'manual',
      recordedByClerkId: clerkUserId,
      reason: input.reason,
      confidence: input.confidence ?? 'HIGH',
    });

    await runExceptionDetectorsForEvent(event.id).catch(() => undefined);
    refresh(event.slug);
    return {
      ok: true,
      id: evidence.id,
      message: 'Correction recorded (prior evidence superseded)',
    };
  } catch (err) {
    if (err instanceof SessionAttendanceError) {
      return { ok: false, error: err.message, code: err.code };
    }
    log.error('[attendance] correctEvidenceAction failed', err);
    return { ok: false, error: 'Could not correct evidence', code: 'unexpected' };
  }
}

export async function resolveExceptionAction(input: {
  eventSlug: string;
  exceptionId: string;
  status: 'RESOLVED' | 'DISMISSED';
  resolutionNote: string;
}): Promise<ActionResult> {
  try {
    const clerkUserId = await requireEventPermission('event:manage', { eventSlug: input.eventSlug });
    const event = await resolveEvent(input.eventSlug);
    if (!event) return { ok: false, error: 'Event not found', code: 'not_found' };
    await assertNotDemoEvent(event.id);

    const row = await resolveAttendanceException({
      eventId: event.id,
      exceptionId: input.exceptionId,
      status: input.status,
      resolutionNote: input.resolutionNote,
      resolvedByClerkId: clerkUserId,
    });

    refresh(event.slug);
    return {
      ok: true,
      id: row.id,
      message: `Exception ${input.status.toLowerCase()}`,
    };
  } catch (err) {
    if (err instanceof AttendanceExceptionError) {
      return { ok: false, error: err.message, code: err.code };
    }
    log.error('[attendance] resolveExceptionAction failed', err);
    return {
      ok: false,
      error: 'Could not resolve exception',
      code: 'unexpected',
    };
  }
}

export async function syncVirtualEvidenceAction(input: {
  eventSlug: string;
}): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: input.eventSlug });
    const event = await resolveEvent(input.eventSlug);
    if (!event) return { ok: false, error: 'Event not found', code: 'not_found' };
    await assertNotDemoEvent(event.id);

    const derive = await syncVirtualEvidenceForEvent(event.id);
    const detectors = await runExceptionDetectorsForEvent(event.id);

    refresh(event.slug);
    return {
      ok: true,
      message: `Virtual sync: ${derive.created} created, ${derive.replayed} replayed, ${derive.skipped} skipped`,
      stats: {
        created: derive.created,
        replayed: derive.replayed,
        skipped: derive.skipped,
        findings: detectors.findings,
        exceptionsCreated: detectors.created,
      },
    };
  } catch (err) {
    log.error('[attendance] syncVirtualEvidenceAction failed', err);
    return {
      ok: false,
      error: 'Could not sync virtual evidence',
      code: 'unexpected',
    };
  }
}

export async function runDetectorsAction(input: {
  eventSlug: string;
}): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: input.eventSlug });
    const event = await resolveEvent(input.eventSlug);
    if (!event) return { ok: false, error: 'Event not found', code: 'not_found' };
    await assertNotDemoEvent(event.id);

    const result = await runExceptionDetectorsForEvent(event.id);
    refresh(event.slug);
    return {
      ok: true,
      message: `Detectors: ${result.findings} findings (${result.created} new, ${result.updated} refreshed)`,
      stats: result,
    };
  } catch (err) {
    log.error('[attendance] runDetectorsAction failed', err);
    return {
      ok: false,
      error: 'Could not run detectors',
      code: 'unexpected',
    };
  }
}

export async function loadSessionRosterAction(input: {
  eventSlug: string;
  sessionId: string;
}): Promise<
  | { ok: true; roster: NonNullable<Awaited<ReturnType<typeof buildSessionRoster>>> }
  | { ok: false; error: string }
> {
  try {
    await requireEventPermission('event:manage', { eventSlug: input.eventSlug });
    const event = await resolveEvent(input.eventSlug);
    if (!event) return { ok: false, error: 'Event not found' };

    const roster = await buildSessionRoster({
      eventId: event.id,
      sessionId: input.sessionId,
    });
    if (!roster) return { ok: false, error: 'Session not found' };
    return { ok: true, roster };
  } catch (err) {
    log.error('[attendance] loadSessionRosterAction failed', err);
    return { ok: false, error: 'Could not load roster' };
  }
}

export async function searchRegistrationsAction(input: {
  eventSlug: string;
  query: string;
}): Promise<
  | {
      ok: true;
      results: Array<{
        id: string;
        firstName: string;
        lastName: string;
        email: string;
        checkInAt: string | null;
      }>;
    }
  | { ok: false; error: string }
> {
  try {
    await requireEventPermission('event:manage', { eventSlug: input.eventSlug });
    const event = await resolveEvent(input.eventSlug);
    if (!event) return { ok: false, error: 'Event not found' };

    const q = input.query.trim();
    if (!q) return { ok: true, results: [] };

    const rows = await prisma.registration.findMany({
      where: {
        eventId: event.id,
        OR: [
          { firstName: { contains: q, mode: 'insensitive' } },
          { lastName: { contains: q, mode: 'insensitive' } },
          { email: { contains: q, mode: 'insensitive' } },
          { qrCode: { contains: q, mode: 'insensitive' } },
        ],
      },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        checkInAt: true,
      },
      take: 25,
      orderBy: { lastName: 'asc' },
    });

    return {
      ok: true,
      results: rows.map((r) => ({
        id: r.id,
        firstName: r.firstName,
        lastName: r.lastName,
        email: r.email,
        checkInAt: r.checkInAt ? r.checkInAt.toISOString() : null,
      })),
    };
  } catch (err) {
    log.error('[attendance] searchRegistrationsAction failed', err);
    return { ok: false, error: 'Search failed' };
  }
}
