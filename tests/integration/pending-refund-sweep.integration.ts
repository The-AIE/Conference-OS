/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createSetsidPostgresRunner, describeWithPostgres } from '../helpers/postgres-harness';
import { ACTIVITY_EVENT_NAMES, activityRowId } from '@/lib/activity-write';
import { rejectedActivityKey, rejectedRefundScope } from '@/lib/payments/rejected-payment-refund';
import { recordTerminalRefundUpdated } from '@/lib/payments/refund-terminal-delivery';

const seam = vi.hoisted(() => ({
  db: undefined as PrismaClient | undefined,
  create: vi.fn(),
  logError: vi.fn(),
}));

vi.mock('@/lib/db', () => ({ get prisma() { return seam.db; } }));
vi.mock('@/lib/logger', () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: seam.logError }) }));
vi.mock('@/lib/stripe', () => ({
  stripe: { refunds: { create: (...args: unknown[]) => seam.create(...args) } },
}));

import {
  PENDING_REFUND_RECONCILE_CURSOR_ID,
  reconcileStuckPendingRefunds,
  sweepStuckPendingRefunds,
} from '@/inngest/pending-refund-reconciliation';
import { retryDueInvoiceRefunds } from '@/lib/payments/invoice-refund-retries';

const now = new Date('2026-08-29T14:00:00.000Z');
const old = new Date('2026-08-26T12:00:00.000Z');
const name = ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected;

