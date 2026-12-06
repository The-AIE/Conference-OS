/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import 'server-only';
import { prisma } from '@/lib/db';
import { assertDiscountUsable, DiscountNotUsableError } from '@/lib/discount-usage';
import { effectiveInventoryExpiresAt, hasActiveInventoryReservation, occupyingInventoryWhere, runInventoryTransaction, TicketInventoryError } from '@/app/(public)/events/[eventSlug]/register/inventory';
import { notifySlackRegistrationConfirmed, retryFailedSlackRegistrationConfirmation } from '@/lib/integrations/slack-notifications';
import { notifyDiscordRegistrationConfirmed, retryFailedDiscordRegistrationConfirmation } from '@/lib/integrations/discord-notifications';
import { invalidatePublicTicketRemainingCounts } from '@/lib/public-ticket-remaining-cache';
import { revalidatePath } from 'next/cache';
import { stripe } from '@/lib/stripe';
import type Stripe from 'stripe';
import { refundCapturedPayment } from './rejected-payment-refund';

// The organizer action and signed webhook share one serializable capacity decision.
type InvoiceOperation = { actorId?: string; stripeInvoiceId?: string; paymentIntentId?: string; dueAt?: Date; terminal?: boolean; stripeEventId?: string };
export async function settleTicketInvoice(invoiceId: string, eventId: string, operation: InvoiceOperation = {}) {
  try {
    const result = await runInventoryTransaction(async (tx) => {
      const invoice = await tx.ticketInvoice.findFirst({
        where: { id: invoiceId, ticketOrder: { eventId, ...(operation.stripeInvoiceId && !operation.dueAt ? { stripeInvoiceId: operation.stripeInvoiceId } : {}) } },
        include: {
          ticketOrder: {
            include: {
              groupOrder: true,
              event: { select: { slug: true, totalCapacity: true } },
              registrations: { include: { ticketType: true, groupSeat: { select: { revokedAt: true } } } },
            },
          },
        },
      });
      if (!invoice) throw new Error('Invoice not found');
      const registrations = invoice.ticketOrder.registrations, orderIds = registrations.map(row => row.id);
      if (!registrations.length) throw new Error('Invoice has no registrations');
      const cancel = async () => {
        const released = await tx.registration.updateMany({ where: { ticketOrderId: invoice.ticketOrderId, status: { in: ['PENDING', 'CANCELLED'] } }, data: { status: 'CANCELLED', inventoryExpiresAt: null } });
        await tx.ticketInvoice.update({ where: { id: invoice.id }, data: { status: 'VOID', voidedAt: new Date() } });
        await tx.ticketOrder.update({ where: { id: invoice.ticketOrderId }, data: { paymentStatus: 'CANCELLED' } });
        await tx.groupOrder.updateMany({ where: { ticketOrderId: invoice.ticketOrderId }, data: { status: 'CANCELLED', paymentStatus: 'CANCELLED' } });
        if (invoice.status !== 'VOID') await tx.auditLog.create({ data: { actorType: operation.actorId ? 'HUMAN' : 'SYSTEM', actorId: operation.actorId ?? 'stripe', action: 'invoice.void', entityType: 'TicketInvoice', entityId: invoice.id, diff: { eventId, stripeEventId: operation.stripeEventId ?? null } } });
        return released.count > 0;
      };
      // Commit cancellation before refund I/O; retries reuse the durable payment-scoped refund key.
      const rejected = async () => {
        await cancel();
        return { alreadyPaid: false, error: 'Invoice seats cannot be confirmed', refundAmountCents: invoice.amountCents, refundSubject: {
          kind: invoice.ticketOrder.groupOrder ? 'GROUP_ORDER' as const : 'REGISTRATION' as const,
          id: invoice.ticketOrder.groupOrder?.id ?? registrations[0].id, eventId, reason: 'invoice_unfulfillable',
        } };
      };
      if (invoice.status === 'PAID') {
        if (operation.paymentIntentId) await tx.groupOrder.updateMany({ where: { ticketOrderId: invoice.ticketOrderId, stripePaymentId: null }, data: { stripePaymentId: operation.paymentIntentId } });
        if (operation.paymentIntentId) await tx.registration.updateMany({ where: { ticketOrderId: invoice.ticketOrderId, stripePaymentId: null }, data: { stripePaymentId: operation.paymentIntentId } });
        return {
          slug: invoice.ticketOrder.event.slug,
          eventId,
          ticketOrderId: invoice.ticketOrderId,
          registrationCount: invoice.ticketOrder.registrations.length,
          alreadyPaid: true,
        };
      }
      if (operation.terminal) return { alreadyPaid: true, changed: invoice.status !== 'VOID' && await cancel() };
      if (invoice.status === 'VOID' || invoice.ticketOrder.paymentStatus === 'CANCELLED') {
        if (operation.paymentIntentId) return rejected();
        throw new Error('Voided invoices cannot be paid');
      }
      if (operation.dueAt && registrations.some(row => row.status !== 'PENDING')) throw new Error('Only held invoice seats can be sent');

      const now = new Date();
      try {
        for (const registration of registrations) {
          const explicitlyCancelled = operation.paymentIntentId && registration.status === 'CANCELLED' &&
            await tx.auditLog.findFirst({ where: { entityType: 'Registration', entityId: registration.id, action: 'registration.cancel' } });
          if (registration.groupSeat?.revokedAt || explicitlyCancelled) throw new Error('An invoice seat has been revoked');
          const reservationExpired =
            registration.status === 'CANCELLED' ||
            (registration.status === 'PENDING' && !hasActiveInventoryReservation({ ...registration, ticketOrder: invoice.ticketOrder }, now));
          if (reservationExpired) {
            await assertDiscountUsable(tx, { eventId, discountCodeId: registration.discountCodeId, now, seats: registrations.filter(row => row.discountCodeId === registration.discountCodeId && (row.status === 'CANCELLED' || !hasActiveInventoryReservation({ ...row, ticketOrder: invoice.ticketOrder }, now))).length });
          }
          // Read occupancy even for active holds so expiry races cause serializable retries.
          const [ticketOccupied, eventOccupied] = await Promise.all([
            tx.registration.count({ where: { ...occupyingInventoryWhere({ ticketTypeId: registration.ticketTypeId }, now), id: { notIn: orderIds } } }),
            invoice.ticketOrder.event.totalCapacity == null ? Promise.resolve(0) : tx.registration.count({ where: { ...occupyingInventoryWhere({ eventId }, now), id: { notIn: orderIds } } }),
          ]);
          const ticketSoldOut = ticketOccupied + registrations.filter(row => row.ticketTypeId === registration.ticketTypeId).length > registration.ticketType.quantity;
          if (ticketSoldOut || (invoice.ticketOrder.event.totalCapacity != null && eventOccupied + registrations.length > invoice.ticketOrder.event.totalCapacity)) {
            if (operation.paymentIntentId) return rejected();
            if (operation.dueAt) throw new Error("Invoice inventory is unavailable");
            await tx.registration.updateMany({ where: { ticketOrderId: invoice.ticketOrderId }, data: { status: 'CANCELLED', inventoryExpiresAt: null } });
            await tx.groupOrder.updateMany({ where: { ticketOrderId: invoice.ticketOrderId }, data: { status: 'CANCELLED' } });
            return { alreadyPaid: false, error: ticketSoldOut ? `"${registration.ticketType.name}" is sold out` : 'This event has reached its total capacity' };
          }
        }
      } catch (error) {
        if (operation.paymentIntentId && (error instanceof DiscountNotUsableError || (error instanceof Error && error.message === 'An invoice seat has been revoked'))) return rejected();
        throw error;
      }
      // Every guard passed before any seat is confirmed or its hold extended.
      for (const registration of registrations) {
        await tx.registration.update({
          where: { id: registration.id },
          data: operation.dueAt ? { inventoryExpiresAt: new Date(Math.max(operation.dueAt.getTime(), registration.inventoryExpiresAt?.getTime() ?? 0)) } : { status: 'CONFIRMED', inventoryExpiresAt: null, ...(operation.paymentIntentId ? { stripePaymentId: operation.paymentIntentId } : {}) },
        });
      }
      if (operation.dueAt) {
        await tx.ticketInvoice.update({ where: { id: invoice.id }, data: { dueAt: operation.dueAt } });
        await tx.ticketOrder.update({ where: { id: invoice.ticketOrderId }, data: { dueAt: operation.dueAt, stripeInvoiceId: operation.stripeInvoiceId } });
        return { alreadyPaid: true, changed: true };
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
        data: { paymentStatus: 'PAID', status: 'ACTIVE', paidAt: now, ...(operation.paymentIntentId ? { stripePaymentId: operation.paymentIntentId } : {}) },
      });
      await tx.registration.updateMany({
        where: { ticketOrderId: invoice.ticketOrderId, groupSeat: { isNot: null } },
        data: { status: 'GROUP_RESERVED' },
      });
      await tx.auditLog.create({ data: { actorType: operation.actorId ? 'HUMAN' : 'SYSTEM', actorId: operation.actorId ?? 'stripe', action: 'invoice.paid', entityType: 'TicketInvoice', entityId: invoice.id, diff: { eventId, stripeEventId: operation.stripeEventId ?? null } } });
      return {
        slug: invoice.ticketOrder.event.slug,
        eventId,
        ticketOrderId: invoice.ticketOrderId,
        registrationCount: invoice.ticketOrder.registrations.length,
        alreadyPaid: false,
      };
    });
    if (!result.alreadyPaid || ('changed' in result && result.changed)) invalidatePublicTicketRemainingCounts();
    if ('refundSubject' in result && result.refundSubject && operation.paymentIntentId) await refundCapturedPayment({ invoiceId: operation.stripeInvoiceId!, payment_intent: operation.paymentIntentId, amount_total: result.refundAmountCents }, `invoice-${invoiceId}-${operation.paymentIntentId}`, result.refundSubject);
    if ('error' in result) return { error: result.error };
    if ('changed' in result) return { data: result };
    if (!result.alreadyPaid && result.registrationCount > 0) {
      await notifySlackRegistrationConfirmed({
        eventId: result.eventId,
        sourceKey: `ticket-order:${result.ticketOrderId}`,
        registrationCount: result.registrationCount,
      });
      await notifyDiscordRegistrationConfirmed({
        eventId: result.eventId,
        sourceKey: `ticket-order:${result.ticketOrderId}`,
        registrationCount: result.registrationCount,
      });
    }
    if (result.alreadyPaid && operation.paymentIntentId) {
      await retryFailedSlackRegistrationConfirmation({ eventId, sourceKey: `ticket-order:${result.ticketOrderId}` });
      await retryFailedDiscordRegistrationConfirmation({ eventId, sourceKey: `ticket-order:${result.ticketOrderId}` });
    }
    revalidatePath(`/organizer/events/${result.slug}/tickets`);
    return { data: result };
  } catch (error) {
    if (operation.stripeInvoiceId) throw error;
    if (error instanceof TicketInventoryError || error instanceof DiscountNotUsableError) return { error: error.message };
    return { error: error instanceof Error ? error.message : 'Failed to mark invoice paid' };
  }
}

