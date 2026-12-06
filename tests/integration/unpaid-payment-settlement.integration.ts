/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';
import type { Prisma, PrismaClient } from '@prisma/client';
import { NextRequest } from 'next/server';
import { describeWithPostgres } from '../helpers/postgres-harness';
import { createRegistrationInInventoryTransaction, cleanupExpiredPendingRegistrationsWithClient, occupyingInventoryWhere, runInventoryTransactionWithClient } from '@/app/(public)/events/[eventSlug]/register/inventory-core';
const seam = vi.hoisted(() => ({ attempts: 0, client: undefined as PrismaClient | undefined,
  barrier: undefined as ((tx: Prisma.TransactionClient) => Promise<void>) | undefined,
  beforeCommit: undefined as (() => Promise<void>) | undefined,
  sendInvoice: vi.fn(), voidInvoice: vi.fn(), listDisputes: vi.fn(),
  refundGate: undefined as (() => Promise<void>) | undefined,
  refundStatus: 'succeeded', refundKeys: new Set<string>(), refundCalls: 0, throwRefund: false,
  retrieveIntent: vi.fn(), retrieveCharge: vi.fn(), retrieveDispute: vi.fn(), finalizeInvoice: vi.fn(), createInvoice: vi.fn(), retrieveInvoice: vi.fn(), invoicePayments: vi.fn(), retrieveSession: vi.fn(), createSession: vi.fn(), expireCalls: [] as string[],
  expireSession: undefined as (() => Promise<void>) | undefined,
  refunds: new Map<string, { id: string; status: string }>(), }));
vi.mock('@/lib/db', () => ({ get prisma() { return seam.client; } }));
vi.mock('@/lib/stripe', () => { const provider = {
  paymentIntents: { retrieve: seam.retrieveIntent },
  charges: { retrieve: seam.retrieveCharge }, disputes: { retrieve: seam.retrieveDispute, list: seam.listDisputes },
  customers: { create: async () => ({ id: 'cus_test' }) },
  invoiceItems: { create: async () => ({ id: 'ii_test' }) },
  invoices: { finalizeInvoice: seam.finalizeInvoice, create: seam.createInvoice, retrieve: seam.retrieveInvoice, sendInvoice: seam.sendInvoice, voidInvoice: seam.voidInvoice },
  invoicePayments: { list: seam.invoicePayments },
  checkout: { sessions: { create: seam.createSession, retrieve: seam.retrieveSession, expire: async (id: string) => { seam.expireCalls.push(id); await seam.expireSession?.(); return { status: 'expired' }; } } },
  webhooks: { constructEvent: (body: string) => JSON.parse(body) },
  refunds: { create: async (_params: unknown, options: { idempotencyKey: string }) => { seam.refundCalls++; seam.refundKeys.add(options.idempotencyKey);
      await seam.refundGate?.();
      if (seam.throwRefund) { seam.throwRefund = false; throw new Error('synthetic outage'); }
      // Simulate the provider's durable idempotency contract, never its network.
      if (!seam.refunds.has(options.idempotencyKey)) seam.refunds.set(options.idempotencyKey, { id: `re_${randomUUID()}`, status: seam.refundStatus });
      return seam.refunds.get(options.idempotencyKey); },
    retrieve: async (id: string) => [...seam.refunds.values()].find(refund => refund.id === id), }, }; return { stripe: provider, getStripe: () => provider }; });
vi.mock('next/cache', () => ({ revalidateTag: vi.fn(), revalidatePath: vi.fn() }));
vi.mock('@/lib/event-permission', () => ({ requireEventPermission: async () => 'organizer' }));
vi.mock('@/lib/integrations/slack-notifications', () => ({ notifySlackRegistrationConfirmed: vi.fn(), retryFailedSlackRegistrationConfirmation: vi.fn() }));
vi.mock('@/lib/integrations/discord-notifications', () => ({ notifyDiscordRegistrationConfirmed: vi.fn(), retryFailedDiscordRegistrationConfirmation: vi.fn() }));
vi.mock('@/app/(public)/events/[eventSlug]/register/inventory', async importOriginal => ({
  ...await importOriginal<typeof import('@/app/(public)/events/[eventSlug]/register/inventory')>(),
  runInventoryTransaction: async (operation: (tx: Prisma.TransactionClient) => Promise<unknown>) => {
    let first = true; return runInventoryTransactionWithClient(seam.client!, async tx => { seam.attempts++;
      if (first && seam.barrier) { first = false; await seam.barrier(tx); }
      const result = await operation(tx); await seam.beforeCommit?.(); return result; }); }, }));
import { expiredTicketHolds } from '@/inngest/expired-ticket-holds';
import { createPrismaPaymentStateStore } from '@/lib/registration-payment-state';
import { effectiveInventoryExpiresAt } from '@/lib/ticketing/inventory-policy';
import { activePendingInventorySql } from '@/lib/ticketing/inventory-sql';
import { GET } from '@/app/api/checkout/group/route';
import { POST } from '@/app/api/webhooks/stripe/route';
import { updateDemoMode } from '@/app/(admin)/organizer/events/[slug]/settings/actions/lifecycle';
import { markInvoicePaid, sendInvoiceWithStripe } from '@/app/(admin)/organizer/events/[slug]/tickets/actions/registrations';
function signal() {
  let open!: () => void;
  const wait = new Promise<void>(resolve => { open = resolve; });
  return { wait, open }; }
