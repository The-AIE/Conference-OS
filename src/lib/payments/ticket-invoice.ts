/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type Stripe from 'stripe';
import { prisma } from '@/lib/db';
import { stripe, getStripe } from '@/lib/stripe';
import { refundCapturedPayment } from './rejected-payment-refund';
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
          registrations: { orderBy: { id: 'asc' }, include: { ticketType: true, groupSeat: { select: { revokedAt: true } } } },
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
  if (!stripePaymentId && (invoice.ticketOrder.paymentMethod === 'STRIPE' || invoice.ticketOrder.stripeInvoiceId)) throw new Error('Stripe determines whether this invoice is paid.');
  if (invoice.status === 'VOID') throw new Error('Voided invoices cannot be paid');

  const now = new Date();
  const registrations = invoice.ticketOrder.registrations, orderIds = registrations.map(row => row.id);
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
  if (stripePaymentId) for (const registration of registrations) {
    await tx.registration.update({
      where: { id: registration.id },
      data: { status: 'CONFIRMED', inventoryExpiresAt: null, ...(stripePaymentId ? { stripePaymentId } : {}) },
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
  if (!order || (order.paymentMethod !== 'STRIPE' && !order.stripeInvoiceId)) return null;
  if (!order.stripeInvoiceId) throw new StripeInvoiceCancellationError(ISSUING_CANCELLATION_ERROR);
  const stripe = getStripe();
  let invoice = await stripe.invoices.retrieve(order.stripeInvoiceId);
  if (invoice.status === 'open') {
    try { invoice = await stripe.invoices.voidInvoice(invoice.id); }
    catch { invoice = await stripe.invoices.retrieve(invoice.id); } // Payment may have won the race.
  }
  if (invoice.status === 'paid') throw new StripeInvoiceCancellationError(PAID_CANCELLATION_ERROR);
  if (invoice.status !== 'void') throw new StripeInvoiceCancellationError(ISSUING_CANCELLATION_ERROR);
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
  if (!order || (order.paymentMethod !== 'STRIPE' && !order.stripeInvoiceId)) return;
  if (order.paymentStatus === 'PAID') throw new StripeInvoiceCancellationError(PAID_CANCELLATION_ERROR);
  if (!voidedId || order.stripeInvoiceId !== voidedId) throw new StripeInvoiceCancellationError(ISSUING_CANCELLATION_ERROR);
  if (order.invoice) await cancelInvoiceInTransaction(tx, order.invoice.id);
}

export async function handleTicketInvoiceEvent(event: Stripe.Event) {
  const delivered = event.data.object as Stripe.Invoice;
  if (!delivered.metadata?.ticketInvoiceId) return;
  if (event.type !== 'invoice.paid') {
    await runInventoryTransaction(tx => cancelInvoiceInTransaction(tx, delivered.metadata!.ticketInvoiceId));
    return;
  }
  const invoice = await stripe.invoices.retrieve(delivered.id, { expand: ['payments'] });
  if (invoice.status !== 'paid' || !invoice.metadata?.ticketInvoiceId) return;
  const payment = invoice.payments?.data.find(row => row.payment.type === 'payment_intent')?.payment.payment_intent;
  if (!payment) throw new Error('Paid Stripe invoice has no PaymentIntent');
  const intent = await stripe.paymentIntents.retrieve(typeof payment === 'string' ? payment : payment.id);
  const result = await runInventoryTransaction(tx => markInvoicePaidInTransaction(tx, invoice.metadata!.ticketInvoiceId, undefined, intent.id));
  if ('rejected' in result && result.rejected) {
    const order = result.rejected.ticketOrder;
    const subject = order.groupOrder ? { kind: 'GROUP_ORDER' as const, id: order.groupOrder.id } : { kind: 'REGISTRATION' as const, id: order.registrations[0].id };
    const refundStatus = await refundCapturedPayment({ id: invoice.id, payment_intent: intent.id, amount_total: invoice.amount_paid } as Stripe.Checkout.Session,
      `ticket-invoice-${invoice.id}`, { ...subject, eventId: order.eventId, reason: 'invoice_seats_not_pending' });
    await prisma.auditLog.upsert({ where: { id: `stripe-invoice-rejected:${invoice.id}` }, update: {}, create: {
      id: `stripe-invoice-rejected:${invoice.id}`, actorType: 'SYSTEM', actorId: 'stripe', action: 'invoice.payment_rejected', entityType: 'TicketInvoice', entityId: result.rejected.id,
      diff: { refundStatus },
    } });
  } else if ('error' in result) throw new Error(result.error);
}
