/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import 'server-only';

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { createLogger } from '@/lib/logger';
import {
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
 * Record one organizer-visible activity row on `DomainEvent`.
 *
 * Contract:
 * - Never throws — failures are logged and returned as `{ ok: false }`.
 * - Originating business operations must not fail because of activity I/O.
 * - With `idempotencyKey`, retries return the same row (`created: false`).
 * - Prefer `ACTIVITY_EVENT_NAMES` for `name` so the feed category filters work.
 *
 * This is the only recommended write path for product activity (#789 / C1).
 * CrmActivity remains the per-subject CRM timeline (notes/tasks) and is
 * intentionally separate.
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
  const payload = {
    ...jsonObject(current?.payload),
    ...input.payload,
  } as Prisma.InputJsonValue;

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
      payload: {
        ...jsonObject(raced.payload),
        ...input.payload,
      } as Prisma.InputJsonValue,
    },
  });
  return { id: input.id, created: false };
}

export async function recordActivity(
  input: RecordActivityInput,
  db: ActivityWriteStore = prisma
): Promise<RecordActivityResult> {
  const normalized = normalizeActivityWrite(input);
  if (!normalized.ok) {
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
        if (isUniqueViolation(error)) {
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

/**
 * Record feed-visible activity for a VirtualRegistration create/update (#788).
 * Fail-soft — never throws; callers must not gate registration I/O on this.
 */
export async function recordVirtualRegistrationActivity(
  params: VirtualRegistrationActivityParams
): Promise<RecordActivityResult> {
  return recordActivity(buildVirtualRegistrationActivityInput(params));
}
