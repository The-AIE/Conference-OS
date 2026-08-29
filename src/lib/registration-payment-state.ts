/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1293 payment-state machine for external Stripe refunds and disputes.
 *
 * Invariants (spec-gate formal-invariant rung — binding AC):
 *   I1 No valid ticket without held money
 *   I2 Partial refunds never silently degrade
 *   I3 Dispute freezes, never deletes
 *   I4 Idempotent replay (keyed on Stripe event id)
 *   I5 Out-of-order safety (fetch current Stripe object)
 *   I6 Unknown events are ignored loudly
 *   I7 Every transition writes an audit with the Stripe event id
 *
 * Full refunds land CANCELLED — that is the existing refund-equivalent
 * status used by the in-app bulk refund tool. DISPUTED is the additive
 * freeze state: inventory stays occupied, check-in/transfer/outbound
 * ticket actions are refused, and closure restores or finalizes.
 */

import type { Prisma, RegistrationStatus } from '@prisma/client';
import {
  ACTIVITY_EVENT_NAMES,
  activityRowId,
  buildActivityPayload,
  capturedPaymentRejectedSummary,
} from '@/lib/activity-write';
import { reconcileActivityRow } from '@/lib/activity-write-server';
import { prisma } from '@/lib/db';
import { stripe } from '@/lib/stripe';
import { withIdempotency, type IdempotencyStore } from '@/lib/idempotency';
import { createLogger } from '@/lib/logger';

const log = createLogger('stripe-payment-lifecycle');

export const STRIPE_WEBHOOK_IDEMPOTENCY_SCOPE = 'stripe.webhook.event';

export const CHECKOUT_STRIPE_EVENT_TYPES = [
  'checkout.session.completed',
  'checkout.session.expired',
  'payment_intent.payment_failed',
] as const;

export const PAYMENT_LIFECYCLE_EVENT_TYPES = [
  'charge.refunded',
  'refund.created',
  'refund.updated',
  'refund.failed',
  'charge.dispute.created',
  'charge.dispute.closed',
] as const;

export type PaymentLifecycleEventType =
  (typeof PAYMENT_LIFECYCLE_EVENT_TYPES)[number];

const LIFECYCLE_TYPE_SET = new Set<string>(PAYMENT_LIFECYCLE_EVENT_TYPES);
const KNOWN_TYPE_SET = new Set<string>([
  ...CHECKOUT_STRIPE_EVENT_TYPES,
  ...PAYMENT_LIFECYCLE_EVENT_TYPES,
]);

/** Paid statuses that still represent a held ticket. */
export const LIVE_PAID_STATUSES = [
  'CONFIRMED',
  'CHECKED_IN',
  'GROUP_RESERVED',
  'DISPUTED',
] as const satisfies readonly RegistrationStatus[];

const LIVE_PAID = new Set<string>(LIVE_PAID_STATUSES);

const OPEN_DISPUTE_STATUSES = new Set([
  'warning_needs_response',
  'warning_under_review',
  'needs_response',
  'under_review',
]);

const WON_DISPUTE_STATUSES = new Set(['won', 'warning_closed']);

export type CanonicalRefund = {
  id: string;
  amount: number;
  status: string;
  payment_intent: string | { id: string } | null;
  charge: string | { id: string } | null;
  metadata?: Record<string, string> | null;
  /** #1584: surfaced on the durable "manual refund required" signal. */
  failure_reason?: string | null;
};

export type CanonicalCharge = {
  id: string;
  amount: number;
  amount_refunded: number;
  refunded: boolean;
  payment_intent: string | { id: string } | null;
  disputed?: boolean;
  refunds?: { data: CanonicalRefund[] };
};

export type CanonicalDispute = {
  id: string;
  amount: number;
  status: string;
  charge: string | { id: string } | null;
  payment_intent: string | { id: string } | null;
};

export type StripeEventLike = {
  id: string;
  type: string;
  data: { object: unknown };
};

function eventObjectId(object: unknown): string | null {
  if (!object || typeof object !== 'object') return null;
  if (!('id' in object)) return null;
  return typeof object.id === 'string' ? object.id : null;
}

export type LiveRegistration = {
  id: string;
  eventId: string;
  status: RegistrationStatus;
  stripePaymentId: string | null;
  paidAmountCents: number | null;
};

export type PaymentAuditRecord = {
  action: string;
  entityId: string;
  diff: Record<string, unknown>;
};

