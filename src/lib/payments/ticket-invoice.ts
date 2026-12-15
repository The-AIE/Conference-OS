/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { INVENTORY_RESERVATION_SELECT } from '@/lib/ticketing/inventory-policy';
import type Stripe from 'stripe';
import { createLogger } from '@/lib/logger';
import { prisma } from '@/lib/db';
import { stripe, getStripe } from '@/lib/stripe';
import { refundCapturedPayment } from './rejected-payment-refund';
import { stripeObjectId } from '@/lib/registration-payment-state';
import { invoiceDueDateHoldsEnabled } from '@/lib/ticketing/invoice-due-holds';
import { captureReview, captureReviewInTransaction, lockCapturePayment, readCapture, recordCapture } from './invoice-capture-evidence';
import { handleInvoiceCaptureRefund } from './invoice-capture-refund';
import { invalidatePublicTicketRemainingCounts } from '@/lib/public-ticket-remaining-cache';
import { runInventoryTransactionWithClient } from '@/app/(public)/events/[eventSlug]/register/inventory-core';
import type { Prisma } from '@prisma/client';
import { assertDiscountUsable } from '@/lib/discount-usage';
import { runInventoryTransaction, hasActiveInventoryReservation, occupyingInventoryWhere } from '@/app/(public)/events/[eventSlug]/register/inventory';

export async function markInvoicePaidInTransaction(tx: Prisma.TransactionClient, invoiceId: string, eventId?: string, stripePaymentId?: string) {
  const invoice = await tx.ticketInvoice.findFirst({
    where: { id: invoiceId, ticketOrder: { eventId } },
    include: {
      ticketOrder: {
        include: {
          event: { select: { slug: true, totalCapacity: true } },
          groupOrder: true,
          registrations: { orderBy: { id: 'asc' }, include: { ticketOrder: INVENTORY_RESERVATION_SELECT.ticketOrder, ticketType: true, groupSeat: { select: { revokedAt: true } } } },
        },
      },
    },
  });
  if (!invoice) throw new Error('Invoice not found');
  const scopedEventId = eventId ?? invoice.ticketOrder.eventId;
  if (invoice.status === 'PAID') {
    return {
      slug: invoice.ticketOrder.event.slug,
      eventId: scopedEventId,
      ticketOrderId: invoice.ticketOrderId,
      registrationCount: invoice.ticketOrder.registrations.length,
      alreadyPaid: true,
    };
  }
  if (stripePaymentId && invoice.ticketOrder.registrations.some(row => row.status !== 'PENDING' || row.groupSeat?.revokedAt)) {
    await cancelInvoiceInTransaction(tx, invoice.id, 'invoice.reservation_cancelled');
    return { alreadyPaid: false, rejected: invoice };
  }
  if (!stripePaymentId && invoice.ticketOrder.stripeInvoiceId) throw new Error('Stripe determines whether this invoice is paid.');
  if (invoice.status === 'VOID') throw new Error('Voided invoices cannot be paid');

  const now = new Date();
  const registrations = invoice.ticketOrder.registrations, orderIds = registrations.map(row => row.id);
  if (stripePaymentId && (!registrations.length || !Number.isSafeInteger(invoice.amountCents) || invoice.amountCents < 0)) {
    throw new Error('Invoice has no safe per-seat payment allocation');
  }
  for (const registration of registrations) {
    if (registration.groupSeat?.revokedAt) throw new Error('An invoice seat has been revoked');
    const reservationExpired =
      registration.status === 'CANCELLED' ||
      (registration.status === 'PENDING' && !hasActiveInventoryReservation(registration, now));
    if (reservationExpired && !stripePaymentId) {
      await assertDiscountUsable(tx, { eventId: scopedEventId, discountCodeId: registration.discountCodeId, now });
    }
    // Read occupancy even for active holds so expiry races cause serializable retries.
    const [ticketOccupied, eventOccupied] = await Promise.all([
      tx.registration.count({ where: { ...occupyingInventoryWhere({ ticketTypeId: registration.ticketTypeId }, now), id: { notIn: orderIds } } }),
      invoice.ticketOrder.event.totalCapacity == null ? Promise.resolve(0) : tx.registration.count({ where: { ...occupyingInventoryWhere({ eventId: scopedEventId }, now), id: { notIn: orderIds } } }),
    ]);
    const ticketSoldOut = ticketOccupied + registrations.filter(row => row.ticketTypeId === registration.ticketTypeId).length > registration.ticketType.quantity;
    if (ticketSoldOut || (invoice.ticketOrder.event.totalCapacity != null && eventOccupied + registrations.length > invoice.ticketOrder.event.totalCapacity)) {
      if (stripePaymentId) { await cancelInvoiceInTransaction(tx, invoice.id, 'invoice.reservation_cancelled'); return { alreadyPaid: false, rejected: invoice }; }
      await tx.registration.updateMany({ where: { ticketOrderId: invoice.ticketOrderId }, data: { status: 'CANCELLED', inventoryExpiresAt: null } });
      await tx.groupOrder.updateMany({ where: { ticketOrderId: invoice.ticketOrderId }, data: { status: 'CANCELLED' } });
      return { alreadyPaid: false, error: ticketSoldOut ? `"${registration.ticketType.name}" is sold out` : 'This event has reached its total capacity' };
    }
    // Local settlement must consume each reacquired discount use before checking the next seat.
    if (!stripePaymentId) await tx.registration.update({
      where: { id: registration.id },
      data: { status: 'CONFIRMED', inventoryExpiresAt: null },
    });
  }
  // Invoice issuance charges one aggregate line for equally priced seats. Split the validated
  // stored total equally; ascending registration ID assigns the remaining cents reproducibly.
  if (stripePaymentId) for (const [index, registration] of registrations.entries()) {
    await tx.registration.update({
      where: { id: registration.id },
      data: { status: 'CONFIRMED', inventoryExpiresAt: null, stripePaymentId,
        paidAmountCents: Math.floor(invoice.amountCents / registrations.length) + (index < invoice.amountCents % registrations.length ? 1 : 0) },
    });
  }
  await tx.ticketInvoice.update({
    where: { id: invoice.id },
    data: { status: 'PAID', paidAt: now },
  });
  await tx.ticketOrder.update({
    where: { id: invoice.ticketOrderId },
    data: { paymentStatus: 'PAID', paidAt: now },
  });
  await tx.groupOrder.updateMany({
    where: { ticketOrderId: invoice.ticketOrderId },
    data: { paymentStatus: 'PAID', status: 'ACTIVE', paidAt: now },
  });
  await tx.registration.updateMany({
    where: { ticketOrderId: invoice.ticketOrderId, groupSeat: { isNot: null } },
    data: { status: 'GROUP_RESERVED' },
  });
  if (stripePaymentId) await tx.auditLog.create({ data: {
    actorType: 'SYSTEM', actorId: 'stripe', action: 'invoice.paid', entityType: 'TicketInvoice', entityId: invoice.id,
    diff: { status: 'PAID' },
  } });
  return {
    slug: invoice.ticketOrder.event.slug,
    eventId: scopedEventId,
    ticketOrderId: invoice.ticketOrderId,
    registrationCount: invoice.ticketOrder.registrations.length,
    alreadyPaid: false,
  };
}