type Sweep = { fn: (context: { step: { run: (id: string, work: () => Promise<unknown>) => Promise<unknown> } }) => Promise<unknown> };
describeWithPostgres('late captured payment settlement (#524)', getDb => {
  beforeEach(() => { seam.beforeCommit = undefined; seam.sendInvoice.mockReset().mockImplementation(() => seam.retrieveInvoice()); seam.voidInvoice.mockReset(); });
  beforeEach(() => { seam.createInvoice.mockReset().mockResolvedValue({ id: 'in_test' }); seam.retrieveSession.mockReset().mockResolvedValue({ status: 'open' }); seam.createSession.mockReset(); seam.expireCalls = []; seam.refundKeys.clear(); seam.refundGate = undefined; seam.client = getDb().client; seam.barrier = undefined; seam.refundStatus = 'succeeded'; seam.refunds.clear(); seam.refundCalls = 0; seam.throwRefund = false; seam.expireSession = undefined; process.env.STRIPE_SECRET_KEY = 'synthetic'; process.env.STRIPE_WEBHOOK_SECRET = 'synthetic'; });
  async function fixture(capacity = 2, invoice = false, discounted = false) {
    const db = getDb().client, now = new Date();
    const event = await db.event.create({ data: { name: 'Settlement', slug: randomUUID(), startDate: now, endDate: now, totalCapacity: capacity,
      ticketTypes: { create: { name: 'General', price: 1000, quantity: capacity } } }, include: { ticketTypes: true } });
    const ticketTypeId = event.ticketTypes[0].id;
    const discount = discounted ? await db.discountCode.create({ data: { eventId: event.id, code: `LAST-${randomUUID()}`, maxUses: 1, discountPercent: 10 } }) : null;
    const ticketOrder = invoice ? await db.ticketOrder.create({ data: { requestKey: randomUUID(), eventId: event.id,
      purchaserFirstName: 'Test', purchaserLastName: 'Buyer', purchaserEmail: 'test@example.com', billingCompany: 'Test', billingContactName: 'Test Buyer', billingEmail: 'test@example.com', billingAddress: 'Test', amountCents: 2000, dueAt: now,
      invoice: { create: { number: randomUUID(), amountCents: 2000, dueAt: now } } }, include: { invoice: true } }) : null;
    const order = await db.groupOrder.create({ data: { requestKey: randomUUID(), eventId: event.id, ticketTypeId,
      purchaserFirstName: 'Test', purchaserLastName: 'Buyer', purchaserEmail: 'test@example.com', quantity: 2, unitPriceCents: 1000, amountCents: 2000,
      paymentMethod: invoice ? 'INVOICE' : 'STRIPE', claimExpiresAt: now, ticketOrderId: ticketOrder?.id } });
    for (let index = 0; index < 2; index++) await db.registration.create({ data: { eventId: event.id, ticketTypeId,
      firstName: 'Test', lastName: 'Seat', email: 'test@example.com', status: 'PENDING', createdAt: new Date(now.getTime() - 3600_000), inventoryExpiresAt: new Date(now.getTime() - 1),
      discountCodeId: discount?.id, ticketOrderId: ticketOrder?.id, groupSeat: { create: { groupOrderId: order.id } } } });
    const webhook = () => POST(new NextRequest('http://localhost/api/webhooks/stripe', { method: 'POST', headers: { 'stripe-signature': 'synthetic' }, body: JSON.stringify({ type: 'checkout.session.completed', data: { object: { id: `cs_${order.id}`, payment_intent: `pi_${order.id}`, payment_status: 'paid', amount_total: 2000, metadata: { groupOrderId: order.id, eventId: event.id }, } } }) }));
    return { db, event, order, ticketOrder, webhook }; }
  async function singleFixture(capacity = 2) {
    const f = await fixture(capacity, false, true), seats = await f.db.registration.findMany({ where: { eventId: f.event.id } });
    await f.db.groupSeat.deleteMany({ where: { groupOrderId: f.order.id } });
    await f.db.registration.delete({ where: { id: seats[1].id } });
    const webhook = () => POST(new NextRequest('http://localhost/api/webhooks/stripe', { method: 'POST', headers: { 'stripe-signature': 'synthetic' }, body: JSON.stringify({ type: 'checkout.session.completed', data: { object: { id: 'cs_single', payment_intent: 'pi_single', payment_status: 'paid', amount_total: 1000, metadata: { registrationId: seats[0].id, eventId: f.event.id } } } }) }));
    return { ...f, seats, webhook }; }
  async function assertSettlement(f: Awaited<ReturnType<typeof fixture>>, success: boolean) {
    const order = await f.db.groupOrder.findUniqueOrThrow({ where: { id: f.order.id } });
    expect(order).toMatchObject({ status: success ? 'ACTIVE' : 'CANCELLED' });
    if (success) expect(order.paymentStatus).toBe('PAID'); else expect(order.paymentStatus).not.toBe('PAID');
    const seats = await f.db.registration.findMany({ where: { eventId: f.event.id } });
    expect(seats.map(seat => seat.status)).toEqual(success ? ['GROUP_RESERVED', 'GROUP_RESERVED'] : ['CANCELLED', 'CANCELLED']);
    expect(seam.refunds.size).toBe(success ? 0 : 1); }
  it.each([2, 1])('settles swept seats with capacity %i and repeated deliveries', async capacity => {
    const f = await fixture(capacity);     await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id });
    for (let retry = 0; retry < 3; retry++) expect((await f.webhook()).status).toBe(200);
    await assertSettlement(f, capacity === 2);
    expect(seam.refundCalls).toBe(capacity === 2 ? 0 : 1); });
  it.each([2, 1])('serializes two simultaneous webhook deliveries with capacity %i', async capacity => {
    const f = await fixture(capacity);     await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id });
    let arrivals = 0;
    const { wait: gate, open: release } = signal();
    seam.barrier = async tx => { await tx.groupOrder.findUniqueOrThrow({ where: { id: f.order.id } }); if (++arrivals === 2) release(); await gate; };
    const responses = await Promise.all([f.webhook(), f.webhook()]);
    expect(responses.map(response => response.status)).toEqual([200, 200]);
    await assertSettlement(f, capacity === 2); });
  it.each([2, 1])('retries the webhook snapshot when the sweep wins with capacity %i', async capacity => {
    const f = await fixture(capacity);
    const { wait: snapshot, open: observed } = signal(), { wait: cancelled, open: release } = signal();
    seam.barrier = async tx => {
      await tx.registration.findMany({ where: { eventId: f.event.id } }); observed(); await cancelled; };
    const responses = await Promise.all([f.webhook(), (async () => {
      await snapshot; const sweep = getDb().newClient();
      try { expect(await cleanupExpiredPendingRegistrationsWithClient(sweep, { eventId: f.event.id })).toBe(2); }
      finally { release(); await sweep.$disconnect(); }
    })()]);
    expect(responses[0].status).toBe(200);
    await assertSettlement(f, capacity === 2); });
  it.each(['pending', 'failed'])('keeps %s refund reconciliation durable across webhook retries', async status => {
    const f = await fixture(1);     await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id });
    seam.refundStatus = status;
    for (let retry = 0; retry < 2; retry++) expect((await f.webhook()).status).toBe(200);
    await assertSettlement(f, false);
    expect(await f.db.pendingRefund.findMany({ where: { subjectId: f.order.id } })).toEqual([expect.objectContaining({ status: status.toUpperCase() })]);
    const activity = await f.db.domainEvent.findFirstOrThrow({ where: { eventId: f.event.id } });
    expect((activity.payload as Record<string, unknown>).summary).toBe(status === 'pending'
      ? 'Captured payment not confirmed: group order is CANCELLED (refund pending)'
      : 'Captured payment not confirmed: group order is CANCELLED (REFUND FAILED — manual reconciliation required)'); });
  it('recovers an uncreated refund attempt and makes subsequent retries a no-op', async () => {
    const f = await fixture(1);     await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id });
    seam.throwRefund = true;
    expect((await f.webhook()).status).toBe(200);
    expect(await f.db.pendingRefund.findMany({ where: { subjectId: f.order.id } })).toEqual([expect.objectContaining({ status: 'FAILED' })]);
    expect((await f.webhook()).status).toBe(200);
    expect((await f.webhook()).status).toBe(200);
    expect(seam.refundCalls).toBe(2);
    expect(await f.db.pendingRefund.findMany({ where: { subjectId: f.order.id } })).toEqual([expect.objectContaining({ status: 'SUCCEEDED', lastError: null })]);
    const activity = await f.db.domainEvent.findFirstOrThrow({ where: { eventId: f.event.id } });
    expect((activity.payload as Record<string, unknown>).summary).toBe('Captured payment not confirmed: group order is CANCELLED (refunded)');
    expect(activity.payload).toMatchObject({ reason: 'inventory_reassigned' }); });
  it('updates the full organizer summary when an uncertain refund attempt becomes pending', async () => {
    const f = await fixture(1);     await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id });
    seam.throwRefund = true;
    expect((await f.webhook()).status).toBe(200);
    seam.refundStatus = 'pending';
    expect((await f.webhook()).status).toBe(200);
    const activity = await f.db.domainEvent.findFirstOrThrow({ where: { eventId: f.event.id } });
    expect(activity.payload).toMatchObject({ code: 'ERR_PAY_LOG_CAPTURED_PAYMENT_REJECTED', refundStatus: 'pending', summary: 'Captured payment not confirmed: group order is CANCELLED (refund pending)' });
  });
  it('acknowledges a refund resolved by its lifecycle webhook without requesting it again', async () => {
    const f = await fixture(1);     await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id });
    seam.refundStatus = 'pending';
    expect((await f.webhook()).status).toBe(200);
    const refund = [...seam.refunds.values()][0];
    await createPrismaPaymentStateStore().resolvePendingRefund({ stripeRefundId: refund.id, status: 'SUCCEEDED' });
    expect((await f.webhook()).status).toBe(200);
    expect(seam.refundCalls).toBe(1); });
  it('keeps organizer-revoked seats cancelled despite available capacity', async () => {
    const f = await fixture(2);
    await f.db.groupSeat.updateMany({ where: { groupOrderId: f.order.id }, data: { revokedAt: new Date() } });
    await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id });
    expect((await f.webhook()).status).toBe(200);
    await assertSettlement(f, false); });
  it('refunds the whole captured group when the released discount cannot cover every seat', async () => {
    const f = await fixture(2, false, true);     await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id });
    expect((await f.webhook()).status).toBe(200);
    await assertSettlement(f, false); });
  it.each([2, 1])('rechecks all invoice seats at organizer settlement with capacity %i', async capacity => {
    const f = await fixture(capacity, true);     await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id });
    const result = await markInvoicePaid(f.ticketOrder!.invoice!.id, f.event.id);
    if (capacity === 2) {
      expect(result).toHaveProperty('data');
      expect(await markInvoicePaid(f.ticketOrder!.invoice!.id, f.event.id)).toHaveProperty('data.alreadyPaid', true);
    } else expect(result).toEqual({ error: '"General" is sold out' });
    expect(await f.db.ticketInvoice.findUnique({ where: { id: f.ticketOrder!.invoice!.id } })).toMatchObject({ status: capacity === 2 ? 'PAID' : 'OUTSTANDING' });
    expect((await f.db.registration.findMany({ where: { eventId: f.event.id } })).map(row => row.status)).toEqual(capacity === 2 ? ['GROUP_RESERVED', 'GROUP_RESERVED'] : ['CANCELLED', 'CANCELLED']);
    expect(seam.refunds.size).toBe(0); });
  it.each([true, false])('settles a single invoice only when capacity is available: %s', async available => {
    const f = await fixture(2, true);
    await f.db.groupSeat.deleteMany({ where: { groupOrderId: f.order.id } });
    await f.db.groupOrder.delete({ where: { id: f.order.id } });
    const registrations = await f.db.registration.findMany({ where: { eventId: f.event.id } });
    await f.db.registration.delete({ where: { id: registrations[1].id } });
    await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id });
    if (!available) await f.db.event.update({ where: { id: f.event.id }, data: { totalCapacity: 0 } });
    const result = await markInvoicePaid(f.ticketOrder!.invoice!.id, f.event.id);
    if (available) expect(result).toHaveProperty('data');
    else expect(result).toEqual({ error: 'This event has reached its total capacity' });
    expect(await f.db.registration.findUnique({ where: { id: registrations[0].id } })).toMatchObject({ status: available ? 'CONFIRMED' : 'CANCELLED' });
    expect(await f.db.ticketInvoice.findUnique({ where: { id: f.ticketOrder!.invoice!.id } })).toMatchObject({ status: available ? 'PAID' : 'OUTSTANDING' });
    expect(seam.refunds.size).toBe(0); });
  it.each([false, true])('rechecks a released single-use discount after another buyer consumes it; invoice=%s (#524)', async invoice => {
    const f = await fixture(3, invoice, true), seats = await f.db.registration.findMany({ where: { eventId: f.event.id } });
    if (invoice) {
      await f.db.groupSeat.deleteMany({ where: { groupOrderId: f.order.id } });
      await f.db.groupOrder.delete({ where: { id: f.order.id } });
      await f.db.registration.delete({ where: { id: seats[1].id } });
    } else await f.db.registration.update({ where: { id: seats[1].id }, data: { discountCodeId: null } });
    await runInventoryTransactionWithClient(f.db, tx => cleanupExpiredPendingRegistrationsWithClient(tx, { eventId: f.event.id }));
    const buyer = await runInventoryTransactionWithClient(f.db, tx => createRegistrationInInventoryTransaction(tx, { data: {
      eventId: f.event.id, ticketTypeId: seats[0].ticketTypeId, discountCodeId: seats[0].discountCodeId,
      firstName: 'Next', lastName: 'Buyer', email: 'next@example.com', status: 'CONFIRMED', } }));
    for (let retry = 0; retry < 2; retry++) {
      if (invoice) expect(await markInvoicePaid(f.ticketOrder!.invoice!.id, f.event.id)).toEqual({ error: 'This discount code has reached its usage limit' });
      else expect((await f.webhook()).status).toBe(200); }
    expect(await f.db.registration.findUnique({ where: { id: seats[0].id } })).toMatchObject({ status: 'CANCELLED' });
    expect(await f.db.registration.findUnique({ where: { id: buyer.id } })).toMatchObject({ status: 'CONFIRMED' });
    expect(await f.db.registration.count({ where: { discountCodeId: seats[0].discountCodeId, status: 'CONFIRMED' } })).toBe(1);
    if (invoice) expect(await f.db.ticketInvoice.findUnique({ where: { id: f.ticketOrder!.invoice!.id } })).toMatchObject({ status: 'OUTSTANDING' });
    else expect(await f.db.groupOrder.findUnique({ where: { id: f.order.id } })).toMatchObject({ status: 'CANCELLED' });
    expect(seam.refunds.size).toBe(invoice ? 0 : 1); });
  it('bounds a multi-event sweep while a buyer and payment race its serializable writes (#524)', async () => {
    const f = await fixture(2), paid = await fixture(2);
    let paymentOverlappedSweep = false, paidPaused = false;
    const { wait: paidSweeping, open: paidEntered } = signal(), { wait: paymentRead, open: releasePaid } = signal();
    seam.barrier = async tx => {
      const seats = await tx.registration.findMany({ where: { eventId: paid.event.id } });
      expect(seats.map(seat => seat.status)).toEqual(['PENDING', 'PENDING']);
      paymentOverlappedSweep = paidPaused; releasePaid(); };
    const untouched = await fixture(2);
    await untouched.db.registration.updateMany({ where: { eventId: untouched.event.id }, data: { status: 'CONFIRMED' } });
    const { wait: sweeping, open: observed } = signal(), { wait: buyerRead, open: release } = signal();
    const scopes: string[] = [];
    let paused = false;
    seam.client = f.db.$extends({ query: { event: { findMany: async ({ args, query }) => { expect(args.take).toBe(100); return query(args); } },
      registration: { updateMany: async ({ args, query }) => {
        if (args.where?.OR) { expect(typeof args.where.eventId).toBe('string'); scopes.push(args.where.eventId as string); }
        const result = await query(args);
        if (args.where?.eventId === paid.event.id && !paidPaused) { paidPaused = true; paidEntered(); await paymentRead; }
        if (args.where?.eventId === f.event.id && !paused) { paused = true; observed(); await buyerRead; }
        return result;
      } }, } }) as unknown as PrismaClient;
    let first = true;
    const outcomes = await Promise.all([ (expiredTicketHolds as unknown as Sweep).fn({ step: { run: async (_id, work) => work() } }),
      (async () => {
        await sweeping;
        return runInventoryTransactionWithClient(f.db, async tx => {
          if (first) { first = false; await tx.registration.findMany({ where: { eventId: f.event.id } }); release(); }
          return createRegistrationInInventoryTransaction(tx, { data: { eventId: f.event.id, ticketTypeId: f.order.ticketTypeId,
            firstName: 'Next', lastName: 'Buyer', email: 'next@example.com', status: 'CONFIRMED' } }); });
      })(), (async () => { await paidSweeping; return paid.webhook(); })(), ]);
    expect(outcomes[2].status).toBe(200);
    expect(scopes).toEqual(expect.arrayContaining([f.event.id, paid.event.id, untouched.event.id]));
    expect(await f.db.registration.count({ where: { eventId: f.event.id, status: 'CANCELLED' } })).toBe(2);
    expect(await f.db.registration.count({ where: { eventId: f.event.id, status: 'CONFIRMED' } })).toBe(1);
    expect(paymentOverlappedSweep).toBe(true);
    seam.barrier = undefined; expect((await paid.webhook()).status).toBe(200);
    await assertSettlement(paid, true);
    expect(seam.refundCalls).toBe(0);
    expect(await f.db.registration.count({ where: { eventId: untouched.event.id, status: 'CONFIRMED' } })).toBe(2); });
  it('cannot expire an order while a concurrently linked checkout remains payable (#524)', async () => {
    const f = await fixture(2);
    let linked = false, closed = false;
    seam.expireSession = async () => { closed = true; };
    seam.client = f.db.$extends({ query: { groupOrder: { findUnique: async ({ args, query }) => {
      const snapshot = await query(args);
      if (!linked) { linked = true; await f.db.groupOrder.update({ where: { id: f.order.id }, data: { stripeCheckoutSessionId: 'cs_linked' } }); }
      return snapshot;
    } } } }) as unknown as PrismaClient;
    const request = () => new NextRequest(`http://localhost/api/checkout/group?order=${f.order.accessToken}&eventSlug=${f.event.slug}`);
    await GET(request());
    expect(closed).toBe(false);
    expect(await f.db.groupOrder.findUnique({ where: { id: f.order.id } })).toMatchObject({ status: 'PENDING' });
    await GET(request());
    expect(closed).toBe(true);
    expect(await f.db.groupOrder.findUnique({ where: { id: f.order.id } })).toMatchObject({ status: 'EXPIRED' });
    expect(await f.db.registration.count({ where: { eventId: f.event.id, status: 'CANCELLED' } })).toBe(2); });
  it('keeps all seats paid when capture wins the provider expiration race (#524)', async () => {
    const f = await fixture(2);
    await f.db.groupOrder.update({ where: { id: f.order.id }, data: { stripeCheckoutSessionId: `cs_${f.order.id}` } });
    seam.expireSession = async () => { expect((await f.webhook()).status).toBe(200); throw new Error('Session already completed'); };
    const request = () => new NextRequest(`http://localhost/api/checkout/group?order=${f.order.accessToken}&eventSlug=${f.event.slug}`);
    for (let retry = 0; retry < 2; retry++) { const response = await GET(request()); expect(response.status).toBe(307); expect(new URL(response.headers.get('location')!).searchParams.get('order')).toBe(f.order.accessToken); }
    expect(seam.retrieveSession.mock.calls).toEqual([[`cs_${f.order.id}`], [`cs_${f.order.id}`]]); expect(seam.expireCalls).toEqual([`cs_${f.order.id}`]);
    expect(seam.createSession).not.toHaveBeenCalled(); expect(seam.refundCalls).toBe(0);
    await assertSettlement(f, true); });
  it.each([2, 1])('recovers an initially EXPIRED checkout race with capacity %i (#524)', async capacity => {
    const f = await fixture(capacity), sessionId = `cs_${f.order.id}`;
    await f.db.groupOrder.update({ where: { id: f.order.id }, data: { status: 'EXPIRED', paymentStatus: 'EXPIRED', stripeCheckoutSessionId: sessionId } });
    await f.db.registration.updateMany({ where: { eventId: f.event.id }, data: { status: 'CANCELLED' } });
    seam.expireSession = async () => { expect((await f.webhook()).status).toBe(200); seam.retrieveSession.mockResolvedValue({ status: 'complete', payment_status: 'paid' }); throw new Error('Session completed'); };
    for (let retry = 0; retry < 2; retry++) {
      const response = await GET(new NextRequest(`http://localhost/api/checkout/group?order=${f.order.accessToken}&eventSlug=${f.event.slug}`)), location = new URL(response.headers.get('location')!);
      expect(response.status).toBe(307); expect(location.searchParams.get('order')).toBe(capacity === 2 ? f.order.accessToken : null);
      expect(location.searchParams.get('error')).toBe(capacity === 2 ? null : retry === 0 ? 'Could not start group checkout' : 'This group order can no longer be paid');
      expect((await f.webhook()).status).toBe(200); await assertSettlement(f, capacity === 2);
    }
    expect(seam.retrieveSession.mock.calls).toEqual([[sessionId], [sessionId]]); expect(seam.expireCalls).toEqual([sessionId]);
    expect(seam.createSession).not.toHaveBeenCalled(); expect(seam.refundCalls).toBe(capacity === 2 ? 0 : 1);
    expect([...seam.refundKeys]).toEqual(capacity === 2 ? [] : [`conference-os-refund-group-order-${f.order.id}`]);
  });
  it('recounts an active single-card hold when expiry lets a competing buyer commit first (#524)', async () => {
    const f = await singleFixture(1);
    // Separate primary-key pages avoid accidental predicate conflicts from tiny-table scans.
    await f.db.registration.createMany({ data: Array.from({ length: 1000 }, (_, i) => ({ id: `padding-${i}`, eventId: f.event.id, ticketTypeId: f.order.ticketTypeId, firstName: 'Padding', lastName: 'Fixture', email: 'fixture@example.com', status: 'CANCELLED' as const })) });
    seam.barrier = async tx => { await tx.$executeRaw`SET LOCAL enable_seqscan = off`; };
    const now = new Date(), expires = new Date(now.getTime() + 1000);
    await f.db.registration.update({ where: { id: f.seats[0].id }, data: { createdAt: now, inventoryExpiresAt: expires } });
    let paused = false;
    const { wait: writing, open: entered } = signal(), { wait: gate, open: release } = signal();
    seam.client = f.db.$extends({ query: { registration: { update: async ({ args, query }) => {
      if (!paused && args.where.id === f.seats[0].id && args.data.status === 'CONFIRMED') { paused = true; entered(); await gate; }
      return query(args);
    } } } }) as unknown as PrismaClient;
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(now);
    const delivery = f.webhook();
    try {
      await writing; vi.setSystemTime(expires);
      const buyer = await runInventoryTransactionWithClient(f.db, tx => createRegistrationInInventoryTransaction(tx, { data: {
        id: 'zz-competing-buyer', eventId: f.event.id, ticketTypeId: f.order.ticketTypeId, firstName: 'Next', lastName: 'Buyer', email: 'next@example.com', status: 'CONFIRMED',
      } }));
      release(); expect((await delivery).status).toBe(200);
      expect(await f.db.registration.count({ where: { eventId: f.event.id, status: 'CONFIRMED' } })).toBe(1);
      expect(await f.db.registration.findUnique({ where: { id: buyer.id } })).toMatchObject({ status: 'CONFIRMED' });
      expect(await f.db.registration.findUnique({ where: { id: f.seats[0].id } })).toMatchObject({ status: 'CANCELLED', stripePaymentId: 'pi_single' });
      expect((await f.webhook()).status).toBe(200); expect(seam.refundCalls).toBe(1); expect(seam.refunds.size).toBe(1);
      expect(await f.db.domainEvent.findFirstOrThrow({ where: { eventId: f.event.id } })).toMatchObject({ payload: expect.objectContaining({ reason: 'inventory_reassigned', refundStatus: 'succeeded' }) });
    } finally { release(); await delivery; vi.useRealTimers(); } });
  it.each(['card', 'invoice'].flatMap(method => ['ticket', 'event'].map(limit => ({ method, limit }))))('recounts active $method holds across expiry against $limit capacity (#524)', async ({ method, limit }) => {
    const f = await fixture(2, method === 'invoice'), now = new Date(), expires = new Date(now.getTime() + 1000);
    if (limit === 'event') await f.db.ticketType.update({ where: { id: f.order.ticketTypeId }, data: { quantity: 10 } });
    else await f.db.event.update({ where: { id: f.event.id }, data: { totalCapacity: 10 } });
    await f.db.registration.updateMany({ where: { eventId: f.event.id }, data: { createdAt: now, inventoryExpiresAt: expires } });
    const seats = await f.db.registration.findMany({ where: { eventId: f.event.id } }), ids = seats.map(seat => seat.id);
    // Keep the new buyer off the seats' primary-key pages; force occupancy index predicates.
    await f.db.registration.createMany({ data: Array.from({ length: 1000 }, (_, i) => ({ id: `padding-${f.order.id}-${i}`, eventId: f.event.id, ticketTypeId: f.order.ticketTypeId, firstName: 'Padding', lastName: 'Fixture', email: 'fixture@example.com', status: 'CANCELLED' as const })) });
    seam.barrier = async tx => { await tx.$executeRaw`SET LOCAL enable_seqscan = off`; };
    let paused = false;
    const writing = signal(), gate = signal();
    seam.client = f.db.$extends({ query: { registration: { update: async ({ args, query }) => {
      if (!paused && ids.includes(args.where.id!) && ['CONFIRMED', 'GROUP_RESERVED'].includes(args.data.status as string)) { paused = true; writing.open(); await gate.wait; }
      return query(args);
    } } } }) as unknown as PrismaClient;
    const settle = async () => method === 'card' ? { status: (await f.webhook()).status } : markInvoicePaid(f.ticketOrder!.invoice!.id, f.event.id);
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(now); seam.attempts = 0;
    const delivery = settle();
    try {
      await Promise.race([writing.wait, delivery.then(() => { throw new Error('Settlement did not reach the active-hold barrier'); })]);
      expect(seam.attempts).toBe(1); vi.setSystemTime(new Date(expires.getTime() + 1));
      const buyer = await runInventoryTransactionWithClient(f.db, async tx => {
        await tx.$executeRaw`SET LOCAL enable_seqscan = off`;
        // Use the authoritative purchase predicates without a sweep writing the held rows.
        expect(await tx.registration.count({ where: occupyingInventoryWhere({ ticketTypeId: f.order.ticketTypeId }) })).toBe(0);
        expect(await tx.registration.count({ where: occupyingInventoryWhere({ eventId: f.event.id }) })).toBe(0);
        return tx.registration.create({ data: { id: `zz-buyer-${f.order.id}`, eventId: f.event.id, ticketTypeId: f.order.ticketTypeId, firstName: 'Next', lastName: 'Buyer', email: 'next@example.com', status: 'CONFIRMED' } });
      });
      gate.open();
      const expected = method === 'card' ? { status: 200 } : { error: limit === 'ticket' ? '"General" is sold out' : 'This event has reached its total capacity' };
      expect(await delivery).toEqual(expected); expect(seam.attempts).toBeGreaterThan(1);
      for (let retry = 0; retry < 2; retry++) expect(await settle()).toEqual(expected);
      expect(await f.db.registration.findUnique({ where: { id: buyer.id } })).toMatchObject({ status: 'CONFIRMED' });
      expect(await f.db.registration.count({ where: { id: { in: ids }, status: 'CANCELLED' } })).toBe(2);
      expect(await f.db.groupOrder.findUnique({ where: { id: f.order.id } })).toMatchObject({ status: 'CANCELLED', paymentStatus: 'PENDING' });
      for (const scope of [{ eventId: f.event.id }, { ticketTypeId: f.order.ticketTypeId }]) expect(await f.db.registration.count({ where: { ...scope, status: { in: ['CONFIRMED', 'GROUP_RESERVED', 'CHECKED_IN', 'DISPUTED'] } } })).toBe(1);
      expect(seam.refundCalls).toBe(method === 'card' ? 1 : 0); expect(seam.refunds.size).toBe(method === 'card' ? 1 : 0);
      expect([...seam.refundKeys]).toEqual(method === 'card' ? [`conference-os-refund-group-order-${f.order.id}`] : []);
      if (method === 'invoice') expect(await f.db.ticketInvoice.findUnique({ where: { id: f.ticketOrder!.invoice!.id } })).toMatchObject({ status: 'OUTSTANDING' });
      else expect(await f.db.domainEvent.findFirstOrThrow({ where: { eventId: f.event.id } })).toMatchObject({ payload: expect.objectContaining({ reason: 'inventory_reassigned', refundStatus: 'succeeded', subjectId: f.order.id }) });
    } finally { gate.open(); await delivery; vi.useRealTimers(); } });
  it.each(['available', 'capacity', 'discount', 'demo', 'organizer'])('settles swept single-card holds: %s (#524)', async scenario => {
    const f = await singleFixture(), { seats } = f;
    if (scenario === 'demo') {
      await f.db.registration.update({ where: { id: seats[0].id }, data: { stripeCheckoutSessionId: 'cs_single' } });
      await updateDemoMode(f.event.id, true);
      await f.db.event.update({ where: { id: f.event.id }, data: { demoMode: false } }); }
    if (scenario === 'organizer') await f.db.registration.update({ where: { id: seats[0].id }, data: { status: 'CANCELLED' } });
    await (expiredTicketHolds as unknown as Sweep).fn({ step: { run: async (_id, work) => work() } });
    if (scenario === 'capacity' || scenario === 'discount') await f.db.registration.create({ data: { eventId: f.event.id, ticketTypeId: seats[0].ticketTypeId, firstName: 'Next', lastName: 'Buyer', email: 'next@example.com', status: 'CONFIRMED', discountCodeId: scenario === 'discount' ? seats[0].discountCodeId : null } });
    if (scenario === 'capacity') await f.db.event.update({ where: { id: f.event.id }, data: { totalCapacity: 1 } });
    for (let retry = 0; retry < 2; retry++) expect((await f.webhook()).status).toBe(200);
    expect(await f.db.registration.findUnique({ where: { id: seats[0].id } })).toMatchObject({ status: scenario === 'available' ? 'CONFIRMED' : 'CANCELLED' });
    expect(seam.refundCalls).toBe(scenario === 'available' ? 0 : 1); });
  it('fails the entire invoice closed for a revoked required seat (#524)', async () => {
    const f = await fixture(2, true);     await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id });
    const seat = await f.db.groupSeat.findFirstOrThrow({ where: { groupOrderId: f.order.id } });
    const revokedAt = new Date();
    await f.db.groupSeat.update({ where: { id: seat.id }, data: { revokedAt } });
    expect(await markInvoicePaid(f.ticketOrder!.invoice!.id, f.event.id)).toEqual({ error: 'An invoice seat has been revoked' });
    expect(await f.db.ticketInvoice.findUnique({ where: { id: f.ticketOrder!.invoice!.id } })).toMatchObject({ status: 'OUTSTANDING' });
    expect(await f.db.registration.count({ where: { eventId: f.event.id, status: 'CANCELLED' } })).toBe(2);
    expect(await f.db.groupSeat.findUnique({ where: { id: seat.id } })).toMatchObject({ revokedAt }); });
  it.each(['available', 'full', 'partial', 'revoked'])('settles reachable checkout EXPIRED state: %s (#524)', async scenario => {
    const f = await fixture(scenario === 'partial' ? 1 : 2);
    await GET(new NextRequest(`http://localhost/api/checkout/group?order=${f.order.accessToken}&eventSlug=${f.event.slug}`));
    expect(await f.db.groupOrder.findUnique({ where: { id: f.order.id } })).toMatchObject({ status: 'EXPIRED' });
    if (scenario === 'full') await f.db.event.update({ where: { id: f.event.id }, data: { totalCapacity: 0 } });
    if (scenario === 'revoked') await f.db.groupSeat.updateMany({ where: { groupOrderId: f.order.id }, data: { revokedAt: new Date() } });
    for (let retry = 0; retry < 2; retry++) expect((await f.webhook()).status).toBe(200);
    await assertSettlement(f, scenario === 'available');
    expect(seam.refundCalls).toBe(scenario === 'available' ? 0 : 1);
    if (scenario !== 'available') expect(await f.db.registration.count({ where: { eventId: f.event.id, stripePaymentId: { not: null } } })).toBe(0); });
  it.each(['pending', 'failed', 'succeeded'])('reconciles existing provider %s rows and legacy failed markers (#524)', async status => {
    const f = await fixture(1);
    seam.refundStatus = status;
    const id = `re_${randomUUID()}`; seam.refunds.set(`conference-os-refund-group-order-${f.order.id}`, { id, status });
    const data = { paymentIntentId: `pi_${f.order.id}`, subjectKind: 'GROUP_ORDER' as const, subjectId: f.order.id, eventId: f.event.id };
    await f.db.pendingRefund.createMany({ data: [{ ...data, stripeRefundId: id, status: status === 'succeeded' ? 'SUCCEEDED' : status === 'pending' ? 'PENDING' : 'FAILED' }, { ...data, stripeRefundId: `uncreated:group-order-${f.order.id}`, status: 'FAILED' }] });
    expect((await f.webhook()).status).toBe(200);
    seam.throwRefund = true;
    expect((await f.webhook()).status).toBe(200);
    expect(await f.db.pendingRefund.count({ where: { subjectId: f.order.id, stripeRefundId: { startsWith: 'uncreated:' } } })).toBe(0);
    const responses = await Promise.all([f.webhook(), f.webhook()]);
    expect(responses.map(response => response.status)).toEqual([200, 200]);
    expect(await f.db.pendingRefund.findMany({ where: { subjectId: f.order.id } })).toEqual([expect.objectContaining({ stripeRefundId: id, status: status.toUpperCase() })]);
    expect(seam.refunds.size).toBe(1); });
  it.each([false, true])('converges overlapping failed and successful deliveries; failure last=%s (#524)', async failureLast => {
    const f = await fixture(1);
    const { wait: firstEntered, open: entered } = signal(), { wait: gate, open: release } = signal();
    let calls = 0;
    seam.refundGate = async () => {
      if (++calls === 1) { entered(); await gate; if (failureLast) throw new Error('synthetic outage'); } else if (!failureLast) throw new Error('synthetic outage');
    };
    const first = f.webhook(); await firstEntered;
    const second = await f.webhook(); release();
    expect([(await first).status, second.status]).toEqual([200, 200]);
    expect([...seam.refundKeys]).toEqual([`conference-os-refund-group-order-${f.order.id}`]);
    const activity = await f.db.domainEvent.findFirstOrThrow({ where: { eventId: f.event.id } });
    expect(activity.payload).toMatchObject({ subjectKind: 'group_order', subjectId: f.order.id, refundStatus: 'succeeded', summary: 'Captured payment not confirmed: group order is CANCELLED (refunded)' });
    expect(await f.db.pendingRefund.count({ where: { subjectId: f.order.id, stripeRefundId: { startsWith: 'uncreated:' } } })).toBe(0); });
  it.each(['pending', 'failed', 'succeeded'].flatMap(status => [false, true].map(known => ({ status, known }))))('serializes concurrent marker reconciliation for $status; known=$known (#524)', async ({ status, known }) => {
    const f = await fixture(1);
    seam.throwRefund = true;
    expect((await f.webhook()).status).toBe(200);
    seam.refundStatus = status;
    const id = `re_${randomUUID()}`; seam.refunds.set(`conference-os-refund-group-order-${f.order.id}`, { id, status });
    if (known) await f.db.pendingRefund.create({ data: { stripeRefundId: id, paymentIntentId: `pi_${f.order.id}`, subjectKind: 'GROUP_ORDER', subjectId: f.order.id, eventId: f.event.id, status: status === 'succeeded' ? 'SUCCEEDED' : status === 'pending' ? 'PENDING' : 'FAILED' } });
    let arrivals = 0;
    const { wait: gate, open: release } = signal();
    seam.client = f.db.$extends({ query: { pendingRefund: { findUnique: async ({ args, query }) => {
      const row = await query(args);
      if (args.where.stripeRefundId?.startsWith('uncreated:') && ++arrivals <= 2) { if (arrivals === 2) release(); await gate; }
      return row;
    } } } }) as unknown as PrismaClient;
    expect((await Promise.all([f.webhook(), f.webhook()])).map(response => response.status)).toEqual([200, 200]);
    expect(await f.db.pendingRefund.findMany({ where: { subjectId: f.order.id } })).toEqual([expect.objectContaining({ stripeRefundId: [...seam.refunds.values()][0].id, status: status.toUpperCase() })]);
    expect(seam.refunds.size).toBe(1); });
  it('retries a real refund insert racing the reconciliation snapshot (#524)', async () => {
    const f = await fixture(1);
    seam.throwRefund = true;
    expect((await f.webhook()).status).toBe(200);
    let paused = false;
    const { wait: read, open: observed } = signal(), { wait: gate, open: release } = signal();
    seam.client = f.db.$extends({ query: { pendingRefund: { findUnique: async ({ args, query }) => {
      const row = await query(args);
      if (!paused && args.where.stripeRefundId?.startsWith('uncreated:')) { paused = true; observed(); await gate; }
      return row;
    } } } }) as unknown as PrismaClient;
    const delivery = f.webhook(); await read;
    await f.db.pendingRefund.create({ data: { stripeRefundId: [...seam.refunds.values()][0].id, paymentIntentId: `pi_${f.order.id}`, subjectKind: 'GROUP_ORDER', subjectId: f.order.id, eventId: f.event.id, status: 'SUCCEEDED' } });
    release(); expect((await delivery).status).toBe(200);
    expect(await f.db.pendingRefund.findMany({ where: { subjectId: f.order.id } })).toEqual([expect.objectContaining({ status: 'SUCCEEDED' })]);
    expect(seam.refundCalls).toBe(2); });
  async function stripeInvoiceFixture(capacity = 2, released = true) {
    const f = await fixture(capacity, true), id = `in_${f.order.id}`, payment = `pi_${f.order.id}`;
    await f.db.ticketOrder.update({ where: { id: f.ticketOrder!.id }, data: { stripeInvoiceId: id } });
    if (released) await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id });
    else await f.db.registration.updateMany({ where: { eventId: f.event.id }, data: { createdAt: new Date(), inventoryExpiresAt: new Date(Date.now() + 60_000) } });
    const canonical = { id, status: 'paid', amount_paid: 2000, currency: 'usd', metadata: { ticketInvoiceId: f.ticketOrder!.invoice!.id, ticketOrderId: f.ticketOrder!.id, eventId: f.event.id } };
    seam.retrieveInvoice.mockResolvedValue(canonical);
    seam.retrieveIntent.mockResolvedValue({ id: payment, status: 'succeeded', amount_received: 2000, currency: 'usd', latest_charge: `ch_${f.order.id}` });
    seam.retrieveCharge.mockResolvedValue({ id: `ch_${f.order.id}`, amount: 2000, amount_refunded: 0, refunded: false, disputed: false, payment_intent: payment });
    seam.invoicePayments.mockResolvedValue({ data: [{ status: 'paid', amount_paid: 2000, payment: { type: 'payment_intent', payment_intent: payment } }], has_more: false });
    const deliver = (type = 'invoice.paid') => POST(new NextRequest('http://localhost/api/webhooks/stripe', { method: 'POST', headers: { 'stripe-signature': 'synthetic' }, body: JSON.stringify({ id: `evt_${type}_${id}`, type, data: { object: canonical } }) }));
    return { ...f, canonical, payment, deliver };
  }
  it.each(['pending', 'failed'])('retries exhausted invoice refund persistence for %s without a duplicate refund (#525 fix2)', async status => {
    const f = await stripeInvoiceFixture(1); seam.refundStatus = status;
    seam.client = f.db.$extends({ query: { pendingRefund: { upsert: async ({ args, query }) => {
      if (!args.where.stripeRefundId?.startsWith('uncreated:')) throw new Error('synthetic persistence outage');
      return query(args);
    } } } }) as unknown as PrismaClient;
    expect.soft((await f.deliver()).status).toBe(500);
    expect.soft(await f.db.pendingRefund.count({ where: { subjectId: f.order.id } })).toBe(1);
    expect(await f.db.registration.count({ where: { eventId: f.event.id, status: 'CANCELLED' } })).toBe(2);
    seam.client = f.db;
    expect((await f.deliver()).status).toBe(200);
    expect(await f.db.pendingRefund.findMany({ where: { subjectId: f.order.id } })).toEqual([expect.objectContaining({ status: status.toUpperCase(), stripeRefundId: [...seam.refunds.values()][0].id })]);
    expect(seam.refunds.size).toBe(1); expect(seam.refundKeys.size).toBe(1);
  });
  it('retains a durable invoice refund obligation across interruption before provider I/O (#525 fix2)', async () => {
    const f = await stripeInvoiceFixture(1);
    let obligation: unknown, cancelled = 0;
    seam.refundGate = async () => {
      cancelled = await f.db.registration.count({ where: { eventId: f.event.id, status: 'CANCELLED' } });
      obligation = await f.db.pendingRefund.findFirst({ where: { subjectId: f.order.id } });
      throw new Error('synthetic interruption');
    };
    await f.deliver();
    expect.soft(cancelled).toBe(2);
    expect.soft(obligation).toMatchObject({ paymentIntentId: f.payment, status: 'FAILED', stripeRefundId: `uncreated:invoice-${f.ticketOrder!.invoice!.id}-${f.payment}` });
    expect(seam.refunds.size).toBe(0);
    expect(await f.db.pendingRefund.count({ where: { subjectId: f.order.id } })).toBe(1);
    seam.refundGate = undefined;
    expect((await f.deliver()).status).toBe(200); expect((await f.deliver()).status).toBe(200);
    expect(seam.refunds.size).toBe(1); expect(seam.refundKeys.size).toBe(1);
    expect(await f.db.pendingRefund.findMany({ where: { subjectId: f.order.id } })).toEqual([expect.objectContaining({ status: 'SUCCEEDED' })]);
  });
  it('rolls back invoice cancellation when its refund obligation cannot persist (#525 fix2)', async () => {
    const f = await stripeInvoiceFixture(1, false);
    seam.client = f.db.$extends({ query: { pendingRefund: { upsert: async () => { throw new Error('synthetic obligation outage'); } } } }) as unknown as PrismaClient;
    expect.soft((await f.deliver()).status).toBe(500);
    expect.soft(await f.db.ticketInvoice.findUnique({ where: { id: f.ticketOrder!.invoice!.id } })).toMatchObject({ status: 'OUTSTANDING' });
    expect.soft(await f.db.registration.count({ where: { eventId: f.event.id, status: 'PENDING' } })).toBe(2);
    expect(seam.refundCalls).toBe(0);
    seam.client = f.db;
    expect((await f.deliver()).status).toBe(200); expect(seam.refunds.size).toBe(1);
  });
  it.each(['succeeded', 'failed'])('reconciles invoice pending refund to %s through the production route (#525 fix2)', async status => {
    const f = await stripeInvoiceFixture(1); seam.refundStatus = 'pending';
    expect((await f.deliver()).status).toBe(200);
    const refund = [...seam.refunds.values()][0]; refund.status = status;
    const updated = () => POST(new NextRequest('http://localhost/api/webhooks/stripe', { method: 'POST', headers: { 'stripe-signature': 'synthetic' }, body: JSON.stringify({ id: `evt_refund_${f.order.id}`, type: 'refund.updated', data: { object: { id: refund.id } } }) }));
    expect((await updated()).status).toBe(200); expect((await updated()).status).toBe(200);
    expect((await f.deliver()).status).toBe(200);
    expect(await f.db.pendingRefund.findMany({ where: { subjectId: f.order.id } })).toEqual([expect.objectContaining({ status: status.toUpperCase() })]);
    const activities = await f.db.domainEvent.findMany({ where: { eventId: f.event.id, name: 'registration.captured_payment_rejected' } });
    expect(activities.length).toBeGreaterThan(0);
    expect(activities.every(row => (row.payload as Record<string, unknown>).refundStatus === status)).toBe(true);
    expect(seam.refunds.size).toBe(1); expect(seam.refundKeys.size).toBe(1);
    expect(await f.db.registration.count({ where: { eventId: f.event.id, status: 'CANCELLED' } })).toBe(2);
  });
  it('preserves a paid invoice when demo mode is enabled before replay (#525 fix2)', async () => {
    const f = await stripeInvoiceFixture(); expect((await f.deliver()).status).toBe(200);
    await f.db.event.update({ where: { id: f.event.id }, data: { demoMode: true } });
    expect((await f.deliver()).status).toBe(200);
    await assertSettlement(f, true); expect(seam.refundCalls).toBe(0);
    expect(await f.db.auditLog.count({ where: { entityId: f.ticketOrder!.invoice!.id, action: 'invoice.paid' } })).toBe(1);
  });
  it('does not refund an already refunded invoice rejected for capacity (#525 fix2)', async () => {
    const f = await stripeInvoiceFixture(1);
    seam.retrieveCharge.mockResolvedValue({ id: `ch_${f.order.id}`, amount: 2000, amount_refunded: 2000, refunded: true, payment_intent: f.payment });
    expect((await f.deliver()).status).toBe(200); expect((await f.deliver()).status).toBe(200);
    expect(await f.db.registration.count({ where: { eventId: f.event.id, status: 'CANCELLED' } })).toBe(2);
    expect(seam.refundCalls).toBe(0); expect(await f.db.pendingRefund.count({ where: { subjectId: f.order.id } })).toBe(0);
  });
  it('voids issuance when another buyer takes the expired seats before its capacity decision (#525 fix2)', async () => {
    const f = await stripeInvoiceFixture(2, false), attempts = seam.attempts;
    await f.db.registration.updateMany({ where: { eventId: f.event.id }, data: { inventoryExpiresAt: new Date(0) } });
    const provider = { id: f.canonical.id, status: 'open', due_date: Math.floor(Date.now() / 1000) + 86400 };
    seam.retrieveInvoice.mockResolvedValue(provider);
    seam.voidInvoice.mockImplementation(async () => { provider.status = 'void'; return provider; });
    seam.sendInvoice.mockImplementation(async () => {
      await runInventoryTransactionWithClient(f.db, tx => createRegistrationInInventoryTransaction(tx, { data: { eventId: f.event.id, ticketTypeId: f.order.ticketTypeId, firstName: 'Next', lastName: 'Buyer', email: 'next@example.com', status: 'CONFIRMED' } }));
      return provider;
    });
    expect(await sendInvoiceWithStripe(f.ticketOrder!.invoice!.id, f.event.id)).toHaveProperty('error');
    expect(provider.status).toBe('void'); expect(seam.attempts).toBeGreaterThan(attempts);
    expect(await f.db.registration.count({ where: occupyingInventoryWhere({ eventId: f.event.id }) })).toBe(1);
    expect(await f.db.ticketOrder.findUnique({ where: { id: f.ticketOrder!.id } })).toMatchObject({ stripeInvoiceId: f.canonical.id });
  });
  it('releases a legacy draft consistently in Prisma, SQL and sweep (#525 fix1)', async () => {
    const f = await stripeInvoiceFixture(2, false), now = new Date();
    await f.db.registration.updateMany({ where: { eventId: f.event.id }, data: {
      createdAt: new Date(now.getTime() - 2 * 3600_000), inventoryExpiresAt: new Date(now.getTime() + 30 * 86400_000),
    } });
    expect.soft(await f.db.registration.count({ where: occupyingInventoryWhere({ eventId: f.event.id }, now) })).toBe(0);
    const rows = await f.db.$queryRaw<{ id: string }[]>`SELECT r.id FROM "Registration" r WHERE r."eventId" = ${f.event.id} AND ${activePendingInventorySql(now)}`;
    expect.soft(rows).toHaveLength(0);
    expect.soft(await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id }, now)).toBe(2);
    expect(await f.db.registration.count({ where: { eventId: f.event.id, status: 'CANCELLED' } })).toBe(2);
  });
  it.each(['charge.refunded', 'charge.dispute.created'].flatMap(type => ['before', 'overlap'].map(timing => ({ type, timing }))))('reconciles $type $timing invoice identity linkage and replay (#525 fix1)', async ({ type, timing }) => {
    const f = await stripeInvoiceFixture(), refunded = type === 'charge.refunded';
    seam.retrieveCharge.mockResolvedValue({ id: 'ch_early', amount: 2000, amount_refunded: refunded ? 2000 : 0, refunded, disputed: !refunded, payment_intent: f.payment });
    seam.retrieveIntent.mockResolvedValue({ id: f.payment, status: 'succeeded', amount_received: 2000, currency: 'usd', latest_charge: 'ch_early' });
    seam.listDisputes.mockResolvedValue({ data: [{ id: 'dp_early' }], has_more: false });
    seam.retrieveDispute.mockResolvedValue({ id: 'dp_early', amount: 2000, status: 'needs_response', payment_intent: f.payment, charge: 'ch_early' });
    const lifecycle = () => POST(new NextRequest('http://localhost/api/webhooks/stripe', { method: 'POST', headers: { 'stripe-signature': 'synthetic' }, body: JSON.stringify({ id: `evt_early_${f.order.id}`, type, data: { object: { id: refunded ? 'ch_early' : 'dp_early' } } }) }));
    if (timing === 'before') { await lifecycle(); expect((await f.deliver()).status).toBe(200); }
    else {
      const reached = signal(), release = signal(), attempts = seam.attempts;
      seam.beforeCommit = async () => { reached.open(); await release.wait; };
      const results = await Promise.all([f.deliver(), (async () => {
        await reached.wait;
        try { return await lifecycle(); } finally { release.open(); }
      })()]);
      seam.beforeCommit = undefined;
      expect(results[0].status).toBe(200);
      expect(seam.attempts).toBeGreaterThan(attempts + 1);
    }
    const beforeReplay = await f.db.registration.findMany({ where: { eventId: f.event.id } });
    expect.soft(beforeReplay.map(row => row.status)).toEqual(refunded ? ['CANCELLED', 'CANCELLED'] : ['DISPUTED', 'DISPUTED']);
    await lifecycle();
    expect((await f.deliver()).status).toBe(200);
    const seats = await f.db.registration.findMany({ where: { eventId: f.event.id } });
    expect.soft(seats.map(row => row.status)).toEqual(refunded ? ['CANCELLED', 'CANCELLED'] : ['DISPUTED', 'DISPUTED']);
    expect.soft(await f.db.auditLog.count({ where: { entityId: { in: seats.map(row => row.id) }, action: refunded ? 'registration.external_refund' : 'registration.dispute_opened' } })).toBe(2);
    expect(seam.refundCalls).toBe(0);
    expect(await f.db.registration.count({ where: occupyingInventoryWhere({ eventId: f.event.id }) })).toBe(refunded ? 0 : 2);
    expect(await f.db.groupOrder.findUnique({ where: { id: f.order.id } })).toMatchObject({ status: refunded ? 'CANCELLED' : 'ACTIVE' });
    expect(await f.db.groupSeat.count({ where: { groupOrderId: f.order.id, revokedAt: { not: null } } })).toBe(2);
    if (!refunded) {
      seam.retrieveDispute.mockResolvedValue({ id: 'dp_early', amount: 2000, status: 'won', payment_intent: f.payment, charge: 'ch_early' });
      const closed = () => POST(new NextRequest('http://localhost/api/webhooks/stripe', { method: 'POST', headers: { 'stripe-signature': 'synthetic' }, body: JSON.stringify({ id: `evt_closed_${f.order.id}`, type: 'charge.dispute.closed', data: { object: { id: 'dp_early' } } }) }));
      expect((await closed()).status).toBe(200); expect((await closed()).status).toBe(200);
      expect(await f.db.registration.count({ where: { eventId: f.event.id, status: 'GROUP_RESERVED' } })).toBe(2);
      expect(await f.db.groupSeat.count({ where: { groupOrderId: f.order.id, revokedAt: null } })).toBe(2);
      expect(await f.db.auditLog.count({ where: { entityId: { in: seats.map(row => row.id) }, action: 'registration.dispute_closed' } })).toBe(2);
    }
  });
  it('cancels and refunds a newly paid demo invoice exactly once (#525 fix1)', async () => {
    const f = await stripeInvoiceFixture();
    const existingSeat = await f.db.registration.findFirstOrThrow({ where: { eventId: f.event.id } });
    await f.db.registration.update({ where: { id: existingSeat.id }, data: { status: 'CONFIRMED' } });
    await f.db.event.update({ where: { id: f.event.id }, data: { demoMode: true } });
    expect((await f.deliver()).status).toBe(200);
    expect((await f.deliver()).status).toBe(200);
    expect.soft(await f.db.registration.count({ where: { eventId: f.event.id, status: 'CANCELLED' } })).toBe(2);
    expect.soft(await f.db.groupOrder.findUnique({ where: { id: f.order.id } })).toMatchObject({ status: 'CANCELLED', paymentStatus: 'CANCELLED' });
    expect.soft(await f.db.ticketInvoice.findUnique({ where: { id: f.ticketOrder!.invoice!.id } })).toMatchObject({ status: 'VOID' });
    expect.soft(await f.db.auditLog.count({ where: { entityId: f.ticketOrder!.invoice!.id, action: 'invoice.paid' } })).toBe(0);
    expect.soft(seam.refunds.size).toBe(1);
    expect(seam.refundCalls).toBe(1);
    expect(await f.db.registration.count({ where: occupyingInventoryWhere({ eventId: f.event.id }) })).toBe(0);
  });
  it.each(['send', 'finalize', 'expiry'])('does not leave a payable invoice after %s failure (#525 fix1)', async failure => {
    const f = await stripeInvoiceFixture(2, false);
    const provider = { id: f.canonical.id, status: 'open', due_date: Math.floor(Date.now() / 1000) + 86400 };
    seam.retrieveInvoice.mockResolvedValue(provider);
    seam.voidInvoice.mockImplementation(async () => { provider.status = 'void'; return provider; });
    if (failure === 'finalize') {
      provider.status = 'draft';
      seam.finalizeInvoice.mockImplementation(async () => { provider.status = 'open'; throw new Error('synthetic finalize response lost'); });
    } else if (failure === 'send') seam.sendInvoice.mockRejectedValue(new Error('synthetic send outage'));
    else seam.sendInvoice.mockImplementation(async () => {
      await f.db.registration.updateMany({ where: { eventId: f.event.id }, data: { inventoryExpiresAt: new Date(0) } });
      expect(await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id })).toBe(2);
      return provider;
    });
    expect(await sendInvoiceWithStripe(f.ticketOrder!.invoice!.id, f.event.id)).toHaveProperty('error');
    expect(provider.status).toBe('void');
  });
  it('ends successful issuance occupancy exactly at the validated due date (#525 fix1)', async () => {
    const f = await stripeInvoiceFixture(2, false), dueAt = new Date(Math.floor(Date.now() / 1000) * 1000 + 86400_000);
    await f.db.registration.updateMany({ where: { eventId: f.event.id }, data: { inventoryExpiresAt: new Date(dueAt.getTime() + 86400_000) } });
    seam.retrieveInvoice.mockResolvedValue({ id: f.canonical.id, status: 'open', due_date: dueAt.getTime() / 1000 });
    expect(await sendInvoiceWithStripe(f.ticketOrder!.invoice!.id, f.event.id)).toHaveProperty('data');
    expect.soft(await f.db.registration.count({ where: occupyingInventoryWhere({ eventId: f.event.id }, new Date(dueAt.getTime() - 1)) })).toBe(2);
    expect.soft(await f.db.registration.count({ where: occupyingInventoryWhere({ eventId: f.event.id }, dueAt) })).toBe(0);
    const issued = await f.db.registration.findFirstOrThrow({ where: { eventId: f.event.id }, include: { ticketOrder: true } });
    expect(effectiveInventoryExpiresAt(issued)).toEqual(dueAt);
    for (const [at, count] of [[new Date(dueAt.getTime() - 1), 2], [dueAt, 0]] as const) {
      const rows = await f.db.$queryRaw<{ id: string }[]>`SELECT r.id FROM "Registration" r WHERE r."eventId" = ${f.event.id} AND ${activePendingInventorySql(at)}`;
      expect(rows).toHaveLength(count);
    }
    expect(await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id }, dueAt)).toBe(2);
  });
  it.each([[2, false], [2, true], [1, true]] as const)('settles Stripe invoice all-or-nothing at capacity %i released=%s (#525)', async (capacity, released) => {
    const f = await stripeInvoiceFixture(capacity, released);
    for (let n = 0; n < 3; n++) expect((await f.deliver()).status).toBe(200);
    await assertSettlement(f, capacity === 2);
    expect(seam.refundCalls).toBe(capacity === 2 ? 0 : 1);
    expect(await f.db.ticketInvoice.findUnique({ where: { id: f.ticketOrder!.invoice!.id } })).toMatchObject({ status: capacity === 2 ? 'PAID' : 'VOID' });
    if (capacity === 2) expect((await f.db.registration.findMany({ where: { eventId: f.event.id } })).every(row => row.stripePaymentId === f.payment)).toBe(true);
  });
  it.each(['invoice.voided', 'invoice.marked_uncollectible'])('releases unpaid seats and ignores stale %s after payment (#525)', async type => {
    const f = await stripeInvoiceFixture(2, false);
    f.canonical.status = type === 'invoice.voided' ? 'void' : 'uncollectible';
    for (let n = 0; n < 2; n++) expect((await f.deliver(type)).status).toBe(200);
    expect(await f.db.registration.count({ where: { eventId: f.event.id, status: 'PENDING' } })).toBe(0);
    expect(await f.db.ticketOrder.findUnique({ where: { id: f.ticketOrder!.id } })).toMatchObject({ paymentStatus: 'CANCELLED' });
    f.canonical.status = 'paid'; await f.deliver(); await assertSettlement(f, false);
    const paid = await stripeInvoiceFixture(); await paid.deliver();
    paid.canonical.status = type === 'invoice.voided' ? 'void' : 'uncollectible'; await paid.deliver(type);
    expect(await paid.db.registration.count({ where: { eventId: paid.event.id, status: 'GROUP_RESERVED' } })).toBe(2);
  });
  it.each(['eventId', 'ticketOrderId', 'ticketInvoiceId', 'stored', 'missing'])('rejects mismatched invoice identity %s (#525)', async field => {
    const f = await stripeInvoiceFixture();
    if (field === 'stored') f.canonical.id = 'in_wrong';
    else if (field === 'missing') f.canonical.metadata = {} as typeof f.canonical.metadata;
    else Object.assign(f.canonical.metadata, { [field]: 'wrong' });
    await f.deliver();
    expect(await f.db.ticketInvoice.findUnique({ where: { id: f.ticketOrder!.invoice!.id } })).toMatchObject({ status: 'OUTSTANDING' }); expect(seam.refundCalls).toBe(0);
  });
  it.each([null, '', 'bad', { id: '' }])('rejects malformed paid invoice payment intent %j (#525)', async paymentIntent => {
    const f = await stripeInvoiceFixture(); seam.invoicePayments.mockResolvedValue({ data: [{ status: 'paid', amount_paid: 2000, payment: { type: 'payment_intent', payment_intent: paymentIntent } }], has_more: false });
    expect((await f.deliver()).status).toBe(500);
    expect(await f.db.ticketInvoice.findUnique({ where: { id: f.ticketOrder!.invoice!.id } })).toMatchObject({ status: 'OUTSTANDING' });
  });
  it.each(['capacity', 'discount', 'revocation', 'organizer'])('refunds all invoice seats when one cannot be reinstated: %s (#525)', async reason => {
    const f = await stripeInvoiceFixture();
    if (reason === 'capacity') await f.db.event.update({ where: { id: f.event.id }, data: { totalCapacity: 1 } });
    else if (reason === 'organizer') { const row = await f.db.registration.findFirstOrThrow({ where: { eventId: f.event.id } }); await f.db.auditLog.create({ data: { actorType: 'HUMAN', actorId: 'organizer', action: 'registration.cancel', entityType: 'Registration', entityId: row.id } }); }
    else if (reason === 'revocation') await f.db.groupSeat.updateMany({ where: { groupOrderId: f.order.id }, data: { revokedAt: new Date() } });
    else { const discount = await f.db.discountCode.create({ data: { eventId: f.event.id, code: randomUUID(), maxUses: 1, discountPercent: 10 } }); await f.db.registration.updateMany({ where: { eventId: f.event.id }, data: { discountCodeId: discount.id } }); }
    await f.deliver(); await f.deliver(); await assertSettlement(f, false); expect(seam.refundCalls).toBe(1);
  });
  it.each([null, 'bad', 1e20, 0, 'valid'])('validates sent invoice due date %s and holds ten-day-old orders through issuance (#525)', async due => {
    const f = await fixture(2, true), dueAt = new Date(Math.floor(Date.now() / 1000) * 1000 + 30 * 86400_000);
    const createdAt = new Date(Date.now() - 10 * 86400_000), originalDueAt = new Date(createdAt.getTime() + 30 * 86400_000);
    await f.db.ticketOrder.update({ where: { id: f.ticketOrder!.id }, data: { createdAt, dueAt: originalDueAt } });
    await f.db.ticketInvoice.update({ where: { id: f.ticketOrder!.invoice!.id }, data: { createdAt, issuedAt: createdAt, dueAt: originalDueAt } });
    await f.db.registration.updateMany({ where: { eventId: f.event.id }, data: { createdAt } });
    seam.retrieveInvoice.mockResolvedValue({ id: 'in_test', status: 'open', due_date: due === 'valid' ? dueAt.getTime() / 1000 : due });
    const result = await sendInvoiceWithStripe(f.ticketOrder!.invoice!.id, f.event.id);
    if (due !== 'valid') { expect(result).toHaveProperty('error'); return; }
    expect(result).toHaveProperty('data');
    expect(seam.createInvoice).toHaveBeenCalledWith(expect.objectContaining({ days_until_due: 30 }), expect.anything());
    expect(await f.db.ticketOrder.findUnique({ where: { id: f.ticketOrder!.id } })).toMatchObject({ dueAt });
    expect(await f.db.ticketInvoice.findUnique({ where: { id: f.ticketOrder!.invoice!.id } })).toMatchObject({ dueAt });
    expect(await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id })).toBe(0);
    expect(await f.db.registration.count({ where: occupyingInventoryWhere({ eventId: f.event.id }, new Date(dueAt.getTime() - 1)) })).toBe(2);
  });


  it.each(['charge.refunded', 'charge.dispute.created'])('finds every paid invoice seat for later %s (#525)', async type => {
    const f = await stripeInvoiceFixture(); await f.deliver();
    seam.retrieveCharge.mockResolvedValue({ id: 'ch_test', amount: 2000, amount_refunded: type === 'charge.refunded' ? 2000 : 0, refunded: type === 'charge.refunded', payment_intent: f.payment });
    seam.retrieveDispute.mockResolvedValue({ id: 'dp_test', amount: 2000, status: 'needs_response', payment_intent: f.payment, charge: 'ch_test' });
    const response = await POST(new NextRequest('http://localhost/api/webhooks/stripe', { method: 'POST', headers: { 'stripe-signature': 'synthetic' }, body: JSON.stringify({ id: `evt_${randomUUID()}`, type, data: { object: { id: type === 'charge.refunded' ? 'ch_test' : 'dp_test' } } }) }));
    expect(response.status).toBe(200);
    expect(await f.db.registration.count({ where: { eventId: f.event.id, status: type === 'charge.refunded' ? 'CANCELLED' : 'DISPUTED' } })).toBe(2);
    await f.deliver(); expect(await f.db.registration.count({ where: { eventId: f.event.id, status: 'GROUP_RESERVED' } })).toBe(0);
  });
  it.each(['pending', 'failed'])('durably reconciles rejected invoice refund %s (#525)', async status => {
    const f = await stripeInvoiceFixture(1); seam.refundStatus = status;
    await f.deliver(); await f.deliver();
    expect(await f.db.pendingRefund.findFirst({ where: { subjectId: f.order.id } })).toMatchObject({ status: status.toUpperCase(), paymentIntentId: f.payment });
    await assertSettlement(f, false);
  });
  it.each([2, 1])('serializes concurrent invoice settlement with capacity %i (#525)', async capacity => {
    const f = await stripeInvoiceFixture(capacity);
    expect((await Promise.all([f.deliver(), f.deliver()])).map(r => r.status)).toEqual([200, 200]);
    await assertSettlement(f, capacity === 2);
  });
  it('preserves longer issued holds and refuses cancelled issuance (#525)', async () => {
    const f = await fixture(2, true), longer = new Date(Math.floor(Date.now() / 1000) * 1000 + 40 * 86400_000);
    await f.db.ticketOrder.update({ where: { id: f.ticketOrder!.id }, data: { stripeInvoiceId: 'in_test' } });
    await f.db.registration.updateMany({ where: { eventId: f.event.id }, data: { inventoryExpiresAt: longer } });
    seam.retrieveInvoice.mockResolvedValue({ id: 'in_test', status: 'open', due_date: longer.getTime() / 1000 });
    expect(await sendInvoiceWithStripe(f.ticketOrder!.invoice!.id, f.event.id)).toHaveProperty('data');
    expect(await f.db.registration.count({ where: { eventId: f.event.id, inventoryExpiresAt: longer } })).toBe(2);
    await f.db.registration.updateMany({ where: { eventId: f.event.id }, data: { status: 'CANCELLED' } });
    expect(await sendInvoiceWithStripe(f.ticketOrder!.invoice!.id, f.event.id)).toHaveProperty('error');
    expect(await f.db.registration.count({ where: { eventId: f.event.id, status: 'CANCELLED' } })).toBe(2);
  });

  it('uses canonical paid state for an out-of-order void delivery (#525)', async () => {
    const f = await stripeInvoiceFixture(); await f.deliver('invoice.voided'); await assertSettlement(f, true);
  });
  it('rejects an invoice payment intent shared with another charge amount (#525)', async () => {
    const f = await stripeInvoiceFixture(1); seam.retrieveIntent.mockResolvedValue({ id: f.payment, status: 'succeeded', amount_received: 4000, currency: 'usd' });
    expect((await f.deliver()).status).toBe(500); expect(seam.refundCalls).toBe(0);
    expect(await f.db.ticketInvoice.findUnique({ where: { id: f.ticketOrder!.invoice!.id } })).toMatchObject({ status: 'OUTSTANDING' });
  });

  it('retains draft identity without extending pre-send inventory after finalization failure (#525)', async () => {
    const f = await fixture(2, true), createdAt = new Date();
    await f.db.registration.updateMany({ where: { eventId: f.event.id }, data: { createdAt, inventoryExpiresAt: new Date(Date.now() + 30 * 86400_000) } });
    seam.retrieveInvoice.mockResolvedValue({ id: 'in_test', status: 'draft' }); seam.finalizeInvoice.mockRejectedValue(new Error('synthetic outage'));
    expect(await sendInvoiceWithStripe(f.ticketOrder!.invoice!.id, f.event.id)).toHaveProperty('error');
    expect(await f.db.ticketOrder.findUnique({ where: { id: f.ticketOrder!.id } })).toMatchObject({ stripeInvoiceId: 'in_test' });
    expect(await f.db.registration.count({ where: occupyingInventoryWhere({ eventId: f.event.id }, new Date(createdAt.getTime() + 3600_000)) })).toBe(0);
  });

});
