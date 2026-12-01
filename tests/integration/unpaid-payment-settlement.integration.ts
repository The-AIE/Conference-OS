/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';
import type { Prisma, PrismaClient } from '@prisma/client';
import { NextRequest } from 'next/server';
import { describeWithPostgres } from '../helpers/postgres-harness';
import { createRegistrationInInventoryTransaction, cleanupExpiredPendingRegistrationsWithClient, runInventoryTransactionWithClient } from '@/app/(public)/events/[eventSlug]/register/inventory-core';

const seam = vi.hoisted(() => ({
  client: undefined as PrismaClient | undefined,
  barrier: undefined as ((tx: Prisma.TransactionClient) => Promise<void>) | undefined,
  refundStatus: 'succeeded',
  refundCalls: 0,
  throwRefund: false,
  expireSession: undefined as (() => Promise<void>) | undefined,
  refunds: new Map<string, { id: string; status: string }>(),
}));
vi.mock('@/lib/db', () => ({ get prisma() { return seam.client; } }));
vi.mock('@/lib/stripe', () => ({ stripe: {
  checkout: { sessions: { retrieve: async () => ({ status: 'open' }), expire: async () => { await seam.expireSession?.(); return { status: 'expired' }; } } },
  webhooks: { constructEvent: (body: string) => JSON.parse(body) },
  refunds: {
    create: async (_params: unknown, options: { idempotencyKey: string }) => {
      seam.refundCalls++;
      if (seam.throwRefund) { seam.throwRefund = false; throw new Error('synthetic outage'); }
      // Simulate the provider's durable idempotency contract, never its network.
      if (!seam.refunds.has(options.idempotencyKey)) seam.refunds.set(options.idempotencyKey, { id: `re_${randomUUID()}`, status: seam.refundStatus });
      return seam.refunds.get(options.idempotencyKey);
    },
    retrieve: async (id: string) => [...seam.refunds.values()].find(refund => refund.id === id),
  },
} }));
vi.mock('next/cache', () => ({ revalidateTag: vi.fn(), revalidatePath: vi.fn() }));
vi.mock('@/lib/event-permission', () => ({ requireEventPermission: async () => 'organizer' }));
vi.mock('@/lib/integrations/slack-notifications', () => ({ notifySlackRegistrationConfirmed: vi.fn(), retryFailedSlackRegistrationConfirmation: vi.fn() }));
vi.mock('@/lib/integrations/discord-notifications', () => ({ notifyDiscordRegistrationConfirmed: vi.fn(), retryFailedDiscordRegistrationConfirmation: vi.fn() }));
vi.mock('@/app/(public)/events/[eventSlug]/register/inventory', async importOriginal => ({
  ...await importOriginal<typeof import('@/app/(public)/events/[eventSlug]/register/inventory')>(),
  runInventoryTransaction: async (operation: (tx: Prisma.TransactionClient) => Promise<unknown>) => {
    let first = true;
    return runInventoryTransactionWithClient(seam.client!, async tx => {
      if (first && seam.barrier) { first = false; await seam.barrier(tx); }
      return operation(tx);
    });
  },
}));
import { expiredTicketHolds } from '@/inngest/expired-ticket-holds';
import { createPrismaPaymentStateStore } from '@/lib/registration-payment-state';
import { GET } from '@/app/api/checkout/group/route';
import { POST } from '@/app/api/webhooks/stripe/route';
import { markInvoicePaid } from '@/app/(admin)/organizer/events/[slug]/tickets/actions/registrations';