export type PaymentStateStore = {
  findByPaymentIntent(paymentIntentId: string): Promise<LiveRegistration[]>;
  updateStatus(id: string, status: RegistrationStatus): Promise<void>;
  createAudit(entry: PaymentAuditRecord): Promise<void>;
  /**
   * Persist one status change and its audit row atomically. The live
   * Prisma store wraps both writes in a single `$transaction([...])`.
   * Idempotency marking stays outside this call (mark-after-work).
   */
  applyTransition(input: {
    id: string;
    status: RegistrationStatus;
    audit: PaymentAuditRecord;
  }): Promise<void>;
  findAudits(query: {
    entityId?: string;
    stripeEventId?: string;
    stripeRefundId?: string;
    stripeDisputeId?: string;
  }): Promise<PaymentAuditRecord[]>;
  /** #1584: the reject-and-refund (#1583) reconciliation record, if any. */
  findPendingRefund(
    stripeRefundId: string
  ): Promise<PendingRefundRecord | null>;
  /**
   * Atomically advances one still-PENDING record and terminalizes its
   * organizer-visible activity. Returns false when another delivery already
   * won the guarded transition.
   */
  resolvePendingRefund(input: {
    stripeRefundId: string;
    status: 'SUCCEEDED' | 'FAILED';
    lastError?: string | null;
  }): Promise<boolean>;
};

/** #1584: mirrors the `PendingRefund` Prisma model's shape. */
export type PendingRefundRecord = {
  stripeRefundId: string;
  subjectKind: 'REGISTRATION' | 'GROUP_ORDER';
  subjectId: string;
  eventId: string;
  status: 'PENDING' | 'SUCCEEDED' | 'FAILED';
  lastError?: string | null;
};

export type PendingRefundActivityRecord = {
  id: string;
  eventId: string;
  name: string;
  payload: Record<string, unknown>;
};

export type StripeCanonicalReader = {
  retrieveCharge(id: string): Promise<CanonicalCharge>;
  retrieveRefund(id: string): Promise<CanonicalRefund>;
  retrieveDispute(id: string): Promise<CanonicalDispute>;
};

export type PaymentLifecycleResult = {
  handled: boolean;
  replayed: boolean;
  transitions: Array<{
    registrationId: string;
    from: RegistrationStatus;
    to: RegistrationStatus;
  }>;
  audits: number;
};

export function isPaymentLifecycleEventType(
  type: string
): type is PaymentLifecycleEventType {
  return LIFECYCLE_TYPE_SET.has(type);
}

export function isKnownStripeWebhookEventType(type: string): boolean {
  return KNOWN_TYPE_SET.has(type);
}

export function stripeObjectId(
  value: string | { id: string } | null | undefined
): string | null {
  if (!value) return null;
  if (typeof value === 'string') return value;
  return value.id ?? null;
}

export function chargeIsFullyRefunded(charge: CanonicalCharge): boolean {
  if (charge.refunded) return true;
  return (
    Number.isInteger(charge.amount) &&
    Number.isInteger(charge.amount_refunded) &&
    charge.amount > 0 &&
    charge.amount_refunded >= charge.amount
  );
}

export function disputeIsOpen(status: string): boolean {
  return OPEN_DISPUTE_STATUSES.has(status);
}

export function disputeWasWon(status: string): boolean {
  return WON_DISPUTE_STATUSES.has(status);
}

function newestRefund(charge: CanonicalCharge): CanonicalRefund | null {
  const first = charge.refunds?.data?.[0];
  return first ?? null;
}

function refundIsFailed(refund: CanonicalRefund): boolean {
  return refund.status === 'failed' || refund.status === 'canceled';
}

function refundIsSucceeded(refund: CanonicalRefund): boolean {
  return refund.status === 'succeeded';
}

