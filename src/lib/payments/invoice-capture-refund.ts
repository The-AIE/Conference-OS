/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { Prisma, RegistrationStatus } from '@prisma/client';
import type { CanonicalCharge, CanonicalRefund, StripeEventLike, PaymentLifecycleResult } from '@/lib/registration-payment-state';
import { prisma } from '@/lib/db';
import { runInventoryTransactionWithClient } from '@/app/(public)/events/[eventSlug]/register/inventory-core';
import { disputeBlocksRestoration, paymentRestorationAudit } from './dispute-state';
import { syncGroupSeatStatus } from '@/lib/registrations/group-seat-state';

/** Receipts identify order funding, never a fictional per-seat PaymentIntent allocation. */
export async function invoiceCaptureReceipts(invoiceId: string, db: Pick<Prisma.TransactionClient, 'auditLog'> = prisma) {
  const rows = await db.auditLog.findMany({ where: { action: 'invoice.payment_applied', entityType: 'StripeInvoice', entityId: invoiceId } });
  return rows.flatMap(row => {
    const prefix = `stripe-invoice-reconciliation:${invoiceId}:`, paymentIntent = row.id.slice(prefix.length), diff = row.diff as Prisma.JsonObject | null;
    return row.id.startsWith(prefix) && /^pi_[A-Za-z0-9_]{1,240}$/.test(paymentIntent) && typeof diff?.amountCents === 'number' && Number.isSafeInteger(diff.amountCents) && diff.amountCents > 0
      ? [{ paymentIntent, amount: diff.amountCents }] : [];
  });
}

