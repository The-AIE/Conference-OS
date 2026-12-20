/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { invoiceLifecycleFailureContext } from '@/lib/payments/dispute-failure';
import { INVENTORY_RESERVATION_SELECT } from '@/lib/ticketing/inventory-policy';
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import type Stripe from 'stripe';
import { handleTicketInvoiceEvent } from '@/lib/payments/ticket-invoice';
import { prisma } from '@/lib/db';
import { stripe } from '@/lib/stripe';
import {
  hasActiveInventoryReservation,
  occupyingInventoryWhere,
  runInventoryTransaction,
} from '@/app/(public)/events/[eventSlug]/register/inventory';
import {
  notifySlackRegistrationConfirmed,
  retryFailedSlackRegistrationConfirmation,
} from '@/lib/integrations/slack-notifications';
import {
  notifyDiscordRegistrationConfirmed,
  retryFailedDiscordRegistrationConfirmation,
} from '@/lib/integrations/discord-notifications';
import { tryAttributeReferralOnRegistration } from '@/lib/referral';
import { errorResponse, errorResponseFromUnknown } from '@/lib/errors';
import { z } from 'zod';
import { isNextControlFlowError, parseValue } from '@/lib/api-validation';
import { createLogger } from '@/lib/logger';
import { onRegistrationConfirmedForWebinarSync } from '@/lib/esp/webinar-registrant-dispatch';
import {
  ACTIVITY_EVENT_NAMES,
  capturedPaymentRejectedSummary,
} from '@/lib/activity-write';
import { recordActivity } from '@/lib/activity-write-server';
import { checkAllInPricingInvariant } from '@/lib/all-in-pricing';
import { sendRegistrationConfirmationEmail } from '@/lib/registration-confirmation-email';
import {
  handlePaymentLifecycleEvent,
  isKnownStripeWebhookEventType,
  isPaymentLifecycleEventType,
} from '@/lib/payments/payment-lifecycle';
import {
  rejectedActivityKey,
  rejectedRefundScope,
  refundCapturedPayment,
} from '@/lib/payments/rejected-payment-refund';
import { assertDiscountUsable, DiscountNotUsableError } from '@/lib/discount-usage';
import { invalidatePublicTicketRemainingCounts } from '@/lib/public-ticket-remaining-cache';

const log = createLogger('stripe-webhook');
const deliveredInvoiceSchema = z.object({ id: z.string().min(1), metadata: z.record(z.string(), z.string()).optional() });

/**
 * Log charged totals above the displayed subtotal plus disclosed Stripe tax without interrupting
 * payment confirmation. Persisting session.amount_subtotal and total_details.amount_tax is deferred
 * until an additive schema change provides a suitable registration field or adjacent storage.
 */
function observeAllInPricingAndTaxSnapshot(
  session: Stripe.Checkout.Session,
  context: { kind: 'registration' | 'group_order'; id: string }
): void {
  try {
    const amountSubtotal =
      typeof session.amount_subtotal === 'number' ? session.amount_subtotal : null;
    const amountTax =
      typeof session.total_details?.amount_tax === 'number'
        ? session.total_details.amount_tax
        : null;

    log.info('Checkout payment tax snapshot', {
      kind: context.kind,
      id: context.id,
      sessionId: session.id,
      amountTotal: session.amount_total ?? null,
      amountSubtotal,
      amountTax,
    });

    // Prefer Stripe's line-item subtotal as the post-discount displayed total
    // the Checkout Session actually charged against (pre-tax). Detects silent
    // non-tax add-ons that inflate amount_total beyond disclosed tax.
    if (amountSubtotal != null) {
      // Checkout Session exposes tax via total_details.amount_tax (typed);
      // total_tax_amounts is an Invoice-shaped fallback only used in unit tests.
      const check = checkAllInPricingInvariant({
        displayedPriceCents: amountSubtotal,
        session: {
          amount_total: session.amount_total,
          total_details: session.total_details
            ? { amount_tax: session.total_details.amount_tax }
            : null,
        },
      });
      if (!check.ok) {
        log.error(
          'All-in pricing invariant FAILED on checkout.session.completed',
          undefined,
          {
            code: 'ERR_PAY_ALLIN',
            kind: context.kind,
            id: context.id,
            sessionId: session.id,
            displayedPriceCents: check.displayedPriceCents,
            amountTotalCents: check.amountTotalCents,
            disclosedTaxCents: check.disclosedTaxCents,
            excessCents: check.excessCents,
          }
        );
      }
    }
  } catch (err) {
    log.error('All-in pricing observe path errored (ignored)', err, {
      code: 'ERR_PAY_ALLIN',
      kind: context.kind,
      id: context.id,
    });
  }
}

function paymentIntentId(session: Stripe.Checkout.Session): string | null {
  if (typeof session.payment_intent === 'string') return session.payment_intent;
  return session.payment_intent?.id ?? null;
}

function paidAmountCents(session: Stripe.Checkout.Session): number {
  const amount = session.amount_total;
  if (!Number.isInteger(amount) || amount == null || amount < 0) {
    throw new Error('Paid Checkout Session has no valid total amount');
  }
  return amount;
}