function buildPendingRefundTerminalActivity(
  pending: PendingRefundRecord,
  status: 'SUCCEEDED' | 'FAILED',
  lastError: string | null,
  resolvedAt: Date
): PendingRefundActivityRecord {
  const isGroup = pending.subjectKind === 'GROUP_ORDER';
  const subjectLabel = isGroup ? 'group order' : 'registration';
  const refundStatus = status === 'SUCCEEDED' ? 'succeeded' : 'failed';
  const name = ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected;
  const idempotencyKey = isGroup
    ? `${name}:group:${pending.subjectId}`
    : `${name}:${pending.subjectId}`;
  const payload = buildActivityPayload({
    summary: capturedPaymentRejectedSummary(subjectLabel, refundStatus),
    subject: {
      kind: isGroup ? 'group_order' : 'registration',
      id: pending.subjectId,
    },
    idempotencyKey,
    fields: {
      eventId: pending.eventId,
      ...(isGroup
        ? { groupOrderId: pending.subjectId }
        : { registrationId: pending.subjectId }),
      refundStatus,
      stripeRefundId: pending.stripeRefundId,
      refundFailureReason: status === 'FAILED' ? lastError : null,
      reconciledAt: resolvedAt.toISOString(),
      code:
        status === 'FAILED'
          ? 'ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED'
          : 'ERR_PAY_LOG_CAPTURED_PAYMENT_REJECTED',
    },
  });
  return {
    id: activityRowId(pending.eventId, name, idempotencyKey),
    eventId: pending.eventId,
    name,
    payload,
  };
}

export function createMemoryPaymentStateStore(
  initial: LiveRegistration[],
  initialPendingRefunds: PendingRefundRecord[] = []
): PaymentStateStore & {
  registrations: LiveRegistration[];
  audits: PaymentAuditRecord[];
  pendingRefunds: PendingRefundRecord[];
  refundActivities: PendingRefundActivityRecord[];
} {
  const registrations = initial.map((row) => ({ ...row }));
  const audits: PaymentAuditRecord[] = [];
  const pendingRefunds = initialPendingRefunds.map((row) => ({ ...row }));
  const refundActivities: PendingRefundActivityRecord[] = [];
  return {
    registrations,
    audits,
    pendingRefunds,
    refundActivities,
    async findPendingRefund(stripeRefundId) {
      const row = pendingRefunds.find(
        (item) => item.stripeRefundId === stripeRefundId
      );
      return row ? { ...row } : null;
    },
    async resolvePendingRefund({ stripeRefundId, status, lastError }) {
      const row = pendingRefunds.find(
        (item) => item.stripeRefundId === stripeRefundId
      );
      if (!row || row.status !== 'PENDING') return false;
      row.status = status;
      if (lastError !== undefined) row.lastError = lastError;
      refundActivities.push(
        buildPendingRefundTerminalActivity(
          row,
          status,
          lastError ?? null,
          new Date()
        )
      );
      return true;
    },
    async findByPaymentIntent(paymentIntentId) {
      return registrations.filter((row) => row.stripePaymentId === paymentIntentId);
    },
    async updateStatus(id, status) {
      const row = registrations.find((item) => item.id === id);
      if (row) row.status = status;
    },
    async createAudit(entry) {
      audits.push({
        action: entry.action,
        entityId: entry.entityId,
        diff: { ...entry.diff },
      });
    },
    async applyTransition({ id, status, audit }) {
      await this.createAudit(audit);
      await this.updateStatus(id, status);
    },
    async findAudits(query) {
      return audits.filter((entry) => {
        if (query.entityId && entry.entityId !== query.entityId) return false;
        if (
          query.stripeEventId &&
          entry.diff.stripeEventId !== query.stripeEventId
        ) {
          return false;
        }
        if (
          query.stripeRefundId &&
          entry.diff.stripeRefundId !== query.stripeRefundId
        ) {
          return false;
        }
        if (
          query.stripeDisputeId &&
          entry.diff.stripeDisputeId !== query.stripeDisputeId
        ) {
          return false;
        }
        return true;
      });
    },
  };
}

function asCanonicalRefund(refund: {
  id: string;
  amount: number;
  status?: string | null;
  payment_intent?: string | { id: string } | null;
  charge?: string | { id: string } | null;
  metadata?: Record<string, string> | null;
  failure_reason?: string | null;
}): CanonicalRefund {
  return {
    id: refund.id,
    amount: refund.amount,
    status: refund.status ?? 'unknown',
    payment_intent: refund.payment_intent ?? null,
    charge: refund.charge ?? null,
    metadata: refund.metadata ?? null,
    failure_reason: refund.failure_reason ?? null,
  };
}

function auditLogCreateData(entry: PaymentAuditRecord) {
  return {
    actorType: 'SYSTEM' as const,
    actorId: `stripe:${String(entry.diff.stripeEventId ?? 'unknown')}`,
    action: entry.action,
    entityType: 'Registration',
    entityId: entry.entityId,
    diff: entry.diff as Prisma.InputJsonValue,
  };
}

