/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import type Stripe from 'stripe';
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
import { isNextControlFlowError } from '@/lib/api-validation';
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
  createPrismaPaymentStateStore,
  handlePaymentLifecycleEvent,
  isKnownStripeWebhookEventType,
  isPaymentLifecycleEventType,
} from '@/lib/registration-payment-state';
import { invalidatePublicTicketRemainingCounts } from '@/lib/public-ticket-remaining-cache';

const log = createLogger('stripe-webhook');

/**
 * Observability-only: log when charged total exceeds displayed subtotal +
 * disclosed Stripe tax. Never throws — payment confirmation must not fail
 * because of a reporting check.
 *
 * TODO(#20): persist session.amount_subtotal / total_details.amount_tax on
 * Registration (or adjacent JSON) when a column lands — no schema in this lane.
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

/**
 * Legacy row scope when this delivery owns the stored identity (first claim
 * or a retry of that same PaymentIntent). A distinct PaymentIntent, including
 * a lost null-claim that still sees no stored identity, gets its own suffix.
 */
function rejectedRefundScope(
  rowScope: string,
  useLegacyKey: boolean,
  sessionPaymentIntentId: string
): string {
  return useLegacyKey ? rowScope : `${rowScope}-${sessionPaymentIntentId}`;
}

/** Legacy activity key for the owning delivery; suffix only a distinct PaymentIntent. */
function rejectedActivityKey(
  legacyKey: string,
  useLegacyKey: boolean,
  sessionPaymentIntentId: string
): string {
  return useLegacyKey ? legacyKey : `${legacyKey}:${sessionPaymentIntentId}`;
}

/**
 * #1569 (Codex #1574 finding): when a captured payment is rejected — a demo-mode
 * event, or an order already CANCELLED/EXPIRED — the money has already moved, so
 * cancelling fulfillment without refunding leaves a real charge with nothing
 * delivered. Initiate a refund of the captured PaymentIntent. Idempotent under
 * Stripe's webhook retries: `idempotencyScope` is stable for the PaymentIntent
 * being refunded. The first payment and a retry of that same PaymentIntent use
 * the legacy row scope. A different PaymentIntent uses that scope plus its id,
 * so the second refund is not rejected for reusing the first key.
 *
 * Returns the refund's true lifecycle status, not a boolean (Codex #1583 review):
 *  - 'succeeded'  — money is back.
 *  - 'pending'    — Stripe accepted the refund and will settle it asynchronously
 *                   (e.g. insufficient balance holds a card refund as pending, or
 *                   `requires_action`). The money WILL return barring a later
 *                   failure; treated as accepted, NOT as terminally confirmed.
 *  - 'failed'     — Stripe rejected the refund, or the API call threw. The charge
 *                   is still captured; the caller records a durable, loud
 *                   operator-reconciliation signal.
 *
 * A synchronous webhook cannot durably confirm a `pending` refund's eventual
 * outcome — that needs a `charge.refund.updated` reconciliation handler, tracked
 * as follow-up (see PR #1583 description). This function no longer over-claims a
 * created refund as confirmed, and the caller never returns a non-2xx retry loop
 * (which Stripe's idempotency cache can turn into a replayed failure).
 */
type RefundOutcome = 'succeeded' | 'pending' | 'failed';

/** #1584: reconciliation subject for a reject-and-refund call. */
type RefundReconciliationSubject = {
  kind: 'REGISTRATION' | 'GROUP_ORDER';
  id: string;
  eventId: string;
};

