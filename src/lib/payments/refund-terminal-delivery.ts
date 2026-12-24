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

function terminalStatus(status: unknown): 'succeeded' | 'failed' | 'canceled' | null {
  return status === 'succeeded' || status === 'failed' || status === 'canceled' ? status : null;
}

/**
 * Remember a terminal refund.updated that arrived before its PendingRefund row.
 * A second delivery for the same refund id does not rewrite the first outcome.
 * This does not call a provider and does not change seats.
 */
export async function recordTerminalRefundUpdated(
  refund: { id: unknown; status?: string | null },
  db: DeliveryDb = prisma,
): Promise<{ stored: boolean }> {
  const refundId = stripeObjectId(refund.id, 're');
  const status = terminalStatus(refund.status);
  if (!refundId || !status) return { stored: false };
  const pending = await db.pendingRefund.findUnique({
    where: { stripeRefundId: refundId },
    select: { id: true },
  });
  if (pending) return { stored: false };
  const id = terminalRefundDeliveryId(refundId);
  const existing = await db.auditLog.findUnique({ where: { id }, select: { id: true, diff: true } });
  if (existing) return { stored: false };
  try {
    await db.auditLog.create({
      data: {
        ...paymentAuditData(id, ACTION, refundId, { refundId, status }),
        actorType: 'SYSTEM',
      },
    });
    return { stored: true };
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