export function createPrismaPaymentStateStore(): PaymentStateStore {
  return {
    async findPendingRefund(stripeRefundId) {
      const row = await prisma.pendingRefund.findUnique({
        where: { stripeRefundId },
        select: {
          stripeRefundId: true,
          subjectKind: true,
          subjectId: true,
          eventId: true,
          status: true,
        },
      });
      return row;
    },
    async resolvePendingRefund({ stripeRefundId, status, lastError }) {
      const resolvedAt = new Date();
      return prisma.$transaction(async (tx) => {
        const pending = await tx.pendingRefund.findUnique({
          where: { stripeRefundId },
          select: {
            stripeRefundId: true,
            subjectKind: true,
            subjectId: true,
            eventId: true,
            status: true,
          },
        });
        if (!pending || pending.status !== 'PENDING') return false;

        // The status transition and feed activity are one durable unit. The
        // guarded update elects exactly one concurrent webhook delivery to
        // perform the terminal activity write.
        const advanced = await tx.pendingRefund.updateMany({
          where: { stripeRefundId, status: 'PENDING' },
          data: {
            status,
            lastError: lastError ?? null,
            resolvedAt,
          },
        });
        if (advanced.count !== 1) return false;

        const terminal = buildPendingRefundTerminalActivity(
          pending,
          status,
          lastError ?? null,
          resolvedAt
        );
        await reconcileActivityRow(
          {
            ...terminal,
            actorType: 'SYSTEM',
            dispatchedAt: resolvedAt,
          },
          tx
        );
        return true;
      });
    },
    async findByPaymentIntent(paymentIntentId) {
      return prisma.registration.findMany({
        where: { stripePaymentId: paymentIntentId },
        select: {
          id: true,
          eventId: true,
          status: true,
          stripePaymentId: true,
          paidAmountCents: true,
        },
      });
    },
    async updateStatus(id, status) {
      await prisma.registration.update({
        where: { id },
        data: { status },
      });
    },
    async createAudit(entry) {
      await prisma.auditLog.create({
        data: auditLogCreateData(entry),
      });
    },
    async applyTransition({ id, status, audit }) {
      // Array form: both writes are known up front (no read-then-write).
      // A crash or audit-create failure rolls the status update back with it.
      await prisma.$transaction([
        prisma.registration.update({
          where: { id },
          data: { status },
        }),
        prisma.auditLog.create({
          data: auditLogCreateData(audit),
        }),
      ]);
    },
    async findAudits(query) {
      const rows = await prisma.auditLog.findMany({
        where: {
          entityType: 'Registration',
          ...(query.entityId ? { entityId: query.entityId } : {}),
          action: {
            in: [
              'registration.external_refund',
              'registration.partial_refund',
              'registration.refund_unmapped',
              'registration.refund_failed',
              'registration.dispute_opened',
              'registration.dispute_closed',
            ],
          },
        },
        select: { action: true, entityId: true, diff: true },
      });
      return rows
        .map((row) => ({
          action: row.action,
          entityId: row.entityId,
          diff:
            row.diff && typeof row.diff === 'object' && !Array.isArray(row.diff)
              ? (row.diff as Record<string, unknown>)
              : {},
        }))
        .filter((entry) => {
          if (
            query.stripeEventId &&
            entry.diff.stripeEventId !== query.stripeEventId
          ) {
            return false;
          }
          if (
            query.stripeRefundId &&
            entry.diff.stripeRefundId !== query.stripeRefundId
          ) {
            return false;
          }
          if (
            query.stripeDisputeId &&
            entry.diff.stripeDisputeId !== query.stripeDisputeId
          ) {
            return false;
          }
          return true;
        });
    },
  };
}

export function createStripeCanonicalReader(): StripeCanonicalReader {
  return {
    async retrieveCharge(id) {
      const charge = await stripe.charges.retrieve(id);
      return {
        id: charge.id,
        amount: charge.amount,
        amount_refunded: charge.amount_refunded,
        refunded: charge.refunded,
        payment_intent: charge.payment_intent,
        disputed: charge.disputed,
        refunds: charge.refunds
          ? { data: charge.refunds.data.map(asCanonicalRefund) }
          : undefined,
      };
    },
    async retrieveRefund(id) {
      return asCanonicalRefund(await stripe.refunds.retrieve(id));
    },
    async retrieveDispute(id) {
      const dispute = await stripe.disputes.retrieve(id);
      return {
        id: dispute.id,
        amount: dispute.amount,
        status: dispute.status,
        charge: dispute.charge,
        payment_intent: dispute.payment_intent,
      };
    },
  };
}