export class StripeInvoiceCancellationError extends Error {}
const PAID_CANCELLATION_ERROR = 'This Stripe invoice is paid. Refund the payment instead of cancelling.';
const ISSUING_CANCELLATION_ERROR = 'The Stripe invoice is still being issued. Retry sending it before cancelling.';

/** Provider calls finish before any local cancellation transaction starts. */
export async function voidStripeInvoiceForOrder(ticketOrderId: string) {
  const order = await prisma.ticketOrder.findUnique({ where: { id: ticketOrderId } });
  if (!order?.stripeInvoiceId) return null;
  const stripe = getStripe();
  let invoice: Stripe.Invoice | Stripe.DeletedInvoice;
  try { invoice = await stripe.invoices.retrieve(order.stripeInvoiceId) as Stripe.Invoice | Stripe.DeletedInvoice; }
  catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'resource_missing') return order.stripeInvoiceId;
    throw error;
  }
  if (invoice.id !== order.stripeInvoiceId) throw new StripeInvoiceCancellationError(ISSUING_CANCELLATION_ERROR);
  if (invoice.deleted === true) return order.stripeInvoiceId;
  if (invoice.status === 'draft') {
    const deleted = await stripe.invoices.del(invoice.id);
    if (!deleted.deleted || deleted.id !== order.stripeInvoiceId) throw new StripeInvoiceCancellationError(ISSUING_CANCELLATION_ERROR);
    return deleted.id;
  }
  if (invoice.status === 'open' || invoice.status === 'uncollectible') {
    try { invoice = await stripe.invoices.voidInvoice(invoice.id); }
    catch { invoice = await stripe.invoices.retrieve(invoice.id); } // Payment may have won the race.
  }
  if (invoice.status === 'paid') throw new StripeInvoiceCancellationError(PAID_CANCELLATION_ERROR);
  if (invoice.id !== order.stripeInvoiceId || invoice.status !== 'void') throw new StripeInvoiceCancellationError(ISSUING_CANCELLATION_ERROR);
  return invoice.id;
}

