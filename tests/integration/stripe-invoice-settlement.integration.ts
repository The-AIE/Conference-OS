/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Prisma, type PrismaClient } from '@prisma/client';
import { NextRequest } from 'next/server';
import { describeWithPostgres } from '../helpers/postgres-harness';
import {
  cleanupExpiredPendingRegistrationsWithClient,
  createRegistrationInInventoryTransaction,
  occupyingInventoryWhere,
  runInventoryTransactionWithClient,
} from '@/app/(public)/events/[eventSlug]/register/inventory-core';

type FakeInvoice = {
  id: string; object: 'invoice'; status: string; due_date: number | null; days_until_due: number;
  amount_due: number; amount_paid: number; currency: string; metadata: Record<string, string>;
  hosted_invoice_url: string; payments: { data: Array<{ status: string; payment: { type: string; payment_intent?: string } }> };
};

const seam = vi.hoisted(() => ({
  client: undefined as PrismaClient | undefined,
  invoices: new Map<string, FakeInvoice>(),
  calls: [] as string[],
  failSend: false,
  failFinalize: false,
  charges: new Map<string, { amount_refunded: number; disputed: boolean }>(),
  onChargeRead: undefined as ((paymentIntentId: string) => void) | undefined,
  beforeDelete: undefined as ((id: string) => void) | undefined,
  onSend: undefined as ((id: string) => Promise<void>) | undefined,
  refunds: new Map<string, { id: string; status: string; payment_intent: string }>(),
  notifySlack: vi.fn(),
  notifyDiscord: vi.fn(),
  retrySlack: vi.fn(),
  retryDiscord: vi.fn(),
}));

const fakeStripe = vi.hoisted(() => {
  const copy = (invoice: FakeInvoice) => structuredClone(invoice);
  const find = (id: string) => {
    const invoice = seam.invoices.get(id);
    if (!invoice) throw new Error(`No such invoice: ${id}`);
    return invoice;
  };
  return {
    customers: { create: async () => ({ id: 'cus_525' }) },
    invoices: {
      create: async (params: { days_until_due: number; metadata: Record<string, string>; currency?: string }) => {
        seam.calls.push('invoices.create');
        const id = `in_${seam.invoices.size + 1}_${Math.random().toString(36).slice(2, 8)}`;
        seam.invoices.set(id, {
          id, object: 'invoice', status: 'draft', due_date: null, days_until_due: params.days_until_due,
          amount_due: 0, amount_paid: 0, currency: 'usd', metadata: params.metadata,
          hosted_invoice_url: `https://invoice.example/${id}`, payments: { data: [] },
        });
        return copy(find(id));
      },
      retrieve: async (id: string) => copy(find(id)),
      finalizeInvoice: async (id: string) => {
        seam.calls.push('invoices.finalizeInvoice');
        if (seam.failFinalize) throw new Error('synthetic finalize outage');
        const invoice = find(id);
        invoice.status = 'open';
        invoice.due_date = Math.floor(Date.now() / 1000) + invoice.days_until_due * 86_400;
        return copy(invoice);
      },
      del: async (id: string) => {
        seam.beforeDelete?.(id);
        if (find(id).status !== 'draft') throw new Error('You can only delete draft invoices.');
        seam.invoices.delete(id);
        return { id, object: 'invoice', deleted: true };
      },
      sendInvoice: async (id: string) => {
        seam.calls.push('invoices.sendInvoice');
        if (seam.failSend) throw new Error('synthetic send outage');
        await seam.onSend?.(id);
        return copy(find(id));
      },
    },
    invoiceItems: {
      create: async (params: { invoice: string; amount: number }) => {
        find(params.invoice).amount_due += params.amount;
        return { id: `ii_${params.invoice}` };
      },
    },
    paymentIntents: {
      retrieve: async (id: string) => {
        const intent = {
          id, object: 'payment_intent',
          latest_charge: { id: `ch_${id}`, object: 'charge', ...(seam.charges.get(id) ?? { amount_refunded: 0, disputed: false }) },
        };
        seam.onChargeRead?.(id);
        return intent;
      },
    },
    charges: {
      retrieve: async (id: string) => {
        const paymentIntent = id.replace(/^ch_/, '');
        const state = seam.charges.get(paymentIntent) ?? { amount_refunded: 0, disputed: false };
        return { id, amount: 1000, ...state, refunded: state.amount_refunded >= 1000, payment_intent: paymentIntent, refunds: { data: [] } };
      },
    },
    refunds: {
      create: async (params: { payment_intent: string }, options: { idempotencyKey: string }) => {
        seam.calls.push(`refunds.create:${options.idempotencyKey}`);
        if (!seam.refunds.has(options.idempotencyKey)) {
          seam.refunds.set(options.idempotencyKey, { id: `re_${seam.refunds.size + 1}`, status: 'succeeded', payment_intent: params.payment_intent });
        }
        return seam.refunds.get(options.idempotencyKey);
      },
      retrieve: async (id: string) => [...seam.refunds.values()].find((refund) => refund.id === id),
    },
    webhooks: { constructEvent: (body: string) => JSON.parse(body) },
  };
});