async function confirmPaidRegistration(session: Stripe.Checkout.Session) {
  const registrationId = session.metadata?.registrationId;
  const eventId = session.metadata?.eventId;
  if (!registrationId || !eventId) {
    throw new Error('Checkout session metadata is incomplete');
  }

  const stripePaymentId = paymentIntentId(session);
  if (!stripePaymentId) {
    throw new Error('Paid Checkout Session has no payment intent');
  }
  const paidAmount = paidAmountCents(session);

  return runInventoryTransaction(async (tx) => {
    const registration = await tx.registration.findUnique({
      where: { id: registrationId },
      select: {
        id: true,
        eventId: true,
        ...INVENTORY_RESERVATION_SELECT,
        stripePaymentId: true,
        paidAmountCents: true,
        stripeCheckoutSessionId: true,
        ticketTypeId: true,
        ticketOrderId: true,
        discountCodeId: true,
        ticketType: { select: { quantity: true } },
        event: { select: { totalCapacity: true, demoMode: true } },
      },
    });

    if (!registration || registration.eventId !== eventId) {
      throw new Error('Checkout Session does not match a registration');
    }
    if (registration.ticketOrderId) {
      if (registration.stripeCheckoutSessionId !== session.id) throw new Error('Registration is linked to a different Checkout Session');
      // Invoice settlement owns these seats; a legacy Checkout capture cannot change them.
      return { registration, newlyConfirmed: false, invoiceOwned: true as const };
    }
    if (registration.status === 'CONFIRMED') {
      if (registration.stripePaymentId !== stripePaymentId) {
        throw new Error('Registration was confirmed by a different payment');
      }
      if (
        registration.paidAmountCents != null &&
        registration.paidAmountCents !== paidAmount
      ) {
        throw new Error('Registration was confirmed with a different amount');
      }
      if (registration.paidAmountCents == null) {
        const updated = await tx.registration.update({
          where: { id: registration.id },
          data: { paidAmountCents: paidAmount },
        });
        return { registration: updated, newlyConfirmed: false };
      }
      return { registration, newlyConfirmed: false };
    }
    // Keep CANCELLED registrations terminal when payment arrives late and report the captured payment
    // for reconciliation without forcing endless webhook retries. Check cancellation regardless of
    // current demoMode because the flag can change after cancellation.
    if (registration.status === 'CANCELLED') {
      // Keep the first stored PaymentIntent and amount. A same-PaymentIntent
      // retry with a different session amount does not write that amount and
      // is not a separate rejection; the CONFIRMED branch is what throws on
      // a different amount. A distinct PaymentIntent loses the conditional
      // claim below and is refunded under its own key.
      let storedPaymentIntentId = registration.stripePaymentId;
      let storedAmountCents = registration.paidAmountCents;
      // Same stored PaymentIntent keeps the legacy key even when the session
      // amount differs. A null identity must win the conditional write below
      // before it may use that key.
      let useLegacyKey = storedPaymentIntentId === stripePaymentId;
      if (storedPaymentIntentId == null) {
        const claimed = await tx.registration.updateMany({
          where: { id: registration.id, stripePaymentId: null },
          data: { stripePaymentId, paidAmountCents: paidAmount },
        });
        if (claimed.count === 1) {
          storedPaymentIntentId = stripePaymentId;
          storedAmountCents = paidAmount;
          useLegacyKey = true;
        } else {
          const fresh = await tx.registration.findUnique({
            where: { id: registration.id },
            select: { stripePaymentId: true, paidAmountCents: true },
          });
          storedPaymentIntentId = fresh?.stripePaymentId ?? null;
          storedAmountCents = fresh?.paidAmountCents ?? null;
          // Lost claim: legacy only if this same PaymentIntent won. A still-null
          // re-read must not spend the legacy key.
          useLegacyKey = storedPaymentIntentId === stripePaymentId;
        }
      }
      const rowScope = `registration-${registration.id}`;
      return {
        registration: {
          ...registration,
          stripePaymentId: storedPaymentIntentId,
          paidAmountCents: storedAmountCents,
        },
        newlyConfirmed: false,
        demoModeRejected: true as const,
        // Report already_cancelled because ordinary cancellations can also receive late payments;
        // attributing every rejection to demo mode would mislead reconciliation.
        rejectReason: 'already_cancelled' as const,
        rejectedPayment: {
          sessionPaymentIntentId: stripePaymentId,
          // Diagnostics describe this session. The row above keeps the first
          // stored amount when a later payment arrives with a different total.
          sessionPaidAmountCents: paidAmount,
          refundScope: rejectedRefundScope(
            rowScope,
            useLegacyKey,
            stripePaymentId
          ),
          activityIdempotencyKey: rejectedActivityKey(
            `${ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected}:${registration.id}`,
            useLegacyKey,
            stripePaymentId
          ),
        },
      };
    }
    // Never confirm a PENDING row on a currently-demo event — this one IS
    // gated on current demoMode, since only a live demo event should refuse
    // to convert a fresh PENDING purchase into a paid confirmation.
    if (
      registration.event.demoMode === true &&
      registration.status === 'PENDING'
    ) {
      const updated = await tx.registration.update({
        where: { id: registration.id },
        data: {
          status: 'CANCELLED',
          stripePaymentId,
          paidAmountCents: paidAmount,
        },
      });
      return {
        registration: updated,
        newlyConfirmed: false,
        demoModeRejected: true as const,
        rejectReason: 'demo_mode' as const,
      };
    }
    if (registration.status !== 'PENDING') {
      throw new Error(
        `Cannot confirm registration in ${registration.status} status`
      );
    }
    if (
      registration.stripeCheckoutSessionId &&
      registration.stripeCheckoutSessionId !== session.id
    ) {
      throw new Error('Registration is linked to a different Checkout Session');
    }

    // Recount even active holds: they can expire while this transaction is in flight.
    // Excluding this row avoids counting its own hold; SERIALIZABLE retries a
    // concurrent purchase before confirmation can consume the same last seat.
    const now = new Date();
    {
      let discountUnavailable = false;
      try {
        if (!hasActiveInventoryReservation(registration, now)) await assertDiscountUsable(tx, { eventId, discountCodeId: registration.discountCodeId, now });
      } catch (error) {
        if (!(error instanceof DiscountNotUsableError)) throw error;
        discountUnavailable = true;
      }
      const [ticketOccupied, eventOccupied] = await Promise.all([
        tx.registration.count({
          where: { ...occupyingInventoryWhere({ ticketTypeId: registration.ticketTypeId }, now), id: { not: registration.id } },
        }),
        registration.event.totalCapacity == null
          ? Promise.resolve(0)
          : tx.registration.count({
              where: { ...occupyingInventoryWhere({ eventId: registration.eventId }, now), id: { not: registration.id } },
            }),
      ]);

      if (
        discountUnavailable || ticketOccupied >= registration.ticketType.quantity ||
        (registration.event.totalCapacity != null &&
          eventOccupied >= registration.event.totalCapacity)
      ) {
        // Commit cancellation and payment details when an expired hold's seat has been resold. Throwing
        // would roll back to PENDING and let a later delivery confirm a payment that was already refunded.
        const updated = await tx.registration.update({
          where: { id: registration.id },
          data: {
            status: 'CANCELLED',
            stripePaymentId,
            paidAmountCents: paidAmount,
          },
        });
        const rowScope = `registration-${registration.id}`;
        return {
          registration: updated,
          newlyConfirmed: false,
          demoModeRejected: true as const,
          rejectReason: discountUnavailable ? 'discount_unavailable' as const : 'inventory_reassigned' as const,
          rejectedPayment: {
            sessionPaymentIntentId: stripePaymentId,
            sessionPaidAmountCents: paidAmount,
            refundScope: rejectedRefundScope(rowScope, true, stripePaymentId),
            activityIdempotencyKey: rejectedActivityKey(
              `${ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected}:${registration.id}`,
              true,
              stripePaymentId
            ),
          },
        };
      }
    }

    const updated = await tx.registration.update({
      where: { id: registration.id },
      data: {
        status: 'CONFIRMED',
        stripePaymentId,
        paidAmountCents: paidAmount,
        stripeCheckoutSessionId: session.id,
        inventoryExpiresAt: null,
      },
    });
    return { registration: updated, newlyConfirmed: true };
  });
}