export async function cancelInvoiceInTransaction(tx: Prisma.TransactionClient, invoiceId: string, action = 'invoice.void') {
  const invoice = await tx.ticketInvoice.findUnique({ where: { id: invoiceId } });
  if (!invoice || invoice.status !== 'OUTSTANDING') return;
  await tx.registration.updateMany({ where: { ticketOrderId: invoice.ticketOrderId, status: 'PENDING' }, data: { status: 'CANCELLED', inventoryExpiresAt: null } });
  await tx.groupOrder.updateMany({ where: { ticketOrderId: invoice.ticketOrderId, paymentStatus: 'PENDING' }, data: { status: 'CANCELLED', paymentStatus: 'CANCELLED' } });
  await tx.ticketOrder.updateMany({ where: { id: invoice.ticketOrderId, paymentStatus: 'PENDING' }, data: { paymentStatus: 'CANCELLED' } });
  await tx.ticketInvoice.update({ where: { id: invoice.id }, data: { status: 'VOID', voidedAt: new Date() } });
  await tx.auditLog.create({ data: { actorType: 'SYSTEM', actorId: 'stripe', action, entityType: 'TicketInvoice', entityId: invoice.id, diff: { status: 'VOID' } } });
}

export async function assertInvoiceCancellationReady(tx: Prisma.TransactionClient, ticketOrderId: string, voidedId: string | null) {
  const order = await tx.ticketOrder.findUnique({ where: { id: ticketOrderId }, include: { invoice: true } });
  if (!order?.stripeInvoiceId) return;
  if (order.paymentStatus === 'PAID') throw new StripeInvoiceCancellationError(PAID_CANCELLATION_ERROR);
  if (!voidedId || order.stripeInvoiceId !== voidedId) throw new StripeInvoiceCancellationError(ISSUING_CANCELLATION_ERROR);
  if (order.invoice) await cancelInvoiceInTransaction(tx, order.invoice.id);
}

const log = createLogger('ticket-invoice');
function rejectEvidence(reason: string) {
  log.warn('Ticket invoice evidence rejected', { reason });
}

