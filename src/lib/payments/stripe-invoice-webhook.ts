/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Apply Stripe hosted-invoice events to ticket orders. Every delivery retrieves the current
 * invoice and acts on its status rather than the event type, so duplicate and out-of-order
 * deliveries converge: a paid invoice settles once, and a stale void or uncollectible event
 * cannot undo a payment.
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
import {
  releaseStripeInvoiceHoldInTransaction,
  settleTicketInvoiceInTransaction,
  stripeInvoicePayment,
  voidTicketInvoiceInTransaction,
  type TicketInvoicePayment,
  type TicketInvoiceRejection,
} from '@/lib/payments/stripe-invoice-settlement';

const log = createLogger('stripe-webhook');

type StripeEventLike = { id: string; type: string; data: { object: unknown } };

function eventObjectId(object: unknown): string | null {
  if (!object || typeof object !== 'object' || !('id' in object)) return null;
  return typeof object.id === 'string' ? object.id : null;
}

async function refundRejectedInvoicePayment(
  event: StripeEventLike,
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

async function settlePaidInvoice(
  event: StripeEventLike,
  payment: TicketInvoicePayment,
  local: { invoiceId: string; amountCents: number; currency: string }
): Promise<{ ok: boolean }> {
  if (payment.currency !== local.currency || payment.amountPaidCents < local.amountCents) {
    log.error('Stripe invoice payment does not cover the ticket invoice; left outstanding for organizer review', undefined, {
      code: 'ERR_PAY_INVOICE_AMOUNT_MISMATCH',
      stripeEventId: event.id,
      stripeInvoiceId: payment.stripeInvoiceId,
      ticketInvoiceId: local.invoiceId,
      amountPaidCents: payment.amountPaidCents,
      amountDueCents: local.amountCents,
      currency: payment.currency,
      expectedCurrency: local.currency,
    });
    return { ok: true };
  }
  const result = await runInventoryTransaction((tx) =>
    settleTicketInvoiceInTransaction(tx, { invoiceId: local.invoiceId, now: new Date(), payment })
  );
  const notification = { eventId: result.eventId, sourceKey: `ticket-order:${result.ticketOrderId}`, registrationCount: result.registrationCount };
  if ('error' in result) {
    invalidatePublicTicketRemainingCounts();
    return result.rejection ? refundRejectedInvoicePayment(event, payment, result.rejection) : { ok: true };
  }
  if (result.alreadyPaid) {
    if (result.registrationCount > 0) {
      await retryFailedSlackRegistrationConfirmation(notification);
      await retryFailedDiscordRegistrationConfirmation(notification);
    }
    return { ok: true };
  }
  invalidatePublicTicketRemainingCounts();
  log.info('Ticket invoice settled by Stripe payment', {
    stripeEventId: event.id,
    stripeInvoiceId: payment.stripeInvoiceId,
    ticketOrderId: result.ticketOrderId,
  });
  if (result.registrationCount > 0) {
    await notifySlackRegistrationConfirmed(notification);
    await notifyDiscordRegistrationConfirmed(notification);
  }
  return { ok: true };
}

export async function handleStripeInvoiceEvent(event: StripeEventLike): Promise<{ ok: boolean }> {
  const objectId = eventObjectId(event.data.object);
  if (!objectId) {
    log.warn('Invoice event missing object id', { stripeEventId: event.id, eventType: event.type });
    return { ok: true };
  }
  const invoice = await stripe.invoices.retrieve(objectId, { expand: ['payments'] });
  const order = await prisma.ticketOrder.findFirst({
    where: { stripeInvoiceId: invoice.id },
    select: { id: true, invoice: { select: { id: true, amountCents: true, currency: true } } },
  });
  if (!order?.invoice) {
    log.warn('Ignoring Stripe invoice that is not linked to a ticket order', {
      stripeEventId: event.id,
      eventType: event.type,
      stripeInvoiceId: invoice.id,
    });
    return { ok: true };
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
    return { ok: true };
  }

  if (invoice.status === 'paid') {
    return settlePaidInvoice(event, stripeInvoicePayment(invoice), {
      invoiceId: order.invoice.id,
      amountCents: order.invoice.amountCents,
      currency: order.invoice.currency,
    });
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
    return { ok: true };
  }
  log.info('Stripe invoice event needs no ticket change', {
    stripeEventId: event.id,
    eventType: event.type,
    stripeInvoiceId: invoice.id,
    invoiceStatus: invoice.status,
  });
  return { ok: true };
}
