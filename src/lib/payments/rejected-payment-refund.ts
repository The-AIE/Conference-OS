/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type Stripe from 'stripe';
import { reconcileActivityRow } from '@/lib/activity-write-server';
import { ACTIVITY_EVENT_NAMES, activityRowId, capturedPaymentRejectedSummary } from '@/lib/activity-write';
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
 * Refund captured payments when fulfillment is rejected, using a stable idempotency scope per
 * PaymentIntent so webhook retries cannot duplicate refunds and a different payment can still be
 * refunded. Return succeeded, pending, or failed honestly; persist reconciliation for non-success
 * outcomes, and never turn a pending refund into a false confirmation or a non-2xx Stripe retry
 * loop.
 */
export type RefundOutcome = 'succeeded' | 'pending' | 'failed';

/** Identify the registration and payment involved in reject-and-refund reconciliation. */
export type RefundReconciliationSubject = {
  kind: 'REGISTRATION' | 'GROUP_ORDER';
  id: string;
  eventId: string;
};

/**
 * Upsert a durable reconciliation row keyed by the Stripe refund ID for every refund that is not
 * synchronously successful, preserving any later state already written by a webhook. Retry failed
 * writes and log exhausted retries loudly for manual recovery, but do not fail the original
 * webhook: Stripe would replay its cached refund result rather than repair the missing row.
 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Retry transient reconciliation-row write failures, then log enough refund data for manual
 * recovery instead of failing the original Stripe webhook.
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
 * After inserting a pending reconciliation row, retrieve the current Stripe refund state to narrow
 * the race with an earlier refund update webhook. The scheduled sweep remains the fallback.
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
  const rowScope = `${subject.kind === 'GROUP_ORDER' ? 'group-order' : 'registration'}-${subject.id}`;
  const activityKey = rejectedActivityKey(
    `${ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected}:${subject.kind === 'GROUP_ORDER' ? 'group:' : ''}${subject.id}`,
    idempotencyScope === rowScope,
    paymentIntent,
  );
  const prior = await prisma.domainEvent.findUnique({
    where: { id: activityRowId(subject.eventId, ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected, activityKey) }, select: { payload: true },
  });
  const payload = prior?.payload;
  if (payload && typeof payload === 'object' && !Array.isArray(payload) && payload.refundStatus === 'succeeded') return 'succeeded';
  const reconcileOutcome = async (outcome: RefundOutcome) => {
    await reconcileActivityRow({
      id: activityRowId(subject.eventId, ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected, activityKey),
      eventId: subject.eventId, name: ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected,
      actorType: 'SYSTEM', dispatchedAt: new Date(),
      payload: { code: outcome === 'failed' ? 'ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED' : 'ERR_PAY_LOG_CAPTURED_PAYMENT_REJECTED', refundStatus: outcome, summary: capturedPaymentRejectedSummary(subject.kind === 'GROUP_ORDER' ? 'group order' : 'registration', outcome) },
    }, prisma);
  };
  if (prior && await prisma.pendingRefund.findFirst({
    where: { subjectKind: subject.kind, subjectId: subject.id, paymentIntentId: paymentIntent, status: 'SUCCEEDED' },
    select: { id: true },
  })) {
    await reconcileOutcome('succeeded');
    return 'succeeded';
  }
  let refundReturned = false;
  try {
    const refund = await stripe.refunds.create(
      { payment_intent: paymentIntent },
      { idempotencyKey: `conference-os-refund-${idempotencyScope}` }
    );
    refundReturned = true;
    // A previous request may have failed before Stripe returned a refund ID.
    // Replace its explicit unresolved-attempt marker with the provider's real ID.
    await prisma.pendingRefund.updateMany({
      where: { stripeRefundId: `uncreated:${idempotencyScope}`, status: 'FAILED' },
      data: {
        stripeRefundId: refund.id,
        status: refund.status === 'succeeded' ? 'SUCCEEDED' : refund.status === 'failed' || refund.status === 'canceled' ? 'FAILED' : 'PENDING',
        lastError: refund.failure_reason ?? null,
        resolvedAt: refund.status === 'succeeded' ? new Date() : null,
      },
    });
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
      if (prior) await reconcileOutcome('failed');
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
      // Do not create a tracking row for a synchronously successful refund because no reconciliation
      // remains.
      await persistPendingRefund({
        stripeRefundId: refund.id,
        paymentIntentId: paymentIntent,
        subject,
        status: 'PENDING',
      });
      const resolvedOutcome = await closeOutIfAlreadyResolved(refund);
      if (resolvedOutcome) {
        if (prior) await reconcileOutcome(resolvedOutcome);
        return resolvedOutcome;
      }
    }
    if (prior) await reconcileOutcome(outcome);
    return outcome;
  } catch (err) {
    // A persistence failure after a provider response must retry; it must not
    // be recorded as a failed refund creation or overwrite the known outcome.
    if (refundReturned) throw err;
    log.error('Failed to create refund for a captured payment', err, {
      code: 'ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED',
      sessionId: session.id,
      paymentIntent,
    });
    // There is no Stripe ID yet. Keep a clearly named attempt marker in the
    // existing manual-reconciliation queue, never a fabricated successful refund.
    // Replaying this payment uses the same Stripe idempotency key and replaces
    // the marker once Stripe returns the real ID.
    await persistPendingRefund({
      stripeRefundId: `uncreated:${idempotencyScope}`,
      paymentIntentId: paymentIntent,
      subject,
      status: 'FAILED',
      lastError: 'Refund creation could not be confirmed. Retry the original payment webhook with the same refund idempotency key; manual reconciliation is required until resolved.',
    });
    return 'failed';
  }
}