async function confirmPaidGroupOrder(session: Stripe.Checkout.Session) {
  const groupOrderId = session.metadata?.groupOrderId;
  const eventId = session.metadata?.eventId;
  const stripePaymentId = paymentIntentId(session);
  if (!groupOrderId || !eventId || !stripePaymentId) throw new Error('Group checkout metadata is incomplete');
  return runInventoryTransaction(async (tx) => {
    const order = await tx.groupOrder.findUnique({
      where: { id: groupOrderId },
      include: {
        event: { select: { totalCapacity: true, demoMode: true } },
        seats: {
          select: {
            revokedAt: true,
            registration: {
              select: {
                id: true,
                ...INVENTORY_RESERVATION_SELECT,
                ticketTypeId: true,
                discountCodeId: true,
                ticketType: { select: { name: true, quantity: true } },
              },
            },
          },
        },
      },
    });
    if (!order || order.eventId !== eventId) throw new Error('Checkout Session does not match a group order');
    if (order.ticketOrderId) {
      if (!order.stripeCheckoutSessionId || order.stripeCheckoutSessionId !== session.id || order.stripePaymentId !== stripePaymentId ||
        session.amount_total !== order.amountCents || session.currency !== order.currency) {
        throw new Error('Checkout Session does not match the invoice-owned group payment');
      }
      // Invoice settlement owns the seats. Reconcile this exact legacy capture after commit.
      return { order, newlyConfirmed: false, invoiceOwned: true as const };
    }
    if (order.paymentStatus === 'PAID') {
      if (order.stripePaymentId !== stripePaymentId) throw new Error('Group order was paid by a different payment');
      return { order, newlyConfirmed: false };
    }
    // Keep explicitly CANCELLED group orders terminal and return a captured-payment rejection so the
    // handler refunds the charge. Check independently of current demoMode, which may change between
    // cancellation and webhook delivery. An EXPIRED order with a stored payment
    // also remains terminal: an earlier handler already rejected that capture.
    if (order.status === 'CANCELLED' || (order.status === 'EXPIRED' && order.stripePaymentId != null)) {
      // Cancel any remaining PENDING seats on a terminal order so a rejected payment cannot leave
      // inventory reserved.
      await tx.registration.updateMany({
        where: { groupSeat: { groupOrderId: order.id }, status: 'PENDING' },
        data: { status: 'CANCELLED' },
      });
      // GroupOrder has no paid-amount field. Only the first null PaymentIntent
      // is claimed; a later distinct payment is refunded under its own key.
      let storedPaymentIntentId = order.stripePaymentId;
      let useLegacyKey = storedPaymentIntentId === stripePaymentId;
      if (storedPaymentIntentId == null) {
        const claimed = await tx.groupOrder.updateMany({
          where: { id: order.id, stripePaymentId: null },
          data: { stripePaymentId },
        });
        if (claimed.count === 1) {
          storedPaymentIntentId = stripePaymentId;
          useLegacyKey = true;
        } else {
          const fresh = await tx.groupOrder.findUnique({
            where: { id: order.id },
            select: { stripePaymentId: true },
          });
          storedPaymentIntentId = fresh?.stripePaymentId ?? null;
          useLegacyKey = storedPaymentIntentId === stripePaymentId;
        }
      }
      const rowScope = `group-order-${order.id}`;
      return {
        order: { ...order, stripePaymentId: storedPaymentIntentId },
        newlyConfirmed: false,
        demoModeRejected: true as const,
        rejectReason: 'already_cancelled' as const,
        rejectedPayment: {
          sessionPaymentIntentId: stripePaymentId,
          refundScope: rejectedRefundScope(
            rowScope,
            useLegacyKey,
            stripePaymentId
          ),
          activityIdempotencyKey: rejectedActivityKey(
            `${ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected}:group:${order.id}`,
            useLegacyKey,
            stripePaymentId
          ),
        },
      };
    }
    // Never confirm a PENDING group order on a currently-demo event — mirror of
    // the single-registration demo-mode reject. Cancel the order and its still-
    // PENDING seats, record the captured PaymentIntent, and let the handler
    // refund. Gated on current demoMode (only a live demo event refuses a fresh
    // PENDING purchase).
    if (order.event.demoMode === true && (order.status === 'PENDING' || order.status === 'EXPIRED')) {
      await tx.registration.updateMany({
        where: { groupSeat: { groupOrderId: order.id }, status: 'PENDING' },
        data: { status: 'CANCELLED' },
      });
      const updated = await tx.groupOrder.update({
        where: { id: order.id },
        data: { status: 'CANCELLED', stripePaymentId },
      });
      return {
        order: updated,
        newlyConfirmed: false,
        demoModeRejected: true as const,
        rejectReason: 'demo_mode' as const,
      };
    }
    if ((order.status !== 'PENDING' && order.status !== 'EXPIRED') || (order.stripeCheckoutSessionId && order.stripeCheckoutSessionId !== session.id)) throw new Error('Group order cannot be confirmed');
    const now = new Date();
    const orderIds = order.seats.flatMap(seat => seat.registration ? [seat.registration.id] : []);
    // Seats already moved to GROUP_RESERVED in this transaction. A later seat
    // that is sold out must cancel these too: returning a reject commits, and
    // a throw is what used to roll them back.
    const reservedInThisOrder: string[] = [];
    for (const seat of order.seats) {
      const registration = seat.registration;
      if (!registration) throw new Error('Group seat has no inventory registration');
      if (registration.status !== 'PENDING' && registration.status !== 'CANCELLED') throw new Error('Group seat is no longer awaiting payment');
      { // Always read capacity predicates: an active hold can expire before commit.
        let discountUnavailable = false;
        try {
          if (seat.revokedAt || !hasActiveInventoryReservation(registration, now)) await assertDiscountUsable(tx, { eventId, discountCodeId: registration.discountCodeId, now });
        } catch (error) {
          if (!(error instanceof DiscountNotUsableError)) throw error;
          discountUnavailable = true;
        }
        const [ticketOccupied, eventOccupied] = await Promise.all([
          tx.registration.count({ where: { ...occupyingInventoryWhere({ ticketTypeId: registration.ticketTypeId }, now), id: { notIn: orderIds } } }),
          order.event.totalCapacity == null ? Promise.resolve(0) : tx.registration.count({ where: { ...occupyingInventoryWhere({ eventId }, now), id: { notIn: orderIds } } }),
        ]);
        const ticketSoldOut = ticketOccupied + order.seats.filter(seat => seat.registration?.ticketTypeId === registration.ticketTypeId).length > registration.ticketType.quantity;
        const eventFull =
          order.event.totalCapacity != null &&
          eventOccupied + order.seats.length > order.event.totalCapacity;
        if (seat.revokedAt || discountUnavailable || ticketSoldOut || eventFull) {
          // Cancel every seat, including those reserved earlier in this transaction, and refund the captured
          // group payment. A later delivery must not confirm the rejected order merely because a seat becomes
          // free.
          if (reservedInThisOrder.length > 0) {
            await tx.registration.updateMany({
              where: { id: { in: reservedInThisOrder } },
              data: {
                status: 'CANCELLED',
                stripePaymentId: null,
                stripeCheckoutSessionId: null,
                inventoryExpiresAt: null,
              },
            });
          }
          await tx.registration.updateMany({
            where: { groupSeat: { groupOrderId: order.id }, status: 'PENDING' },
            data: { status: 'CANCELLED' },
          });
          const updated = await tx.groupOrder.update({
            where: { id: order.id },
            data: { status: 'CANCELLED', stripePaymentId },
          });
          const rowScope = `group-order-${order.id}`;
          return {
            order: updated,
            newlyConfirmed: false,
            demoModeRejected: true as const,
            rejectReason: seat.revokedAt ? 'already_cancelled' as const : discountUnavailable ? 'discount_unavailable' as const : 'inventory_reassigned' as const,
            rejectedPayment: {
              sessionPaymentIntentId: stripePaymentId,
              refundScope: rejectedRefundScope(rowScope, true, stripePaymentId),
              activityIdempotencyKey: rejectedActivityKey(
                `${ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected}:group:${order.id}`,
                true,
                stripePaymentId
              ),
            },
          };
        }
      }
      await tx.registration.update({ where: { id: registration.id }, data: { status: 'GROUP_RESERVED', stripePaymentId, stripeCheckoutSessionId: session.id, inventoryExpiresAt: null } });
      reservedInThisOrder.push(registration.id);
    }
    const updated = await tx.groupOrder.update({ where: { id: groupOrderId }, data: { status: 'ACTIVE', paymentStatus: 'PAID', stripePaymentId, stripeCheckoutSessionId: session.id, paidAt: new Date() } });
    return { order: updated, newlyConfirmed: true };
  });
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.text();
    const signature = request.headers.get('stripe-signature');

    if (!signature) {
      return errorResponse('ERR_PAY_006');
    }

    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!webhookSecret) {
      log.error('STRIPE_WEBHOOK_SECRET is not configured', undefined, {
        code: 'ERR_PAY_004',
      });
      return errorResponse('ERR_PAY_004');
    }

    let event: Stripe.Event;
    try {
      event = stripe.webhooks.constructEvent(body, signature, webhookSecret);
    } catch (err) {
      log.error('Webhook signature verification failed', err, {
        code: 'ERR_PAY_003',
      });
      return errorResponse('ERR_PAY_003');
    }

    if (['invoice.paid', 'invoice.voided', 'invoice.marked_uncollectible'].includes(event.type)) {
      const delivered = parseValue(deliveredInvoiceSchema, event.data.object);
      if (delivered instanceof Response) return delivered;
      await handleTicketInvoiceEvent({ type: event.type, data: { object: delivered } });
      return NextResponse.json({ received: true });
    }

    if (isPaymentLifecycleEventType(event.type)) {
      try {
        await handlePaymentLifecycleEvent({
          event,
          onTransitionsCommitted: () => { invalidatePublicTicketRemainingCounts(); },
        });
      } catch (error) {
        log.error('Failed to apply Stripe payment lifecycle event', process.env.STRIPE_INVOICE_DUE_DATE_HOLDS === 'true' ? undefined : error, {
          ...(process.env.STRIPE_INVOICE_DUE_DATE_HOLDS === 'true' ? invoiceLifecycleFailureContext(event.type, error) : { code: 'ERR_API_004' }),
          eventType: event.type,
          ...(process.env.STRIPE_INVOICE_DUE_DATE_HOLDS === 'true' ? {} : { eventId: event.id }),
        });
        return errorResponse('ERR_API_004', { message: 'Failed to apply payment lifecycle event',
        });
      }
      return NextResponse.json({ received: true });
    }

    // Handle checkout.session.completed event
    if (event.type === 'checkout.session.completed') {
      const session = event.data.object as Stripe.Checkout.Session;

      if (session.metadata?.groupOrderId) {
        if (session.payment_status !== 'paid') {
          return errorResponse('ERR_PAY_002');
        }
        const confirmation = await confirmPaidGroupOrder(session);
        if (confirmation.invoiceOwned) {
          await refundCapturedPayment(session,
            rejectedRefundScope(`group-order-${confirmation.order.id}`, false, paymentIntentId(session)!),
            { kind: 'GROUP_ORDER', id: confirmation.order.id, eventId: confirmation.order.eventId, reason: 'invoice_owned' });
          return NextResponse.json({ received: true });
        }
        observeAllInPricingAndTaxSnapshot(session, {
          kind: 'group_order',
          id: confirmation.order.id,
        });
        if (confirmation.demoModeRejected) {
          // Refund captured group payments rejected for demo mode or a terminal order so no unfulfilled
          // ticket charge is retained.
          const rejectedPayment =
            'rejectedPayment' in confirmation ? confirmation.rejectedPayment : undefined;
          const sessionPaymentIntentId =
            rejectedPayment?.sessionPaymentIntentId ??
            confirmation.order.stripePaymentId;
          const refundStatus = await refundCapturedPayment(
            session,
            rejectedPayment?.refundScope ?? `group-order-${confirmation.order.id}`,
            {
              kind: 'GROUP_ORDER',
              reason: confirmation.rejectReason,
              id: confirmation.order.id,
              eventId: confirmation.order.eventId,
            }
          );
          const capturedPaymentRejectedFields = {
            code:
              refundStatus === 'failed'
                ? 'ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED'
                : 'ERR_PAY_LOG_CAPTURED_PAYMENT_REJECTED',
            reason: confirmation.rejectReason,
            refundStatus,
            groupOrderId: confirmation.order.id,
            eventId: confirmation.order.eventId,
            stripePaymentId: sessionPaymentIntentId,
            sessionId: session.id,
          };
          if (refundStatus === 'failed') {
            log.error(
              'Captured payment not confirmed: group order CANCELLED and REFUND FAILED — manual reconciliation required',
              undefined,
              capturedPaymentRejectedFields
            );
          } else {
            log.warn(
              'Captured payment not confirmed: group order is CANCELLED',
              capturedPaymentRejectedFields
            );
          }
          let rejectedActivity: { ok: boolean } | undefined;
          let activityError: unknown;
          try {
            rejectedActivity = await recordActivity({
              eventId: confirmation.order.eventId,
              name: ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected,
              summary: capturedPaymentRejectedSummary('group order', refundStatus),
              subject: { kind: 'group_order', id: confirmation.order.id },
              actorType: 'SYSTEM',
              idempotencyKey:
                rejectedPayment?.activityIdempotencyKey ??
                `${ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected}:group:${confirmation.order.id}`,
              fields: capturedPaymentRejectedFields,
            });
          } catch (error) {
            activityError = error;
          }
          if (!rejectedActivity?.ok) {
            log.error(
              'Rejected captured payment activity was not written',
              activityError,
              {
                code: 'ERR_API_004',
                groupOrderId: confirmation.order.id,
              }
            );
            return errorResponse('ERR_API_004');
          }
          // Ack 200 only after the activity row exists. The refund idempotency
          // key stays stable, so a later redelivery does not create a second refund.
          return NextResponse.json({ received: true });
        }
        if (confirmation.newlyConfirmed) {
          await notifySlackRegistrationConfirmed({
            eventId: confirmation.order.eventId,
            sourceKey: `group-order:${confirmation.order.id}`,
            registrationCount: confirmation.order.quantity,
          });
          await notifyDiscordRegistrationConfirmed({
            eventId: confirmation.order.eventId,
            sourceKey: `group-order:${confirmation.order.id}`,
            registrationCount: confirmation.order.quantity,
          });
        } else {
          await retryFailedSlackRegistrationConfirmation({
            eventId: confirmation.order.eventId,
            sourceKey: `group-order:${confirmation.order.id}`,
            registrationCount: confirmation.order.quantity,
          });
          await retryFailedDiscordRegistrationConfirmation({
            eventId: confirmation.order.eventId,
            sourceKey: `group-order:${confirmation.order.id}`,
            registrationCount: confirmation.order.quantity,
          });
        }
        return NextResponse.json({ received: true });
      }

      if (!session.metadata?.registrationId || !session.metadata.eventId) {
        log.error('Missing registration metadata on Checkout Session', undefined, {
          code: 'ERR_PAY_005',
          sessionId: session.id,
        });
        return errorResponse('ERR_PAY_005');
      }

      // Verify payment status
      if (session.payment_status !== 'paid') {
        log.warn('Payment not completed for Checkout Session', {
          code: 'ERR_PAY_002',
          sessionId: session.id,
          paymentStatus: session.payment_status,
        });
        return errorResponse('ERR_PAY_002');
      }

      try {
        const confirmation = await confirmPaidRegistration(session);

        if (confirmation.invoiceOwned) {
          await refundCapturedPayment(session,
            rejectedRefundScope(`registration-${confirmation.registration.id}`, false, paymentIntentId(session)!),
            { kind: 'REGISTRATION', id: confirmation.registration.id, eventId: confirmation.registration.eventId, reason: 'invoice_owned' });
          return NextResponse.json({ received: true });
        }

        if (confirmation.demoModeRejected) {
          // Refund captured payments after the rejection commits, whether caused by demo mode or an ordinary
          // cancellation. Use the rejected payment's refund scope: stable for retries and suffixed with a
          // distinct PaymentIntent so a later payment cannot deduplicate against the first refund.
          const rejectedPayment =
            'rejectedPayment' in confirmation
              ? confirmation.rejectedPayment
              : undefined;
          const sessionPaymentIntentId =
            rejectedPayment?.sessionPaymentIntentId ??
            confirmation.registration.stripePaymentId;
          const refundStatus = await refundCapturedPayment(
            session,
            rejectedPayment?.refundScope ??
              `registration-${confirmation.registration.id}`,
            {
              kind: 'REGISTRATION',
              reason: confirmation.rejectReason,
              id: confirmation.registration.id,
              eventId: confirmation.registration.eventId,
            }
          );
          // Keep the activity code cause-neutral and record the actual rejectReason in fields so ordinary
          // cancelled payments are not attributed to demo mode.
          const capturedPaymentRejectedFields = {
            code:
              refundStatus === 'failed'
                ? 'ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED'
                : 'ERR_PAY_LOG_CAPTURED_PAYMENT_REJECTED',
            reason: confirmation.rejectReason,
            refundStatus,
            registrationId: confirmation.registration.id,
            eventId: confirmation.registration.eventId,
            stripePaymentId: sessionPaymentIntentId,
            paidAmountCents:
              rejectedPayment?.sessionPaidAmountCents ??
              confirmation.registration.paidAmountCents,
            sessionId: session.id,
          };
          if (refundStatus === 'failed') {
            log.error(
              'Captured payment not confirmed: registration CANCELLED and REFUND FAILED — manual reconciliation required',
              undefined,
              capturedPaymentRejectedFields
            );
          } else {
            log.warn(
              'Captured payment not confirmed: registration is CANCELLED',
              capturedPaymentRejectedFields
            );
          }
          // Always record a durable audit row reflecting the TRUE refund status,
          // so a pending or failed refund is visible in ConferenceOS (not only in
          // Stripe's UI). The row's status is honest — never a false "refunded".
          let rejectedActivity: { ok: boolean } | undefined;
          let activityError: unknown;
          try {
            rejectedActivity = await recordActivity({
              eventId: confirmation.registration.eventId,
              name: ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected,
              summary: capturedPaymentRejectedSummary(
                'registration',
                refundStatus
              ),
              subject: {
                kind: 'registration',
                id: confirmation.registration.id,
              },
              actorType: 'SYSTEM',
              idempotencyKey:
                rejectedPayment?.activityIdempotencyKey ??
                `${ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected}:${confirmation.registration.id}`,
              fields: capturedPaymentRejectedFields,
            });
          } catch (error) {
            activityError = error;
          }
          if (!rejectedActivity?.ok) {
            log.error(
              'Rejected captured payment activity was not written',
              activityError,
              {
                code: 'ERR_API_004',
                registrationId: confirmation.registration.id,
              }
            );
            return errorResponse('ERR_API_004');
          }
          observeAllInPricingAndTaxSnapshot(session, {
            kind: 'registration',
            id: confirmation.registration.id,
          });
          // Acknowledge only after recording the activity, including a failed refund attempt. A missing
          // activity row must return 500 so Stripe retries with the same refund idempotency key.
          return NextResponse.json({ received: true });
        }

        log.info('Registration confirmed with payment', {
          registrationId: confirmation.registration.id,
        });

        observeAllInPricingAndTaxSnapshot(session, {
          kind: 'registration',
          id: confirmation.registration.id,
        });

        if (confirmation.newlyConfirmed) {
          await notifySlackRegistrationConfirmed({
            eventId: confirmation.registration.eventId,
            sourceKey: `registration:${confirmation.registration.id}`,
          });
          await notifyDiscordRegistrationConfirmed({
            eventId: confirmation.registration.eventId,
            sourceKey: `registration:${confirmation.registration.id}`,
          });

          // Load attendee fields once for activity, referral, and email.
          // Failures here must not block independent side effects below.
          let reg: {
            id: string;
            eventId: string;
            email: string;
            firstName: string;
            transferCount: number | null;
            lastName: string;
            status: string;
            clerkUserId: string | null;
            lastTouchUtmContent: string | null;
            firstTouchUtmContent: string | null;
            event: { name: string; slug: string; startDate: Date; timezone: string };
            ticketType: { name: string };
          } | null = null;
          try {
            reg = await prisma.registration.findUnique({
              where: { id: confirmation.registration.id },
              select: {
                id: true,
                eventId: true,
                email: true,
                firstName: true,
                transferCount: true,
                lastName: true,
                status: true,
                clerkUserId: true,
                lastTouchUtmContent: true,
                firstTouchUtmContent: true,
                event: {
                  select: {
                    name: true,
                    slug: true,
                    startDate: true,
                    timezone: true,
                  },
                },
                ticketType: { select: { name: true } },
              },
            });
          } catch (loadError) {
            log.error(
              'Failed to load registration for post-confirm side effects',
              loadError,
              {
                code: 'ERR_API_004',
                registrationId: confirmation.registration.id,
              }
            );
          }

          // Record paid-conversion attribution and activity separately from email delivery so reporting
          // failures cannot suppress confirmation mail.
          try {
            if (reg) {
              const paidName = `${reg.firstName} ${reg.lastName}`.trim();
              await recordActivity({
                eventId: reg.eventId,
                name: ACTIVITY_EVENT_NAMES.registrationCompleted,
                summary: paidName
                  ? `${paidName} registered`
                  : 'Registration completed',
                subject: { kind: 'registration', id: reg.id },
                fields: {
                  email: reg.email,
                  firstName: reg.firstName,
                  lastName: reg.lastName,
                  attendeeName: paidName || null,
                  status: reg.status,
                  source: 'stripe_checkout',
                },
                actorType: 'SYSTEM',
                idempotencyKey: `${ACTIVITY_EVENT_NAMES.registrationCompleted}:${reg.id}`,
              });

              await tryAttributeReferralOnRegistration({
                registrationId: reg.id,
                eventId: reg.eventId,
                convertingClerkUserId: reg.clerkUserId,
                lastTouchUtmContent: reg.lastTouchUtmContent,
                firstTouchUtmContent: reg.firstTouchUtmContent,
              });
            }
          } catch (referralError) {
            log.error('Referral conversion on paid confirmation failed', referralError, {
              code: 'ERR_INT_002',
            });
          }

          // Send event and refund-policy details for chargeback evidence, preserving newlyConfirmed gating
          // and Resend idempotency. Isolate email from attribution failures and keep delivery best-effort so
          // it cannot fail the webhook.
          try {
            if (reg) {
              await sendRegistrationConfirmationEmail({
                to: reg.email,
                firstName: reg.firstName,
                lastName: reg.lastName,
                eventName: reg.event.name,
                eventStartDate: reg.event.startDate,
                eventTimezone: reg.event.timezone,
                eventSlug: reg.event.slug,
                registrationId: reg.id,
                transferCount: reg.transferCount,
                ticketName: reg.ticketType.name,
              });
            }
          } catch (emailError) {
            log.error(
              'Registration confirmation email failed (webhook still succeeds)',
              emailError,
              {
                code: 'ERR_EMAIL_002',
                registrationId: confirmation.registration.id,
              }
            );
          }

          // Await webinar enrollment and push dispatch so serverless execution cannot freeze before
          // enqueueing. Dispatch failure must not fail payment confirmation.
          try {
            await onRegistrationConfirmedForWebinarSync(
              confirmation.registration.id,
            );
          } catch (webinarSyncError) {
            log.error('Webinar registrant sync dispatch failed (webhook still succeeds):', webinarSyncError instanceof Error
                              ? webinarSyncError.name
                              : 'unknown');
          }
        } else {
          await retryFailedSlackRegistrationConfirmation({
            eventId: confirmation.registration.eventId,
            sourceKey: `registration:${confirmation.registration.id}`,
          });
          await retryFailedDiscordRegistrationConfirmation({
            eventId: confirmation.registration.eventId,
            sourceKey: `registration:${confirmation.registration.id}`,
          });
        }
      } catch (error) {
        // Return 500 for local database or validation failures so Stripe retries; these are not upstream
        // Stripe failures that warrant 502.
        log.error('Failed to update registration', error, {
          code: 'ERR_API_004',
        });
        return errorResponse('ERR_API_004', {
          message: 'Failed to update registration',
        });
      }
    }

    if (event.type === 'checkout.session.expired') {
      const session = event.data.object as Stripe.Checkout.Session;
      const groupOrderId = session.metadata?.groupOrderId;
      if (groupOrderId) {
        await runInventoryTransaction(async (tx) => {
          // Seats first: the seat predicate reads the pre-expiry order.
          await tx.registration.updateMany({
            where: {
              status: 'PENDING', ticketOrderId: null,
              groupSeat: {
                groupOrderId,
                groupOrder: {
                  status: 'PENDING', ticketOrderId: null,
                  OR: [
                    { stripeCheckoutSessionId: session.id },
                    { stripeCheckoutSessionId: null },
                  ],
                },
              },
            },
            data: { status: 'CANCELLED' },
          });
          await tx.groupOrder.updateMany({
            where: {
              id: groupOrderId,
              status: 'PENDING', ticketOrderId: null,
              OR: [
                { stripeCheckoutSessionId: session.id },
                { stripeCheckoutSessionId: null },
              ],
            },
            data: { status: 'EXPIRED', paymentStatus: 'EXPIRED' },
          });
        });
        return NextResponse.json({ received: true });
      }
      const registrationId = session.metadata?.registrationId;
      if (registrationId) {
        const cancelled = await prisma.registration.updateMany({
          where: {
            id: registrationId,
            status: 'PENDING', ticketOrderId: null,
            OR: [
              { stripeCheckoutSessionId: session.id },
              { stripeCheckoutSessionId: null },
            ],
          },
          data: { status: 'CANCELLED' },
        });
        if (cancelled.count > 0) {
          invalidatePublicTicketRemainingCounts();
          log.info('Expired registration released', { registrationId });
        }
      }
    }

    // Handle payment_intent.payment_failed event
    if (event.type === 'payment_intent.payment_failed') {
      const paymentIntent = event.data.object as Stripe.PaymentIntent;

      if (!paymentIntent.metadata?.registrationId) {
        log.warn('Missing registrationId in payment intent metadata', {
          code: 'ERR_PAY_005',
        });
        return NextResponse.json({ received: true });
      }

      // The reservation stays PENDING until Checkout expires, allowing a card
      // retry without reviving a cancelled or already-confirmed registration.
      log.warn('Payment failed for registration', {
        code: 'ERR_PAY_007',
        registrationId: paymentIntent.metadata.registrationId,
      });
    }

    if (!isKnownStripeWebhookEventType(event.type)) {
      log.warn('Ignoring unhandled Stripe event type', {
        eventType: event.type,
        eventId: event.id,
      });
    }

    return NextResponse.json({ received: true });
  } catch (error) {
    if (isNextControlFlowError(error)) throw error;
    log.error('Webhook handler error', error, { code: 'ERR_API_004' });
    return errorResponseFromUnknown(error);
  }
}
