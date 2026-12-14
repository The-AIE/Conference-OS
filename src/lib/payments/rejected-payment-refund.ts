/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type Stripe from 'stripe';
import { z } from 'zod';
import { INVOICE_REFUND_DELAYS, invoiceRefundReason, validInvoiceCaptureTime } from '@/lib/payments/invoice-lifecycle';
import type { DomainEvent, Prisma } from '@prisma/client';
import { runInventoryTransactionWithClient } from '@/app/(public)/events/[eventSlug]/register/inventory-core';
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
  subject: RefundReconciliationSubject,
  capture?: { capturedAt: number },
): Promise<RefundOutcome> {
  if (capture) return refundInvoiceCapture(session, subject, capture.capturedAt);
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
        stripePaymentId: paymentIntent, sessionId: session.id,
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
      return reconcileOutcome('failed', refund);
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
        return reconcileOutcome(resolvedOutcome, refund);
      }
    }
    return reconcileOutcome(outcome, refund);
  } catch (err) {
    // A persistence failure after a provider response must retry; it must not
    // be recorded as a failed refund creation or overwrite the known outcome.
    if (refundReturned) throw err;
    log.error('Failed to create refund for a captured payment', err, {
      code: 'ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED',
      sessionId: session.id,
      paymentIntent,
    });
    return reconcileOutcome('failed');
  }
}


