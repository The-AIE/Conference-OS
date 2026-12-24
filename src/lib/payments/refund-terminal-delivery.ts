/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { Prisma, PrismaClient } from '@prisma/client';
import { prisma } from '@/lib/db';
import { paymentAuditData } from './payment-audit';
import { stripeObjectId } from './stripe-object-id';

const ACTION = 'invoice.refund_terminal_delivery';

type DeliveryDb = Prisma.TransactionClient | PrismaClient;

export function terminalRefundDeliveryId(refundId: string): string {
  return `invoice-refund-terminal:${refundId}`;
}

/** Advisory lock key shared by the early terminal write and the retry outcome write. */
export function terminalRefundLockKey(refundId: string): string {
  return terminalRefundDeliveryId(refundId);
}

function terminalStatus(status: unknown): 'succeeded' | 'failed' | 'canceled' | null {
  return status === 'succeeded' || status === 'failed' || status === 'canceled' ? status : null;
}

/**
 * Remember a terminal refund.updated that arrived before its PendingRefund row.
 * A second delivery for the same refund id does not rewrite the first outcome.
 * When the PendingRefund row already exists and is still PENDING, the terminal
 * outcome is applied to it instead.
 * This does not call a provider and does not change seats.
 */
export async function recordTerminalRefundUpdated(
  refund: { id: unknown; status?: string | null },
  db: DeliveryDb = prisma,
): Promise<{ stored: boolean }> {
  const refundId = stripeObjectId(refund.id, 're');
  const status = terminalStatus(refund.status);
  if (!refundId || !status) return { stored: false };
  const record = async (tx: Prisma.TransactionClient): Promise<{ stored: boolean }> => {
    // Serialize with the retry outcome write that inserts this refund's PendingRefund row.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${terminalRefundLockKey(refundId)}, 0))`;
    const pending = await tx.pendingRefund.findUnique({
      where: { stripeRefundId: refundId },
      select: { id: true },
    });
    if (pending) {
      // The retry outcome write committed first. Apply this terminal outcome if that row is still PENDING.
      await tx.pendingRefund.updateMany({
        where: { stripeRefundId: refundId, status: 'PENDING' },
        data: {
          status: status === 'succeeded' ? 'SUCCEEDED' : 'FAILED',
          lastError: status === 'succeeded' ? null : 'refund_failed',
          resolvedAt: new Date(),
        },
      });
      return { stored: false };
    }
    const id = terminalRefundDeliveryId(refundId);
    const existing = await tx.auditLog.findUnique({ where: { id }, select: { id: true, diff: true } });
    if (existing) return { stored: false };
    await tx.auditLog.create({
      data: {
        ...paymentAuditData(id, ACTION, refundId, { refundId, status }),
        actorType: 'SYSTEM',
      },
    });
    return { stored: true };
  };
  try {
    return '$transaction' in db ? await db.$transaction(record) : await record(db);
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002') {
      return { stored: false };
    }
    throw error;
  }
}

export async function readTerminalRefundStatus(
  refundId: string,
  db: DeliveryDb = prisma,
): Promise<'succeeded' | 'failed' | 'canceled' | null> {
  const id = stripeObjectId(refundId, 're');
  if (!id) return null;
  const row = await db.auditLog.findUnique({
    where: { id: terminalRefundDeliveryId(id) },
    select: { diff: true },
  });
  const diff = row?.diff;
  if (!diff || typeof diff !== 'object' || Array.isArray(diff)) return null;
  return terminalStatus((diff as { status?: unknown }).status);
}
