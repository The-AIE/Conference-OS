/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Apply Stripe hosted-invoice events to ticket orders. Every delivery retrieves the current
 * invoice and acts on its status rather than the event type, so duplicate and out-of-order
 * deliveries converge: a paid invoice settles once, and a stale void or uncollectible event
 * cannot undo a payment. The organizer's Mark paid action reconciles a Stripe-linked invoice
 * through the same entry point.
 */

import { prisma } from '@/lib/db';
import { stripe } from '@/lib/stripe';
import { createLogger } from '@/lib/logger';
import { runInventoryTransaction } from '@/app/(public)/events/[eventSlug]/register/inventory';
import { invalidatePublicTicketRemainingCounts } from '@/lib/public-ticket-remaining-cache';
import {
  notifySlackRegistrationConfirmed,
  retryFailedSlackRegistrationConfirmation,
} from '@/lib/integrations/slack-notifications';
import {
  notifyDiscordRegistrationConfirmed,
  retryFailedDiscordRegistrationConfirmation,
} from '@/lib/integrations/discord-notifications';
import { ACTIVITY_EVENT_NAMES, capturedPaymentRejectedSummary } from '@/lib/activity-write';
import { recordActivity } from '@/lib/activity-write-server';
import { refundCapturedPayment, rejectedRefundScope } from '@/lib/payments/rejected-payment-refund';
import { handlePaymentLifecycleEvent } from '@/lib/registration-payment-state';
import {
  releaseStripeInvoiceHoldInTransaction,
  settleTicketInvoiceInTransaction,
  stripeInvoicePayment,
  voidTicketInvoiceInTransaction,
  type TicketInvoicePayment,
  type TicketInvoiceRejection,
  type TicketInvoiceSettlement,
} from '@/lib/payments/stripe-invoice-settlement';

const log = createLogger('stripe-webhook');

type StripeEventLike = { id: string; type: string; data: { object: unknown } };

/** `sourceId` is the Stripe event id, or a synthetic id when an organizer triggers reconciliation. */
type ReconcileSource = { id: string; type: string };

export type StripeInvoiceReconciliation = {
  ok: boolean;
  /** The canonical Stripe status, or null when the invoice is not linked to a ticket order. */
  stripeStatus: string | null;
  settlement?: TicketInvoiceSettlement;
  /** Money moved in Stripe but the order was left for manual reconciliation. */
  needsReview?: true;
};

function eventObjectId(object: unknown): string | null {
  if (!object || typeof object !== 'object' || !('id' in object)) return null;
  return typeof object.id === 'string' ? object.id : null;
}

async function refundRejectedInvoicePayment(
  event: ReconcileSource,
  payment: TicketInvoicePayment,
  rejection: TicketInvoiceRejection
): Promise<{ ok: boolean }> {
  const { subject, reason } = rejection;
  const subjectLabel = subject.kind === 'GROUP_ORDER' ? 'group order' : 'registration';
  const fields = {
    reason,
    eventId: subject.eventId,
    stripeInvoiceId: payment.stripeInvoiceId,
    stripePaymentId: payment.paymentIntentId,
    stripeEventId: event.id,
    ...(subject.kind === 'GROUP_ORDER' ? { groupOrderId: subject.id } : { registrationId: subject.id }),
  };
  if (!payment.paymentIntentId) {
    // Paid outside Stripe (for example marked paid out of band); nothing here can refund it.
    log.error('Paid Stripe invoice could not be fulfilled and has no Stripe payment to refund — manual reconciliation required', undefined, {
      code: 'ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED',
      ...fields,
    });
    const activity = await recordActivity({
      eventId: subject.eventId,
      name: ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected,
      summary: capturedPaymentRejectedSummary(subjectLabel, 'failed'),
      subject: { kind: subject.kind === 'GROUP_ORDER' ? 'group_order' : 'registration', id: subject.id },
      actorType: 'SYSTEM',
      idempotencyKey: `${ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected}:invoice:${payment.stripeInvoiceId}`,
      fields: { ...fields, code: 'ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED', refundStatus: 'failed' },
    });
    return { ok: activity.ok };
  }
  const rowScope = `${subject.kind === 'GROUP_ORDER' ? 'group-order' : 'registration'}-${subject.id}`;
  const refundStatus = await refundCapturedPayment(
    { id: payment.stripeInvoiceId, payment_intent: payment.paymentIntentId, amount_total: payment.amountPaidCents },
    rejectedRefundScope(rowScope, false, payment.paymentIntentId),
    { kind: subject.kind, reason, id: subject.id, eventId: subject.eventId }
  );
  const logFields = {
    ...fields,
    refundStatus,
    code: refundStatus === 'failed' ? 'ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED' : 'ERR_PAY_LOG_CAPTURED_PAYMENT_REJECTED',
  };
  if (refundStatus === 'failed') {
    log.error(`Paid Stripe invoice not fulfilled: ${subjectLabel} CANCELLED and REFUND FAILED — manual reconciliation required`, undefined, logFields);
  } else {
    log.warn(`Paid Stripe invoice not fulfilled: ${subjectLabel} is CANCELLED`, logFields);
  }
  return { ok: true };
}

