/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { beforeEach, afterEach, expect, it, vi, type Mock } from 'vitest';
import { Prisma, type PrismaClient } from '@prisma/client';
import type Stripe from 'stripe';
import type * as LoggerModule from '@/lib/logger';
import type * as RetryModule from '@/lib/prisma-retry';
import type * as InventoryModule from '@/app/(public)/events/[eventSlug]/register/inventory';
type ProviderMock = Mock<(...args: unknown[]) => Promise<unknown>>;
import { NextRequest } from 'next/server';
import { describeWithPostgres } from '../helpers/postgres-harness';
import { createRegistrationWithInventoryClient, cleanupExpiredPendingRegistrationsWithClient, occupyingInventoryWhere, runInventoryTransactionWithClient } from '@/app/(public)/events/[eventSlug]/register/inventory-core';
const seam = vi.hoisted(() => ({ db: undefined as PrismaClient | undefined, stripe: {} as Record<string, unknown>, indexScans: false, audit: vi.fn() }));
const transaction = new AsyncLocalStorage<boolean>();
function signal() { let open!: () => void; const wait = new Promise<void>(resolve => { open = resolve; }); return { wait, open }; }
vi.mock('@/lib/logger', async importOriginal => ({ ...await importOriginal<typeof LoggerModule>(), createLogger: () => ({ info: vi.fn(), warn: seam.audit, error: vi.fn() }) }));
vi.mock('@/lib/db', () => ({ get prisma() { return seam.db; } }));
vi.mock('@/lib/stripe', () => ({ get stripe() { return seam.stripe; }, getStripe: () => seam.stripe }));
vi.mock('next/cache', () => ({ revalidateTag: vi.fn(), revalidatePath: vi.fn() }));
vi.mock('@/lib/event-permission', () => ({ requireEventPermission: async () => 'organizer', requireSiteAdmin: async () => 'organizer' }));
vi.mock('@/lib/integrations/slack-notifications', () => ({ notifySlackRegistrationConfirmed: vi.fn() }));
vi.mock('@/lib/integrations/discord-notifications', () => ({ notifyDiscordRegistrationConfirmed: vi.fn() }));
vi.mock('@/lib/prisma-retry', async importOriginal => {
  const original = await importOriginal<typeof RetryModule>();
  return { ...original, withSerializableRetry: <T>(work: (tx: Prisma.TransactionClient) => Promise<T>, options?: Parameters<typeof original.withSerializableRetry>[1]) => original.withSerializableRetry(tx => transaction.run(true, () => work(tx)), options) };
});
vi.mock('@/app/(public)/events/[eventSlug]/register/inventory', async importOriginal => ({
  ...await importOriginal<typeof InventoryModule>(),
  runInventoryTransaction: (work: (tx: Prisma.TransactionClient) => Promise<unknown>) => runInventoryTransactionWithClient(seam.db!, async tx => { if (seam.indexScans) await tx.$executeRaw`SET LOCAL enable_seqscan = off`; return transaction.run(true, () => work(tx)); }),
}));
import { sendInvoiceWithStripe, cancelRegistration, markInvoicePaid, bulkRefundRegistrations } from '@/app/(admin)/organizer/events/[slug]/tickets/actions/registrations';
import { deleteEvent } from '@/app/(admin)/organizer/events/[slug]/settings/actions/lifecycle';
import { GET } from '@/app/api/checkout/route';
import { activePendingInventorySql } from '@/lib/ticketing/inventory-sql';
import { STRIPE_INVOICE_OPEN_HOLD_UNTIL, effectiveInventoryExpiresAt } from '@/lib/ticketing/inventory-policy';
import { POST } from '@/app/api/webhooks/stripe/route';
import * as activityWriter from '@/lib/activity-write-server';
import { refundCapturedPayment } from '@/lib/payments/rejected-payment-refund';
import { recordLostBadgeScanOptOut, recordLostSponsorGrant, badgeScanOptOutHolderDigest } from '@/lib/sponsor-consent-server';

