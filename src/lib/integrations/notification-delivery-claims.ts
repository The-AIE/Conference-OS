/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import 'server-only';

export interface DeliveryClaimStore<Trigger> {
  create(input: {
    eventId: string;
    integrationId: string;
    trigger: Trigger;
    idempotencyKey: string;
    claimedAt: Date;
  }): Promise<{ id: string }>;
  reclaimFailed(input: {
    eventId: string;
    idempotencyKey: string;
    claimedAt: Date;
  }): Promise<number>;
  findId(input: {
    eventId: string;
    idempotencyKey: string;
  }): Promise<string | null>;
}

export type NotificationDeliveryClaim =
  | { claimed: true; deliveryId: string; retry: boolean }
  | { claimed: false; duplicate: true };

function isUniqueConstraintError(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 'P2002'
  );
}

/**
 * Create is protected by @@unique([eventId, idempotencyKey]). A provider
 * rejection or definite pre-send failure is stored as FAILED; a later producer
 * retry may atomically reclaim only that state. SENT and in-flight PENDING rows
 * can never be reclaimed.
 */
export async function claimNotificationDelivery<Trigger>(
  store: DeliveryClaimStore<Trigger>,
  input: {
    eventId: string;
    integrationId: string;
    trigger: Trigger;
    idempotencyKey: string;
    claimedAt?: Date;
  },
  missingClaimError: string
): Promise<NotificationDeliveryClaim> {
  const claimedAt = input.claimedAt ?? new Date();
  try {
    const delivery = await store.create({ ...input, claimedAt });
    return { claimed: true, deliveryId: delivery.id, retry: false };
  } catch (error) {
    if (!isUniqueConstraintError(error)) throw error;
  }

  const reclaimed = await store.reclaimFailed({
    eventId: input.eventId,
    idempotencyKey: input.idempotencyKey,
    claimedAt,
  });
  if (reclaimed !== 1) return { claimed: false, duplicate: true };

  const deliveryId = await store.findId({
    eventId: input.eventId,
    idempotencyKey: input.idempotencyKey,
  });
  if (!deliveryId) throw new Error(missingClaimError);
  return { claimed: true, deliveryId, retry: true };
}

interface SettlementStore {
  updateMany(input: {
    where: { id: string; status: 'PENDING' };
    data: { status: 'SENT' | 'FAILED'; sentAt: Date | null; lastError: string | null };
  }): Promise<unknown>;
}

/** Only settle known outcomes; adapters retain PENDING for ambiguous sends. */
export async function settleNotificationDelivery(
  store: SettlementStore,
  deliveryId: string,
  outcome: { status: 'SENT' } | { status: 'FAILED'; error: string }
): Promise<void> {
  await store.updateMany({
    where: { id: deliveryId, status: 'PENDING' },
    data: {
      status: outcome.status,
      sentAt: outcome.status === 'SENT' ? new Date() : null,
      lastError: outcome.status === 'SENT' ? null : outcome.error.slice(0, 200),
    },
  });
}