// Persist provider identity before further network calls, but never grant a draft a longer hold.
export async function recordStripeInvoiceDraft(invoiceId: string, eventId: string, stripeInvoiceId: string) {
  await runInventoryTransaction(async tx => {
    const invoice = await tx.ticketInvoice.findFirst({ where: { id: invoiceId, status: 'OUTSTANDING', ticketOrder: { eventId, paymentStatus: 'PENDING' } }, include: { ticketOrder: { include: { registrations: true } } } });
    if (!invoice || invoice.ticketOrder.registrations.some(row => row.status !== 'PENDING') || (invoice.ticketOrder.stripeInvoiceId && invoice.ticketOrder.stripeInvoiceId !== stripeInvoiceId)) throw new Error('Invoice draft cannot be recorded');
    for (const row of invoice.ticketOrder.registrations) await tx.registration.update({ where: { id: row.id }, data: { inventoryExpiresAt: effectiveInventoryExpiresAt(row) } });
    await tx.ticketOrder.update({ where: { id: invoice.ticketOrderId }, data: { stripeInvoiceId } });
  });
}

export function stripeInvoiceDueAt(value: unknown): Date {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0 || !Number.isFinite(new Date(value * 1000).getTime())) throw new Error('Invalid Stripe invoice due date');
  return new Date(value * 1000);
}

