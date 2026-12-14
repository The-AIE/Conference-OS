/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { INVENTORY_RESERVATION_SELECT } from '@/lib/ticketing/inventory-policy';
import type Stripe from 'stripe';
import { createLogger } from '@/lib/logger';
import { prisma } from '@/lib/db';
import { stripe, getStripe } from '@/lib/stripe';
import { deliveredInvoiceIdentity, validateInvoiceIdentity } from './invoice-identity';
import { validInvoiceCaptureTime, invoiceRefundReason } from './invoice-lifecycle';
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

// Ambiguous evidence is a durable manual-review outcome, never authority to refund.
function reconciliationCaptureIds(invoice: Stripe.Invoice, capture?: string) {
  const captures = capture ? [capture] : invoice.payments?.data.flatMap(row => {
    const value = row.payment?.payment_intent, id = typeof value === 'string' ? value : value?.id;
    return row.status === 'paid' && row.payment?.type === 'payment_intent' && typeof id === 'string' && /^pi_[A-Za-z0-9_]{1,240}$/.test(id) ? [id] : [];
  }) ?? [];
  return [...new Set(captures.length ? captures : ['unknown'])];
}
async function reconcileInvoiceEvidence(invoice: Stripe.Invoice, capture?: string, db: Pick<Prisma.TransactionClient, 'auditLog'> = prisma) {
  for (const paymentId of reconciliationCaptureIds(invoice, capture)) {
    const id = `stripe-invoice-reconciliation:${invoice.id}:${paymentId}`;
    await db.auditLog.upsert({ where: { id }, update: {}, create: {
      id, actorType: 'SYSTEM', actorId: 'stripe', action: 'invoice.payment_reconciliation', entityType: 'StripeInvoice', entityId: invoice.id,
      diff: { reason: 'local_evidence_ambiguous', disposition: 'manual_review' },
    } });
  }
}