/** Invoice refunds own a durable capture/attempt key before calling the provider. */
async function refundInvoiceCapture(session: Stripe.Checkout.Session, subject: RefundReconciliationSubject, capturedAt: number): Promise<RefundOutcome> {
  const paymentIntent = paymentIntentId(session);
  if (!paymentIntent) throw new Error('Invoice capture identity is required');
  const scope = `ticket-invoice-${session.id}-${paymentIntent}`;
  const activityKey = rejectedActivityKey(`${ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected}:${subject.kind === 'GROUP_ORDER' ? 'group:' : ''}${subject.id}`, false, paymentIntent);
  const id = activityRowId(subject.eventId, ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected, activityKey);
  const delays = INVOICE_REFUND_DELAYS;
  const retryLimit = 3;
  const expired = () => !validInvoiceCaptureTime(capturedAt) || Date.now() >= (capturedAt + 7 * 86400) * 1000;
  const uncertainMarkers = { eventId: subject.eventId, subjectKind: subject.kind, subjectId: subject.id, paymentIntentId: paymentIntent, stripeRefundId: { startsWith: 'uncreated:' } };
  const object = (value: Prisma.JsonValue | undefined) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  // No raw provider response or metadata enters operational evidence. The subject identity is the
  // existing private activity contract; fixed disposition and reason carry the operational state.
  const write = async (tx: Prisma.TransactionClient, state: Prisma.JsonObject) => {
    await reconcileActivityRow({ id, eventId: subject.eventId, name: ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected,
      actorType: 'SYSTEM', dispatchedAt: new Date(), payload: {
        idempotencyKey: activityKey, eventId: subject.eventId, sessionId: session.id, stripePaymentId: paymentIntent,
        subjectKind: subject.kind === 'GROUP_ORDER' ? 'group_order' : 'registration', subjectId: subject.id,
        ...(subject.kind === 'REGISTRATION' ? { registrationId: subject.id, paidAmountCents: session.amount_total } : { groupOrderId: subject.id }),
        capturedAt, captureAmountCents: session.amount_total, ...state, reason: invoiceRefundReason.parse(state.reason ?? subject.reason),
        code: state.refundStatus === 'failed' ? 'ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED' : 'ERR_PAY_LOG_CAPTURED_PAYMENT_REJECTED',
        summary: capturedPaymentRejectedSummary(subject.kind === 'GROUP_ORDER' ? 'group order' : 'registration', state.refundStatus as RefundOutcome),
      },
    }, tx);
  };
  const claim = await runInventoryTransactionWithClient(prisma, async tx => {
    // Row locks also serialize the first insert. Hash collisions only serialize unrelated captures.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))`;
    const state = object((await tx.domainEvent.findUnique({ where: { id }, select: { payload: true } }))?.payload);
    const success = await tx.pendingRefund.findFirst({ where: { eventId: subject.eventId, subjectKind: subject.kind, subjectId: subject.id, paymentIntentId: paymentIntent, status: 'SUCCEEDED' } });
    if (state.refundStatus === 'succeeded' || success) { await tx.pendingRefund.deleteMany({ where: uncertainMarkers }); await write(tx, { ...state, refundStatus: 'succeeded' }); return { stop: 'succeeded' as RefundOutcome }; }
    const decision = await tx.auditLog.findUnique({ where: { id: `stripe-invoice-rejected:${session.id}:${paymentIntent}` } });
    if ((decision?.diff as Prisma.JsonObject | null)?.disposition === 'manual_review') { await write(tx, { ...state, refundStatus: 'failed', disposition: 'manual_review' }); return { stop: 'failed' as RefundOutcome }; }
    if (state.disposition === 'manual_review') return { stop: 'failed' as RefundOutcome };
    let attempt = typeof state.refundAttempt === 'number' ? state.refundAttempt : 0;
    if (state.refundStatus === 'failed' && state.stripeRefundId && !expired() && attempt < retryLimit) {
      if (typeof state.retryAt !== 'number' || Date.now() < state.retryAt) return { stop: 'failed' as RefundOutcome };
      attempt++;
    }
    const next: Prisma.JsonObject = { ...state, refundAttempt: attempt, refundIdempotencyScope: `${scope}-attempt-${attempt}`,
      ...(attempt !== state.refundAttempt || !state.stripeRefundId
        ? { refundStatus: 'pending', stripeRefundId: null, retryAt: Date.now() + 5 * 60_000 }
        : { refundStatus: state.refundStatus }) };
    await write(tx, next);
    return { attempt, scope: next.refundIdempotencyScope, state: next };
  });
  if ('stop' in claim) return claim.stop!;
  const finish = async (outcome: RefundOutcome, refund?: Stripe.Refund, manual = false): Promise<RefundOutcome> => runInventoryTransactionWithClient(prisma, async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))`;
    const state = object((await tx.domainEvent.findUnique({ where: { id }, select: { payload: true } }))?.payload);
    if (state.refundStatus === 'succeeded') return 'succeeded';
    // A late response from an older failed attempt cannot replace a newer attempt's outcome.
    if (state.refundAttempt !== claim.attempt) return state.refundStatus as RefundOutcome;
    const known = await tx.pendingRefund.findFirst({ where: { eventId: subject.eventId, subjectKind: subject.kind, subjectId: subject.id, paymentIntentId: paymentIntent, status: 'SUCCEEDED' } });
    const trackedId = refund?.id ?? (typeof state.stripeRefundId === 'string' ? state.stripeRefundId : null);
    const resolved = trackedId ? await tx.pendingRefund.findUnique({ where: { stripeRefundId: trackedId } }) : null;
    if (!refund && state.stripeRefundId) {
      outcome = resolved?.status === 'PENDING' ? 'pending' : 'failed';
      if (outcome === 'pending') manual = false;
      else if (expired() || !resolved) manual = true;
    }
    if (known) outcome = 'succeeded';
    else if (resolved?.status === 'FAILED' && outcome === 'pending') outcome = 'failed';
    const failed = outcome === 'failed' && !!refund;
    await write(tx, { ...state, refundStatus: outcome,
      ...(refund ? { stripeRefundId: refund.id } : {}),
      ...(failed ? { retryAt: state.stripeRefundId === refund.id && state.refundStatus === 'failed' && typeof state.retryAt === 'number' ? state.retryAt : Date.now() + (delays[claim.attempt!] ?? 0) } : {}),
      ...(refund && outcome === 'pending' ? { retryAt: null } : {}),
      ...(!refund && !state.stripeRefundId && !manual ? { retryAt: Date.now() + 5 * 60_000 } : {}),
      ...(manual || (failed && (claim.attempt! >= retryLimit || expired())) ? { disposition: 'manual_review' } : {}),
    });
    if (refund && outcome !== 'succeeded') await tx.pendingRefund.upsert({ where: { stripeRefundId: refund.id }, update: {}, create: {
      stripeRefundId: refund.id, paymentIntentId: paymentIntent, subjectKind: subject.kind, subjectId: subject.id, eventId: subject.eventId,
      status: outcome === 'pending' ? 'PENDING' : 'FAILED', lastError: outcome === 'failed' ? 'Invoice refund failed; bounded retry or manual review is required.' : null,
    } });
    if (refund && outcome === 'failed') await tx.pendingRefund.updateMany({ where: { stripeRefundId: refund.id, status: 'PENDING' }, data: { status: 'FAILED', lastError: 'Invoice refund failed; bounded retry or manual review is required.' } });
    const marker = `uncreated:${claim.scope}`;
    if (refund || outcome === 'succeeded') await tx.pendingRefund.deleteMany({ where: uncertainMarkers });
    else if (!manual && !state.stripeRefundId) await tx.pendingRefund.upsert({ where: { stripeRefundId: marker }, update: {}, create: {
      stripeRefundId: marker, paymentIntentId: paymentIntent, subjectKind: subject.kind, subjectId: subject.id, eventId: subject.eventId, status: 'FAILED',
      lastError: 'Invoice refund creation is unconfirmed; replay the captured-payment event.',
    } });
    if (outcome === 'succeeded' && refund) {
      await tx.pendingRefund.updateMany({ where: { eventId: subject.eventId, paymentIntentId: paymentIntent, stripeRefundId: refund?.id }, data: { status: 'SUCCEEDED', lastError: null, resolvedAt: new Date() } });
    }
    return outcome;
  });
  let refund: Stripe.Refund;
  try {
    // Recover even a historical response lost before any local write. Never probe an
    // invoice-scoped idempotency key: a different capture may own it.
    const previous = await stripe.refunds.list({ payment_intent: paymentIntent, limit: 100 });
    if (previous.has_more || previous.data.some(row => paymentIntentId({ payment_intent: row.payment_intent } as Stripe.Checkout.Session) !== paymentIntent || row.amount !== session.amount_total)) return finish('failed', undefined, true);
    const successful = previous.data.find(row => row.status === 'succeeded');
    const pending = previous.data.find(row => row.status === 'pending' || row.status === 'requires_action');
    const historicalFailed = claim.attempt === 0 && !claim.state?.stripeRefundId ? previous.data.find(row => row.status === 'failed' || row.status === 'canceled') : undefined;
    const known = typeof claim.state?.stripeRefundId === 'string' ? previous.data.find(row => row.id === claim.state.stripeRefundId) : undefined;
    if (!successful && !pending && !known && !historicalFailed && (claim.state?.stripeRefundId || expired() || claim.attempt! > retryLimit)) return finish('failed', undefined, true);
    refund = successful ?? pending ?? known ?? historicalFailed ?? await stripe.refunds.create({ payment_intent: paymentIntent }, { idempotencyKey: `conference-os-refund-${claim.scope}` });
    if (paymentIntentId({ payment_intent: refund.payment_intent } as Stripe.Checkout.Session) !== paymentIntent || refund.amount !== session.amount_total) return finish('failed', undefined, true);
  } catch {
    // Unknown transport outcomes keep the claimed attempt and key; provider text is private.
    return finish('failed', undefined, expired());
  }
  const outcome = await finish(refund.status === 'succeeded' ? 'succeeded' : refund.status === 'failed' || refund.status === 'canceled' ? 'failed' : 'pending', refund);
  if (outcome !== 'pending') return outcome;
  // Persist first: a terminal webhook that preceded the row is recovered outside the transaction.
  try {
    const fresh = await stripe.refunds.retrieve(refund.id);
    if (fresh.id !== refund.id || paymentIntentId({ payment_intent: fresh.payment_intent } as Stripe.Checkout.Session) !== paymentIntent || fresh.amount !== session.amount_total) return outcome;
    if (fresh.status === 'succeeded' || fresh.status === 'failed' || fresh.status === 'canceled') return finish(fresh.status === 'succeeded' ? 'succeeded' : 'failed', fresh);
  } catch { /* The durable pending row remains available to the terminal webhook. */ }
  return outcome;
}


const retryState = z.object({
  sessionId: z.string().regex(/^in_[A-Za-z0-9_]+$/), stripePaymentId: z.string().regex(/^pi_[A-Za-z0-9_]+$/),
  subjectKind: z.enum(['registration', 'group_order']), subjectId: z.string().min(1), reason: invoiceRefundReason,
  capturedAt: z.number().optional(), captureAmountCents: z.number().int().positive().optional(),
  refundStatus: z.enum(['failed', 'pending']), refundIdempotencyScope: z.string().startsWith('ticket-invoice-'),
  disposition: z.string().optional(), retryAt: z.number().nullable().optional(), stripeRefundId: z.string().nullable().optional(),
});

/** Durable activity deadlines are scanned by the registered Inngest timer; replay shares the claim guard. */
export async function retryDueInvoiceRefunds() {
  if (!process.env.STRIPE_SECRET_KEY) return { attempted: 0 };
  let attempted = 0, cursor: string | undefined;
  for (;;) {
    const rows = await prisma.$queryRaw<DomainEvent[]>`
      SELECT * FROM "DomainEvent" WHERE name = ${ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected} AND "eventId" IS NOT NULL AND id > ${cursor ?? ''}
      AND COALESCE(payload->>'disposition', '') NOT IN ('manual_review', 'recovered') AND (NOT payload ? 'disposition' OR jsonb_typeof(payload->'disposition') = 'string')
      AND payload->>'refundStatus' IN ('failed', 'pending') AND payload->>'sessionId' ~ '^in_[A-Za-z0-9_]+$'
      AND payload->>'stripePaymentId' ~ '^pi_[A-Za-z0-9_]+$' AND payload->>'refundIdempotencyScope' LIKE 'ticket-invoice-%'
      AND payload->>'subjectKind' IN ('registration', 'group_order') AND jsonb_typeof(payload->'subjectId') = 'string' AND length(payload->>'subjectId') > 0
      AND (NOT payload ? 'capturedAt' OR jsonb_typeof(payload->'capturedAt') = 'number')
      AND (NOT payload ? 'captureAmountCents' OR (jsonb_typeof(payload->'captureAmountCents') = 'number' AND (payload->>'captureAmountCents') ~ '^[1-9][0-9]*$' AND payload->'captureAmountCents' <= '9007199254740991'::jsonb))
      AND (NOT payload ? 'stripeRefundId' OR jsonb_typeof(payload->'stripeRefundId') IN ('string', 'null'))
      AND ((jsonb_typeof(payload->'retryAt') = 'number' AND payload->'retryAt' <= to_jsonb(${Date.now()}::bigint))
        OR (payload->>'refundStatus' = 'pending' AND (NOT payload ? 'retryAt' OR payload->'retryAt' = 'null'::jsonb)))
      ORDER BY id ASC LIMIT 100`;
    for (const row of rows) {
      const parsed = retryState.safeParse(row.payload);
      if (!parsed.success || !row.eventId || parsed.data.disposition === 'manual_review') continue;
      const state = parsed.data;
      try {
        if (state.refundStatus === 'pending') {
          if (typeof state.retryAt === 'number' && state.retryAt > Date.now()) continue;
          // Provider-pending refunds belong to the terminal-webhook reconciliation path.
          if (state.stripeRefundId && (await prisma.pendingRefund.findUnique({ where: { stripeRefundId: state.stripeRefundId } }))?.status === 'PENDING') continue;
        }
        attempted++;
        if (state.capturedAt === undefined || state.captureAmountCents === undefined) {
          // Older activity payloads need canonical invoice evidence to recover capture time and amount.
          const { handleTicketInvoiceEvent } = await import('@/lib/payments/ticket-invoice');
          await handleTicketInvoiceEvent({ type: 'invoice.paid', data: { object: { id: state.sessionId } } }, { ...state, eventId: row.eventId });
          const key = `${ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected}:${state.subjectKind === 'group_order' ? 'group:' : ''}${state.subjectId}:${state.stripePaymentId}`;
          const ownerId = activityRowId(row.eventId, row.name, key), owner = await prisma.domainEvent.findUnique({ where: { id: ownerId } });
          const recovered = retryState.extend({ refundStatus: z.enum(['failed', 'pending', 'succeeded']) }).safeParse(owner?.payload);
          const linked = recovered.success && owner?.eventId === row.eventId && recovered.data.sessionId === state.sessionId && recovered.data.stripePaymentId === state.stripePaymentId && recovered.data.subjectId === state.subjectId && recovered.data.subjectKind === state.subjectKind && recovered.data.capturedAt !== undefined && recovered.data.captureAmountCents !== undefined;
          await prisma.domainEvent.updateMany({ where: { id: row.id, payload: { equals: row.payload as Prisma.InputJsonObject } }, data: { payload: { ...row.payload as object,
            ...(linked ? { disposition: 'recovered', recoveredActivityId: ownerId } : { disposition: 'manual_review', retryReason: 'invoice_refund_sweep_retry' }) } } });
          continue;
        }
        await refundInvoiceCapture({ id: state.sessionId, payment_intent: state.stripePaymentId, amount_total: state.captureAmountCents } as Stripe.Checkout.Session,
          { kind: state.subjectKind === 'group_order' ? 'GROUP_ORDER' : 'REGISTRATION', id: state.subjectId, eventId: row.eventId, reason: state.reason }, state.capturedAt);
      } catch {
        // Bound transient sweep failures without emitting provider text or identities.
        try {
          const prior = row.payload as Prisma.JsonObject, sweepAttempt = (typeof prior.sweepAttempt === 'number' ? prior.sweepAttempt : 0) + 1;
          await prisma.domainEvent.updateMany({ where: { id: row.id, payload: { equals: row.payload as Prisma.InputJsonObject } },
            data: { payload: { ...row.payload as object, retryReason: 'invoice_refund_sweep_retry', retryAt: Date.now() + 5 * 60_000, sweepAttempt, ...(sweepAttempt >= 4 ? { disposition: 'manual_review' } : {}) } } });
        } catch { /* A database outage leaves the existing durable claim/deadline for recovery. */ }
        log.warn('Invoice refund sweep row requires retry or manual review', { code: 'ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED' });
      }
    }
    if (rows.length < 100) return { attempted };
    cursor = rows[rows.length - 1].id;
  }
}