type LocalInvoice = { ticketOrderId: string; invoiceId: string; status: string; amountCents: number; currency: string };

async function releaseReversedHold(local: LocalInvoice): Promise<void> {
  const released = await runInventoryTransaction((tx) => releaseStripeInvoiceHoldInTransaction(tx, { ticketOrderId: local.ticketOrderId }));
  if (released > 0) invalidatePublicTicketRemainingCounts();
}

type PaymentReversal = { chargeId: string; refundedCents: number; disputed: boolean };

async function paymentReversal(paymentIntentId: string): Promise<PaymentReversal | null> {
  const intent = await stripe.paymentIntents.retrieve(paymentIntentId, { expand: ['latest_charge'] });
  const charge = intent.latest_charge;
  if (!charge || typeof charge === 'string') return null;
  if (charge.amount_refunded > 0 || charge.disputed) {
    return { chargeId: charge.id, refundedCents: charge.amount_refunded, disputed: charge.disputed };
  }
  return null;
}

const CLOSED_DISPUTE_STATUSES = new Set(['won', 'lost', 'warning_closed']);

/**
 * Refund and dispute events that arrive before settlement links the PaymentIntent find no ticket
 * and are acknowledged. Re-read the charge after every settlement and replay any reversal through
 * the lifecycle handler, which dedupes on the synthetic event id.
 */
async function applyReversalAfterSettlement(event: ReconcileSource, payment: TicketInvoicePayment): Promise<boolean> {
  if (!payment.paymentIntentId) return false;
  const reversal = await paymentReversal(payment.paymentIntentId);
  if (!reversal) return false;
  const lifecycleEvents: StripeEventLike[] = [];
  if (reversal.refundedCents > 0) {
    lifecycleEvents.push({
      id: `invoice-settlement:${reversal.chargeId}:refunded:${reversal.refundedCents}`,
      type: 'charge.refunded',
      data: { object: { id: reversal.chargeId } },
    });
  }
  if (reversal.disputed) {
    const dispute = (await stripe.disputes.list({ charge: reversal.chargeId, limit: 1 })).data[0];
    if (dispute) {
      const closed = CLOSED_DISPUTE_STATUSES.has(dispute.status);
      lifecycleEvents.push({
        id: `invoice-settlement:${dispute.id}:${closed ? 'closed' : 'created'}`,
        type: closed ? 'charge.dispute.closed' : 'charge.dispute.created',
        data: { object: { id: dispute.id } },
      });
    }
  }
  log.warn('Stripe invoice payment was reversed around settlement; applying the reversal to its tickets', {
    stripeEventId: event.id,
    stripeInvoiceId: payment.stripeInvoiceId,
    stripePaymentId: payment.paymentIntentId,
    ...reversal,
  });
  for (const lifecycleEvent of lifecycleEvents) {
    const applied = await handlePaymentLifecycleEvent({ event: lifecycleEvent });
    if (applied.transitions.length > 0) invalidatePublicTicketRemainingCounts();
  }
  return true;
}

