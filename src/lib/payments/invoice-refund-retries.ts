/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { Prisma } from '@prisma/client';
import { ACTIVITY_EVENT_NAMES, activityRowId, capturedPaymentRejectedSummary } from '@/lib/activity-write';
import { prisma } from '@/lib/db';
import { createLogger } from '@/lib/logger';
import { stripe } from '@/lib/stripe';
import { invoiceDueDateHoldsEnabled } from '@/lib/ticketing/invoice-due-holds';
import { captureId } from './invoice-capture-evidence';
import { paymentAuditData } from './payment-audit';
import { rejectedRefundScope } from './rejected-payment-refund';
import { readTerminalRefundStatus, settlePendingRefundFromTerminalDelivery } from './refund-terminal-delivery';
import { stripeObjectId } from './stripe-object-id';

const log = createLogger('invoice-refund-retries');

const PAGE_SIZE = 100;
const DELAYS_MS = [3_600_000, 6 * 3_600_000, 24 * 3_600_000] as const;
const MAX_ATTEMPTS = 3;
const CAPTURE_WINDOW_MS = 7 * 24 * 3_600_000;
const MISSING_RETRY_DELAY_MS = 3_600_000;
const CURSOR_ID = 'invoice-refund-retry-cursor';
const ORPHAN_CURSOR_ID = 'invoice-refund-orphan-cursor';

export type InvoiceRefundRetryResult = {
  attempted: number;
  hasMore?: boolean;
  cursor?: string | null;
};

type Payload = Record<string, unknown>;
type PageRow = { id: string; eventId: string | null; createdAt: Date; payload: Prisma.JsonValue };
type Claim = {
  id: string;
  eventId: string;
  paymentIntent: string;
  subjectId: string;
  subjectKind: 'REGISTRATION' | 'GROUP_ORDER';
  attempt: number;
  retryAt: number;
  idempotencyKey: string;
};

function payloadOf(value: unknown): Payload | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Payload;
}

