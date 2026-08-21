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