describeWithPostgres('bounded pending-refund sweep (#665)', getDb => {
  beforeEach(async () => {
    seam.db = getDb().client;
    seam.create.mockReset();
    seam.logError.mockReset();
    seam.create.mockResolvedValue({ id: 're_retry_1', status: 'failed' });
    delete process.env.STRIPE_INVOICE_DUE_DATE_HOLDS;
    await seam.db.domainEvent.deleteMany();
    await seam.db.auditLog.deleteMany();
    await seam.db.pendingRefund.deleteMany();
  });
  afterEach(() => { vi.unstubAllEnvs(); });

  async function seat() {
    const db = getDb().client;
    const event = await db.event.create({ data: { name: 'Sweep', slug: randomUUID(), startDate: now, endDate: now } });
    const ticket = await db.ticketType.create({ data: { eventId: event.id, name: 'General', price: 1000, quantity: 10 } });
    const registration = await db.registration.create({ data: {
      eventId: event.id, ticketTypeId: ticket.id, firstName: 'Test', lastName: 'Buyer', email: 'test@example.com', status: 'CONFIRMED',
    } });
    return { db, event, registration, ticket };
  }

  async function invoiceOwn(db: PrismaClient, eventId: string, registrationId: string) {
    const order = await db.ticketOrder.create({ data: {
      requestKey: randomUUID(), eventId, purchaserFirstName: 'Test', purchaserLastName: 'Buyer',
      purchaserEmail: 'test@example.com', billingCompany: 'Co', billingContactName: 'Test Buyer',
      billingEmail: 'test@example.com', billingAddress: '1 Main St', amountCents: 1000, dueAt: now,
    } });
    await db.registration.update({ where: { id: registrationId }, data: { ticketOrderId: order.id } });
  }
  it('pages 150 stuck rows and a held lock does not scan', async () => {
    const db = getDb().client;
    await db.pendingRefund.createMany({ data: Array.from({ length: 150 }, (_, index) => ({
      id: `r${String(index).padStart(3, '0')}`,
      stripeRefundId: `re_stuck_${index}`,
      paymentIntentId: `pi_stuck_${index}`,
      subjectKind: 'REGISTRATION' as const,
      subjectId: `reg_${index}`,
      eventId: 'evt_sweep',
      status: 'PENDING' as const,
      createdAt: old,
    })) });
    const first = await sweepStuckPendingRefunds(now);
    expect(first.stuck).toHaveLength(100);
    expect(first.hasMore).toBe(true);
    expect(first.stuck.map(row => row.stripeRefundId)).toEqual(Array.from({ length: 100 }, (_, index) => `re_stuck_${index}`));
    const second = await sweepStuckPendingRefunds(now, first.cursor ?? undefined);
    expect(second.stuck).toHaveLength(50);
    expect(second.hasMore).toBe(false);
    expect(second.stuck.map(row => row.stripeRefundId)).toEqual(Array.from({ length: 50 }, (_, index) => `re_stuck_${index + 100}`));
    expect(await db.pendingRefund.count({ where: { status: 'PENDING' } })).toBe(150);

    const other = getDb().newClient();
    let release = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    let opened = () => {};
    const held = new Promise<void>(resolve => { opened = resolve; });
    const holder = other.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('pending-refund-reconcile', 0))`;
      opened();
      await gate;
    }, { timeout: 20_000, maxWait: 5_000 });
    try {
      await held;
      seam.logError.mockClear();
      const cursorBefore = await db.auditLog.findUnique({ where: { id: PENDING_REFUND_RECONCILE_CURSOR_ID } });
      const pendingBefore = await db.pendingRefund.count({ where: { status: 'PENDING' } });
      const raced = await Promise.race([
        sweepStuckPendingRefunds(now),
        new Promise<never>((_, reject) => { setTimeout(() => reject(new Error('lock wait')), 2_000); }),
      ]);
      const jobRaced = await Promise.race([
        reconcileStuckPendingRefunds(now),
        new Promise<never>((_, reject) => { setTimeout(() => reject(new Error('lock wait')), 2_000); }),
      ]);
      expect(raced.lockHeld).toBe(true);
      expect(jobRaced.lockHeld).toBe(true);
      expect(raced).not.toEqual({ stuckCount: 0, stuck: [], hasMore: false, cursor: null, lockHeld: false });
      expect(seam.logError).not.toHaveBeenCalled();
      expect(await db.auditLog.findUnique({ where: { id: PENDING_REFUND_RECONCILE_CURSOR_ID } })).toEqual(cursorBefore);
      expect(await db.pendingRefund.count({ where: { status: 'PENDING' } })).toBe(pendingBefore);
    } finally {
      release();
      await holder;
      await other.$disconnect();
    }
    const again = await sweepStuckPendingRefunds(now);
    expect(again.lockHeld).toBe(false);
    expect(again.stuck.map(row => row.stripeRefundId)).toEqual(Array.from({ length: 100 }, (_, index) => `re_stuck_${index}`));
  });

  it.each([undefined, 'false', '', 'TRUE'])('flag %s leaves a due failed refund untouched', async flag => {
    const { db, event, registration } = await seat();
    if (flag === undefined) delete process.env.STRIPE_INVOICE_DUE_DATE_HOLDS;
    else vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', flag);
    const before = await db.domainEvent.create({ data: {
      id: `act_${registration.id}`, name, eventId: event.id, actorType: 'SYSTEM', dispatchedAt: now, createdAt: now,
      payload: {
        refundStatus: 'failed', stripePaymentId: 'pi_due_1', sessionId: 'in_due_1',
        subjectKind: 'registration', subjectId: registration.id, refundAttempt: 0, retryAt: now.getTime() - 1_000,
      },
    } });
    await expect(retryDueInvoiceRefunds({ now })).resolves.toEqual({ attempted: 0 });
    expect(seam.create).not.toHaveBeenCalled();
    expect(await db.domainEvent.findUnique({ where: { id: before.id } })).toEqual(before);
    expect(await db.registration.findUnique({ where: { id: registration.id } })).toMatchObject({ status: 'CONFIRMED' });
  });

  it('retries one due failed capture and advances the backoff', async () => {
    const { db, event, registration } = await seat();
    vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', 'true');
    const row = await db.domainEvent.create({ data: {
      id: `act_${registration.id}`, name, eventId: event.id, actorType: 'SYSTEM', dispatchedAt: now, createdAt: now,
      payload: {
        refundStatus: 'failed', stripePaymentId: 'pi_due_1', sessionId: 'in_due_1',
        subjectKind: 'registration', subjectId: registration.id, refundAttempt: 0, retryAt: now.getTime() - 1_000,
      },
    } });
    const result = await retryDueInvoiceRefunds({ now });
    expect(result.attempted).toBe(1);
    const scope = rejectedRefundScope(`registration-${registration.id}`, false, 'pi_due_1');
    const key = `conference-os-refund-${scope}`;
    expect(key).not.toContain(':attempt-');
    expect(seam.create).toHaveBeenCalledTimes(1);
    expect(seam.create).toHaveBeenCalledWith(
      { payment_intent: 'pi_due_1' },
      { idempotencyKey: key },
    );
    expect(await db.domainEvent.findUnique({ where: { id: row.id } })).toMatchObject({
      payload: { refundStatus: 'failed', refundAttempt: 1, retryAt: now.getTime() + 3_600_000 },
    });
    seam.create.mockClear();
    await retryDueInvoiceRefunds({ now });
    expect(seam.create).not.toHaveBeenCalled();
    expect(await db.registration.findUnique({ where: { id: registration.id } })).toMatchObject({ status: 'CONFIRMED' });
  });

  it.each(['attempt', 'window'] as const)('sends %s exhaustion to manual review without a create', async mode => {
    const { db, event, registration } = await seat();
    vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', 'true');
    const createdAt = mode === 'window' ? new Date(now.getTime() - 8 * 24 * 3_600_000) : now;
    await db.domainEvent.create({ data: {
      id: `act_${registration.id}`, name, eventId: event.id, actorType: 'SYSTEM', dispatchedAt: createdAt, createdAt,
      payload: {
        refundStatus: 'failed', stripePaymentId: 'pi_due_1', sessionId: 'in_due_1',
        subjectKind: 'registration', subjectId: registration.id,
        refundAttempt: mode === 'attempt' ? 3 : 1, retryAt: now.getTime() - 1_000,
      },
    } });
    await retryDueInvoiceRefunds({ now });
    expect(seam.create).not.toHaveBeenCalled();
    expect(await db.domainEvent.findUnique({ where: { id: `act_${registration.id}` } })).toMatchObject({
      payload: { disposition: 'manual_review' },
    });
    expect(await db.auditLog.count({ where: { action: 'invoice.refund_review', entityId: 'in_due_1' } })).toBe(1);
    await retryDueInvoiceRefunds({ now });
    expect(await db.auditLog.count({ where: { action: 'invoice.refund_review', entityId: 'in_due_1' } })).toBe(1);
    expect(await db.registration.findUnique({ where: { id: registration.id } })).toMatchObject({ status: 'CONFIRMED' });
  });

  it('reaches a due failed row after a page of excluded provider-pending refunds', async () => {
    const { db, event, registration } = await seat();
    vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', 'true');
    await db.domainEvent.createMany({ data: Array.from({ length: 120 }, (_, index) => ({
      id: `p${String(index).padStart(3, '0')}`,
      name, eventId: event.id, actorType: 'SYSTEM' as const, dispatchedAt: now,
      payload: {
        refundStatus: 'pending', stripePaymentId: `pi_pending_${index}`, stripeRefundId: `re_pending_${index}`,
        sessionId: 'in_pending', subjectKind: 'registration', subjectId: registration.id,
      },
    })) });
    await db.domainEvent.create({ data: {
      id: 'z_due', name, eventId: event.id, actorType: 'SYSTEM', dispatchedAt: now, createdAt: now,
      payload: {
        refundStatus: 'failed', stripePaymentId: 'pi_due_1', sessionId: 'in_due_1',
        subjectKind: 'registration', subjectId: registration.id, refundAttempt: 0, retryAt: now.getTime() - 1_000,
      },
    } });
    const first = await retryDueInvoiceRefunds({ now, cursor: '' });
    expect(first.attempted).toBe(0);
    expect(seam.create).not.toHaveBeenCalled();
    expect(first.hasMore).toBe(true);
    const second = await retryDueInvoiceRefunds({ now, cursor: first.cursor ?? undefined });
    expect(second.attempted).toBe(1);
    expect(seam.create).toHaveBeenCalledTimes(1);
    expect(seam.create).toHaveBeenCalledWith({ payment_intent: 'pi_due_1' }, expect.any(Object));
  });

  it('lets only one overlapping retry claim the same row', async () => {
    const { db, event, registration } = await seat();
    vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', 'true');
    await db.domainEvent.create({ data: {
      id: `act_${registration.id}`, name, eventId: event.id, actorType: 'SYSTEM', dispatchedAt: now, createdAt: now,
      payload: {
        refundStatus: 'failed', stripePaymentId: 'pi_due_1', sessionId: 'in_due_1',
        subjectKind: 'registration', subjectId: registration.id, refundAttempt: 0, retryAt: now.getTime() - 1_000,
      },
    } });
    const other = getDb().newClient();
    let release = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    let opened = () => {};
    const held = new Promise<void>(resolve => { opened = resolve; });
    const holder = other.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('invoice-refund-retries', 0))`;
      opened();
      await gate;
    }, { timeout: 20_000, maxWait: 5_000 });
    try {
      await held;
      await expect(retryDueInvoiceRefunds({ now })).resolves.toMatchObject({ attempted: 0 });
      expect(seam.create).not.toHaveBeenCalled();
    } finally {
      release();
      await holder;
      await other.$disconnect();
    }
    await retryDueInvoiceRefunds({ now });
    expect(seam.create).toHaveBeenCalledTimes(1);
    await retryDueInvoiceRefunds({ now });
    expect(seam.create).toHaveBeenCalledTimes(1);
  });

  it('does not retry a succeeded payload', async () => {
    const { db, event, registration } = await seat();
    vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', 'true');
    await db.domainEvent.create({ data: {
      id: `act_${registration.id}`, name, eventId: event.id, actorType: 'SYSTEM', dispatchedAt: now, createdAt: now,
      payload: {
        refundStatus: 'succeeded', stripePaymentId: 'pi_due_1', sessionId: 'in_due_1',
        subjectKind: 'registration', subjectId: registration.id, retryAt: now.getTime() - 1_000,
      },
    } });
    await retryDueInvoiceRefunds({ now });
    expect(seam.create).not.toHaveBeenCalled();
  });

  it('continues the stuck-refund report from the stored cursor without a cursor argument', async () => {
    const db = getDb().client;
    await db.pendingRefund.createMany({ data: Array.from({ length: 150 }, (_, index) => ({
      id: `c${String(index).padStart(3, '0')}`,
      stripeRefundId: `re_cursor_${index}`,
      paymentIntentId: `pi_cursor_${index}`,
      subjectKind: 'REGISTRATION' as const,
      subjectId: `reg_cursor_${index}`,
      eventId: 'evt_cursor',
      status: 'PENDING' as const,
      createdAt: old,
    })) });
    const first = await reconcileStuckPendingRefunds(now);
    expect(first.lockHeld).toBe(false);
    expect(first.stuck).toHaveLength(100);
    expect(first.hasMore).toBe(true);
    const stored = await db.auditLog.findUnique({ where: { id: PENDING_REFUND_RECONCILE_CURSOR_ID } });
    expect(stored?.diff).toEqual({ cursor: first.cursor });
    const second = await reconcileStuckPendingRefunds(now);
    expect(second.stuck).toHaveLength(50);
    expect(second.hasMore).toBe(false);
    expect(second.stuck.map(row => row.stripeRefundId)).toEqual(Array.from({ length: 50 }, (_, index) => `re_cursor_${index + 100}`));
    expect(await db.pendingRefund.count({ where: { status: 'PENDING' } })).toBe(150);
    expect(await db.auditLog.findUnique({ where: { id: PENDING_REFUND_RECONCILE_CURSOR_ID } })).toMatchObject({
      diff: { cursor: null },
    });
  });

  it('selects a payment-suffixed failed activity row', async () => {
    const { db, event, registration } = await seat();
    vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', 'true');
    const legacyKey = `${name}:${registration.id}`;
    const activityKey = rejectedActivityKey(legacyKey, false, 'pi_suffix_1');
    await db.domainEvent.create({ data: {
      id: activityRowId(event.id, name, activityKey),
      name, eventId: event.id, actorType: 'SYSTEM', dispatchedAt: now, createdAt: now,
      payload: {
        idempotencyKey: activityKey, refundStatus: 'failed', stripePaymentId: 'pi_suffix_1', sessionId: 'in_suffix_1',
        subjectKind: 'registration', subjectId: registration.id, refundAttempt: 0, retryAt: now.getTime() - 1_000,
      },
    } });
    await retryDueInvoiceRefunds({ now });
    expect(seam.create).toHaveBeenCalledWith({ payment_intent: 'pi_suffix_1' }, expect.any(Object));
    expect(await db.registration.findUnique({ where: { id: registration.id } })).toMatchObject({ status: 'CONFIRMED' });
  });

  it('selects an unsuffixed failed row written by the terminal webhook path', async () => {
    const { db, event, registration } = await seat();
    await invoiceOwn(db, event.id, registration.id);
    vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', 'true');
    const idempotencyKey = `${name}:${registration.id}`;
    const createdAt = new Date(now.getTime() - 2 * 3_600_000);
    await db.pendingRefund.create({ data: {
      stripeRefundId: 're_unsuffixed_1', paymentIntentId: 'pi_unsuffixed_1', subjectKind: 'REGISTRATION',
      subjectId: registration.id, eventId: event.id, status: 'FAILED', createdAt,
    } });
    await db.domainEvent.create({ data: {
      id: activityRowId(event.id, name, idempotencyKey),
      name, eventId: event.id, actorType: 'SYSTEM', dispatchedAt: createdAt, createdAt,
      payload: {
        idempotencyKey, eventId: event.id, subjectKind: 'registration', subjectId: registration.id,
        registrationId: registration.id, refundStatus: 'failed', stripeRefundId: 're_unsuffixed_1',
        code: 'ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED',
        summary: 'Captured payment not confirmed: registration is CANCELLED (REFUND FAILED — manual reconciliation required)',
      },
    } });
    await retryDueInvoiceRefunds({ now });
    expect(seam.create).toHaveBeenCalledWith(
      { payment_intent: 'pi_unsuffixed_1' },
      { idempotencyKey: expect.stringContaining(':attempt-') },
    );
  });

  it('selects a failed PendingRefund that has no activity row', async () => {
    const { db, event, registration } = await seat();
    await invoiceOwn(db, event.id, registration.id);
    vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', 'true');
    await db.pendingRefund.create({ data: {
      stripeRefundId: 're_orphan_1', paymentIntentId: 'pi_orphan_1', subjectKind: 'REGISTRATION',
      subjectId: registration.id, eventId: event.id, status: 'FAILED', createdAt: now,
    } });
    await retryDueInvoiceRefunds({ now });
    expect(seam.create).toHaveBeenCalledWith({ payment_intent: 'pi_orphan_1' }, expect.any(Object));
    expect(await db.domainEvent.count({ where: { name } })).toBe(1);
    expect(await db.registration.findUnique({ where: { id: registration.id } })).toMatchObject({ status: 'CONFIRMED' });
  });

  it('does not retry a still-pending refund until a later page sees it failed', async () => {
    const { db, event, registration } = await seat();
    await invoiceOwn(db, event.id, registration.id);
    vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', 'true');
    await db.pendingRefund.create({ data: {
      stripeRefundId: 're_later_1', paymentIntentId: 'pi_later_1', subjectKind: 'REGISTRATION',
      subjectId: registration.id, eventId: event.id, status: 'PENDING',
    } });
    await db.domainEvent.create({ data: {
      id: `act_later_${registration.id}`, name, eventId: event.id, actorType: 'SYSTEM', dispatchedAt: now, createdAt: now,
      payload: {
        refundStatus: 'pending', stripePaymentId: 'pi_later_1', stripeRefundId: 're_later_1',
        subjectKind: 'registration', subjectId: registration.id, retryAt: now.getTime() + 3_600_000,
      },
    } });
    await expect(retryDueInvoiceRefunds({ now })).resolves.toMatchObject({ attempted: 0 });
    expect(seam.create).not.toHaveBeenCalled();
    await db.pendingRefund.update({ where: { stripeRefundId: 're_later_1' }, data: { status: 'FAILED' } });
    const next = await retryDueInvoiceRefunds({ now });
    expect(next.attempted).toBe(1);
    expect(seam.create).toHaveBeenCalledWith({ payment_intent: 'pi_later_1' }, expect.any(Object));
  });

  it('retries an unconfirmed failure with the original capture key and a confirmed failure with an attempt key', async () => {
    const { db, event, registration } = await seat();
    vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', 'true');
    const original = `conference-os-refund-${rejectedRefundScope(`registration-${registration.id}`, false, 'pi_confirmed_1')}`;
    await db.domainEvent.create({ data: {
      id: `act_confirmed_${registration.id}`, name, eventId: event.id, actorType: 'SYSTEM', dispatchedAt: now, createdAt: now,
      payload: {
        refundStatus: 'failed', stripePaymentId: 'pi_confirmed_1', stripeRefundId: 're_confirmed_1', sessionId: 'in_due_1',
        subjectKind: 'registration', subjectId: registration.id, refundAttempt: 1, retryAt: now.getTime() - 1_000,
      },
    } });
    await retryDueInvoiceRefunds({ now });
    expect(seam.create).toHaveBeenCalledWith(
      { payment_intent: 'pi_confirmed_1' },
      { idempotencyKey: `${original}:attempt-2` },
    );
  });

  it('creates once when two claims overlap', async () => {
    const { db, event, registration } = await seat();
    vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', 'true');
    await db.domainEvent.create({ data: {
      id: `act_overlap_${registration.id}`, name, eventId: event.id, actorType: 'SYSTEM', dispatchedAt: now, createdAt: now,
      payload: {
        refundStatus: 'failed', stripePaymentId: 'pi_overlap_1', sessionId: 'in_due_1',
        subjectKind: 'registration', subjectId: registration.id, refundAttempt: 0, retryAt: now.getTime() - 1_000,
      },
    } });
    const [left, right] = await Promise.all([
      retryDueInvoiceRefunds({ now }),
      retryDueInvoiceRefunds({ now }),
    ]);
    expect(seam.create).toHaveBeenCalledTimes(1);
    expect(left.attempted + right.attempted).toBe(1);
  });

  it('applies an early terminal delivery instead of leaving the inserted refund PENDING', async () => {
    const { db, event, registration, ticket } = await seat();
    vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', 'true');
    seam.create.mockResolvedValue({ id: 're_early_1', status: 'pending' });
    await db.domainEvent.create({ data: {
      id: `act_early_${registration.id}`, name, eventId: event.id, actorType: 'SYSTEM', dispatchedAt: now, createdAt: now,
      payload: {
        refundStatus: 'failed', stripePaymentId: 'pi_early_1', sessionId: 'in_early_1',
        subjectKind: 'registration', subjectId: registration.id, refundAttempt: 0, retryAt: now.getTime() - 1_000,
      },
    } });
    await expect(recordTerminalRefundUpdated({ id: 're_early_1', status: 'succeeded' })).resolves.toEqual({ stored: true });
    await expect(recordTerminalRefundUpdated({ id: 're_early_1', status: 'failed' })).resolves.toEqual({ stored: false });
    expect(await db.auditLog.findUnique({ where: { id: 'invoice-refund-terminal:re_early_1' } })).toMatchObject({
      diff: { refundId: 're_early_1', status: 'succeeded' },
    });
    await retryDueInvoiceRefunds({ now });
    expect(await db.pendingRefund.findUnique({ where: { stripeRefundId: 're_early_1' } })).toMatchObject({ status: 'SUCCEEDED' });
    expect(await db.domainEvent.findUnique({ where: { id: `act_early_${registration.id}` } })).toMatchObject({
      payload: {
        refundStatus: 'succeeded',
        summary: 'Captured payment not confirmed: registration is CANCELLED (refunded)',
        code: 'ERR_PAY_LOG_CAPTURED_PAYMENT_REJECTED',
      },
    });
    await expect(recordTerminalRefundUpdated({ id: 're_early_1', status: 'failed' })).resolves.toEqual({ stored: false });
    expect(await db.registration.findUnique({ where: { id: registration.id } })).toMatchObject({ status: 'CONFIRMED' });
    expect(await db.ticketType.findUnique({ where: { id: ticket.id } })).toMatchObject({ quantity: 10 });
  });

  it('writes a review row for an exhausted checkout session and leaves seats unchanged', async () => {
    const { db, event, registration, ticket } = await seat();
    vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', 'true');
    await db.domainEvent.create({ data: {
      id: `act_cs_${registration.id}`, name, eventId: event.id, actorType: 'SYSTEM', dispatchedAt: now, createdAt: now,
      payload: {
        refundStatus: 'failed', stripePaymentId: 'pi_cs_1', sessionId: 'cs_owned_1', reason: 'invoice_owned',
        subjectKind: 'registration', subjectId: registration.id, refundAttempt: 3, retryAt: now.getTime() - 1_000,
      },
    } });
    await retryDueInvoiceRefunds({ now });
    expect(seam.create).not.toHaveBeenCalled();
    expect(await db.auditLog.count({ where: { action: 'invoice.refund_review', entityId: registration.id } })).toBe(1);
    expect(await db.auditLog.count({ where: { action: 'invoice.refund_review', entityId: 'cs_owned_1' } })).toBe(0);
    expect(await db.registration.findUnique({ where: { id: registration.id } })).toMatchObject({ status: 'CONFIRMED' });
    expect(await db.ticketType.findUnique({ where: { id: ticket.id } })).toMatchObject({ quantity: 10 });
  });

  it('keeps a reserved unconfirmed attempt retryable inside the capture window', async () => {
    const { db, event, registration } = await seat();
    vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', 'true');
    const key = `conference-os-refund-${rejectedRefundScope(`registration-${registration.id}`, false, 'pi_reserved_1')}`;
    await db.domainEvent.create({ data: {
      id: `act_reserved_${registration.id}`, name, eventId: event.id, actorType: 'SYSTEM', dispatchedAt: now, createdAt: now,
      payload: {
        refundStatus: 'failed', stripePaymentId: 'pi_reserved_1', sessionId: 'in_reserved_1',
        subjectKind: 'registration', subjectId: registration.id, refundAttempt: 3,
        refundIdempotencyScope: key, retryAt: now.getTime() - 1_000,
      },
    } });
    await retryDueInvoiceRefunds({ now });
    expect(seam.create).toHaveBeenCalledWith({ payment_intent: 'pi_reserved_1' }, { idempotencyKey: key });
    expect(await db.auditLog.count({ where: { action: 'invoice.refund_review' } })).toBe(0);
  });

  it('continues later claims when one create throws and keeps the failed claim on its saved key', async () => {
    const { db, event, registration } = await seat();
    vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', 'true');
    const firstKey = `conference-os-refund-${rejectedRefundScope(`registration-${registration.id}`, false, 'pi_throw_1')}`;
    await db.domainEvent.createMany({ data: [
      {
        id: 'a_throw', name, eventId: event.id, actorType: 'SYSTEM', dispatchedAt: now, createdAt: now,
        payload: {
          refundStatus: 'failed', stripePaymentId: 'pi_throw_1', sessionId: 'in_due_1',
          subjectKind: 'registration', subjectId: registration.id, refundAttempt: 0, retryAt: now.getTime() - 1_000,
        },
      },
      {
        id: 'b_next', name, eventId: event.id, actorType: 'SYSTEM', dispatchedAt: now, createdAt: now,
        payload: {
          refundStatus: 'failed', stripePaymentId: 'pi_next_1', sessionId: 'in_due_1',
          subjectKind: 'registration', subjectId: registration.id, refundAttempt: 0, retryAt: now.getTime() - 1_000,
        },
      },
    ] });
    seam.create.mockImplementation(async (_body: { payment_intent: string }) => {
      if (_body.payment_intent === 'pi_throw_1') throw new Error('stripe unavailable');
      return { id: 're_next_1', status: 'failed' };
    });
    const result = await retryDueInvoiceRefunds({ now });
    expect(result.attempted).toBe(1);
    expect(seam.create).toHaveBeenCalledWith({ payment_intent: 'pi_next_1' }, expect.any(Object));
    const thrown = await db.domainEvent.findUnique({ where: { id: 'a_throw' } });
    expect(thrown?.payload).toMatchObject({ refundIdempotencyScope: firstKey });
    expect((thrown?.payload as { disposition?: unknown }).disposition).toBeUndefined();
    expect(seam.logError).toHaveBeenCalledWith(
      'Invoice refund retry create failed',
      undefined,
      expect.objectContaining({ code: 'ERR_PAY_LOG_CAPTURED_PAYMENT_REFUND_FAILED' }),
    );
  });

  it('backs off a resumed unfinished claim instead of resending it on every run', async () => {
    const { db, event, registration } = await seat();
    vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', 'true');
    const key = `conference-os-refund-${rejectedRefundScope(`registration-${registration.id}`, false, 'pi_resume_1')}`;
    await db.domainEvent.create({ data: {
      id: 'a_resume', name, eventId: event.id, actorType: 'SYSTEM', dispatchedAt: now, createdAt: now,
      payload: {
        refundStatus: 'failed', stripePaymentId: 'pi_resume_1', sessionId: 'in_resume_1',
        subjectKind: 'registration', subjectId: registration.id, refundAttempt: 1,
        refundIdempotencyScope: key, refundOutcomePending: true, retryAt: now.getTime() - 1_000,
      },
    } });
    seam.create.mockRejectedValue(new Error('stripe unavailable'));
    await retryDueInvoiceRefunds({ now });
    expect(seam.create).toHaveBeenCalledTimes(1);
    expect(seam.create).toHaveBeenCalledWith({ payment_intent: 'pi_resume_1' }, { idempotencyKey: key });
    const row = await db.domainEvent.findUnique({ where: { id: 'a_resume' } });
    expect((row?.payload as { retryAt?: number }).retryAt).toBeGreaterThan(now.getTime());
    await retryDueInvoiceRefunds({ now: new Date(now.getTime() + 5 * 60_000) });
    expect(seam.create).toHaveBeenCalledTimes(1);
  });

  it('does not replace a newer bound refund with an older failed ledger row', async () => {
    const { db, event, registration } = await seat();
    vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', 'true');
    const createdAt = new Date(now.getTime() - 3 * 3_600_000);
    await db.pendingRefund.create({ data: {
      stripeRefundId: 're_bound_old', paymentIntentId: 'pi_bound_1', subjectKind: 'REGISTRATION',
      subjectId: registration.id, eventId: event.id, status: 'FAILED', createdAt,
    } });
    await db.domainEvent.create({ data: {
      id: `act_bound_${registration.id}`, name, eventId: event.id, actorType: 'SYSTEM', dispatchedAt: createdAt, createdAt,
      payload: {
        refundStatus: 'pending', stripePaymentId: 'pi_bound_1', stripeRefundId: 're_bound_new', sessionId: 'in_bound_1',
        subjectKind: 'registration', subjectId: registration.id, refundAttempt: 2, retryAt: null,
      },
    } });
    await retryDueInvoiceRefunds({ now, cursor: 'zz_after_everything' });
    expect(seam.create).not.toHaveBeenCalled();
    expect(await db.domainEvent.findUnique({ where: { id: `act_bound_${registration.id}` } })).toMatchObject({
      payload: { stripeRefundId: 're_bound_new', refundStatus: 'pending' },
    });
  });

  it('does not overwrite an existing succeeded activity row when an old orphan ledger row is reviewed', async () => {
    const { db, event, registration } = await seat();
    vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', 'true');
    const stale = new Date(now.getTime() - 8 * 24 * 3_600_000);
    await db.pendingRefund.create({ data: {
      stripeRefundId: 're_orphan_done', paymentIntentId: 'pi_orphan_done', subjectKind: 'REGISTRATION',
      subjectId: registration.id, eventId: event.id, status: 'FAILED', createdAt: stale,
    } });
    const idempotencyKey = `${name}:${registration.id}:pi_orphan_done`;
    const id = activityRowId(event.id, name, idempotencyKey);
    await db.domainEvent.create({ data: {
      id, name, eventId: event.id, actorType: 'SYSTEM', dispatchedAt: now, createdAt: now,
      payload: {
        idempotencyKey, refundStatus: 'succeeded', stripePaymentId: 'pi_other_done', stripeRefundId: 're_other_done',
        sessionId: 'in_done_1', subjectKind: 'registration', subjectId: registration.id,
      },
    } });
    await retryDueInvoiceRefunds({ now });
    expect(seam.create).not.toHaveBeenCalled();
    expect(await db.domainEvent.findUnique({ where: { id } })).toMatchObject({
      payload: { refundStatus: 'succeeded', stripeRefundId: 're_other_done' },
    });
    expect((await db.domainEvent.findUnique({ where: { id } }))?.payload).not.toMatchObject({ disposition: 'manual_review' });
  });


  it('sends one refund when two due activity rows share a subject and payment', async () => {
    const { db, event, registration } = await seat();
    vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', 'true');
    const base = {
      refundStatus: 'failed', stripePaymentId: 'pi_dup_rows', sessionId: 'in_dup_rows',
      subjectKind: 'registration', subjectId: registration.id, retryAt: now.getTime() - 1_000,
    };
    await db.domainEvent.create({ data: {
      id: 'act_dup_rows_a', name, eventId: event.id, actorType: 'SYSTEM', dispatchedAt: now, createdAt: now,
      payload: { ...base, stripeRefundId: 're_dup_rows_a', refundAttempt: 1 },
    } });
    await db.domainEvent.create({ data: {
      id: 'act_dup_rows_b', name, eventId: event.id, actorType: 'SYSTEM', dispatchedAt: now, createdAt: now,
      payload: { ...base, refundAttempt: 0, idempotencyKey: rejectedActivityKey(name + ':' + registration.id, true, 'pi_dup_rows') },
    } });
    await retryDueInvoiceRefunds({ now });
    expect(seam.create).toHaveBeenCalledTimes(1);
    expect(await db.domainEvent.findUnique({ where: { id: 'act_dup_rows_b' } })).toMatchObject({
      payload: { refundRetrySuppressed: true },
    });
    seam.create.mockClear();
    // The duplicate stays suppressed while the owning row waits out its backoff and retries alone.
    await retryDueInvoiceRefunds({ now: new Date(now.getTime() + 2 * 3_600_000) });
    expect(seam.create).not.toHaveBeenCalled();
    await retryDueInvoiceRefunds({ now: new Date(now.getTime() + 7 * 3_600_000) });
    expect(seam.create).toHaveBeenCalledTimes(1);
    expect(seam.create).toHaveBeenCalledWith(
      { payment_intent: 'pi_dup_rows' },
      { idempotencyKey: 'conference-os-refund-registration-' + registration.id + '-pi_dup_rows:attempt-3' },
    );
  });

  it('does not retry a failed activity whose bound refund later succeeded in the ledger', async () => {
    const { db, event, registration } = await seat();
    vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', 'true');
    await db.domainEvent.create({ data: {
      id: `act_${registration.id}`, name, eventId: event.id, actorType: 'SYSTEM', dispatchedAt: now, createdAt: now,
      payload: {
        refundStatus: 'failed', stripePaymentId: 'pi_late_ok', sessionId: 'in_late_ok', stripeRefundId: 're_late_ok',
        subjectKind: 'registration', subjectId: registration.id, refundAttempt: 1, retryAt: now.getTime() - 1_000,
      },
    } });
    await db.pendingRefund.create({ data: {
      stripeRefundId: 're_late_ok', paymentIntentId: 'pi_late_ok', subjectKind: 'REGISTRATION',
      subjectId: registration.id, eventId: event.id, status: 'SUCCEEDED', resolvedAt: now,
    } });
    await retryDueInvoiceRefunds({ now });
    expect(seam.create).not.toHaveBeenCalled();
  });

  it('does not recover a failed orphan ledger row when the same payment already has a succeeded refund', async () => {
    const { db, event, registration } = await seat();
    vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', 'true');
    await db.pendingRefund.create({ data: {
      stripeRefundId: 're_orphan_failed', paymentIntentId: 'pi_orphan_ok', subjectKind: 'REGISTRATION',
      subjectId: registration.id, eventId: event.id, status: 'FAILED', resolvedAt: old,
    } });
    await db.pendingRefund.create({ data: {
      stripeRefundId: 're_orphan_ok', paymentIntentId: 'pi_orphan_ok', subjectKind: 'REGISTRATION',
      subjectId: registration.id, eventId: event.id, status: 'SUCCEEDED', resolvedAt: now,
    } });
    await retryDueInvoiceRefunds({ now });
    expect(seam.create).not.toHaveBeenCalled();
  });

  it('does not retry a failed ordinary-checkout activity that has no sessionId', async () => {
    const { db, event, registration } = await seat();
    vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', 'true');
    await db.domainEvent.create({ data: {
      id: 'act_nosession_' + registration.id, name, eventId: event.id, actorType: 'SYSTEM', dispatchedAt: now, createdAt: now,
      payload: {
        refundStatus: 'failed', stripePaymentId: 'pi_nosession_checkout', stripeRefundId: 're_nosession_checkout',
        subjectKind: 'registration', subjectId: registration.id, refundAttempt: 0, retryAt: now.getTime() - 1_000,
      },
    } });
    await retryDueInvoiceRefunds({ now });
    expect(seam.create).not.toHaveBeenCalled();
  });

  it('retries a failed invoice activity that has no sessionId when the subject is invoice-owned', async () => {
    const { db, event, registration } = await seat();
    await invoiceOwn(db, event.id, registration.id);
    vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', 'true');
    await db.domainEvent.create({ data: {
      id: 'act_nosession_invoice_' + registration.id, name, eventId: event.id, actorType: 'SYSTEM', dispatchedAt: now, createdAt: now,
      payload: {
        refundStatus: 'failed', stripePaymentId: 'pi_nosession_invoice', stripeRefundId: 're_nosession_invoice',
        subjectKind: 'registration', subjectId: registration.id, refundAttempt: 0, retryAt: now.getTime() - 1_000,
      },
    } });
    const result = await retryDueInvoiceRefunds({ now });
    expect(result.attempted).toBe(1);
    expect(seam.create).toHaveBeenCalledTimes(1);
    expect(seam.create).toHaveBeenCalledWith(
      { payment_intent: 'pi_nosession_invoice' },
      expect.objectContaining({ idempotencyKey: expect.stringContaining(':attempt-') }),
    );
  });

  it('does not recover a failed orphan ledger row for an ordinary checkout subject', async () => {
    const { db, event, registration } = await seat();
    vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', 'true');
    await db.pendingRefund.create({ data: {
      stripeRefundId: 're_checkout_orphan', paymentIntentId: 'pi_checkout_orphan', subjectKind: 'REGISTRATION',
      subjectId: registration.id, eventId: event.id, status: 'FAILED', createdAt: now,
    } });
    await retryDueInvoiceRefunds({ now });
    expect(seam.create).not.toHaveBeenCalled();
    expect(await db.domainEvent.count({ where: { name } })).toBe(0);
  });

}, { runChild: createSetsidPostgresRunner() });
