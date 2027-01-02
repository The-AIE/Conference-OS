/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { Prisma, PrismaClient } from '@prisma/client';
import { ACTIVITY_EVENT_NAMES, capturedPaymentRejectedSummary } from '@/lib/activity-write';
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

function ledgerOutcome(status: 'succeeded' | 'failed' | 'canceled'): {
  pending: 'SUCCEEDED' | 'FAILED';
  refundStatus: 'succeeded' | 'failed';
  lastError: string | null;
} {
  if (status === 'succeeded') return { pending: 'SUCCEEDED', refundStatus: 'succeeded', lastError: null };
  return {
    pending: 'FAILED',
    refundStatus: 'failed',
    lastError: status === 'canceled' ? 'refund_canceled' : 'refund_failed',
  };
}

async function settleActivityFromTerminalDelivery(
  refundId: string,
  refundStatus: 'succeeded' | 'failed',
  eventId: string,
  subjectKind: string,
  db: DeliveryDb,
): Promise<void> {
  const rows = await db.domainEvent.findMany({
    where: {
      name: ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected,
      eventId,
      payload: { path: ['stripeRefundId'], equals: refundId },
    },
    select: { id: true, payload: true },
  });
  const label = subjectKind === 'GROUP_ORDER' ? 'group order' : 'registration';
  for (const row of rows) {
    const payload = row.payload;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) continue;
    if (payload.refundStatus === refundStatus) continue;
    if (payload.refundStatus === 'succeeded' && refundStatus !== 'succeeded') continue;
    await db.domainEvent.update({
      where: { id: row.id },
      data: {
        payload: {
          ...payload,
          refundStatus,
          retryAt: refundStatus === 'failed' ? payload.retryAt ?? null : null,
          refundOutcomePending: false,
          summary: capturedPaymentRejectedSummary(label, refundStatus),
          code: refundStatus === 'failed' ? 'ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED' : 'ERR_PAY_LOG_CAPTURED_PAYMENT_REJECTED',
        },
      },
    });
  }
}

/**
 * Apply a stored terminal delivery to a PENDING ledger row. Call this after a
 * PENDING insert and after recording a terminal delivery so either commit order
 * still leaves the refund terminal.
 */
export async function settlePendingRefundFromTerminalDelivery(
  refundId: string,
  db: DeliveryDb = prisma,
): Promise<boolean> {
  const id = stripeObjectId(refundId, 're');
  if (!id) return false;
  const status = await readTerminalRefundStatus(id, db);
  if (!status) return false;
  const mapped = ledgerOutcome(status);
  const pending = await db.pendingRefund.findUnique({
    where: { stripeRefundId: id },
    select: { status: true, eventId: true, subjectKind: true },
  });
  if (!pending || pending.status !== 'PENDING') return false;
  const updated = await db.pendingRefund.updateMany({
    where: { stripeRefundId: id, status: 'PENDING' },
    data: { status: mapped.pending, lastError: mapped.lastError, resolvedAt: new Date() },
  });
  if (updated.count === 0) return false;
  await settleActivityFromTerminalDelivery(id, mapped.refundStatus, pending.eventId, pending.subjectKind, db);
  return true;
}

/**
 * Remember a terminal refund.updated that arrived before its PendingRefund row.
 * A second delivery for the same refund id does not rewrite the first outcome.
 * After the delivery is durable, settle a PENDING row that landed during the write.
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
  // An existing row is owned by the webhook apply path. Settling it here would
  // move PENDING to terminal before resolvePendingRefund can write activity.
  if (pending) return { stored: false };
  const id = terminalRefundDeliveryId(refundId);
  const existing = await db.auditLog.findUnique({ where: { id }, select: { id: true, diff: true } });
  let stored = false;
  if (!existing) {
    try {
      await db.auditLog.create({
        data: {
          ...paymentAuditData(id, ACTION, refundId, { refundId, status }),
          actorType: 'SYSTEM',
        },
      });
      stored = true;
    } catch (error) {
      if (!(typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002')) {
        throw error;
      }
    }
  }
  // A retry can insert PENDING after the existence check and before this point.
  await settlePendingRefundFromTerminalDelivery(refundId, db);
  return { stored };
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
