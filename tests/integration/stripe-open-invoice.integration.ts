/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import type { Prisma, PrismaClient } from '@prisma/client';
import { NextRequest } from 'next/server';
import { describeWithPostgres } from '../helpers/postgres-harness';
import { cleanupExpiredPendingRegistrationsWithClient, occupyingInventoryWhere, runInventoryTransactionWithClient } from '@/app/(public)/events/[eventSlug]/register/inventory-core';
const seam = vi.hoisted(() => ({ db: undefined as PrismaClient | undefined, stripe: {} as Record<string, unknown> }));
const transaction = new AsyncLocalStorage<boolean>();
vi.mock('@/lib/db', () => ({ get prisma() { return seam.db; } }));
vi.mock('@/lib/stripe', () => ({ get stripe() { return seam.stripe; }, getStripe: () => seam.stripe }));
vi.mock('next/cache', () => ({ revalidateTag: vi.fn(), revalidatePath: vi.fn() }));
vi.mock('@/lib/event-permission', () => ({ requireEventPermission: async () => 'organizer', requireSiteAdmin: async () => 'organizer' }));
vi.mock('@/lib/integrations/slack-notifications', () => ({ notifySlackRegistrationConfirmed: vi.fn() }));
vi.mock('@/lib/integrations/discord-notifications', () => ({ notifyDiscordRegistrationConfirmed: vi.fn() }));
vi.mock('@/app/(public)/events/[eventSlug]/register/inventory', async importOriginal => ({
  ...await importOriginal<typeof import('@/app/(public)/events/[eventSlug]/register/inventory')>(),
  runInventoryTransaction: (work: (tx: Prisma.TransactionClient) => Promise<unknown>) => runInventoryTransactionWithClient(seam.db!, tx => transaction.run(true, () => work(tx))),
}));
import { sendInvoiceWithStripe, cancelRegistration, markInvoicePaid } from '@/app/(admin)/organizer/events/[slug]/tickets/actions/registrations';
import { deleteEvent } from '@/app/(admin)/organizer/events/[slug]/settings/actions/lifecycle';
import { GET } from '@/app/api/checkout/route';
import { POST } from '@/app/api/webhooks/stripe/route';

