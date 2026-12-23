/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createSetsidPostgresRunner, describeWithPostgres } from '../helpers/postgres-harness';
import { ACTIVITY_EVENT_NAMES } from '@/lib/activity-write';
import { rejectedRefundScope } from '@/lib/payments/rejected-payment-refund';

const seam = vi.hoisted(() => ({
  db: undefined as PrismaClient | undefined,
  create: vi.fn(),
}));

vi.mock('@/lib/db', () => ({ get prisma() { return seam.db; } }));
vi.mock('@/lib/logger', () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock('@/lib/stripe', () => ({
  stripe: { refunds: { create: (...args: unknown[]) => seam.create(...args) } },
}));

import { sweepStuckPendingRefunds } from '@/inngest/pending-refund-reconciliation';
import { retryDueInvoiceRefunds } from '@/lib/payments/invoice-refund-retries';

const now = new Date('2026-08-29T14:00:00.000Z');
const old = new Date('2026-08-26T12:00:00.000Z');
const name = ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected;

describeWithPostgres('bounded pending-refund sweep (#665)', getDb => {
  beforeEach(async () => {
    seam.db = getDb().client;
    seam.create.mockReset();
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
    return { db, event, registration };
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
      const raced = await Promise.race([
        sweepStuckPendingRefunds(now),
        new Promise<never>((_, reject) => { setTimeout(() => reject(new Error('lock wait')), 2_000); }),
      ]);
      expect(raced).toEqual({ stuckCount: 0, stuck: [], hasMore: false, cursor: null });
    } finally {
      release();
      await holder;
      await other.$disconnect();
    }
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
    expect(seam.create).toHaveBeenCalledTimes(1);
    expect(seam.create).toHaveBeenCalledWith(
      { payment_intent: 'pi_due_1' },
      { idempotencyKey: `conference-os-refund-${scope}:attempt-1` },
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
}, { runChild: createSetsidPostgresRunner() });