type ApplyContext = {
  event: StripeEventLike;
  store: PaymentStateStore;
  transitions: PaymentLifecycleResult['transitions'];
};

function auditRecord(
  ctx: ApplyContext,
  entry: {
    action: string;
    registration: LiveRegistration;
    to: RegistrationStatus;
    extra?: Record<string, unknown>;
  }
): PaymentAuditRecord {
  return {
    action: entry.action,
    entityId: entry.registration.id,
    diff: {
      stripeEventId: ctx.event.id,
      stripeEventType: ctx.event.type,
      previousStatus: entry.registration.status,
      status: entry.to,
      eventId: entry.registration.eventId,
      stripePaymentId: entry.registration.stripePaymentId,
      source: 'external',
      ...entry.extra,
    },
  };
}

async function writeAudit(
  ctx: ApplyContext,
  entry: {
    action: string;
    registration: LiveRegistration;
    to: RegistrationStatus;
    extra?: Record<string, unknown>;
  }
): Promise<void> {
  await ctx.store.createAudit(auditRecord(ctx, entry));
}

async function transition(
  ctx: ApplyContext,
  registration: LiveRegistration,
  to: RegistrationStatus,
  action: string,
  extra?: Record<string, unknown>
): Promise<void> {
  if (registration.status === to) {
    return;
  }
  const from = registration.status;
  await ctx.store.applyTransition({
    id: registration.id,
    status: to,
    audit: auditRecord(ctx, { action, registration, to, extra }),
  });
  registration.status = to;
  ctx.transitions.push({
    registrationId: registration.id,
    from,
    to,
  });
}

function mapPartialRefundTarget(
  live: LiveRegistration[],
  refund: CanonicalRefund
):
  | { kind: 'seat'; registration: LiveRegistration }
  | { kind: 'unmapped'; reason: string } {
  const metadataId = refund.metadata?.registrationId?.trim();
  if (metadataId) {
    const match = live.find((row) => row.id === metadataId);
    if (match) return { kind: 'seat', registration: match };
    return {
      kind: 'unmapped',
      reason: `refund metadata.registrationId=${metadataId} did not match a live seat`,
    };
  }

  const amountMatches = live.filter(
    (row) =>
      typeof row.paidAmountCents === 'number' &&
      row.paidAmountCents === refund.amount
  );
  if (amountMatches.length === 1) {
    return { kind: 'seat', registration: amountMatches[0] };
  }
  if (amountMatches.length > 1) {
    return {
      kind: 'unmapped',
      reason: `ambiguous amount match (${refund.amount} cents hit ${amountMatches.length} seats)`,
    };
  }
  return {
    kind: 'unmapped',
    reason: `no unique seat match for refund ${refund.id} amount ${refund.amount}`,
  };
}

async function restoreIfThisRefundCancelled(
  ctx: ApplyContext,
  refund: CanonicalRefund,
  charge: CanonicalCharge | null
): Promise<void> {
  if (charge && chargeIsFullyRefunded(charge)) return;
  const applied = await ctx.store.findAudits({ stripeRefundId: refund.id });
  const cancelledByThis = applied.filter(
    (entry) => entry.diff.status === 'CANCELLED'
  );
  for (const entry of cancelledByThis) {
    const previous =
      typeof entry.diff.previousStatus === 'string'
        ? (entry.diff.previousStatus as RegistrationStatus)
        : 'CONFIRMED';
    const restoreTo =
      previous === 'CANCELLED' || previous === 'DISPUTED'
        ? 'CONFIRMED'
        : previous;
    const current = (
      await ctx.store.findByPaymentIntent(
        stripeObjectId(refund.payment_intent) ?? ''
      )
    ).find((row) => row.id === entry.entityId);
    if (!current || current.status !== 'CANCELLED') continue;
    await transition(ctx, current, restoreTo, 'registration.refund_failed', {
      stripeRefundId: refund.id,
      refundStatus: refund.status,
      amountCents: refund.amount,
    });
  }
}