describeWithPostgres('Stripe open invoice holds (#525)', getDb => {
  const now = new Date('2026-12-06T12:00:00Z');
  let invoice: Pick<Stripe.Invoice, 'id' | 'status' | 'currency' | 'amount_paid' | 'amount_due' | 'customer'> & { due_date?: unknown; collection_method?: string } & { lines: { data: { amount: number }[] } } & { metadata: Stripe.Metadata; payments: { has_more: boolean; data: Pick<Stripe.InvoicePayment, 'status' | 'amount_paid' | 'currency' | 'payment'>[] } };
  let intent: Stripe.PaymentIntent;
  let api: Record<string, ProviderMock>;
  const keys = new Set<string>();
  const itemsByKey = new Map<string, { amount: number }>();
  const network = <T>(work: () => T) => { expect(transaction.getStore()).not.toBe(true); return work(); };
  const create = vi.fn(async (_data: unknown, options: { idempotencyKey: string }) => network(() => { keys.add(options.idempotencyKey); return invoice; }));
  const retrieve = vi.fn(() => network(() => structuredClone(invoice)));
  const voidInvoice = vi.fn(async () => network(() => { if (invoice.status === 'paid') throw new Error('Already paid'); invoice.status = 'void'; return invoice; }));
  const del = vi.fn(() => network(() => ({ id: invoice.id, deleted: true })));
  const refund = vi.fn(async () => network(() => ({ id: 're_fixture', status: 'succeeded' })));
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(now);
    seam.db = getDb().client; seam.indexScans = false; keys.clear(); itemsByKey.clear(); vi.clearAllMocks();
    refund.mockReset().mockImplementation(async () => network(() => ({ id: 're_fixture', status: 'succeeded' })));
    vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', ''); vi.stubEnv('STRIPE_SECRET_KEY', 'synthetic'); vi.stubEnv('STRIPE_WEBHOOK_SECRET', 'synthetic');
    seam.stripe = { customers: { create: vi.fn(() => network(() => ({ id: 'cus_fixture' }))) },
      invoices: { create, retrieve, voidInvoice, del, finalizeInvoice: vi.fn(() => network(() => { invoice.status = 'open'; return invoice; })), sendInvoice: vi.fn(() => network(() => invoice)) },
      invoiceItems: { create: vi.fn((item: { amount: number }, options: { idempotencyKey: string }) => network(() => {
        const existing = itemsByKey.get(options.idempotencyKey);
        if (existing) return existing;
        itemsByKey.set(options.idempotencyKey, item);
        invoice.lines.data.push(item);
        invoice.amount_due = invoice.lines.data.reduce((total, line) => total + line.amount, 0);
        return item;
      })) },
      paymentIntents: { retrieve: vi.fn(() => network(() => intent)) },
      refunds: { create: async (params: { payment_intent: string }, options: { idempotencyKey: string }) => ({ payment_intent: params.payment_intent, ...await (refund as ProviderMock)(params, options) as object }) }, webhooks: { constructEvent: (body: string) => JSON.parse(body) } };
  });
  beforeEach(() => { api = seam.stripe.invoices as Record<string, ProviderMock>; });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });
  async function fixture(seatCount = 2) {
    const db = getDb().client;
    const event = await db.event.create({ data: { name: 'Invoice fixture', slug: randomUUID(), startDate: now, endDate: now, totalCapacity: 2,
      ticketTypes: { create: { name: 'General', price: 1000, quantity: 2 } } }, include: { ticketTypes: true } });
    const order = await db.ticketOrder.create({ data: { requestKey: randomUUID(), eventId: event.id,
      purchaserFirstName: 'Test', purchaserLastName: 'Buyer', purchaserEmail: 'test@example.com', billingCompany: 'Test', billingContactName: 'Test Buyer', billingEmail: 'test@example.com', billingAddress: 'Test', amountCents: 2000, dueAt: now,
      invoice: { create: { number: randomUUID(), amountCents: 2000, dueAt: now } },
      registrations: { create: Array.from({ length: seatCount }, () => ({ eventId: event.id, ticketTypeId: event.ticketTypes[0].id, firstName: 'Test', lastName: 'Buyer', email: 'test@example.com', status: 'PENDING' as const, createdAt: now, inventoryExpiresAt: new Date(now.getTime() + 3600_000) })) } }, include: { invoice: true, registrations: true } });
    invoice = { id: `in_${order.id}`, customer: 'cus_fixture', status: 'draft', currency: 'usd', amount_paid: 2000, amount_due: 2000, lines: { data: [] }, metadata: { ticketInvoiceId: order.invoice!.id, ticketOrderId: order.id, eventId: event.id }, payments: { has_more: false, data: [{ status: 'paid', amount_paid: 2000, currency: 'usd', payment: { type: 'payment_intent', payment_intent: 'pi_fixture' } }] } };
    intent = { id: 'pi_fixture', status: 'succeeded', amount: 2000, amount_received: 2000, currency: 'usd' } as Stripe.PaymentIntent;
    const send = () => sendInvoiceWithStripe(order.invoice!.id, event.id);
    const deliver = (type: string, delivered: unknown = invoice) => POST(new NextRequest('http://localhost/api/webhooks/stripe', { method: 'POST', headers: { 'stripe-signature': 'synthetic' }, body: JSON.stringify({ id: `evt_${type}_${order.id}`, type, data: { object: delivered } }) }));
    const snapshot = async () => ({ order: await db.ticketOrder.findUnique({ where: { id: order.id } }), invoice: await db.ticketInvoice.findUnique({ where: { id: order.invoice!.id } }),
      seats: await db.registration.findMany({ where: { ticketOrderId: order.id }, orderBy: { id: 'asc' } }),
      occupied: await db.registration.count({ where: occupyingInventoryWhere({ eventId: event.id }) }),
      audit: await db.auditLog.findMany({ where: { entityId: { in: [order.id, order.invoice!.id, ...order.registrations.map(r => r.id)] } }, orderBy: { id: 'asc' } }) });
    return { db, event, order, send, deliver, snapshot };
  }

  function refundLedger(effect: (paymentId: string) => { id: string; status: string }, after = (_paymentId: string) => {}) {
    const effects = new Map<string, { paymentId: string; payment_intent: string; id: string; status: string }>();
    refund.mockImplementation(async (...args: unknown[]) => network(() => {
      const paymentId = (args[0] as { payment_intent: string }).payment_intent, key = (args[1] as { idempotencyKey: string }).idempotencyKey, prior = effects.get(key);
      if (prior && prior.paymentId !== paymentId) throw Object.assign(new Error('Keys for idempotent requests can only be used with the same parameters they were first used with.'), { type: 'StripeIdempotencyError' });
      const result = prior ?? { paymentId, payment_intent: paymentId, ...effect(paymentId) }; effects.set(key, result); after(paymentId); return result;
    })); return effects;
  }
  const buyerData = (f: Awaited<ReturnType<typeof fixture>>) => ({ eventId: f.event.id, ticketTypeId: f.event.ticketTypes[0].id,
    firstName: 'Next', lastName: 'Buyer', email: 'next@example.com', status: 'CONFIRMED' as const });
  const due = new Date(now.getTime() + 7 * 86400_000);
  function enableDueHolds() {
    vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', 'true');
    invoice.due_date = due.getTime() / 1000;
    invoice.collection_method = 'send_invoice';
  }
  it.each(['missing invoice', 'missing order', 'event', 'amount', 'currency', 'order amount', 'order currency', 'matching'])('round 8 captured payment local %s drift preserves one outcome', async kind => {
    const other = await fixture(), f = await fixture(); await f.send(); invoice.status = 'paid';
    let before: Awaited<ReturnType<typeof f.snapshot>>;
    (seam.stripe.paymentIntents as { retrieve: ProviderMock }).retrieve.mockImplementationOnce(async () => {
      if (kind === 'missing invoice') await f.db.ticketInvoice.delete({ where: { id: f.order.invoice!.id } });
      if (kind === 'missing order') await f.db.ticketOrder.delete({ where: { id: f.order.id } });
      if (kind === 'event') await f.db.ticketOrder.update({ where: { id: f.order.id }, data: { eventId: other.event.id } });
      if (kind === 'amount' || kind === 'currency') await f.db.ticketInvoice.update({ where: { id: f.order.invoice!.id }, data: kind === 'amount' ? { amountCents: 3000 } : { currency: 'eur' } });
      if (kind.startsWith('order ')) await f.db.ticketOrder.update({ where: { id: f.order.id }, data: kind === 'order amount' ? { amountCents: 3000 } : { currency: 'eur' } });
      before = await f.snapshot(); return intent;
    });
    expect((await f.deliver('invoice.paid')).status).toBe(200); const state = await f.snapshot();
    const outcomes = await f.db.auditLog.findMany({ where: { entityType: 'StripeInvoice', entityId: invoice.id } });
    if (kind === 'matching') { expect(state.invoice?.status).toBe('PAID'); expect(state.seats.every(row => row.status === 'CONFIRMED' && row.paidAmountCents === 1000)).toBe(true); }
    else {
      expect(state).toEqual(before!);
      expect(outcomes).toEqual([expect.objectContaining({ id: `stripe-invoice-reconciliation:${invoice.id}:${intent.id}`, action: 'invoice.payment_reconciliation', diff: expect.objectContaining({
        reason: 'local_evidence_ambiguous', disposition: 'manual_review',
      }) })]);
    }
    expect((await f.deliver('invoice.paid')).status).toBe(200); expect(await f.snapshot()).toEqual(state);
    expect(await f.db.auditLog.findMany({ where: { entityType: 'StripeInvoice', entityId: invoice.id } })).toEqual(outcomes); expect(refund).not.toHaveBeenCalled(); expect(await f.db.pendingRefund.count({ where: { eventId: f.event.id } })).toBe(0);
  });
  it.each(['claim', 'bind', 'deadline', 'retry'].flatMap(stage => [0, 1].map(offset => ({ stage, offset }))))('round 8 expiry at $stage plus $offset returns the safe result', async ({ stage, offset }) => {
    const f = await fixture(); enableDueHolds(); const expire = () => vi.setSystemTime(new Date((stage === 'claim' || stage === 'bind' ? now.getTime() + 3600_000 : due.getTime()) + offset));
    if (stage === 'retry') { await f.send(); expire(); }
    if (stage === 'claim') seam.db = f.db.$extends({ query: { auditLog: { findUnique: async ({ args, query }) => { const result = await query(args); if (!transaction.getStore()) expire(); return result; } } } }) as unknown as PrismaClient;
    if (stage === 'bind') (seam.stripe.customers as Record<string, ProviderMock>).create.mockImplementationOnce(async () => { expire(); return { id: 'cus_fixture' }; });
    if (stage === 'deadline') api.finalizeInvoice.mockImplementationOnce(async () => { invoice.status = 'open'; expire(); return invoice; });
    const calls = api.sendInvoice.mock.calls.length;
    expect(await f.send()).toEqual({ error: 'The invoice seat hold has expired. Create a new order before sending a Stripe invoice.' });
    const state = await f.snapshot(); expect(await f.send()).toEqual({ error: 'The invoice seat hold has expired. Create a new order before sending a Stripe invoice.' });
    expect(await f.snapshot()).toEqual(state); expect(api.sendInvoice).toHaveBeenCalledTimes(calls); expect(refund).not.toHaveBeenCalled();
  });
  it('round 8 slow finalization retains the durably bound hold', async () => {
    const f = await fixture(); enableDueHolds();
    api.finalizeInvoice.mockImplementationOnce(async () => { vi.setSystemTime(new Date(now.getTime() + 3600_001)); invoice.status = 'open'; return invoice; });
    expect(await f.send()).toHaveProperty('data.stripeInvoiceId', invoice.id); expect((await f.snapshot()).seats.every(row => row.inventoryExpiresAt?.getTime() === due.getTime())).toBe(true);
  });
  it.each(['sent', 'finalize failure'].flatMap(stage => [-1, 0, 1].map(offset => ({ stage, offset }))))('round 8 paid recovery after $stage at due plus $offset preserves payment and replay', async ({ stage, offset }) => {
    const f = await fixture(); enableDueHolds();
    if (stage === 'finalize failure') api.finalizeInvoice.mockImplementationOnce(async () => { invoice.status = 'open'; throw new Error('Synthetic failure after finalize'); });
    expect(await f.send()).toHaveProperty(stage === 'sent' ? 'data' : 'error'); invoice.status = 'paid';
    vi.setSystemTime(new Date(due.getTime() + offset)); const state = await f.snapshot(), calls = api.sendInvoice.mock.calls.length;
    for (let replay = 0; replay < 2; replay++) expect(await f.send()).toHaveProperty('data.stripeInvoiceId', invoice.id);
    expect(await f.snapshot()).toEqual(state); expect(create).toHaveBeenCalledTimes(1); expect(api.sendInvoice).toHaveBeenCalledTimes(calls); expect(refund).not.toHaveBeenCalled();
  });
  it.each(['claim crash', 'transient', 'lost response', 'confirmation crash', 'concurrent'])('round 7 send recovers %s with one provider effect', async mode => {
    const f = await fixture(); enableDueHolds(); const effects = new Set<string>();
    let failed = false;
    api.sendInvoice.mockImplementation(async (...args: unknown[]) => {
      if (!failed && mode === 'transient') { failed = true; throw new Error('Synthetic send unavailable'); }
      effects.add((args[2] as { idempotencyKey: string }).idempotencyKey);
      if (!failed && mode === 'lost response') { failed = true; throw new Error('Synthetic response lost'); } return invoice;
    });
    if (mode === 'confirmation crash') seam.db = f.db.$extends({ query: { auditLog: { update: async ({ args, query }) => {
      if (!failed && args.where.id?.endsWith(':delivery')) { failed = true; throw new Error('Synthetic delivery confirmation failure'); } return query(args);
    } } } }) as unknown as PrismaClient;
    if (mode === 'claim crash') api.sendInvoice.mockRejectedValueOnce(new Error('Synthetic crash before provider'));
    if (mode !== 'concurrent') { expect(await f.send()).toEqual({ error: 'Failed to create Stripe invoice' }); expect(effects.size).toBe(Number(['lost response', 'confirmation crash'].includes(mode))); }
    expect((await Promise.all([f.send(), f.send()])).every(result => 'data' in result)).toBe(true); expect(effects.size).toBe(1); const calls = api.sendInvoice.mock.calls.length; expect(calls).toBe(mode === 'concurrent' ? 1 : 2);
    expect(await f.send()).toHaveProperty('data'); expect(api.sendInvoice).toHaveBeenCalledTimes(calls); expect([...effects]).toEqual([`conference-os-invoice-send-${f.order.invoice!.id}`]);
  });
  it.each(['valid', 'reverse', 'concurrent', 'cancelled', 'ownership', 'currency', 'shortfall', 'overage', 'invalid intent'])('round 7 partial capture aggregate %s has durable replay dispositions', async mode => {
    const f = await fixture(); await f.send(); invoice.status = 'paid';
    invoice.payments.data = [800, mode === 'shortfall' ? 1100 : mode === 'overage' ? 1300 : 1200].map((amount, index) => ({ status: 'paid', amount_paid: amount, currency: mode === 'currency' && index ? 'eur' : 'usd', payment: { type: 'payment_intent', payment_intent: `pi_partial${index}` } }));
    invoice.amount_paid = invoice.payments.data.reduce((sum, row) => sum + row.amount_paid!, 0);
    (seam.stripe.paymentIntents as { retrieve: ProviderMock }).retrieve.mockImplementation(async id => { const row = invoice.payments.data.find(row => row.payment.payment_intent === id)!; return { ...intent, id, currency: row.currency, amount: row.amount_paid, amount_received: mode === 'invalid intent' && id === 'pi_partial1' ? 0 : row.amount_paid }; });
    if (mode === 'reverse') invoice.payments.data.reverse();
    if (mode === 'ownership') Object.assign(invoice.payments.data[1], { invoice: 'in_unrelated' });
    if (mode === 'cancelled') await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { status: 'CANCELLED' } });
    const refunds = refundLedger(id => ({ id: `re_${id}`, status: 'succeeded' }));
    const deliveries = await Promise.all(Array.from({ length: mode === 'concurrent' ? 2 : 1 }, () => f.deliver('invoice.paid')));
    expect(deliveries.map(result => result.status)).toEqual(deliveries.map(() => 200)); const state = await f.snapshot(), valid = ['valid', 'reverse', 'concurrent'].includes(mode);
    if (mode === 'cancelled') {
      expect(state.invoice?.status).toBe('VOID'); expect(refunds.size).toBe(2); const calls = refund.mock.calls.length;
      expect((await f.deliver('invoice.paid')).status).toBe(200); expect(await f.snapshot()).toEqual(state); expect(refund).toHaveBeenCalledTimes(calls);
      expect(await f.db.domainEvent.count({ where: { eventId: f.event.id } })).toBe(2); return;
    }
    expect(state.invoice?.status).toBe(valid ? 'PAID' : 'OUTSTANDING'); expect(refund).not.toHaveBeenCalled();
    const outcomes = await f.db.auditLog.findMany({ where: { entityType: 'StripeInvoice', entityId: invoice.id }, orderBy: { id: 'asc' } });
    if (valid) { expect(state.seats.every(row => row.stripePaymentId === null)).toBe(true); expect(state.seats.reduce((sum, row) => sum + row.paidAmountCents!, 0)).toBe(2000); }
    expect(outcomes).toHaveLength(2); expect(outcomes.every(row => row.action === (valid ? 'invoice.payment_applied' : 'invoice.payment_reconciliation'))).toBe(true);
    invoice.payments.data.reverse(); expect((await f.deliver('invoice.paid')).status).toBe(200);
    expect(await f.snapshot()).toEqual(state); expect(refund).not.toHaveBeenCalled(); expect(await f.db.auditLog.findMany({ where: { entityType: 'StripeInvoice', entityId: invoice.id }, orderBy: { id: 'asc' } })).toEqual(outcomes);
    if (valid) {
      const full = mode !== 'reverse', extraPayment = { ...invoice.payments.data[0], amount_paid: full ? 2000 : 500, payment: { type: 'payment_intent' as const, payment_intent: 'pi_extra' } };
      invoice.payments.data = [...(full ? [] : invoice.payments.data), extraPayment]; invoice.amount_paid = full ? 2000 : 2500;
      expect((await f.deliver('invoice.paid')).status).toBe(200); expect(refund).toHaveBeenCalledTimes(Number(full));
      expect(await f.db.auditLog.count({ where: { entityType: 'StripeInvoice', entityId: invoice.id } })).toBe(full ? 2 : 3);
      const extra = await f.snapshot(); expect(extra.seats).toEqual(state.seats);
      expect((await f.deliver('invoice.paid')).status).toBe(200); expect(await f.snapshot()).toEqual(extra); expect(refund).toHaveBeenCalledTimes(Number(full));
    }
  });
  it.each(['empty', 'missing intent', 'malformed intent', 'missing provider intent'])('round 7 deterministic %s evidence acknowledges only a durable safe outcome', async mode => {
    const f = await fixture(); await f.send(); invoice.status = 'paid'; const before = await f.snapshot();
    if (mode === 'empty') invoice.payments.data = [];
    if (mode === 'missing intent') invoice.payments.data[0].payment = { type: 'payment_intent' };
    if (mode === 'malformed intent') invoice.payments.data[0].payment.payment_intent = {} as Stripe.PaymentIntent;
    if (mode === 'missing provider intent') (seam.stripe.paymentIntents as { retrieve: ProviderMock }).retrieve.mockRejectedValue(Object.assign(new Error('Private provider diagnostic'), { code: 'resource_missing', type: 'StripeInvalidRequestError', statusCode: 404 }));
    const readOutcomes = () => f.db.auditLog.findMany({ where: { entityType: 'StripeInvoice', entityId: invoice.id } });
    seam.db = f.db.$extends({ query: { auditLog: { upsert: async () => { throw new Error('Synthetic durability failure'); } } } }) as unknown as PrismaClient;
    expect((await f.deliver('invoice.paid')).status).toBe(500); expect(await readOutcomes()).toEqual([]); seam.db = f.db; expect((await f.deliver('invoice.paid')).status).toBe(200); const outcomes = await readOutcomes();
    expect(outcomes).toEqual([expect.objectContaining({ action: 'invoice.payment_reconciliation', diff: { reason: 'local_evidence_ambiguous', disposition: 'manual_review' } })]);
    expect((await f.deliver('invoice.paid')).status).toBe(200); expect(await readOutcomes()).toEqual(outcomes); expect(await f.snapshot()).toEqual(before); expect(refund).not.toHaveBeenCalled(); expect(JSON.stringify(outcomes)).not.toContain('Private provider diagnostic');
  });
  it.each(['registration', 'group', 'invoice'])('round 7 %s refund key contention owns one durable marker and never falls back', async kind => {
    const f = await fixture(); const scope = `${kind}-${f.order.id}`, entered = signal(), release = signal(), effects = new Set<string>(); let inFlight = false;
    const subject = { kind: kind === 'group' ? 'GROUP_ORDER' as const : 'REGISTRATION' as const, id: f.order.registrations[0].id, eventId: f.event.id };
    const call = () => refundCapturedPayment({ id: invoice.id, payment_intent: intent.id, amount_total: 2000 } as Stripe.Checkout.Session, scope, subject, kind === 'invoice' ? `legacy-${scope}` : undefined);
    refund.mockImplementation(async (...args: unknown[]) => {
      if (inFlight) throw Object.assign(new Error('Private in-flight diagnostic'), { type: 'StripeIdempotencyError', code: 'idempotency_key_in_use', statusCode: 409 });
      inFlight = true; entered.open(); await release.wait; effects.add((args[1] as { idempotencyKey: string }).idempotencyKey); return { id: 're_fixture', status: 'succeeded' };
    });
    const first = call(); await entered.wait;
    try {
      expect(await call()).toBe('failed'); expect(effects.size).toBe(0);
      const markers = await f.db.pendingRefund.findMany({ where: { eventId: f.event.id } });
      expect(markers).toEqual([expect.objectContaining({ paymentIntentId: intent.id, status: 'FAILED', lastError: 'Refund creation could not be confirmed. Retry the original payment webhook with the same refund idempotency key; manual reconciliation is required until resolved.' })]);
      expect(new Set(refund.mock.calls.map(args => (args as unknown as [unknown, { idempotencyKey: string }])[1].idempotencyKey)).size).toBe(1);
    } finally { release.open(); await first; }
    expect(await call()).toBe('succeeded'); expect(effects.size).toBe(1); expect(refund).toHaveBeenCalledTimes(2); expect(await f.db.pendingRefund.count({ where: { eventId: f.event.id, status: { not: 'SUCCEEDED' } } })).toBe(0);
    expect(await f.db.domainEvent.findMany({ where: { eventId: f.event.id } })).toEqual([expect.objectContaining({ payload: expect.objectContaining({ refundStatus: 'succeeded' }) })]);
  });
  it.each([false, true])('round 6 unbound expired discount is reacquired before binding with flag %s', async enabled => {
    const f = await fixture(1); invoice.collection_method = 'send_invoice'; if (enabled) enableDueHolds();
    const discount = await f.db.discountCode.create({ data: { eventId: f.event.id, code: randomUUID(), discountPercent: 10, maxUses: 1 } });
    await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { discountCodeId: discount.id, ...(enabled ? { inventoryExpiresAt: null } : {}) } });
    vi.setSystemTime(new Date(now.getTime() + 3600_001));
    await f.db.registration.create({ data: { eventId: f.event.id, ticketTypeId: f.event.ticketTypes[0].id, discountCodeId: discount.id,
      firstName: 'Other', lastName: 'Buyer', email: 'other@example.com', status: 'CONFIRMED' } });
    invoice.status = 'paid'; expect((await f.deliver('invoice.paid')).status).toBe(200);
    const state = await f.snapshot(); expect(state.invoice?.status).toBe('VOID'); expect(state.seats[0].status).toBe('CANCELLED');
    expect(await f.db.registration.count({ where: { discountCodeId: discount.id, ...occupyingInventoryWhere({}) } })).toBe(1); expect(refund).toHaveBeenCalledTimes(1); expect(await f.db.domainEvent.count({ where: { eventId: f.event.id } })).toBe(1);
    expect((await f.deliver('invoice.paid')).status).toBe(200); expect(await f.snapshot()).toEqual(state); expect(refund).toHaveBeenCalledTimes(1);
  });
  it.each([null, 'in_historical', 'pi_fixture', 'pi_different'])('round 6 compatible paid replay preserves seats with stored identity %s', async stored => {
    const f = await fixture(); expect(await f.send()).toHaveProperty('data'); invoice.status = 'paid';
    expect((await f.deliver('invoice.paid')).status).toBe(200);
    await f.db.registration.update({ where: { id: f.order.registrations[0].id }, data: { stripePaymentId: stored } });
    const before = await f.snapshot(); expect((await f.deliver('invoice.paid')).status).toBe(200);
    const after = await f.snapshot(); expect({ ...after, audit: before.audit }).toEqual(before);
    expect(refund).toHaveBeenCalledTimes(Number(stored === 'pi_different')); expect(after.audit.filter(row => row.action === 'invoice.payment_rejected')).toHaveLength(Number(stored === 'pi_different'));
    expect((await f.deliver('invoice.paid')).status).toBe(200); expect(await f.snapshot()).toEqual(after); expect(refund).toHaveBeenCalledTimes(Number(stored === 'pi_different'));
  });
  it.each(['missing invoice', 'missing order', 'event drift', 'currency drift'])('round 6 ambiguous local %s records reconciliation without refund on replay', async mode => {
    const f = await fixture(); expect(await f.send()).toHaveProperty('data'); invoice.status = 'paid';
    (seam.stripe.paymentIntents as { retrieve: ProviderMock }).retrieve.mockImplementationOnce(async () => {
      if (mode === 'missing invoice') await f.db.ticketInvoice.delete({ where: { id: f.order.invoice!.id } });
      if (mode === 'missing order') { await f.db.registration.deleteMany({ where: { ticketOrderId: f.order.id } }); await f.db.ticketOrder.delete({ where: { id: f.order.id } }); }
      if (mode === 'event drift') { const other = await f.db.event.create({ data: { name: 'Other', slug: randomUUID(), startDate: now, endDate: now } }); await f.db.ticketOrder.update({ where: { id: f.order.id }, data: { eventId: other.id } }); }
      if (mode === 'currency drift') await f.db.ticketInvoice.update({ where: { id: f.order.invoice!.id }, data: { currency: 'eur' } });
      return intent;
    });
    expect((await f.deliver('invoice.paid')).status).toBe(200);
    const outcomes = await f.db.auditLog.findMany({ where: { entityType: 'StripeInvoice', entityId: invoice.id } });
    expect(outcomes).toEqual([expect.objectContaining({ action: 'invoice.payment_reconciliation', diff: { reason: 'local_evidence_ambiguous', disposition: 'manual_review' } })]);
    expect((await f.deliver('invoice.paid')).status).toBe(200); expect(refund).not.toHaveBeenCalled(); expect(await f.db.auditLog.findMany({ where: { entityType: 'StripeInvoice', entityId: invoice.id } })).toEqual(outcomes);
    expect(await f.db.pendingRefund.count({ where: { eventId: f.event.id } })).toBe(0);
    expect(JSON.stringify(seam.audit.mock.calls)).not.toContain(f.order.id);
  });
  it.each(['invoice', 'order'])('round 6 sponsor grant locks the %s with its registration snapshot', async kind => {
    const f = await fixture(); enableDueHolds(); expect(await f.send()).toHaveProperty('data'); vi.setSystemTime(new Date(now.getTime() + 7200_000));
    const locked = signal(), release = signal(), row = f.order.registrations[0], reads: unknown[] = [];
    seam.db = f.db.$extends({ query: { $queryRaw: async ({ args, query }) => {
      const result = await query(args);
      if (JSON.stringify(args).includes('Registration')) { locked.open(); await release.wait; } return result;
    }, registration: { findUniqueOrThrow: async ({ args, query }) => { reads.push(args); return query(args); } } } }) as unknown as PrismaClient;
    const job = { registrationId: row.id, eventId: f.event.id, requestedAt: now.toISOString(), choicesBefore: null, holderDigest: badgeScanOptOutHolderDigest(row.id, row.email), grantSponsorSharing: { sponsorTierIds: 'all' as const } };
    const granting = recordLostSponsorGrant(job), writer = getDb().newClient();
    try {
      await Promise.race([locked.wait, granting.then(() => { throw new Error('Missed holder lock'); })]);
      const mutate = (tx: Prisma.TransactionClient) => kind === 'invoice' ? tx.ticketInvoice.update({ where: { id: f.order.invoice!.id }, data: { status: 'VOID' } }) : tx.ticketOrder.update({ where: { id: f.order.id }, data: { stripeInvoiceId: null } });
      await expect(writer.$transaction(async tx => { await tx.$executeRaw`SET LOCAL lock_timeout = '100ms'`; await mutate(tx); })).rejects.toThrow();
      release.open(); expect(await granting).toBe('recorded'); expect(reads).toEqual([]);
      await writer.$transaction(async tx => { await mutate(tx); }); expect(await recordLostSponsorGrant(job)).toBe('registration-inactive');
      expect(await f.db.attendeeConsent.count({ where: { eventId: f.event.id, granted: true } })).toBe(1);
    } finally { release.open(); await granting; await writer.$disconnect(); }
  });
  it('round 6 paid-before-webhook recovery returns the existing link without another email', async () => {
    const f = await fixture(); enableDueHolds(); expect(await f.send()).toHaveProperty('data'); invoice.status = 'paid';
    const state = await f.snapshot(); expect(await f.send()).toHaveProperty('data.stripeInvoiceId', invoice.id);
    expect(await f.snapshot()).toEqual(state); expect(create).toHaveBeenCalledTimes(1); expect(api.sendInvoice).toHaveBeenCalledTimes(1);
  });
  it.each([false, true].flatMap(enabled => ['create', 'finalizeInvoice', 'sendInvoice'].map(stage => ({ enabled, stage }))))('round 6 provider request parity survives lost %s responses and flag changes', async ({ enabled, stage }) => {
    const f = await fixture(); invoice.collection_method = 'send_invoice'; invoice.due_date = due.getTime() / 1000; if (enabled) enableDueHolds();
    const work = api[stage].getMockImplementation()!;
    api[stage].mockImplementationOnce(async (...args: unknown[]) => { await work(...args); throw new Error('Synthetic lost response'); });
    expect(await f.send()).toHaveProperty('error'); vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', String(!enabled));
    expect(await f.send()).toHaveProperty('data');
    const customer = (seam.stripe.customers as Record<string, ProviderMock>).create, item = (seam.stripe.invoiceItems as Record<string, ProviderMock>).create;
    expect(customer).toHaveBeenCalledWith({ email: f.order.billingEmail, name: f.order.billingCompany, address: { line1: f.order.billingAddress }, metadata: { ticketOrderId: f.order.id, eventId: f.event.id } }, { idempotencyKey: `conference-os-invoice-customer-${f.order.id}` });
    expect(create).toHaveBeenCalledWith({ customer: 'cus_fixture', collection_method: 'send_invoice', auto_advance: false, days_until_due: 30, description: `${f.event.name} registration`, metadata: invoice.metadata }, { idempotencyKey: `conference-os-invoice-${f.order.invoice!.id}` });
    expect(item).toHaveBeenCalledWith({ customer: 'cus_fixture', invoice: invoice.id, amount: 2000, currency: 'usd', description: `${f.event.name} registration (${f.order.invoice!.number})` }, { idempotencyKey: `conference-os-invoice-item-${f.order.invoice!.id}` });
    for (const method of ['finalizeInvoice', 'sendInvoice']) expect(api[method]).toHaveBeenCalledWith(invoice.id, {}, { idempotencyKey: `conference-os-invoice-${method === 'finalizeInvoice' ? 'finalize' : 'send'}-${f.order.invoice!.id}` });
    for (const call of [customer, create, item, api.finalizeInvoice, api.sendInvoice]) for (const args of call.mock.calls) expect(args).toEqual(call.mock.calls[0]);
    expect([...keys]).toEqual([`conference-os-invoice-${f.order.invoice!.id}`]);
  });
  it.each(['amount_due', 'currency'])('round 6 provider %s mismatch acknowledges durable manual review without a refund', async field => {
    const f = await fixture(); expect(await f.send()).toHaveProperty('data'); invoice.status = 'paid'; const state = await f.snapshot();
    if (field === 'currency') invoice.currency = 'eur'; else invoice.amount_due = 3000;
    for (let attempt = 0; attempt < 2; attempt++) expect((await f.deliver('invoice.paid')).status).toBe(200);
    expect(await f.snapshot()).toEqual(state); expect(refund).not.toHaveBeenCalled();
    expect(await f.db.pendingRefund.count({ where: { eventId: f.event.id } })).toBe(0);
    expect(await f.db.auditLog.findMany({ where: { entityType: 'StripeInvoice', entityId: invoice.id } })).toEqual([expect.objectContaining({ id: `stripe-invoice-reconciliation:${invoice.id}:${intent.id}`, diff: { reason: 'invoice_amount_or_currency', disposition: 'manual_review', providerAmountDue: invoice.amount_due, providerAmountPaid: invoice.amount_paid, providerCurrency: invoice.currency, localAmountCents: 2000, localCurrency: 'usd' } })]);
  });
  it.each([null, 'in_historical'])('round 6 multiple captures against historical paid identity %s require distinct manual outcomes', async stored => {
    const f = await fixture(); expect(await f.send()).toHaveProperty('data'); invoice.status = 'paid'; expect((await f.deliver('invoice.paid')).status).toBe(200);
    await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { stripePaymentId: stored } }); const before = await f.snapshot();
    invoice.payments.data.push({ ...invoice.payments.data[0], payment: { type: 'payment_intent', payment_intent: 'pi_second' } });
    (seam.stripe.paymentIntents as { retrieve: ProviderMock }).retrieve.mockImplementation(async id => ({ ...intent, id }));
    expect((await f.deliver('invoice.paid')).status).toBe(200); expect(await f.snapshot()).toEqual(before); expect(refund).not.toHaveBeenCalled();
    const outcomes = await f.db.auditLog.findMany({ where: { entityType: 'StripeInvoice', entityId: invoice.id }, orderBy: { id: 'asc' } });
    expect(outcomes.map(row => row.id)).toEqual(['pi_fixture', 'pi_second'].map(id => `stripe-invoice-reconciliation:${invoice.id}:${id}`));
    expect((await f.deliver('invoice.paid')).status).toBe(200); expect(await f.snapshot()).toEqual(before); expect(refund).not.toHaveBeenCalled();
    expect(await f.db.auditLog.findMany({ where: { entityType: 'StripeInvoice', entityId: invoice.id }, orderBy: { id: 'asc' } })).toEqual(outcomes);
  });
  it.each(['individual', 'group'].flatMap(subject => ['capped', 'expired', 'available'].flatMap(kind => [-1, 0].map(offset => ({ subject, kind, offset })))))('round 4 expired %s invoice revalidates whole-order discounts and refunds once', async ({ subject, kind, offset }) => {
      const f = await fixture(subject === 'group' ? 2 : 1); enableDueHolds(); const quantity = f.order.registrations.length;
      const group = subject === 'group' ? await f.db.groupOrder.create({ data: {
        requestKey: randomUUID(), eventId: f.event.id, ticketTypeId: f.event.ticketTypes[0].id, ticketOrderId: f.order.id,
        purchaserFirstName: 'Test', purchaserLastName: 'Buyer', purchaserEmail: 'test@example.com', quantity,
        unitPriceCents: 1000, amountCents: 2000, paymentMethod: 'INVOICE', claimExpiresAt: due,
        seats: { create: f.order.registrations.map(row => ({ registrationId: row.id })) },
      } }) : null;
      await f.db.event.update({ where: { id: f.event.id }, data: { totalCapacity: 10 } });
      await f.db.ticketType.update({ where: { id: f.event.ticketTypes[0].id }, data: { quantity: 10 } });
      const discount = await f.db.discountCode.create({ data: { eventId: f.event.id, code: randomUUID(), discountPercent: 10,
        maxUses: quantity, expiresAt: kind === 'expired' ? new Date(due.getTime() - 2) : null } });
      await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { discountCodeId: discount.id } });
      expect(await f.send()).toHaveProperty('data');
      vi.setSystemTime(new Date(due.getTime() + offset));
      if (kind === 'capped' && offset === 0) await createRegistrationWithInventoryClient(f.db, { data: { ...buyerData(f), discountCodeId: discount.id, firstName: 'External', email: 'external@example.com' } });
      const refundCalls = refund.mock.calls.length;
      invoice.status = 'paid'; expect((await f.deliver('invoice.paid')).status).toBe(200);
      const rejected = offset === 0 && kind !== 'available', settled = await f.snapshot();
      expect(settled.invoice?.status).toBe(rejected ? 'VOID' : 'PAID');
      expect(settled.order?.paymentStatus).toBe(rejected ? 'CANCELLED' : 'PAID');
      for (const row of settled.seats) expect(row).toMatchObject({ status: rejected ? 'CANCELLED' : group ? 'GROUP_RESERVED' : 'CONFIRMED', inventoryExpiresAt: null });
      if (group) expect(await f.db.groupOrder.findUnique({ where: { id: group.id } })).toMatchObject({ status: rejected ? 'CANCELLED' : 'ACTIVE', paymentStatus: rejected ? 'CANCELLED' : 'PAID' });
      expect(refund).toHaveBeenCalledTimes(refundCalls + Number(rejected));
      if (rejected) expect(await f.db.domainEvent.findFirst({ where: { eventId: f.event.id } })).toMatchObject({ payload: expect.objectContaining({ refundStatus: 'succeeded', subjectKind: group ? 'group_order' : 'registration' }) });
      expect((await f.deliver('invoice.paid')).status).toBe(200); expect(await f.snapshot()).toEqual(settled);
      expect(refund).toHaveBeenCalledTimes(refundCalls + Number(rejected));
      expect(await f.db.pendingRefund.count({ where: { eventId: f.event.id } })).toBe(0);
  });
  async function expectOccupancy(f: Awaited<ReturnType<typeof fixture>>, count: number) {
    expect((await f.snapshot()).occupied).toBe(count); expect(await f.db.$queryRaw(Prisma.sql`SELECT count(*)::int AS n FROM "Registration" r WHERE r."eventId" = ${f.event.id} AND (${activePendingInventorySql(new Date())})`)).toEqual([{ n: count }]);
  }
  it('round 4 finite invoice state requires its relation instead of a silent hourly fallback', async () => {
    const f = await fixture(); enableDueHolds(); const deadline = new Date(now.getTime() + 30 * 86400_000); invoice.due_date = deadline.getTime() / 1000;
    expect(await f.send()).toHaveProperty('data'); vi.setSystemTime(new Date(now.getTime() + 2 * 3600_000));
    const row = await f.db.registration.findUniqueOrThrow({ where: { id: f.order.registrations[0].id } });
    // @ts-expect-error A bare registration is intentionally missing the required invoice relation.
    expect(() => effectiveInventoryExpiresAt(row)).toThrow('Invoice inventory state must be loaded');
    const loaded = await f.db.registration.findUniqueOrThrow({ where: { id: row.id }, include: { ticketOrder: { include: { invoice: true } } } });
    expect(effectiveInventoryExpiresAt(loaded)).toEqual(deadline); await expectOccupancy(f, 2);
  });
  it.each(['active sibling', 'external use', 'concurrent buyer'] as const)('round 4 discount reacquisition counts %s inside serializable settlement', async mode => {
    const f = await fixture(); enableDueHolds();
    await f.db.event.update({ where: { id: f.event.id }, data: { totalCapacity: 10 } });
    await f.db.ticketType.update({ where: { id: f.event.ticketTypes[0].id }, data: { quantity: 10 } });
    const discount = await f.db.discountCode.create({ data: { eventId: f.event.id, code: randomUUID(), discountPercent: 10, maxUses: 2 } });
    await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { discountCodeId: discount.id } });
    expect(await f.send()).toHaveProperty('data'); vi.setSystemTime(due);
    if (mode !== 'concurrent buyer') await f.db.registration.update({ where: { id: f.order.registrations[0].id }, data: { inventoryExpiresAt: STRIPE_INVOICE_OPEN_HOLD_UNTIL } });
    const settlementRead = signal(), buyerRead = signal(), release = signal(); let reads = 0; const buyerClient = getDb().newClient();
    const competing = buyerClient.$extends({ query: { registration: { count: async ({ args, query }) => {
      const count = await query(args);
      if (args.where?.discountCodeId === discount.id) buyerRead.open();
      return count;
    } } } }) as unknown as PrismaClient;
    if (mode === 'concurrent buyer') seam.db = f.db.$extends({ query: { registration: { count: async ({ args, query }) => {
      const count = await query(args);
      if (args.where?.discountCodeId === discount.id && ++reads === 1) { settlementRead.open(); await release.wait; }
      return count;
    } } } }) as unknown as PrismaClient;
    const buy = () => createRegistrationWithInventoryClient(competing, { data: { eventId: f.event.id, ticketTypeId: f.event.ticketTypes[0].id,
      discountCodeId: discount.id, firstName: 'External', lastName: 'Buyer', email: 'external@example.com', status: 'CONFIRMED' } });
    if (mode === 'external use') await buy(); invoice.status = 'paid';
    const settlement = f.deliver('invoice.paid'); const results: PromiseSettledResult<unknown>[] = [];
    try {
      if (mode === 'concurrent buyer') {
        await settlementRead.wait;
        const buying = Promise.allSettled([buy()]);
        await buyerRead.wait;
        // Commit a competing use so serializable retry must re-read the cap and refund the loser.
        results[1] = (await buying)[0]; release.open();
      }
      results[0] = (await Promise.allSettled([settlement]))[0];
    } finally { release.open(); await buyerClient.$disconnect(); }
    if (mode === 'concurrent buyer') { expect(reads).toBeGreaterThan(1); expect(results[1].status).toBe('fulfilled'); }
    expect(results[0]).toMatchObject({ status: 'fulfilled', value: { status: 200 } });
    const settled = await f.snapshot(), rejected = settled.invoice?.status === 'VOID';
    expect(settled.invoice?.status).toBe(mode === 'external use' ? 'VOID' : mode === 'active sibling' ? 'PAID' : rejected ? 'VOID' : 'PAID');
    if (mode === 'concurrent buyer') { expect(results[1].status).toBe(rejected ? 'fulfilled' : 'rejected'); expect(rejected).toBe(true); }
    expect(await f.db.registration.count({ where: { discountCodeId: discount.id, ...occupyingInventoryWhere({}, due) } })).toBe(rejected ? 1 : 2);
    expect(settled.seats.map(row => row.status)).toEqual(Array(2).fill(rejected ? 'CANCELLED' : 'CONFIRMED')); expect(refund).toHaveBeenCalledTimes(Number(rejected));
    expect((await f.deliver('invoice.paid')).status).toBe(200); expect(await f.snapshot()).toEqual(settled); expect(refund).toHaveBeenCalledTimes(Number(rejected));
  });
  it.each(['initial read', 'locked read'] as const)('round 4 sponsor grant retry retains a 30-day invoice hold at the %s', async phase => {
    const f = await fixture(); enableDueHolds(); invoice.due_date = (now.getTime() + 30 * 86400_000) / 1000;
    expect(await f.send()).toHaveProperty('data'); vi.setSystemTime(new Date(now.getTime() + 2 * 3600_000));
    const row = f.order.registrations[0];
    // Force the initial read to be complete to independently exercise the locked re-read.
    if (phase === 'locked read') seam.db = f.db.$extends({ query: { registration: { findUnique: async ({ args, query }) => {
      return query({ ...args, select: { ...args.select, ticketOrder: { include: { invoice: true } } } });
    } } } }) as unknown as PrismaClient;
    const job = { registrationId: row.id, eventId: f.event.id, requestedAt: now.toISOString(), choicesBefore: null,
      holderDigest: badgeScanOptOutHolderDigest(row.id, row.email), grantSponsorSharing: { sponsorTierIds: 'all' as const } };
    expect(await recordLostBadgeScanOptOut(job)).toBe('recorded'); expect(await recordLostSponsorGrant(job)).toBe('recorded');
    const consents = await f.db.attendeeConsent.findMany({ where: { eventId: f.event.id }, orderBy: { purpose: 'asc' } });
    expect(consents).toEqual([expect.objectContaining({ purpose: 'sponsor_badge_scan', granted: false }), expect.objectContaining({ purpose: 'sponsor_data_sharing', granted: true })]);
    expect(await recordLostSponsorGrant(job)).toBe('superseded'); expect(await f.db.attendeeConsent.count({ where: { eventId: f.event.id } })).toBe(2); await expectOccupancy(f, 2);
  });
  it.each(['local PAID', 'invoice B'].flatMap(context => ['success', 'pending', 'lost response'].map(mode => ({ context, mode }))))('round 4 distinct captures each reconcile exactly once: %s', async ({ context, mode }) => {
    const f = await fixture(); enableDueHolds();
    if (context === 'local PAID') expect(await markInvoicePaid(f.order.invoice!.id, f.event.id)).toHaveProperty('data');
    else await f.db.ticketOrder.update({ where: { id: f.order.id }, data: { stripeInvoiceId: 'in_replacement', paymentMethod: 'STRIPE' } });
    const before = await f.snapshot(); invoice.status = 'paid'; let loseResponse = mode === 'lost response';
    const effects = refundLedger(paymentId => ({ id: `re_${f.order.id}_${paymentId}`, status: paymentId === 'pi_second' && mode === 'pending' ? 'pending' : 'succeeded' }), paymentId => {
      if (paymentId === 'pi_second' && loseResponse) { loseResponse = false; throw new Error('Synthetic lost refund response'); }
    });
    (seam.stripe.refunds as Record<string, ProviderMock>).retrieve = vi.fn(async () => ({ status: 'pending' }));
    expect((await f.deliver('invoice.paid')).status).toBe(200);
    expect((await f.deliver('invoice.paid')).status).toBe(200); expect(refund).toHaveBeenCalledTimes(1);
    const firstPayment = intent.id;
    intent = { ...intent, id: 'pi_second' }; invoice.payments.data[0].payment.payment_intent = intent.id;
    expect((await f.deliver('invoice.paid')).status).toBe(200);
    expect([...effects.values()].map(row => row.paymentId).sort()).toEqual([firstPayment, intent.id].sort());
    const rejected = await f.snapshot(); expect({ ...rejected, audit: before.audit }).toEqual(before);
    const audits = rejected.audit.filter(row => row.action === 'invoice.payment_rejected');
    expect(audits).toEqual([firstPayment, intent.id].sort().map(id => expect.objectContaining({ id: `stripe-invoice-rejected:${invoice.id}:${id}`, diff: { refundStatus: id === firstPayment || mode === 'success' ? 'succeeded' : mode === 'pending' ? 'pending' : 'failed' } })));
    const pending = await f.db.pendingRefund.findMany({ where: { eventId: f.event.id } });
    expect(pending).toEqual(mode === 'success' ? [] : [expect.objectContaining({ paymentIntentId: intent.id, status: mode === 'pending' ? 'PENDING' : 'FAILED', stripeRefundId: mode === 'pending' ? `re_${f.order.id}_${intent.id}` : `uncreated:ticket-invoice-${invoice.id}-${intent.id}` })]);
    if (mode === 'pending') await f.db.pendingRefund.updateMany({ where: { eventId: f.event.id, paymentIntentId: intent.id }, data: { status: 'SUCCEEDED', resolvedAt: new Date() } });
    expect((await f.deliver('invoice.paid')).status).toBe(200);
    const calls = refund.mock.calls.length, settled = await f.snapshot();
    expect(settled.audit.filter(row => row.action === 'invoice.payment_rejected').map(row => row.diff)).toEqual([{ refundStatus: 'succeeded' }, { refundStatus: 'succeeded' }]);
    expect([...effects.keys()].sort()).toEqual([`conference-os-refund-ticket-invoice-${invoice.id}`, `conference-os-refund-ticket-invoice-${invoice.id}-${intent.id}`].sort());
    const activities = await f.db.domainEvent.findMany({ where: { eventId: f.event.id } });
    expect(activities).toHaveLength(2);
    for (const id of [firstPayment, intent.id]) {
      expect(activities).toContainEqual(expect.objectContaining({ payload: expect.objectContaining({ stripePaymentId: id, refundStatus: 'succeeded' }) }));
      intent = { ...intent, id }; invoice.payments.data[0].payment.payment_intent = id;
      expect((await f.deliver('invoice.paid')).status).toBe(200);
    }
    expect(refund).toHaveBeenCalledTimes(calls); expect(effects.size).toBe(2); expect(await f.snapshot()).toEqual(settled); expect(await f.db.pendingRefund.count({ where: { eventId: f.event.id, status: { not: 'SUCCEEDED' } } })).toBe(0);
  });
  it.each(['succeeded', 'pending', 'lost response'] as const)('round 4 legacy invoice refund %s keeps its captured-payment identity', async mode => {
    const f = await fixture(); enableDueHolds();
    expect(await markInvoicePaid(f.order.invoice!.id, f.event.id)).toHaveProperty('data'); invoice.status = 'paid';
    const effects = new Set<string>(); let lose = mode === 'lost response', resolved = false;
    refund.mockImplementation(async (...args: unknown[]) => network(() => {
      effects.add((args[1] as { idempotencyKey: string }).idempotencyKey);
      if (lose) { lose = false; throw new Error('Synthetic lost legacy response'); }
      return { id: `re_${f.order.id}`, status: mode === 'pending' ? 'pending' : 'succeeded' };
    }));
    const refunds = seam.stripe.refunds as Record<string, ProviderMock>;
    refunds.retrieve = vi.fn(async () => network(() => ({ id: `re_${f.order.id}`, status: resolved ? 'succeeded' : 'pending' })));
    const first = await refundCapturedPayment({ id: invoice.id, payment_intent: intent.id, amount_total: invoice.amount_paid } as Stripe.Checkout.Session,
      `ticket-invoice-${invoice.id}`, { kind: 'REGISTRATION', id: [...f.order.registrations].sort((a, b) => a.id.localeCompare(b.id))[0].id, eventId: f.event.id });
    expect(first).toBe(mode === 'lost response' ? 'failed' : mode);
    await f.db.auditLog.create({ data: { id: `stripe-invoice-rejected:${invoice.id}`, actorType: 'SYSTEM', actorId: 'stripe', action: 'invoice.payment_rejected', entityType: 'TicketInvoice', entityId: f.order.invoice!.id, diff: { refundStatus: first } } });
    expect((await f.deliver('invoice.paid')).status).toBe(200);
    expect([...effects]).toEqual([`conference-os-refund-ticket-invoice-${invoice.id}`]); expect(refund).toHaveBeenCalledTimes(mode === 'lost response' ? 2 : 1);
    resolved = true; expect((await f.deliver('invoice.paid')).status).toBe(200);
    const calls = refund.mock.calls.length, state = await f.snapshot();
    expect(state.audit.filter(row => row.action === 'invoice.payment_rejected')).toEqual([expect.objectContaining({ id: `stripe-invoice-rejected:${invoice.id}`, diff: { refundStatus: 'succeeded' } })]);
    expect(await f.db.domainEvent.findFirst({ where: { eventId: f.event.id, payload: { path: ['stripePaymentId'], equals: intent.id } } })).toMatchObject({ payload: expect.objectContaining({ stripePaymentId: intent.id, refundStatus: 'succeeded' }) });
    expect(await f.db.pendingRefund.count({ where: { eventId: f.event.id, status: { not: 'SUCCEEDED' } } })).toBe(0);
    vi.setSystemTime(new Date(now.getTime() + 2 * 86400_000)); invoice.amount_due = 3000; expect((await f.deliver('invoice.paid')).status).toBe(200); expect(refund).toHaveBeenCalledTimes(calls); expect(await f.snapshot()).toEqual(state); invoice.amount_due = 2000;
    refund.mockImplementation(async (...args: unknown[]) => {
      if ((args[1] as { idempotencyKey: string }).idempotencyKey === `conference-os-refund-ticket-invoice-${invoice.id}`) throw Object.assign(new Error('Keys for idempotent requests can only be used with the same parameters they were first used with.'), { type: 'StripeIdempotencyError' });
      return { id: 're_second', status: 'succeeded' };
    });
    intent = { ...intent, id: 'pi_second' }; invoice.payments.data[0].payment.payment_intent = intent.id;
    expect((await f.deliver('invoice.paid')).status).toBe(200); const second = await f.snapshot(); expect(second.audit.filter(row => row.action === 'invoice.payment_rejected')).toHaveLength(2);
    expect(second.audit).toEqual(expect.arrayContaining(state.audit)); const secondCalls = refund.mock.calls.length;
    expect((await f.deliver('invoice.paid')).status).toBe(200); expect(await f.snapshot()).toEqual(second); expect(refund).toHaveBeenCalledTimes(secondCalls);
  });
  it.each(['normal', 'overpaid'] as const)('round 5 every capture has a durable outcome for %s multiple payments', async mode => {
    const f = await fixture(); await f.send(); invoice.status = 'paid';
    invoice.payments.data.push({ ...invoice.payments.data[0], payment: { type: 'payment_intent', payment_intent: 'pi_second' } });
    if (mode === 'overpaid') invoice.amount_paid = 4000;
    (seam.stripe.paymentIntents as { retrieve: ProviderMock }).retrieve.mockImplementation(async id => ({ ...intent, id }));
    expect((await f.deliver('invoice.paid')).status).toBe(200);
    const state = await f.snapshot(); expect(state.invoice?.status).toBe('PAID');
    expect(state.seats.every(row => row.stripePaymentId === 'pi_fixture')).toBe(true);
    expect(refund).toHaveBeenCalledTimes(1);
    expect(await f.db.domainEvent.findMany({ where: { eventId: f.event.id } })).toEqual([
      expect.objectContaining({ payload: expect.objectContaining({ stripePaymentId: 'pi_second', refundStatus: 'succeeded' }) }),
    ]);
    invoice.payments.data.reverse();
    expect((await f.deliver('invoice.paid')).status).toBe(200);
    expect(await f.snapshot()).toEqual(state); expect(refund).toHaveBeenCalledTimes(1);
  });
  it.each([false, true].flatMap(reverse => [false, true].flatMap(smallFirst => ['valid', 'ownership', 'currency', 'overage', 'cancelled', 'manual'].map(mode => ({ reverse, smallFirst, mode })))))('round 10 covering capture owns settlement: $mode reverse=$reverse smallFirst=$smallFirst', async ({ reverse, smallFirst, mode }) => {
    const f = await fixture(); await f.send(); invoice.status = 'paid'; if (mode === 'cancelled') await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { status: 'CANCELLED' } }); const before = await f.snapshot();
    const covering = smallFirst ? 'pi_z_cover' : 'pi_a_cover', surplus = smallFirst ? 'pi_a_small' : 'pi_z_small';
    invoice.payments.data = [500, mode === 'overage' ? 2500 : 2000].map((amount, index) => ({ status: 'paid', amount_paid: amount, currency: mode === 'currency' && index ? 'eur' : 'usd', payment: { type: 'payment_intent', payment_intent: index ? covering : surplus } }));
    if (mode === 'ownership') Object.assign(invoice.payments.data[1], { invoice: 'in_unrelated' });
    if (mode === 'manual') await f.db.auditLog.create({ data: { id: `stripe-invoice-reconciliation:${invoice.id}:${covering}`, actorType: 'SYSTEM', actorId: 'stripe', action: 'invoice.payment_reconciliation', entityType: 'StripeInvoice', entityId: invoice.id, diff: { disposition: 'manual_review' } } });
    invoice.amount_paid = invoice.payments.data.reduce((sum, row) => sum + row.amount_paid!, 0); if (reverse) invoice.payments.data.reverse();
    (seam.stripe.paymentIntents as { retrieve: ProviderMock }).retrieve.mockImplementation(async id => { const row = invoice.payments.data.find(row => row.payment.payment_intent === id)!; return { ...intent, id, currency: row.currency, amount: row.amount_paid, amount_received: row.amount_paid }; });
    expect((await f.deliver('invoice.paid')).status).toBe(200); const state = await f.snapshot();
    if (mode === 'cancelled') { expect(state.invoice?.status).toBe('VOID'); expect(state.seats.every(row => row.status === 'CANCELLED')).toBe(true); expect(refund).toHaveBeenCalledTimes(2); } else if (mode === 'valid') {
      expect(state.invoice?.status).toBe('PAID'); expect(state.order?.paymentStatus).toBe('PAID');
      expect(state.seats.map(row => ({ status: row.status, payment: row.stripePaymentId, amount: row.paidAmountCents }))).toEqual(Array(2).fill({ status: 'CONFIRMED', payment: covering, amount: 1000 }));
      expect(refund).toHaveBeenCalledExactlyOnceWith({ payment_intent: surplus }, { idempotencyKey: `conference-os-refund-ticket-invoice-${invoice.id}` });
      expect(await f.db.domainEvent.findMany({ where: { eventId: f.event.id } })).toEqual([expect.objectContaining({ payload: expect.objectContaining({ sessionId: invoice.id, stripePaymentId: surplus, paidAmountCents: 500, refundStatus: 'succeeded', registrationId: state.seats[0].id }) })]);
    } else { expect(state).toEqual(before); expect(refund).not.toHaveBeenCalled(); }
    const calls = refund.mock.calls.length, outcomes = await f.db.auditLog.findMany({ where: { entityId: invoice.id }, orderBy: { id: 'asc' } });
    if (!['valid', 'cancelled'].includes(mode)) expect(outcomes).toHaveLength(2);
    invoice.payments.data.reverse(); vi.setSystemTime(new Date(now.getTime() + 2 * 86400_000));
    for (const type of ['invoice.paid', 'invoice.voided', 'invoice.marked_uncollectible']) expect((await f.deliver(type)).status).toBe(200);
    expect(await f.snapshot()).toEqual(state); expect(refund).toHaveBeenCalledTimes(calls);
    expect(await f.db.auditLog.findMany({ where: { entityId: invoice.id }, orderBy: { id: 'asc' } })).toEqual(outcomes);
    expect(await f.db.pendingRefund.count({ where: { eventId: f.event.id } })).toBe(0);
  });
  it.each(['missing', 'unknown completeness', 'incomplete', 'amount mismatch'] as const)('round 5 incomplete paid evidence retries: %s', async mode => {
    const f = await fixture(); await f.send(); invoice.status = 'paid'; const before = await f.snapshot();
    if (mode === 'missing') Reflect.deleteProperty(invoice, 'payments');
    if (mode === 'unknown completeness') Reflect.deleteProperty(invoice.payments, 'has_more');
    if (mode === 'incomplete') invoice.payments.has_more = true;
    if (mode === 'amount mismatch') invoice.amount_paid = 1;
    expect((await f.deliver('invoice.paid')).status).toBe(mode === 'amount mismatch' ? 200 : 500);
    expect(await f.snapshot()).toEqual(before); expect(refund).not.toHaveBeenCalled();
    expect(await f.db.domainEvent.count({ where: { eventId: f.event.id } })).toBe(0);
  });
  it('round 5 historical refund lost before any local write recovers before a distinct capture', async () => {
    const f = await fixture(); enableDueHolds();
    expect(await markInvoicePaid(f.order.invoice!.id, f.event.id)).toHaveProperty('data'); invoice.status = 'paid';
    const legacyKey = `conference-os-refund-ticket-invoice-${invoice.id}`; let lose = true;
    const effects = refundLedger(paymentId => ({ id: `re_${paymentId}`, status: 'succeeded' }), () => {
      if (lose) { lose = false; throw new Error('Synthetic lost historical response'); }
    });
    await expect((refund as ProviderMock)({ payment_intent: intent.id }, { idempotencyKey: legacyKey })).rejects.toThrow('Synthetic lost historical response');
    expect(await f.db.pendingRefund.count({ where: { eventId: f.event.id } })).toBe(0);
    expect(await f.db.domainEvent.count({ where: { eventId: f.event.id } })).toBe(0);
    expect((await f.deliver('invoice.paid')).status).toBe(200);
    expect([...effects.keys()]).toEqual([legacyKey]); expect(refund).toHaveBeenCalledTimes(2);
    intent = { ...intent, id: 'pi_second' }; invoice.payments.data[0].payment.payment_intent = intent.id;
    expect((await f.deliver('invoice.paid')).status).toBe(200);
    expect([...effects.keys()]).toEqual([legacyKey, `${legacyKey}-${intent.id}`]); expect(refund).toHaveBeenCalledTimes(4);
    expect(await f.db.pendingRefund.count({ where: { eventId: f.event.id } })).toBe(0);
    const outcomes = await f.db.domainEvent.findMany({ where: { eventId: f.event.id } }); expect(outcomes).toHaveLength(2);
    for (const paymentId of ['pi_fixture', 'pi_second']) {
      expect(outcomes).toContainEqual(expect.objectContaining({ payload: expect.objectContaining({ stripePaymentId: paymentId, stripeRefundId: `re_${paymentId}`, refundStatus: 'succeeded' }) }));
      intent = { ...intent, id: paymentId }; invoice.payments.data[0].payment.payment_intent = paymentId;
      expect((await f.deliver('invoice.paid')).status).toBe(200);
    }
    expect(refund).toHaveBeenCalledTimes(4); expect(effects.size).toBe(2);
  });
  it.each(['missing identity', 'different identity', 'scoped mismatch'] as const)('round 5 unconfirmed refund evidence retries without a false failure marker: %s', async mode => {
    const f = await fixture(); enableDueHolds();
    expect(await markInvoicePaid(f.order.invoice!.id, f.event.id)).toHaveProperty('data'); invoice.status = 'paid';
    if (mode === 'scoped mismatch') refund.mockRejectedValue(Object.assign(new Error('Keys for idempotent requests can only be used with the same parameters they were first used with.'), { type: 'StripeIdempotencyError' }));
    else refund.mockResolvedValueOnce({ id: 're_fixture', status: 'succeeded', payment_intent: mode === 'missing identity' ? undefined : 'pi_unrelated' } as never);
    expect((await f.deliver('invoice.paid')).status).toBe(500);
    expect(await f.db.pendingRefund.count({ where: { eventId: f.event.id } })).toBe(0);
    expect(await f.db.domainEvent.count({ where: { eventId: f.event.id } })).toBe(0);
    expect(refund).toHaveBeenCalledTimes(mode === 'scoped mismatch' ? 2 : 1);
  });
  it.each([undefined, '', 'false', 'TRUE', '1', ' true ', 'malformed'])('due holds remain dark for flag %s', async flag => {
    const f = await fixture();
    vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', flag);
    expect(await f.send()).toHaveProperty('data');
    for (const seat of (await f.snapshot()).seats) expect(seat.inventoryExpiresAt).toEqual(STRIPE_INVOICE_OPEN_HOLD_UNTIL);
    vi.setSystemTime(new Date(now.getTime() + 35 * 86400_000));
    await expectOccupancy(f, 2);
    expect(await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id })).toBe(0);
  });
  it('enabled due holds use provider seconds for every seat and release exactly at due without cleanup', async () => {
    const f = await fixture(); enableDueHolds();
    expect(await f.send()).toHaveProperty('data');
    const state = await f.snapshot();
    for (const seat of state.seats) expect(seat.inventoryExpiresAt).toEqual(due);
    expect(state.invoice?.dueAt).toEqual(due); expect(state.order?.dueAt).toEqual(due);
    vi.setSystemTime(new Date(due.getTime() - 1)); await expectOccupancy(f, 2);
    vi.setSystemTime(due); await expectOccupancy(f, 0);
    expect(await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id })).toBe(0);
    expect((await f.snapshot()).seats).toEqual(state.seats); expect(await f.send()).toHaveProperty('error');
    for (const type of ['invoice.marked_uncollectible', 'invoice.voided', 'invoice.paid']) expect((await f.deliver(type)).status).toBe(200);
    expect((await f.snapshot()).seats).toEqual(state.seats); await expectOccupancy(f, 0);
  });
  it.each(['missing', 'string', 'nan', 'infinite', 'overflow', 'fractional', 'expired', 'boundary', 'id', 'invoice', 'order', 'event', 'metadata missing', 'collection', 'retrieve', 'finalize', 'send', 'send amount', 'send currency', 'send metadata', 'send status', 'commit boundary', 'write boundary'])('enabled due holds handle %s with durable issuance state', async failure => {
    const f = await fixture(); enableDueHolds(); const before = await f.snapshot();
    if (failure === 'missing') delete invoice.due_date;
    const invalidDue: Record<string, unknown> = { string: String(invoice.due_date), nan: NaN, infinite: Infinity, overflow: Number.MAX_SAFE_INTEGER,
      fractional: Number(invoice.due_date) + 0.5, expired: now.getTime() / 1000 - 1, boundary: now.getTime() / 1000 };
    if (failure in invalidDue) invoice.due_date = invalidDue[failure];
    const metadataKey = ({ invoice: 'ticketInvoiceId', order: 'ticketOrderId', event: 'eventId' } as Record<string, string>)[failure];
    if (metadataKey) invoice.metadata[metadataKey] = 'other';
    if (failure === 'metadata missing') invoice.metadata = {};
    if (failure === 'collection') invoice.collection_method = 'charge_automatically';
    const unavailable = { retrieve, finalize: api.finalizeInvoice, send: api.sendInvoice };
    unavailable[failure as keyof typeof unavailable]?.mockRejectedValueOnce(new Error('Synthetic transport uncertainty'));
    const invalidSend: Record<string, Partial<typeof invoice>> = { id: { id: 'in_other' }, 'send amount': { amount_due: 1 },
      'send currency': { currency: 'eur' }, 'send metadata': { metadata: {} }, 'send status': { status: 'draft' } };
    if (failure in invalidSend) api.sendInvoice.mockResolvedValueOnce({ ...invoice, status: 'open', ...invalidSend[failure] });
    if (failure === 'commit boundary') api.sendInvoice.mockImplementationOnce(async () => { vi.setSystemTime(due); return invoice; });
    if (failure === 'write boundary') seam.db = f.db.$extends({ query: { registration: { updateMany: async ({ args, query }) => {
      const result = await query(args); vi.setSystemTime(due); return result;
    } } } }) as unknown as PrismaClient;
    expect(await f.send()).toHaveProperty(failure === 'commit boundary' ? 'data' : 'error');
    const after = await f.snapshot(); const bound = !['invoice', 'order', 'event', 'metadata missing', 'collection', 'retrieve'].includes(failure);
    const finite = ['id', 'send', 'send amount', 'send currency', 'send metadata', 'send status', 'commit boundary'].includes(failure), expiry = finite ? due : STRIPE_INVOICE_OPEN_HOLD_UNTIL;
    expect(after.audit).toEqual([expect.objectContaining({ action: 'invoice.issuance_started', diff: { startedAt: now.toISOString(), stripeInvoiceId: invoice.id, ...(finite ? { sendAttempted: true } : {}) } })]);
    expect({ ...after, occupied: before.occupied, audit: before.audit }).toEqual({ ...before,
      order: bound ? { ...before.order, stripeInvoiceId: invoice.id, paymentMethod: 'STRIPE', ...(finite ? { dueAt: due } : {}) } : before.order,
      invoice: finite ? { ...before.invoice, dueAt: due } : before.invoice,
      seats: bound ? before.seats.map(row => ({ ...row, inventoryExpiresAt: expiry })) : before.seats,
    });
    if (!finite) expect(api.sendInvoice).not.toHaveBeenCalled();
    expect(refund).not.toHaveBeenCalled();
  });
  it.each(['before', 'after available', 'after full'] as const)('enabled invoice payment %s preserves settlement and replay', async mode => {
    const f = await fixture(); enableDueHolds(); expect(await f.send()).toHaveProperty('data');
    vi.setSystemTime(new Date(due.getTime() + (mode === 'before' ? -1 : 0)));
    if (mode !== 'before') {
      await expectOccupancy(f, 0);
      expect(await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id })).toBe(0);
    }
    if (mode === 'after full') await createRegistrationWithInventoryClient(f.db, { data: buyerData(f) });
    invoice.status = 'paid';
    expect((await f.deliver('invoice.paid')).status).toBe(200);
    const settled = await f.snapshot();
    for (const seat of settled.seats) expect(seat).toMatchObject({ status: mode === 'after full' ? 'CANCELLED' : 'CONFIRMED', inventoryExpiresAt: null });
    expect(settled.invoice?.status).toBe(mode === 'after full' ? 'VOID' : 'PAID'); expect(settled.order?.paymentStatus).toBe(mode === 'after full' ? 'CANCELLED' : 'PAID');
    expect(settled.audit.filter(row => row.action === 'invoice.paid')).toHaveLength(mode === 'after full' ? 0 : 1);
    const activities = await f.db.domainEvent.findMany({ where: { eventId: f.event.id } });
    for (const type of ['invoice.paid', 'invoice.voided', 'invoice.marked_uncollectible']) expect((await f.deliver(type)).status).toBe(200);
    expect(await f.snapshot()).toEqual(settled); expect(await f.db.domainEvent.findMany({ where: { eventId: f.event.id } })).toEqual(activities); expect(refund).toHaveBeenCalledTimes(mode === 'after full' ? 1 : 0);
    expect(await f.db.pendingRefund.count({ where: { eventId: f.event.id } })).toBe(0);
  });
  it('expired due invoice cannot reserve seats against concurrent buyers', async () => {
    const f = await fixture(); enableDueHolds(); expect(await f.send()).toHaveProperty('data');
    vi.setSystemTime(due); await expectOccupancy(f, 0);
    const results = await Promise.allSettled(Array.from({ length: 4 }, () => createRegistrationWithInventoryClient(f.db, { data: buyerData(f) })));
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(2); expect(results.filter(result => result.status === 'rejected')).toHaveLength(2);
    expect((await f.snapshot()).occupied).toBe(2);
    invoice.status = 'paid'; expect((await f.deliver('invoice.paid')).status).toBe(200);
    expect((await f.snapshot()).occupied).toBe(2);
    expect((await f.snapshot()).seats.every(seat => seat.status === 'CANCELLED')).toBe(true); expect((await f.deliver('invoice.paid')).status).toBe(200); expect(refund).toHaveBeenCalledTimes(1);
  });
  it('payment webhook arriving during enabled issuance sees the durable binding', async () => {
    const f = await fixture(); enableDueHolds();
    let responseStatus: number | undefined, during: Awaited<ReturnType<typeof f.snapshot>> | undefined;
    api.sendInvoice.mockImplementationOnce(async () => {
      responseStatus = (await f.deliver('invoice.paid')).status; during = await f.snapshot(); return invoice;
    });
    expect(await f.send()).toHaveProperty('data');
    expect(responseStatus).toBe(200); expect(during?.order?.stripeInvoiceId).toBe(invoice.id); expect(during?.invoice?.status).toBe('OUTSTANDING');
    invoice.status = 'paid'; expect((await f.deliver('invoice.paid')).status).toBe(200);
    const settled = await f.snapshot(); expect(settled.invoice?.status).toBe('PAID');
    expect((await f.deliver('invoice.paid')).status).toBe(200); expect(await f.snapshot()).toEqual(settled);
  });
  it.each(['before', 'after available', 'after full'] as const)('payment during bound issuance %s uses the late-settlement contract', async mode => {
    const f = await fixture(); enableDueHolds();
    let firstDeliveryStatus: number | undefined;
    api.sendInvoice.mockImplementationOnce(async () => {
      vi.setSystemTime(new Date(due.getTime() + (mode === 'before' ? -1 : 0)));
      if (mode === 'after full') await createRegistrationWithInventoryClient(f.db, { data: buyerData(f) });
      invoice.status = 'paid';
      firstDeliveryStatus = (await f.deliver('invoice.paid')).status;
      return invoice;
    });
    expect(await f.send()).toHaveProperty('data');
    expect(firstDeliveryStatus).toBe(200);
    const settled = await f.snapshot();
    expect(settled.order?.stripeInvoiceId).toBe(invoice.id); expect(settled.invoice?.status).toBe(mode === 'after full' ? 'VOID' : 'PAID');
    expect(settled.seats.every(seat => seat.status === (mode === 'after full' ? 'CANCELLED' : 'CONFIRMED'))).toBe(true); expect((await f.deliver('invoice.paid')).status).toBe(200); expect(await f.snapshot()).toEqual(settled);
    expect(refund).toHaveBeenCalledTimes(mode === 'after full' ? 1 : 0);
  });
  it.each(['metadata missing', 'invoice', 'order', 'event', 'collection', 'amount', 'currency', 'transport'])('unbound paid invoice rejects %s without a binding or settlement', async failure => {
    const f = await fixture(); enableDueHolds(); invoice.status = 'paid'; const delivered = structuredClone(invoice), before = await f.snapshot();
    if (failure === 'metadata missing') invoice.metadata = {};
    const metadataKey = ({ invoice: 'ticketInvoiceId', order: 'ticketOrderId', event: 'eventId' } as Record<string, string>)[failure];
    if (metadataKey) invoice.metadata[metadataKey] = 'other';
    if (failure === 'collection') invoice.collection_method = 'charge_automatically';
    if (failure === 'amount') invoice.amount_paid = 1;
    if (failure === 'currency') invoice.currency = 'eur';
    if (failure === 'transport') retrieve.mockImplementationOnce(() => { throw new Error('Synthetic transport uncertainty'); });
    expect((await f.deliver('invoice.paid', delivered)).status).toBe(failure === 'transport' ? 500 : 200);
    expect(await f.snapshot()).toEqual(before); expect(refund).not.toHaveBeenCalled();
  });
  it.each(['before lookup', 'during retrieval'])('unbound invoice paid locally %s is not rebound by Stripe evidence', async phase => {
    const f = await fixture(); enableDueHolds(); invoice.status = 'paid';
    let paidLocally: Awaited<ReturnType<typeof f.snapshot>>;
    const payLocally = async () => {
      expect(await markInvoicePaid(f.order.invoice!.id, f.event.id)).toHaveProperty('data');
      paidLocally = await f.snapshot();
    };
    if (phase === 'before lookup') await payLocally();
    else api.retrieve.mockImplementationOnce(async () => {
      await payLocally(); return invoice;
    });
    expect((await f.deliver('invoice.paid')).status).toBe(200);
    const reconciled = await f.snapshot();
    expect({ ...reconciled, audit: paidLocally!.audit }).toEqual(paidLocally!); expect(reconciled.audit).toEqual(expect.arrayContaining(paidLocally!.audit));
    expect(reconciled.audit.filter(row => row.action === 'invoice.payment_rejected')).toEqual([expect.objectContaining({ diff: { refundStatus: 'succeeded' } })]);
    expect(refund).toHaveBeenCalledTimes(1);
  });
  it.each(['sequential', 'concurrent', 'uncertain', 'overlap'] as const)('historic local settlement during send-before-bind reconciles captured payment: %s', async mode => {
    const f = await fixture(); enableDueHolds();
    // Recover the historic send-before-bind state; new issuance can no longer create it.
    invoice.status = 'open';
    expect((await f.snapshot()).order?.stripeInvoiceId).toBeNull();
    expect(await markInvoicePaid(f.order.invoice!.id, f.event.id)).toHaveProperty('data');
    const paidLocally = await f.snapshot();
    expect(paidLocally.order).toMatchObject({ paymentStatus: 'PAID', stripeInvoiceId: null }); expect(paidLocally.invoice?.status).toBe('PAID'); expect(paidLocally.occupied).toBe(2);
    expect(paidLocally.seats.every(seat => seat.status === 'CONFIRMED' && seat.stripePaymentId === null)).toBe(true);
    const together = mode === 'concurrent' || mode === 'overlap', refundGate = signal(), requests: unknown[][] = [], createdRefunds = new Set<string>(), insideTransaction: boolean[] = [];
    const providerRefund = async (...args: unknown[]) => {
      const attempt = requests.length;
      requests.push(args); insideTransaction.push(transaction.getStore() === true);
      if (together) { if (requests.length === 2) refundGate.open(); await refundGate.wait; }
      if (mode === 'uncertain' || (mode === 'overlap' && attempt === 0)) throw new Error('Synthetic refund transport uncertainty');
      createdRefunds.add((args[1] as { idempotencyKey: string }).idempotencyKey);
      return { id: 're_fixture', status: 'succeeded' };
    };
    refund.mockImplementationOnce(providerRefund);
    if (together) refund.mockImplementationOnce(providerRefund);
    invoice.status = 'paid';
    const responses = await Promise.all(Array.from({ length: together ? 2 : 1 }, () => f.deliver('invoice.paid')));
    expect(responses.map(response => response.status)).toEqual(together ? [200, 200] : [200]); expect(insideTransaction).toEqual(together ? [false, false] : [false]);
    for (const request of requests) expect(request).toEqual([{ payment_intent: intent.id }, { idempotencyKey: `conference-os-refund-ticket-invoice-${invoice.id}` }]);
    expect(createdRefunds.size).toBe(mode === 'uncertain' ? 0 : 1);
    const first = await f.snapshot();
    expect({ ...first, audit: paidLocally.audit }).toEqual(paidLocally); expect(first.audit).toHaveLength(paidLocally.audit.length + 1); expect(first.audit).toEqual(expect.arrayContaining(paidLocally.audit));
    expect(first.audit.filter(row => row.action === 'invoice.payment_rejected')).toEqual([expect.objectContaining({
      id: `stripe-invoice-rejected:${invoice.id}:${intent.id}`, actorType: 'SYSTEM', actorId: 'stripe', entityType: 'TicketInvoice', entityId: f.order.invoice!.id,
      diff: { refundStatus: mode === 'uncertain' ? 'failed' : 'succeeded' },
    })]);
    const activity = await f.db.domainEvent.findMany({ where: { eventId: f.event.id } });
    expect(activity).toHaveLength(1);
    expect(activity[0].payload).toMatchObject({ reason: 'invoice_local_evidence_changed', refundStatus: mode === 'uncertain' ? 'failed' : 'succeeded' });
    const pending = await f.db.pendingRefund.findMany({ where: { eventId: f.event.id } });
    if (mode === 'uncertain') {
      expect(pending).toEqual([expect.objectContaining({ status: 'FAILED', stripeRefundId: `uncreated:ticket-invoice-${invoice.id}-${intent.id}`,
        lastError: 'Refund creation could not be confirmed. Retry the original payment webhook with the same refund idempotency key; manual reconciliation is required until resolved.' })]);
      refund.mockImplementationOnce(async (...args: unknown[]) => {
        requests.push(args); createdRefunds.add((args[1] as { idempotencyKey: string }).idempotencyKey);
        return { id: 're_fixture', status: 'succeeded' };
      });
      expect((await f.deliver('invoice.paid')).status).toBe(200);
      expect(createdRefunds.size).toBe(1);
    } else expect(pending.every(row => row.status === 'SUCCEEDED')).toBe(true);
    const settled = await f.snapshot(), calls = refund.mock.calls.length;
    expect({ ...settled, audit: paidLocally.audit }).toEqual(paidLocally); expect(settled.audit.filter(row => row.action === 'invoice.payment_rejected')).toEqual([expect.objectContaining({ diff: { refundStatus: 'succeeded' } })]);
    const reconciledActivity = await f.db.domainEvent.findMany({ where: { eventId: f.event.id } });
    expect(reconciledActivity).toHaveLength(1); expect(reconciledActivity[0].payload).toMatchObject({ refundStatus: 'succeeded' });
    for (const type of ['invoice.paid', 'invoice.voided', 'invoice.marked_uncollectible']) expect((await f.deliver(type)).status).toBe(200);
    expect(await f.snapshot()).toEqual(settled); expect(refund).toHaveBeenCalledTimes(calls); expect(await f.db.domainEvent.findMany({ where: { eventId: f.event.id } })).toEqual(reconciledActivity);
    expect(await f.db.pendingRefund.count({ where: { eventId: f.event.id, status: { not: 'SUCCEEDED' } } })).toBe(0);
  });
  it('late invoice settlement and a competing buyer serialize without stealing seats', async () => {
    const f = await fixture(); enableDueHolds(); expect(await f.send()).toHaveProperty('data');
    vi.setSystemTime(due); invoice.status = 'paid';
    const gate = signal(); let arrivals = 0;
    const competing = f.db.$extends({ query: { registration: { count: async ({ args, query }) => {
      const result = await query(args);
      if (args.where?.ticketTypeId === f.event.ticketTypes[0].id && arrivals < 2) {
        arrivals++; if (arrivals === 2) gate.open(); await gate.wait;
      }
      return result;
    } } } }) as unknown as PrismaClient;
    seam.db = competing;
    const results = await Promise.allSettled([
      f.deliver('invoice.paid'),
      createRegistrationWithInventoryClient(competing, { data: buyerData(f) }),
    ]);
    expect(arrivals).toBe(2); expect(results[0]).toMatchObject({ status: 'fulfilled', value: { status: 200 } });
    const state = await f.snapshot();
    if (results[1].status === 'fulfilled') {
      expect(state.occupied).toBe(1); expect(state.seats.every(seat => seat.status === 'CANCELLED')).toBe(true);
      expect(refund).toHaveBeenCalledTimes(1);
    } else {
      expect(state.occupied).toBe(2); expect(state.seats.every(seat => seat.status === 'CONFIRMED')).toBe(true);
      expect(refund).not.toHaveBeenCalled();
    }
    expect((await f.deliver('invoice.paid')).status).toBe(200); expect(await f.snapshot()).toEqual(state);
  });
  it('enabled mode preserves sentinel and legacy holds while ordinary unpaid seats expire', async () => {
    const sent = await fixture(); expect(await sent.send()).toHaveProperty('data');
    const legacy = await fixture(); await legacy.db.ticketOrder.update({ where: { id: legacy.order.id }, data: { stripeInvoiceId: invoice.id } });
    const local = await fixture(); enableDueHolds();
    vi.setSystemTime(new Date(now.getTime() + 35 * 86400_000));
    await expectOccupancy(sent, 2); await expectOccupancy(legacy, 2); await expectOccupancy(local, 0);
    expect(await cleanupExpiredPendingRegistrationsWithClient(sent.db, { eventId: sent.event.id })).toBe(0); expect(await cleanupExpiredPendingRegistrationsWithClient(legacy.db, { eventId: legacy.event.id })).toBe(0);
    expect(await cleanupExpiredPendingRegistrationsWithClient(local.db, { eventId: local.event.id })).toBe(2);
  });
  type FailureSnapshot = {
    state: Awaited<ReturnType<Awaited<ReturnType<typeof fixture>>['snapshot']>>;
    providerCalls: {
      customer: unknown[][];
      invoice: unknown[][];
      retrieve: unknown[][];
      item: unknown[][];
      finalize: unknown[][];
      send: unknown[][];
    };
    providerInvoice: typeof invoice;
    idempotencyKeys: string[];
    insideTransaction: boolean;
  };

  async function captureFailureSnapshot(f: Awaited<ReturnType<typeof fixture>>): Promise<FailureSnapshot> {
    const invoices = seam.stripe.invoices as Record<string, ProviderMock>;
    return {
      state: await f.snapshot(),
      providerCalls: {
        customer: structuredClone((seam.stripe.customers as { create: ProviderMock }).create.mock.calls),
        invoice: structuredClone(create.mock.calls),
        retrieve: structuredClone(retrieve.mock.calls),
        item: structuredClone((seam.stripe.invoiceItems as { create: ProviderMock }).create.mock.calls),
        finalize: structuredClone(invoices.finalizeInvoice.mock.calls),
        send: structuredClone(invoices.sendInvoice.mock.calls),
      },
      providerInvoice: structuredClone(invoice),
      idempotencyKeys: [...keys],
      insideTransaction: transaction.getStore() === true,
    };
  }

  function expectBoundedUnboundSnapshot(
    captured: FailureSnapshot,
    before: FailureSnapshot['state'],
  ) {
    expect(captured.state).toEqual(before);
    expect(captured.state.order?.stripeInvoiceId).toBeNull();
    expect(captured.state.seats).toHaveLength(2);
    for (const seat of captured.state.seats) {
      expect(seat).toMatchObject({
        status: 'PENDING',
        inventoryExpiresAt: new Date(now.getTime() + 3600_000),
      });
    }
    expect(captured.insideTransaction).toBe(false);
  }

  function expectBoundExtendedSnapshot(captured: FailureSnapshot) {
    expect(captured.state.order?.stripeInvoiceId).toBe(invoice.id);
    expect(captured.state.seats).toHaveLength(2);
    for (const seat of captured.state.seats) {
      expect(seat).toMatchObject({
        status: 'PENDING',
        inventoryExpiresAt: STRIPE_INVOICE_OPEN_HOLD_UNTIL,
      });
    }
    expect(captured.insideTransaction).toBe(false);
  }

  async function legacyGroupFixture() {
    const f = await fixture();
    const group = await f.db.groupOrder.create({ data: {
      requestKey: randomUUID(), eventId: f.event.id, ticketTypeId: f.event.ticketTypes[0].id, ticketOrderId: f.order.id,
      purchaserFirstName: 'Test', purchaserLastName: 'Buyer', purchaserEmail: 'test@example.com', quantity: 2,
      unitPriceCents: 1000, amountCents: 2000, paymentMethod: 'INVOICE', claimExpiresAt: now,
      stripeCheckoutSessionId: `cs_${randomUUID()}`, stripePaymentId: 'pi_legacy_group',
      seats: { create: f.order.registrations.map(row => ({ registrationId: row.id })) },
    } });
    expect(await f.send()).toHaveProperty('data');
    const session = { id: group.stripeCheckoutSessionId!, payment_status: 'paid', payment_intent: 'pi_legacy_group', amount_total: 2000,
      currency: 'usd', metadata: { groupOrderId: group.id, eventId: f.event.id } };
    const snapshot = async () => ({ ...await f.snapshot(), group: await f.db.groupOrder.findUnique({ where: { id: group.id }, include: { seats: { orderBy: { id: 'asc' } } } }) });
    return { ...f, group, session, snapshot };
  }
  it.each(['pending', 'settled'] as const)('invoice-owned legacy group capture reconciles once with %s ownership unchanged', async status => {
    const f = await legacyGroupFixture();
    if (status === 'settled') { invoice.status = 'paid'; expect((await f.deliver('invoice.paid')).status).toBe(200); }
    const before = await f.snapshot();
    refund.mockImplementationOnce(async () => network(async () => {
      expect(await f.snapshot()).toEqual(before);
      return { id: 're_fixture', status: 'succeeded' };
    }));
    expect((await f.deliver('checkout.session.completed', f.session)).status).toBe(200);
    expect(refund).toHaveBeenCalledExactlyOnceWith({ payment_intent: f.session.payment_intent },
      { idempotencyKey: `conference-os-refund-group-order-${f.group.id}-pi_legacy_group` });
    expect(await f.snapshot()).toEqual(before);
    const activity = await f.db.domainEvent.findMany({ where: { eventId: f.event.id } });
    expect(activity).toHaveLength(1);
    expect(activity[0].payload).toMatchObject({ reason: 'invoice_owned', refundStatus: 'succeeded',
      groupOrderId: f.group.id, stripePaymentId: f.session.payment_intent, sessionId: f.session.id,
      idempotencyKey: `registration.captured_payment_rejected:group:${f.group.id}:pi_legacy_group` });
    expect((await f.deliver('checkout.session.completed', f.session)).status).toBe(200);
    expect(refund).toHaveBeenCalledTimes(1); expect(await f.snapshot()).toEqual(before);
    expect(await f.db.domainEvent.findMany({ where: { eventId: f.event.id } })).toEqual(activity);
    expect(await f.db.pendingRefund.count({ where: { eventId: f.event.id } })).toBe(0);
  });
  it('invoice-owned group acknowledges only after durable refund evidence is written', async () => {
    const f = await legacyGroupFixture(), before = await f.snapshot();
    const failure = vi.spyOn(activityWriter, 'reconcileActivityRow').mockRejectedValueOnce(new Error('Synthetic persistence unavailable'));
    try {
      expect((await f.deliver('checkout.session.completed', f.session)).status).toBe(500);
      expect(refund).toHaveBeenCalledTimes(1);
      expect(await f.db.domainEvent.count({ where: { eventId: f.event.id } })).toBe(0);
      expect(await f.snapshot()).toEqual(before);
      expect((await f.deliver('checkout.session.completed', f.session)).status).toBe(200);
      expect(refund.mock.calls[1]).toEqual(refund.mock.calls[0]);
      const activity = await f.db.domainEvent.findMany({ where: { eventId: f.event.id } });
      expect(activity).toHaveLength(1); expect(activity[0].payload).toMatchObject({ refundStatus: 'succeeded' });
      expect((await f.deliver('checkout.session.completed', f.session)).status).toBe(200);
      expect(refund).toHaveBeenCalledTimes(2); expect(await f.snapshot()).toEqual(before);
    } finally { failure.mockRestore(); }
  });
  it.each(['missing session', 'wrong session', 'missing payment', 'wrong payment', 'wrong event', 'wrong group', 'amount', 'currency'])('invoice-owned legacy group rejects %s without mutation or refund', async kind => {
    const f = await legacyGroupFixture();
    if (kind.endsWith('session')) await f.db.groupOrder.update({ where: { id: f.group.id }, data: { stripeCheckoutSessionId: kind.startsWith('missing') ? null : 'cs_other' } });
    if (kind.endsWith('payment')) await f.db.groupOrder.update({ where: { id: f.group.id }, data: { stripePaymentId: kind.startsWith('missing') ? null : 'pi_other' } });
    if (kind === 'wrong event') f.session.metadata.eventId = (await fixture()).event.id;
    if (kind === 'wrong group') f.session.metadata.groupOrderId = (await legacyGroupFixture()).group.id;
    if (kind === 'amount') f.session.amount_total++;
    if (kind === 'currency') f.session.currency = 'eur';
    const before = await f.snapshot();
    expect((await f.deliver('checkout.session.completed', f.session)).status).toBe(500);
    expect(await f.snapshot()).toEqual(before); expect(refund).not.toHaveBeenCalled();
    expect(await f.db.domainEvent.count({ where: { eventId: f.event.id } })).toBe(0);
    expect(await f.db.pendingRefund.count({ where: { eventId: f.event.id } })).toBe(0);
  });
  it.each([2000, 2001, 1])('invoice allocation of %i cents supports bounded selected-seat refunds and replay', async total => {
    const f = await fixture();
    await f.db.ticketOrder.update({ where: { id: f.order.id }, data: { amountCents: total } });
    await f.db.ticketInvoice.update({ where: { id: f.order.invoice!.id }, data: { amountCents: total } });
    invoice.amount_paid = total; invoice.amount_due = total; invoice.payments.data[0].amount_paid = total;
    intent.id = `pi_${f.order.id}`; invoice.payments.data[0].payment.payment_intent = intent.id;
    intent.amount = total; intent.amount_received = total;
    await f.send(); invoice.status = 'paid';
    expect((await f.deliver('invoice.paid')).status).toBe(200);
    const paid = await f.snapshot(), amounts = [Math.ceil(total / 2), Math.floor(total / 2)];
    expect(paid.seats.map(row => row.paidAmountCents)).toEqual(amounts);
    expect(paid.seats.reduce((sum, row) => sum + row.paidAmountCents!, 0)).toBe(total);
    for (const seat of paid.seats) expect(seat).toMatchObject({ stripePaymentId: intent.id, status: 'CONFIRMED' });
    expect((await f.deliver('invoice.paid')).status).toBe(200); expect(await f.snapshot()).toEqual(paid);
    const input = { eventId: f.event.id, registrationIds: [paid.seats[0].id], reason: 'Selected invoice seats' };
    expect(await bulkRefundRegistrations(input)).toMatchObject({ data: { results: [{ ok: true, amountCents: amounts[0] }] } });
    expect(refund).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ payment_intent: intent.id, amount: amounts[0] }),
      { idempotencyKey: `conference-os-refund-${paid.seats[0].id}` });
    expect(await f.db.registration.findUnique({ where: { id: paid.seats[1].id } })).toMatchObject({ status: 'CONFIRMED', paidAmountCents: amounts[1] });
    const both = { ...input, registrationIds: paid.seats.map(row => row.id) };
    const result = await bulkRefundRegistrations(both);
    expect(result).toMatchObject({ data: { results: [{ ok: false }, amounts[1] ? { ok: true, amountCents: amounts[1] } : { ok: false, error: 'No paid amount to refund on this registration' }] } });
    const calls = refund.mock.calls as unknown as [{ amount: number }, { idempotencyKey: string }][];
    expect(calls.map(([params]) => params.amount)).toEqual(amounts.filter(amount => amount > 0));
    expect(calls.reduce((sum, [params]) => sum + params.amount, 0)).toBe(total);
    const after = await f.snapshot();
    await bulkRefundRegistrations(both); expect((await f.deliver('invoice.paid')).status).toBe(200);
    expect(refund).toHaveBeenCalledTimes(amounts.filter(amount => amount > 0).length); expect(await f.snapshot()).toEqual(after);
    expect(after.seats.map(row => row.paidAmountCents)).toEqual(amounts);
  });

  it('bulk refund of both invoice seats sends their exact uneven allocations once', async () => {
    const f = await fixture();
    await f.db.ticketOrder.update({ where: { id: f.order.id }, data: { amountCents: 2001 } });
    await f.db.ticketInvoice.update({ where: { id: f.order.invoice!.id }, data: { amountCents: 2001 } });
    invoice.amount_paid = 2001; invoice.amount_due = 2001; invoice.payments.data[0].amount_paid = 2001;
    intent.amount = 2001; intent.amount_received = 2001;
    await f.send(); invoice.status = 'paid'; expect((await f.deliver('invoice.paid')).status).toBe(200);
    const paid = await f.snapshot();
    const input = { eventId: f.event.id, registrationIds: paid.seats.map(row => row.id), reason: 'Both invoice seats' };
    expect(await bulkRefundRegistrations(input)).toMatchObject({ data: { results: [{ ok: true, amountCents: 1001 }, { ok: true, amountCents: 1000 }] } });
    expect(refund).toHaveBeenNthCalledWith(1, expect.objectContaining({ payment_intent: intent.id, amount: 1001 }), { idempotencyKey: `conference-os-refund-${paid.seats[0].id}` });
    expect(refund).toHaveBeenNthCalledWith(2, expect.objectContaining({ payment_intent: intent.id, amount: 1000 }), { idempotencyKey: `conference-os-refund-${paid.seats[1].id}` });
    const after = await f.snapshot(); await bulkRefundRegistrations(input);
    expect((await f.deliver('invoice.paid')).status).toBe(200); expect(await f.snapshot()).toEqual(after); expect(refund).toHaveBeenCalledTimes(2);
  });

  it.each(['delivered metadata', 'empty metadata', 'retrieved metadata', 'order metadata', 'event metadata', 'unbound', 'retrieved id', 'different payment', 'invoice amount', 'currency', 'amount due', 'partial', 'multiple', 'credit', 'out of band', 'intent amount', 'intent currency', 'unsuccessful', 'uncaptured', 'incomplete list', 'pending payment', 'missing amount', 'missing currency', 'missing status', 'open'])(
    'provider evidence fails closed: %s', async kind => {
      const f = await fixture(); await f.send(); invoice.status = 'paid';
      const delivered = structuredClone(invoice);
      if (kind === 'delivered metadata') delivered.metadata.ticketInvoiceId = 'unrelated';
      if (kind === 'empty metadata') invoice.metadata.ticketInvoiceId = '';
      if (kind === 'retrieved metadata') invoice.metadata.ticketInvoiceId = 'unrelated';
      if (kind === 'order metadata') invoice.metadata.ticketOrderId = 'unrelated';
      if (kind === 'event metadata') invoice.metadata.eventId = 'unrelated';
      if (kind === 'unbound') await f.db.ticketOrder.update({ where: { id: f.order.id }, data: { stripeInvoiceId: null } });
      if (kind === 'retrieved id') invoice.id = 'in_unrelated';
      if (kind === 'different payment') { await f.deliver('invoice.paid'); intent.id = 'pi_other'; invoice.payments!.data[0].payment.payment_intent = intent.id; }
      if (kind === 'invoice amount') invoice.amount_paid = 1000;
      if (kind === 'currency') invoice.currency = 'eur';
      if (kind === 'amount due') invoice.amount_due = 3000;
      if (kind === 'partial') invoice.payments!.data[0].amount_paid = 1000;
      if (kind === 'multiple') invoice.payments!.data.push(structuredClone(invoice.payments!.data[0]));
      if (kind === 'credit') invoice.payments!.data = [];
      if (kind === 'out of band') invoice.payments!.data[0].payment = { type: 'payment_record' };
      if (kind === 'intent amount') intent.amount = 1000;
      if (kind === 'intent currency') intent.currency = 'eur';
      if (kind === 'unsuccessful') intent.status = 'processing';
      if (kind === 'uncaptured') intent.amount_received = 0;
      if (kind === 'incomplete list') invoice.payments!.has_more = true;
      if (kind === 'pending payment') invoice.payments!.data[0].status = 'open';
      if (kind === 'missing amount') Reflect.deleteProperty(intent, 'amount');
      if (kind === 'missing currency') Reflect.deleteProperty(invoice, 'currency');
      if (kind === 'missing status') Reflect.deleteProperty(intent, 'status');
      if (kind === 'open') invoice.status = 'open';
      const before = await f.snapshot(); seam.audit.mockClear();
      expect((await f.deliver('invoice.paid', delivered)).status).toBe(['incomplete list', 'missing currency'].includes(kind) ? 500 : 200);
      if (['partial', 'multiple', 'credit', 'out of band', 'intent amount', 'intent currency', 'unsuccessful', 'uncaptured', 'pending payment', 'missing amount', 'missing status'].includes(kind)) {
        const outcomes = await f.db.auditLog.findMany({ where: { entityType: 'StripeInvoice', entityId: invoice.id } });
        expect(outcomes).toEqual([expect.objectContaining({ action: 'invoice.payment_reconciliation', diff: { reason: 'local_evidence_ambiguous', disposition: 'manual_review' } })]);
        expect((await f.deliver('invoice.paid', delivered)).status).toBe(200);
        expect(await f.db.auditLog.findMany({ where: { entityType: 'StripeInvoice', entityId: invoice.id } })).toEqual(outcomes);
      }
      const after = await f.snapshot();
      if (kind === 'different payment') {
        expect({ ...after, audit: before.audit }).toEqual(before);
        expect(after.audit).toHaveLength(before.audit.length + 1);
        expect(after.audit).toEqual(expect.arrayContaining([expect.objectContaining({ action: 'invoice.payment_rejected', diff: { refundStatus: 'succeeded' } })]));
        expect(refund).toHaveBeenCalledTimes(1);
      } else { expect(after).toEqual(before); expect(refund).not.toHaveBeenCalled(); }
      expect(seam.audit).toHaveBeenCalledWith('Ticket invoice evidence rejected', { reason: expect.any(String) });
      expect(JSON.stringify(seam.audit.mock.calls)).not.toContain(f.order.id);
    });
  it.each(['paid', 'open', 'draft'] as const)('stale terminal delivery uses current %s state', async status => {
    const f = await fixture(); await f.send(); const before = await f.snapshot();
    const delivered = { ...invoice, status: 'uncollectible' as const }; invoice.status = status;
    expect((await f.deliver('invoice.marked_uncollectible', delivered)).status).toBe(200);
    const after = await f.snapshot();
    if (status === 'paid') { expect(after.invoice?.status).toBe('PAID'); for (const seat of after.seats) expect(seat.status).toBe('CONFIRMED'); }
    else expect(after).toEqual(before);
    expect((await f.deliver('invoice.marked_uncollectible', delivered)).status).toBe(200); expect(await f.snapshot()).toEqual(after);
  });
  it('a paid local order is monotonic even if current provider state is terminal', async () => {
    const f = await fixture(); await f.send(); invoice.status = 'paid'; await f.deliver('invoice.paid'); const before = await f.snapshot();
    invoice.status = 'void'; expect((await f.deliver('invoice.voided')).status).toBe(200); expect(await f.snapshot()).toEqual(before);
  });
  it('metadata cannot redirect a bound payment into another local order', async () => {
    const other = await fixture(), f = await fixture(); await f.send(); invoice.status = 'paid';
    invoice.metadata.ticketInvoiceId = other.order.invoice!.id; invoice.metadata.ticketOrderId = other.order.id;
    const before = await f.snapshot(), otherBefore = await other.snapshot();
    expect((await f.deliver('invoice.paid')).status).toBe(200);
    expect(await f.snapshot()).toEqual(before); expect(await other.snapshot()).toEqual(otherBefore);
  });
  it('exact bound payment without metadata settles and replays', async () => {
    const f = await fixture(); await f.send(); invoice.status = 'paid'; invoice.metadata = {};
    expect((await f.deliver('invoice.paid')).status).toBe(200); const after = await f.snapshot();
    expect(after.invoice?.status).toBe('PAID'); expect(after.audit).toHaveLength(1);
    expect((await f.deliver('invoice.paid')).status).toBe(200); expect(await f.snapshot()).toEqual(after);
  });
  it('settlement rechecks local amount after provider retrieval', async () => {
    const f = await fixture(); await f.send(); invoice.status = 'paid';
    (seam.stripe.paymentIntents as { retrieve: ProviderMock }).retrieve.mockImplementationOnce(async () => {
      await f.db.ticketInvoice.update({ where: { id: f.order.invoice!.id }, data: { amountCents: 3000 } }); return intent;
    });
    expect((await f.deliver('invoice.paid')).status).toBe(200); const after = await f.snapshot();
    expect(after.invoice?.status).toBe('OUTSTANDING');
    expect(await f.db.auditLog.findMany({ where: { entityType: 'StripeInvoice', entityId: invoice.id } })).toEqual([expect.objectContaining({ id: `stripe-invoice-reconciliation:${invoice.id}:${intent.id}`, action: 'invoice.payment_reconciliation', diff: { reason: 'local_evidence_ambiguous', disposition: 'manual_review' } })]);
    expect(refund).not.toHaveBeenCalled();
    for (const seat of after.seats) expect(seat.status).toBe('PENDING');
    expect((await f.deliver('invoice.paid')).status).toBe(200); expect(await f.snapshot()).toEqual(after); expect(refund).not.toHaveBeenCalled();
  });
  it.each(['settle', 'cancel', 'expire'] as const)('an unbound Stripe method order can %s locally', async mode => {
    const f = await fixture(); await f.db.ticketOrder.update({ where: { id: f.order.id }, data: { paymentMethod: 'STRIPE' } });
    if (mode === 'settle') { expect(await markInvoicePaid(f.order.invoice!.id, f.event.id)).toHaveProperty('data'); expect((await f.snapshot()).invoice?.status).toBe('PAID'); }
    if (mode === 'cancel') { expect(await cancelRegistration(f.order.registrations[0].id)).toHaveProperty('data'); expect((await f.snapshot()).seats.find(r => r.id === f.order.registrations[0].id)?.status).toBe('CANCELLED'); }
    if (mode === 'expire') { vi.setSystemTime(new Date(now.getTime() + 3600_001)); expect(await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id })).toBe(2); expect((await f.snapshot()).occupied).toBe(0); }
    for (const group of Object.values(seam.stripe)) for (const call of Object.values(group as object)) if (vi.isMockFunction(call)) expect(call).not.toHaveBeenCalled();
  });
  it.each(['expired', 'cancelled'] as const)('local invoice reacquires %s discount uses sequentially and rolls back on the limit', async kind => {
    const f = await fixture();
    await f.db.event.update({ where: { id: f.event.id }, data: { totalCapacity: 3 } });
    await f.db.ticketType.update({ where: { id: f.event.ticketTypes[0].id }, data: { quantity: 3 } });
    const discount = await f.db.discountCode.create({ data: { eventId: f.event.id, code: randomUUID(), discountPercent: 10, maxUses: 2 } });
    await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: {
      discountCodeId: discount.id, status: kind === 'cancelled' ? 'CANCELLED' : 'PENDING', inventoryExpiresAt: now,
    } });
    const external = await f.db.registration.create({ data: {
      eventId: f.event.id, ticketTypeId: f.event.ticketTypes[0].id, discountCodeId: discount.id,
      firstName: 'External', lastName: 'Buyer', email: 'test@example.com', status: 'CONFIRMED',
    } });
    const before = await f.snapshot();
    const result = await markInvoicePaid(f.order.invoice!.id, f.event.id);
    expect(await f.db.registration.count({ where: { discountCodeId: discount.id, ...occupyingInventoryWhere({}, now) } })).toBe(1);
    expect(result).toEqual({ error: 'This discount code has reached its usage limit' });
    expect(await f.snapshot()).toEqual(before);
    expect(await f.db.registration.findUnique({ where: { id: external.id } })).toEqual(external);
    for (const group of Object.values(seam.stripe)) for (const call of Object.values(group as object)) if (vi.isMockFunction(call)) expect(call).not.toHaveBeenCalled();
  });
  it('payment on day 35 confirms held seats and stores PaymentIntent; paid replay is a no-op', async () => {
    const f = await fixture(); expect(await f.send()).toHaveProperty('data');
    vi.setSystemTime(new Date(now.getTime() + 35 * 86400_000));
    expect(await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id })).toBe(0);
    expect((await f.snapshot()).occupied).toBe(2);
    invoice.status = 'paid'; expect((await f.deliver('invoice.paid')).status).toBe(200);
    const state = await f.snapshot();
    expect(state.order).toMatchObject({ paymentStatus: 'PAID' }); expect(state.invoice).toMatchObject({ status: 'PAID' });
    expect(state.seats).toHaveLength(2); for (const seat of state.seats) expect(seat).toMatchObject({ status: 'CONFIRMED', stripePaymentId: 'pi_fixture', inventoryExpiresAt: null });
    expect(state.occupied).toBe(2); expect(state.audit).toHaveLength(1);
    expect((await f.deliver('invoice.paid')).status).toBe(200); expect(await f.snapshot()).toEqual(state); expect(refund).not.toHaveBeenCalled();
  });
  it.each(['invoice.voided', 'invoice.marked_uncollectible'])('%s preserves holds unless freshly void', async type => {
    const f = await fixture(); await f.send(); const before = await f.snapshot(); invoice.status = type === 'invoice.voided' ? 'void' : 'uncollectible';
    expect((await f.deliver(type)).status).toBe(200); const state = await f.snapshot();
    if (type === 'invoice.marked_uncollectible') { expect(state).toEqual(before); expect(state.occupied).toBe(2); } else {
    expect(state.order).toMatchObject({ paymentStatus: 'CANCELLED' }); expect(state.invoice).toMatchObject({ status: 'VOID' });
    for (const seat of state.seats) expect(seat).toMatchObject({ status: 'CANCELLED', inventoryExpiresAt: null, stripePaymentId: null });
    expect(state.occupied).toBe(0); expect(state.audit).toHaveLength(1); }
    expect((await f.deliver(type)).status).toBe(200); expect(await f.snapshot()).toEqual(state); expect(voidInvoice).not.toHaveBeenCalled();
  });
  it.each(['amount', 'currency'])('wrong draft %s is never finalized or deleted', async kind => {
    const f = await fixture(), before = await f.snapshot(); invoice.lines.data = [{ amount: 2000 }]; invoice.amount_due = kind === 'amount' ? 4000 : 2000; if (kind === 'currency') invoice.currency = 'eur';
    expect(await f.send()).toEqual({ error: 'Failed to create Stripe invoice' }); expect(invoice.status).toBe('draft');
    expect((seam.stripe.invoices as Record<string, unknown>).finalizeInvoice).not.toHaveBeenCalled(); expect(del).not.toHaveBeenCalled(); expect((await f.snapshot()).occupied).toBe(2);
    expect(await f.snapshot()).toEqual(before); expect((seam.stripe.invoices as Record<string, unknown>).sendInvoice).not.toHaveBeenCalled(); expect(voidInvoice).not.toHaveBeenCalled();
  });
  it.each(['finalize amount', 'finalize currency', 'open amount', 'open currency'])('mismatched %s is left open and unsent', async kind => {
    const f = await fixture(), api = seam.stripe.invoices as Record<string, ProviderMock>;
    const mismatch = () => { if (kind.endsWith('amount')) invoice.amount_due = 4000; else invoice.currency = 'eur'; };
    if (kind.startsWith('open')) {
      api.sendInvoice.mockRejectedValueOnce(new Error('Synthetic unavailable'));
      expect(await f.send()).toEqual({ error: 'Failed to create Stripe invoice' }); mismatch(); api.sendInvoice.mockClear();
    } else api.finalizeInvoice.mockImplementationOnce(async () => { invoice.status = 'open'; mismatch(); return invoice; });
    expect(await f.send()).toEqual({ error: 'Failed to create Stripe invoice' });
    expect(invoice.status).toBe('open'); expect(api.sendInvoice).not.toHaveBeenCalled(); expect(del).not.toHaveBeenCalled(); expect(voidInvoice).not.toHaveBeenCalled();
    const state = await f.snapshot(); expect(state.order?.stripeInvoiceId).toBe(invoice.id); expect(state.occupied).toBe(2);
    for (const seat of state.seats) expect(seat.status).toBe('PENDING');
  });
  it.each(['deleted', 'missing', 'wrong id', 'other error'])('deleted draft cancellation retry: %s', async kind => {
    const f = await fixture(); await f.send(); invoice.status = 'draft'; const before = await f.snapshot();
    if (kind === 'deleted' || kind === 'wrong id') retrieve.mockReturnValueOnce({ id: kind === 'deleted' ? invoice.id : 'in_other', deleted: true } as unknown as typeof invoice);
    else retrieve.mockImplementationOnce(() => { throw Object.assign(new Error('Synthetic unavailable'), { code: kind === 'missing' ? 'resource_missing' : 'api_error' }); });
    const result = await cancelRegistration(f.order.registrations[0].id);
    if (kind === 'deleted' || kind === 'missing') { expect(result).toHaveProperty('data'); expect((await f.snapshot()).occupied).toBe(0); expect((await f.snapshot()).invoice?.status).toBe('VOID'); }
    else { expect(result).toHaveProperty('error'); expect(await f.snapshot()).toEqual(before); } expect(del).not.toHaveBeenCalled();
  });
  it.each([{}, { id: '' }, { id: 12 }, { id: 'in_fixture', metadata: { eventId: 12 } }, { id: 'in_fixture', metadata: null }])('rejects malformed delivered invoice %j before lookup', async delivered => {
    const f = await fixture(); await f.send(); const before = await f.snapshot(); retrieve.mockClear();
    expect((await f.deliver('invoice.paid', delivered)).status).toBe(422); expect(retrieve).not.toHaveBeenCalled(); expect(await f.snapshot()).toEqual(before);
  });
  it.each([undefined, {}])('accepts validated invoice identity with metadata %j', async metadata => {
    const f = await fixture(); await f.send(); invoice.status = 'paid';
    expect((await f.deliver('invoice.paid', { id: invoice.id, metadata })).status).toBe(200); expect((await f.snapshot()).invoice?.status).toBe('PAID');
  });
  it.each(['invoice.paid', 'invoice.voided', 'invoice.marked_uncollectible'])('round 9 unrelated %s ignores incomplete payment evidence', async type => {
    const f = await fixture(); invoice.metadata = {}; invoice.payments.has_more = true; invoice.status = type === 'invoice.paid' ? 'paid' : type === 'invoice.voided' ? 'void' : 'uncollectible'; const before = await f.snapshot(); expect((await f.deliver(type)).status).toBe(200); expect(await f.snapshot()).toEqual(before);
    expect(await f.db.auditLog.count({ where: { entityId: invoice.id } })).toBe(0); expect(retrieve).not.toHaveBeenCalled(); expect(refund).not.toHaveBeenCalled();
  });
  it('successful refund replay repairs the invoice rejection audit', async () => {
    const f = await fixture(); await f.send(); await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { status: 'CANCELLED' } }); invoice.status = 'paid';
    refund.mockImplementationOnce(() => { throw new Error('Synthetic unavailable'); }); await f.deliver('invoice.paid');
    expect((await f.snapshot()).audit).toContainEqual(expect.objectContaining({ action: 'invoice.payment_rejected', diff: { refundStatus: 'failed' } }));
    await f.deliver('invoice.paid'); const state = await f.snapshot(); expect(state.audit).toContainEqual(expect.objectContaining({ action: 'invoice.payment_rejected', diff: { refundStatus: 'succeeded' } }));
    await f.deliver('invoice.paid'); expect(await f.snapshot()).toEqual(state);
  });
  it('two concurrent sends produce one invoice and never void', async () => {
    const f = await fixture(); const results = await Promise.all([f.send(), f.send()]); expect(results.every(r => 'data' in r), JSON.stringify(results)).toBe(true);
    expect([...keys]).toEqual([`conference-os-invoice-${f.order.invoice!.id}`]); expect(voidInvoice).not.toHaveBeenCalled();
    vi.setSystemTime(new Date(now.getTime() + 35 * 86400_000)); const state = await f.snapshot();
    expect(state.order).toMatchObject({ stripeInvoiceId: invoice.id, paymentStatus: 'PENDING' }); expect(state.invoice).toMatchObject({ status: 'OUTSTANDING' });
    expect(state.occupied).toBe(2); expect(state.audit).toEqual([]); for (const seat of state.seats) expect(seat.status).toBe('PENDING');
  });
  it('a losing sender leaves the shared bound draft available for finalization and sending', async () => {
    const f = await fixture(), itemReached = signal(), bindLoser = signal(), bound = signal(), finalize = signal();
    (seam.stripe.invoiceItems as { create: ProviderMock }).create.mockImplementationOnce(async () => {
      network(() => undefined); itemReached.open(); await bindLoser.wait; return {};
    });
    api.finalizeInvoice.mockImplementationOnce(async () => {
      network(() => undefined); bound.open(); await finalize.wait;
      return network(() => { invoice.status = 'open'; return invoice; });
    });
    const senderB = f.send(); let senderA: ReturnType<typeof f.send> | undefined;
    try {
      await Promise.race([itemReached.wait, senderB.then(() => { throw new Error('Sender B missed item barrier'); })]);
      senderA = f.send();
      await Promise.race([bound.wait, senderA.then(() => { throw new Error('Sender A missed finalize barrier'); })]);
      // Both item requests use the same amount; B loses the later local amount recheck.
      await f.db.ticketInvoice.update({ where: { id: f.order.invoice!.id }, data: { amountCents: 3000 } });
      const before = await f.snapshot(); expect(before.order?.stripeInvoiceId).toBe(invoice.id);
      expect(invoice.status).toBe('draft'); bindLoser.open();
      expect(await senderB).toEqual({ error: 'Failed to create Stripe invoice' });
      expect(del).not.toHaveBeenCalled(); expect(voidInvoice).not.toHaveBeenCalled();
      expect(await f.snapshot()).toEqual(before); expect(api.sendInvoice).not.toHaveBeenCalled();
      finalize.open(); expect(await senderA).toHaveProperty('data.stripeInvoiceId', invoice.id);
      expect(api.finalizeInvoice).toHaveBeenCalledExactlyOnceWith(invoice.id, {}, { idempotencyKey: `conference-os-invoice-finalize-${f.order.invoice!.id}` });
      expect(api.sendInvoice).toHaveBeenCalledExactlyOnceWith(invoice.id, {}, { idempotencyKey: `conference-os-invoice-send-${f.order.invoice!.id}` });
      expect(invoice.status).toBe('open'); expect([...keys]).toEqual([`conference-os-invoice-${f.order.invoice!.id}`]);
    } finally { bindLoser.open(); finalize.open(); await Promise.all([senderA, senderB]); }
  });
  it('send after lapse refuses without any Stripe call', async () => {
    const f = await fixture(); vi.setSystemTime(new Date(now.getTime() + 3600_001)); const before = await f.snapshot();
    expect(await f.send()).toEqual({ error: 'The invoice seat hold has expired. Create a new order before sending a Stripe invoice.' });
    expect(await f.snapshot()).toEqual(before);
    for (const group of Object.values(seam.stripe)) for (const call of Object.values(group as object)) if (vi.isMockFunction(call)) expect(call).not.toHaveBeenCalled();
  });
  it('organizer cancellation refuses a paid Stripe invoice and preserves every local row', async () => {
    const f = await fixture(); await f.send(); invoice.status = 'paid'; const before = await f.snapshot();
    expect(await cancelRegistration(f.order.registrations[0].id)).toEqual({ error: 'This Stripe invoice is paid. Refund the payment instead of cancelling.' });
    expect(await f.snapshot()).toEqual(before); expect(voidInvoice).not.toHaveBeenCalled();
  });
  it.each(['customer', 'invoice', 'item', 'timeout'] as const)('pre-binding %s failure preserves bounded local settlement', async stage => {
    const f = await fixture(), before = await f.snapshot();
    const api = seam.stripe as unknown as { customers: { create: typeof create }; invoiceItems: { create: typeof create } };
    const failing = stage === 'customer' ? api.customers.create : stage === 'item' ? api.invoiceItems.create : create;
    const providerCreate = create.getMockImplementation()!;
    let captured: FailureSnapshot | undefined;
    failing.mockImplementationOnce(async (data, options) => {
      if (stage === 'timeout') await providerCreate(data, options);
      captured = await captureFailureSnapshot(f);
      throw new Error('Synthetic unavailable');
    });
    expect(await f.send()).toEqual({ error: 'Failed to create Stripe invoice' }); expect(await f.snapshot()).toEqual(before);
    expect(captured).toBeDefined();
    expectBoundedUnboundSnapshot(captured!, before);
    expect(captured!.providerCalls.customer).toEqual([[{
      email: f.order.billingEmail, name: f.order.billingCompany, address: { line1: f.order.billingAddress },
      metadata: { ticketOrderId: f.order.id, eventId: f.event.id },
    }, { idempotencyKey: `conference-os-invoice-customer-${f.order.id}` }]]);
    expect(captured!.providerCalls.invoice).toHaveLength(stage === 'customer' ? 0 : 1);
    expect(captured!.providerCalls.item).toHaveLength(stage === 'item' ? 1 : 0);
    expect(captured!.providerCalls.retrieve).toHaveLength(stage === 'item' ? 1 : 0);
    expect(captured!.providerCalls.finalize).toEqual([]);
    expect(captured!.providerCalls.send).toEqual([]);
    if (stage !== 'customer') expect(captured!.providerCalls.invoice[0]).toEqual([{
      customer: 'cus_fixture', collection_method: 'send_invoice', auto_advance: false, days_until_due: 30,
      description: `${f.event.name} registration`,
      metadata: { ticketInvoiceId: f.order.invoice!.id, ticketOrderId: f.order.id, eventId: f.event.id },
    }, { idempotencyKey: `conference-os-invoice-${f.order.invoice!.id}` }]);
    if (stage === 'item') expect(captured!.providerCalls.item[0]).toEqual([{
      customer: 'cus_fixture', invoice: invoice.id, amount: 2000, currency: 'usd',
      description: `${f.event.name} registration (${f.order.invoice!.number})`,
    }, { idempotencyKey: `conference-os-invoice-item-${f.order.invoice!.id}` }]);
    expect(captured!.providerInvoice).toMatchObject({ id: invoice.id, status: 'draft', lines: { data: [] } });
    expect(captured!.idempotencyKeys).toEqual(stage === 'item' || stage === 'timeout'
      ? [`conference-os-invoice-${f.order.invoice!.id}`]
      : []);
    expect(invoice.status).toBe('draft'); if (stage === 'timeout') expect([...keys]).toEqual([`conference-os-invoice-${f.order.invoice!.id}`]); expect(voidInvoice).not.toHaveBeenCalled();
    expect(await markInvoicePaid(f.order.invoice!.id, f.event.id)).toHaveProperty('data');
    expect((await f.snapshot()).invoice?.status).toBe('PAID');
  });
  it.each(['finalizeInvoice', 'sendInvoice'] as const)('%s failure retains bound hold and same-id retry succeeds', async stage => {
    const f = await fixture();
    let captured: FailureSnapshot | undefined;
    api[stage].mockImplementationOnce(async () => {
      captured = await captureFailureSnapshot(f);
      throw new Error('Synthetic unavailable');
    });
    expect(await f.send()).toEqual({ error: 'Failed to create Stripe invoice' });
    expect(captured).toBeDefined();
    expectBoundExtendedSnapshot(captured!);
    expect(captured!.providerCalls.customer).toHaveLength(1);
    expect(captured!.providerCalls.invoice).toHaveLength(1);
    expect(captured!.providerCalls.retrieve).toHaveLength(3);
    expect(captured!.providerCalls.item).toHaveLength(1);
    expect(captured!.providerCalls.finalize).toHaveLength(1);
    expect(captured!.providerCalls.send).toHaveLength(stage === 'sendInvoice' ? 1 : 0);
    expect(captured!.providerCalls.finalize[0]).toEqual([invoice.id, {}, {
      idempotencyKey: `conference-os-invoice-finalize-${f.order.invoice!.id}`,
    }]);
    if (stage === 'sendInvoice') expect(captured!.providerCalls.send[0]).toEqual([invoice.id, {}, {
      idempotencyKey: `conference-os-invoice-send-${f.order.invoice!.id}`,
    }]);
    expect(captured!.providerInvoice).toMatchObject({
      id: invoice.id, status: stage === 'sendInvoice' ? 'open' : 'draft', amount_due: 2000, currency: 'usd',
    });
    expect(captured!.idempotencyKeys).toEqual([`conference-os-invoice-${f.order.invoice!.id}`]);
    vi.setSystemTime(new Date(now.getTime() + 35 * 86400_000)); expect((await f.snapshot()).occupied).toBe(2);
    expect(await f.send()).toHaveProperty('data'); expect(create).toHaveBeenCalledTimes(1); expect(del).not.toHaveBeenCalled(); expect(voidInvoice).not.toHaveBeenCalled();
    expect(invoice.lines.data).toEqual([{ amount: 2000, customer: 'cus_fixture', invoice: invoice.id, currency: 'usd', description: expect.any(String) }]); expect(invoice.amount_due).toBe(2000);
    expect(await markInvoicePaid(f.order.invoice!.id, f.event.id)).toEqual({ error: 'Stripe determines whether this invoice is paid.' });
  });
  it('post-action snapshot assertion rejects a deliberately wrong captured provider identity', async () => {
    const f = await fixture(), before = await f.snapshot();
    let captured: FailureSnapshot | undefined;
    (seam.stripe.customers as { create: ProviderMock }).create.mockImplementationOnce(async () => {
      captured = await captureFailureSnapshot(f);
      throw new Error('Synthetic unavailable');
    });
    expect(await f.send()).toEqual({ error: 'Failed to create Stripe invoice' });
    expect(captured).toBeDefined();
    captured!.state.order!.stripeInvoiceId = 'in_deliberately_wrong';
    expect(() => expectBoundedUnboundSnapshot(captured!, before)).toThrowError();
  });
  it.each(['lapsed', 'cancelled', 'paid', 'different id', 'delete failure'] as const)('binding refuses %s race and leaves the shared draft alone', async race => {
    const f = await fixture(); let raced: Awaited<ReturnType<typeof f.snapshot>>;
    const api = seam.stripe.invoiceItems as { create: ProviderMock };
    api.create.mockImplementationOnce(async () => {
      expect((await f.snapshot()).order?.stripeInvoiceId).toBeNull();
      if (race === 'lapsed' || race === 'delete failure') vi.setSystemTime(new Date(now.getTime() + 3600_001));
      if (race === 'cancelled') expect(await cancelRegistration(f.order.registrations[0].id)).toHaveProperty('data');
      if (race === 'paid') expect(await markInvoicePaid(f.order.invoice!.id, f.event.id)).toHaveProperty('data');
      if (race === 'different id') await f.db.ticketOrder.update({ where: { id: f.order.id }, data: { stripeInvoiceId: 'in_other' } });
      raced = await f.snapshot(); return {};
    });
    if (race === 'delete failure') del.mockRejectedValueOnce(new Error('Synthetic unavailable'));
    expect(await f.send()).toHaveProperty('error'); expect(await f.snapshot()).toEqual(raced!);
    expect(del).not.toHaveBeenCalled(); expect(voidInvoice).not.toHaveBeenCalled();
    expect((seam.stripe.invoices as Record<string, unknown>).finalizeInvoice).not.toHaveBeenCalled();
    if (race === 'delete failure') del.mockReset();
  });
  it.each(['draft', 'uncollectible'] as const)('organizer cancellation terminates current %s before local release', async status => {
    const f = await fixture(); await f.send(); invoice.status = status;
    expect(await cancelRegistration(f.order.registrations[0].id)).toHaveProperty('data');
    expect((await f.snapshot()).occupied).toBe(0); expect((await f.snapshot()).invoice?.status).toBe('VOID');
    expect(status === 'draft' ? del : voidInvoice).toHaveBeenCalledTimes(1);
  });
  it('organizer cancellation voids before releasing every invoice seat', async () => {
    const f = await fixture(); await f.send();
    voidInvoice.mockImplementationOnce(async () => { expect((await f.snapshot()).occupied).toBe(2); invoice.status = 'void'; return invoice; });
    expect(await cancelRegistration(f.order.registrations[0].id)).toHaveProperty('data');
    const state = await f.snapshot(); expect(state.occupied).toBe(0); expect(state.invoice).toMatchObject({ status: 'VOID' });
    expect(state.order).toMatchObject({ paymentStatus: 'CANCELLED' });
    for (const seat of state.seats) expect(seat).toMatchObject({ status: 'CANCELLED', inventoryExpiresAt: null });
  });
  it.each(['delete failure', 'delete unconfirmed', 'void failure', 'void unconfirmed'] as const)('provider cancellation %s preserves local state', async failure => {
    const f = await fixture(); await f.send(); const before = await f.snapshot();
    if (failure.startsWith('delete')) invoice.status = 'draft';
    if (failure === 'delete failure') del.mockRejectedValueOnce(new Error('Synthetic unavailable'));
    if (failure === 'delete unconfirmed') del.mockReturnValueOnce({ id: invoice.id, deleted: false });
    if (failure === 'void failure') voidInvoice.mockRejectedValueOnce(new Error('Synthetic unavailable'));
    if (failure === 'void unconfirmed') voidInvoice.mockResolvedValueOnce(invoice);
    expect(await cancelRegistration(f.order.registrations[0].id)).toHaveProperty('error'); expect(await f.snapshot()).toEqual(before);
  });
  it('payment winning the void race refuses local cancellation', async () => {
    const f = await fixture(); await f.send(); const before = await f.snapshot();
    voidInvoice.mockImplementationOnce(() => { invoice.status = 'paid'; throw new Error('Payment won'); });
    expect(await cancelRegistration(f.order.registrations[0].id)).toEqual({ error: 'This Stripe invoice is paid. Refund the payment instead of cancelling.' });
    expect(await f.snapshot()).toEqual(before);
  });
  it.each(['cancelled', 'mixed', 'revoked'])('rejected %s seats release pending siblings and reuse rejected-payment-refund', async kind => {
    const f = await fixture(); await f.send();
    if (kind === 'revoked') {
      await f.db.groupOrder.create({ data: { requestKey: randomUUID(), eventId: f.event.id, ticketTypeId: f.event.ticketTypes[0].id, ticketOrderId: f.order.id, purchaserFirstName: 'Test', purchaserLastName: 'Buyer', purchaserEmail: 'test@example.com', quantity: 2, unitPriceCents: 1000, amountCents: 2000, paymentMethod: 'INVOICE', claimExpiresAt: now, seats: { create: f.order.registrations.map((r, i) => ({ registrationId: r.id, revokedAt: i ? null : now })) } } });
    } else await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id, ...(kind === 'mixed' ? { id: f.order.registrations[0].id } : {}) }, data: { status: 'CANCELLED' } });
    const before = await f.snapshot(); invoice.status = 'paid';
    expect((await f.deliver('invoice.paid')).status).toBe(200);
    const state = await f.snapshot(); expect(state.order).toMatchObject({ paymentStatus: 'CANCELLED' }); expect(state.invoice).toMatchObject({ status: 'VOID' });
    for (const seat of state.seats) { const old = before.seats.find(r => r.id === seat.id)!; expect(seat).toMatchObject(old.status === 'PENDING' ? { status: 'CANCELLED', inventoryExpiresAt: null } : old); }
    expect(state.occupied).toBe(0); expect(state.audit).toEqual(expect.arrayContaining([expect.objectContaining({ action: 'invoice.payment_rejected', diff: { refundStatus: 'succeeded' } })]));
    expect((await f.deliver('invoice.paid')).status).toBe(200); expect(await f.snapshot()).toEqual(state);
    if (kind === 'revoked') expect(await f.db.groupOrder.findFirst({ where: { ticketOrderId: f.order.id } })).toMatchObject({ status: 'CANCELLED', paymentStatus: 'CANCELLED' });
    expect(refund).toHaveBeenCalledTimes(1);
    expect(await f.db.pendingRefund.count({ where: { eventId: f.event.id } })).toBe(0);
    expect(await f.db.domainEvent.findFirstOrThrow({ where: { eventId: f.event.id } })).toMatchObject({ payload: expect.objectContaining({ refundStatus: 'succeeded' }) });
  });


  it.each(['paid', 'cancel', 'delete'])('legacy Stripe invoice keeps its seats and protects %s', async mode => {
    const f = await fixture(); await f.db.ticketOrder.update({ where: { id: f.order.id }, data: { stripeInvoiceId: invoice.id } }); invoice.status = 'open';
    vi.setSystemTime(new Date(now.getTime() + 35 * 86400_000));
    expect((await f.snapshot()).occupied).toBe(2);
    expect(await f.db.$queryRaw(Prisma.sql`SELECT count(*)::int AS n FROM "Registration" r WHERE r."eventId" = ${f.event.id} AND (${activePendingInventorySql(new Date())})`)).toEqual([{ n: 2 }]);
    expect(await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id })).toBe(0);
    expect(await markInvoicePaid(f.order.invoice!.id, f.event.id)).toEqual({ error: 'Stripe determines whether this invoice is paid.' });
    if (mode === 'paid') { invoice.status = 'paid'; const before = await f.snapshot();
      expect(await cancelRegistration(f.order.registrations[0].id)).toEqual({ error: 'This Stripe invoice is paid. Refund the payment instead of cancelling.' });
      await expect(deleteEvent(f.event.id)).rejects.toThrow('Refund the payment'); expect(await f.snapshot()).toEqual(before);
      expect((await f.deliver('invoice.paid')).status).toBe(200); const state = await f.snapshot();
      for (const seat of state.seats) expect(seat).toMatchObject({ status: 'CONFIRMED', stripePaymentId: 'pi_fixture', inventoryExpiresAt: null });
      expect(state.order?.paymentStatus).toBe('PAID'); expect(state.invoice?.status).toBe('PAID'); expect(state.audit).toHaveLength(1);
      expect((await f.deliver('invoice.paid')).status).toBe(200); expect(await f.snapshot()).toEqual(state);
    } else { if (mode === 'cancel') expect(await cancelRegistration(f.order.registrations[0].id)).toHaveProperty('data'); else expect(await deleteEvent(f.event.id)).toEqual({ ok: true });
      expect(voidInvoice).toHaveBeenCalledTimes(1); expect((await f.snapshot()).occupied).toBe(0); }
  });
  it('send crossing expiry retries when production card settlement takes capacity', async () => {
    const f = await fixture(), writing = signal(), gate = signal(); let paused = false;
    await f.db.ticketOrder.createMany({ data: Array.from({ length: 1000 }, (_, i) => ({ ...Object.fromEntries(Object.entries(f.order).filter(([key]) => !['id', 'invoice', 'registrations'].includes(key))), id: `padding-order-${f.order.id}-${i}`, requestKey: randomUUID() })) as Prisma.TicketOrderCreateManyInput[] });
    await f.db.registration.createMany({ data: Array.from({ length: 1000 }, (_, i) => ({ id: `padding-${f.order.id}-${i}`, ticketOrderId: `padding-order-${f.order.id}-${i}`, eventId: f.event.id, ticketTypeId: f.event.ticketTypes[0].id, firstName: 'Padding', lastName: 'Fixture', email: 'fixture@example.com', status: 'CANCELLED' as const })) });
    const buyer = await f.db.registration.create({ data: { id: `zz-buyer-${f.order.id}`, eventId: f.event.id, ticketTypeId: f.event.ticketTypes[0].id, firstName: 'Next', lastName: 'Buyer', email: 'next@example.com', status: 'PENDING', createdAt: new Date(now.getTime() - 3600_000), inventoryExpiresAt: now } });
    seam.db = f.db.$extends({ query: { registration: { updateMany: async ({ args, query }) => {
      if (!paused && args.where?.ticketOrderId === f.order.id && args.data.inventoryExpiresAt) { paused = true; writing.open(); await gate.wait; }
      return query(args);
    } } } }) as unknown as PrismaClient;
    seam.indexScans = true; const sending = f.send();
    try { await Promise.race([writing.wait, sending.then(() => { throw new Error('Sender missed hold barrier'); })]); vi.setSystemTime(new Date(now.getTime() + 3600_001));
      expect((await POST(new NextRequest('http://localhost/api/webhooks/stripe', { method: 'POST', headers: { 'stripe-signature': 'synthetic' }, body: JSON.stringify({ type: 'checkout.session.completed', data: { object: { id: 'cs_boundary', payment_intent: 'pi_boundary', payment_status: 'paid', amount_total: 1000, metadata: { registrationId: buyer.id, eventId: f.event.id } } } }) }))).status).toBe(200);
      gate.open(); expect(await sending).toEqual({ error: 'The invoice seat hold has expired. Create a new order before sending a Stripe invoice.' });
      expect(await f.db.registration.findUnique({ where: { id: buyer.id } })).toMatchObject({ status: 'CONFIRMED', stripePaymentId: 'pi_boundary' });
      const state = await f.snapshot(); expect(state.occupied).toBe(1); expect(state.order).toMatchObject({ paymentMethod: 'INVOICE', stripeInvoiceId: null }); expect(state.invoice?.status).toBe('OUTSTANDING'); expect(state.audit).toEqual([]);
      for (const seat of state.seats) expect(seat).toMatchObject({ status: 'PENDING', inventoryExpiresAt: new Date(now.getTime() + 3600_000) });
      expect(create).toHaveBeenCalledTimes(1); expect(del).not.toHaveBeenCalled(); expect(voidInvoice).not.toHaveBeenCalled(); expect(refund).not.toHaveBeenCalled();
    } finally { gate.open(); await sending; }
  });

  it('send refuses unavailable capacity without calling Stripe', async () => {
    const f = await fixture(); await f.db.ticketType.update({ where: { id: f.event.ticketTypes[0].id }, data: { quantity: 1 } }); const before = await f.snapshot();
    expect(await f.send()).toEqual({ error: 'The invoice seats are no longer available.' }); expect(await f.snapshot()).toEqual(before); expect(create).not.toHaveBeenCalled();
  });
  it('invoice registrations cannot enter card checkout or be expired by a checkout webhook', async () => {
    const f = await fixture(); await f.send(); const before = await f.snapshot();
    const response = await GET(new NextRequest(`http://localhost/api/checkout?registrationId=${f.order.registrations[0].id}&eventSlug=${f.event.slug}`));
    expect(new URL(response.headers.get('location')!).searchParams.get('error')).toBe('Use the invoice to pay for this registration. (ERR_REG_002)');
    expect((await POST(new NextRequest('http://localhost/api/webhooks/stripe', { method: 'POST', headers: { 'stripe-signature': 'synthetic' }, body: JSON.stringify({ type: 'checkout.session.expired', data: { object: { id: 'cs_fixture', metadata: { registrationId: f.order.registrations[0].id } } } }) }))).status).toBe(200);
    expect(await f.snapshot()).toEqual(before);
  });
  it.each(['pending', 'settled'] as const)('matching legacy Checkout refunds once with %s invoice seats unchanged', async status => {
    const f = await fixture(), registrationId = f.order.registrations[0].id;
    await f.db.registration.update({ where: { id: registrationId }, data: { stripeCheckoutSessionId: 'cs_legacy' } });
    expect(await f.send()).toHaveProperty('data');
    if (status === 'settled') { invoice.status = 'paid'; expect((await f.deliver('invoice.paid')).status).toBe(200); }
    const before = await f.snapshot(); let duringRefund: typeof before | undefined; let inTransaction: boolean | undefined;
    refund.mockImplementationOnce(async () => { inTransaction = transaction.getStore(); duringRefund = await f.snapshot(); return { id: 're_fixture', status: 'succeeded' }; });
    const session = { id: 'cs_legacy', payment_status: 'paid', payment_intent: 'pi_legacy', amount_total: 1000, metadata: { registrationId, eventId: f.event.id } };
    expect((await f.deliver('checkout.session.completed', session)).status).toBe(200);
    expect(inTransaction).not.toBe(true); expect(duringRefund).toEqual(before); expect(await f.snapshot()).toEqual(before);
    expect(refund).toHaveBeenCalledWith({ payment_intent: 'pi_legacy' }, { idempotencyKey: `conference-os-refund-registration-${registrationId}-pi_legacy` });
    const activity = await f.db.domainEvent.findMany({ where: { eventId: f.event.id } });
    expect(activity).toHaveLength(1); expect(activity[0].payload).toMatchObject({ reason: 'invoice_owned', refundStatus: 'succeeded', stripePaymentId: 'pi_legacy', paidAmountCents: 1000 });
    expect((await f.deliver('checkout.session.completed', session)).status).toBe(200);
    expect(refund).toHaveBeenCalledTimes(1); expect(await f.snapshot()).toEqual(before);
    expect(await f.db.domainEvent.findMany({ where: { eventId: f.event.id } })).toEqual(activity);
    expect(await f.db.pendingRefund.count({ where: { eventId: f.event.id } })).toBe(0);
  });
  it.each([null, 'cs_other'])('legacy Checkout rejects mismatched stored session %s without touching invoice seats', async stored => {
    const f = await fixture(), registrationId = f.order.registrations[0].id; await f.send();
    await f.db.registration.update({ where: { id: registrationId }, data: { stripeCheckoutSessionId: stored } }); const before = await f.snapshot();
    expect((await f.deliver('checkout.session.completed', { id: 'cs_legacy', payment_status: 'paid', payment_intent: 'pi_legacy', amount_total: 1000, metadata: { registrationId, eventId: f.event.id } })).status).toBe(500);
    expect(await f.snapshot()).toEqual(before); expect(refund).not.toHaveBeenCalled();
    expect(await f.db.domainEvent.count({ where: { eventId: f.event.id } })).toBe(0);
  });
  it('group invoice payment confirms every reserved seat and its order', async () => {
    const f = await fixture();
    const group = await f.db.groupOrder.create({ data: { requestKey: randomUUID(), eventId: f.event.id, ticketTypeId: f.event.ticketTypes[0].id, ticketOrderId: f.order.id,
      purchaserFirstName: 'Test', purchaserLastName: 'Buyer', purchaserEmail: 'test@example.com', quantity: 2, unitPriceCents: 1000, amountCents: 2000, paymentMethod: 'INVOICE', claimExpiresAt: now,
      seats: { create: f.order.registrations.map(row => ({ registrationId: row.id })) } } });
    await f.send(); invoice.status = 'paid'; expect((await f.deliver('invoice.paid')).status).toBe(200);
    expect(await f.db.groupOrder.findUnique({ where: { id: group.id } })).toMatchObject({ status: 'ACTIVE', paymentStatus: 'PAID' });
    for (const seat of (await f.snapshot()).seats) expect(seat).toMatchObject({ status: 'GROUP_RESERVED', stripePaymentId: 'pi_fixture', inventoryExpiresAt: null });
  });
  it.each(['preflight', 'race'] as const)('event deletion preserves volunteer records at %s', async phase => {
    const f = await fixture(); await f.send(); const before = await f.snapshot();
    const preserve = () => f.db.volunteerProgram.create({ data: { eventId: f.event.id } });
    if (phase === 'preflight') await preserve();
    else voidInvoice.mockImplementationOnce(async () => { await preserve(); invoice.status = 'void'; return invoice; });
    expect(await deleteEvent(f.event.id)).toEqual({ ok: false, code: 'volunteer_records',
      message: 'This event cannot be deleted because volunteer program records are preserved. A saved program, profile, waiver version, acceptance, or benefit grant stays with the event. Disabling applications does not remove those records.' });
    expect(await f.snapshot()).toEqual(before); expect(del).not.toHaveBeenCalled();
    expect(voidInvoice).toHaveBeenCalledTimes(phase === 'preflight' ? 0 : 1);
    expect(await f.db.event.findUnique({ where: { id: f.event.id } })).toMatchObject({ id: f.event.id });
  });
  it('event deletion voids open invoices before deleting their registrations', async () => {
    const f = await fixture(); await f.send();
    voidInvoice.mockImplementationOnce(async () => { expect((await f.snapshot()).occupied).toBe(2); invoice.status = 'void'; return invoice; });
    expect(await deleteEvent(f.event.id)).toEqual({ ok: true }); expect(voidInvoice).toHaveBeenCalledTimes(1);
    expect(await f.db.event.findUnique({ where: { id: f.event.id } })).toBeNull(); expect((await f.snapshot()).seats).toEqual([]);
  });

  it('round 2 binds durably before finalization at minute 59 and survives the provider window', async () => {
    const f = await fixture(); enableDueHolds(); vi.setSystemTime(new Date(now.getTime() + 59 * 60_000));
    let atFinalize: Awaited<ReturnType<typeof f.snapshot>> | undefined;
    api.finalizeInvoice.mockImplementationOnce(async () => {
      atFinalize = await f.snapshot(); invoice.status = 'open';
      vi.setSystemTime(new Date(now.getTime() + 61 * 60_000));
      throw new Error('Synthetic crash after finalization');
    });
    expect(await f.send()).toHaveProperty('error'); expect(atFinalize?.order?.stripeInvoiceId).toBe(invoice.id);
    expect(atFinalize?.seats.every(row => row.inventoryExpiresAt?.getTime() === STRIPE_INVOICE_OPEN_HOLD_UNTIL.getTime())).toBe(true); expect(api.sendInvoice).not.toHaveBeenCalled();
    vi.setSystemTime(new Date(now.getTime() + 2 * 86400_000));
    expect(await f.send()).toHaveProperty('data'); expect(create).toHaveBeenCalledTimes(1); expect((await f.snapshot()).seats.every(row => row.inventoryExpiresAt?.getTime() === due.getTime())).toBe(true);
  });
  it('round 2 never repeats an uncertain create after the provider idempotency window', async () => {
    const f = await fixture(); enableDueHolds();
    create.mockImplementationOnce(async () => { throw new Error('Synthetic lost create response'); });
    expect(await f.send()).toHaveProperty('error');
    // Keep the local hold eligible to prove the durable provider guard, not the 60-minute guard.
    await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { inventoryExpiresAt: STRIPE_INVOICE_OPEN_HOLD_UNTIL } });
    vi.setSystemTime(new Date(now.getTime() + 2 * 86400_000));
    expect(await f.send()).toHaveProperty('error'); expect(create).toHaveBeenCalledTimes(1); expect((await f.snapshot()).order?.stripeInvoiceId).toBeNull();
    expect(await f.db.auditLog.count({ where: { entityId: f.order.invoice!.id, action: 'invoice.issuance_started' } })).toBe(1);
  });
  it('round 2 recovers an enabled unbound paid invoice after disabling the flag', async () => {
    const f = await fixture(); enableDueHolds(); invoice.status = 'paid';
    vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', 'false');
    expect((await f.deliver('invoice.paid')).status).toBe(200);
    const settled = await f.snapshot(); expect(settled.invoice?.status).toBe('PAID');
    expect(settled.order?.stripeInvoiceId).toBe(invoice.id); expect(settled.seats.every(row => row.status === 'CONFIRMED')).toBe(true);
    expect((await f.deliver('invoice.voided')).status).toBe(200); expect(await f.snapshot()).toEqual(settled);
  });
  it.each(['void', 'uncollectible'] as const)('round 2 persists unbound terminal %s and replays out of order', async status => {
    const f = await fixture(); enableDueHolds(); invoice.status = status;
    vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', 'false');
    expect((await f.deliver('invoice.marked_uncollectible')).status).toBe(200);
    const terminal = await f.snapshot(); expect(terminal.invoice?.status).toBe('VOID');
    expect(terminal.order?.stripeInvoiceId).toBe(invoice.id); expect(terminal.seats.every(row => row.status === 'CANCELLED')).toBe(true);
    for (const type of ['invoice.voided', 'invoice.paid', 'invoice.marked_uncollectible']) expect((await f.deliver(type)).status).toBe(200);
    expect(await f.snapshot()).toEqual(terminal);
    invoice.status = 'paid'; expect((await f.deliver('invoice.paid')).status).toBe(200);
    const rejected = await f.snapshot(); expect(rejected.seats).toEqual(terminal.seats); expect(rejected.order).toEqual(terminal.order);
    expect(refund).toHaveBeenCalledTimes(1);
    expect((await f.deliver('invoice.paid')).status).toBe(200); expect(refund).toHaveBeenCalledTimes(1);
  });
  it('round 2 refuses a changed resend deadline before any provider write', async () => {
    const f = await fixture(); enableDueHolds(); expect(await f.send()).toHaveProperty('data'); const before = await f.snapshot(); invoice.due_date = due.getTime() / 1000 + 86400;
    const customer = (seam.stripe.customers as Record<string, ProviderMock>).create;
    api.sendInvoice.mockClear(); customer.mockClear(); create.mockClear();
    for (let attempt = 0; attempt < 2; attempt++) expect(await f.send()).toHaveProperty('error');
    expect(await f.snapshot()).toEqual(before); expect(api.sendInvoice).not.toHaveBeenCalled(); expect(customer).not.toHaveBeenCalled(); expect(create).not.toHaveBeenCalled();
  });
  it('round 2 enabling later never converts a legacy sentinel on resend', async () => {
    const f = await fixture(); expect(await f.send()).toHaveProperty('data'); const before = await f.snapshot();
    enableDueHolds(); expect(await f.send()).toHaveProperty('data');
    expect(await f.snapshot()).toEqual(before);
  });
  it('round 2 sending across the due clock boundary cannot fail a post-send binding', async () => {
    const f = await fixture(); enableDueHolds();
    let beforeSend: Awaited<ReturnType<typeof f.snapshot>> | undefined;
    api.sendInvoice.mockImplementationOnce(async () => { beforeSend = await f.snapshot(); vi.setSystemTime(due); return invoice; });
    expect(await f.send()).toHaveProperty('data');
    expect(beforeSend?.order?.stripeInvoiceId).toBe(invoice.id); expect(beforeSend?.seats.every(row => row.inventoryExpiresAt?.getTime() === due.getTime())).toBe(true);
    expect((await f.snapshot()).seats).toEqual(beforeSend?.seats); await expectOccupancy(f, 0);
  });
  it('round 2 effective expiry and both adapters agree for finite invoice holds', async () => {
    const f = await fixture(); enableDueHolds(); expect(await f.send()).toHaveProperty('data');
    for (const delta of [-1, 0, 1]) {
      vi.setSystemTime(new Date(due.getTime() + delta));
      const state = await f.snapshot();
      expect(effectiveInventoryExpiresAt({ ...state.seats[0], ticketOrder: { ...state.order!, invoice: state.invoice } })).toEqual(due);
      await expectOccupancy(f, delta < 0 ? 2 : 0);
    }
  });
  function capturedRefund(mode: string) {
    const effects = new Set<string>(), gate = signal(); let arrivals = 0;
    refund.mockImplementation(async (...args: unknown[]) => {
      effects.add((args[1] as { idempotencyKey: string }).idempotencyKey);
      if (mode === 'concurrent') { if (++arrivals === 2) gate.open(); await gate.wait; }
      if (mode === 'uncertain') throw new Error('Synthetic lost refund response');
      return { id: 're_fixture', status: 'succeeded' };
    }); return effects;
  }
  it.each(['sequential', 'concurrent', 'uncertain'] as const)('round 2 bound conflicting settlement reconciles %s without changing seats', async mode => {
    const f = await fixture(); enableDueHolds(); expect(await f.send()).toHaveProperty('data');
    invoice.status = 'paid'; expect((await f.deliver('invoice.paid')).status).toBe(200);
    const settled = await f.snapshot(); intent.id = 'pi_second'; invoice.payments.data[0].payment.payment_intent = intent.id; const effects = capturedRefund(mode);
    const responses = await Promise.all(Array.from({ length: mode === 'concurrent' ? 2 : 1 }, () => f.deliver('invoice.paid')));
    expect(responses.every(response => response.status === 200)).toBe(true); expect(effects.size).toBe(1);
    const after = await f.snapshot(); expect({ ...after, audit: settled.audit }).toEqual(settled);
    expect(after.audit).toEqual(expect.arrayContaining([expect.objectContaining({ action: 'invoice.payment_rejected', diff: { refundStatus: mode === 'uncertain' ? 'failed' : 'succeeded' } })]));
    if (mode === 'uncertain') expect(await f.db.pendingRefund.findMany({ where: { eventId: f.event.id } })).toEqual([expect.objectContaining({ status: 'FAILED', paymentIntentId: intent.id, stripeRefundId: `uncreated:ticket-invoice-${invoice.id}-${intent.id}` })]);
    else {
      const calls = refund.mock.calls.length;
      expect((await f.deliver('invoice.paid')).status).toBe(200); expect(refund).toHaveBeenCalledTimes(calls);
    }
    expect((await f.snapshot()).seats).toEqual(settled.seats);
  });
  it.each(['customer', 'create', 'journal', 'retrieve', 'item', 'bind', 'finalize', 'deadline', 'send'] as const)('round 2 crash at %s stays unpayable or durably bound and retries', async phase => {
    const f = await fixture(); enableDueHolds(); const crash = () => { throw new Error('Synthetic crash'); };
    if (phase === 'customer') (seam.stripe.customers as Record<string, ProviderMock>).create.mockImplementationOnce(crash);
    if (phase === 'create') create.mockImplementationOnce(crash);
    if (phase === 'retrieve') retrieve.mockImplementationOnce(crash);
    if (phase === 'item') (seam.stripe.invoiceItems as Record<string, ProviderMock>).create.mockImplementationOnce(crash);
    if (phase === 'finalize') api.finalizeInvoice.mockImplementationOnce(async () => { invoice.status = 'open'; return crash(); });
    if (phase === 'send') api.sendInvoice.mockImplementationOnce(crash);
    let failed = false;
    if (phase === 'journal') seam.db = f.db.$extends({ query: { auditLog: { update: async ({ args, query }) => { if (!failed) { failed = true; crash(); } return query(args); } } } }) as unknown as PrismaClient;
    if (phase === 'bind' || phase === 'deadline') seam.db = f.db.$extends({ query: { registration: { updateMany: async ({ args, query }) => {
      const result = await query(args);
      if (!failed && args.data.inventoryExpiresAt instanceof Date && (phase === 'bind' || args.data.inventoryExpiresAt.getTime() === due.getTime())) { failed = true; crash(); }
      return result;
    } } } }) as unknown as PrismaClient;
    expect(await f.send()).toHaveProperty('error');
    const interrupted = await f.snapshot();
    if (invoice.status === 'open') expect(interrupted.order?.stripeInvoiceId).toBe(invoice.id);
    else { expect(invoice.status).toBe('draft'); expect(api.sendInvoice).not.toHaveBeenCalled(); }
    expect(interrupted.seats.every(row => row.status === 'PENDING')).toBe(true);
    expect(await f.send()).toHaveProperty('data');
    const retried = await f.snapshot(); expect(retried.order?.stripeInvoiceId).toBe(invoice.id);
    expect(retried.seats.every(row => row.inventoryExpiresAt?.getTime() === due.getTime())).toBe(true); expect(keys.size).toBe(1); expect(invoice.lines.data).toHaveLength(1);
  });
  it('round 2 shared inventory policy has Prisma SQL and object parity across hold shapes', async () => {
    const f = await fixture(); enableDueHolds();
    // Cross both flag states, exact boundaries, legacy/finite/sentinel holds, bindings and terminal states.
    for (const flag of ['true', 'false']) for (const method of ['INVOICE', 'STRIPE'] as const) for (const bound of [false, true]) for (const status of ['OUTSTANDING', 'VOID'] as const) {
      vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', flag);
      await f.db.ticketOrder.update({ where: { id: f.order.id }, data: { stripeInvoiceId: bound ? invoice.id : null, paymentMethod: method } });
      await f.db.ticketInvoice.update({ where: { id: f.order.invoice!.id }, data: { status } });
      const rows = [];
      for (const age of [0, 45 * 60_000, 60 * 60_000, 86400_000]) for (const expiry of [null, new Date(now.getTime() - 1), now, due, STRIPE_INVOICE_OPEN_HOLD_UNTIL]) rows.push({
        eventId: f.event.id, ticketOrderId: f.order.id, ticketTypeId: f.event.ticketTypes[0].id,
        firstName: 'Policy', lastName: 'Fixture', email: 'test@example.com', status: 'PENDING' as const,
        createdAt: new Date(now.getTime() - age), inventoryExpiresAt: expiry,
      });
      await f.db.registration.deleteMany({ where: { ticketOrderId: f.order.id } });
      await f.db.registration.createMany({ data: rows });
      const actual = await f.db.registration.findMany({ where: { ticketOrderId: f.order.id }, include: { ticketOrder: { include: { invoice: true } } } });
      const expected = actual.filter(row => effectiveInventoryExpiresAt(row) > now).map(row => row.id).sort();
      const orm = await f.db.registration.findMany({ where: occupyingInventoryWhere({ eventId: f.event.id }, now), select: { id: true } });
      const sql = await f.db.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT r.id FROM "Registration" r WHERE r."eventId" = ${f.event.id} AND (${activePendingInventorySql(now)})`);
      expect(orm.map(row => row.id).sort()).toEqual(expected); expect(sql.map(row => row.id).sort()).toEqual(expected);
    }
  });
  it('round 2 expiry before draft binding lets the buyer win without finalizing an invoice', async () => {
    const f = await fixture(); enableDueHolds(); vi.setSystemTime(new Date(now.getTime() + 59 * 60_000));
    let buyer: { id: string } | undefined;
    (seam.stripe.customers as Record<string, ProviderMock>).create.mockImplementationOnce(async () => {
      vi.setSystemTime(new Date(now.getTime() + 61 * 60_000));
      buyer = await createRegistrationWithInventoryClient(f.db, { data: buyerData(f) });
      return { id: 'cus_fixture' };
    });
    expect(await f.send()).toHaveProperty('error'); expect(buyer).toBeDefined(); expect((await f.snapshot()).order?.stripeInvoiceId).toBeNull(); expect(invoice.status).toBe('draft');
    expect(api.finalizeInvoice).not.toHaveBeenCalled(); expect(api.sendInvoice).not.toHaveBeenCalled(); expect((await f.snapshot()).occupied).toBe(1);
    expect(await f.send()).toHaveProperty('error'); expect(create).toHaveBeenCalledTimes(1);
  });
  it('round 2 concurrent enabled senders share one durable draft and finite deadline', async () => {
    const f = await fixture(); enableDueHolds(); const results = await Promise.all([f.send(), f.send()]);
    expect(results).toEqual([expect.objectContaining({ data: expect.any(Object) }), expect.objectContaining({ data: expect.any(Object) })]);
    const state = await f.snapshot(); expect(state.order?.stripeInvoiceId).toBe(invoice.id);
    expect(state.seats.every(row => row.inventoryExpiresAt?.getTime() === due.getTime())).toBe(true); expect(keys.size).toBe(1); expect(invoice.lines.data).toHaveLength(1);
    expect(state.audit.filter(row => row.action === 'invoice.issuance_started')).toHaveLength(1);
  });
  it.each(['issued', 'interrupted'] as const)('round 2 disabled flag preserves the enabled %s contract and payment recovery', async phase => {
    const f = await fixture(); enableDueHolds();
    if (phase === 'interrupted') {
      api.finalizeInvoice.mockRejectedValueOnce(new Error('Synthetic crash'));
      expect(await f.send()).toHaveProperty('error');
    } else expect(await f.send()).toHaveProperty('data');
    vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', 'false');
    if (phase === 'interrupted') expect(await f.send()).toHaveProperty('data');
    expect((await f.snapshot()).seats.every(row => row.inventoryExpiresAt?.getTime() === due.getTime())).toBe(true);
    invoice.status = 'paid'; expect((await f.deliver('invoice.paid')).status).toBe(200);
    const settled = await f.snapshot(); expect(settled.invoice?.status).toBe('PAID');
    expect(settled.seats.every(row => row.status === 'CONFIRMED')).toBe(true); expect((await f.deliver('invoice.paid')).status).toBe(200); expect(await f.snapshot()).toEqual(settled);
    expect(create).toHaveBeenCalledTimes(1); expect(refund).not.toHaveBeenCalled();
  });
  it('round 2 an enabled claim cannot convert a legacy binding that wins during lookup', async () => {
    const f = await fixture(); enableDueHolds(); let legacy: Awaited<ReturnType<typeof f.snapshot>> | undefined;
    seam.db = f.db.$extends({ query: { auditLog: { findUnique: async ({ args, query }) => {
      const result = await query(args);
      if (!legacy && !transaction.getStore()) {
        await f.db.ticketOrder.update({ where: { id: f.order.id }, data: { stripeInvoiceId: invoice.id, paymentMethod: 'STRIPE' } });
        await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { inventoryExpiresAt: STRIPE_INVOICE_OPEN_HOLD_UNTIL } });
        invoice.status = 'open'; legacy = await f.snapshot();
      }
      return result;
    } } } }) as unknown as PrismaClient;
    expect(await f.send()).toHaveProperty('error'); expect(await f.snapshot()).toEqual(legacy); expect(create).not.toHaveBeenCalled(); expect(api.finalizeInvoice).not.toHaveBeenCalled(); expect(api.sendInvoice).not.toHaveBeenCalled();
  });
  it('round 2 an in-flight legacy sender cannot overwrite an enabled binding', async () => {
    const f = await fixture(); let enabled: Awaited<ReturnType<typeof f.snapshot>> | undefined, inner: unknown;
    (seam.stripe.customers as Record<string, ProviderMock>).create.mockImplementationOnce(async () => {
      enableDueHolds(); inner = await f.send(); enabled = await f.snapshot();
      vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', 'false'); return { id: 'cus_fixture' };
    });
    expect(await f.send()).toHaveProperty('error'); expect(inner).toHaveProperty('data'); expect(await f.snapshot()).toEqual(enabled); expect(api.sendInvoice).toHaveBeenCalledTimes(1); expect(keys.size).toBe(1);
  });
  it.each(['void', 'uncollectible'] as const)('round 2 default-off bound invoice.paid with current %s evidence preserves legacy behavior', async status => {
    const f = await fixture(); expect(await f.send()).toHaveProperty('data'); const before = await f.snapshot(); invoice.status = status;
    expect((await f.deliver('invoice.paid')).status).toBe(200);
    expect(await f.snapshot()).toEqual(before); expect(refund).not.toHaveBeenCalled();
  });
  it('follow-up historical invoice A capture after order binding to invoice B requires reconciliation', async () => {
    const f = await fixture(); enableDueHolds(); invoice.status = 'paid';
    await f.db.ticketOrder.update({ where: { id: f.order.id }, data: { stripeInvoiceId: 'in_replacement', paymentMethod: 'STRIPE' } });
    const before = await f.snapshot();
    expect((await f.deliver('invoice.paid')).status).toBe(200);
    expect(refund).toHaveBeenCalledTimes(1);
    const after = await f.snapshot(); expect({ ...after, audit: before.audit }).toEqual(before);
    expect(after.audit.some(row => row.action === 'invoice.payment_rejected')).toBe(true);
  });
  it.each(['success', 'uncertain', 'concurrent'] as const)('round 3 historical invoice A after B binding reconciles %s and replay', async mode => {
    const f = await fixture(); enableDueHolds(); invoice.status = 'paid';
    await f.db.ticketOrder.update({ where: { id: f.order.id }, data: { stripeInvoiceId: 'in_replacement', paymentMethod: 'STRIPE' } });
    const before = await f.snapshot(), effects = capturedRefund(mode), responses = await Promise.all(Array.from({ length: mode === 'concurrent' ? 2 : 1 }, () => f.deliver('invoice.paid')));
    expect(responses.map(r => r.status)).toEqual(Array(responses.length).fill(200)); expect(effects.size).toBe(1);
    const rejected = await f.snapshot(); expect({ ...rejected, audit: before.audit }).toEqual(before);
    expect(rejected.audit).toContainEqual(expect.objectContaining({ action: 'invoice.payment_rejected', diff: { refundStatus: mode === 'uncertain' ? 'failed' : 'succeeded' } }));
    expect(await f.db.domainEvent.count({ where: { eventId: f.event.id } })).toBe(1);
    if (mode === 'uncertain') {
      expect(await f.db.pendingRefund.findMany({ where: { eventId: f.event.id } })).toEqual([expect.objectContaining({ status: 'FAILED', stripeRefundId: `uncreated:ticket-invoice-${invoice.id}-${intent.id}` })]);
      refund.mockResolvedValue({ id: 're_fixture', status: 'succeeded' });
      expect((await f.deliver('invoice.paid')).status).toBe(200);
      expect(await f.db.pendingRefund.count({ where: { eventId: f.event.id, status: 'FAILED' } })).toBe(0);
    }
    const calls = refund.mock.calls.length, settled = await f.snapshot();
    vi.setSystemTime(new Date(now.getTime() + 2 * 86400_000));
    const expired = await f.snapshot(); expect(expired.seats).toEqual(settled.seats);
    expect((await f.deliver('invoice.paid')).status).toBe(200); expect(refund).toHaveBeenCalledTimes(calls); expect(await f.snapshot()).toEqual(expired);
    invoice.status = 'void'; expect((await f.deliver('invoice.voided')).status).toBe(200); expect(await f.snapshot()).toEqual(expired);
  });
  it.each(['success', 'uncertain', 'pending'] as const)('round 3 locally PAID invoice records provider refund %s without changing local payment', async mode => {
    const f = await fixture(); enableDueHolds();
    expect(await markInvoicePaid(f.order.invoice!.id, f.event.id)).toHaveProperty('data');
    const before = await f.snapshot(); invoice.status = 'paid';
    if (mode === 'uncertain') refund.mockRejectedValueOnce(new Error('Synthetic lost refund response'));
    if (mode === 'pending') {
      refund.mockResolvedValue({ id: `re_${f.order.id}`, status: 'pending' });
      (seam.stripe.refunds as Record<string, ProviderMock>).retrieve = vi.fn(async () => ({ status: 'pending' }));
    }
    expect((await f.deliver('invoice.paid')).status).toBe(200);
    const rejected = await f.snapshot(); expect({ ...rejected, audit: before.audit }).toEqual(before);
    expect(rejected.audit).toContainEqual(expect.objectContaining({ action: 'invoice.payment_rejected', diff: { refundStatus: mode === 'success' ? 'succeeded' : mode === 'pending' ? 'pending' : 'failed' } }));
    if (mode !== 'success') {
      expect(await f.db.pendingRefund.count({ where: { eventId: f.event.id, status: mode === 'pending' ? 'PENDING' : 'FAILED' } })).toBe(1);
      refund.mockResolvedValue({ id: 're_fixture', status: 'succeeded' });
      expect((await f.deliver('invoice.paid')).status).toBe(200);
    }
    const calls = refund.mock.calls.length, settled = await f.snapshot();
    expect((await f.deliver('invoice.paid')).status).toBe(200); expect(refund).toHaveBeenCalledTimes(calls); expect(await f.snapshot()).toEqual(settled);
  });
  it.each(['success', 'lost response', 'local rollback'] as const)('round 3 enabled send %s retries beyond retention without another email', async mode => {
    const f = await fixture(); enableDueHolds();
    let effects = 0, failed = false;
    api.sendInvoice.mockImplementation(async () => { effects++; if (mode === 'lost response') throw new Error('Synthetic send response lost'); return invoice; });
    if (mode === 'local rollback') seam.db = f.db.$extends({ query: { registration: { updateMany: async ({ args, query }) => {
      const result = await query(args);
      if (!failed && args.data.inventoryExpiresAt instanceof Date && args.data.inventoryExpiresAt.getTime() === due.getTime()) { failed = true; throw new Error('Synthetic deadline write rollback'); }
      return result;
    } } } }) as unknown as PrismaClient;
    expect(await f.send()).toHaveProperty(mode === 'success' ? 'data' : 'error');
    vi.setSystemTime(new Date(now.getTime() + 2 * 86400_000));
    for (let retry = 0; retry < 2; retry++) expect(await f.send()).toHaveProperty(mode === 'lost response' ? 'error' : 'data');
    expect(effects).toBe(1); expect(api.sendInvoice).toHaveBeenCalledTimes(1); expect(create).toHaveBeenCalledTimes(1);
    const state = await f.snapshot(); expect(state.order?.stripeInvoiceId).toBe(invoice.id);
    expect(state.seats.every(row => row.inventoryExpiresAt?.getTime() === due.getTime())).toBe(true);
  });
  it('round 3 concurrent enabled retries claim only one email attempt', async () => {
    const f = await fixture(); enableDueHolds();
    expect((await Promise.all([f.send(), f.send(), f.send()])).every(r => 'data' in r)).toBe(true); expect(api.sendInvoice).toHaveBeenCalledTimes(1);
  });
  it.each(['INVOICE', 'STRIPE'] as const)('round 3 stale bound %s expiry preserves legacy resend only', async paymentMethod => {
    const f = await fixture(); enableDueHolds(); invoice.status = 'open';
    await f.db.ticketOrder.update({ where: { id: f.order.id }, data: { stripeInvoiceId: invoice.id, paymentMethod } });
    await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { inventoryExpiresAt: new Date(now.getTime() - 1) } });
    const before = await f.snapshot();
    expect(await f.send()).toHaveProperty(paymentMethod === 'INVOICE' ? 'data' : 'error');
    const state = await f.snapshot();
    if (paymentMethod === 'INVOICE') { expect(state.occupied).toBe(2); expect(state.seats.every(r => r.inventoryExpiresAt?.getTime() === STRIPE_INVOICE_OPEN_HOLD_UNTIL.getTime())).toBe(true); }
    else { expect(state).toEqual(before); expect(retrieve).not.toHaveBeenCalled(); }
  });
  it.each(['paid', 'void', 'uncollectible'] as const)('round 3 unbound terminal %s concurrent delivery records one local effect', async status => {
    const f = await fixture(); enableDueHolds(); invoice.status = status; const results = await Promise.all([f.deliver('invoice.voided'), f.deliver('invoice.marked_uncollectible')]);
    expect(results.map(r => r.status)).toEqual([200, 200]);
    const state = await f.snapshot(); expect(state.invoice?.status).toBe(status === 'paid' ? 'PAID' : 'VOID');
    expect(state.audit.filter(r => r.action === (status === 'paid' ? 'invoice.paid' : 'invoice.void'))).toHaveLength(1);
    expect((await f.deliver('invoice.paid')).status).toBe(200); expect(await f.snapshot()).toEqual(state); expect(refund).not.toHaveBeenCalled();
  });
  it.each([false, true])('round 3 flag %s normal bound delivery does not eagerly query refund subjects', async enabled => {
    const f = await fixture(); if (enabled) enableDueHolds(); expect(await f.send()).toHaveProperty('data'); const lookups: unknown[] = [];
    seam.db = f.db.$extends({ query: { ticketInvoice: { findFirst: async ({ args, query }) => {
      if (!transaction.getStore()) lookups.push(args.include); return query(args);
    } } } }) as unknown as PrismaClient;
    invoice.status = 'uncollectible'; const before = await f.snapshot();
    expect((await f.deliver('invoice.marked_uncollectible')).status).toBe(200); expect(await f.snapshot()).toEqual(before);
    invoice.status = 'paid'; expect((await f.deliver('invoice.paid')).status).toBe(200);
    expect((await f.snapshot()).invoice?.status).toBe('PAID'); expect(refund).not.toHaveBeenCalled(); expect(lookups).toEqual([{ ticketOrder: true }, { ticketOrder: true }]);
  });
  it('round 3 delayed create response cannot erase the committed send claim', async () => {
    const f = await fixture(); enableDueHolds(); const reached = signal(), release = signal();
    create.mockImplementationOnce(async () => { reached.open(); await release.wait; return invoice; });
    const delayed = f.send();
    try {
      await Promise.race([reached.wait, delayed.then(() => { throw new Error('Missed create barrier'); })]);
      expect(await f.send()).toHaveProperty('data');
      release.open(); expect(await delayed).toHaveProperty('data');
      vi.setSystemTime(new Date(now.getTime() + 2 * 86400_000)); expect(await f.send()).toHaveProperty('data');
      expect(api.sendInvoice).toHaveBeenCalledTimes(1);
    } finally { release.open(); await delayed; }
  });
  it.each(['amount', 'currency'] as const)('round 3 local %s changes across finalization fail the deadline transaction', async field => {
    const f = await fixture(); enableDueHolds();
    api.finalizeInvoice.mockImplementationOnce(async () => {
      invoice.status = 'open';
      await f.db.ticketInvoice.update({ where: { id: f.order.invoice!.id }, data: field === 'amount' ? { amountCents: 3000 } : { currency: 'eur' } });
      return invoice;
    });
    expect(await f.send()).toEqual({ error: 'Failed to create Stripe invoice' });
    const state = await f.snapshot(); expect(state.order?.stripeInvoiceId).toBe(invoice.id);
    expect(state.seats.every(r => r.inventoryExpiresAt?.getTime() === STRIPE_INVOICE_OPEN_HOLD_UNTIL.getTime())).toBe(true); expect(api.sendInvoice).not.toHaveBeenCalled();
    expect(await cancelRegistration(f.order.registrations[0].id)).toHaveProperty('data');
    expect(voidInvoice).toHaveBeenCalledTimes(1); expect((await f.snapshot()).occupied).toBe(0);
  });
  it.each(['amount', 'currency', 'due'] as const)('round 3 changed provider %s at finalization remains bound and unsent', async field => {
    const f = await fixture(); enableDueHolds();
    api.finalizeInvoice.mockImplementationOnce(async () => {
      invoice.status = 'open';
      if (field === 'amount') invoice.amount_due = 3000;
      if (field === 'currency') invoice.currency = 'eur';
      if (field === 'due') invoice.due_date = now.getTime() / 1000;
      return invoice;
    });
    expect(await f.send()).toEqual({ error: field === 'due' ? 'The invoice seat hold has expired. Create a new order before sending a Stripe invoice.' : 'Failed to create Stripe invoice' });
    const state = await f.snapshot(); expect(state.order?.stripeInvoiceId).toBe(invoice.id); expect(state.occupied).toBe(2);
    expect(api.sendInvoice).not.toHaveBeenCalled();
  });
  it('round 3 rejected group loads one refund subject and preserves replacement invoice seats', async () => {
    const f = await fixture(); enableDueHolds(); invoice.status = 'paid';
    const group = await f.db.groupOrder.create({ data: { requestKey: randomUUID(), eventId: f.event.id, ticketTypeId: f.event.ticketTypes[0].id, ticketOrderId: f.order.id,
      purchaserFirstName: 'Test', purchaserLastName: 'Buyer', purchaserEmail: 'test@example.com', quantity: 2, unitPriceCents: 1000, amountCents: 2000, paymentMethod: 'INVOICE', claimExpiresAt: now,
      seats: { create: f.order.registrations.map(row => ({ registrationId: row.id })) } } });
    await f.db.ticketOrder.update({ where: { id: f.order.id }, data: { stripeInvoiceId: 'in_replacement' } });
    const before = await f.snapshot(), queries: unknown[] = [];
    seam.db = f.db.$extends({ query: { ticketOrder: { findUniqueOrThrow: async ({ args, query }) => { queries.push(args.select); return query(args); } } } }) as unknown as PrismaClient;
    expect((await f.deliver('invoice.paid')).status).toBe(200);
    expect(queries).toEqual([{ eventId: true, groupOrder: { select: { id: true } }, registrations: { orderBy: { id: 'asc' }, take: 1, select: { id: true } } }]);
    expect(await f.db.groupOrder.findUnique({ where: { id: group.id } })).toEqual(group);
    const after = await f.snapshot(); expect({ ...after, audit: before.audit }).toEqual(before);
    expect(await f.db.domainEvent.findFirst({ where: { eventId: f.event.id } })).toMatchObject({ payload: expect.objectContaining({ groupOrderId: group.id, refundStatus: 'succeeded' }) });
    expect((await f.deliver('invoice.paid')).status).toBe(200); expect(refund).toHaveBeenCalledTimes(1);
  });
  it('round 3 enabled binding loses the real serializable expiry race without a payable orphan', async () => {
    const f = await fixture(); enableDueHolds(); const writing = signal(), gate = signal(); let writes = 0;
    await f.db.ticketOrder.createMany({ data: Array.from({ length: 1000 }, (_, i) => ({ ...Object.fromEntries(Object.entries(f.order).filter(([key]) => !['id', 'invoice', 'registrations'].includes(key))), id: `padding-order-${f.order.id}-${i}`, requestKey: randomUUID() })) as Prisma.TicketOrderCreateManyInput[] });
    await f.db.registration.createMany({ data: Array.from({ length: 1000 }, (_, i) => ({ id: `padding-${f.order.id}-${i}`, ticketOrderId: `padding-order-${f.order.id}-${i}`, eventId: f.event.id, ticketTypeId: f.event.ticketTypes[0].id, firstName: 'Padding', lastName: 'Fixture', email: 'fixture@example.com', status: 'CANCELLED' as const })) });
    const buyer = await f.db.registration.create({ data: { id: `zz-buyer-${f.order.id}`, eventId: f.event.id, ticketTypeId: f.event.ticketTypes[0].id, firstName: 'Next', lastName: 'Buyer', email: 'next@example.com', status: 'PENDING', createdAt: new Date(now.getTime() - 3600_000), inventoryExpiresAt: now } });
    const conflicts: unknown[] = [];
    seam.db = f.db.$extends({ query: { registration: { updateMany: async ({ args, query }) => {
      if (args.where?.ticketOrderId === f.order.id && args.data.inventoryExpiresAt) { if (++writes === 1) { writing.open(); await gate.wait; } }
      try { return await query(args); } catch (error) { conflicts.push(error); throw error; }
    } } } }) as unknown as PrismaClient;
    seam.indexScans = true; const sending = f.send();
    try {
      await Promise.race([writing.wait, sending.then(() => { throw new Error('Missed binding barrier'); })]);
      vi.setSystemTime(new Date(now.getTime() + 3600_001));
      expect((await f.deliver('checkout.session.completed', { id: 'cs_boundary', payment_intent: 'pi_boundary', payment_status: 'paid', amount_total: 1000, metadata: { registrationId: buyer.id, eventId: f.event.id } })).status).toBe(200);
      gate.open(); expect(await sending).toEqual({ error: 'The invoice seat hold has expired. Create a new order before sending a Stripe invoice.' });
      expect(conflicts).toEqual([expect.objectContaining({ code: 'P2034' })]);
      const state = await f.snapshot(); expect(state.order?.stripeInvoiceId).toBeNull(); expect(state.occupied).toBe(1);
      expect(await f.db.registration.findUnique({ where: { id: buyer.id } })).toMatchObject({ status: 'CONFIRMED', stripePaymentId: 'pi_boundary' });
      expect(invoice.status).toBe('draft');
      expect(api.finalizeInvoice).not.toHaveBeenCalled(); expect(api.sendInvoice).not.toHaveBeenCalled();
      expect(await f.send()).toHaveProperty('error'); expect(create).toHaveBeenCalledTimes(1);
    } finally { gate.open(); await sending; }
  });
  it('round 3 a historical finite invoice without a send claim is never emailed again', async () => {
    const f = await fixture(); enableDueHolds(); expect(await f.send()).toHaveProperty('data'); const id = `stripe-invoice-issuance:${f.order.invoice!.id}`;
    await f.db.auditLog.update({ where: { id }, data: { diff: { startedAt: now.toISOString(), stripeInvoiceId: invoice.id } } });
    vi.setSystemTime(new Date(now.getTime() + 2 * 86400_000));
    expect(await f.send()).toHaveProperty('data');
    expect(api.sendInvoice).toHaveBeenCalledTimes(1); expect((await f.snapshot()).seats.every(r => r.inventoryExpiresAt?.getTime() === due.getTime())).toBe(true);
  });
});