export async function handleTicketInvoiceEvent(event: { id?: string; type: Stripe.Event.Type; data: { object: { id: string; metadata?: Record<string, string> } } }) {
  const delivered = event.data.object;
  const local = await prisma.ticketInvoice.findFirst({
    where: { ticketOrder: { stripeInvoiceId: delivered.id } }, include: { ticketOrder: true },
  });
  if (!local) return rejectEvidence('unbound_invoice');
  const invoice = await stripe.invoices.retrieve(delivered.id, { expand: ['payments'] });
  if (invoice.id !== delivered.id) return rejectEvidence('provider_identity');
  for (const metadata of [delivered.metadata, invoice.metadata]) {
    if (metadata && ((metadata.ticketInvoiceId !== undefined && metadata.ticketInvoiceId !== local.id) ||
      (metadata.ticketOrderId !== undefined && metadata.ticketOrderId !== local.ticketOrderId) ||
      (metadata.eventId !== undefined && metadata.eventId !== local.ticketOrder.eventId))) return rejectEvidence('metadata_mismatch');
  }
  if (invoice.status !== 'paid') {
    if (event.type === 'invoice.paid') return rejectEvidence('invoice_not_paid');
    if (invoice.status === 'void') await runInventoryTransaction(async tx => {
      const order = await tx.ticketOrder.findUnique({ where: { id: local.ticketOrderId } });
      if (order?.stripeInvoiceId === invoice.id && order.paymentStatus !== 'PAID') await cancelInvoiceInTransaction(tx, local.id);
    });
    return;
  }
  const enabled = invoiceDueDateHoldsEnabled();
  const settledIds = enabled && local.status === 'PAID' ? await prisma.registration.findMany({
    where: { ticketOrderId: local.ticketOrderId, stripePaymentId: { not: null } }, select: { stripePaymentId: true },
  }) : [];
  let paymentId: string | null = null;
  const reviewDrift = async (reason: string) => {
    if (enabled) for (const id of new Set(settledIds.length ? settledIds.map(row => row.stripePaymentId) : [paymentId])) {
      if (id) await captureReview(prisma, id, 'capture_drift');
    }
    return rejectEvidence(reason);
  };
  if (invoice.currency !== local.currency || invoice.amount_paid !== local.amountCents ||
    invoice.amount_paid !== invoice.amount_due) return reviewDrift('invoice_amount_or_currency');
  const payments = invoice.payments;
  if (!payments || payments.has_more !== false || payments.data.length !== 1) return rejectEvidence('payment_count');
  const payment = payments.data[0];
  if (payment.status !== 'paid' || payment.amount_paid !== local.amountCents || payment.currency !== local.currency ||
    payment.payment.type !== 'payment_intent' || !payment.payment.payment_intent) return rejectEvidence('payment_evidence');
  paymentId = stripeObjectId(payment.payment.payment_intent);
  if (!paymentId) return rejectEvidence('payment_evidence');
  if (settledIds.some(row => row.stripePaymentId !== paymentId)) return reviewDrift('payment_identity');
  const intent = await stripe.paymentIntents.retrieve(paymentId);
  if (intent.id !== paymentId || intent.status !== 'succeeded' || intent.amount !== local.amountCents ||
    intent.amount_received !== local.amountCents || intent.currency !== local.currency) return reviewDrift('intent_evidence');
  const chargeId = stripeObjectId(intent.latest_charge);
  const capturedAt = invoice.status_transitions?.paid_at;
  if (enabled && local.status !== 'PAID' && (!chargeId || !Number.isSafeInteger(capturedAt) || !capturedAt || capturedAt <= 0 || capturedAt * 1000 > Date.now() + 60_000)) return reviewDrift('capture_evidence');
  const result = await runInventoryTransactionWithClient(prisma, async tx => {
    if (enabled) await lockCapturePayment(tx, intent.id);
    const current = await tx.ticketInvoice.findUnique({ where: { id: local.id }, include: { ticketOrder: { include: { registrations: true } } } });
    if (!current || current.ticketOrder.stripeInvoiceId !== invoice.id || current.amountCents !== invoice.amount_paid ||
      current.currency !== invoice.currency) { rejectEvidence('local_evidence_changed'); return null; }
    if (current.ticketOrder.registrations.some(row => row.stripePaymentId && row.stripePaymentId !== intent.id)) {
      rejectEvidence('payment_identity'); return null;
    }
    const prior = enabled ? await readCapture(tx, intent.id) : null;
    if (prior && prior.kind !== 'absent' && (prior.kind !== 'valid' || prior.data.orderId !== current.ticketOrderId || prior.data.chargeId !== chargeId)) {
      await captureReviewInTransaction(tx, intent.id, 'capture_drift'); return null;
    }
    const settled = await markInvoicePaidInTransaction(tx, current.id, current.ticketOrder.eventId, intent.id);
    if (enabled && !settled.alreadyPaid && !('rejected' in settled) && !('error' in settled)) {
      await recordCapture(tx, { invoiceId: invoice.id, ticketInvoiceId: current.id, orderId: current.ticketOrderId,
        eventId: current.ticketOrder.eventId, paymentId: intent.id, chargeId: chargeId!, amountCents: invoice.amount_paid,
        currency: invoice.currency, capturedAt: capturedAt! });
    } else if (prior?.kind === 'valid') await captureReviewInTransaction(tx, intent.id, null, true);
    return settled;
  });
  if (!result) return;
  let invalidate = !result.alreadyPaid;
  try {
    // Ownership must commit before rechecking refunds: earlier webhooks may already be consumed.
    if (enabled && !('rejected' in result) && !('error' in result) && chargeId) {
      const refund = await handleInvoiceCaptureRefund({ id: event.id ?? '', type: 'charge.refunded', data: { object: { id: chargeId, payment_intent: intent.id } } });
      invalidate ||= Boolean(refund?.transitions.length);
    }
  } finally {
    if (invalidate) invalidatePublicTicketRemainingCounts();
  }
  if ('rejected' in result && result.rejected) {
    const order = result.rejected.ticketOrder;
    const subject = order.groupOrder ? { kind: 'GROUP_ORDER' as const, id: order.groupOrder.id } : { kind: 'REGISTRATION' as const, id: order.registrations[0].id };
    const refundStatus = await refundCapturedPayment({ id: invoice.id, payment_intent: intent.id, amount_total: invoice.amount_paid } as Stripe.Checkout.Session,
      `ticket-invoice-${invoice.id}`, { ...subject, eventId: order.eventId, reason: 'invoice_seats_not_pending' });
    await prisma.auditLog.upsert({ where: { id: `stripe-invoice-rejected:${invoice.id}` }, update: refundStatus === 'succeeded' ? { diff: { refundStatus } } : {}, create: {
      id: `stripe-invoice-rejected:${invoice.id}`, actorType: 'SYSTEM', actorId: 'stripe', action: 'invoice.payment_rejected', entityType: 'TicketInvoice', entityId: result.rejected.id,
      diff: { refundStatus },
    } });
  } else if ('error' in result) throw new Error(result.error);
}