vi.mock('@/lib/db', () => ({ get prisma() { return seam.client; } }));
vi.mock('@/lib/stripe', () => ({ stripe: fakeStripe, getStripe: () => fakeStripe }));
vi.mock('next/cache', () => ({ revalidateTag: vi.fn(), revalidatePath: vi.fn() }));
vi.mock('@/lib/event-permission', () => ({ requireEventPermission: async () => 'organizer', requireSiteAdmin: async () => 'organizer' }));
vi.mock('@/lib/integrations/slack-notifications', () => ({
  notifySlackRegistrationConfirmed: seam.notifySlack,
  retryFailedSlackRegistrationConfirmation: seam.retrySlack,
}));
vi.mock('@/lib/integrations/discord-notifications', () => ({
  notifyDiscordRegistrationConfirmed: seam.notifyDiscord,
  retryFailedDiscordRegistrationConfirmation: seam.retryDiscord,
}));
vi.mock('@/app/(public)/events/[eventSlug]/register/inventory', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/app/(public)/events/[eventSlug]/register/inventory')>()),
  runInventoryTransaction: (operation: (tx: Prisma.TransactionClient) => Promise<unknown>) =>
    runInventoryTransactionWithClient(seam.client!, operation),
}));

import { POST } from '@/app/api/webhooks/stripe/route';
import { markInvoicePaid, sendInvoiceWithStripe } from '@/app/(admin)/organizer/events/[slug]/tickets/actions/registrations';
import { handlePaymentLifecycleEvent } from '@/lib/registration-payment-state';
import { activePendingInventorySql } from '@/lib/ticketing/inventory-sql';
import { STRIPE_INVOICE_SETTLEMENT_GRACE_MS } from '@/lib/ticketing/inventory-policy';

const DAY = 86_400_000;
const DAY_0 = new Date('2026-11-01T12:00:00Z');
const at = (days: number, extraMs = 0) => new Date(DAY_0.getTime() + days * DAY + extraMs);

function deliver(type: string, invoiceId: string, eventId = `evt_${randomUUID()}`) {
  // The payload is deliberately stale: the handler must act on the retrieved invoice.
  return POST(new NextRequest('http://localhost/api/webhooks/stripe', {
    method: 'POST',
    headers: { 'stripe-signature': 'synthetic' },
    body: JSON.stringify({ id: eventId, type, data: { object: { id: invoiceId, object: 'invoice', status: 'open' } } }),
  }));
}

function payInStripe(invoiceId: string, paymentIntent = `pi_${invoiceId}`) {
  const invoice = seam.invoices.get(invoiceId)!;
  invoice.status = 'paid';
  invoice.amount_paid = invoice.amount_due;
  invoice.payments = { data: [{ status: 'paid', payment: { type: 'payment_intent', payment_intent: paymentIntent } }] };
  return paymentIntent;
}

