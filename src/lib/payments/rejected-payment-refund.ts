/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type Stripe from 'stripe';
import { runInventoryTransactionWithClient } from '@/app/(public)/events/[eventSlug]/register/inventory-core';
import { reconcileActivityRow } from '@/lib/activity-write-server';
import { ACTIVITY_EVENT_NAMES, activityRowId, capturedPaymentRejectedSummary } from '@/lib/activity-write';
import { prisma } from '@/lib/db';
import { stripe } from '@/lib/stripe';
import { createLogger } from '@/lib/logger';
import { chargeIsFullyRefunded, createPrismaPaymentStateStore, createStripeCanonicalReader, stripeObjectId } from '@/lib/registration-payment-state';

const log = createLogger('stripe-webhook');

type CapturedPayment = Pick<Stripe.Checkout.Session, 'payment_intent'> &
  Partial<Pick<Stripe.Checkout.Session, 'amount_total'>> &
  ({ id: string; invoiceId?: never } | { invoiceId: string; id?: never });

// route.ts keeps its own paymentIntentId for the confirm functions.
// Duplicated here so refundCapturedPayment's body takes no new parameter.
function paymentIntentId(session: CapturedPayment): string | null {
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
 * outcomes without confirming tickets. Failure to persist reconciliation fails the webhook so
 * the provider retries the same idempotency key.
 */
export type RefundOutcome = 'succeeded' | 'pending' | 'failed';

/** Identify the registration and payment involved in reject-and-refund reconciliation. */
export type RefundReconciliationSubject = {
  kind: 'REGISTRATION' | 'GROUP_ORDER';
  reason?: string;
  id: string;
  eventId: string;
};

/**
 * Upsert a durable reconciliation row keyed by the Stripe refund ID for every refund that is not
 * synchronously successful, preserving any later state already written by a webhook. Retry failed
 * writes; fail the webhook when persistence is exhausted so the same provider idempotency key
 * can recover the refund and its reconciliation record on retry.
 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Retry transient reconciliation-row write failures, then log a generic reconciliation failure
 * without payment or subject identifiers, then fail the original Stripe webhook for retry.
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
    } catch {
      if (attempt < attempts) {
        await sleep(200 * attempt);
        continue;
      }
      log.error(
        'Pending-refund persistence exhausted; webhook retry required',
        undefined,
        {
          code: 'ERR_PAY_LOG_PENDING_REFUND_PERSIST_FAILED',
          status: input.status,
          attempts,
        }
      );
      throw new Error('Pending refund reconciliation could not be persisted');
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
  } catch {
    log.error(
      'Failed to re-check refund status immediately after persisting PendingRefund',
      undefined,
      { code: 'ERR_PAY_LOG_PENDING_REFUND_RECHECK_FAILED' }
    );
    return null;
  }
}

export async function refundCapturedPayment(
  session: CapturedPayment,
  idempotencyScope: string,
  subject: RefundReconciliationSubject
): Promise<RefundOutcome> {
  const paymentIntent = paymentIntentId(session);
  if (!paymentIntent) {
    // No PaymentIntent means nothing was captured to refund (treat as settled).
    log.warn('Captured-payment reject had no payment intent to refund', {
      code: 'ERR_PAY_LOG_CAPTURED_PAYMENT_REJECTED',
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
  // Serialize only local reconciliation, never the provider call. A successful
  // response dominates an overlapping transport failure, even on the first delivery.
  const reconcileOutcome = (outcome: RefundOutcome, refund?: Stripe.Refund, attempt = 0): Promise<RefundOutcome> => runInventoryTransactionWithClient(prisma, async tx => {
    const id = activityRowId(subject.eventId, ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected, activityKey);
    const marker = `uncreated:${idempotencyScope}`;
    const current = await tx.domainEvent.findUnique({ where: { id }, select: { payload: true } });
    const known = await tx.pendingRefund.findFirst({ where: { subjectKind: subject.kind, subjectId: subject.id, paymentIntentId: paymentIntent, NOT: { stripeRefundId: marker } } });
    const currentPayload = current?.payload;
    if ((currentPayload && typeof currentPayload === 'object' && !Array.isArray(currentPayload) && currentPayload.refundStatus === 'succeeded') || known?.status === 'SUCCEEDED') outcome = 'succeeded';
    else if (known && (!refund || (known.status === 'FAILED' && outcome !== 'succeeded'))) outcome = known.status === 'PENDING' ? 'pending' : 'failed';
    const failedAttempt = await tx.pendingRefund.findUnique({ where: { stripeRefundId: marker } });
    if (refund && failedAttempt && !known) await tx.pendingRefund.upsert({
      where: { stripeRefundId: refund.id }, update: {},
      create: { stripeRefundId: refund.id, paymentIntentId: paymentIntent, subjectKind: subject.kind, subjectId: subject.id, eventId: subject.eventId, status: outcome === 'succeeded' ? 'SUCCEEDED' : outcome === 'pending' ? 'PENDING' : 'FAILED', lastError: refund.failure_reason ?? null, resolvedAt: outcome === 'succeeded' ? new Date() : null },
    });
    if (refund || known || outcome === 'succeeded') {
      await tx.pendingRefund.deleteMany({ where: { stripeRefundId: marker } });
      if (outcome === 'succeeded' && refund) await tx.pendingRefund.updateMany({ where: { stripeRefundId: refund.id }, data: { status: 'SUCCEEDED', lastError: null, resolvedAt: new Date() } });
    } else await tx.pendingRefund.upsert({
      where: { stripeRefundId: marker }, update: {},
      create: { stripeRefundId: marker, paymentIntentId: paymentIntent, subjectKind: subject.kind, subjectId: subject.id, eventId: subject.eventId, status: 'FAILED', lastError: 'Refund creation could not be confirmed. Retry the original payment webhook with the same refund idempotency key; manual reconciliation is required until resolved.' },
    });
    await reconcileActivityRow({
      id, eventId: subject.eventId, name: ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected,
      actorType: 'SYSTEM', dispatchedAt: new Date(),
      payload: {
        idempotencyKey: activityKey, eventId: subject.eventId,
        ...(subject.reason ? { reason: subject.reason } : {}),
        ...(subject.kind === 'REGISTRATION' ? { registrationId: subject.id, paidAmountCents: session.amount_total } : { groupOrderId: subject.id }),
        subjectKind: subject.kind === 'GROUP_ORDER' ? 'group_order' : 'registration', subjectId: subject.id,
        stripePaymentId: paymentIntent, ...(session.invoiceId ? { stripeInvoiceId: session.invoiceId } : { sessionId: session.id }),
        ...(currentPayload && typeof currentPayload === 'object' && !Array.isArray(currentPayload) ? currentPayload : {}),
        code: outcome === 'failed' ? 'ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED' : 'ERR_PAY_LOG_CAPTURED_PAYMENT_REJECTED',
        refundStatus: outcome, summary: capturedPaymentRejectedSummary(subject.kind === 'GROUP_ORDER' ? 'group order' : 'registration', outcome),
      },
    }, tx);
    return outcome;
  }).catch((error: unknown) => {
    // A competing insert can report P2002 instead of a serialization conflict.
    // Retry the whole local transaction; an aborted transaction cannot recover.
    if (attempt < 2 && typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002') return reconcileOutcome(outcome, refund, attempt + 1);
    throw error;
  });
  if (payload && typeof payload === 'object' && !Array.isArray(payload) && payload.refundStatus === 'succeeded') return reconcileOutcome('succeeded');
  if (await prisma.pendingRefund.findFirst({
    where: { subjectKind: subject.kind, subjectId: subject.id, paymentIntentId: paymentIntent, status: 'SUCCEEDED' }, select: { id: true },
  })) return reconcileOutcome('succeeded');
  if (session.invoiceId) {
    const intent = await stripe.paymentIntents.retrieve(paymentIntent), chargeId = stripeObjectId(intent.latest_charge);
    if (!chargeId) throw new Error('Invoice refund charge cannot be verified');
    if (chargeIsFullyRefunded(await createStripeCanonicalReader().retrieveCharge(chargeId))) return reconcileOutcome('succeeded');
  }
  let refundReturned = false;
  try {
    const refund = await stripe.refunds.create(
      { payment_intent: paymentIntent },
      { idempotencyKey: `conference-os-refund-${idempotencyScope}` }
    );
    refundReturned = true;
    // Stripe Refund.status: succeeded | pending | requires_action | failed |
    // canceled. Only failed/canceled means the money did NOT start coming back.
    if (refund.status === 'failed' || refund.status === 'canceled') {
      log.error('Stripe rejected the refund for a captured payment', undefined, {
        code: 'ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED',
        refundStatus: refund.status,
      });
      await persistPendingRefund({
        stripeRefundId: refund.id,
        paymentIntentId: paymentIntent,
        subject,
        status: 'FAILED',
        lastError: refund.failure_reason ?? null,
      });
      return reconcileOutcome('failed', refund);
    }
    const outcome: RefundOutcome =
      refund.status === 'succeeded' ? 'succeeded' : 'pending';
    log.info('Refund initiated for rejected captured payment', {
      code: 'ERR_PAY_LOG_CAPTURED_PAYMENT_REJECTED',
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
        return reconcileOutcome(resolvedOutcome, refund);
      }
    }
    return reconcileOutcome(outcome, refund);
  } catch (err) {
    // A persistence failure after a provider response must retry; it must not
    // be recorded as a failed refund creation or overwrite the known outcome.
    if (refundReturned) throw err;
    log.error('Failed to create refund for a captured payment', undefined, {
      code: 'ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED',
    });
    return reconcileOutcome('failed');
  }
}