/**
 * #1584: close out a reject-and-refund (#1583) reconciliation record.
 * This is a clean, independent addition -- it returns before ANY of
 * applyRefundState's existing LIVE_PAID / restoreIfThisRefundCancelled
 * logic (I1-I7) ever runs, because a #1583-initiated refund's registration
 * is already CANCELLED by the time this event arrives and would otherwise
 * be invisible to all of that logic (see the #1584 schema comment).
 */
async function resolvePendingRefundIfNeeded(
  ctx: ApplyContext,
  refund: CanonicalRefund
): Promise<boolean> {
  const pending = await ctx.store.findPendingRefund(refund.id);
  if (!pending) return false;
  if (pending.status !== 'PENDING') {
    // Already resolved by an earlier delivery of this or another event --
    // redelivery-safe no-op, on top of the outer withIdempotency(event.id).
    return true;
  }
  if (refundIsSucceeded(refund)) {
    const resolved = await ctx.store.resolvePendingRefund({
      stripeRefundId: refund.id,
      status: 'SUCCEEDED',
    });
    if (!resolved) return true;
    log.info('Pending refund resolved: succeeded', {
      code: 'PAY_PENDING_REFUND_RESOLVED',
      stripeEventId: ctx.event.id,
      stripeRefundId: refund.id,
      subjectKind: pending.subjectKind,
      subjectId: pending.subjectId,
      eventId: pending.eventId,
    });
    return true;
  }
  if (refundIsFailed(refund)) {
    const resolved = await ctx.store.resolvePendingRefund({
      stripeRefundId: refund.id,
      status: 'FAILED',
      lastError: refund.failure_reason ?? null,
    });
    if (!resolved) return true;
    log.error(
      'Pending refund resolved: FAILED — manual reconciliation required',
      undefined,
      {
        code: 'ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED',
        stripeEventId: ctx.event.id,
        stripeRefundId: refund.id,
        subjectKind: pending.subjectKind,
        subjectId: pending.subjectId,
        eventId: pending.eventId,
        failureReason: refund.failure_reason ?? undefined,
      }
    );
    return true;
  }
  // Still pending/requires_action -- nothing to resolve yet; wait for the
  // next refund.updated delivery.
  return true;
}