describeWithPostgres('late captured payment settlement (#524)', getDb => {
  beforeEach(() => { seam.client = getDb().client; seam.barrier = undefined; seam.refundStatus = 'succeeded'; seam.refunds.clear(); seam.refundCalls = 0; seam.throwRefund = false; seam.expireSession = undefined; process.env.STRIPE_SECRET_KEY = 'synthetic'; process.env.STRIPE_WEBHOOK_SECRET = 'synthetic'; });
  async function fixture(capacity = 2, invoice = false, discounted = false) {
    const db = getDb().client;
    const now = new Date();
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
    const webhook = () => POST(new NextRequest('http://localhost/api/webhooks/stripe', { method: 'POST', headers: { 'stripe-signature': 'synthetic' }, body: JSON.stringify({ type: 'checkout.session.completed', data: { object: {
      id: `cs_${order.id}`, payment_intent: `pi_${order.id}`, payment_status: 'paid', amount_total: 2000, metadata: { groupOrderId: order.id, eventId: event.id },
    } } }) }));
    return { db, event, order, ticketOrder, webhook };
  }
  async function assertSettlement(f: Awaited<ReturnType<typeof fixture>>, success: boolean) {
    expect(await f.db.groupOrder.findUnique({ where: { id: f.order.id } })).toMatchObject({ status: success ? 'ACTIVE' : 'CANCELLED', ...(success ? { paymentStatus: 'PAID' } : {}) });
    const seats = await f.db.registration.findMany({ where: { eventId: f.event.id } });
    expect(seats.map(seat => seat.status)).toEqual(success ? ['GROUP_RESERVED', 'GROUP_RESERVED'] : ['CANCELLED', 'CANCELLED']);
    expect(seam.refunds.size).toBe(success ? 0 : 1);
  }
  it.each([2, 1])('settles swept seats with capacity %i and repeated deliveries', async capacity => {
    const f = await fixture(capacity);
    await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id });
    for (let retry = 0; retry < 3; retry++) expect((await f.webhook()).status).toBe(200);
    await assertSettlement(f, capacity === 2);
    expect(seam.refundCalls).toBe(capacity === 2 ? 0 : 1);
  });
  it.each([2, 1])('serializes two simultaneous webhook deliveries with capacity %i', async capacity => {
    const f = await fixture(capacity);
    await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id });
    let arrivals = 0;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    seam.barrier = async tx => { await tx.groupOrder.findUniqueOrThrow({ where: { id: f.order.id } }); if (++arrivals === 2) release(); await gate; };
    const responses = await Promise.all([f.webhook(), f.webhook()]);
    expect(responses.map(response => response.status)).toEqual([200, 200]);
    await assertSettlement(f, capacity === 2);
  });
  it.each([2, 1])('retries the webhook snapshot when the sweep wins with capacity %i', async capacity => {
    const f = await fixture(capacity);
    let observed!: () => void;
    let release!: () => void;
    const snapshot = new Promise<void>(resolve => { observed = resolve; });
    const cancelled = new Promise<void>(resolve => { release = resolve; });
    seam.barrier = async tx => {
      await tx.registration.findMany({ where: { eventId: f.event.id } });
      observed();
      await cancelled;
    };
    const responses = await Promise.all([f.webhook(), (async () => {
      await snapshot;
      const sweep = getDb().newClient();
      try { expect(await cleanupExpiredPendingRegistrationsWithClient(sweep, { eventId: f.event.id })).toBe(2); }
      finally { release(); await sweep.$disconnect(); }
    })()]);
    expect(responses[0].status).toBe(200);
    await assertSettlement(f, capacity === 2);
  });
  it.each(['pending', 'failed'])('keeps %s refund reconciliation durable across webhook retries', async status => {
    const f = await fixture(1);
    await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id });
    seam.refundStatus = status;
    for (let retry = 0; retry < 2; retry++) expect((await f.webhook()).status).toBe(200);
    await assertSettlement(f, false);
    expect(await f.db.pendingRefund.findMany({ where: { subjectId: f.order.id } })).toEqual([expect.objectContaining({ status: status.toUpperCase() })]);
    const activity = await f.db.domainEvent.findFirstOrThrow({ where: { eventId: f.event.id } });
    expect((activity.payload as Record<string, unknown>).summary).toBe(status === 'pending'
      ? 'Captured payment not confirmed: group order is CANCELLED (refund pending)'
      : 'Captured payment not confirmed: group order is CANCELLED (REFUND FAILED — manual reconciliation required)');
  });
  it('recovers an uncreated refund attempt and makes subsequent retries a no-op', async () => {
    const f = await fixture(1);
    await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id });
    seam.throwRefund = true;
    expect((await f.webhook()).status).toBe(200);
    expect(await f.db.pendingRefund.findMany({ where: { subjectId: f.order.id } })).toEqual([expect.objectContaining({ status: 'FAILED' })]);
    expect((await f.webhook()).status).toBe(200);
    expect((await f.webhook()).status).toBe(200);
    expect(seam.refundCalls).toBe(2);
    expect(await f.db.pendingRefund.findMany({ where: { subjectId: f.order.id } })).toEqual([expect.objectContaining({ status: 'SUCCEEDED', lastError: null })]);
    const activity = await f.db.domainEvent.findFirstOrThrow({ where: { eventId: f.event.id } });
    expect((activity.payload as Record<string, unknown>).summary).toBe('Captured payment not confirmed: group order is CANCELLED (refunded)');
  });
  it('updates the full organizer summary when an uncertain refund attempt becomes pending', async () => {
    const f = await fixture(1);
    await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id });
    seam.throwRefund = true;
    expect((await f.webhook()).status).toBe(200);
    seam.refundStatus = 'pending';
    expect((await f.webhook()).status).toBe(200);
    const activity = await f.db.domainEvent.findFirstOrThrow({ where: { eventId: f.event.id } });
    expect(activity.payload).toMatchObject({ code: 'ERR_PAY_LOG_CAPTURED_PAYMENT_REJECTED', refundStatus: 'pending', summary: 'Captured payment not confirmed: group order is CANCELLED (refund pending)' });
  });
  it('acknowledges a refund resolved by its lifecycle webhook without requesting it again', async () => {
    const f = await fixture(1);
    await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id });
    seam.refundStatus = 'pending';
    expect((await f.webhook()).status).toBe(200);
    const refund = [...seam.refunds.values()][0];
    await createPrismaPaymentStateStore().resolvePendingRefund({ stripeRefundId: refund.id, status: 'SUCCEEDED' });
    expect((await f.webhook()).status).toBe(200);
    expect(seam.refundCalls).toBe(1);
  });
  it('keeps organizer-revoked seats cancelled despite available capacity', async () => {
    const f = await fixture(2);
    await f.db.groupSeat.updateMany({ where: { groupOrderId: f.order.id }, data: { revokedAt: new Date() } });
    await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id });
    expect((await f.webhook()).status).toBe(200);
    await assertSettlement(f, false);
  });
  it('refunds the whole captured group when the released discount cannot cover every seat', async () => {
    const f = await fixture(2, false, true);
    await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id });
    expect((await f.webhook()).status).toBe(200);
    await assertSettlement(f, false);
  });
  it.each([2, 1])('rechecks all invoice seats at organizer settlement with capacity %i', async capacity => {
    const f = await fixture(capacity, true);
    await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id });
    const result = await markInvoicePaid(f.ticketOrder!.invoice!.id, f.event.id);
    if (capacity === 2) {
      expect(result).toHaveProperty('data');
      expect(await markInvoicePaid(f.ticketOrder!.invoice!.id, f.event.id)).toHaveProperty('data.alreadyPaid', true);
    } else expect(result).toEqual({ error: '"General" is sold out' });
    expect(await f.db.ticketInvoice.findUnique({ where: { id: f.ticketOrder!.invoice!.id } })).toMatchObject({ status: capacity === 2 ? 'PAID' : 'OUTSTANDING' });
    expect((await f.db.registration.findMany({ where: { eventId: f.event.id } })).map(row => row.status)).toEqual(capacity === 2 ? ['GROUP_RESERVED', 'GROUP_RESERVED'] : ['CANCELLED', 'CANCELLED']);
    expect(seam.refunds.size).toBe(0);
  });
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
    expect(seam.refunds.size).toBe(0);
  });

  it.each([false, true])('rechecks a released single-use discount after another buyer consumes it; invoice=%s (#524)', async invoice => {
    const f = await fixture(3, invoice, true);
    const seats = await f.db.registration.findMany({ where: { eventId: f.event.id } });
    if (invoice) {
      await f.db.groupSeat.deleteMany({ where: { groupOrderId: f.order.id } });
      await f.db.groupOrder.delete({ where: { id: f.order.id } });
      await f.db.registration.delete({ where: { id: seats[1].id } });
    } else await f.db.registration.update({ where: { id: seats[1].id }, data: { discountCodeId: null } });
    await runInventoryTransactionWithClient(f.db, tx => cleanupExpiredPendingRegistrationsWithClient(tx, { eventId: f.event.id }));
    const buyer = await runInventoryTransactionWithClient(f.db, tx => createRegistrationInInventoryTransaction(tx, { data: {
      eventId: f.event.id, ticketTypeId: seats[0].ticketTypeId, discountCodeId: seats[0].discountCodeId,
      firstName: 'Next', lastName: 'Buyer', email: 'next@example.com', status: 'CONFIRMED',
    } }));
    for (let retry = 0; retry < 2; retry++) {
      if (invoice) expect(await markInvoicePaid(f.ticketOrder!.invoice!.id, f.event.id)).toEqual({ error: 'This discount code has reached its usage limit' });
      else expect((await f.webhook()).status).toBe(200);
    }
    expect(await f.db.registration.findUnique({ where: { id: seats[0].id } })).toMatchObject({ status: 'CANCELLED' });
    expect(await f.db.registration.findUnique({ where: { id: buyer.id } })).toMatchObject({ status: 'CONFIRMED' });
    expect(await f.db.registration.count({ where: { discountCodeId: seats[0].discountCodeId, status: 'CONFIRMED' } })).toBe(1);
    if (invoice) expect(await f.db.ticketInvoice.findUnique({ where: { id: f.ticketOrder!.invoice!.id } })).toMatchObject({ status: 'OUTSTANDING' });
    else expect(await f.db.groupOrder.findUnique({ where: { id: f.order.id } })).toMatchObject({ status: 'CANCELLED' });
    expect(seam.refunds.size).toBe(invoice ? 0 : 1);
  });

  it('bounds a multi-event sweep while a buyer and payment race its serializable writes (#524)', async () => {
    const f = await fixture(2);
    const paid = await fixture(2);
    const untouched = await fixture(2);
    await untouched.db.registration.updateMany({ where: { eventId: untouched.event.id }, data: { status: 'CONFIRMED' } });
    let observed!: () => void;
    let release!: () => void;
    const sweeping = new Promise<void>(resolve => { observed = resolve; });
    const buyerRead = new Promise<void>(resolve => { release = resolve; });
    const scopes: string[] = [];
    let paused = false;
    seam.client = f.db.$extends({ query: {
      event: { findMany: async ({ args, query }) => { expect(args.take).toBe(100); return query(args); } },
      registration: { updateMany: async ({ args, query }) => {
        if (args.where?.OR) {
          expect(typeof args.where.eventId).toBe('string');
          scopes.push(args.where.eventId as string);
        }
        const result = await query(args);
        if (args.where?.eventId === f.event.id && !paused) { paused = true; observed(); await buyerRead; }
        return result;
      } },
    } }) as unknown as PrismaClient;
    type Sweep = { fn: (context: { step: { run: (id: string, work: () => Promise<unknown>) => Promise<unknown> } }) => Promise<unknown> };
    let first = true;
    const outcomes = await Promise.all([
      (expiredTicketHolds as unknown as Sweep).fn({ step: { run: async (_id, work) => work() } }),
      (async () => {
        await sweeping;
        return runInventoryTransactionWithClient(f.db, async tx => {
          if (first) { first = false; await tx.registration.findMany({ where: { eventId: f.event.id } }); release(); }
          return createRegistrationInInventoryTransaction(tx, { data: { eventId: f.event.id, ticketTypeId: f.order.ticketTypeId,
            firstName: 'Next', lastName: 'Buyer', email: 'next@example.com', status: 'CONFIRMED' } });
        });
      })(),
      paid.webhook(),
    ]);
    expect(outcomes[2].status).toBe(200);
    expect(scopes).toEqual(expect.arrayContaining([f.event.id, paid.event.id, untouched.event.id]));
    expect(await f.db.registration.count({ where: { eventId: f.event.id, status: 'CANCELLED' } })).toBe(2);
    expect(await f.db.registration.count({ where: { eventId: f.event.id, status: 'CONFIRMED' } })).toBe(1);
    await assertSettlement(paid, true);
    expect(await f.db.registration.count({ where: { eventId: untouched.event.id, status: 'CONFIRMED' } })).toBe(2);
  });

  it('cannot expire an order while a concurrently linked checkout remains payable (#524)', async () => {
    const f = await fixture(2);
    let linked = false;
    let closed = false;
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
    expect(await f.db.registration.count({ where: { eventId: f.event.id, status: 'CANCELLED' } })).toBe(2);
  });
  it('keeps all seats paid when capture wins the provider expiration race (#524)', async () => {
    const f = await fixture(2);
    await f.db.groupOrder.update({ where: { id: f.order.id }, data: { stripeCheckoutSessionId: `cs_${f.order.id}` } });
    seam.expireSession = async () => { expect((await f.webhook()).status).toBe(200); throw new Error('Session already completed'); };
    await GET(new NextRequest(`http://localhost/api/checkout/group?order=${f.order.accessToken}&eventSlug=${f.event.slug}`));
    await assertSettlement(f, true);
  });

});