/** Resolve the historical invoice-only audit once, including payloads predating refundIdempotencyScope. */
async function invoiceReceipts(invoice: Stripe.Invoice, eventId: string) {
  const ids = reconciliationCaptureIds(invoice), legacyId = `stripe-invoice-rejected:${invoice.id}`;
  const audits = await prisma.auditLog.findMany({ where: { id: { in: [legacyId, ...ids.flatMap(id => [
    `stripe-invoice-reconciliation:${invoice.id}:${id}`, `${legacyId}:${id}`,
  ])] } } });
  const activities = await prisma.domainEvent.findMany({ where: { eventId, name: 'registration.captured_payment_rejected', payload: { path: ['sessionId'], equals: invoice.id } }, select: { payload: true } });
  const owners = activities.flatMap(row => {
    const payload = row.payload as Prisma.JsonObject;
    return typeof payload.stripePaymentId === 'string' && (!payload.refundIdempotencyScope || payload.refundIdempotencyScope === `ticket-invoice-${invoice.id}`) ? [payload.stripePaymentId] : [];
  });
  const rejectedIds = new Map(ids.map(id => [id, audits.some(row => row.id === legacyId) && owners.length === 1 && owners[0] === id ? legacyId : `${legacyId}:${id}`]));
  const reconciled = new Set(ids.filter(id => audits.some(row => row.id === `stripe-invoice-reconciliation:${invoice.id}:${id}` ||
    (row.id === rejectedIds.get(id) && (row.diff as Prisma.JsonObject | null)?.refundStatus === 'succeeded'))));
  return { rejectedIds, reconciled };
}
export async function handleTicketInvoiceEvent(event: { type: Stripe.Event.Type; data: { object: unknown } }, recovery?: { stripePaymentId: string; subjectId: string; subjectKind: string; eventId: string }) {
  const parsed = deliveredInvoiceIdentity(event.data.object);
  if (!parsed.success) return rejectEvidence('malformed_identity');
  const delivered = parsed.data;
  let local = await prisma.ticketInvoice.findFirst({
    where: { ticketOrder: { stripeInvoiceId: delivered.id } }, include: { ticketOrder: true },
  });
  if (!local) {
    // Recover historical issuance across rebinding/flag rollback only with matching metadata.
    const metadata = delivered.metadata;
    if (metadata?.ticketInvoiceId && metadata.ticketOrderId && metadata.eventId) {
      local = await prisma.ticketInvoice.findFirst({ where: {
        id: metadata.ticketInvoiceId, ticketOrderId: metadata.ticketOrderId,
        ticketOrder: { eventId: metadata.eventId },
      }, include: { ticketOrder: true } });
    }
  }
  if (!local) return rejectEvidence('unbound_invoice');
  if (recovery) {
    const owner = await prisma.ticketOrder.findUnique({ where: { id: local.ticketOrderId }, include: { groupOrder: true, registrations: { orderBy: { id: 'asc' }, take: 1 } } });
    if (!owner || owner.eventId !== recovery.eventId || (owner.groupOrder ? recovery.subjectKind !== 'group_order' || owner.groupOrder.id !== recovery.subjectId : recovery.subjectKind !== 'registration' || owner.registrations[0]?.id !== recovery.subjectId)) return rejectEvidence('unbound_invoice');
  }
  const invoice = await stripe.invoices.retrieve(delivered.id, { expand: ['payments'] });
  const unbound = !local.ticketOrder.stripeInvoiceId;
  const identityFailure = validateInvoiceIdentity(delivered, invoice, local);
  if (identityFailure) { rejectEvidence(identityFailure); return; }
  if (invoice.status !== 'paid') {
    if (event.type === 'invoice.paid') return rejectEvidence('invoice_not_paid');
    if (invoice.status !== 'void') {
      if (unbound && invoice.status !== 'uncollectible') return rejectEvidence('unbound_invoice');
      return;
    }
    // Metadata alone never authorizes releasing a local reservation.
    if (local.ticketOrder.stripeInvoiceId !== invoice.id) return rejectEvidence('unbound_invoice');
    const localId = local.id, orderId = local.ticketOrderId;
    await runInventoryTransaction(async tx => {
      const order = await tx.ticketOrder.findUnique({ where: { id: orderId } });
      if (!order || order.paymentStatus === 'PAID' || order.stripeInvoiceId !== invoice.id) return;
      await cancelInvoiceInTransaction(tx, localId);
    });
    return;
  }
  const retryEvidence = (reason: string): never => {
    rejectEvidence(reason);
    throw new Error('Stripe invoice payment evidence requires reconciliation');
  };
  const payments = invoice.payments && { ...invoice.payments, data: invoice.payments.data.filter(payment => !['open', 'canceled'].includes(payment.status)) };
  if (!payments || payments.has_more !== false || typeof invoice.currency !== 'string' || !Number.isSafeInteger(invoice.amount_due) || !Number.isSafeInteger(invoice.amount_paid)) return retryEvidence('payment_count');
  const reconcile = (reason: string) => { rejectEvidence(reason); return reconcileInvoiceEvidence(invoice); };
  if (!payments.data.length) return reconcile('payment_count');
  const { reconciled, rejectedIds } = await invoiceReceipts(invoice, local.ticketOrder.eventId);
  if (reconciliationCaptureIds(invoice).every(id => reconciled.has(id))) return;
  if (local.ticketOrder.currency !== local.currency || local.ticketOrder.amountCents !== local.amountCents || invoice.currency !== local.currency || invoice.amount_due !== local.amountCents ||
    (invoice.amount_paid !== local.amountCents && invoice.amount_paid !== payments.data.reduce((sum, row) => sum + (row.amount_paid ?? 0), 0))) return reconcile('invoice_amount_or_currency');
  const captures: Stripe.PaymentIntent[] = [];
  const capturedAt = new Map<string, number>();
  for (const payment of payments.data) {
    if (payment.status !== 'paid' || !Number.isSafeInteger(payment.amount_paid) || (payment.amount_paid == null || payment.amount_paid <= 0) || payment.currency !== local.currency ||
      (payment.invoice && (typeof payment.invoice === 'string' ? payment.invoice : payment.invoice.id) !== invoice.id) || payment.payment?.type !== 'payment_intent' || !payment.payment.payment_intent) return reconcile('payment_evidence');
    const paymentId = typeof payment.payment.payment_intent === 'string' ? payment.payment.payment_intent : payment.payment.payment_intent.id;
    if (typeof paymentId !== 'string' || !/^pi_[A-Za-z0-9_]{1,240}$/.test(paymentId) || captures.some(capture => capture.id === paymentId)) return reconcile('payment_identity');
    const intent = await Promise.resolve(stripe.paymentIntents.retrieve(paymentId)).catch((error: unknown) => {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'resource_missing') return null;
      throw error;
    });
    if (!intent || intent.id !== paymentId || intent.status !== 'succeeded' || intent.amount !== payment.amount_paid ||
      intent.amount_received !== payment.amount_paid || intent.currency !== local.currency ||
      (payments.data.length === 1 && intent.amount_received !== local.amountCents)) return reconcile('intent_evidence');
    captures.push(intent);
    capturedAt.set(intent.id, payment.status_transitions?.paid_at ?? 0);
  }
  const partial = captures.length > 1 && captures.every(capture => capture.amount_received < local.amountCents);
  if (partial && (reconciled.size > 0 || captures.reduce((sum, capture) => sum + capture.amount_received, 0) !== local.amountCents)) return reconcile('capture_aggregate');
  if (!partial && !captures.some(capture => capture.amount_received === local.amountCents)) return reconcile('capture_aggregate');
  // Apply an exact covering capture first; serializable seat ownership identifies surplus on replay.
  captures.sort((a, b) => Number(b.amount_received === local.amountCents) - Number(a.amount_received === local.amountCents) || a.id.localeCompare(b.id));
  for (const intent of captures) {
    if (reconciled.has(intent.id) || (recovery && recovery.stripePaymentId !== intent.id)) continue;
    const localId = local.id, localEventId = local.ticketOrder.eventId, capturedInvoice = local;
    const result = await runInventoryTransaction(async tx => {
      const current = await tx.ticketInvoice.findUnique({ where: { id: localId }, include: { ticketOrder: { include: { registrations: true, groupOrder: true } } } });
      const outcomeId = `stripe-invoice-reconciliation:${invoice.id}:${intent.id}`;
      if (await tx.auditLog.findUnique({ where: { id: outcomeId } })) return;
      if (!current || current.ticketOrder.eventId !== localEventId || current.currency !== invoice.currency || current.amountCents !== local.amountCents ||
        current.ticketOrder.amountCents !== local.ticketOrder.amountCents || current.ticketOrder.currency !== local.ticketOrder.currency) {
        await reconcileInvoiceEvidence(invoice, intent.id, tx);
        return;
      }
      const reject = async (rejected: typeof capturedInvoice, rejectionReason: string, manual = false) => {
        await tx.auditLog.upsert({ where: { id: rejectedIds.get(intent.id)! }, update: {}, create: {
          id: rejectedIds.get(intent.id)!, actorType: 'SYSTEM', actorId: 'stripe', action: 'invoice.payment_rejected', entityType: 'TicketInvoice', entityId: rejected.id,
          diff: { rejectionReason, ...(manual ? { disposition: 'manual_review' } : {}) },
        } });
        return { rejected, rejectionReason };
      };
      const priorRejection = async (paymentId: string) => {
        const rejection = await tx.auditLog.findUnique({ where: { id: rejectedIds.get(paymentId)! } });
        const activity = await tx.domainEvent.findFirst({ where: { eventId: localEventId, name: 'registration.captured_payment_rejected', AND: [{ payload: { path: ['sessionId'], equals: invoice.id } }, { payload: { path: ['stripePaymentId'], equals: paymentId } }, { payload: { path: ['subjectKind'], equals: current.ticketOrder.groupOrder ? 'group_order' : 'registration' } }, { OR: (current.ticketOrder.groupOrder ? [current.ticketOrder.groupOrder.id] : current.ticketOrder.registrations.map(row => row.id)).map(id => ({ payload: { path: ['subjectId'], equals: id } })) }] } });
        const pending = await tx.pendingRefund.findFirst({ where: { eventId: localEventId, paymentIntentId: paymentId, OR: [{ subjectKind: 'REGISTRATION', subjectId: { in: current.ticketOrder.registrations.map(row => row.id) } }, { subjectKind: 'GROUP_ORDER', subjectId: current.ticketOrder.groupOrder?.id ?? '' }] } });
        return rejection || activity || pending ? invoiceRefundReason.parse((rejection?.diff as Prisma.JsonObject | null)?.rejectionReason ?? (activity?.payload as Prisma.JsonObject | null)?.reason ?? 'invoice_capture_rejected') : null;
      };
      if (partial) for (const capture of captures) if (await priorRejection(capture.id)) { for (const blocked of captures) await reconcileInvoiceEvidence(invoice, blocked.id, tx); return; }
      const prior = await priorRejection(intent.id); if (prior) return reject(current, prior);
      if ((current.ticketOrder.stripeInvoiceId !== invoice.id && !(unbound && current.ticketOrder.stripeInvoiceId === null)) ||
        (!current.ticketOrder.stripeInvoiceId && current.status === 'PAID')) {
        rejectEvidence('local_evidence_changed');
        // Reconcile a lost send-before-bind race using the original subject, without rebinding.
        return reject(capturedInvoice, 'invoice_local_evidence_changed');
      }
      if (current.status === 'PAID' && await tx.auditLog.findFirst({ where: { entityType: 'StripeInvoice', entityId: invoice.id, action: 'invoice.payment_applied' } })) return reject(current, 'invoice_local_evidence_changed');
      if (partial && current.status === 'PAID') { await reconcileInvoiceEvidence(invoice, intent.id, tx); return; }
      if (current.status === 'PAID' && captures.length > 1 && !current.ticketOrder.registrations.some(row => row.stripePaymentId?.startsWith('pi_'))) { await reconcileInvoiceEvidence(invoice, intent.id, tx); return; }
      if (current.ticketOrder.registrations.some(row => row.stripePaymentId?.startsWith('pi_') && row.stripePaymentId !== intent.id)) {
        rejectEvidence('payment_identity');
        return reject(capturedInvoice, 'invoice_local_evidence_changed');
      }
      // Capture time must be authoritative before settlement can release or cancel any seat.
      if (captures.some(capture => !validInvoiceCaptureTime(capturedAt.get(capture.id)!))) {
        if (captures.length > 1) { await reconcileInvoiceEvidence(invoice, intent.id, tx); return; }
        return reject(current, 'invoice_capture_time_missing', true);
      }
      // Settlement reads the pre-bind reservation; binding first would resurrect expired discount holds.
      if (!partial && current.status !== 'VOID' && intent.amount_received !== current.amountCents) { await reconcileInvoiceEvidence(invoice, intent.id, tx); return; }
      if (partial) for (const capture of captures) {
        const id = `stripe-invoice-capture:${capture.id}`;
        const owner = await tx.auditLog.findUnique({ where: { id } });
        if (owner && (owner.entityId !== invoice.id || owner.action !== 'invoice.capture_identity' || owner.entityType !== 'StripeInvoice')) { await reconcileInvoiceEvidence(invoice, intent.id, tx); return; }
      }
      const settled = await markInvoicePaidInTransaction(tx, current.id, current.ticketOrder.eventId, intent.id);
      if (partial && !('rejected' in settled) && !('error' in settled)) {
        // A seat may span captures: keep its amount, but never attribute the entire total to one intent.
        await tx.registration.updateMany({ where: { ticketOrderId: current.ticketOrderId }, data: { stripePaymentId: null } });
        for (const capture of captures) {
          const id = `stripe-invoice-capture:${capture.id}`;
          await tx.auditLog.upsert({ where: { id }, update: {}, create: { id, actorType: 'SYSTEM', actorId: 'stripe', action: 'invoice.capture_identity', entityType: 'StripeInvoice', entityId: invoice.id } });
          await tx.auditLog.create({ data: { id: `stripe-invoice-reconciliation:${invoice.id}:${capture.id}`,
          actorType: 'SYSTEM', actorId: 'stripe', action: 'invoice.payment_applied', entityType: 'StripeInvoice', entityId: invoice.id,
          diff: { amountCents: capture.amount_received, currency: capture.currency } } });
        }
      }
      if (!('rejected' in settled) && !('error' in settled) && !current.ticketOrder.stripeInvoiceId) await tx.ticketOrder.update({ where: { id: current.ticketOrderId }, data: { stripeInvoiceId: invoice.id, paymentMethod: 'STRIPE' } });
      if ('rejected' in settled && settled.rejected) return reject(settled.rejected, 'invoice_seats_not_pending');
      return settled;
    });
    if (!result) continue;
    if ('rejected' in result && result.rejected) {
      // Only rejected captures need a refund subject: fetch one seat or the group identity.
      const order = await prisma.ticketOrder.findUniqueOrThrow({ where: { id: result.rejected.ticketOrderId }, select: {
        eventId: true, groupOrder: { select: { id: true } }, registrations: { orderBy: { id: 'asc' }, take: 1, select: { id: true } },
      } }).catch((error: unknown) => {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'P2025') return null;
        throw error;
      });
      if (!order || order.eventId !== local.ticketOrder.eventId || (!order.groupOrder && !order.registrations.length)) { await reconcileInvoiceEvidence(invoice, intent.id); continue; }
      const subject = order.groupOrder ? { kind: 'GROUP_ORDER' as const, id: order.groupOrder.id } : { kind: 'REGISTRATION' as const, id: order.registrations[0].id };
      const refundScope = `ticket-invoice-${invoice.id}-${intent.id}`;
      const refundStatus = await refundCapturedPayment({ id: invoice.id, payment_intent: intent.id, amount_total: intent.amount_received } as Stripe.Checkout.Session,
        refundScope, { ...subject, eventId: order.eventId, reason: 'rejectionReason' in result ? result.rejectionReason : 'invoice_seats_not_pending' }, { capturedAt: capturedAt.get(intent.id)! });
      const auditId = rejectedIds.get(intent.id)!;
      await prisma.auditLog.upsert({ where: { id: auditId }, update: refundStatus === 'succeeded' ? { diff: { refundStatus } } : {}, create: {
        id: auditId, actorType: 'SYSTEM', actorId: 'stripe', action: 'invoice.payment_rejected', entityType: 'TicketInvoice', entityId: result.rejected.id,
        diff: { refundStatus },
      } });
      // Finalize only the initial decision; a concurrent terminal success has already removed its reason.
      await prisma.auditLog.updateMany({ where: { id: auditId, diff: { path: ['rejectionReason'], string_starts_with: 'invoice_' } }, data: { diff: { refundStatus } } });
    } else if ('error' in result) throw new Error(result.error);
  }
}