/**
 * #1584: durable, idempotent tracking row for a refund that did not resolve
 * to 'succeeded' synchronously. `stripeRefundId` is the natural key --
 * `refunds.create`'s own idempotency key (below) guarantees a redelivered
 * webhook gets back the SAME Stripe refund id, so `update: {}` here means
 * "first write wins," never re-downgrading a row a fast-arriving
 * refund.updated may have already advanced past PENDING. Failures are
 * retried, then swallowed (logged at max severity) rather than thrown --
 * NOT because losing this row is harmless: for a 'PENDING' outcome only
 * the refund REQUEST has been accepted by Stripe, funds have not
 * necessarily moved yet, and for a 'FAILED' outcome the refund explicitly
 * did not happen at all. Losing the row after retries exhausted is a real,
 * now-logged-loudly degradation of the durable reconciliation record, not
 * something to shrug off -- it's swallowed here only because throwing
 * would surface as a 5xx and cause Stripe to redeliver the ORIGINAL
 * webhook, replaying a cached response rather than retrying this insert.
 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Round-2 review finding: the original version of this function swallowed
 * EVERY upsert failure on the first attempt, permanently losing the
 * reconciliation record with no trace at all (not even a row for the 48h
 * sweep to flag) on a transient DB blip. Bounded retry closes the common
 * "transient write failure" trigger the review described; if all attempts
 * still fail, this logs at maximum severity with every field a human would
 * need to hand-create the row from the raw Stripe refund -- a sustained/
 * total DB outage during this exact window is a residual, now-honestly-
 * documented risk, not silently pretended away.
 */
async function persistPendingRefund(input: {
  stripeRefundId: string;
  paymentIntentId: string;
  subject: RefundReconciliationSubject;
  status: 'PENDING' | 'FAILED';
  lastError?: string | null;
}): Promise<void> {
  const attempts = 3;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      await prisma.pendingRefund.upsert({
        where: { stripeRefundId: input.stripeRefundId },
        create: {
          stripeRefundId: input.stripeRefundId,
          paymentIntentId: input.paymentIntentId,
          subjectKind: input.subject.kind,
          subjectId: input.subject.id,
          eventId: input.subject.eventId,
          status: input.status,
          lastError: input.lastError ?? null,
        },
        update: {},
      });
      return;
    } catch (err) {
      if (attempt < attempts) {
        await sleep(200 * attempt);
        continue;
      }
      log.error(
        'Failed to persist pending-refund reconciliation row after retries -- reconciliation for this refund is now LOST unless manually recreated',
        err,
        {
          code: 'ERR_PAY_LOG_PENDING_REFUND_PERSIST_FAILED',
          stripeRefundId: input.stripeRefundId,
          paymentIntent: input.paymentIntentId,
          subjectKind: input.subject.kind,
          subjectId: input.subject.id,
          eventId: input.subject.eventId,
          status: input.status,
          lastError: input.lastError ?? undefined,
          attempts,
        }
      );
    }
  }
}

/**
 * Round-2 review finding: Stripe does not guarantee webhook ordering. The
 * refund.updated/refund.failed webhook for THIS SAME refund could already
 * have been delivered and processed (registration-payment-state.ts,
 * resolvePendingRefundIfNeeded) BEFORE persistPendingRefund's insert above
 * lands -- that delivery would find no PendingRefund row yet, fall through
 * as an ordinary external refund against an already-cancelled subject, and
 * do nothing, leaving a stale PENDING row that only the 48h sweep would
 * ever catch. Immediately re-checking the refund's CURRENT status right
 * after our own insert narrows that race window to the gap between these
 * two Stripe API calls (create, then retrieve, with no application logic
 * in between) instead of the full, unbounded window up to the next webhook
 * delivery. If this re-check itself fails, the row is still correctly
 * PENDING and the 48h sweep remains the backstop, exactly as before.
 */