async function applyRefundState(
  ctx: ApplyContext,
  charge: CanonicalCharge | null,
  refund: CanonicalRefund | null
): Promise<void> {
  if (refund && (await resolvePendingRefundIfNeeded(ctx, refund))) return;

  const paymentIntentId =
    stripeObjectId(charge?.payment_intent) ??
    stripeObjectId(refund?.payment_intent);
  if (!paymentIntentId) {
    log.warn('Refund/charge event missing payment_intent', {
      stripeEventId: ctx.event.id,
      chargeId: charge?.id,
      refundId: refund?.id,
    });
    return;
  }

  const registrations = await ctx.store.findByPaymentIntent(paymentIntentId);
  if (registrations.length === 0) {
    log.warn('No registrations for Stripe payment intent', {
      code: 'PAY_EXTERNAL_REFUND',
      stripeEventId: ctx.event.id,
      paymentIntentId,
    });
    return;
  }

  if (refund && refundIsFailed(refund)) {
    await restoreIfThisRefundCancelled(ctx, refund, charge);
    return;
  }

  const live = registrations.filter((row) => LIVE_PAID.has(row.status));
  if (live.length === 0) return;

  if (refund && (await ctx.store.findAudits({ stripeRefundId: refund.id })).length > 0) {
    if (charge && chargeIsFullyRefunded(charge)) {
      for (const row of live) {
        if (row.status === 'DISPUTED') continue;
        await transition(ctx, row, 'CANCELLED', 'registration.external_refund', {
          stripeRefundId: refund.id,
          stripeChargeId: charge.id,
          amountCents: refund.amount,
          amountRefundedOnCharge: charge.amount_refunded,
        });
      }
    }
    return;
  }

  if (charge && chargeIsFullyRefunded(charge)) {
    for (const row of live) {
      if (row.status === 'DISPUTED') {
        await writeAudit(ctx, {
          action: 'registration.external_refund',
          registration: row,
          to: 'DISPUTED',
          extra: {
            stripeRefundId: refund?.id,
            stripeChargeId: charge.id,
            amountCents: refund?.amount ?? charge.amount_refunded,
            amountRefundedOnCharge: charge.amount_refunded,
            frozen: true,
          },
        });
        continue;
      }
      await transition(ctx, row, 'CANCELLED', 'registration.external_refund', {
        stripeRefundId: refund?.id,
        stripeChargeId: charge.id,
        amountCents: refund?.amount ?? charge.amount_refunded,
        amountRefundedOnCharge: charge.amount_refunded,
      });
    }
    return;
  }

  if (!refund || !refundIsSucceeded(refund)) {
    return;
  }

  if (live.length === 1) {
    const row = live[0];
    const paid = row.paidAmountCents;
    const becomesFull =
      typeof paid === 'number' && paid > 0 && refund.amount >= paid;
    if (becomesFull && row.status !== 'DISPUTED') {
      await transition(ctx, row, 'CANCELLED', 'registration.external_refund', {
        stripeRefundId: refund.id,
        stripeChargeId: charge?.id,
        amountCents: refund.amount,
        amountRefundedOnCharge: charge?.amount_refunded ?? refund.amount,
      });
      return;
    }
    await writeAudit(ctx, {
      action: 'registration.partial_refund',
      registration: row,
      to: row.status,
      extra: {
        stripeRefundId: refund.id,
        stripeChargeId: charge?.id,
        amountCents: refund.amount,
        amountRefundedOnCharge: charge?.amount_refunded ?? refund.amount,
      },
    });
    return;
  }

  const mapped = mapPartialRefundTarget(live, refund);
  if (mapped.kind === 'unmapped') {
    log.error(
      'External partial refund could not be mapped to a seat — no status change',
      undefined,
      {
        code: 'PAY_REFUND_UNMAPPED',
        stripeEventId: ctx.event.id,
        paymentIntentId,
        refundId: refund.id,
        amountCents: refund.amount,
        reason: mapped.reason,
        liveRegistrationIds: live.map((row) => row.id),
      }
    );
    await writeAudit(ctx, {
      action: 'registration.refund_unmapped',
      registration: live[0],
      to: live[0].status,
      extra: {
        stripeRefundId: refund.id,
        stripeChargeId: charge?.id,
        amountCents: refund.amount,
        reconciliationRequired: true,
        reason: mapped.reason,
        liveRegistrationIds: live.map((row) => row.id),
      },
    });
    return;
  }

  const seat = mapped.registration;
  const paid = seat.paidAmountCents;
  const becomesFull =
    typeof paid === 'number' && paid > 0 && refund.amount >= paid;
  if (becomesFull && seat.status !== 'DISPUTED') {
    await transition(ctx, seat, 'CANCELLED', 'registration.external_refund', {
      stripeRefundId: refund.id,
      stripeChargeId: charge?.id,
      amountCents: refund.amount,
      amountRefundedOnCharge: charge?.amount_refunded ?? refund.amount,
    });
    return;
  }
  await writeAudit(ctx, {
    action: 'registration.partial_refund',
    registration: seat,
    to: seat.status,
    extra: {
      stripeRefundId: refund.id,
      stripeChargeId: charge?.id,
      amountCents: refund.amount,
      amountRefundedOnCharge: charge?.amount_refunded ?? refund.amount,
    },
  });
}

