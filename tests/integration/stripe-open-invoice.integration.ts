/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { Prisma, type PrismaClient } from '@prisma/client';
import { NextRequest } from 'next/server';
import { describeWithPostgres } from '../helpers/postgres-harness';
import { cleanupExpiredPendingRegistrationsWithClient, occupyingInventoryWhere, runInventoryTransactionWithClient } from '@/app/(public)/events/[eventSlug]/register/inventory-core';
const seam = vi.hoisted(() => ({ db: undefined as PrismaClient | undefined, stripe: {} as Record<string, unknown>, indexScans: false }));
const transaction = new AsyncLocalStorage<boolean>();
function signal() { let open!: () => void; const wait = new Promise<void>(resolve => { open = resolve; }); return { wait, open }; }
vi.mock('@/lib/db', () => ({ get prisma() { return seam.db; } }));
vi.mock('@/lib/stripe', () => ({ get stripe() { return seam.stripe; }, getStripe: () => seam.stripe }));
vi.mock('next/cache', () => ({ revalidateTag: vi.fn(), revalidatePath: vi.fn() }));
vi.mock('@/lib/event-permission', () => ({ requireEventPermission: async () => 'organizer', requireSiteAdmin: async () => 'organizer' }));
vi.mock('@/lib/integrations/slack-notifications', () => ({ notifySlackRegistrationConfirmed: vi.fn() }));
vi.mock('@/lib/integrations/discord-notifications', () => ({ notifyDiscordRegistrationConfirmed: vi.fn() }));
vi.mock('@/app/(public)/events/[eventSlug]/register/inventory', async importOriginal => ({
  ...await importOriginal<typeof import('@/app/(public)/events/[eventSlug]/register/inventory')>(),
  runInventoryTransaction: (work: (tx: Prisma.TransactionClient) => Promise<unknown>) => runInventoryTransactionWithClient(seam.db!, async tx => { if (seam.indexScans) await tx.$executeRaw`SET LOCAL enable_seqscan = off`; return transaction.run(true, () => work(tx)); }),
}));
import { sendInvoiceWithStripe, cancelRegistration, markInvoicePaid } from '@/app/(admin)/organizer/events/[slug]/tickets/actions/registrations';
import { deleteEvent } from '@/app/(admin)/organizer/events/[slug]/settings/actions/lifecycle';
import { GET } from '@/app/api/checkout/route';
import { activePendingInventorySql } from '@/lib/ticketing/inventory-sql';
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
    seam.db = getDb().client; seam.indexScans = false; keys.clear(); vi.clearAllMocks();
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
      expect(create).not.toHaveBeenCalled(); expect(voidInvoice).not.toHaveBeenCalled(); expect(refund).not.toHaveBeenCalled();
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
