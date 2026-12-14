/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { z } from 'zod';
import { invoiceCaptureReceipt } from './invoice-capture-refund';
import { prisma } from '@/lib/db';
import { ACTIVITY_EVENT_NAMES, activityRowId, capturedPaymentRejectedSummary } from '@/lib/activity-write';
import { reconcileActivityRow } from '@/lib/activity-write-server';
import type { PendingRefundRecord, PendingRefundActivityRecord } from '@/lib/registration-payment-state';

export const INVOICE_REFUND_REASONS = ['invoice_capture_rejected', 'invoice_local_evidence_changed', 'invoice_capture_time_missing', 'invoice_seats_not_pending'] as const;
export const invoiceRefundReason = z.enum(INVOICE_REFUND_REASONS).catch('invoice_capture_rejected');

/** Allow at most one minute of provider/server skew, never an unsafe timestamp. */
export function validInvoiceCaptureTime(capturedAt: number) {
  return Number.isSafeInteger(capturedAt) && capturedAt > 0 && Number.isSafeInteger(capturedAt * 1000) && capturedAt * 1000 <= Date.now() + 60_000;
}

export const INVOICE_REFUND_DELAYS = [3600_000, 6 * 3600_000, 24 * 3600_000];

/** The existing subject + PaymentIntent activity identity is the durable capture link. */
export async function resolveRefundActivity(
  input: { stripeRefundId: string; status: 'SUCCEEDED' | 'FAILED'; lastError?: string | null },
  legacy: (pending: PendingRefundRecord, status: 'SUCCEEDED' | 'FAILED', error: string | null, at: Date) => PendingRefundActivityRecord,
) {
  const { stripeRefundId, status, lastError } = input, resolvedAt = new Date();
  return prisma.$transaction(async tx => {
    const pending = await tx.pendingRefund.findUnique({ where: { stripeRefundId } });
    if (!pending || pending.status !== 'PENDING') return false;
    const name = ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected;
    const key = `${name}:${pending.subjectKind === 'GROUP_ORDER' ? 'group:' : ''}${pending.subjectId}:${pending.paymentIntentId}`;
    const id = activityRowId(pending.eventId, name, key);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))`;
    const advanced = await tx.pendingRefund.updateMany({ where: { stripeRefundId, status: 'PENDING' }, data: { status, lastError: lastError ?? null, resolvedAt } });
    if (advanced.count !== 1) return false;
    const activity = await tx.domainEvent.findUnique({ where: { id } });
    if (!activity) {
      await reconcileActivityRow({ ...legacy(pending, status, lastError ?? null, resolvedAt), actorType: 'SYSTEM', dispatchedAt: resolvedAt }, tx);
      return true;
    }
    const state = activity.payload as Record<string, unknown>;
    // Old attempts may close their own tracking row, but cannot overwrite a newer capture attempt.
    if ((typeof state.stripeRefundId === 'string' && state.stripeRefundId !== stripeRefundId) || state.refundStatus === 'succeeded') return true;
    if (!(typeof state.refundIdempotencyScope === 'string' && state.refundIdempotencyScope.startsWith('ticket-invoice-'))) {
      const terminal = legacy(pending, status, lastError ?? null, resolvedAt);
      await reconcileActivityRow({ ...terminal, id, payload: { ...activity.payload as object, ...terminal.payload as object, idempotencyKey: key }, actorType: 'SYSTEM', dispatchedAt: resolvedAt }, tx);
      return true;
    }
    const attempt = typeof state.refundAttempt === 'number' ? state.refundAttempt : 0;
    const refundStatus = status === 'SUCCEEDED' ? 'succeeded' : 'failed';
    await reconcileActivityRow({ id, eventId: pending.eventId, name, actorType: 'SYSTEM', dispatchedAt: resolvedAt, payload: {
      ...activity.payload as object, refundStatus, reason: invoiceRefundReason.parse(state.reason),
      ...(status === 'FAILED' ? { retryAt: Date.now() + (INVOICE_REFUND_DELAYS[attempt] ?? 0), ...(attempt >= 3 ? { disposition: 'manual_review' } : {}) } : {}),
      code: status === 'FAILED' ? 'ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED' : 'ERR_PAY_LOG_CAPTURED_PAYMENT_REJECTED',
      summary: capturedPaymentRejectedSummary(pending.subjectKind === 'GROUP_ORDER' ? 'group order' : 'registration', refundStatus),
    } }, tx);
    return true;
  });
}

/** A multi-capture receipt plus its still-bound order identifies every seat funded by that capture. */
export async function findCaptureRegistrations(paymentIntentId: string) {
  const receipt = await invoiceCaptureReceipt(paymentIntentId);
  const rows = await prisma.registration.findMany({ where: receipt ? { OR: [{ stripePaymentId: paymentIntentId }, { ticketOrder: { stripeInvoiceId: receipt.entityId, paymentStatus: 'PAID' } }] } : { stripePaymentId: paymentIntentId }, select: { id: true, eventId: true, status: true, stripePaymentId: true, paidAmountCents: true, ticketOrder: { select: { stripeInvoiceId: true, paymentStatus: true } } } });
  return rows.map(({ ticketOrder, ...row }) => ({ ...row, invoiceFunded: !!receipt || (!!ticketOrder?.stripeInvoiceId && ticketOrder.paymentStatus === 'PAID') }));
}
