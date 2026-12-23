/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { Prisma } from '@prisma/client';
import { ACTIVITY_EVENT_NAMES } from '@/lib/activity-write';
import { prisma } from '@/lib/db';
import { stripe } from '@/lib/stripe';
import { invoiceDueDateHoldsEnabled } from '@/lib/ticketing/invoice-due-holds';
import { paymentAuditData } from './payment-audit';
import { rejectedRefundScope } from './rejected-payment-refund';
import { stripeObjectId } from './stripe-object-id';

const PAGE_SIZE = 100;
const DELAYS_MS = [3_600_000, 6 * 3_600_000, 24 * 3_600_000] as const;
const MAX_ATTEMPTS = 3;
const CAPTURE_WINDOW_MS = 7 * 24 * 3_600_000;
const MISSING_RETRY_DELAY_MS = 3_600_000;
const CURSOR_ID = 'invoice-refund-retry-cursor';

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

function exhausted(payload: Payload, createdAt: Date, now: number): boolean {
  return attemptOf(payload) >= MAX_ATTEMPTS || createdAt.getTime() <= now - CAPTURE_WINDOW_MS;
}

/** Webhook owns a real refund id that is still pending and not due for another attempt. */
function providerPending(payload: Payload, now: number): boolean {
  if (payload.refundStatus !== 'pending' || !stripeObjectId(payload.stripeRefundId, 're')) return false;
  return !(typeof payload.retryAt === 'number' && payload.retryAt <= now);
}

function selected(row: PageRow, now: number): Payload | null {
  const payload = payloadOf(row.payload);
  if (!payload || payload.disposition === 'manual_review' || payload.refundStatus !== 'failed') return null;
  if (providerPending(payload, now) || !stripeObjectId(payload.stripePaymentId, 'pi')) return null;
  if (!retryDue(payload, row.createdAt, now) && !exhausted(payload, row.createdAt, now)) return null;
  return payload;
}

async function storedCursor(tx: Prisma.TransactionClient): Promise<string> {
  const row = await tx.auditLog.findUnique({ where: { id: CURSOR_ID }, select: { diff: true } });
  const cursor = payloadOf(row?.diff)?.cursor;
  return typeof cursor === 'string' ? cursor : '';
}

async function markReview(tx: Prisma.TransactionClient, row: PageRow, payload: Payload): Promise<void> {
  await tx.domainEvent.update({
    where: { id: row.id },
    data: { payload: { ...payload, disposition: 'manual_review' } },
  });
  const sessionId = stripeObjectId(payload.sessionId, 'in');
  if (!sessionId) return;
  const id = `invoice-refund-review:${row.id}`;
  await tx.auditLog.upsert({
    where: { id },
    update: {},
    create: paymentAuditData(id, 'invoice.refund_review', sessionId, { disposition: 'manual_review' }),
  });
}

function claimFor(row: PageRow, payload: Payload, now: number): Claim | null {
  const paymentIntent = stripeObjectId(payload.stripePaymentId, 'pi');
  const subjectId = typeof payload.subjectId === 'string' ? payload.subjectId : null;
  if (!paymentIntent || !subjectId || !row.eventId) return null;
  const subjectKind = payload.subjectKind === 'group_order' || payload.subjectKind === 'GROUP_ORDER'
    ? 'GROUP_ORDER' : 'REGISTRATION';
  const current = attemptOf(payload);
  const reuse = payload.stripeRefundId == null && typeof payload.refundIdempotencyScope === 'string' && current > 0;
  const attempt = reuse ? current : current + 1;
  const retryAt = now + DELAYS_MS[Math.min(Math.max(attempt - 1, 0), DELAYS_MS.length - 1)];
  const rowScope = `${subjectKind === 'GROUP_ORDER' ? 'group-order' : 'registration'}-${subjectId}`;
  const idempotencyKey = reuse
    ? payload.refundIdempotencyScope as string
    : `conference-os-refund-${rejectedRefundScope(rowScope, false, paymentIntent)}:attempt-${attempt}`;
  return { id: row.id, eventId: row.eventId, paymentIntent, subjectId, subjectKind, attempt, retryAt, idempotencyKey };
}

async function recordOutcome(claim: Claim, refund: { id: unknown; status?: string | null }): Promise<void> {
  const refundId = stripeObjectId(refund.id, 're');
  if (!refundId) return;
  const failed = refund.status === 'failed' || refund.status === 'canceled';
  const succeeded = refund.status === 'succeeded';
  const row = await prisma.domainEvent.findUnique({ where: { id: claim.id }, select: { payload: true } });
  const payload = payloadOf(row?.payload);
  if (!payload || payload.refundAttempt !== claim.attempt) return;
  const bound = stripeObjectId(payload.stripeRefundId, 're');
  if (bound && bound !== refundId) return;
  await prisma.domainEvent.update({
    where: { id: claim.id },
    data: {
      payload: {
        ...payload,
        refundStatus: succeeded ? 'succeeded' : failed ? 'failed' : 'pending',
        refundAttempt: claim.attempt,
        sweepAttempt: claim.attempt,
        retryAt: failed ? claim.retryAt : null,
        stripeRefundId: refundId,
        refundIdempotencyScope: claim.idempotencyKey,
      },
    },
  });
  await prisma.pendingRefund.upsert({
    where: { stripeRefundId: refundId },
    update: {},
    create: {
      stripeRefundId: refundId,
      paymentIntentId: claim.paymentIntent,
      subjectKind: claim.subjectKind,
      subjectId: claim.subjectId,
      eventId: claim.eventId,
      status: succeeded ? 'SUCCEEDED' : failed ? 'FAILED' : 'PENDING',
      lastError: failed ? 'refund_failed' : null,
      resolvedAt: succeeded ? new Date() : null,
    },
  });
}

/**
 * Retry one page of due failed capture-owned refunds. The flag must be the exact string true;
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
    const claims: Claim[] = [];
    for (const row of rows) {
      const payload = selected(row, now);
      if (!payload) continue;
      if (exhausted(payload, row.createdAt, now)) {
        await markReview(tx, row, payload);
        continue;
      }
      const claim = claimFor(row, payload, now);
      if (!claim) continue;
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
            stripeRefundId: null,
          },
        },
      });
      claims.push(claim);
    }
    const next = rows.length < PAGE_SIZE ? '' : rows[rows.length - 1]?.id ?? '';
    await tx.auditLog.upsert({
      where: { id: CURSOR_ID },
      update: { diff: { cursor: next } },
      create: paymentAuditData(CURSOR_ID, 'invoice.refund_retry_cursor', 'invoice-refund-retries', { cursor: next }),
    });
    return { claims, hasMore: rows.length === PAGE_SIZE, cursor: rows.at(-1)?.id ?? null };
  });
  if (!page) return { attempted: 0, hasMore: false, cursor: null };

  let attempted = 0;
  for (const claim of page.claims) {
    const refund = await stripe.refunds.create(
      { payment_intent: claim.paymentIntent },
      { idempotencyKey: claim.idempotencyKey },
    );
    attempted += 1;
    await recordOutcome(claim, refund);
  }
  return { attempted, hasMore: page.hasMore, cursor: page.cursor };
}
