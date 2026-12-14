/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import type Stripe from 'stripe';
import { createSetsidPostgresRunner, describeWithPostgres } from '../helpers/postgres-harness';
import { occupyingInventoryWhere } from '@/app/(public)/events/[eventSlug]/register/inventory-core';
import { STRIPE_INVOICE_OPEN_HOLD_UNTIL } from '@/lib/ticketing/inventory-policy';
import { ACTIVITY_EVENT_NAMES, activityRowId } from '@/lib/activity-write';

const seam = vi.hoisted(() => ({ db: undefined as PrismaClient | undefined, warn: vi.fn(), retrieve: vi.fn(), intents: vi.fn(), create: vi.fn(), list: vi.fn(), refund: vi.fn() }));
vi.mock('@/lib/db', () => ({ get prisma() { return seam.db; } }));
vi.mock('@/lib/stripe', () => ({ stripe: { invoices: { retrieve: seam.retrieve }, paymentIntents: { retrieve: seam.intents }, refunds: { create: seam.create, list: seam.list, retrieve: seam.refund } } }));
vi.mock('@/lib/logger', async original => ({ ...await original<typeof import('@/lib/logger')>(), createLogger: () => ({ warn: seam.warn, info: vi.fn(), error: vi.fn() }) }));
import { createPrismaPaymentStateStore, handlePaymentLifecycleEvent, type StripeCanonicalReader } from '@/lib/registration-payment-state';
import { reconcileCheckInScan } from '@/lib/checkin-reconciliation';
import { transferUnavailableReason } from '@/lib/ticket-transfer';
import { registrationGrantsWorkshopAccess } from '@/lib/workshop-access';
import { createMemoryIdempotencyStore } from '@/lib/idempotency';
import { refundCapturedPayment, retryDueInvoiceRefunds } from '@/lib/payments/rejected-payment-refund';
import { handleTicketInvoiceEvent, voidStripeInvoiceForOrder } from '@/lib/payments/ticket-invoice';

