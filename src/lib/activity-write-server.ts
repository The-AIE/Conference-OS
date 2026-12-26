/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import 'server-only';

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { createLogger } from '@/lib/logger';
import {
  ACTIVITY_EVENT_NAMES,
  buildVirtualRegistrationActivityInput,
  normalizeActivityWrite,
  type ActivityActorType,
  type RecordActivityInput,
  type RecordActivityResult,
  type VirtualRegistrationActivityParams,
} from '@/lib/activity-write';

const log = createLogger('activity-write');

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

/**
 * Write product activity through this DomainEvent path with canonical event names, logging and
 * returning failures rather than interrupting business operations; an idempotency key returns the
 * existing row on retries. Keep the per-subject CrmActivity timeline separate.
 */
/** Store that can write a DomainEvent row (global prisma or a tx client). */
export type ActivityWriteStore = {
  domainEvent: Pick<Prisma.TransactionClient['domainEvent'], 'create'>;
};

export type ActivityReconcileStore = {
  domainEvent: Pick<
    Prisma.TransactionClient['domainEvent'],
    'findUnique' | 'update' | 'createMany'
  >;
};

export type ReconcileActivityRowInput = {
  id: string;
  eventId: string;
  name: string;
  payload: Record<string, unknown>;
  actorType: ActivityActorType;
  actorId?: string | null;
  dispatchedAt: Date;
};

function jsonObject(value: Prisma.JsonValue | null | undefined) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as Prisma.JsonObject;
}

function boundRefundId(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function terminalDeliveryStatus(value: unknown): 'succeeded' | 'failed' | 'canceled' | null {
  return value === 'succeeded' || value === 'failed' || value === 'canceled' ? value : null;
}

/**
 * An in-flight retry keeps its attempt, status, retry time, and bound refund id.
 * A genuine terminal delivery for that bound id may move pending to terminal once,
 * and a succeeded delivery for that bound id may settle a failed attempt.
 */
function refundPayload(
  name: string,
  current: Prisma.JsonValue | null | undefined,
  incoming: Record<string, unknown>,
): Prisma.InputJsonValue {
  const existing = jsonObject(current);
  const inFlight = name === ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected
    && typeof existing.refundAttempt === 'number';
  if (!inFlight) return { ...existing, ...incoming } as Prisma.InputJsonValue;
  const bound = boundRefundId(existing.stripeRefundId);
  const incomingId = boundRefundId(incoming.stripeRefundId);
  const terminal = terminalDeliveryStatus(incoming.refundStatus);
  // A failed attempt can still settle: a later succeeded delivery for the same refund id wins.
  const settles = existing.refundStatus === 'pending'
    || (existing.refundStatus === 'failed' && terminal === 'succeeded');
  if (bound && incomingId === bound && settles && terminal) {
    return {
      ...existing,
      ...incoming,
      stripeRefundId: bound,
      refundAttempt: existing.refundAttempt,
      ...(typeof existing.sweepAttempt === 'number' ? { sweepAttempt: existing.sweepAttempt } : {}),
      retryAt: terminal === 'succeeded' ? null : existing.retryAt,
    } as Prisma.InputJsonValue;
  }
  return existing as Prisma.InputJsonValue;
}

/**
 * Update one deterministic activity row, or create its truthful current state
 * when the originating fail-soft write was absent. Unlike `recordActivity`,
 * this helper throws so a caller can include it in a larger atomic transaction.
 */
export async function reconcileActivityRow(
  input: ReconcileActivityRowInput,
  db: ActivityReconcileStore
): Promise<{ id: string; created: boolean }> {
  const current = await db.domainEvent.findUnique({
    where: { id: input.id },
    select: { payload: true },
  });
  const payload = refundPayload(input.name, current?.payload, input.payload);

  if (current) {
    await db.domainEvent.update({
      where: { id: input.id },
      data: { payload },
    });
    return { id: input.id, created: false };
  }

  // Do not use create()+catch(P2002) here. In PostgreSQL, the unique
  // violation aborts the surrounding interactive transaction, so no query in
  // the catch block can recover it. createMany(skipDuplicates) maps the race
  // to count=0 without poisoning the transaction.
  const inserted = await db.domainEvent.createMany({
    data: {
      id: input.id,
      eventId: input.eventId,
      name: input.name,
      payload,
      actorType: input.actorType,
      actorId: input.actorId ?? null,
      dispatchedAt: input.dispatchedAt,
    },
    skipDuplicates: true,
  });
  if (inserted.count === 1) {
    return { id: input.id, created: true };
  }

  // The originating fail-soft write won the deterministic-id race. Under
  // READ COMMITTED this statement sees that committed row, and the terminal
  // payload is merged without leaving the transaction in an aborted state.
  const raced = await db.domainEvent.findUnique({
    where: { id: input.id },
    select: { payload: true },
  });
  if (!raced) {
    throw new Error(`DomainEvent ${input.id} lost create race but was not found`);
  }
  await db.domainEvent.update({
    where: { id: input.id },
    data: {
      payload: refundPayload(input.name, raced.payload, input.payload),
    },
  });
  return { id: input.id, created: false };
}

/** Transactional callers propagate failures to their runner and defer logging until rollback. */
export async function recordActivity(
  input: RecordActivityInput,
  db: ActivityWriteStore = prisma,
  options?: { transactional: boolean },
): Promise<RecordActivityResult> {
  const normalized = normalizeActivityWrite(input);
  if (!normalized.ok) {
    if (options?.transactional) throw new Error(normalized.error);
    log.warn('recordActivity rejected invalid input', {
      error: normalized.error,
      name: input?.name,
      eventId: input?.eventId,
    });
    return { ok: false, error: normalized.error };
  }

  const {
    eventId,
    name,
    actorType,
    actorId,
    payload,
    rowId,
    markDispatched,
    category,
  } = normalized.value;

  // Prisma Json input rejects plain Record<string, unknown>.
  const jsonPayload = payload as Prisma.InputJsonValue;

  try {
    if (rowId) {
      try {
        const row = await db.domainEvent.create({
          data: {
            id: rowId,
            eventId,
            name,
            payload: jsonPayload,
            actorType,
            actorId,
            dispatchedAt: markDispatched ? new Date() : null,
          },
          select: { id: true },
        });
        return { ok: true, id: row.id, created: true };
      } catch (error) {
        if (isUniqueViolation(error) && !options?.transactional) {
          // Concurrent or retried write — treat as success, one logical row.
          return { ok: true, id: rowId, created: false };
        }
        throw error;
      }
    }

    const row = await db.domainEvent.create({
      data: {
        eventId,
        name,
        payload: jsonPayload,
        actorType,
        actorId,
        dispatchedAt: markDispatched ? new Date() : null,
      },
      select: { id: true },
    });
    return { ok: true, id: row.id, created: true };
  } catch (error) {
    if (options?.transactional) throw error;
    log.error('recordActivity failed (originating op continues)', error, {
      eventId,
      name,
      category: category ?? 'uncategorized',
      rowId: rowId ?? undefined,
    });
    return {
      ok: false,
      error:
        error instanceof Error
          ? error.message.slice(0, 200)
          : 'activity write failed',
    };
  }
}

/** Record virtual-registration activity without throwing so feed I/O cannot block registration. */
export async function recordVirtualRegistrationActivity(
  params: VirtualRegistrationActivityParams
): Promise<RecordActivityResult> {
  return recordActivity(buildVirtualRegistrationActivityInput(params));
}