/** A primary-key capture owner must also name an exact applied receipt. */
export async function invoiceCaptureReceipt(paymentIntent: string, db: Pick<Prisma.TransactionClient, 'auditLog'> = prisma) {
  const owner = await db.auditLog.findUnique({ where: { id: `stripe-invoice-capture:${paymentIntent}` } });
  if (!owner || owner.action !== 'invoice.capture_identity' || owner.entityType !== 'StripeInvoice') return null;
  const receipt = await db.auditLog.findUnique({ where: { id: `stripe-invoice-reconciliation:${owner.entityId}:${paymentIntent}` } });
  return receipt?.action === 'invoice.payment_applied' && receipt.entityType === 'StripeInvoice' && receipt.entityId === owner.entityId ? receipt : null;
}
/** Whole-capture refunds revoke the funded order; partial captures require manual allocation. */
export async function applyInvoiceCaptureRefund(paymentIntent: string, refund: CanonicalRefund | null, charge: CanonicalCharge | null, event: StripeEventLike) {
  return runInventoryTransactionWithClient(prisma, async tx => {
    const transitions: PaymentLifecycleResult['transitions'] = [];
    const receipt = [await invoiceCaptureReceipt(paymentIntent, tx)].filter(row => row !== null);
    if (!receipt.length) return null;
    const invoiceId = receipt[0].entityId;
    const orders = await tx.ticketOrder.findMany({ where: { stripeInvoiceId: invoiceId, paymentStatus: 'PAID' }, include: { registrations: true } });
    if (orders.length !== 1) return transitions;
    const captures = await invoiceCaptureReceipts(invoiceId, tx), capture = captures.find(row => row.paymentIntent === paymentIntent);
    if (!capture) return transitions;
    const fullCharge = charge?.refunded && charge.amount === capture.amount && charge.amount_refunded >= capture.amount;
    const failed = !fullCharge && (refund?.status === 'failed' || refund?.status === 'canceled');
    const full = fullCharge || (refund?.status === 'succeeded' && refund.amount === capture.amount);
    if (!failed && !full) {
      if (refund?.status === 'succeeded') await tx.auditLog.upsert({ where: { id: `invoice-capture-refund-review:${invoiceId}:${refund.id}` }, update: {}, create: {
        id: `invoice-capture-refund-review:${invoiceId}:${refund.id}`, actorType: 'SYSTEM', actorId: 'stripe', action: 'invoice.capture_refund_reconciliation', entityType: 'StripeInvoice', entityId: invoiceId,
        diff: { reason: 'capture_refund_requires_allocation', disposition: 'manual_review' } } });
      return transitions;
    }
    const id = `invoice-capture-refund:${invoiceId}:${paymentIntent}`, status = failed ? 'failed' : 'succeeded';
    const previous = await tx.auditLog.findUnique({ where: { id } });
    const previousState = previous?.diff as Prisma.JsonObject | null;
    if (refund && typeof previousState?.stripeRefundId === 'string' && previousState.stripeRefundId !== refund.id && !(previousState.refundStatus === 'failed' && refund.status === 'succeeded' && refund.amount === capture.amount)) return transitions;
    if (failed && refund?.amount !== capture.amount) return transitions;
    if (!refund && previousState?.refundStatus === 'failed') return transitions;
    const stripeRefundId = refund?.status === 'succeeded' || failed ? refund!.id : previousState?.stripeRefundId ?? null;
    if ((previousState?.refundStatus === status && previousState.stripeRefundId === stripeRefundId) || (failed && !previous)) return transitions;
    const diff = { refundStatus: status, stripePaymentId: paymentIntent, stripeRefundId };
    await tx.auditLog.upsert({ where: { id }, create: { id, actorType: 'SYSTEM', actorId: 'stripe', action: 'invoice.capture_refund', entityType: 'StripeInvoice', entityId: invoiceId,
      diff }, update: { diff } });
    const blockers = await tx.auditLog.count({ where: { action: 'invoice.capture_refund', entityType: 'StripeInvoice', entityId: invoiceId, diff: { path: ['refundStatus'], equals: 'succeeded' } } });
    for (const seat of orders[0].registrations) {
      let restore: Prisma.JsonObject | undefined, next: RegistrationStatus = 'CANCELLED';
      if (failed) {
        if (blockers || !['CANCELLED', 'DISPUTED'].includes(seat.status)) continue;
        const history = await tx.auditLog.findMany({ where: { entityType: 'Registration', entityId: seat.id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
        const records = history.map(row => ({ ...row, diff: (row.diff ?? {}) as Record<string, unknown> }));
        if (disputeBlocksRestoration(records)) continue;
        const latest = paymentRestorationAudit(records);
        restore = latest?.diff as Prisma.JsonObject | undefined;
        if (!latest || restore?.status !== seat.status || (latest.action === 'registration.external_refund' && restore?.invoiceId !== invoiceId)) continue;
        next = restore!.previousStatus as RegistrationStatus;
      } else if (!['CONFIRMED', 'CHECKED_IN', 'GROUP_RESERVED'].includes(seat.status)) continue;
      await tx.registration.update({ where: { id: seat.id }, data: { status: next } });
      transitions.push({ registrationId: seat.id, from: seat.status, to: next });
      const group = await syncGroupSeatStatus(tx, seat.id, next, restore);
      await tx.auditLog.create({ data: { actorType: 'SYSTEM', actorId: 'stripe', entityType: 'Registration', entityId: seat.id,
        action: failed ? 'registration.refund_failed' : 'registration.external_refund', diff: { invoiceId, stripeEventId: event.id, stripeRefundId: refund?.id, stripeChargeId: charge?.id,
          previousStatus: seat.status, status: next, ...group } as Prisma.InputJsonObject } });
    }
    return transitions;
  });
}

/** Refunded order funding cannot be restored by an unrelated dispute closure. */
export async function invoiceRefundBlocksRestoration(tx: Prisma.TransactionClient, ticketOrderId: string | null) {
  if (!ticketOrderId) return false;
  const order = await tx.ticketOrder.findUnique({ where: { id: ticketOrderId } });
  return !!order?.stripeInvoiceId && await tx.auditLog.count({ where: { action: 'invoice.capture_refund', entityType: 'StripeInvoice', entityId: order.stripeInvoiceId, diff: { path: ['refundStatus'], equals: 'succeeded' } } }) > 0;
}