describeWithPostgres('invoice settlement foundation (#665)', getDb => {
  const now = new Date('2026-12-06T12:00:00Z');
  const hour = 3600_000;
  let invoice: Stripe.Invoice;
  let captures: Map<string, Stripe.PaymentIntent>;
  let effects: Map<string, Stripe.Refund>;
  let refundStatus: Stripe.Refund['status'];
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(now); vi.clearAllMocks();
    seam.db = getDb().client; effects = new Map(); captures = new Map(); refundStatus = 'succeeded';
    seam.retrieve.mockImplementation(async () => structuredClone(invoice));
    seam.intents.mockImplementation(async id => structuredClone(captures.get(id)));
    seam.list.mockImplementation(async ({ payment_intent }) => ({ has_more: false, data: [...effects.values()].filter(row => row.payment_intent === payment_intent) }));
    seam.refund.mockImplementation(async id => [...effects.values()].find(row => row.id === id));
    seam.create.mockImplementation(async ({ payment_intent }, { idempotencyKey }) => {
      const existing = effects.get(idempotencyKey);
      if (existing && existing.payment_intent !== payment_intent) throw Object.assign(new Error('synthetic parameter conflict'), { type: 'StripeIdempotencyError' });
      if (existing) return existing;
      const row = { id: `re_${randomUUID()}`, payment_intent, status: refundStatus, amount: captures.get(payment_intent)!.amount_received, created: Math.floor(Date.now() / 1000) } as Stripe.Refund;
      effects.set(idempotencyKey, row); return row;
    });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });
  function payment(id = 'pi_cover', amount = 2000, status = 'paid') {
    captures.set(id, { id, amount, amount_received: amount, currency: 'usd', status: 'succeeded', created: now.getTime() / 1000 } as Stripe.PaymentIntent);
    return { status, status_transitions: { paid_at: now.getTime() / 1000, canceled_at: null }, amount_paid: amount, currency: 'usd', payment: { type: 'payment_intent', payment_intent: id } } as Stripe.InvoicePayment;
  }
  async function fixture(bound = true, cancelled = false) {
    const db = getDb().client;
    const event = await db.event.create({ data: { name: 'Settlement fixture', slug: randomUUID(), startDate: now, endDate: now, totalCapacity: 2, ticketTypes: { create: { name: 'General', price: 1000, quantity: 2 } } }, include: { ticketTypes: true } });
    const order = await db.ticketOrder.create({ data: { requestKey: randomUUID(), eventId: event.id, purchaserFirstName: 'Test', purchaserLastName: 'Buyer', purchaserEmail: 'test@example.com', billingCompany: 'Test', billingContactName: 'Test Buyer', billingEmail: 'test@example.com', billingAddress: 'Test', amountCents: 2000, dueAt: now,
      invoice: { create: { number: randomUUID(), amountCents: 2000, dueAt: now } }, registrations: { create: [0, 1].map(() => ({ eventId: event.id, ticketTypeId: event.ticketTypes[0].id, firstName: 'Test', lastName: 'Buyer', email: 'test@example.com', status: cancelled ? 'CANCELLED' as const : 'PENDING' as const, inventoryExpiresAt: bound ? STRIPE_INVOICE_OPEN_HOLD_UNTIL : new Date(now.getTime() + hour) })) } }, include: { invoice: true, registrations: { orderBy: { id: 'asc' } } } });
    invoice = { id: `in_${randomUUID().replaceAll('-', '')}`, status: 'paid', collection_method: 'send_invoice', livemode: false, currency: 'usd', amount_paid: 2000, amount_due: 2000, metadata: { ticketInvoiceId: order.invoice!.id, ticketOrderId: order.id, eventId: event.id }, payments: { has_more: false, data: [payment()] } } as unknown as Stripe.Invoice;
    if (bound) await db.ticketOrder.update({ where: { id: order.id }, data: { stripeInvoiceId: invoice.id } });
    const deliver = (type: Stripe.Event.Type = 'invoice.paid', object: unknown = structuredClone(invoice)) => handleTicketInvoiceEvent({ type, data: { object: object as Stripe.Invoice } });
    const state = async () => ({ order: await db.ticketOrder.findUnique({ where: { id: order.id } }), invoice: await db.ticketInvoice.findUnique({ where: { id: order.invoice!.id } }), seats: await db.registration.findMany({ where: { ticketOrderId: order.id }, orderBy: { id: 'asc' } }), occupied: await db.registration.count({ where: occupyingInventoryWhere({ eventId: event.id }) }) });
    const audits = () => db.auditLog.findMany({ where: { entityId: { in: [invoice.id, order.invoice!.id] } }, orderBy: { id: 'asc' } });
    const activities = () => db.domainEvent.findMany({ where: { eventId: event.id } });
    return { db, event, order, deliver, state, audits, activities };
  }

  async function terminal(refund: Stripe.Refund) {
    return handlePaymentLifecycleEvent({ event: { id: `evt_${randomUUID()}`, type: 'refund.updated', data: { object: { id: refund.id } } },
      stripe: { retrieveRefund: async () => refund } as unknown as StripeCanonicalReader, idempotencyStore: createMemoryIdempotencyStore() });
  }

  it.each(['pi_first', 'pi_second'])('funded capture refund and restoration use durable order identity: %s', async captureName => {
    const suffix = randomUUID().replaceAll('-', ''), paymentIntent = `${captureName}_${suffix}`;
    const f = await fixture(); invoice.payments!.data = [payment(`pi_first_${suffix}`, 800), payment(`pi_second_${suffix}`, 1200)]; await f.deliver();
    const funded = await f.state(); expect(funded.seats.map(row => row.stripePaymentId)).toEqual([null, null]);
    const unrelated = await fixture(); await unrelated.deliver(); const untouched = await unrelated.state();
    const refund = { id: 're_funded', payment_intent: paymentIntent, amount: captures.get(paymentIntent)!.amount_received, status: 'succeeded' } as Stripe.Refund;
    const outcomes = await Promise.all([terminal(refund), terminal(refund)]); const cancelled = await f.state();
    expect(outcomes.flatMap(row => row.transitions)).toEqual(expect.arrayContaining(funded.seats.map(row => ({ registrationId: row.id, from: 'CONFIRMED', to: 'CANCELLED' }))));
    expect(outcomes.flatMap(row => row.transitions)).toHaveLength(2);
    expect(cancelled.seats.map(row => row.status)).toEqual(['CANCELLED', 'CANCELLED']); expect(cancelled.occupied).toBe(0);
    expect(cancelled.order).toEqual(funded.order); expect(cancelled.invoice).toEqual(funded.invoice);
    await terminal(refund); expect(await f.state()).toEqual(cancelled);
    refund.status = 'failed'; const restored = await Promise.all([terminal(refund), terminal(refund)]); expect(await f.state()).toEqual(funded);
    expect(restored.flatMap(row => row.transitions)).toEqual(expect.arrayContaining(funded.seats.map(row => ({ registrationId: row.id, from: 'CANCELLED', to: 'CONFIRMED' }))));
    expect(restored.flatMap(row => row.transitions)).toHaveLength(2);
    await terminal(refund); expect(await f.state()).toEqual(funded); expect(await unrelated.state()).toEqual(untouched);
    expect(await f.db.auditLog.count({ where: { entityId: { in: funded.seats.map(row => row.id) }, action: 'registration.external_refund' } })).toBe(2);
    expect(await f.db.auditLog.count({ where: { entityId: { in: funded.seats.map(row => row.id) }, action: 'registration.refund_failed' } })).toBe(2);
    const retry = { ...refund, id: 're_funded_retry', status: 'succeeded' } as Stripe.Refund;
    expect((await terminal(retry)).transitions).toHaveLength(2); expect(await f.state()).toEqual(cancelled);
    expect((await terminal(retry)).transitions).toHaveLength(0); await terminal(refund); expect(await f.state()).toEqual(cancelled);
    expect((await f.db.auditLog.findUniqueOrThrow({ where: { id: `invoice-capture-refund:${funded.order!.stripeInvoiceId}:${paymentIntent}` } })).diff).toMatchObject({ refundStatus: 'succeeded', stripeRefundId: retry.id });

  });
  it.each([false, true])('multi-capture refund blockers preserve later cancellation; cancelled=%s', async cancelled => {
    const f = await fixture(), suffix = randomUUID().replaceAll('-', '');
    const first = `pi_first_${suffix}`, second = `pi_second_${suffix}`;
    invoice.payments!.data = [payment(first, 800), payment(second, 1200)]; await f.deliver(); const funded = await f.state();
    const refunds = [first, second].map((id, index) => ({ id: `re_${index}`, payment_intent: id, amount: captures.get(id)!.amount_received, status: 'succeeded' } as Stripe.Refund));
    await terminal(refunds[0]); await terminal(refunds[1]);
    refunds[0].status = 'failed'; await terminal(refunds[0]); expect((await f.state()).seats.map(row => row.status)).toEqual(['CANCELLED', 'CANCELLED']);
    if (cancelled) {
      vi.setSystemTime(now.getTime() + 1);
      await f.db.auditLog.createMany({ data: funded.seats.map(row => ({ actorType: 'SYSTEM' as const, actorId: 'fixture', action: 'registration.cancel', entityType: 'Registration', entityId: row.id, diff: { status: 'CANCELLED', previousStatus: 'CANCELLED' } })) });
    }
    refunds[1].status = 'failed'; await terminal(refunds[1]);
    expect((await f.state()).seats.map(row => row.status)).toEqual(Array(2).fill(cancelled ? 'CANCELLED' : 'CONFIRMED'));
    const state = await f.state(); await terminal(refunds[1]); expect(await f.state()).toEqual(state);
  });
  it.each(['partial', 'rebound', 'disputed'])('capture refunds cannot invent seat attribution or bypass %s evidence', async mode => {
    const f = await fixture(), suffix = randomUUID().replaceAll('-', ''), paymentIntent = `pi_second_${suffix}`;
    invoice.payments!.data = [payment(`pi_first_${suffix}`, 800), payment(paymentIntent, 1200)]; await f.deliver();
    if (mode === 'rebound') await f.db.ticketOrder.update({ where: { id: f.order.id }, data: { stripeInvoiceId: 'in_other' } });
    if (mode === 'disputed') await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { status: 'DISPUTED' } });
    const before = await f.state();
    await terminal({ id: `re_${mode}`, payment_intent: paymentIntent, amount: mode === 'partial' ? 1000 : 1200, status: 'succeeded', metadata: { registrationId: f.order.registrations[0].id } } as unknown as Stripe.Refund);
    expect(await f.state()).toEqual(before);
    if (mode === 'partial') expect(await f.db.auditLog.findMany({ where: { action: 'invoice.capture_refund_reconciliation', entityId: invoice.id } })).toEqual([expect.objectContaining({ diff: { reason: 'capture_refund_requires_allocation', disposition: 'manual_review' } })]);
  });
  it.each(['pi_first', 'pi_second'].flatMap(name => [false, true].map(success => ({ name, success }))))('charge refund then failed refund restores the same capture: %s', async ({ name, success }) => {
    const f = await fixture(), suffix = randomUUID().replaceAll('-', ''), paymentIntent = `${name}_${suffix}`;
    invoice.payments!.data = [payment(`pi_first_${suffix}`, 800), payment(`pi_second_${suffix}`, 1200)]; await f.deliver();
    await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { status: 'CHECKED_IN', checkInAt: now } }); const before = await f.state();
    const amount = captures.get(paymentIntent)!.amount_received, refund = { id: 're_charge', payment_intent: paymentIntent, amount, status: 'succeeded' } as Stripe.Refund;
    await handlePaymentLifecycleEvent({ event: { id: `evt_${randomUUID()}`, type: 'charge.refunded', data: { object: { id: 'ch_funded' } } }, stripe: { retrieveCharge: async () => ({ id: 'ch_funded', payment_intent: paymentIntent, amount, amount_refunded: amount, refunded: true }) } as unknown as StripeCanonicalReader, idempotencyStore: createMemoryIdempotencyStore() });
    expect((await f.state()).seats.map(row => row.status)).toEqual(['CANCELLED', 'CANCELLED']);
    if (success) await terminal(refund); refund.status = 'failed'; await terminal(refund); expect(await f.state()).toEqual(before);
    await terminal(refund); expect(await f.state()).toEqual(before);
  });
  it('multi-capture group refund restores only its revoked reserved seats', async () => {
    const f = await fixture(), suffix = randomUUID().replaceAll('-', ''), paymentIntent = `pi_group_${suffix}`;
    const group = await f.db.groupOrder.create({ data: { requestKey: randomUUID(), eventId: f.event.id, ticketTypeId: f.event.ticketTypes[0].id, ticketOrderId: f.order.id, purchaserFirstName: 'Test', purchaserLastName: 'Buyer', purchaserEmail: 'test@example.com', quantity: 2, unitPriceCents: 1000, amountCents: 2000, paymentMethod: 'INVOICE', claimExpiresAt: new Date(now.getTime() + hour), seats: { create: f.order.registrations.map(row => ({ registrationId: row.id })) } } });
    invoice.payments!.data = [payment(paymentIntent, 800), payment(`pi_other_${suffix}`, 1200)]; await f.deliver();
    const read = () => f.db.groupOrder.findUnique({ where: { id: group.id }, include: { seats: { orderBy: { id: 'asc' } } } });
    const before = await read(), funded = await f.state();
    const refund = { id: 're_group', payment_intent: paymentIntent, amount: 800, status: 'succeeded' } as Stripe.Refund;
    await terminal(refund); expect(await read()).toMatchObject({ status: 'CANCELLED', seats: [expect.objectContaining({ revokedAt: now }), expect.objectContaining({ revokedAt: now })] });
    refund.status = 'failed'; await terminal(refund); expect(await read()).toEqual(before); expect(await f.state()).toEqual(funded);
  });
  it('a refunded capture keeps disputed seats blocked when the dispute closes', async () => {
    const f = await fixture(), suffix = randomUUID().replaceAll('-', ''), paymentIntent = `pi_disputed_${suffix}`;
    invoice.payments!.data = [payment(paymentIntent, 800), payment(`pi_other_${suffix}`, 1200)]; await f.deliver();
    const deliver = (status: string) => handlePaymentLifecycleEvent({ event: { id: `evt_${randomUUID()}`, type: status === 'needs_response' ? 'charge.dispute.created' : 'charge.dispute.closed', data: { object: { id: 'dp_refunded' } } }, stripe: { retrieveDispute: async () => ({ id: 'dp_refunded', payment_intent: paymentIntent, status, amount: 800 }) } as unknown as StripeCanonicalReader, idempotencyStore: createMemoryIdempotencyStore() });
    await deliver('needs_response'); await terminal({ id: 're_disputed', payment_intent: paymentIntent, amount: 800, status: 'succeeded' } as Stripe.Refund);
    await deliver('won'); const state = await f.state(); expect(state.seats.map(row => row.status)).toEqual(['DISPUTED', 'DISPUTED']);
    await deliver('won'); expect(await f.state()).toEqual(state);
  });
  it.each([1, 60, 0, -604799, -604800, -604801, 61, null, Number.MAX_SAFE_INTEGER, 0.5])('capture clock boundary preserves authoritative time: %s', async offset => {
    const f = await fixture(true, true), before = await f.state();
    const capturedAt = offset === null ? 0 : now.getTime() / 1000 + offset;
    invoice.payments!.data[0].status_transitions.paid_at = capturedAt;
    await f.deliver(); const valid = offset !== null && Number.isSafeInteger(capturedAt) && offset >= -604799 && offset <= 60;
    expect(effects.size).toBe(valid ? 1 : 0); expect((await f.state()).seats).toEqual(before.seats);
    const payload = (await f.activities())[0].payload;
    expect(payload).toMatchObject({ capturedAt, refundStatus: valid ? 'succeeded' : 'failed' });
    if (!valid) expect(payload).toHaveProperty('disposition', 'manual_review');
    await f.deliver(); expect(effects.size).toBe(valid ? 1 : 0);
  });
  it.each([1, 60])('small future capture can settle without shifting its refund ceiling: %s', async skew => {
    const f = await fixture(); invoice.payments!.data[0].status_transitions.paid_at = now.getTime() / 1000 + skew;
    await f.deliver(); expect((await f.state()).seats.map(row => row.status)).toEqual(['CONFIRMED', 'CONFIRMED']);
    const rejected = await fixture(true, true); invoice.payments!.data[0].status_transitions.paid_at = now.getTime() / 1000 + skew;
    vi.setSystemTime(now.getTime() + skew * 1000 + 7 * 24 * hour);
    await rejected.deliver(); expect(effects.size).toBe(0); expect((await rejected.activities())[0].payload).toHaveProperty('disposition', 'manual_review');
  });
  it.each(['invoice_local_evidence_changed', 'invoice_capture_time_missing', 'invoice_seats_not_pending'])('ticket rejection persists its actual reason: %s', async reason => {
    const f = await fixture(true, reason === 'invoice_seats_not_pending'); refundStatus = 'pending';
    if (reason === 'invoice_local_evidence_changed') {
      const retrieve = seam.intents.getMockImplementation()!;
      seam.intents.mockImplementationOnce(async (...args) => { await f.db.ticketOrder.update({ where: { id: f.order.id }, data: { stripeInvoiceId: 'in_rebound' } }); return retrieve(...args); });
    }
    if (reason === 'invoice_capture_time_missing') invoice.payments!.data[0].status_transitions.paid_at = null;
    await f.deliver(); expect((await f.activities())[0].payload).toHaveProperty('reason', reason);
    for (const refund of effects.values()) { refund.status = 'failed'; await terminal(refund); }
    expect((await f.activities())[0].payload).toHaveProperty('reason', reason);
    await f.deliver(); expect((await f.activities())[0].payload).toHaveProperty('reason', reason);
  });
  it.each(['paid-unbound', 'paid-receipt', 'other-intent'])('each local-evidence rejection branch preserves its reason: %s', async mode => {
    const f = await fixture();
    if (mode === 'paid-unbound') {
      await f.db.ticketOrder.update({ where: { id: f.order.id }, data: { stripeInvoiceId: null } });
      await f.db.ticketInvoice.update({ where: { id: f.order.invoice!.id }, data: { status: 'PAID' } });
    } else if (mode === 'paid-receipt') {
      invoice.payments!.data = [payment('pi_partialA', 800), payment('pi_partialB', 1200)]; await f.deliver();
      invoice.payments!.data = [payment('pi_late')];
    } else await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { stripePaymentId: 'pi_prior' } });
    const before = await f.state(); await f.deliver();
    expect((await f.activities())[0].payload).toMatchObject({ reason: 'invoice_local_evidence_changed', refundStatus: 'succeeded' });
    expect(await f.state()).toEqual(before); await f.deliver(); expect(effects.size).toBe(1);
  });
  it.each(['invoice_capture_rejected', 'invoice_local_evidence_changed', 'invoice_capture_time_missing', 'invoice_seats_not_pending', 'private@example.com provider error', 'invoice_unknown', undefined])('invoice reason allowlist survives claims, sweep, terminal and manual review: %s', async reason => {
    const f = await fixture(true, true), before = await f.state(); refundStatus = 'pending';
    await f.db.domainEvent.deleteMany({ where: { eventId: { not: f.event.id } } });
    await refundCapturedPayment({ id: invoice.id, payment_intent: 'pi_cover', amount_total: 2000 } as Stripe.Checkout.Session, 'unused',
      { kind: 'REGISTRATION', id: f.order.registrations[0].id, eventId: f.event.id, reason }, { capturedAt: now.getTime() / 1000 });
    const expected = reason?.startsWith('invoice_') && reason !== 'invoice_unknown' ? reason : 'invoice_capture_rejected';
    expect((await f.activities())[0].payload).toHaveProperty('reason', expected);
    const refund = [...effects.values()][0]; refund.status = 'failed'; await terminal(refund);
    expect((await f.activities())[0].payload).toHaveProperty('reason', expected);
    vi.stubEnv('STRIPE_SECRET_KEY', 'synthetic'); vi.setSystemTime(now.getTime() + hour); refundStatus = 'failed'; await retryDueInvoiceRefunds();
    expect((await f.activities())[0].payload).toHaveProperty('reason', expected);
    vi.setSystemTime(now.getTime() + 7 * 24 * hour); await retryDueInvoiceRefunds(); const rows = await f.activities();
    expect(rows[0].payload).toMatchObject({ reason: expected, disposition: 'manual_review' });
    await retryDueInvoiceRefunds(); expect(await f.activities()).toEqual(rows); expect(await f.state()).toEqual(before);
    expect(JSON.stringify(rows)).not.toContain('private@example.com');
  });
  it.each([false, true])('transport recovery starts fresh 1h/6h/24h failure deadlines; stale deadline=%s', async stale => {
    const f = await fixture(true, true); refundStatus = 'failed';
    await f.db.domainEvent.deleteMany({ where: { eventId: { not: f.event.id } } });
    seam.create.mockRejectedValueOnce(new Error('private transport')); await f.deliver(); const before = await f.state();
    const activity = (await f.activities())[0];
    expect(activity.payload).toMatchObject({ refundAttempt: 0, retryAt: now.getTime() + 5 * 60_000 }); expect(effects.size).toBe(0);
    if (stale) await f.db.domainEvent.update({ where: { id: activity.id }, data: { payload: { ...activity.payload as object, retryAt: now.getTime() - hour } } });
    vi.stubEnv('STRIPE_SECRET_KEY', 'synthetic'); let at = now.getTime() + 5 * 60_000;
    vi.setSystemTime(at); await retryDueInvoiceRefunds(); expect(effects.size).toBe(1);
    for (const [attempt, delay] of [1, 6, 24].entries()) {
      expect((await f.activities())[0].payload).toMatchObject({ refundAttempt: attempt, retryAt: at + delay * hour });
      at += delay * hour; vi.setSystemTime(at - 1); await retryDueInvoiceRefunds(); expect(effects.size).toBe(attempt + 1);
      vi.setSystemTime(at); await retryDueInvoiceRefunds(); expect(effects.size).toBe(attempt + 2);
      const calls = seam.create.mock.calls.length; await f.deliver(); await retryDueInvoiceRefunds(); expect(seam.create).toHaveBeenCalledTimes(calls);
    }
    expect((await f.activities())[0].payload).toMatchObject({ refundAttempt: 3, disposition: 'manual_review' });
    vi.setSystemTime(now.getTime() + 8 * 24 * hour); await retryDueInvoiceRefunds(); expect(effects.size).toBe(4); expect(await f.state()).toEqual(before);
  });
  it.each(['succeeded', 'failed'] as const)('terminal webhook updates only its capture activity: %s', async status => {
    const f = await fixture(true, true); refundStatus = 'pending'; await f.deliver();
    invoice.payments!.data = [payment('pi_second')]; await f.deliver(); const before = await f.state();
    const rows = [...effects.values()]; rows[0].status = status;
    await Promise.all([terminal(rows[0]), terminal(rows[0])]);
    const activities = await f.activities(); expect(activities).toHaveLength(2);
    expect(activities.map(row => row.payload)).toEqual(expect.arrayContaining([
      expect.objectContaining({ stripePaymentId: 'pi_cover', refundStatus: status, stripeRefundId: rows[0].id }),
      expect.objectContaining({ stripePaymentId: 'pi_second', refundStatus: 'pending', stripeRefundId: rows[1].id }),
    ]));
    expect(await f.db.pendingRefund.findUnique({ where: { stripeRefundId: rows[0].id } })).toMatchObject({ status: status.toUpperCase() });
    if (status === 'failed') expect(activities.find(row => (row.payload as Record<string, unknown>).stripePaymentId === 'pi_cover')?.payload).toMatchObject({ retryAt: now.getTime() + hour });
    rows[1].status = 'succeeded'; await terminal(rows[1]); expect(await f.activities()).toHaveLength(2); expect(await f.state()).toEqual(before);
  });
  it.each(['lost', 'pending', 'absent'] as const)('reconciles refund after seven days without creating: %s', async mode => {
    const f = await fixture(true, true); refundStatus = 'pending'; const original = seam.create.getMockImplementation()!;
    if (mode === 'lost') seam.create.mockImplementationOnce(async (...args) => { await original(...args); throw new Error('synthetic transport'); });
    if (mode !== 'absent') await f.deliver(); const before = await f.state();
    if (mode === 'lost') for (const row of effects.values()) row.status = 'succeeded';
    vi.setSystemTime(now.getTime() + 8 * 24 * hour); const calls = seam.create.mock.calls.length;
    await f.deliver(); expect(seam.create).toHaveBeenCalledTimes(calls);
    expect(await f.activities()).toEqual([expect.objectContaining({ payload: expect.objectContaining({ refundStatus: mode === 'lost' ? 'succeeded' : mode === 'pending' ? 'pending' : 'failed', ...(mode === 'absent' ? { disposition: 'manual_review' } : {}) }) })]);
    if (mode !== 'absent') expect((await f.activities())[0].payload).not.toHaveProperty('disposition');
    expect((await f.state()).seats).toEqual(before.seats);
  });
  it.each([false, true])('scheduled refunds honor all backoffs, concurrent replay, exhaustion and unchanged seats; legacy=%s', async legacy => {
    const f = await fixture(true, true); refundStatus = 'failed'; await f.deliver(); const before = await f.state();
    await f.db.domainEvent.deleteMany({ where: { eventId: { not: f.event.id } } });
    if (legacy) {
      const activity = (await f.activities())[0], payload = activity.payload as Record<string, unknown>;
      delete payload.capturedAt; delete payload.captureAmountCents;
      await f.db.domainEvent.update({ where: { id: activity.id }, data: { payload: JSON.parse(JSON.stringify(payload)) } });
    }
    vi.stubEnv('STRIPE_SECRET_KEY', 'synthetic'); let elapsed = 0;
    for (const [attempt, delay] of [1, 6, 24].entries()) {
      elapsed += delay * hour; vi.setSystemTime(now.getTime() + elapsed - 1); await retryDueInvoiceRefunds(); expect(effects.size).toBe(attempt + 1);
      vi.setSystemTime(now.getTime() + elapsed); await Promise.all([retryDueInvoiceRefunds(), retryDueInvoiceRefunds()]); expect(effects.size).toBe(attempt + 2);
      await retryDueInvoiceRefunds(); expect(effects.size).toBe(attempt + 2);
    }
    vi.setSystemTime(now.getTime() + 8 * 24 * hour); await retryDueInvoiceRefunds(); expect(effects.size).toBe(4);
    expect(await f.activities()).toEqual([expect.objectContaining({ payload: expect.objectContaining({ disposition: 'manual_review', refundAttempt: 3 }) })]);
    expect(await f.state()).toEqual(before);
  });
  it('scheduled refunds stop creating at seven days and skip when provider is unconfigured', async () => {
    const f = await fixture(true, true); refundStatus = 'failed'; await f.deliver(); const before = await f.state();
    await f.db.domainEvent.deleteMany({ where: { eventId: { not: f.event.id } } });
    vi.setSystemTime(now.getTime() + hour); vi.stubEnv('STRIPE_SECRET_KEY', ''); await retryDueInvoiceRefunds(); expect(effects.size).toBe(1);
    vi.stubEnv('STRIPE_SECRET_KEY', 'synthetic'); vi.setSystemTime(now.getTime() + 7 * 24 * hour); await retryDueInvoiceRefunds(); expect(effects.size).toBe(1);
    expect(await f.activities()).toEqual([expect.objectContaining({ payload: expect.objectContaining({ disposition: 'manual_review' }) })]); expect(await f.state()).toEqual(before);
  });
  it('stale post-deadline finalizer preserves the peer pending refund', async () => {
    const f = await fixture(true, true); refundStatus = 'pending'; vi.setSystemTime(now.getTime() + 7 * 24 * hour - 1);
    seam.list.mockImplementationOnce(async () => { await f.deliver(); vi.setSystemTime(now.getTime() + 7 * 24 * hour); return { has_more: false, data: [] }; });
    await f.deliver(); expect(effects.size).toBe(1); expect(seam.create).toHaveBeenCalledTimes(1);
    const activities = await f.activities(); expect(activities[0].payload).toMatchObject({ refundStatus: 'pending', stripeRefundId: [...effects.values()][0].id });
    expect(activities[0].payload).not.toHaveProperty('disposition');
  });
  it.each(['succeeded', 'failed', 'pending'] as const)('terminal-before-row is reconciled after commit: %s', async status => {
    const f = await fixture(true, true); refundStatus = 'pending'; const original = seam.create.getMockImplementation()!;
    seam.create.mockImplementationOnce(async (...args) => {
      const row = await original(...args); const response = structuredClone(row); row.status = status;
      await terminal(row); return response;
    });
    await f.deliver(); expect(effects.size).toBe(1);
    expect(await f.activities()).toEqual([expect.objectContaining({ payload: expect.objectContaining({ refundStatus: status }) })]);
    expect(await f.db.pendingRefund.findMany({ where: { eventId: f.event.id } })).toEqual([expect.objectContaining({ status: status.toUpperCase() })]);
    await f.deliver(); expect(effects.size).toBe(1);
  });
  it('uncollectible then paid keeps and confirms held seats; void releases once', async () => {
    const f = await fixture(); const before = await f.state(); invoice.status = 'uncollectible';
    await f.deliver('invoice.marked_uncollectible'); expect(await f.state()).toEqual(before);
    invoice.status = 'paid'; await f.deliver(); expect((await f.state()).seats.every(row => row.status === 'CONFIRMED')).toBe(true);
    const other = await fixture(); invoice.status = 'void'; await Promise.all([other.deliver('invoice.voided'), other.deliver('invoice.voided')]);
    expect((await other.state()).occupied).toBe(0); expect((await other.audits()).filter(row => row.action === 'invoice.void')).toHaveLength(1);
  });
  it.each(['pi_first', 'pi_second'])('disputes find settled multi-capture seats for %s', async name => {
    const suffix = randomUUID().replaceAll('-', ''), paymentIntent = `${name}_${suffix}`;
    const f = await fixture(); invoice.payments!.data = [payment(`pi_first_${suffix}`, 800), payment(`pi_second_${suffix}`, 1200)]; await f.deliver();
    const unrelated = await fixture(); await unrelated.deliver(); const untouched = await unrelated.state();
    const store = createPrismaPaymentStateStore(), idempotencyStore = createMemoryIdempotencyStore();
    const event = { id: `evt_${randomUUID()}`, type: 'charge.dispute.created', data: { object: { id: 'dp_fixture' } } };
    const reader = { retrieveDispute: async () => ({ id: 'dp_fixture', payment_intent: paymentIntent, status: 'needs_response', amount: captures.get(paymentIntent)!.amount_received }) } as unknown as StripeCanonicalReader;
    await Promise.all([handlePaymentLifecycleEvent({ event, store, stripe: reader, idempotencyStore }), handlePaymentLifecycleEvent({ event: { ...event, id: `evt_${randomUUID()}` }, store, stripe: reader, idempotencyStore })]);
    const state = await f.state(); expect(state.seats.map(row => row.status)).toEqual(['DISPUTED', 'DISPUTED']); expect(state.occupied).toBe(2);
    for (const seat of state.seats) {
      expect(await reconcileCheckInScan(f.event.id, { clientScanId: randomUUID(), scannedAt: now.toISOString(), registrationId: seat.id }, now)).toMatchObject({ status: 'conflict', code: 'REGISTRATION_DISPUTED' });
      expect(transferUnavailableReason({ transfersEnabled: true, cutoffAt: new Date(now.getTime() + hour), status: seat.status, checkInAt: seat.checkInAt, now })).toBe('Only confirmed tickets can be transferred');
      expect(registrationGrantsWorkshopAccess('fixture-user', seat.status)).toBe(false);
    }
    await handlePaymentLifecycleEvent({ event, store, stripe: reader, idempotencyStore }); expect(await f.state()).toEqual(state);
    expect(await f.db.auditLog.count({ where: { entityId: { in: state.seats.map(row => row.id) }, action: 'registration.dispute_opened' } })).toBe(2);
    expect(await unrelated.state()).toEqual(untouched);
  });
  it.each(['recent', 'old', 'missing'] as const)('refund eligibility uses authoritative capture time: %s', async mode => {
    const f = await fixture(true, true); captures.get('pi_cover')!.created -= 8 * 86400;
    invoice.payments!.data[0].status_transitions.paid_at = mode === 'missing' ? null : now.getTime() / 1000 - (mode === 'old' ? 8 * 86400 : 0);
    const before = await f.state(); await f.deliver(); expect(effects.size).toBe(mode === 'recent' ? 1 : 0); expect((await f.state()).seats).toEqual(before.seats);
    if (mode !== 'recent') expect(await f.activities()).toEqual([expect.objectContaining({ payload: expect.objectContaining({ disposition: 'manual_review' }) })]);
  });
  it.each([false, true].flatMap(reverse => [false, true].map(surplus => ({ reverse, surplus }))))('selects a covering paid capture among open/canceled attempts: %j', async ({ reverse, surplus }) => {
    const f = await fixture(); invoice.payments!.data = [payment('pi_open', 2000, 'open'), payment('pi_cancelled', 2000, 'canceled'), payment()];
    if (surplus) { invoice.payments!.data.push(payment('pi_extra', 500)); invoice.amount_paid = 2500; }
    if (reverse) invoice.payments!.data.reverse();
    await f.deliver(); const state = await f.state();
    expect(state.invoice?.status).toBe('PAID'); expect(state.occupied).toBe(2);
    expect(state.seats.map(row => [row.status, row.stripePaymentId, row.paidAmountCents])).toEqual(Array(2).fill(['CONFIRMED', 'pi_cover', 1000]));
    expect(effects.size).toBe(Number(surplus)); expect(seam.intents.mock.calls.flat()).not.toEqual(expect.arrayContaining(['pi_open', 'pi_cancelled']));
    invoice.payments!.data.reverse(); await Promise.all([f.deliver(), f.deliver()]); expect(await f.state()).toEqual(state); expect(effects.size).toBe(Number(surplus));
  });
  it.each(['void', 'uncollectible'] as const)('bound %s follows provider terminal state; unbound never cancels or binds', async status => {
    for (const bound of [false, true]) for (const manualPaid of [false, true]) {
      const f = await fixture(bound);
      if (manualPaid) { await f.db.ticketInvoice.update({ where: { id: f.order.invoice!.id }, data: { status: 'PAID' } }); await f.db.ticketOrder.update({ where: { id: f.order.id }, data: { paymentStatus: 'PAID' } }); }
      invoice.status = status; const before = await f.state();
      await expect(Promise.all([f.deliver(status === 'void' ? 'invoice.voided' : 'invoice.marked_uncollectible'), f.deliver('invoice.marked_uncollectible')])).resolves.toEqual([undefined, undefined]);
      const after = await f.state();
      if (bound && !manualPaid && status === 'void') { expect(after.invoice?.status).toBe('VOID'); expect(after.order?.paymentStatus).toBe('CANCELLED'); expect(after.occupied).toBe(0); expect(after.seats.every(row => row.status === 'CANCELLED' && row.inventoryExpiresAt === null)).toBe(true); }
      else expect(after).toEqual(before);
      await f.deliver('invoice.marked_uncollectible'); expect(await f.state()).toEqual(after); expect(seam.create).not.toHaveBeenCalled();
    }
  });
  it('recovers a matching paid capture before binding without enabling issuance', async () => {
    const f = await fixture(false); await f.deliver(); const state = await f.state();
    expect(state.invoice?.status).toBe('PAID'); expect(state.order?.stripeInvoiceId).toBe(invoice.id);
    await f.deliver(); expect(await f.state()).toEqual(state); expect(effects.size).toBe(0);
  });
  it.each(['amount_paid', 'amount_due', 'currency', 'intent_amount', 'intent_currency'] as const)('durable manual review for %s drift leaves seats unchanged without an inventory transaction', async field => {
    const f = await fixture(); const before = await f.state();
    if (field === 'currency') invoice.currency = 'eur'; else if (field === 'intent_currency') captures.get('pi_cover')!.currency = 'eur'; else if (field === 'intent_amount') captures.get('pi_cover')!.amount_received = 1000; else invoice[field] = 1000;
    const tx = vi.spyOn(f.db, '$transaction'); await f.deliver();
    expect(tx).not.toHaveBeenCalled(); tx.mockRestore(); expect(await f.state()).toEqual(before); expect(effects.size).toBe(0);
    const audits = await f.audits(); expect(audits).toEqual([expect.objectContaining({ id: `stripe-invoice-reconciliation:${invoice.id}:pi_cover`, diff: expect.objectContaining({ disposition: 'manual_review' }) })]);
    await Promise.all([f.deliver(), f.deliver()]); expect(await f.audits()).toEqual(audits); expect(await f.state()).toEqual(before);
  });
  it.each(['paid', 'void', 'uncollectible'].flatMap(status => ['delivered_id', 'provider_id', 'collection_method', 'delivered_invoice', 'provider_invoice', 'delivered_order', 'provider_order', 'delivered_event', 'provider_event', 'malformed', 'wrong_environment', 'unmatched'].map(mode => ({ status, mode }))))('identity authority fails closed with a privacy-safe signal: $status $mode', async ({ status, mode }) => {
    const f = await fixture(); const before = await f.state(); const delivered = structuredClone(invoice);
    invoice.status = status as Stripe.Invoice['status'];
    if (mode === 'delivered_id') delivered.id = 'private@example.com';
    if (mode === 'provider_id') invoice.id = 'in_other';
    if (mode === 'collection_method') invoice.collection_method = 'charge_automatically';
    if (mode === 'malformed') delivered.metadata = { ticketInvoiceId: 'private@example.com' };
    if (mode === 'wrong_environment') invoice.livemode = true;
    if (mode === 'unmatched') { delivered.id = 'in_unmatched'; delivered.metadata = {}; }
    const [source, field] = mode.split('_'); const key = { invoice: 'ticketInvoiceId', order: 'ticketOrderId', event: 'eventId' }[field];
    if (key) (source === 'provider' ? invoice : delivered).metadata![key] = 'private@example.com';
    await f.deliver(status === 'paid' ? 'invoice.paid' : 'invoice.marked_uncollectible', delivered); expect(await f.state()).toEqual(before); expect(effects.size).toBe(0);
    const reason = mode === 'delivered_id' ? 'malformed_identity' : mode === 'provider_id' ? 'provider_identity' : mode === 'collection_method' ? 'collection_method' : mode === 'wrong_environment' ? 'wrong_environment' : mode === 'unmatched' ? 'unbound_invoice' : 'metadata_mismatch';
    expect(seam.warn).toHaveBeenCalledExactlyOnceWith('Ticket invoice evidence rejected', { reason });
    const evidence = JSON.stringify([seam.warn.mock.calls, await f.audits()]);
    for (const value of ['private@example.com', 'test@example.com', 'metadata', 'token', 'rawPayload', 'billingAddress']) expect(evidence).not.toContain(value === 'metadata' ? '"metadata":' : value);
  });
  it('recognizes a historical successful audit without the new payload field', async () => {
    const f = await fixture(true, true); const id = `stripe-invoice-rejected:${invoice.id}`;
    await f.db.auditLog.create({ data: { id, actorType: 'SYSTEM', actorId: 'stripe', action: 'invoice.payment_rejected', entityType: 'TicketInvoice', entityId: f.order.invoice!.id, diff: { refundStatus: 'succeeded' } } });
    const key = `${ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected}:${f.order.registrations[0].id}:pi_cover`;
    await f.db.domainEvent.create({ data: { id: activityRowId(f.event.id, ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected, key), eventId: f.event.id, name: ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected, actorType: 'SYSTEM', payload: { sessionId: invoice.id, stripePaymentId: 'pi_cover', refundStatus: 'succeeded' } } });
    const before = await f.state(), audits = await f.audits(); await Promise.all([f.deliver(), f.deliver()]);
    expect(await f.state()).toEqual(before); expect(await f.audits()).toEqual(audits); expect(seam.create).not.toHaveBeenCalled();
  });

  it('batches receipt reads across capture histories and uses no per-capture legacy lookup', async () => {
    const f = await fixture(); invoice.payments!.data = [payment(), ...Array.from({ length: 8 }, (_, i) => payment(`pi_extra${i}`, 500))]; invoice.amount_paid = 6000;
    const queries: { model: string; operation: string; args: unknown }[] = [];
    seam.db = f.db.$extends({ query: { $allModels: { $allOperations: async ({ model, operation, args, query }) => { queries.push({ model, operation, args }); return query(args); } } } }) as unknown as PrismaClient;
    // A single manual receipt for each capture short-circuits all inventory work.
    await f.db.auditLog.createMany({ data: invoice.payments!.data.map(row => ({ id: `stripe-invoice-reconciliation:${invoice.id}:${row.payment.payment_intent}`, actorType: 'SYSTEM', actorId: 'stripe', action: 'invoice.payment_reconciliation', entityType: 'StripeInvoice', entityId: invoice.id, diff: { disposition: 'manual_review' } })) });
    await f.deliver();
    const reads = queries.filter(row => ['AuditLog', 'DomainEvent'].includes(row.model));
    expect(reads.map(row => [row.model, row.operation])).toEqual([['AuditLog', 'findMany'], ['DomainEvent', 'findMany']]);
    expect(reads[0].args).toMatchObject({ where: { id: { in: expect.arrayContaining([`stripe-invoice-rejected:${invoice.id}`, `stripe-invoice-reconciliation:${invoice.id}:pi_cover`]) } } });
    expect(seam.create).not.toHaveBeenCalled(); expect(seam.intents).not.toHaveBeenCalled();
  });

  it('durable failed refunds retry at 1h, 6h, 24h boundaries and exhaust into manual review', async () => {
    const f = await fixture(true, true); refundStatus = 'failed'; await f.deliver(); const state = await f.state();
    let elapsed = 0;
    for (const [attempt, delay] of [1, 6, 24].entries()) {
      elapsed += delay * hour; vi.setSystemTime(now.getTime() + elapsed - 1); await f.deliver(); expect(effects.size).toBe(attempt + 1);
      vi.setSystemTime(now.getTime() + elapsed); await Promise.all([f.deliver(), f.deliver()]); expect(effects.size).toBe(attempt + 2);
      await f.deliver(); expect(effects.size).toBe(attempt + 2); expect(await f.state()).toEqual(state);
    }
    vi.setSystemTime(now.getTime() + 6 * 24 * hour); await f.deliver();
    expect([...effects.keys()]).toEqual([0, 1, 2, 3].map(attempt => `conference-os-refund-ticket-invoice-${invoice.id}-pi_cover-attempt-${attempt}`));
    expect(await f.activities()).toEqual([expect.objectContaining({ payload: expect.objectContaining({ refundStatus: 'failed', disposition: 'manual_review', refundAttempt: 3 }) })]);
    expect(await f.state()).toEqual(state);
  });

  it.each([-1, 0, 1])('retry capture age at seven days %+d ms', async offset => {
    const f = await fixture(true, true); refundStatus = 'failed'; await f.deliver();
    vi.setSystemTime(now.getTime() + 7 * 24 * hour + offset); refundStatus = 'succeeded'; await f.deliver();
    expect(effects.size).toBe(offset < 0 ? 2 : 1);
    if (offset >= 0) expect(await f.activities()).toEqual([expect.objectContaining({ payload: expect.objectContaining({ disposition: 'manual_review' }) })]);
  });

  it.each(['Keys for idempotent requests', 'paramètres différents', 'opaque provider failure'])('distinct captures never reuse invoice keys or interpret provider text: %s', async message => {
    const f = await fixture(true, true); const original = seam.create.getMockImplementation()!;
    seam.create.mockImplementation(async (params, options) => { if (options.idempotencyKey === `conference-os-refund-ticket-invoice-${invoice.id}`) throw Object.assign(new Error(message), { type: 'StripeIdempotencyError' }); return original(params, options); });
    await Promise.all([f.deliver(), f.deliver()]); invoice.payments!.data = [payment('pi_second')]; await Promise.all([f.deliver(), f.deliver()]);
    expect(effects.size).toBe(2); expect([...effects.values()].map(row => row.payment_intent).sort()).toEqual(['pi_cover', 'pi_second']);
    const calls = seam.create.mock.calls.length; await f.deliver(); expect(seam.create).toHaveBeenCalledTimes(calls);
    expect(JSON.stringify(await f.activities())).not.toContain(message);
  });

  it('lost refund response uses the same durable attempt, and pending then succeeded never creates again', async () => {
    const f = await fixture(true, true); refundStatus = 'pending'; const original = seam.create.getMockImplementation()!;
    seam.create.mockImplementationOnce(async (...args) => { await original(...args); throw new Error('private provider response'); });
    await f.deliver();
    expect(await f.db.pendingRefund.findMany({ where: { eventId: f.event.id } })).toEqual([expect.objectContaining({ stripeRefundId: `uncreated:ticket-invoice-${invoice.id}-pi_cover-attempt-0`, status: 'FAILED', lastError: 'Invoice refund creation is unconfirmed; replay the captured-payment event.' })]);
    await f.deliver(); expect(effects.size).toBe(1);
    for (const row of effects.values()) row.status = 'succeeded';
    await Promise.all([f.deliver(), f.deliver()]); const calls = seam.create.mock.calls.length;
    await f.deliver(); expect(seam.create).toHaveBeenCalledTimes(calls); expect(effects.size).toBe(1);
    expect(await f.activities()).toEqual([expect.objectContaining({ payload: expect.objectContaining({ refundStatus: 'succeeded' }) })]);
    expect(JSON.stringify(await f.activities())).not.toContain('private provider response');
    expect(await f.db.pendingRefund.count({ where: { eventId: f.event.id, stripeRefundId: { startsWith: 'uncreated:' } } })).toBe(0);
  });

  it('pending refund failure is observed before starting its backoff', async () => {
    const f = await fixture(true, true); refundStatus = 'pending'; await f.deliver();
    for (const row of effects.values()) row.status = 'failed';
    vi.setSystemTime(now.getTime() + hour); await f.deliver(); expect(effects.size).toBe(1);
    expect(await f.db.pendingRefund.findMany({ where: { eventId: f.event.id } })).toEqual([expect.objectContaining({ status: 'FAILED', lastError: 'Invoice refund failed; bounded retry or manual review is required.' })]);
    vi.setSystemTime(now.getTime() + 2 * hour - 1); await f.deliver(); expect(effects.size).toBe(1);
    vi.setSystemTime(now.getTime() + 2 * hour); refundStatus = 'succeeded';
    await Promise.all([f.deliver(), f.deliver()]); expect(effects.size).toBe(2);
    expect(await f.activities()).toEqual([expect.objectContaining({ payload: expect.objectContaining({ refundStatus: 'succeeded', refundAttempt: 1 }) })]);
    const calls = seam.create.mock.calls.length; await f.deliver(); expect(seam.create).toHaveBeenCalledTimes(calls);
  });

  it.each(['succeeded', 'pending', 'failed'] as const)('historical provider-only refund %s is recovered without probing the legacy key', async status => {
    const f = await fixture(true, true); refundStatus = status;
    await seam.create({ payment_intent: 'pi_cover' }, { idempotencyKey: `conference-os-refund-ticket-invoice-${invoice.id}` });
    seam.create.mockClear(); await Promise.all([f.deliver(), f.deliver()]);
    expect(seam.create).not.toHaveBeenCalled(); expect(effects.size).toBe(1);
    expect(await f.activities()).toEqual([expect.objectContaining({ payload: expect.objectContaining({ refundStatus: status }) })]);
    invoice.payments!.data = [payment('pi_second')]; refundStatus = 'succeeded'; await f.deliver();
    expect(effects.size).toBe(2); expect(seam.create).toHaveBeenCalledExactlyOnceWith({ payment_intent: 'pi_second' }, { idempotencyKey: `conference-os-refund-ticket-invoice-${invoice.id}-pi_second-attempt-0` });
  });

  it.each(['partial refund', 'wrong capture', 'incomplete refunds', 'wrong response'] as const)('ambiguous refund evidence requires manual review: %s', async mode => {
    const f = await fixture(true, true);
    if (mode === 'wrong response') seam.create.mockResolvedValue({ id: 're_wrong', amount: 2000, payment_intent: 'pi_other', status: 'succeeded' });
    else seam.list.mockResolvedValue({ has_more: mode === 'incomplete refunds', data: [{ id: 're_old', payment_intent: mode === 'wrong capture' ? 'pi_other' : 'pi_cover', amount: mode === 'partial refund' ? 1000 : 2000, status: 'succeeded' }] });
    await f.deliver(); const state = await f.state();
    expect(await f.activities()).toEqual([expect.objectContaining({ payload: expect.objectContaining({ disposition: 'manual_review', refundStatus: 'failed' }) })]);
    const calls = seam.create.mock.calls.length; await f.deliver(); expect(await f.state()).toEqual(state); expect(seam.create).toHaveBeenCalledTimes(calls);
  });

  it.each(['amount', 'currency', 'order amount', 'order currency'] as const)('local %s changed during provider retrieval gets manual review with seats unchanged', async mode => {
    const f = await fixture(); const before = await f.state();
    seam.intents.mockImplementationOnce(async () => {
      if (mode.startsWith('order')) await f.db.ticketOrder.update({ where: { id: f.order.id }, data: mode.endsWith('amount') ? { amountCents: 3000 } : { currency: 'eur' } });
      else await f.db.ticketInvoice.update({ where: { id: f.order.invoice!.id }, data: mode === 'amount' ? { amountCents: 3000 } : { currency: 'eur' } });
      return captures.get('pi_cover');
    });
    await f.deliver(); expect((await f.state()).seats).toEqual(before.seats); expect(effects.size).toBe(0);
    const audits = await f.audits(); expect(audits).toEqual([expect.objectContaining({ diff: { reason: 'local_evidence_ambiguous', disposition: 'manual_review' } })]);
    await f.deliver(); expect(await f.audits()).toEqual(audits); expect((await f.state()).seats).toEqual(before.seats);
  });

  it('concurrent paid settlement and terminal delivery preserve the winning inventory state', async () => {
    const f = await fixture(); const paid = structuredClone(invoice), terminal = { ...invoice, status: 'uncollectible' };
    seam.retrieve.mockResolvedValueOnce(paid).mockResolvedValueOnce(terminal);
    await Promise.all([f.deliver(), f.deliver('invoice.marked_uncollectible')]); const state = await f.state();
    expect(state.invoice?.status).toBe('PAID'); expect(state.occupied).toBe(2); expect(state.seats.every(row => row.status === 'CONFIRMED')).toBe(true); expect(effects.size).toBe(0);
    await f.deliver(); expect(await f.state()).toEqual(state); expect(effects.size).toBe(state.invoice?.status === 'PAID' ? 0 : 1);
  });

  it('inventory and refund transactions never query the root client or call the provider', async () => {
    const f = await fixture(true, true); refundStatus = 'pending'; const inside = new AsyncLocalStorage<boolean>();
    seam.db = new Proxy(f.db, { get(target, key) {
      const value = Reflect.get(target, key);
      if (key === '$transaction') return (work: (tx: unknown) => Promise<unknown>, options: unknown) => Reflect.apply(value, target, [(tx: unknown) => inside.run(true, () => work(tx)), options]);
      if (value && typeof value === 'object' && typeof key === 'string' && !key.startsWith('_')) return new Proxy(value, { get(delegate, operation) {
        const query = Reflect.get(delegate, operation);
        if (typeof query !== 'function') return query;
        return (...args: unknown[]) => { expect(inside.getStore(), `root ${key}.${String(operation)}`).not.toBe(true); return Reflect.apply(query, delegate, args); };
      } });
      return typeof value === 'function' ? value.bind(target) : value;
    } });
    for (const mock of [seam.retrieve, seam.intents, seam.create, seam.list, seam.refund]) {
      const original = mock.getMockImplementation()!;
      mock.mockImplementation((...args: unknown[]) => { expect(inside.getStore()).not.toBe(true); return original(...args); });
    }
    await Promise.all([f.deliver(), f.deliver()]);
    expect((await f.state()).invoice?.status).toBe('VOID'); expect(effects.size).toBe(1);
    await f.deliver(); expect(effects.size).toBe(1);
    expect(seam.refund).toHaveBeenCalled();
    const pending = [...effects.values()][0]; pending.status = 'failed'; await terminal(pending);
    vi.stubEnv('STRIPE_SECRET_KEY', 'synthetic'); vi.setSystemTime(now.getTime() + hour);
    await f.db.domainEvent.deleteMany({ where: { eventId: { not: f.event.id } } });
    await retryDueInvoiceRefunds(); expect(effects.size).toBe(2);
  });

  it('a delayed provider read cannot start a retry after the capture deadline', async () => {
    const f = await fixture(true, true); refundStatus = 'failed'; await f.deliver();
    vi.setSystemTime(now.getTime() + 7 * 24 * hour - 1); const original = seam.list.getMockImplementation()!;
    seam.list.mockImplementationOnce(async (...args) => { vi.setSystemTime(now.getTime() + 7 * 24 * hour); return original(...args); });
    await f.deliver(); expect(effects.size).toBe(1);
    expect(await f.activities()).toEqual([expect.objectContaining({ payload: expect.objectContaining({ disposition: 'manual_review' }) })]);
  });

  it.each([false, true].flatMap(reverse => [false, true].flatMap(smallFirst => ['valid', 'ownership', 'currency', 'overage', 'cancelled', 'manual'].map(mode => ({ reverse, smallFirst, mode })))))('covering capture permutations: $mode reverse=$reverse smallFirst=$smallFirst', async ({ reverse, smallFirst, mode }) => {
    const f = await fixture(true, mode === 'cancelled'), before = await f.state();
    const covering = smallFirst ? 'pi_z_cover' : 'pi_a_cover', surplus = smallFirst ? 'pi_a_small' : 'pi_z_small';
    invoice.payments!.data = [payment(surplus, 500), payment(covering, mode === 'overage' ? 2500 : 2000)];
    if (mode === 'ownership') invoice.payments!.data[1].invoice = 'in_unrelated';
    if (mode === 'currency') invoice.payments!.data[1].currency = 'eur';
    if (mode === 'manual') await f.db.auditLog.create({ data: { id: `stripe-invoice-reconciliation:${invoice.id}:${covering}`, actorType: 'SYSTEM', actorId: 'stripe', action: 'invoice.payment_reconciliation', entityType: 'StripeInvoice', entityId: invoice.id, diff: { disposition: 'manual_review' } } });
    invoice.amount_paid = invoice.payments!.data.reduce((sum, row) => sum + row.amount_paid!, 0);
    if (reverse) invoice.payments!.data.reverse();
    await f.deliver(); const state = await f.state();
    if (mode === 'cancelled') { expect(state.invoice?.status).toBe('VOID'); expect(state.seats.every(row => row.status === 'CANCELLED')).toBe(true); expect(effects.size).toBe(2); }
    else if (mode === 'valid') {
      expect(state.invoice?.status).toBe('PAID'); expect(state.order?.paymentStatus).toBe('PAID');
      expect(state.seats.map(row => [row.status, row.stripePaymentId, row.paidAmountCents])).toEqual(Array(2).fill(['CONFIRMED', covering, 1000]));
      expect(seam.create).toHaveBeenCalledExactlyOnceWith({ payment_intent: surplus }, { idempotencyKey: `conference-os-refund-ticket-invoice-${invoice.id}-${surplus}-attempt-0` });
      expect(await f.activities()).toEqual([expect.objectContaining({ payload: expect.objectContaining({ sessionId: invoice.id, stripePaymentId: surplus, paidAmountCents: 500, refundStatus: 'succeeded', reason: 'invoice_local_evidence_changed', registrationId: state.seats[0].id }) })]);
    } else { expect(state).toEqual(before); expect(seam.create).not.toHaveBeenCalled(); }
    const calls = seam.create.mock.calls.length, outcomes = await f.audits();
    if (!['valid', 'cancelled'].includes(mode)) expect(outcomes).toHaveLength(2);
    invoice.payments!.data.reverse(); vi.setSystemTime(now.getTime() + 2 * 24 * hour);
    for (const type of ['invoice.paid', 'invoice.voided', 'invoice.marked_uncollectible'] as const) await f.deliver(type);
    expect(await f.state()).toEqual(state); expect(await f.audits()).toEqual(outcomes); expect(seam.create).toHaveBeenCalledTimes(calls);
    expect(await f.db.pendingRefund.count({ where: { eventId: f.event.id } })).toBe(0);
  });

  it.each([false, true])('partial captures apply their exact total once without misattribution, reverse=%s', async reverse => {
    const suffix = randomUUID().replaceAll('-', ''), f = await fixture(); invoice.payments!.data = [payment(`pi_first_${suffix}`, 800), payment(`pi_second_${suffix}`, 1200)];
    if (reverse) invoice.payments!.data.reverse();
    await Promise.all([f.deliver(), f.deliver()]); const state = await f.state();
    expect(state.invoice?.status).toBe('PAID'); expect(state.seats.map(row => [row.status, row.stripePaymentId, row.paidAmountCents])).toEqual(Array(2).fill(['CONFIRMED', null, 1000]));
    const applied = (await f.audits()).filter(row => row.action === 'invoice.payment_applied');
    expect(applied).toEqual([800, 1200].map(amountCents => expect.objectContaining({ diff: { amountCents, currency: 'usd' } })));
    invoice.payments!.data.reverse(); await f.deliver(); expect(await f.state()).toEqual(state); expect(effects.size).toBe(0);
  });

  it('a read failure preserves a known pending refund and webhook success clears old uncertainty markers', async () => {
    const f = await fixture(true, true); refundStatus = 'pending'; await f.deliver();
    seam.list.mockRejectedValueOnce(new Error('private provider response')); await f.deliver();
    expect(await f.activities()).toEqual([expect.objectContaining({ payload: expect.objectContaining({ refundStatus: 'pending', refundAttempt: 0 }) })]);
    expect(await f.db.pendingRefund.count({ where: { eventId: f.event.id } })).toBe(1);
    await f.db.pendingRefund.create({ data: { stripeRefundId: `uncreated:ticket-invoice-${invoice.id}`, paymentIntentId: 'pi_cover', subjectKind: 'REGISTRATION', subjectId: f.order.registrations[0].id, eventId: f.event.id, status: 'FAILED' } });
    const other = await f.db.pendingRefund.create({ data: { stripeRefundId: `uncreated:ticket-invoice-${invoice.id}-pi_other`, paymentIntentId: 'pi_other', subjectKind: 'REGISTRATION', subjectId: f.order.registrations[0].id, eventId: f.event.id, status: 'FAILED' } });
    await f.db.pendingRefund.updateMany({ where: { eventId: f.event.id, status: 'PENDING' }, data: { status: 'SUCCEEDED', resolvedAt: now } });
    await f.deliver(); const calls = seam.create.mock.calls.length;
    expect(await f.activities()).toEqual([expect.objectContaining({ payload: expect.objectContaining({ refundStatus: 'succeeded' }) })]);
    const rows = await f.db.pendingRefund.findMany({ where: { eventId: f.event.id } });
    expect(rows).toHaveLength(2); expect(rows).toEqual(expect.arrayContaining([expect.objectContaining({ status: 'SUCCEEDED' }), other]));
    await f.deliver(); expect(seam.create).toHaveBeenCalledTimes(calls); expect(effects.size).toBe(1);
  });

  it.each(['missing', 'matching', 'newer'].flatMap(identity => ['succeeded', 'failed'].map(status => ({ identity, status }))))('checkout capture terminal identity $identity / $status survives replay', async ({ identity, status }) => {
    const f = await fixture(true, true); refundStatus = 'pending'; await f.deliver();
    const activity = (await f.activities())[0], payload = activity.payload as Record<string, unknown>, refund = [...effects.values()][0];
    delete payload.refundIdempotencyScope; delete payload.refundAttempt;
    if (identity === 'missing') delete payload.stripeRefundId;
    if (identity === 'newer') payload.stripeRefundId = 're_newer_attempt';
    delete payload.retryAt; payload.sessionId = 'cs_checkout';
    await f.db.domainEvent.update({ where: { id: activity.id }, data: { payload: JSON.parse(JSON.stringify(payload)) } });
    refund.status = status as Stripe.Refund['status']; refund.failure_reason = 'synthetic_failure'; await terminal(refund);
    expect((await f.activities())[0].payload).toMatchObject({ refundStatus: identity === 'newer' ? 'pending' : status });
    const resolved = (await f.activities())[0].payload; if (identity !== 'newer') expect(resolved).toMatchObject({ stripeRefundId: refund.id, refundFailureReason: status === 'failed' ? 'synthetic_failure' : null, reconciledAt: now.toISOString(), idempotencyKey: payload.idempotencyKey });
    expect(resolved).not.toHaveProperty('retryAt'); if (identity === 'newer') expect(resolved).toEqual(payload);
    expect(await f.db.pendingRefund.findUnique({ where: { stripeRefundId: refund.id } })).toMatchObject({ status: status.toUpperCase() });
    const after = await f.activities(); await terminal(refund); expect(await f.activities()).toEqual(after);
  });

  it.each(['failed', 'pending'].flatMap(status => [-1, 0, 1].flatMap(offset => ['empty', 'throw'].map(read => ({ status, offset, read })))))('tracked $status survives unavailable provider evidence at deadline $offset / $read', async ({ status, offset, read }) => {
    const f = await fixture(true, true); refundStatus = status as Stripe.Refund['status']; await f.deliver();
    // A failed attempt is not due until the cutoff: the durable provider row remains authoritative.
    const activity = (await f.activities())[0];
    await f.db.domainEvent.update({ where: { id: activity.id }, data: { payload: { ...activity.payload as object, retryAt: now.getTime() + 7 * 24 * hour } } });
    vi.setSystemTime(now.getTime() + 7 * 24 * hour + offset);
    if (read === 'throw') seam.list.mockRejectedValue(new Error('private provider response')); else seam.list.mockResolvedValue({ has_more: false, data: [] });
    await f.deliver(); await f.deliver(); expect(effects.size).toBe(1); expect(seam.create).toHaveBeenCalledTimes(1);
    const payload = (await f.activities())[0].payload;
    expect(payload).toMatchObject({ refundStatus: status });
    if (status === 'failed' && offset >= 0) expect(payload).toHaveProperty('disposition', 'manual_review');
    if (status === 'pending') expect(payload).not.toHaveProperty('disposition');
    expect(await f.db.pendingRefund.findMany({ where: { eventId: f.event.id } })).toEqual([expect.objectContaining({ status: status.toUpperCase() })]);
    expect(JSON.stringify(payload)).not.toContain('private provider response');
  });

  it('sweep recovers a death after claim commit with the same attempt and one create', async () => {
    const f = await fixture(true, true); refundStatus = 'failed'; await f.deliver(); const before = await f.state();
    await f.db.domainEvent.deleteMany({ where: { eventId: { not: f.event.id } } });
    vi.stubEnv('STRIPE_SECRET_KEY', 'synthetic'); vi.setSystemTime(now.getTime() + hour); refundStatus = 'succeeded';
    let claimed: Record<string, unknown> = {};
    seam.list.mockImplementationOnce(async () => {
      claimed = (await f.activities())[0].payload as Record<string, unknown>;
      // Simulate process loss: no finalization transaction can commit after the provider read fails.
      seam.db = new Proxy(f.db, { get(target, key) { if (key === '$transaction') return async () => { throw new Error('synthetic worker death'); }; const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value; } });
      throw new Error('private provider read failure');
    });
    await expect(retryDueInvoiceRefunds()).resolves.toEqual({ attempted: 1 }); seam.db = f.db;
    expect(claimed).toMatchObject({ refundStatus: 'pending', refundAttempt: 1, refundIdempotencyScope: `ticket-invoice-${invoice.id}-pi_cover-attempt-1`, retryAt: expect.any(Number) });
    expect(effects.size).toBe(1); vi.setSystemTime(now.getTime() + hour + 5 * 60_000);
    await retryDueInvoiceRefunds(); expect(effects.size).toBe(2);
    expect([...effects.keys()][1]).toBe(`conference-os-refund-${claimed.refundIdempotencyScope}`);
    const calls = seam.create.mock.calls.length; await retryDueInvoiceRefunds(); await f.deliver();
    expect(seam.create).toHaveBeenCalledTimes(calls); expect(await f.state()).toEqual(before);
    expect((await f.activities())[0].payload).toMatchObject({ refundStatus: 'succeeded', refundAttempt: 1 });
  });

  it('sweep does not reclaim a genuinely pending provider refund', async () => {
    const f = await fixture(true, true); refundStatus = 'pending'; await f.deliver();
    await f.db.domainEvent.deleteMany({ where: { eventId: { not: f.event.id } } });
    vi.stubEnv('STRIPE_SECRET_KEY', 'synthetic'); vi.setSystemTime(now.getTime() + 2 * hour);
    seam.list.mockClear(); await retryDueInvoiceRefunds(); expect(seam.list).not.toHaveBeenCalled(); expect(effects.size).toBe(1);
  });

  it.each(['missing time', 'incomplete', 'currency', 'unsafe amount', 'provider read', 'serialization'])('sweep isolates a lower-ID poison row: %s', async mode => {
    const f = await fixture(true, true); refundStatus = 'failed'; await f.deliver();
    await f.db.domainEvent.deleteMany({ where: { eventId: { not: f.event.id } } });
    const healthyInvoice = structuredClone(invoice), healthyId = (await f.activities())[0].id, before = await f.state();
    const poison = await fixture(true, true); await poison.deliver(); const badInvoice = structuredClone(invoice);
    invoice = healthyInvoice; const bad = (await poison.activities())[0], payload = bad.payload as Record<string, unknown>;
    delete payload.capturedAt;
    await poison.db.domainEvent.update({ where: { id: bad.id }, data: { id: `000-${bad.id}`, payload: JSON.parse(JSON.stringify(payload)) } });
    expect(`000-${bad.id}` < healthyId).toBe(true);
    if (mode === 'missing time') badInvoice.payments!.data[0].status_transitions.paid_at = null;
    if (mode === 'incomplete') badInvoice.payments!.has_more = true;
    if (mode === 'currency') Reflect.deleteProperty(badInvoice, 'currency');
    if (mode === 'unsafe amount') badInvoice.amount_paid = Number.MAX_SAFE_INTEGER + 1;
    seam.retrieve.mockImplementation(async id => { if (id !== badInvoice.id) return healthyInvoice; if (mode === 'provider read') throw new Error('private provider response'); return badInvoice; });
    if (mode === 'serialization') {
      const original = f.db.$transaction.bind(f.db); let failures = 0;
      seam.db = new Proxy(f.db, { get(target, key) { if (key === '$transaction') return (...args: Parameters<typeof original>) => { if (failures++ < 4) return Promise.reject(Object.assign(new Error('synthetic serialization'), { code: 'P2034' })); return Reflect.apply(original, target, args); }; const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value; } });
    }
    vi.stubEnv('STRIPE_SECRET_KEY', 'synthetic'); vi.setSystemTime(now.getTime() + hour); refundStatus = 'succeeded';
    await expect(retryDueInvoiceRefunds()).resolves.toEqual({ attempted: 2 });
    expect((await f.activities())[0].payload).toMatchObject({ refundStatus: 'succeeded', refundAttempt: 1 });
    expect(await f.state()).toEqual(before);
    if (mode !== 'missing time') expect(await f.db.domainEvent.findUnique({ where: { id: `000-${bad.id}` } })).toMatchObject({ payload: { retryReason: 'invoice_refund_sweep_retry' } });
    else expect(await poison.activities()).toEqual(expect.arrayContaining([expect.objectContaining({ payload: expect.objectContaining({ disposition: 'manual_review' }) })]));
    expect(JSON.stringify([seam.warn.mock.calls, await poison.activities()])).not.toContain('private provider response');
  });

  it.each(['missing', 'recent', 'expired'])('sold-out invoice validates capture time before cancelling seats: %s', async mode => {
    const f = await fixture(false);
    await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { inventoryExpiresAt: new Date(now.getTime() - 1) } });
    await f.db.registration.createMany({ data: [0, 1].map(() => ({ eventId: f.event.id, ticketTypeId: f.event.ticketTypes[0].id, firstName: 'Other', lastName: 'Buyer', email: 'other@example.com', status: 'CONFIRMED' as const })) });
    invoice.payments!.data[0].status_transitions.paid_at = mode === 'missing' ? null : now.getTime() / 1000 - (mode === 'expired' ? 8 * 86400 : 0);
    const before = await f.state(); await f.deliver(); const after = await f.state();
    expect(after.order?.stripeInvoiceId).toBeNull();
    if (mode === 'missing') expect(after).toEqual(before); else expect(after.seats.map(row => row.status)).toEqual(['CANCELLED', 'CANCELLED']);
    expect(effects.size).toBe(mode === 'recent' ? 1 : 0);
    expect((await f.activities())[0].payload).toHaveProperty('reason', mode === 'missing' ? 'invoice_capture_time_missing' : 'invoice_seats_not_pending');
    if (mode !== 'recent') expect((await f.activities())[0].payload).toHaveProperty('disposition', 'manual_review');
    await f.deliver(); expect(await f.state()).toEqual(after);
  });

  it.each([false, true].flatMap(reverse => [false, true].flatMap(cancel => ['won', 'lost', 'won_but_money_gone'].map(outcome => ({ reverse, cancel, outcome })))) )('two capture disputes restore only after the last blocker: reverse=$reverse cancel=$cancel', async ({ reverse, cancel, outcome }) => {
    const suffix = randomUUID().replaceAll('-', ''), f = await fixture(); invoice.payments!.data = [payment(`pi_first_${suffix}`, 800), payment(`pi_second_${suffix}`, 1200)]; await f.deliver();
    const group = await f.db.groupOrder.create({ data: { requestKey: randomUUID(), eventId: f.event.id, ticketTypeId: f.event.ticketTypes[0].id, ticketOrderId: f.order.id, purchaserFirstName: 'Test', purchaserLastName: 'Buyer', purchaserEmail: 'test@example.com', quantity: 2, unitPriceCents: 1000, amountCents: 2000, paymentMethod: 'INVOICE', paymentStatus: 'PAID', status: 'ACTIVE', claimExpiresAt: new Date(now.getTime() + hour), seats: { create: f.order.registrations.map(row => ({ registrationId: row.id, claimedAt: now })) } } });
    const groupState = () => f.db.groupOrder.findUnique({ where: { id: group.id }, include: { seats: { orderBy: { id: 'asc' } } } }), groupBefore = await groupState();
    const unrelated = await fixture(); await unrelated.deliver(); const untouched = await unrelated.state();
    await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { status: 'CHECKED_IN', checkInAt: now } });
    const store = createPrismaPaymentStateStore(), idempotencyStore = createMemoryIdempotencyStore();
    const deliver = async (id: string, status: string) => {
      const event = { id: `evt_${randomUUID()}`, type: status === 'needs_response' ? 'charge.dispute.created' : 'charge.dispute.closed', data: { object: { id } } };
      const stripe = { retrieveCharge: async () => ({ id: 'ch_dispute', refunded: status === 'won_but_money_gone', amount: 800, amount_refunded: status === 'won_but_money_gone' ? 800 : 0 }), retrieveDispute: async () => ({ id, charge: 'ch_dispute', status: status === 'won_but_money_gone' ? 'won' : status, payment_intent: id === 'dp_first' ? `pi_first_${suffix}` : `pi_second_${suffix}`, amount: id === 'dp_first' ? 800 : 1200 }) } as unknown as StripeCanonicalReader;
      await handlePaymentLifecycleEvent({ event, store, stripe, idempotencyStore }); const after = await f.state();
      await handlePaymentLifecycleEvent({ event, store, stripe, idempotencyStore }); expect(await f.state()).toEqual(after);
      await handlePaymentLifecycleEvent({ event: { ...event, id: `evt_${randomUUID()}` }, store, stripe, idempotencyStore }); expect(await f.state()).toEqual(after);
    };
    const blocked = async () => {
      const seats = (await f.state()).seats; expect(seats.map(row => row.status)).toEqual(['DISPUTED', 'DISPUTED']);
      for (const seat of seats) {
        expect(await reconcileCheckInScan(f.event.id, { clientScanId: randomUUID(), scannedAt: now.toISOString(), registrationId: seat.id }, now)).toMatchObject({ status: 'conflict', code: 'REGISTRATION_DISPUTED' });
        expect(transferUnavailableReason({ transfersEnabled: true, cutoffAt: new Date(now.getTime() + hour), status: seat.status, checkInAt: null, now })).toBe('Only confirmed tickets can be transferred');
        expect(registrationGrantsWorkshopAccess('fixture-user', seat.status)).toBe(false);
      }
    };
    const unopened = await f.state(); await deliver('dp_never', 'lost'); expect(await f.state()).toEqual(unopened);
    await deliver('dp_first', 'needs_response'); await blocked(); await deliver('dp_second', 'needs_response'); await blocked();
    expect(await f.db.auditLog.count({ where: { entityId: { in: f.order.registrations.map(row => row.id) }, action: 'registration.dispute_opened' } })).toBe(4);
    await deliver(reverse ? 'dp_second' : 'dp_first', outcome); await blocked(); expect((await f.state()).occupied).toBe(2); expect(await groupState()).toEqual(groupBefore);
    if (cancel) await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { status: 'CANCELLED' } });
    await deliver(reverse ? 'dp_first' : 'dp_second', 'won');
    expect((await f.state()).seats.map(row => row.status)).toEqual(Array(2).fill(cancel || outcome !== 'won' ? 'CANCELLED' : 'CHECKED_IN')); expect(await unrelated.state()).toEqual(untouched);
  });

  it.each([false, true])('unconfirmed provider reads recover on the five-minute boundary; legacy claim=%s', async legacy => {
    const f = await fixture(true, true); refundStatus = 'failed'; await f.deliver();
    await f.db.domainEvent.deleteMany({ where: { eventId: { not: f.event.id } } });
    vi.stubEnv('STRIPE_SECRET_KEY', 'synthetic'); vi.setSystemTime(now.getTime() + hour); refundStatus = 'succeeded';
    seam.list.mockRejectedValueOnce(new Error('private provider response')); await retryDueInvoiceRefunds();
    const activity = (await f.activities())[0], payload = activity.payload as Record<string, unknown>;
    expect(payload).toMatchObject({ refundStatus: 'failed', refundAttempt: 1, retryAt: now.getTime() + hour + 5 * 60_000 });
    if (legacy) await f.db.domainEvent.update({ where: { id: activity.id }, data: { payload: { ...activity.payload as object, refundStatus: 'pending', retryAt: null } } });
    else { vi.setSystemTime(now.getTime() + hour + 5 * 60_000 - 1); await retryDueInvoiceRefunds(); expect(effects.size).toBe(1); }
    vi.setSystemTime(now.getTime() + hour + 5 * 60_000); await retryDueInvoiceRefunds();
    expect(effects.size).toBe(2); expect([...effects.keys()][1]).toBe(`conference-os-refund-${payload.refundIdempotencyScope}`);
    const calls = seam.create.mock.calls.length; await retryDueInvoiceRefunds(); await f.deliver(); expect(seam.create).toHaveBeenCalledTimes(calls);
  });

  it.each(['FAILED', 'missing'])('a stale pending claim cannot override provider tracking: %s', async status => {
    const f = await fixture(true, true); refundStatus = 'pending'; await f.deliver();
    if (status === 'missing') await f.db.pendingRefund.deleteMany({ where: { eventId: f.event.id } });
    else await f.db.pendingRefund.updateMany({ where: { eventId: f.event.id }, data: { status: 'FAILED' } });
    vi.setSystemTime(now.getTime() + 7 * 24 * hour); seam.list.mockRejectedValue(new Error('private provider response'));
    await f.deliver(); expect((await f.activities())[0].payload).toMatchObject({ refundStatus: 'failed', disposition: 'manual_review' });
    const after = await f.activities(); await f.deliver(); expect(await f.activities()).toEqual(after); expect(effects.size).toBe(1);
  });
  it.each([null, undefined, 'valid', 'conflict'].flatMap(metadata => ['settle', 'refund', 'manual'].map(mode => ({ metadata, mode }))))('round4 delivered metadata $metadata / $mode', async ({ metadata, mode }) => {
    const f = await fixture(true, mode !== 'settle'); if (mode === 'manual') invoice.payments!.data[0].status_transitions.paid_at = null;
    const object = { ...invoice, metadata: metadata === 'valid' ? invoice.metadata : metadata === 'conflict' ? { eventId: 'other' } : metadata }, before = await f.state();
    await f.deliver('invoice.paid', object); const after = await f.state(); await f.deliver('invoice.paid', object); expect(await f.state()).toEqual(after);
    if (metadata === 'conflict') { expect(after).toEqual(before); expect(effects.size).toBe(0); }
    else if (mode === 'settle') expect(after.seats.map(row => row.status)).toEqual(['CONFIRMED', 'CONFIRMED']);
    else expect((await f.activities())[0]?.payload).toMatchObject(mode === 'manual' ? { disposition: 'manual_review' } : { refundStatus: 'succeeded' });
  });
  it.each(['invoice.finalized', 'invoice.sent', 'invoice.updated', 'invoice.payment_failed', 'invoice.paid'] as const)('round4 historical irrelevant event %s', async type => {
    const f = await fixture(false); invoice.status = 'open'; const before = await f.state();
    await expect(f.deliver(type)).resolves.toBeUndefined(); await f.deliver(type); expect(await f.state()).toEqual(before); expect(effects.size).toBe(0);
    expect(seam.warn.mock.calls).toEqual(Array(2).fill(['Ticket invoice evidence rejected', { reason: type === 'invoice.paid' ? 'invoice_not_paid' : 'unbound_invoice' }]));
  });
  it.each(['succeeded', 'failed', 'manual', 'unrelated', 'subject', 'transport'] as const)('round4 legacy row converges: %s', async mode => {
    const f = await fixture(true, true); refundStatus = mode === 'failed' ? 'failed' : 'succeeded';
    await f.db.domainEvent.deleteMany({}); const name = ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected, subjectId = f.order.registrations[0].id;
    const key = `${name}:${subjectId}`, id = activityRowId(f.event.id, name, key);
    await f.db.domainEvent.create({ data: { id, name, actorType: 'SYSTEM', eventId: f.event.id, payload: { sessionId: invoice.id, stripePaymentId: mode === 'unrelated' ? 'pi_other' : 'pi_cover', subjectKind: 'registration', subjectId: mode === 'subject' ? 'other-subject' : subjectId, refundStatus: 'pending', refundIdempotencyScope: `ticket-invoice-${invoice.id}` } } });
    if (mode === 'manual') invoice.payments!.data[0].status_transitions.paid_at = null;
    vi.stubEnv('STRIPE_SECRET_KEY', 'synthetic'); if (mode === 'transport') seam.retrieve.mockRejectedValue(new Error('private provider response'));
    await retryDueInvoiceRefunds(); if (mode === 'transport') for (let attempt = 1; attempt <= 3; attempt++) { vi.setSystemTime(now.getTime() + attempt * 5 * 60_000); await retryDueInvoiceRefunds(); } const rows = await f.activities();
    expect(rows.find(row => row.id === id)?.payload).toHaveProperty('disposition', ['unrelated', 'subject', 'transport'].includes(mode) ? 'manual_review' : 'recovered');
    if (['unrelated', 'subject', 'transport'].includes(mode)) expect(effects.size).toBe(0);
    const calls = seam.retrieve.mock.calls.length, creates = seam.create.mock.calls.length;
    await retryDueInvoiceRefunds(); expect(seam.retrieve).toHaveBeenCalledTimes(calls); expect(seam.create).toHaveBeenCalledTimes(creates);
  });
  it('round4 sweep excludes terminal malformed checkout and future rows in SQL', async () => {
    const f = await fixture(true, true); refundStatus = 'failed'; await f.deliver(); await f.db.domainEvent.deleteMany({ where: { eventId: { not: f.event.id } } });
    const row = (await f.activities())[0], payload = row.payload as Record<string, unknown>;
    const variants = [...Array(100).fill({ disposition: 'manual_review' }), { disposition: 'recovered' }, { sessionId: 'cs_checkout' }, { stripePaymentId: 1 }, { subjectKind: 'bad' }, { subjectId: '' }, { capturedAt: 'bad' }, { capturedAt: null }, { captureAmountCents: 1.2 }, { captureAmountCents: Number.MAX_SAFE_INTEGER + 1 }, { disposition: null }, { retryAt: 'bad' }, { stripeRefundId: false }, { refundIdempotencyScope: 'checkout' }, { captureAmountCents: -1 }, { refundStatus: 'succeeded' }, { refundStatus: 'pending', retryAt: now.getTime() + 2 * hour }];
    await f.db.domainEvent.createMany({ data: variants.map((extra, i) => ({ id: `000-${i}-${row.id}`, name: row.name, actorType: 'SYSTEM', eventId: f.event.id, payload: JSON.parse(JSON.stringify({ ...payload, ...extra })) })) });
    const find = vi.spyOn(f.db.domainEvent, 'findMany'), raw = vi.spyOn(f.db, '$queryRaw');
    vi.stubEnv('STRIPE_SECRET_KEY', 'synthetic'); vi.setSystemTime(now.getTime() + hour); refundStatus = 'succeeded';
    expect(await retryDueInvoiceRefunds()).toEqual({ attempted: 1 }); expect(await retryDueInvoiceRefunds()).toEqual({ attempted: 0 }); expect(effects.size).toBe(2);
    expect(await Promise.all(raw.mock.results.map(result => result.value))).toEqual([[expect.objectContaining({ id: row.id })], []]);
    const queries = JSON.stringify([find.mock.calls, raw.mock.calls]); expect(queries).toContain('manual_review'); expect(queries).toContain('retryAt'); expect(queries).toContain('subjectKind'); find.mockRestore(); raw.mockRestore();
  });
  it.each([false, true].flatMap(charge => [false, true].flatMap(full => [false, true].flatMap(reverse => ['failed', 'canceled'].map(status => ({ charge, full, reverse, status }))))))('round4 capture refund identity charge=$charge full=$full', async ({ charge, full, reverse, status }) => {
    const f = await fixture(), pi = `pi_${randomUUID().replaceAll('-', '')}`; invoice.payments!.data = [payment(pi, 800), payment(`${pi}_other`, 1200)]; await f.deliver();
    const refund = { id: 're_one', payment_intent: pi, amount: 800, status: 'succeeded', ...(charge ? { charge: 'ch_test' } : {}) } as Stripe.Refund;
    const send = () => handlePaymentLifecycleEvent({ event: { id: `evt_${randomUUID()}`, type: 'refund.updated', data: { object: { id: refund.id } } }, stripe: { retrieveRefund: async () => refund, retrieveCharge: async () => ({ id: 'ch_test', payment_intent: pi, amount: 800, amount_refunded: full ? 800 : 0, refunded: full }) } as unknown as StripeCanonicalReader, idempotencyStore: createMemoryIdempotencyStore() });
    if (reverse) { refund.id = 're_other'; refund.status = status as Stripe.Refund['status']; await send(); refund.id = 're_one'; refund.status = 'succeeded'; }
    await send(); const cancelled = await f.state(), id = `invoice-capture-refund:${invoice.id}:${pi}`, saved = await f.db.auditLog.findUnique({ where: { id } });
    refund.id = 're_other'; refund.status = status as Stripe.Refund['status']; await send(); await send(); expect(await f.state()).toEqual(cancelled); expect(await f.db.auditLog.findUnique({ where: { id } })).toEqual(saved);
  });
  it.each(['collision', 'corrupt', 'valid'])('round4 exact capture owner %s', async mode => {
    const f = await fixture(), pi = `pi_${randomUUID().replaceAll('-', '')}`, id = `stripe-invoice-capture:${pi}`;
    invoice.payments!.data = [payment(pi, 800), payment(`${pi}_other`, 1200)]; const before = await f.state();
    await f.db.auditLog.createMany({ data: Array.from({ length: 2000 }, (_, i) => ({ id: `${id}:noise:${i}`, actorType: 'SYSTEM', actorId: 'stripe', action: 'unrelated', entityType: 'StripeInvoice', entityId: 'unrelated' })) });
    if (mode === 'collision') await f.db.auditLog.create({ data: { id, actorType: 'SYSTEM', actorId: 'stripe', action: 'invoice.capture_identity', entityType: 'StripeInvoice', entityId: 'other' } });
    await f.deliver(); if (mode === 'collision') { expect(await f.state()).toEqual(before); return; }
    expect(await f.db.auditLog.findUnique({ where: { id } })).toMatchObject({ entityId: invoice.id });
    if (mode === 'corrupt') await f.db.auditLog.update({ where: { id }, data: { entityId: 'other' } });
    const funded = await f.state(), shapes: { model: string; operation: string; args: unknown }[] = [];
    seam.db = f.db.$extends({ query: { $allModels: { $allOperations({ model, operation, args, query }) { shapes.push({ model, operation, args }); return query(args); } } } }) as unknown as PrismaClient;
    const dispute = (capture: string, status: string) => handlePaymentLifecycleEvent({ event: { id: `evt_${randomUUID()}`, type: status === 'won' ? 'charge.dispute.closed' : 'charge.dispute.created', data: { object: { id: 'dp_exact' } } }, stripe: { retrieveDispute: async () => ({ id: 'dp_exact', payment_intent: capture, amount: 800, status }) } as unknown as StripeCanonicalReader, idempotencyStore: createMemoryIdempotencyStore() });
    await dispute(pi, 'needs_response'); expect((await f.state()).seats.map(row => row.status)).toEqual(Array(2).fill(mode === 'corrupt' ? 'CONFIRMED' : 'DISPUTED')); await dispute(pi, 'won'); expect(await f.state()).toEqual(funded);
    await terminal({ id: 're_exact', payment_intent: pi, amount: 800, status: 'succeeded' } as Stripe.Refund);
    expect(shapes).toContainEqual({ model: 'AuditLog', operation: 'findUnique', args: { where: { id } } });
    if (mode === 'corrupt') expect(await f.state()).toEqual(funded); else expect((await f.state()).seats.map(row => row.status)).toEqual(['CANCELLED', 'CANCELLED']);
    expect(createPrismaPaymentStateStore()).not.toHaveProperty('findByDisputedPaymentIntent');
    const checkout = await fixture(), single = `${pi}_checkout`; invoice.payments!.data = [payment(single)]; await checkout.deliver();
    await dispute(single, 'needs_response'); expect((await checkout.state()).seats.map(row => row.status)).toEqual(['DISPUTED', 'DISPUTED']); await dispute(single, 'won');
    await handlePaymentLifecycleEvent({ event: { id: `evt_${randomUUID()}`, type: 'charge.refunded', data: { object: { id: 'ch_checkout' } } }, stripe: { retrieveCharge: async () => ({ id: 'ch_checkout', payment_intent: single, amount: 2000, amount_refunded: 2000, refunded: true }) } as unknown as StripeCanonicalReader, idempotencyStore: createMemoryIdempotencyStore() }); expect((await checkout.state()).seats.map(row => row.status)).toEqual(['CANCELLED', 'CANCELLED']);
    expect(shapes).toContainEqual(expect.objectContaining({ model: 'Registration', operation: 'findMany', args: expect.objectContaining({ where: { stripePaymentId: single } }) })); expect(JSON.stringify(shapes)).not.toMatch(/endsWith|LIKE.*%:pi_/);
  });
  it('round4 rejected recovery remains unbound across pending refund and later terminal events', async () => {
    const f = await fixture(false, true); refundStatus = 'pending'; await f.deliver(); const rejected = await f.state();
    expect(rejected.order?.stripeInvoiceId).toBeNull(); expect((await f.activities())[0].payload).toHaveProperty('refundStatus', 'pending');
    for (const status of ['void', 'uncollectible'] as const) { invoice.status = status; await f.deliver(status === 'void' ? 'invoice.voided' : 'invoice.marked_uncollectible'); expect(await f.state()).toEqual(rejected); }
    expect(await voidStripeInvoiceForOrder(f.order.id)).toBeNull(); expect(effects.size).toBe(1);
  });
  it.each(['rejection', 'pending', 'activity'])('round5 aggregate settlement checks every capture blocker: %s', async mode => {
    const f = await fixture(), pi = `pi_${randomUUID().replaceAll('-', '')}`, before = await f.state(); invoice.payments!.data = [payment(pi, 800), payment(`${pi}_b`, 1200)];
    if (mode === 'rejection') await f.db.auditLog.create({ data: { id: `stripe-invoice-rejected:${invoice.id}:${pi}_b`, actorType: 'SYSTEM', actorId: 'stripe', action: 'invoice.payment_rejected', entityType: 'TicketInvoice', entityId: f.order.invoice!.id, diff: { disposition: 'manual_review' } } });
    else if (mode === 'pending') await f.db.pendingRefund.create({ data: { stripeRefundId: 're_aggregate', paymentIntentId: `${pi}_b`, subjectKind: 'REGISTRATION', subjectId: f.order.registrations[0].id, eventId: f.event.id, status: 'PENDING' } });
    else await f.db.domainEvent.create({ data: { name: ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected, actorType: 'SYSTEM', eventId: f.event.id, payload: { sessionId: invoice.id, stripePaymentId: `${pi}_b`, subjectKind: 'registration', subjectId: f.order.registrations[0].id, disposition: 'manual_review' } } });
    await f.deliver(); await f.deliver(); expect(await f.state()).toEqual(before); expect(effects.size).toBe(0);
  });
  it.each(['future time', 'pending refund', 'pending only', 'activity only'])('round5 rejected capture remains blocked after evidence changes: %s', async mode => {
    const f = await fixture(), invoiceId = invoice.id, before = await f.state();
    if (mode === 'future time') invoice.payments!.data[0].status_transitions.paid_at = now.getTime() / 1000 + 61;
    else { refundStatus = 'pending'; seam.intents.mockImplementationOnce(async id => { await f.db.ticketOrder.update({ where: { id: f.order.id }, data: { stripeInvoiceId: 'in_changed' } }); return captures.get(id); }); }
    await f.deliver();
    if (mode !== 'future time') await f.db.ticketOrder.update({ where: { id: f.order.id }, data: { stripeInvoiceId: invoiceId } });
    if (mode.endsWith('only')) { await f.db.auditLog.deleteMany({ where: { entityId: f.order.invoice!.id } }); if (mode === 'pending only') await f.db.domainEvent.deleteMany({ where: { eventId: f.event.id } }); else await f.db.pendingRefund.deleteMany({ where: { eventId: f.event.id } }); }
    const rejected = await f.state(), pending = await f.db.pendingRefund.findMany({ where: { eventId: f.event.id } }), calls = seam.create.mock.calls.length;
    expect(rejected.seats).toEqual(before.seats); expect(rejected.invoice).toEqual(before.invoice); expect(effects.size).toBe(mode === 'future time' ? 0 : 1);
    vi.setSystemTime(now.getTime() + 2000); await f.deliver(); await f.deliver();
    expect(await f.state()).toEqual(rejected); expect(seam.create).toHaveBeenCalledTimes(calls); expect(await f.db.pendingRefund.findMany({ where: { eventId: f.event.id } })).toEqual(mode === 'activity only' ? [expect.objectContaining({ status: 'PENDING', paymentIntentId: 'pi_cover' })] : pending);
    expect((await f.activities())[0].payload).toMatchObject(mode === 'future time' ? { disposition: 'manual_review' } : { reason: mode === 'pending only' ? 'invoice_capture_rejected' : 'invoice_local_evidence_changed', refundStatus: 'pending' });
    expect(await f.db.auditLog.findUnique({ where: { id: `stripe-invoice-rejected:${invoiceId}:pi_cover` } })).toMatchObject({ action: 'invoice.payment_rejected' });
  });
  it.each([false, true].flatMap(reverse => ['lost', 'open after refund', 'overlap', 'won blocked', 'single lost', 'single open after refund'].map(mode => ({ reverse, mode }))))('round5 durable disputes survive capture refund failure: $mode reverse=$reverse', async ({ reverse, mode }) => {
    const f = await fixture(), pi = `pi_${randomUUID().replaceAll('-', '')}`, single = mode.startsWith('single '); invoice.payments!.data = single ? [payment(pi)] : [payment(pi, 800), payment(`${pi}_b`, 1200)];
    const group = await f.db.groupOrder.create({ data: { requestKey: randomUUID(), eventId: f.event.id, ticketTypeId: f.event.ticketTypes[0].id, ticketOrderId: f.order.id, purchaserFirstName: 'Test', purchaserLastName: 'Buyer', purchaserEmail: 'test@example.com', quantity: 2, unitPriceCents: 1000, amountCents: 2000, paymentMethod: 'INVOICE', claimExpiresAt: new Date(now.getTime() + hour), seats: { create: f.order.registrations.map(row => ({ registrationId: row.id })) } } });
    await f.deliver(); const funded = await f.state(), groupState = () => f.db.groupOrder.findUnique({ where: { id: group.id }, include: { seats: { orderBy: { id: 'asc' } } } }), originalGroup = await groupState();
    await f.db.auditLog.createMany({ data: funded.seats.map(row => ({ actorType: 'SYSTEM', actorId: 'fixture', action: 'registration.note', entityType: 'Registration', entityId: row.id })) });
    const unrelated = await fixture(); await unrelated.deliver(); const untouched = await unrelated.state(), store = createPrismaPaymentStateStore(), idempotencyStore = createMemoryIdempotencyStore();
    const send = async (capture: string, status: string, refund = false) => {
      const event = { id: `evt_${randomUUID()}`, type: refund ? 'refund.updated' : status === 'needs_response' ? 'charge.dispute.created' : 'charge.dispute.closed', data: { object: { id: `${refund ? 're' : 'dp'}_${capture}` } } };
      const object = { id: event.data.object.id, payment_intent: capture, amount: captures.get(capture)!.amount_received, status, ...(single && refund ? { charge: 'ch_round5' } : {}) }, stripe = { retrieveRefund: async () => object, retrieveDispute: async () => object, retrieveCharge: async () => ({ id: 'ch_round5', payment_intent: capture, amount: object.amount, amount_refunded: status === 'succeeded' ? object.amount : 0, refunded: status === 'succeeded' }) } as unknown as StripeCanonicalReader;
      await handlePaymentLifecycleEvent({ event, store, stripe, idempotencyStore }); const after = await f.state();
      await handlePaymentLifecycleEvent({ event, store, stripe, idempotencyStore }); await handlePaymentLifecycleEvent({ event: { ...event, id: `evt_${randomUUID()}` }, store, stripe, idempotencyStore }); expect(await f.state()).toEqual(after);
    };
    const blocked = async () => { for (const seat of (await f.state()).seats) {
      expect(['CANCELLED', 'DISPUTED']).toContain(seat.status); expect(await reconcileCheckInScan(f.event.id, { clientScanId: randomUUID(), scannedAt: now.toISOString(), registrationId: seat.id }, now)).toMatchObject({ status: 'conflict' });
      expect(transferUnavailableReason({ transfersEnabled: true, cutoffAt: new Date(now.getTime() + hour), status: seat.status, checkInAt: null, now })).toBe('Only confirmed tickets can be transferred'); expect(registrationGrantsWorkshopAccess('fixture-user', seat.status)).toBe(false);
    } expect((await groupState())!.seats.every(seat => seat.revokedAt !== null)).toBe(true); expect(await unrelated.state()).toEqual(untouched); };
    if (mode.endsWith('lost') || mode.endsWith('open after refund')) {
      if (mode.endsWith('open after refund')) { await send(pi, 'succeeded', true); await send(pi, 'needs_response'); await blocked(); expect(await f.db.auditLog.count({ where: { entityId: { in: funded.seats.map(row => row.id) }, action: 'registration.dispute_opened' } })).toBe(2); }
      if (reverse) await send(pi, 'needs_response'); await send(pi, 'succeeded', true); await send(pi, 'lost'); await send(pi, 'failed', true); await blocked();
    } else {
      await send(pi, 'needs_response'); if (mode === 'overlap') await send(`${pi}_b`, 'needs_response'); await send(`${pi}_b`, 'succeeded', true);
      if (reverse) { await send(`${pi}_b`, 'failed', true); await blocked(); }
      await send(pi, 'won');
      expect(await f.db.auditLog.count({ where: { entityId: { in: funded.seats.map(row => row.id) }, action: 'registration.dispute_closed', diff: { path: ['stripeDisputeId'], equals: `dp_${pi}` } } })).toBe(2);
      if (!reverse) { await blocked(); await send(`${pi}_b`, 'failed', true); }
      if (mode === 'overlap') { await blocked(); await send(`${pi}_b`, 'won'); }
      expect(await f.state()).toEqual(funded); expect(await groupState()).toEqual(originalGroup);
    }
    expect(await f.db.auditLog.count({ where: { entityId: { in: funded.seats.map(row => row.id) }, action: 'registration.dispute_closed' } })).toBe(mode === 'overlap' ? 4 : 2); expect(await unrelated.state()).toEqual(untouched);
  });
}, { runChild: createSetsidPostgresRunner() });