describeWithPostgres('Stripe invoice settlement and due-date holds (#525)', (getDb) => {
  beforeEach(() => {
    seam.client = getDb().client;
    seam.invoices.clear();
    seam.refunds.clear();
    seam.calls = [];
    seam.failSend = false;
    seam.failFinalize = false;
    seam.charges.clear();
    seam.onChargeRead = undefined;
    seam.beforeDelete = undefined;
    seam.onSend = undefined;
    for (const mock of [seam.notifySlack, seam.notifyDiscord, seam.retrySlack, seam.retryDiscord]) mock.mockReset();
    process.env.STRIPE_SECRET_KEY = 'synthetic';
    process.env.STRIPE_WEBHOOK_SECRET = 'synthetic';
  });
  afterEach(() => { vi.useRealTimers(); });

  function setNow(now: Date) {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
  }

  async function fixture(options: { capacity?: number; seats?: number; group?: boolean; discountMaxUses?: number } = {}) {
    const db = getDb().client;
    const capacity = options.capacity ?? 1, seats = options.seats ?? 1;
    const event = await db.event.create({
      data: {
        name: 'Invoice Summit', slug: randomUUID(), startDate: at(90), endDate: at(91), totalCapacity: capacity,
        ticketTypes: { create: { name: 'General', price: 1000, quantity: capacity } },
      },
      include: { ticketTypes: true },
    });
    const ticketTypeId = event.ticketTypes[0].id;
    const discountCode = options.discountMaxUses == null ? null : await db.discountCode.create({
      data: { eventId: event.id, code: `CODE-${randomUUID()}`, discountPercent: 10, maxUses: options.discountMaxUses },
    });
    const ticketOrder = await db.ticketOrder.create({
      data: {
        requestKey: randomUUID(), eventId: event.id, purchaserFirstName: 'Ada', purchaserLastName: 'Buyer',
        purchaserEmail: 'ada@example.com', billingCompany: 'Example Co', billingContactName: 'Ada Buyer',
        billingEmail: 'ap@example.com', billingAddress: '1 Example Way', amountCents: 1000 * seats, dueAt: at(30),
        invoice: { create: { number: randomUUID(), amountCents: 1000 * seats, dueAt: at(30) } },
      },
      include: { invoice: true },
    });
    const groupOrder = options.group ? await db.groupOrder.create({
      data: {
        requestKey: randomUUID(), eventId: event.id, ticketTypeId, purchaserFirstName: 'Ada', purchaserLastName: 'Buyer',
        purchaserEmail: 'ada@example.com', quantity: seats, unitPriceCents: 1000, amountCents: 1000 * seats,
        paymentMethod: 'INVOICE', claimExpiresAt: at(60), ticketOrderId: ticketOrder.id,
      },
    }) : null;
    for (let index = 0; index < seats; index++) {
      await db.registration.create({
        data: {
          eventId: event.id, ticketTypeId, ticketOrderId: ticketOrder.id, firstName: 'Ada', lastName: `Seat ${index}`,
          email: `seat-${index}@example.com`, status: 'PENDING', createdAt: DAY_0, inventoryExpiresAt: at(0, 3_600_000),
          ...(discountCode ? { discountCodeId: discountCode.id } : {}),
          ...(groupOrder ? { groupSeat: { create: { groupOrderId: groupOrder.id } } } : {}),
        },
      });
    }
    const invoiceId = ticketOrder.invoice!.id;
    const registrations = () => db.registration.findMany({ where: { ticketOrderId: ticketOrder.id }, orderBy: { lastName: 'asc' } });
    const localInvoice = () => db.ticketInvoice.findUniqueOrThrow({ where: { id: invoiceId } });
    const localOrder = () => db.ticketOrder.findUniqueOrThrow({ where: { id: ticketOrder.id } });
    const occupied = (now: Date) => db.registration.count({ where: occupyingInventoryWhere({ ticketTypeId }, now) });
    const occupiedSql = async (now: Date) => {
      const rows = await db.$queryRaw<Array<{ count: bigint }>>(Prisma.sql`
        SELECT COUNT(*)::bigint AS count FROM "Registration" r
        WHERE r."ticketTypeId" = ${ticketTypeId} AND ${activePendingInventorySql(now)}`);
      return Number(rows[0].count);
    };
    const competingBuyer = (now: Date) => runInventoryTransactionWithClient(db, (tx) => createRegistrationInInventoryTransaction(tx, {
      now, data: { eventId: event.id, ticketTypeId, firstName: 'Late', lastName: 'Buyer', email: `late-${randomUUID()}@example.com`, status: 'CONFIRMED' },
    }));
    const send = async () => {
      const result = await sendInvoiceWithStripe(invoiceId, event.id);
      const order = await localOrder();
      return { result, stripeInvoiceId: order.stripeInvoiceId };
    };
    return { db, event, ticketTypeId, discountCode, ticketOrder, groupOrder, invoiceId, registrations, localInvoice, localOrder, occupied, occupiedSql, competingBuyer, send };
  }

  it('aligns the local due date and inventory hold with the Stripe due date when the invoice is sent', async () => {
    const f = await fixture();
    setNow(at(10));
    expect(await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id }, at(10))).toBe(1);
    const { result, stripeInvoiceId } = await f.send();
    expect(result).toEqual({ data: { stripeInvoiceId, hostedInvoiceUrl: `https://invoice.example/${stripeInvoiceId}` } });
    const stripeDue = new Date(seam.invoices.get(stripeInvoiceId!)!.due_date! * 1000);
    expect(stripeDue).toEqual(at(40));
    expect((await f.localInvoice()).dueAt).toEqual(stripeDue);
    expect((await f.localOrder()).dueAt).toEqual(stripeDue);
    const holdEnd = new Date(stripeDue.getTime() + STRIPE_INVOICE_SETTLEMENT_GRACE_MS);
    expect((await f.registrations()).map((row) => [row.status, row.inventoryExpiresAt])).toEqual([['PENDING', holdEnd]]);

    for (const now of [at(10, 2 * 3_600_000), at(35), new Date(stripeDue.getTime() - 60_000), new Date(holdEnd.getTime() - 60_000)]) {
      expect(await f.occupied(now)).toBe(1);
      expect(await f.occupiedSql(now)).toBe(1);
      expect(await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id }, now)).toBe(0);
    }
    const afterHold = new Date(holdEnd.getTime() + 60_000);
    expect(await f.occupied(afterHold)).toBe(0);
    expect(await f.occupiedSql(afterHold)).toBe(0);
  });

  it('confirms the order on invoice.paid after day 30 and lets later refunds cancel the ticket (issue scenario)', async () => {
    const f = await fixture();
    setNow(at(10));
    await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id }, at(10));
    const { stripeInvoiceId } = await f.send();

    setNow(at(35));
    await expect(f.competingBuyer(at(35))).rejects.toMatchObject({ code: 'TICKET_SOLD_OUT' });
    expect(await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id }, at(35))).toBe(0);
    const paymentIntent = payInStripe(stripeInvoiceId!);
    expect((await deliver('invoice.paid', stripeInvoiceId!)).status).toBe(200);

    expect((await f.registrations()).map((row) => ({ status: row.status, stripePaymentId: row.stripePaymentId, paidAmountCents: row.paidAmountCents, inventoryExpiresAt: row.inventoryExpiresAt })))
      .toEqual([{ status: 'CONFIRMED', stripePaymentId: paymentIntent, paidAmountCents: 1000, inventoryExpiresAt: null }]);
    expect(await f.localInvoice()).toMatchObject({ status: 'PAID', paidAt: at(35) });
    expect(await f.localOrder()).toMatchObject({ paymentStatus: 'PAID', paidAt: at(35) });
    expect(seam.notifySlack).toHaveBeenCalledWith({ eventId: f.event.id, sourceKey: `ticket-order:${f.ticketOrder.id}`, registrationCount: 1 });
    expect(seam.refunds.size).toBe(0);

    vi.useRealTimers();
    const lifecycle = await handlePaymentLifecycleEvent({
      event: { id: `evt_${randomUUID()}`, type: 'charge.refunded', data: { object: { id: 'ch_525' } } },
      stripe: {
        retrieveCharge: async () => ({ id: 'ch_525', amount: 1000, amount_refunded: 1000, refunded: true, payment_intent: paymentIntent, refunds: { data: [] } }),
        retrieveRefund: async () => { throw new Error('unused'); },
        retrieveDispute: async () => { throw new Error('unused'); },
      },
    });
    expect(lifecycle.transitions).toEqual([{ registrationId: (await f.registrations())[0].id, from: 'CONFIRMED', to: 'CANCELLED' }]);
  });

  it('settles once across duplicate and redelivered invoice.paid events', async () => {
    const f = await fixture();
    const { stripeInvoiceId } = await f.send();
    payInStripe(stripeInvoiceId!);
    const eventId = `evt_${randomUUID()}`;
    for (let attempt = 0; attempt < 3; attempt++) expect((await deliver('invoice.paid', stripeInvoiceId!, eventId)).status).toBe(200);
    const firstPaidAt = (await f.localInvoice()).paidAt;
    expect((await deliver('invoice.paid', stripeInvoiceId!)).status).toBe(200);
    expect((await deliver('invoice.payment_succeeded', stripeInvoiceId!)).status).toBe(200);

    expect((await f.registrations()).map((row) => row.status)).toEqual(['CONFIRMED']);
    expect((await f.localInvoice()).paidAt).toEqual(firstPaidAt);
    expect(seam.notifySlack).toHaveBeenCalledTimes(1);
    expect(seam.notifyDiscord).toHaveBeenCalledTimes(1);
    expect(seam.retrySlack).toHaveBeenCalledTimes(3);
    expect(seam.refunds.size).toBe(0);
  });

  it('serializes simultaneous invoice.paid deliveries into one confirmation', async () => {
    const f = await fixture();
    const { stripeInvoiceId } = await f.send();
    payInStripe(stripeInvoiceId!);
    const responses = await Promise.all([deliver('invoice.paid', stripeInvoiceId!), deliver('invoice.paid', stripeInvoiceId!)]);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    expect((await f.registrations()).map((row) => row.status)).toEqual(['CONFIRMED']);
    expect(seam.notifySlack).toHaveBeenCalledTimes(1);
  });

  it.each(['invoice.voided', 'invoice.marked_uncollectible'])('keeps a paid order confirmed when a stale %s arrives after payment', async (type) => {
    const f = await fixture();
    const { stripeInvoiceId } = await f.send();
    payInStripe(stripeInvoiceId!);
    // The stale event re-reads the paid invoice, so it settles instead of releasing the seat.
    expect((await deliver(type, stripeInvoiceId!)).status).toBe(200);
    expect((await f.registrations()).map((row) => row.status)).toEqual(['CONFIRMED']);
    expect(await f.localInvoice()).toMatchObject({ status: 'PAID' });
    expect((await deliver('invoice.paid', stripeInvoiceId!)).status).toBe(200);
    expect((await f.registrations()).map((row) => row.status)).toEqual(['CONFIRMED']);
    expect(await f.localInvoice()).toMatchObject({ status: 'PAID' });
    expect(seam.notifySlack).toHaveBeenCalledTimes(1);
  });

  it('does not reopen seats when payment lands before the send step aligns the hold', async () => {
    const f = await fixture();
    seam.onSend = async (id) => {
      payInStripe(id);
      expect((await deliver('invoice.paid', id)).status).toBe(200);
    };
    const { result } = await f.send();
    expect(result).toHaveProperty('data');
    expect((await f.registrations()).map((row) => [row.status, row.inventoryExpiresAt])).toEqual([['CONFIRMED', null]]);
    expect(await f.localInvoice()).toMatchObject({ status: 'PAID' });
  });

  it('refunds a payment once when the seat was resold after the hold and grace lapsed', async () => {
    const f = await fixture();
    setNow(at(10));
    const { stripeInvoiceId } = await f.send();
    const lapsed = new Date(at(40).getTime() + STRIPE_INVOICE_SETTLEMENT_GRACE_MS + DAY);
    setNow(lapsed);
    expect(await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id }, lapsed)).toBe(1);
    await f.competingBuyer(lapsed);
    const paymentIntent = payInStripe(stripeInvoiceId!);
    for (let attempt = 0; attempt < 2; attempt++) expect((await deliver('invoice.paid', stripeInvoiceId!)).status).toBe(200);

    expect((await f.registrations()).map((row) => [row.status, row.stripePaymentId])).toEqual([['CANCELLED', paymentIntent]]);
    expect(await f.localInvoice()).toMatchObject({ status: 'VOID', voidedAt: lapsed });
    expect(await f.localOrder()).toMatchObject({ paymentStatus: 'CANCELLED' });
    expect([...seam.refunds.values()]).toEqual([{ id: 're_1', status: 'succeeded', payment_intent: paymentIntent }]);
    const activity = await f.db.domainEvent.findFirstOrThrow({ where: { eventId: f.event.id, name: 'registration.captured_payment_rejected' } });
    expect(activity.payload).toMatchObject({ reason: 'inventory_reassigned', refundStatus: 'succeeded', stripePaymentId: paymentIntent });
    expect(seam.notifySlack).not.toHaveBeenCalled();
    vi.useRealTimers();
    expect(await markInvoicePaid(f.invoiceId, f.event.id)).toEqual({ error: 'Voided invoices cannot be paid' });
  });

  it('voids the local invoice and releases its seats on invoice.voided', async () => {
    const f = await fixture();
    const { stripeInvoiceId } = await f.send();
    seam.invoices.get(stripeInvoiceId!)!.status = 'void';
    for (let attempt = 0; attempt < 2; attempt++) expect((await deliver('invoice.voided', stripeInvoiceId!)).status).toBe(200);
    expect((await f.registrations()).map((row) => row.status)).toEqual(['CANCELLED']);
    expect(await f.localInvoice()).toMatchObject({ status: 'VOID' });
    expect(await f.localOrder()).toMatchObject({ paymentStatus: 'CANCELLED' });
    expect(await f.occupied(new Date())).toBe(0);
    expect(await markInvoicePaid(f.invoiceId, f.event.id)).toEqual({ error: 'Voided invoices cannot be paid' });
  });

  it('releases the hold on invoice.marked_uncollectible and still confirms a later payment', async () => {
    const f = await fixture();
    const { stripeInvoiceId } = await f.send();
    seam.invoices.get(stripeInvoiceId!)!.status = 'uncollectible';
    expect((await deliver('invoice.marked_uncollectible', stripeInvoiceId!)).status).toBe(200);
    expect((await f.registrations()).map((row) => row.status)).toEqual(['CANCELLED']);
    expect(await f.localInvoice()).toMatchObject({ status: 'OUTSTANDING' });
    expect(await f.occupied(new Date())).toBe(0);

    payInStripe(stripeInvoiceId!);
    expect((await deliver('invoice.paid', stripeInvoiceId!)).status).toBe(200);
    expect((await f.registrations()).map((row) => row.status)).toEqual(['CONFIRMED']);
    expect(await f.localInvoice()).toMatchObject({ status: 'PAID' });
  });

  it('settles a Stripe-paid group invoice into reserved seats that share the payment intent', async () => {
    const f = await fixture({ capacity: 2, seats: 2, group: true });
    const { stripeInvoiceId } = await f.send();
    const paymentIntent = payInStripe(stripeInvoiceId!);
    expect((await deliver('invoice.paid', stripeInvoiceId!)).status).toBe(200);
    expect((await f.registrations()).map((row) => [row.status, row.stripePaymentId, row.paidAmountCents])).toEqual([
      ['GROUP_RESERVED', paymentIntent, null],
      ['GROUP_RESERVED', paymentIntent, null],
    ]);
    expect(await f.db.groupOrder.findUniqueOrThrow({ where: { id: f.groupOrder!.id } }))
      .toMatchObject({ status: 'ACTIVE', paymentStatus: 'PAID', stripePaymentId: paymentIntent });
  });

  it('refuses to send an invoice for seats that were resold, without contacting the customer', async () => {
    const f = await fixture();
    setNow(at(10));
    await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id }, at(10));
    await f.competingBuyer(at(10));
    const { result } = await f.send();
    expect(result).toEqual({ error: '"General" is sold out' });
    expect(seam.calls).not.toContain('invoices.finalizeInvoice');
    expect(seam.calls).not.toContain('invoices.sendInvoice');
    expect((await f.registrations()).map((row) => [row.status, row.inventoryExpiresAt])).toEqual([['CANCELLED', at(0, 3_600_000)]]);
    expect((await f.localInvoice()).dueAt).toEqual(at(30));
  });

  it('restores the previous hold when Stripe certainly did not send the invoice', async () => {
    const f = await fixture();
    setNow(at(10));
    await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id }, at(10));
    seam.failFinalize = true;
    const { result, stripeInvoiceId } = await f.send();
    expect(result).toEqual({ error: 'Failed to create Stripe invoice' });
    expect(seam.invoices.get(stripeInvoiceId!)!.status).toBe('draft');
    expect((await f.registrations()).map((row) => [row.status, row.inventoryExpiresAt])).toEqual([['CANCELLED', at(0, 3_600_000)]]);
    expect(await f.occupied(at(10))).toBe(0);

    // The customer never received the draft, so a payment recorded by the organizer still settles
    // once the draft is deleted, and a later send can no longer finalize it.
    expect(await markInvoicePaid(f.invoiceId, f.event.id)).toHaveProperty('data');
    expect((await f.registrations()).map((row) => row.status)).toEqual(['CONFIRMED']);
    expect(seam.invoices.has(stripeInvoiceId!)).toBe(false);
    expect((await f.localOrder()).stripeInvoiceId).toBeNull();
    seam.failFinalize = false;
    expect((await f.send()).result).toEqual({ error: 'Outstanding invoice not found' });
  });

  it('refuses a manual payment when a concurrent send finalizes the draft first', async () => {
    const f = await fixture();
    seam.failFinalize = true;
    const { stripeInvoiceId } = await f.send();
    seam.failFinalize = false;
    seam.beforeDelete = (id) => {
      const invoice = seam.invoices.get(id)!;
      invoice.status = 'open';
      invoice.due_date = Math.floor(Date.now() / 1000) + 30 * 86_400;
    };
    expect(await markInvoicePaid(f.invoiceId, f.event.id)).toEqual({ error: 'This invoice is being sent through Stripe. Refresh and try again.' });
    expect(await f.localInvoice()).toMatchObject({ status: 'OUTSTANDING' });
    expect((await f.localOrder()).stripeInvoiceId).toBe(stripeInvoiceId);
    expect(seam.invoices.get(stripeInvoiceId!)!.status).toBe('open');
  });

  it('applies a refund that Stripe processed while the payment was being settled', async () => {
    const f = await fixture();
    const { stripeInvoiceId } = await f.send();
    const paymentIntent = payInStripe(stripeInvoiceId!);
    seam.onChargeRead = (id) => {
      seam.charges.set(id, { amount_refunded: 1000, disputed: false });
      seam.onChargeRead = undefined;
    };
    expect((await deliver('invoice.paid', stripeInvoiceId!)).status).toBe(200);
    expect((await f.registrations()).map((row) => [row.status, row.stripePaymentId])).toEqual([['CANCELLED', paymentIntent]]);
    expect(seam.notifySlack).not.toHaveBeenCalled();
    expect((await deliver('invoice.paid', stripeInvoiceId!)).status).toBe(200);
    expect((await f.registrations()).map((row) => row.status)).toEqual(['CANCELLED']);
    expect(seam.refunds.size).toBe(0);
  });

  it('keeps and aligns the hold when Stripe may have sent the invoice before the call failed', async () => {
    const f = await fixture();
    setNow(at(10));
    await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id }, at(10));
    seam.failSend = true;
    const { result, stripeInvoiceId } = await f.send();
    expect(result).toEqual({ error: 'Stripe may have sent this invoice, so its seats stay held. Check the invoice in Stripe; void it there to release the seats.' });
    const stripeDue = new Date(seam.invoices.get(stripeInvoiceId!)!.due_date! * 1000);
    expect((await f.registrations()).map((row) => [row.status, row.inventoryExpiresAt]))
      .toEqual([['PENDING', new Date(stripeDue.getTime() + STRIPE_INVOICE_SETTLEMENT_GRACE_MS)]]);
    expect((await f.localInvoice()).dueAt).toEqual(stripeDue);
    expect(await f.occupied(at(35))).toBe(1);
    await expect(f.competingBuyer(at(35))).rejects.toMatchObject({ code: 'TICKET_SOLD_OUT' });
  });

  it('refuses a manual payment while the customer can still pay the Stripe invoice, then applies the Stripe payment', async () => {
    const f = await fixture();
    const { stripeInvoiceId } = await f.send();
    const refused = await markInvoicePaid(f.invoiceId, f.event.id);
    expect(refused.error).toMatch(/^This invoice was sent through Stripe/);
    expect((await f.registrations()).map((row) => row.status)).toEqual(['PENDING']);
    expect(await f.localInvoice()).toMatchObject({ status: 'OUTSTANDING' });

    const paymentIntent = payInStripe(stripeInvoiceId!);
    expect(await markInvoicePaid(f.invoiceId, f.event.id)).toMatchObject({ data: { ticketOrderId: f.ticketOrder.id, alreadyPaid: false } });
    expect((await f.registrations()).map((row) => [row.status, row.stripePaymentId])).toEqual([['CONFIRMED', paymentIntent]]);
    expect((await deliver('invoice.paid', stripeInvoiceId!)).status).toBe(200);
    expect(seam.notifySlack).toHaveBeenCalledTimes(1);
    expect(seam.refunds.size).toBe(0);
  });

  it('rejects an empty event id before settling', async () => {
    const f = await fixture();
    expect(await markInvoicePaid(f.invoiceId, '')).toEqual({ error: 'Event is required' });
    expect(await f.localInvoice()).toMatchObject({ status: 'OUTSTANDING' });
  });

  it('does not confirm tickets for a payment refunded before invoice.paid arrived', async () => {
    const f = await fixture();
    const { stripeInvoiceId } = await f.send();
    const paymentIntent = payInStripe(stripeInvoiceId!);
    seam.charges.set(paymentIntent, { amount_refunded: 1000, disputed: false });
    for (let attempt = 0; attempt < 2; attempt++) expect((await deliver('invoice.paid', stripeInvoiceId!)).status).toBe(200);
    expect((await f.registrations()).map((row) => [row.status, row.stripePaymentId])).toEqual([['CANCELLED', null]]);
    expect(await f.localInvoice()).toMatchObject({ status: 'OUTSTANDING' });
    expect(await f.occupied(new Date())).toBe(0);
    expect(seam.notifySlack).not.toHaveBeenCalled();
    expect(seam.refunds.size).toBe(0);
  });

  it.each([
    ['an overpaid invoice', (invoice: FakeInvoice) => { invoice.amount_paid = invoice.amount_due + 500; }],
    ['an invoice paid by several payments', (invoice: FakeInvoice) => {
      invoice.payments.data = [
        { status: 'paid', payment: { type: 'payment_intent', payment_intent: 'pi_part_1' } },
        { status: 'paid', payment: { type: 'payment_intent', payment_intent: 'pi_part_2' } },
      ];
    }],
  ])('leaves %s outstanding, still held, for manual reconciliation', async (_label, mutate) => {
    const f = await fixture();
    const { stripeInvoiceId } = await f.send();
    payInStripe(stripeInvoiceId!);
    mutate(seam.invoices.get(stripeInvoiceId!)!);
    expect((await deliver('invoice.paid', stripeInvoiceId!)).status).toBe(200);
    expect((await f.registrations()).map((row) => row.status)).toEqual(['PENDING']);
    expect(await f.localInvoice()).toMatchObject({ status: 'OUTSTANDING' });
    expect(await f.occupied(new Date())).toBe(1);
    expect(seam.notifySlack).not.toHaveBeenCalled();
    expect(seam.refunds.size).toBe(0);
    expect((await markInvoicePaid(f.invoiceId, f.event.id)).error).toMatch(/needs manual reconciliation/);
  });

  it('counts every lapsed seat that shares a discount code against its remaining uses', async () => {
    const f = await fixture({ capacity: 3, seats: 2, discountMaxUses: 2 });
    setNow(at(10));
    expect(await cleanupExpiredPendingRegistrationsWithClient(f.db, { eventId: f.event.id }, at(10))).toBe(2);
    await f.db.registration.create({
      data: { eventId: f.event.id, ticketTypeId: f.ticketTypeId, discountCodeId: f.discountCode!.id, firstName: 'Other', lastName: 'Buyer', email: 'other@example.com', status: 'CONFIRMED' },
    });
    expect((await f.send()).result).toEqual({ error: 'Discount code does not have enough uses remaining' });
    expect(seam.calls).not.toContain('invoices.sendInvoice');
    expect(await markInvoicePaid(f.invoiceId, f.event.id)).toEqual({ error: 'Discount code does not have enough uses remaining' });
    expect((await f.registrations()).map((row) => row.status)).toEqual(['CANCELLED', 'CANCELLED']);
  });

  it('acknowledges invoice events for invoices that ConferenceOS did not create', async () => {
    const f = await fixture();
    seam.invoices.set('in_foreign', {
      id: 'in_foreign', object: 'invoice', status: 'paid', due_date: null, days_until_due: 30, amount_due: 1000, amount_paid: 1000,
      currency: 'usd', metadata: { ticketInvoiceId: f.invoiceId }, hosted_invoice_url: '', payments: { data: [] },
    });
    expect((await deliver('invoice.paid', 'in_foreign')).status).toBe(200);
    expect((await f.registrations()).map((row) => row.status)).toEqual(['PENDING']);
    expect(await f.localInvoice()).toMatchObject({ status: 'OUTSTANDING' });
  });
});