export async function handleStripeInvoiceEvent(event: Stripe.Event) {
  const object = event.data.object as Stripe.Invoice;
  const invoice = await stripe.invoices.retrieve(object.id);
  const { ticketInvoiceId, ticketOrderId, eventId } = invoice.metadata ?? {};
  if (!ticketInvoiceId || !ticketOrderId || !eventId || object.id !== invoice.id) return;
  const local = await prisma.ticketInvoice.findFirst({ where: { id: ticketInvoiceId, ticketOrderId, ticketOrder: { eventId } }, include: { ticketOrder: { select: { stripeInvoiceId: true } } } });
  if (!local) return;
  if (!local.ticketOrder.stripeInvoiceId) throw new Error('Invoice issuance is not recorded yet');
  if (local.ticketOrder.stripeInvoiceId !== invoice.id) return;
  const operation: InvoiceOperation = { stripeInvoiceId: invoice.id, stripeEventId: event.id };
  if (invoice.status === 'paid') {
    const payments = await stripe.invoicePayments.list({ invoice: invoice.id, status: 'paid', limit: 2 });
    const payment = payments.data[0], intent = payment?.payment.payment_intent;
    const paymentId = typeof intent === 'string' ? intent : intent?.id;
    if (payments.has_more || payments.data.length !== 1 || payment.payment.type !== 'payment_intent' || !paymentId || !/^pi_[A-Za-z0-9_]+$/.test(paymentId) || payment.amount_paid !== local.amountCents || invoice.amount_paid !== local.amountCents || invoice.currency !== local.currency) throw new Error('Invoice payment cannot be verified');
    const intentState = await stripe.paymentIntents.retrieve(paymentId);
    if (intentState.id !== paymentId || intentState.status !== 'succeeded' || intentState.amount_received !== local.amountCents || intentState.currency !== local.currency) throw new Error('Invoice capture cannot be verified');
    operation.paymentIntentId = paymentId;
  } else if (invoice.status === 'void' || invoice.status === 'uncollectible') operation.terminal = true;
  else return;
  await settleTicketInvoice(local.id, eventId, operation);
}