function attemptOf(payload: Payload): number {
  const value = payload.refundAttempt ?? payload.sweepAttempt;
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function retryDue(payload: Payload, createdAt: Date, now: number): boolean {
  if (typeof payload.retryAt === 'number') return payload.retryAt <= now;
  return createdAt.getTime() <= now - MISSING_RETRY_DELAY_MS;
}

/** Another activity row already owns the retry of this subject and payment. */
function siblingOwnsRetry(sibling: Payload, now: number): boolean {
  if (sibling.disposition === 'manual_review' || sibling.refundStatus === 'succeeded') return true;
  if (sibling.refundOutcomePending === true) return true;
  if (sibling.refundStatus === 'pending' && stripeObjectId(sibling.stripeRefundId, 're')) return true;
  return sibling.refundStatus === 'failed' && typeof sibling.retryAt === 'number' && sibling.retryAt > now;
}

function reservedUnconfirmed(payload: Payload): boolean {
  return stripeObjectId(payload.stripeRefundId, 're') == null
    && typeof payload.refundIdempotencyScope === 'string'
    && payload.refundIdempotencyScope.length > 0;
}

function savedKey(payload: Payload): string | null {
  const stored = payload.refundIdempotencyScope;
  return typeof stored === 'string' && stored.length > 0 ? stored : null;
}

/** A claim whose provider call or outcome write did not finish must keep that key. */
function unfinishedClaim(payload: Payload): boolean {
  return payload.refundOutcomePending === true && savedKey(payload) != null;
}

function exhausted(payload: Payload, createdAt: Date, now: number): boolean {
  if (createdAt.getTime() <= now - CAPTURE_WINDOW_MS) return true;
  if (reservedUnconfirmed(payload) || unfinishedClaim(payload)) return false;
  return attemptOf(payload) >= MAX_ATTEMPTS;
}

/** Webhook owns a real refund id that is still pending and not due for another attempt. */
function providerPending(payload: Payload, now: number): boolean {
  if (payload.refundStatus !== 'pending' || !stripeObjectId(payload.stripeRefundId, 're')) return false;
  return !(typeof payload.retryAt === 'number' && payload.retryAt <= now);
}

async function storedCursor(tx: Prisma.TransactionClient, id = CURSOR_ID): Promise<string> {
  const row = await tx.auditLog.findUnique({ where: { id }, select: { diff: true } });
  const cursor = payloadOf(row?.diff)?.cursor;
  return typeof cursor === 'string' ? cursor : '';
}

async function saveCursor(tx: Prisma.TransactionClient, id: string, action: string, cursor: string): Promise<void> {
  await tx.auditLog.upsert({ where: { id }, update: { diff: { cursor } }, create: paymentAuditData(id, action, 'invoice-refund-retries', { cursor }) });
}

function invoiceOwned(payload: Payload): boolean {
  return payload.reason === 'invoice_owned' || (stripeObjectId(payload.sessionId, 'in') ?? stripeObjectId(payload.ticketInvoiceId, 'in') ?? stripeObjectId(payload.invoiceId, 'in')) != null;
}
function usedLegacyScope(payload: Payload, subjectKind: Claim['subjectKind'], subjectId: string): boolean {
  return payload.reason === 'inventory_reassigned' || payload.reason === 'discount_unavailable' || payload.reason === 'demo_mode' || payload.idempotencyKey === `${ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected}:${subjectKind === 'GROUP_ORDER' ? 'group:' : ''}${subjectId}`;
}

function reviewOwner(payload: Payload): string | null {
  const invoice = stripeObjectId(payload.sessionId, 'in')
    ?? stripeObjectId(payload.ticketInvoiceId, 'in')
    ?? stripeObjectId(payload.invoiceId, 'in');
  if (invoice) return invoice;
  if (typeof payload.groupOrderId === 'string' && payload.groupOrderId.length > 0) return payload.groupOrderId;
  if (typeof payload.subjectId === 'string' && payload.subjectId.length > 0) return payload.subjectId;
  return null;
}

async function markReview(tx: Prisma.TransactionClient, row: PageRow, payload: Payload): Promise<void> {
  await tx.domainEvent.update({
    where: { id: row.id },
    data: { payload: { ...payload, disposition: 'manual_review' } },
  });
  const owner = reviewOwner(payload);
  if (!owner) return;
  const id = `invoice-refund-review:${row.id}`;
  await tx.auditLog.upsert({
    where: { id },
    update: {},
    create: paymentAuditData(id, 'invoice.refund_review', owner, { disposition: 'manual_review' }),
  });
}

function originalCaptureKey(
  payload: Payload,
  subjectKind: Claim['subjectKind'],
  subjectId: string,
  paymentIntent: string,
): string {
  const stored = payload.refundIdempotencyScope;
  if (typeof stored === 'string' && stored.startsWith('conference-os-refund-') && !/:attempt-\d+$/.test(stored)) {
    return stored;
  }
  if (payload.reason === 'invoice_seats_not_pending') {
    const invoiceId = stripeObjectId(payload.sessionId, 'in');
    if (invoiceId) return `conference-os-refund-ticket-invoice-${invoiceId}`;
  }
  const rowScope = `${subjectKind === 'GROUP_ORDER' ? 'group-order' : 'registration'}-${subjectId}`;
  if (usedLegacyScope(payload, subjectKind, subjectId)) return `conference-os-refund-${rowScope}`;
  return `conference-os-refund-${rejectedRefundScope(rowScope, false, paymentIntent)}`;
}

function claimFor(row: PageRow, payload: Payload, now: number): Claim | null {
  const paymentIntent = stripeObjectId(payload.stripePaymentId, 'pi');
  const subjectId = typeof payload.subjectId === 'string' ? payload.subjectId : null;
  if (!paymentIntent || !subjectId || !row.eventId) return null;
  const subjectKind = payload.subjectKind === 'group_order' || payload.subjectKind === 'GROUP_ORDER'
    ? 'GROUP_ORDER' : 'REGISTRATION';
  const current = attemptOf(payload);
  const confirmed = stripeObjectId(payload.stripeRefundId, 're');
  const saved = unfinishedClaim(payload) ? savedKey(payload) : null;
  const attempt = saved ? current : current + 1;
  // Every send, including a resumed unfinished claim, schedules the next delay from now.
  const retryAt = now + DELAYS_MS[Math.min(Math.max(attempt - 1, 0), DELAYS_MS.length - 1)];
  const rowScope = `${subjectKind === 'GROUP_ORDER' ? 'group-order' : 'registration'}-${subjectId}`;
  const idempotencyKey = saved
    ?? (confirmed
      ? `conference-os-refund-${rejectedRefundScope(rowScope, false, paymentIntent)}:attempt-${attempt}`
      : originalCaptureKey(payload, subjectKind, subjectId, paymentIntent));
  return { id: row.id, eventId: row.eventId, paymentIntent, subjectId, subjectKind, attempt, retryAt, idempotencyKey };
}

function outcomeStatus(status: string | null | undefined): { refundStatus: 'succeeded' | 'failed' | 'pending'; pending: 'SUCCEEDED' | 'FAILED' | 'PENDING'; failed: boolean; succeeded: boolean } {
  const failed = status === 'failed' || status === 'canceled';
  const succeeded = status === 'succeeded';
  return {
    failed,
    succeeded,
    refundStatus: succeeded ? 'succeeded' : failed ? 'failed' : 'pending',
    pending: succeeded ? 'SUCCEEDED' : failed ? 'FAILED' : 'PENDING',
  };
}

async function recordOutcome(claim: Claim, refund: { id: unknown; status?: string | null }): Promise<void> {
  const refundId = stripeObjectId(refund.id, 're');
  if (!refundId) return;
  await prisma.$transaction(async (tx) => {
    const row = await tx.domainEvent.findUnique({ where: { id: claim.id }, select: { payload: true } });
    const payload = payloadOf(row?.payload);
    if (!payload || payload.refundAttempt !== claim.attempt) return;
    // A webhook may already have recorded this attempt as succeeded.
    if (payload.refundStatus === 'succeeded' && stripeObjectId(payload.stripeRefundId, 're') === refundId) return;
    const delivered = await readTerminalRefundStatus(refundId, tx);
    const createTerminal = refund.status === 'succeeded' || refund.status === 'failed' || refund.status === 'canceled';
    const effective = createTerminal ? refund.status : delivered ?? refund.status;
    const mapped = outcomeStatus(effective);
    const label = claim.subjectKind === 'GROUP_ORDER' ? 'group order' : 'registration';
    await tx.domainEvent.update({
      where: { id: claim.id },
      data: {
        payload: {
          ...payload,
          refundStatus: mapped.refundStatus,
          refundAttempt: claim.attempt,
          sweepAttempt: claim.attempt,
          retryAt: mapped.failed ? claim.retryAt : null,
          stripeRefundId: refundId,
          refundIdempotencyScope: claim.idempotencyKey,
          refundOutcomePending: false,
          summary: capturedPaymentRejectedSummary(label, mapped.refundStatus),
          code: mapped.failed ? 'ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED' : 'ERR_PAY_LOG_CAPTURED_PAYMENT_REJECTED',
        },
      },
    });
    const existingLedger = await tx.pendingRefund.findUnique({ where: { stripeRefundId: refundId }, select: { status: true } });
    if (existingLedger && existingLedger.status !== 'PENDING' && mapped.pending === 'PENDING') {
      // The ledger already holds a terminal outcome for this refund; mirror it on the activity row.
      const ledgerStatus = existingLedger.status === 'SUCCEEDED' ? 'succeeded' : 'failed';
      await tx.domainEvent.update({
        where: { id: claim.id },
        data: { payload: {
          ...payload,
          refundStatus: ledgerStatus,
          refundAttempt: claim.attempt,
          sweepAttempt: claim.attempt,
          retryAt: ledgerStatus === 'failed' ? claim.retryAt : null,
          stripeRefundId: refundId,
          refundIdempotencyScope: claim.idempotencyKey,
          refundOutcomePending: false,
          summary: capturedPaymentRejectedSummary(label, ledgerStatus),
          code: ledgerStatus === 'failed' ? 'ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED' : 'ERR_PAY_LOG_CAPTURED_PAYMENT_REJECTED',
        } },
      });
      return;
    }
    await tx.pendingRefund.upsert({
      where: { stripeRefundId: refundId },
      update: mapped.pending === 'PENDING' ? {} : {
        status: mapped.pending,
        lastError: mapped.failed ? 'refund_failed' : null,
        resolvedAt: new Date(),
      },
      create: {
        stripeRefundId: refundId,
        paymentIntentId: claim.paymentIntent,
        subjectKind: claim.subjectKind,
        subjectId: claim.subjectId,
        eventId: claim.eventId,
        status: mapped.pending,
        lastError: mapped.failed ? 'refund_failed' : null,
        resolvedAt: mapped.succeeded || mapped.failed ? new Date() : null,
      },
    });
    if (mapped.pending === 'PENDING') {
      // An early terminal delivery can commit between the read above and this insert.
      // Settle again after the insert so a delivery that landed in that gap cannot leave PENDING.
      const settledLate = await settlePendingRefundFromTerminalDelivery(refundId, tx);
      const late = settledLate ? await readTerminalRefundStatus(refundId, tx) : null;
      if (late) {
        const settled = outcomeStatus(late);
        await tx.domainEvent.update({
          where: { id: claim.id },
          data: { payload: {
            ...payload,
            refundStatus: settled.refundStatus,
            refundAttempt: claim.attempt,
            sweepAttempt: claim.attempt,
            retryAt: settled.failed ? claim.retryAt : null,
            stripeRefundId: refundId,
            refundIdempotencyScope: claim.idempotencyKey,
            refundOutcomePending: false,
            summary: capturedPaymentRejectedSummary(label, settled.refundStatus),
            code: settled.failed ? 'ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED' : 'ERR_PAY_LOG_CAPTURED_PAYMENT_REJECTED',
          } },
        });
      }
    }
  });
}

/**
 * Retry one page of due failed invoice-owned refunds. The flag must be the exact string true;
 * every other value returns before a read, a write, or a provider call.
 */
export async function retryDueInvoiceRefunds(
  input: { now?: Date; cursor?: string } = {},
): Promise<InvoiceRefundRetryResult> {
  if (!invoiceDueDateHoldsEnabled()) return { attempted: 0 };
  const now = (input.now ?? new Date()).getTime();
  const page = await prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<Array<{ locked: boolean }>>`
      SELECT pg_try_advisory_xact_lock(hashtextextended('invoice-refund-retries', 0)) AS locked
    `;
    if (locked[0]?.locked !== true) return null;
    const cursor = input.cursor !== undefined ? input.cursor : await storedCursor(tx);
    const rows = await tx.domainEvent.findMany({
      where: {
        name: ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected,
        ...(cursor ? { id: { gt: cursor } } : {}),
      },
      orderBy: { id: 'asc' },
      take: PAGE_SIZE,
      select: { id: true, eventId: true, createdAt: true, payload: true },
    });
    const parsed = rows.flatMap(row => {
      const payload = payloadOf(row.payload);
      return payload ? [{ row, payload }] : [];
    });
    const refundIds = parsed.flatMap(({ payload }) => {
      const id = stripeObjectId(payload.stripeRefundId, 're');
      return id ? [id] : [];
    });
    const paymentIds = parsed.flatMap(({ payload }) => {
      const id = stripeObjectId(payload.stripePaymentId, 'pi');
      return id ? [id] : [];
    });
    const linked = refundIds.length || paymentIds.length
      ? await tx.pendingRefund.findMany({
        where: {
          OR: [
            ...(refundIds.length ? [{ stripeRefundId: { in: refundIds } }] : []),
            ...(paymentIds.length ? [{ paymentIntentId: { in: paymentIds } }] : []),
          ],
        },
      })
      : [];
    const orphanCursor = await storedCursor(tx, ORPHAN_CURSOR_ID);
    const failedOnly = await tx.pendingRefund.findMany({
      where: { status: 'FAILED', ...(orphanCursor ? { id: { gt: orphanCursor } } : {}) },
      orderBy: { id: 'asc' },
      take: PAGE_SIZE,
    });
    // A succeeded refund for the same subject and payment means the money already went back.
    const orphanPayments = [...new Set(failedOnly.map(row => row.paymentIntentId))];
    const orphanSucceeded = orphanPayments.length
      ? await tx.pendingRefund.findMany({
        where: { status: 'SUCCEEDED', paymentIntentId: { in: orphanPayments } },
        select: { subjectId: true, paymentIntentId: true },
      })
      : [];
    // An orphan has no activity row, so invoice ownership comes from the subject or its capture evidence.
    const orphanSubjects = async (kind: 'REGISTRATION' | 'GROUP_ORDER') => {
      const ids = [...new Set(failedOnly.filter(row => (row.subjectKind === 'GROUP_ORDER') === (kind === 'GROUP_ORDER')).map(row => row.subjectId))];
      if (!ids.length) return new Set<string>();
      const found = kind === 'GROUP_ORDER'
        ? await tx.groupOrder.findMany({ where: { id: { in: ids }, ticketOrderId: { not: null } }, select: { id: true } })
        : await tx.registration.findMany({ where: { id: { in: ids }, ticketOrderId: { not: null } }, select: { id: true } });
      return new Set(found.map(row => row.id));
    };
    const invoiceRegistrations = await orphanSubjects('REGISTRATION');
    const invoiceGroups = await orphanSubjects('GROUP_ORDER');
    const captureRows = orphanPayments.length
      ? await tx.auditLog.findMany({ where: { id: { in: orphanPayments.map(captureId) }, action: 'invoice.capture' }, select: { id: true } })
      : [];
    const capturedPayments = new Set(captureRows.map(row => row.id));
    const orphanInvoiceOwned = (pending: { subjectKind: string; subjectId: string; paymentIntentId: string }) =>
      (pending.subjectKind === 'GROUP_ORDER' ? invoiceGroups : invoiceRegistrations).has(pending.subjectId)
      || capturedPayments.has(captureId(pending.paymentIntentId));
    const knownPending = [...linked, ...failedOnly];
    const alreadyRefunded = (subjectId: unknown, payment: string | null) => {
      if (typeof subjectId !== 'string' || !payment) return false;
      return knownPending.some(row => row.status === 'SUCCEEDED' && row.subjectId === subjectId && row.paymentIntentId === payment)
        || orphanSucceeded.some(row => row.subjectId === subjectId && row.paymentIntentId === payment);
    };
    const pendingFor = (payload: Payload) => {
      const refundId = stripeObjectId(payload.stripeRefundId, 're');
      if (refundId) {
        const byId = knownPending.find(row => row.stripeRefundId === refundId);
        if (byId) return byId;
      }
      const payment = stripeObjectId(payload.stripePaymentId, 'pi');
      const subjectId = typeof payload.subjectId === 'string' ? payload.subjectId : null;
      if (!payment || !subjectId) return null;
      return knownPending.find(row => row.paymentIntentId === payment && row.subjectId === subjectId) ?? null;
    };
    // A terminal refund delivery can write a failed activity with no sessionId.
    // Without a cs_ session or an invoice marker on the payload, ownership comes
    // from the subject ticket order or invoice capture evidence, same as an orphan.
    const unmarkedSubjects = async (kind: 'REGISTRATION' | 'GROUP_ORDER') => {
      const ids = [...new Set([
        ...parsed.flatMap(({ payload }) => {
          const checkoutSession = typeof payload.sessionId === 'string' && payload.sessionId.startsWith('cs_');
          if (checkoutSession || invoiceOwned(payload)) return [];
          const group = payload.subjectKind === 'group_order' || payload.subjectKind === 'GROUP_ORDER';
          if ((kind === 'GROUP_ORDER') !== group) return [];
          return typeof payload.subjectId === 'string' && payload.subjectId.length > 0 ? [payload.subjectId] : [];
        }),
        // A matched activity can sit outside this page and still be recovered from the failed ledger.
        ...failedOnly.filter(row => (row.subjectKind === 'GROUP_ORDER') === (kind === 'GROUP_ORDER')).map(row => row.subjectId),
      ])];
      if (!ids.length) return new Set<string>();
      const found = kind === 'GROUP_ORDER'
        ? await tx.groupOrder.findMany({ where: { id: { in: ids }, ticketOrderId: { not: null } }, select: { id: true } })
        : await tx.registration.findMany({ where: { id: { in: ids }, ticketOrderId: { not: null } }, select: { id: true } });
      return new Set(found.map(row => row.id));
    };
    const unmarkedRegistrations = await unmarkedSubjects('REGISTRATION');
    const unmarkedGroups = await unmarkedSubjects('GROUP_ORDER');
    const unmarkedPayments = [...new Set(parsed.flatMap(({ payload }) => {
      const checkoutSession = typeof payload.sessionId === 'string' && payload.sessionId.startsWith('cs_');
      if (checkoutSession || invoiceOwned(payload)) return [];
      const payment = stripeObjectId(payload.stripePaymentId, 'pi') ?? stripeObjectId(pendingFor(payload)?.paymentIntentId, 'pi');
      return payment ? [payment] : [];
    })), ...failedOnly.map(row => row.paymentIntentId)];
    const unmarkedCaptures = unmarkedPayments.length
      ? await tx.auditLog.findMany({ where: { id: { in: unmarkedPayments.map(captureId) }, action: 'invoice.capture' }, select: { id: true } })
      : [];
    const unmarkedCapturedPayments = new Set(unmarkedCaptures.map(row => row.id));
    const activityInvoiceEvidence = (payload: Payload) => {
      const subjectId = typeof payload.subjectId === 'string' ? payload.subjectId : null;
      const group = payload.subjectKind === 'group_order' || payload.subjectKind === 'GROUP_ORDER';
      if (subjectId && (group ? unmarkedGroups : unmarkedRegistrations).has(subjectId)) return true;
      const payment = stripeObjectId(payload.stripePaymentId, 'pi') ?? stripeObjectId(pendingFor(payload)?.paymentIntentId, 'pi');
      return payment != null && unmarkedCapturedPayments.has(captureId(payment));
    };
    const eligible = (row: PageRow, payload: Payload) => {
      if (payload.disposition === 'manual_review' || payload.refundRetrySuppressed === true) return null;
      // The activity can still read failed when a later succeeded delivery did not update it.
      if (alreadyRefunded(payload.subjectId, stripeObjectId(payload.stripePaymentId, 'pi') ?? stripeObjectId(pendingFor(payload)?.paymentIntentId, 'pi'))) return null;
      const checkoutSession = typeof payload.sessionId === 'string' && payload.sessionId.startsWith('cs_');
      if (checkoutSession && !invoiceOwned(payload)) return null;
      if (!checkoutSession && !invoiceOwned(payload) && !activityInvoiceEvidence(payload)) return null;
      const pending = pendingFor(payload);
      const failedActivity = payload.refundStatus === 'failed';
      // Pending activity whose ledger later failed is due now. A failed activity still waits on retryAt.
      const observedFailed = payload.refundStatus === 'pending' && pending?.status === 'FAILED';
      if (!failedActivity && !observedFailed) return null;
      const payment = stripeObjectId(payload.stripePaymentId, 'pi') ?? stripeObjectId(pending?.paymentIntentId, 'pi');
      if (!payment) return null;
      if (!observedFailed && providerPending(payload, now)) return null;
      if (!observedFailed && !retryDue(payload, row.createdAt, now) && !exhausted(payload, row.createdAt, now)) return null;
      const enriched = stripeObjectId(payload.stripePaymentId, 'pi') ? payload : { ...payload, stripePaymentId: payment };
      return enriched;
    };
    const claims: Claim[] = [];
    const claimed = new Set<string>();
    // Rows on this page that are not due yet still own a scheduled retry of their payment.
    const pageOwner = (row: PageRow, subjectId: string, paymentIntent: string) => parsed.some(other => {
      if (other.row.id === row.id || other.payload.refundRetrySuppressed === true) return false;
      if (other.payload.subjectId !== subjectId) return false;
      const payment = stripeObjectId(other.payload.stripePaymentId, 'pi')
        ?? stripeObjectId(pendingFor(other.payload)?.paymentIntentId, 'pi');
      return payment === paymentIntent && siblingOwnsRetry(other.payload, now);
    });
    const siblingsOf = async (row: PageRow, subjectId: string, paymentIntent: string) => {
      const found = await tx.domainEvent.findMany({
        where: {
          name: ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected,
          ...(row.eventId ? { eventId: row.eventId } : {}),
          payload: { path: ['subjectId'], equals: subjectId },
        },
        orderBy: { id: 'asc' },
        select: { id: true, eventId: true, createdAt: true, payload: true },
      });
      return found.flatMap(other => {
        const payload = other.id === row.id ? null : payloadOf(other.payload);
        if (!payload || payload.refundRetrySuppressed === true || payload.subjectId !== subjectId) return [];
        const payment = stripeObjectId(payload.stripePaymentId, 'pi')
          ?? stripeObjectId(pendingFor(payload)?.paymentIntentId, 'pi');
        return payment === paymentIntent ? [{ row: other, payload }] : [];
      });
    };
    // Duplicate rows for one subject and payment must not each send their own refund.
    const ownedElsewhere = async (row: PageRow, subjectId: string, paymentIntent: string) => {
      if (pageOwner(row, subjectId, paymentIntent)) return true;
      const siblings = await siblingsOf(row, subjectId, paymentIntent);
      return siblings.some(other => siblingOwnsRetry(other.payload, now));
    };
    const suppressSiblings = async (row: PageRow, subjectId: string, paymentIntent: string) => {
      for (const other of await siblingsOf(row, subjectId, paymentIntent)) {
        if (siblingOwnsRetry(other.payload, now)) continue;
        await tx.domainEvent.update({
          where: { id: other.row.id },
          data: { payload: { ...other.payload, refundRetrySuppressed: true } },
        });
      }
    };
    const remember = (subjectId: string, paymentIntent: string) => claimed.add(`${subjectId}:${paymentIntent}`);
    const reserve = async (row: PageRow, payload: Payload) => {
      if (exhausted(payload, row.createdAt, now)) {
        await markReview(tx, row, payload);
        // A duplicate row must not retry a payment that was just sent to manual review.
        const reviewedSubject = typeof payload.subjectId === 'string' ? payload.subjectId : null;
        const reviewedPayment = stripeObjectId(payload.stripePaymentId, 'pi');
        if (reviewedSubject && reviewedPayment) {
          remember(reviewedSubject, reviewedPayment);
          await suppressSiblings(row, reviewedSubject, reviewedPayment);
        }
        return;
      }
      const claim = claimFor(row, payload, now);
      if (!claim) return;
      if (claimed.has(claim.subjectId + ':' + claim.paymentIntent)) return;
      if (await ownedElsewhere(row, claim.subjectId, claim.paymentIntent)) return;
      await tx.domainEvent.update({
        where: { id: row.id },
        data: {
          payload: {
            ...payload,
            refundStatus: 'failed',
            refundAttempt: claim.attempt,
            sweepAttempt: claim.attempt,
            retryAt: claim.retryAt,
            refundIdempotencyScope: claim.idempotencyKey,
            refundOutcomePending: true,
            stripeRefundId: stripeObjectId(payload.stripeRefundId, 're'),
          },
        },
      });
      remember(claim.subjectId, claim.paymentIntent);
      claims.push(claim);
      await suppressSiblings(row, claim.subjectId, claim.paymentIntent);
    };
    for (const { row, payload } of parsed) {
      const enriched = eligible(row, payload);
      if (!enriched) continue;
      await reserve(row, enriched);
    }
    for (const pending of failedOnly) {
      if (!stripeObjectId(pending.stripeRefundId, 're') || !stripeObjectId(pending.paymentIntentId, 'pi')) continue;
      if (claimed.has(`${pending.subjectId}:${pending.paymentIntentId}`)) continue;
      if (alreadyRefunded(pending.subjectId, pending.paymentIntentId)) continue;
      const candidates = await tx.domainEvent.findMany({
        where: {
          name: ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected,
          eventId: pending.eventId,
          payload: { path: ['subjectId'], equals: pending.subjectId },
        },
        orderBy: { id: 'asc' },
        select: { id: true, eventId: true, createdAt: true, payload: true },
      });
      const match = candidates.find(row => {
        const payload = payloadOf(row.payload);
        if (!payload) return false;
        return stripeObjectId(payload.stripeRefundId, 're') === pending.stripeRefundId
          || stripeObjectId(payload.stripePaymentId, 'pi') === pending.paymentIntentId;
      });
      if (match) {
        if (rows.some(row => row.id === match.id)) continue;
        const payload = payloadOf(match.payload);
        if (!payload || payload.refundStatus === 'succeeded' || payload.disposition === 'manual_review') continue;
        // An activity bound to a different, newer refund keeps that binding.
        const bound = stripeObjectId(payload.stripeRefundId, 're');
        if (bound && bound !== pending.stripeRefundId) continue;
        if (unfinishedClaim(payload) && !retryDue(payload, match.createdAt, now)) continue;
        if (typeof payload.retryAt === 'number' && payload.retryAt > now && !exhausted(payload, match.createdAt, now)) continue;
        const enriched = eligible(match, { ...payload, stripeRefundId: pending.stripeRefundId, refundStatus: 'failed' });
        if (enriched) await reserve(match, enriched);
        continue;
      }
      // Without an activity row nothing else shows invoice ownership; ordinary checkout orphans are left alone.
      if (!orphanInvoiceOwned(pending)) continue;
      const name = ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected;
      const idempotencyKey = `${name}:${pending.subjectKind === 'GROUP_ORDER' ? 'group:' : ''}${pending.subjectId}:${pending.paymentIntentId}`;
      const id = activityRowId(pending.eventId, name, idempotencyKey);
      const payload: Payload = {
        idempotencyKey,
        refundStatus: 'failed',
        stripePaymentId: pending.paymentIntentId,
        stripeRefundId: pending.stripeRefundId,
        subjectKind: pending.subjectKind === 'GROUP_ORDER' ? 'group_order' : 'registration',
        subjectId: pending.subjectId,
        eventId: pending.eventId,
        refundAttempt: 0,
        retryAt: now - 1,
      };
      const row: PageRow = { id, eventId: pending.eventId, createdAt: pending.createdAt, payload: payload as Prisma.JsonValue };
      if (pending.createdAt.getTime() <= now - CAPTURE_WINDOW_MS) {
        const insertedReview = await tx.domainEvent.createMany({ data: [{ id, eventId: pending.eventId, name, actorType: 'SYSTEM', dispatchedAt: pending.createdAt, createdAt: pending.createdAt, payload: { ...payload, disposition: 'manual_review' } as Prisma.InputJsonValue }], skipDuplicates: true });
        // An existing deterministic row keeps its recorded outcome.
        if (insertedReview.count === 1) await markReview(tx, row, payload);
        continue;
      }
      const claim = claimFor(row, payload, now);
      if (!claim) continue;
      const inserted = await tx.domainEvent.createMany({
        data: [{
          id,
          eventId: pending.eventId,
          name,
          actorType: 'SYSTEM',
          dispatchedAt: pending.createdAt,
          createdAt: pending.createdAt,
          payload: {
            ...payload,
            refundAttempt: claim.attempt,
            sweepAttempt: claim.attempt,
            retryAt: claim.retryAt,
            refundIdempotencyScope: claim.idempotencyKey,
            refundOutcomePending: true,
          },
        }],
        skipDuplicates: true,
      });
      if (inserted.count !== 1) continue;
      remember(claim.subjectId, claim.paymentIntent);
      claims.push(claim);
      await suppressSiblings(row, claim.subjectId, claim.paymentIntent);
    }
    const next = rows.length < PAGE_SIZE ? '' : rows[rows.length - 1]?.id ?? '';
    const orphanNext = failedOnly.length < PAGE_SIZE ? '' : failedOnly.at(-1)?.id ?? '';
    await saveCursor(tx, CURSOR_ID, 'invoice.refund_retry_cursor', next);
    await saveCursor(tx, ORPHAN_CURSOR_ID, 'invoice.refund_orphan_cursor', orphanNext);
    return { claims, hasMore: rows.length === PAGE_SIZE, cursor: rows.at(-1)?.id ?? null };
  });
  if (!page) return { attempted: 0, hasMore: false, cursor: null };

  let attempted = 0;
  for (const claim of page.claims) {
    let refund: { id: unknown; status?: string | null };
    try {
      refund = await stripe.refunds.create(
        { payment_intent: claim.paymentIntent },
        { idempotencyKey: claim.idempotencyKey },
      );
    } catch {
      log.error('Invoice refund retry create failed', undefined, { code: 'ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED' });
      continue;
    }
    attempted += 1;
    try {
      await recordOutcome(claim, refund);
    } catch {
      log.error('Invoice refund retry outcome was not stored', undefined, { code: 'ERR_PAY_LOG_PENDING_REFUND_PERSIST_FAILED' });
    }
  }
  return { attempted, hasMore: page.hasMore, cursor: page.cursor };
}