async function applyDisputeState(
  ctx: ApplyContext,
  dispute: CanonicalDispute,
  charge: CanonicalCharge | null
): Promise<void> {
  const paymentIntentId =
    stripeObjectId(dispute.payment_intent) ??
    stripeObjectId(charge?.payment_intent);
  if (!paymentIntentId) {
    log.warn('Dispute event missing payment_intent', {
      stripeEventId: ctx.event.id,
      disputeId: dispute.id,
    });
    return;
  }

  const registrations = await ctx.store.findByPaymentIntent(paymentIntentId);
  if (registrations.length === 0) {
    log.warn('No registrations for disputed payment intent', {
      code: 'PAY_DISPUTE',
      stripeEventId: ctx.event.id,
      paymentIntentId,
      disputeId: dispute.id,
    });
    return;
  }

  const moneyHeld = !charge || !chargeIsFullyRefunded(charge);

  if (disputeIsOpen(dispute.status)) {
    log.error('Stripe dispute opened — registration frozen, not cancelled', undefined, {
      code: 'PAY_DISPUTE',
      stripeEventId: ctx.event.id,
      paymentIntentId,
      disputeId: dispute.id,
      disputeStatus: dispute.status,
      registrationIds: registrations.map((row) => row.id),
    });
    for (const row of registrations) {
      if (!LIVE_PAID.has(row.status) || row.status === 'DISPUTED') continue;
      await transition(ctx, row, 'DISPUTED', 'registration.dispute_opened', {
        stripeDisputeId: dispute.id,
        stripeChargeId: charge?.id,
        disputeStatus: dispute.status,
        amountCents: dispute.amount,
      });
    }
    return;
  }

  const restore = disputeWasWon(dispute.status) && moneyHeld;
  for (const row of registrations) {
    if (row.status === 'CANCELLED') continue;
    if (restore) {
      if (row.status !== 'DISPUTED') continue;
      const opened = await ctx.store.findAudits({
        entityId: row.id,
        stripeDisputeId: dispute.id,
      });
      const openedRow = opened.find(
        (entry) => entry.action === 'registration.dispute_opened'
      );
      const previous =
        typeof openedRow?.diff.previousStatus === 'string'
          ? (openedRow.diff.previousStatus as RegistrationStatus)
          : 'CONFIRMED';
      const restoreTo =
        previous === 'DISPUTED' || previous === 'CANCELLED'
          ? 'CONFIRMED'
          : previous;
      await transition(ctx, row, restoreTo, 'registration.dispute_closed', {
        stripeDisputeId: dispute.id,
        stripeChargeId: charge?.id,
        disputeStatus: dispute.status,
        amountCents: dispute.amount,
        outcome: 'won',
      });
      continue;
    }
    if (row.status === 'DISPUTED' || LIVE_PAID.has(row.status)) {
      await transition(ctx, row, 'CANCELLED', 'registration.dispute_closed', {
        stripeDisputeId: dispute.id,
        stripeChargeId: charge?.id,
        disputeStatus: dispute.status,
        amountCents: dispute.amount,
        outcome: disputeWasWon(dispute.status) ? 'won_but_money_gone' : 'lost',
      });
    }
  }
}

export async function handlePaymentLifecycleEvent(input: {
  event: StripeEventLike;
  store?: PaymentStateStore;
  stripe?: StripeCanonicalReader;
  idempotencyStore?: IdempotencyStore;
}): Promise<PaymentLifecycleResult> {
  if (!isPaymentLifecycleEventType(input.event.type)) {
    return { handled: false, replayed: false, transitions: [], audits: 0 };
  }

  const store = input.store ?? createPrismaPaymentStateStore();
  const reader = input.stripe ?? createStripeCanonicalReader();

  return withIdempotency(
    {
      scope: STRIPE_WEBHOOK_IDEMPOTENCY_SCOPE,
      key: input.event.id,
      payload: {
        type: input.event.type,
        objectId: eventObjectId(input.event.data.object),
      },
      ...(input.idempotencyStore ? { store: input.idempotencyStore } : {}),
    },
    async () => {
      const ctx: ApplyContext = {
        event: input.event,
        store,
        transitions: [],
      };
      const objectId = eventObjectId(input.event.data.object);
      if (!objectId) {
        log.warn('Lifecycle event missing object id', {
          stripeEventId: input.event.id,
          type: input.event.type,
        });
        return {
          handled: true,
          replayed: false,
          transitions: [],
          audits: 0,
        };
      }

      if (input.event.type === 'charge.refunded') {
        const charge = await reader.retrieveCharge(objectId);
        await applyRefundState(ctx, charge, newestRefund(charge));
      } else if (
        input.event.type === 'refund.created' ||
        input.event.type === 'refund.updated' ||
        input.event.type === 'refund.failed'
      ) {
        const refund = await reader.retrieveRefund(objectId);
        const chargeId = stripeObjectId(refund.charge);
        const charge = chargeId ? await reader.retrieveCharge(chargeId) : null;
        await applyRefundState(ctx, charge, refund);
      } else {
        const dispute = await reader.retrieveDispute(objectId);
        const chargeId = stripeObjectId(dispute.charge);
        const charge = chargeId ? await reader.retrieveCharge(chargeId) : null;
        await applyDisputeState(ctx, dispute, charge);
      }

      const audits = (await store.findAudits({ stripeEventId: input.event.id }))
        .length;
      return {
        handled: true,
        replayed: false,
        transitions: ctx.transitions,
        audits,
      };
    }
  );
}
