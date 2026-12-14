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
import { retryDueInvoiceRefunds } from '@/lib/payments/rejected-payment-refund';
import { handleTicketInvoiceEvent } from '@/lib/payments/ticket-invoice';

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

  it.each(['pi_first', 'pi_second'])('disputes find settled multi-capture seats for %s', async paymentIntent => {
    const f = await fixture(); invoice.payments!.data = [payment('pi_first', 800), payment('pi_second', 1200)]; await f.deliver();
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
      expect(await f.activities()).toEqual([expect.objectContaining({ payload: expect.objectContaining({ sessionId: invoice.id, stripePaymentId: surplus, paidAmountCents: 500, refundStatus: 'succeeded', registrationId: state.seats[0].id }) })]);
    } else { expect(state).toEqual(before); expect(seam.create).not.toHaveBeenCalled(); }
    const calls = seam.create.mock.calls.length, outcomes = await f.audits();
    if (!['valid', 'cancelled'].includes(mode)) expect(outcomes).toHaveLength(2);
    invoice.payments!.data.reverse(); vi.setSystemTime(now.getTime() + 2 * 24 * hour);
    for (const type of ['invoice.paid', 'invoice.voided', 'invoice.marked_uncollectible'] as const) await f.deliver(type);
    expect(await f.state()).toEqual(state); expect(await f.audits()).toEqual(outcomes); expect(seam.create).toHaveBeenCalledTimes(calls);
    expect(await f.db.pendingRefund.count({ where: { eventId: f.event.id } })).toBe(0);
  });

  it.each([false, true])('partial captures apply their exact total once without misattribution, reverse=%s', async reverse => {
    const f = await fixture(); invoice.payments!.data = [payment('pi_first', 800), payment('pi_second', 1200)];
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
}, { runChild: createSetsidPostgresRunner() });