async function settlePaidInvoice(
  event: ReconcileSource,
  payment: TicketInvoicePayment,
  local: LocalInvoice
): Promise<Omit<StripeInvoiceReconciliation, 'stripeStatus'>> {
  const reviewFields = {
    stripeEventId: event.id,
    stripeInvoiceId: payment.stripeInvoiceId,
    ticketInvoiceId: local.invoiceId,
  };
  if (local.status === 'OUTSTANDING' && payment.paidPaymentCount > 1) {
    log.error('Stripe invoice was paid by several payments; left outstanding for manual reconciliation', undefined, {
      code: 'ERR_PAY_INVOICE_MULTIPLE_PAYMENTS',
      ...reviewFields,
      paidPaymentCount: payment.paidPaymentCount,
    });
    return { ok: true, needsReview: true };
  }
  if (payment.currency !== local.currency || payment.amountPaidCents !== local.amountCents) {
    log.error('Stripe invoice payment does not match the ticket invoice; left outstanding for organizer review', undefined, {
      code: 'ERR_PAY_INVOICE_AMOUNT_MISMATCH',
      stripeEventId: event.id,
      stripeInvoiceId: payment.stripeInvoiceId,
      ticketInvoiceId: local.invoiceId,
      amountPaidCents: payment.amountPaidCents,
      amountDueCents: local.amountCents,
      currency: payment.currency,
      expectedCurrency: local.currency,
    });
    return { ok: true, needsReview: true };
  }
  if (local.status === 'OUTSTANDING' && payment.paymentIntentId) {
    const reversal = await paymentReversal(payment.paymentIntentId);
    if (reversal) {
      await releaseReversedHold(local);
      log.error('Stripe invoice payment was refunded or disputed before settlement; tickets not confirmed', undefined, {
        code: 'ERR_PAY_INVOICE_REVERSED_BEFORE_SETTLEMENT',
        ...reviewFields,
        stripePaymentId: payment.paymentIntentId,
        ...reversal,
      });
      return { ok: true, needsReview: true };
    }
  }
  const result = await runInventoryTransaction((tx) =>
    settleTicketInvoiceInTransaction(tx, { invoiceId: local.invoiceId, now: new Date(), payment })
  );
  const notification = { eventId: result.eventId, sourceKey: `ticket-order:${result.ticketOrderId}`, registrationCount: result.registrationCount };
  if ('error' in result) {
    invalidatePublicTicketRemainingCounts();
    const refunded = result.rejection ? await refundRejectedInvoicePayment(event, payment, result.rejection) : { ok: true };
    return { ...refunded, settlement: result };
  }
  if (result.alreadyPaid) {
    await applyReversalAfterSettlement(event, payment);
    if (result.registrationCount > 0) {
      await retryFailedSlackRegistrationConfirmation(notification);
      await retryFailedDiscordRegistrationConfirmation(notification);
    }
    return { ok: true, settlement: result };
  }
  invalidatePublicTicketRemainingCounts();
  log.info('Ticket invoice settled by Stripe payment', {
    stripeEventId: event.id,
    stripeInvoiceId: payment.stripeInvoiceId,
    ticketOrderId: result.ticketOrderId,
  });
  if (await applyReversalAfterSettlement(event, payment)) return { ok: true, settlement: result, needsReview: true };
  if (result.registrationCount > 0) {
    await notifySlackRegistrationConfirmed(notification);
    await notifyDiscordRegistrationConfirmed(notification);
  }
  return { ok: true, settlement: result };
}

export async function handleStripeInvoiceEvent(event: StripeEventLike): Promise<{ ok: boolean }> {
  const objectId = eventObjectId(event.data.object);
  if (!objectId) {
    log.warn('Invoice event missing object id', { stripeEventId: event.id, eventType: event.type });
    return { ok: true };
  }
  const { ok } = await reconcileStripeInvoice(objectId, event);
  return { ok };
}

/** Bring a ticket order in line with the current state of its Stripe invoice. */
export async function reconcileStripeInvoice(
  stripeInvoiceId: string,
  event: ReconcileSource
): Promise<StripeInvoiceReconciliation> {
  const invoice = await stripe.invoices.retrieve(stripeInvoiceId, { expand: ['payments'] });
  const order = await prisma.ticketOrder.findFirst({
    where: { stripeInvoiceId: invoice.id },
    select: { id: true, invoice: { select: { id: true, status: true, amountCents: true, currency: true } } },
  });
  if (!order?.invoice) {
    log.warn('Ignoring Stripe invoice that is not linked to a ticket order', {
      stripeEventId: event.id,
      eventType: event.type,
      stripeInvoiceId: invoice.id,
    });
    return { ok: true, stripeStatus: null };
  }
  const metadataInvoiceId = invoice.metadata?.ticketInvoiceId;
  if (metadataInvoiceId && metadataInvoiceId !== order.invoice.id) {
    log.error('Stripe invoice metadata names a different ticket invoice; not applying', undefined, {
      code: 'ERR_PAY_INVOICE_MISMATCH',
      stripeEventId: event.id,
      stripeInvoiceId: invoice.id,
      ticketInvoiceId: order.invoice.id,
      metadataInvoiceId,
    });
    return { ok: true, stripeStatus: null };
  }

  const stripeStatus = invoice.status ?? 'unknown';
  if (invoice.status === 'paid') {
    const settled = await settlePaidInvoice(event, stripeInvoicePayment(invoice), {
      ticketOrderId: order.id,
      invoiceId: order.invoice.id,
      status: order.invoice.status,
      amountCents: order.invoice.amountCents,
      currency: order.invoice.currency,
    });
    return { ...settled, stripeStatus };
  }
  if (invoice.status === 'void' || invoice.status === 'uncollectible') {
    const released = await runInventoryTransaction((tx) => invoice.status === 'void'
      ? voidTicketInvoiceInTransaction(tx, { ticketOrderId: order.id, now: new Date() })
      : releaseStripeInvoiceHoldInTransaction(tx, { ticketOrderId: order.id }));
    if (released > 0) invalidatePublicTicketRemainingCounts();
    log.info('Stripe invoice no longer collectible; ticket hold released', {
      stripeEventId: event.id,
      stripeInvoiceId: invoice.id,
      invoiceStatus: invoice.status,
      released,
    });
    return { ok: true, stripeStatus };
  }
  log.info('Stripe invoice event needs no ticket change', {
    stripeEventId: event.id,
    eventType: event.type,
    stripeInvoiceId: invoice.id,
    invoiceStatus: invoice.status,
  });
  return { ok: true, stripeStatus };
}