async function closeOutIfAlreadyResolved(
  refund: Stripe.Response<Stripe.Refund>
): Promise<RefundOutcome | null> {
  try {
    const fresh = await stripe.refunds.retrieve(refund.id);
    if (fresh.status === 'succeeded') {
      await createPrismaPaymentStateStore().resolvePendingRefund({
        stripeRefundId: refund.id,
        status: 'SUCCEEDED',
      });
      return 'succeeded';
    } else if (fresh.status === 'failed' || fresh.status === 'canceled') {
      await createPrismaPaymentStateStore().resolvePendingRefund({
        stripeRefundId: refund.id,
        status: 'FAILED',
        lastError: fresh.failure_reason ?? null,
      });
      return 'failed';
    }
    // Still pending/requires_action -- nothing to do; the ordinary
    // refund.updated webhook path closes it out from here.
    return null;
  } catch (err) {
    log.error(
      'Failed to re-check refund status immediately after persisting PendingRefund',
      err,
      { code: 'ERR_PAY_LOG_PENDING_REFUND_RECHECK_FAILED', stripeRefundId: refund.id }
    );
    return null;
  }
}

async function refundCapturedPayment(
  session: Stripe.Checkout.Session,
  idempotencyScope: string,
  subject: RefundReconciliationSubject
): Promise<RefundOutcome> {
  const paymentIntent = paymentIntentId(session);
  if (!paymentIntent) {
    // No PaymentIntent means nothing was captured to refund (treat as settled).
    log.warn('Captured-payment reject had no payment intent to refund', {
      code: 'ERR_PAY_LOG_CAPTURED_PAYMENT_REJECTED',
      sessionId: session.id,
    });
    return 'succeeded';
  }
  try {
    const refund = await stripe.refunds.create(
      { payment_intent: paymentIntent },
      { idempotencyKey: `conference-os-refund-${idempotencyScope}` }
    );
    // Stripe Refund.status: succeeded | pending | requires_action | failed |
    // canceled. Only failed/canceled means the money did NOT start coming back.
    if (refund.status === 'failed' || refund.status === 'canceled') {
      log.error('Stripe rejected the refund for a captured payment', undefined, {
        code: 'ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED',
        sessionId: session.id,
        paymentIntent,
        refundId: refund.id,
        refundStatus: refund.status,
      });
      await persistPendingRefund({
        stripeRefundId: refund.id,
        paymentIntentId: paymentIntent,
        subject,
        status: 'FAILED',
        lastError: refund.failure_reason ?? null,
      });
      return 'failed';
    }
    const outcome: RefundOutcome =
      refund.status === 'succeeded' ? 'succeeded' : 'pending';
    log.info('Refund initiated for rejected captured payment', {
      code: 'ERR_PAY_LOG_CAPTURED_PAYMENT_REJECTED',
      sessionId: session.id,
      paymentIntent,
      refundId: refund.id,
      refundStatus: refund.status,
    });
    if (outcome === 'pending') {
      // A 'succeeded' outcome here needs no tracking row -- nothing left to
      // reconcile. See docs/runbooks or #1584 for the refund.updated
      // handler (registration-payment-state.ts) that closes this out.
      await persistPendingRefund({
        stripeRefundId: refund.id,
        paymentIntentId: paymentIntent,
        subject,
        status: 'PENDING',
      });
      const resolvedOutcome = await closeOutIfAlreadyResolved(refund);
      if (resolvedOutcome) return resolvedOutcome;
    }
    return outcome;
  } catch (err) {
    log.error('Failed to create refund for a captured payment', err, {
      code: 'ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED',
      sessionId: session.id,
      paymentIntent,
    });
    // stripe.refunds.create itself threw -- no refund object/id exists to
    // track. There is nothing for a future refund.updated/refund.failed
    // event to ever match against, so there is no PendingRefund row to
    // create; the log line above (and #1583's existing activity-log entry)
    // is the durable record of this terminal failure.
    return 'failed';
  }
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
        status: true,
        stripePaymentId: true,
        paidAmountCents: true,
        stripeCheckoutSessionId: true,
        ticketTypeId: true,
        createdAt: true,
        inventoryExpiresAt: true,
        ticketType: { select: { quantity: true } },
        event: { select: { totalCapacity: true, demoMode: true } },
      },
    });

    if (!registration || registration.eventId !== eventId) {
      throw new Error('Checkout Session does not match a registration');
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
    // #1464: a registration that is already CANCELLED must never be
    // resurrected to CONFIRMED by a late-arriving payment, and must never
    // 500-loop Stripe's retries either — checked unconditionally (not gated
    // on the event's CURRENT demoMode) because demoMode can be toggled OFF
    // between a demo-mode cancellation and a delayed completed-payment
    // webhook for that same session; gating on current demoMode would let
    // that exact sequence fall through to the throw below with the charge
    // never recorded anywhere (round-2 review finding on PR #1571).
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
        // Round-3 review finding on PR #1571: this branch is NOT specific to
        // demo mode (a normal, non-demo cancellation can hit it too), so the
        // reason must be reported honestly rather than always blamed on demo
        // mode in logs/activity.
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

    // A delayed paid webhook may arrive after the grace-period hold stopped
    // counting toward capacity. Re-check capacity inside this same SERIALIZABLE
    // transaction before turning that expired row into a sold seat.
    const now = new Date();
    if (!hasActiveInventoryReservation(registration, now)) {
      const [ticketOccupied, eventOccupied] = await Promise.all([
        tx.registration.count({
          where: occupyingInventoryWhere(
            { ticketTypeId: registration.ticketTypeId },
            now
          ),
        }),
        registration.event.totalCapacity == null
          ? Promise.resolve(0)
          : tx.registration.count({
              where: occupyingInventoryWhere(
                { eventId: registration.eventId },
                now
              ),
            }),
      ]);

      if (
        ticketOccupied >= registration.ticketType.quantity ||
        (registration.event.totalCapacity != null &&
          eventOccupied >= registration.event.totalCapacity)
      ) {
        // #346: the hold expired and the seat was resold. Commit the reject
        // in this transaction, same shape as already_cancelled. A throw rolls
        // the row back to PENDING, and a later delivery after a seat frees
        // would confirm a payment that was already refunded.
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
          rejectReason: 'inventory_reassigned' as const,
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
            registration: {
              select: {
                id: true,
                status: true,
                ticketTypeId: true,
                inventoryExpiresAt: true,
                ticketType: { select: { name: true, quantity: true } },
              },
            },
          },
        },
      },
    });
    if (!order || order.eventId !== eventId) throw new Error('Checkout Session does not match a group order');
    if (order.paymentStatus === 'PAID') {
      if (order.stripePaymentId !== stripePaymentId) throw new Error('Group order was paid by a different payment');
      return { order, newlyConfirmed: false };
    }
    // #1569 group twin of confirmPaidRegistration's #1464 branch: a group order
    // already CANCELLED/EXPIRED (e.g. swept when the organizer turned demo mode
    // ON) must NOT be resurrected to PAID by a late-arriving payment, and must
    // NOT 500-loop Stripe's retries via the throw below. Report it as a captured-
    // payment reject so the webhook handler refunds the money that was charged.
    // Not gated on the event's CURRENT demoMode — it can be toggled OFF between
    // the sweep and a delayed completed-payment webhook for the same session.
    if (order.status === 'CANCELLED' || order.status === 'EXPIRED') {
      // Defense-in-depth (Codex #1583): if any seats were left PENDING on this
      // already-terminal order (e.g. a partial cancellation elsewhere), cancel
      // them here so a rejected order never keeps reserved inventory.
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
    if (order.event.demoMode === true && order.status === 'PENDING') {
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
    if (order.status !== 'PENDING' || (order.stripeCheckoutSessionId && order.stripeCheckoutSessionId !== session.id)) throw new Error('Group order cannot be confirmed');
    const now = new Date();
    // Seats already moved to GROUP_RESERVED in this transaction. A later seat
    // that is sold out must cancel these too: returning a reject commits, and
    // a throw is what used to roll them back.
    const reservedInThisOrder: string[] = [];
    for (const seat of order.seats) {
      const registration = seat.registration;
      if (!registration) throw new Error('Group seat has no inventory registration');
      if (registration.status !== 'PENDING') throw new Error('Group seat is no longer awaiting payment');
      if (!registration.inventoryExpiresAt || registration.inventoryExpiresAt <= now) {
        const [ticketOccupied, eventOccupied] = await Promise.all([
          tx.registration.count({ where: { ...occupyingInventoryWhere({ ticketTypeId: registration.ticketTypeId }, now), id: { not: registration.id } } }),
          order.event.totalCapacity == null ? Promise.resolve(0) : tx.registration.count({ where: { ...occupyingInventoryWhere({ eventId }, now), id: { not: registration.id } } }),
        ]);
        const ticketSoldOut = ticketOccupied >= registration.ticketType.quantity;
        const eventFull =
          order.event.totalCapacity != null &&
          eventOccupied >= order.event.totalCapacity;
        if (ticketSoldOut || eventFull) {
          // #346 group twin: refund the captured group payment instead of
          // 500-looping Stripe. Cancel every seat, including ones this loop
          // already reserved, so a retry cannot confirm the order after a
          // seat frees.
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
            rejectReason: 'inventory_reassigned' as const,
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

    if (isPaymentLifecycleEventType(event.type)) {
      try {
        const lifecycle = await handlePaymentLifecycleEvent({ event });
        if (lifecycle.transitions.length > 0) {
          invalidatePublicTicketRemainingCounts();
        }
      } catch (error) {
        log.error('Failed to apply Stripe payment lifecycle event', error, {
          code: 'ERR_API_004',
          eventType: event.type,
          eventId: event.id,
        });
        return errorResponse('ERR_API_004', {
          message: 'Failed to apply payment lifecycle event',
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
        observeAllInPricingAndTaxSnapshot(session, {
          kind: 'group_order',
          id: confirmation.order.id,
        });
        if (confirmation.demoModeRejected) {
          // #1569 group twin of the single-registration reject: a captured group
          // payment for a demo event (or an already-cancelled/expired order) is
          // refunded, never kept. Same money-safety contract as the single path.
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

        if (confirmation.demoModeRejected) {
          // #1569 (Codex #1574 finding): the payment was CAPTURED but we are not
          // fulfilling — refund it rather than keep a charge with no ticket. The
          // reject was committed above regardless of reason (demo_mode or an
          // ordinary already_cancelled late payment); either way money moved and
          // must come back. Idempotent per registration id under webhook retries.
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
              id: confirmation.registration.id,
              eventId: confirmation.registration.eventId,
            }
          );
          // Cause-neutral code/activity name (round-3 review finding): this
          // path fires both for a genuine demo-mode reject AND for an
          // ordinary, non-demo CANCELLED registration receiving a late
          // payment — `rejectReason` on `fields` carries which one happened
          // so reconciliation isn't falsely attributed to demo mode.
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
          // Ack 200 only after the activity row exists, including a failed refund
          // that was recorded. A missing row returns 500 so Stripe redelivers
          // against the same refund idempotency key (Codex #1583).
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

          // #246: paid conversion — attribute referral from UTM content / stored fields.
          // Also writes the #789 activity row. Isolated so it cannot kill email.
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

          // #20 chargeback defense: confirmation email with event + refund policy.
          // Own try/catch — must not be suppressed by referral/activity errors.
          // Best-effort — never fail the webhook on email delivery.
          // newlyConfirmed gate + Resend idempotency key preserved.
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

          // #469: virtual ticket → auto-enroll Beehiiv webinars + enqueue push.
          // Await so serverless cannot freeze before inngest.send; never fails webhook.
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
        // Local DB/validation failure while confirming the registration — an
        // internal error (500), not a Stripe upstream failure (502). Keeps
        // pre-#516 webhook retry semantics and the existing test contract.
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
              status: 'PENDING',
              groupSeat: {
                groupOrderId,
                groupOrder: {
                  status: 'PENDING',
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
              status: 'PENDING',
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
            status: 'PENDING',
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
