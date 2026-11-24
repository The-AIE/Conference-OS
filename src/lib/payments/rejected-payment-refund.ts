/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type Stripe from 'stripe';
import { prisma } from '@/lib/db';
import { stripe } from '@/lib/stripe';
import { createLogger } from '@/lib/logger';
import { createPrismaPaymentStateStore } from '@/lib/registration-payment-state';

const log = createLogger('stripe-webhook');

// route.ts keeps its own paymentIntentId for the confirm functions.
// Duplicated here so refundCapturedPayment's body takes no new parameter.
function paymentIntentId(session: Stripe.Checkout.Session): string | null {
  if (typeof session.payment_intent === 'string') return session.payment_intent;
  return session.payment_intent?.id ?? null;
}

/**
 * Legacy row scope when this delivery owns the stored identity (first claim
 * or a retry of that same PaymentIntent). A distinct PaymentIntent, including
 * a lost null-claim that still sees no stored identity, gets its own suffix.
 */
export function rejectedRefundScope(
  rowScope: string,
  useLegacyKey: boolean,
  sessionPaymentIntentId: string
): string {
  return useLegacyKey ? rowScope : `${rowScope}-${sessionPaymentIntentId}`;
}

/** Legacy activity key for the owning delivery; suffix only a distinct PaymentIntent. */
export function rejectedActivityKey(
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
export type RefundOutcome = 'succeeded' | 'pending' | 'failed';

/** #1584: reconciliation subject for a reject-and-refund call. */
export type RefundReconciliationSubject = {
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

export async function refundCapturedPayment(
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