describeWithPostgres('Stripe open invoice holds (#525)', getDb => {
  const now = new Date('2026-12-06T12:00:00Z');
  let invoice: { id: string; status: string; metadata: { ticketInvoiceId: string }; payments: { data: { payment: { type: string; payment_intent: string } }[] } };
  const keys = new Set<string>();
  const network = <T>(work: () => T) => { expect(transaction.getStore()).not.toBe(true); return work(); };
  const create = vi.fn(async (_data: unknown, options: { idempotencyKey: string }) => network(() => { keys.add(options.idempotencyKey); return invoice; }));
  const retrieve = vi.fn(() => network(() => invoice));
  const voidInvoice = vi.fn(async () => network(() => { if (invoice.status === 'paid') throw new Error('Already paid'); invoice.status = 'void'; return invoice; }));
  const refund = vi.fn(() => network(() => ({ id: 're_fixture', status: 'succeeded' })));
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(now);
    seam.db = getDb().client; keys.clear(); vi.clearAllMocks();
    vi.stubEnv('STRIPE_SECRET_KEY', 'synthetic'); vi.stubEnv('STRIPE_WEBHOOK_SECRET', 'synthetic');
    seam.stripe = { customers: { create: vi.fn(() => network(() => ({ id: 'cus_fixture' }))) },
      invoices: { create, retrieve, voidInvoice, finalizeInvoice: vi.fn(() => network(() => { invoice.status = 'open'; return invoice; })), sendInvoice: vi.fn(() => network(() => invoice)) },
      invoiceItems: { create: vi.fn(() => network(() => ({}))) },
      paymentIntents: { retrieve: vi.fn(() => network(() => ({ id: 'pi_fixture', status: 'succeeded' }))) },
      refunds: { create: refund }, webhooks: { constructEvent: (body: string) => JSON.parse(body) } };
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });
  async function fixture() {
    const db = getDb().client;
    const event = await db.event.create({ data: { name: 'Invoice fixture', slug: randomUUID(), startDate: now, endDate: now, totalCapacity: 2,
      ticketTypes: { create: { name: 'General', price: 1000, quantity: 2 } } }, include: { ticketTypes: true } });
    const order = await db.ticketOrder.create({ data: { requestKey: randomUUID(), eventId: event.id,
      purchaserFirstName: 'Test', purchaserLastName: 'Buyer', purchaserEmail: 'test@example.com', billingCompany: 'Test', billingContactName: 'Test Buyer', billingEmail: 'test@example.com', billingAddress: 'Test', amountCents: 2000, dueAt: now,
      invoice: { create: { number: randomUUID(), amountCents: 2000, dueAt: now } },
      registrations: { create: [0, 1].map(() => ({ eventId: event.id, ticketTypeId: event.ticketTypes[0].id, firstName: 'Test', lastName: 'Buyer', email: 'test@example.com', status: 'PENDING' as const, createdAt: now, inventoryExpiresAt: new Date(now.getTime() + 3600_000) })) } }, include: { invoice: true, registrations: true } });
    invoice = { id: `in_${order.id}`, status: 'draft', metadata: { ticketInvoiceId: order.invoice!.id }, payments: { data: [{ payment: { type: 'payment_intent', payment_intent: 'pi_fixture' } }] } };
    const send = () => sendInvoiceWithStripe(order.invoice!.id, event.id);
    const deliver = (type: string) => POST(new NextRequest('http://localhost/api/webhooks/stripe', { method: 'POST', headers: { 'stripe-signature': 'synthetic' }, body: JSON.stringify({ id: `evt_${type}_${order.id}`, type, data: { object: invoice } }) }));
    const snapshot = async () => ({ order: await db.ticketOrder.findUnique({ where: { id: order.id } }), invoice: await db.ticketInvoice.findUnique({ where: { id: order.invoice!.id } }),
      seats: await db.registration.findMany({ where: { ticketOrderId: order.id }, orderBy: { id: 'asc' } }),
      occupied: await db.registration.count({ where: occupyingInventoryWhere({ eventId: event.id }) }),
      audit: await db.auditLog.findMany({ where: { entityId: { in: [order.id, order.invoice!.id, ...order.registrations.map(r => r.id)] } }, orderBy: { id: 'asc' } }) });
    return { db, event, order, send, deliver, snapshot };
  }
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
  it.each(['invoice.voided', 'invoice.marked_uncollectible'])('%s releases seats once', async type => {
    const f = await fixture(); await f.send(); invoice.status = type === 'invoice.voided' ? 'void' : 'uncollectible';
    expect((await f.deliver(type)).status).toBe(200); const state = await f.snapshot();
    expect(state.order).toMatchObject({ paymentStatus: 'CANCELLED' }); expect(state.invoice).toMatchObject({ status: 'VOID' });
    for (const seat of state.seats) expect(seat).toMatchObject({ status: 'CANCELLED', inventoryExpiresAt: null, stripePaymentId: null });
    expect(state.occupied).toBe(0); expect(state.audit).toHaveLength(1);
    expect((await f.deliver(type)).status).toBe(200); expect(await f.snapshot()).toEqual(state); expect(voidInvoice).not.toHaveBeenCalled();
  });
  it('two concurrent sends produce one invoice and never void', async () => {
    const f = await fixture(); expect((await Promise.all([f.send(), f.send()])).every(r => 'data' in r)).toBe(true);
    expect([...keys]).toEqual([`conference-os-invoice-${f.order.invoice!.id}`]); expect(voidInvoice).not.toHaveBeenCalled();
    vi.setSystemTime(new Date(now.getTime() + 35 * 86400_000)); const state = await f.snapshot();
    expect(state.order).toMatchObject({ stripeInvoiceId: invoice.id, paymentStatus: 'PENDING' }); expect(state.invoice).toMatchObject({ status: 'OUTSTANDING' });
    expect(state.occupied).toBe(2); expect(state.audit).toEqual([]); for (const seat of state.seats) expect(seat.status).toBe('PENDING');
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
  it('provider failure retains the issuing hold and retry completes safely', async () => {
    const f = await fixture(); create.mockRejectedValueOnce(new Error('Synthetic unavailable'));
    expect(await f.send()).toEqual({ error: 'Failed to create Stripe invoice' });
    vi.setSystemTime(new Date(now.getTime() + 35 * 86400_000));
    expect(await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id })).toBe(0);
    expect((await f.snapshot()).occupied).toBe(2);
    expect(await cancelRegistration(f.order.registrations[0].id)).toEqual({ error: 'The Stripe invoice is still being issued. Retry sending it before cancelling.' });
    expect(await f.send()).toHaveProperty('data'); expect(voidInvoice).not.toHaveBeenCalled();
    expect(await markInvoicePaid(f.order.invoice!.id, f.event.id)).toEqual({ error: 'Stripe determines whether this invoice is paid.' });
  });
  it('organizer cancellation voids before releasing every invoice seat', async () => {
    const f = await fixture(); await f.send();
    voidInvoice.mockImplementationOnce(async () => { expect((await f.snapshot()).occupied).toBe(2); invoice.status = 'void'; return invoice; });
    expect(await cancelRegistration(f.order.registrations[0].id)).toHaveProperty('data');
    const state = await f.snapshot(); expect(state.occupied).toBe(0); expect(state.invoice).toMatchObject({ status: 'VOID' });
    expect(state.order).toMatchObject({ paymentStatus: 'CANCELLED' });
    for (const seat of state.seats) expect(seat).toMatchObject({ status: 'CANCELLED', inventoryExpiresAt: null });
  });
  it('payment winning the void race refuses local cancellation', async () => {
    const f = await fixture(); await f.send(); const before = await f.snapshot();
    voidInvoice.mockImplementationOnce(() => { invoice.status = 'paid'; throw new Error('Payment won'); });
    expect(await cancelRegistration(f.order.registrations[0].id)).toEqual({ error: 'This Stripe invoice is paid. Refund the payment instead of cancelling.' });
    expect(await f.snapshot()).toEqual(before);
  });
  it('unexpected non-pending seats reuse rejected-payment-refund once with an audit record', async () => {
    const f = await fixture(); await f.send();
    await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { status: 'CANCELLED' } });
    const before = await f.snapshot(); invoice.status = 'paid';
    for (let replay = 0; replay < 2; replay++) expect((await f.deliver('invoice.paid')).status).toBe(200);
    const state = await f.snapshot(); expect(state.order).toEqual(before.order); expect(state.seats).toEqual(before.seats); expect(state.invoice).toEqual(before.invoice);
    expect(state.occupied).toBe(0); expect(state.audit).toEqual([expect.objectContaining({ action: 'invoice.payment_rejected', diff: { refundStatus: 'succeeded' } })]);
    expect(refund).toHaveBeenCalledTimes(1);
    expect(await f.db.pendingRefund.count({ where: { eventId: f.event.id } })).toBe(0);
    expect(await f.db.domainEvent.findFirstOrThrow({ where: { eventId: f.event.id } })).toMatchObject({ payload: expect.objectContaining({ refundStatus: 'succeeded' }) });
  });

  it('invoice registrations cannot enter card checkout or be expired by a checkout webhook', async () => {
    const f = await fixture(); await f.send(); const before = await f.snapshot();
    const response = await GET(new NextRequest(`http://localhost/api/checkout?registrationId=${f.order.registrations[0].id}&eventSlug=${f.event.slug}`));
    expect(new URL(response.headers.get('location')!).searchParams.get('error')).toBe('Use the invoice to pay for this registration. (ERR_REG_002)');
    expect((await POST(new NextRequest('http://localhost/api/webhooks/stripe', { method: 'POST', headers: { 'stripe-signature': 'synthetic' }, body: JSON.stringify({ type: 'checkout.session.expired', data: { object: { id: 'cs_fixture', metadata: { registrationId: f.order.registrations[0].id } } } }) }))).status).toBe(200);
    expect(await f.snapshot()).toEqual(before);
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
  it('event deletion voids open invoices before deleting their registrations', async () => {
    const f = await fixture(); await f.send();
    voidInvoice.mockImplementationOnce(async () => { expect((await f.snapshot()).occupied).toBe(2); invoice.status = 'void'; return invoice; });
    expect(await deleteEvent(f.event.id)).toEqual({ ok: true }); expect(voidInvoice).toHaveBeenCalledTimes(1);
    expect(await f.db.event.findUnique({ where: { id: f.event.id } })).toBeNull(); expect((await f.snapshot()).seats).toEqual([]);
  });

}, { runChild: input => new Promise(resolve => execFile('setsid', [input.command, ...input.args], { cwd: input.cwd, env: input.env, timeout: input.timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => resolve({ code: error ? 1 : 0, stdout, stderr, timedOut: Boolean(error?.killed) }))) });
