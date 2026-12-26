/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type Stripe from 'stripe';
import { stripeObjectId } from './stripe-object-id';
import { runInventoryTransactionWithClient } from '@/app/(public)/events/[eventSlug]/register/inventory-core';
import { reconcileActivityRow } from '@/lib/activity-write-server';
import { ACTIVITY_EVENT_NAMES, activityRowId, capturedPaymentRejectedSummary } from '@/lib/activity-write';
import { prisma } from '@/lib/db';
import { stripe } from '@/lib/stripe';
import { createLogger } from '@/lib/logger';
import { createPrismaPaymentStateStore } from '@/lib/registration-payment-state';
import { settlePendingRefundFromTerminalDelivery } from './refund-terminal-delivery';

const log = createLogger('stripe-webhook');

// route.ts keeps its own paymentIntentId for the confirm functions.
// This caller uses the shared parser so an unvalidated id is not refunded.
function paymentIntentId(session: Stripe.Checkout.Session): string | null {
  return stripeObjectId(session.payment_intent, 'pi');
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
  reason?: string;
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
  privacySafe?: boolean;
}): Promise<void> {
  const attempts = 3;
  let persisted = false;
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
      persisted = true;
      break;
    } catch (err) {
      if (attempt < attempts) {
        await sleep(200 * attempt);
        continue;
      }
      log.error(
        input.privacySafe ? 'Pending refund reconciliation write failed' : 'Failed to persist pending-refund reconciliation row after retries -- reconciliation for this refund is now LOST unless manually recreated',
        input.privacySafe ? undefined : err,
        input.privacySafe ? { code: 'ERR_PAY_LOG_PENDING_REFUND_PERSIST_FAILED', attempts } : {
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
      if (input.privacySafe) throw new Error('Refund reconciliation persistence failed');
    }
  }
  // A terminal delivery can commit between its existence check and this insert.
  if (persisted && input.status === 'PENDING') await settlePendingRefundFromTerminalDelivery(input.stripeRefundId);
}

/**
 * After inserting a pending reconciliation row, retrieve the current Stripe refund state to narrow
 * the race with an earlier refund update webhook. The scheduled sweep remains the fallback.
 */
async function closeOutIfAlreadyResolved(
  refund: Stripe.Response<Stripe.Refund>,
  privacySafe = false,
): Promise<RefundOutcome | null> {
  try {
    const fresh = await stripe.refunds.retrieve(refund.id);
    if (privacySafe && fresh.id !== refund.id) throw new Error('Refund identity mismatch');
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
        lastError: privacySafe ? 'refund_failed' : fresh.failure_reason ?? null,
      });
      return 'failed';
    }
    // Still pending/requires_action -- nothing to do; the ordinary
    // refund.updated webhook path closes it out from here.
    return null;
  } catch (err) {
    log.error(
      'Failed to re-check refund status immediately after persisting PendingRefund',
      privacySafe ? undefined : err,
      privacySafe ? { code: 'ERR_PAY_LOG_PENDING_REFUND_RECHECK_FAILED' } : { code: 'ERR_PAY_LOG_PENDING_REFUND_RECHECK_FAILED', stripeRefundId: refund.id }
    );
    return null;
  }
}

export async function refundCapturedPayment(
  session: Stripe.Checkout.Session,
  idempotencyScope: string,
  subject: RefundReconciliationSubject,
  { privacySafe = false }: { privacySafe?: boolean } = {},
): Promise<RefundOutcome> {
  const paymentIntent = paymentIntentId(session);
  if (!paymentIntent) {
    // No PaymentIntent means nothing was captured to refund (treat as settled).
    log.warn('Captured-payment reject had no payment intent to refund', privacySafe ? { code: 'ERR_PAY_LOG_CAPTURED_PAYMENT_REJECTED' } : {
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
    if (refund && failedAttempt && !known) {
      await tx.pendingRefund.upsert({
        where: { stripeRefundId: refund.id }, update: {},
        create: { stripeRefundId: refund.id, paymentIntentId: paymentIntent, subjectKind: subject.kind, subjectId: subject.id, eventId: subject.eventId, status: outcome === 'succeeded' ? 'SUCCEEDED' : outcome === 'pending' ? 'PENDING' : 'FAILED', lastError: privacySafe ? (outcome === 'failed' ? 'refund_failed' : null) : refund.failure_reason ?? null, resolvedAt: outcome === 'succeeded' ? new Date() : null },
      });
      if (outcome === 'pending' && await settlePendingRefundFromTerminalDelivery(refund.id, tx)) {
        const settled = await tx.pendingRefund.findUnique({ where: { stripeRefundId: refund.id }, select: { status: true } });
        if (settled?.status === 'SUCCEEDED') outcome = 'succeeded';
        else if (settled?.status === 'FAILED') outcome = 'failed';
      }
    }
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
        stripePaymentId: paymentIntent, sessionId: session.id,
        ...(currentPayload && typeof currentPayload === 'object' && !Array.isArray(currentPayload) ? currentPayload : {}),
        ...(refund && stripeObjectId(refund.id, 're') ? { stripeRefundId: stripeObjectId(refund.id, 're') } : {}),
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
  let refundReturned = false;
  try {
    const refund = await stripe.refunds.create(
      { payment_intent: paymentIntent },
      { idempotencyKey: `conference-os-refund-${idempotencyScope}` }
    );
    if (privacySafe && !stripeObjectId(refund.id, 're')) throw new Error('Refund identity invalid');
    refundReturned = true;
    // Stripe Refund.status: succeeded | pending | requires_action | failed |
    // canceled. Only failed/canceled means the money did NOT start coming back.
    if (refund.status === 'failed' || refund.status === 'canceled') {
      log.error('Stripe rejected the refund for a captured payment', undefined, privacySafe ? { code: 'ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED', refundStatus: refund.status } : {
        code: 'ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED',
        sessionId: session.id,
        paymentIntent,
        refundId: refund.id,
        refundStatus: refund.status,
      });
      await persistPendingRefund({
        stripeRefundId: refund.id,
        paymentIntentId: paymentIntent,
        subject, privacySafe,
        status: 'FAILED',
        lastError: privacySafe ? 'refund_failed' : refund.failure_reason ?? null,
      });
      return reconcileOutcome('failed', refund);
    }
    const outcome: RefundOutcome =
      refund.status === 'succeeded' ? 'succeeded' : 'pending';
    log.info('Refund initiated for rejected captured payment', privacySafe ? { code: 'ERR_PAY_LOG_CAPTURED_PAYMENT_REJECTED', refundStatus: outcome } : {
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
        subject, privacySafe,
        status: 'PENDING',
      });
      const resolvedOutcome = await closeOutIfAlreadyResolved(refund, privacySafe);
      if (resolvedOutcome) {
        return reconcileOutcome(resolvedOutcome, refund);
      }
    }
    return reconcileOutcome(outcome, refund);
  } catch (err) {
    // A persistence failure after a provider response must retry; it must not
    // be recorded as a failed refund creation or overwrite the known outcome.
    if (refundReturned) throw err;
    log.error('Failed to create refund for a captured payment', privacySafe ? undefined : err, privacySafe ? { code: 'ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED' } : {
      code: 'ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED',
      sessionId: session.id,
      paymentIntent,
    });
    return reconcileOutcome('failed');
  }
}
