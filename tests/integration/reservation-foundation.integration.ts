/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Prisma, type PrismaClient } from '@prisma/client';
import { NextRequest } from 'next/server';
import { createSetsidPostgresRunner, describeWithPostgres } from '../helpers/postgres-harness';
import { activePendingWhere, occupyingInventoryWhere, runInventoryTransactionWithClient } from '@/app/(public)/events/[eventSlug]/register/inventory-core';
import { effectiveInventoryExpiresAt, STRIPE_INVOICE_OPEN_HOLD_UNTIL } from '@/lib/ticketing/inventory-policy';
import { activePendingInventorySql } from '@/lib/ticketing/inventory-sql';
const seam = vi.hoisted(() => ({ db: undefined as PrismaClient | undefined, refund: vi.fn(), retrieve: vi.fn(), expire: vi.fn(), create: vi.fn(), reads: [] as unknown[] }));
const transaction = new AsyncLocalStorage<boolean>();
vi.mock('@/lib/db', () => ({ get prisma() { expect(transaction.getStore()).not.toBe(true); return seam.db; } }));
vi.mock('@/lib/logger', () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock('next/cache', () => ({ revalidateTag: vi.fn(), revalidatePath: vi.fn() }));
vi.mock('@/lib/integrations/slack-notifications', () => ({ notifySlackRegistrationConfirmed: vi.fn(), retryFailedSlackRegistrationConfirmation: vi.fn() }));
vi.mock('@/lib/integrations/discord-notifications', () => ({ notifyDiscordRegistrationConfirmed: vi.fn(), retryFailedDiscordRegistrationConfirmation: vi.fn() }));
vi.mock('@/lib/stripe', () => ({ stripe: {
  webhooks: { constructEvent: (body: string) => JSON.parse(body) }, refunds: { create: seam.refund },
  checkout: { sessions: { retrieve: seam.retrieve, expire: seam.expire, create: seam.create } },
} }));
vi.mock('@/app/(public)/events/[eventSlug]/register/inventory', async original => ({
  ...await original<typeof import('@/app/(public)/events/[eventSlug]/register/inventory')>(),
  runInventoryTransaction: (work: (tx: Prisma.TransactionClient) => Promise<unknown>) => runInventoryTransactionWithClient(seam.db!, tx => transaction.run(true, () => work(tx))),
}));
import { GET as individualCheckout } from '@/app/api/checkout/route';
import { GET as groupCheckout } from '@/app/api/checkout/group/route';
import { POST } from '@/app/api/webhooks/stripe/route';
import { recordLostBadgeScanOptOut, recordLostSponsorGrant, badgeScanOptOutHolderDigest } from '@/lib/sponsor-consent-server';
const now = new Date('2026-12-06T12:00:00Z'), due = new Date(now.getTime() + 30 * 86400_000);
const relation = { select: { stripeInvoiceId: true, paymentMethod: true, invoice: { select: { status: true } } } };
function signal() { let open!: () => void; const wait = new Promise<void>(resolve => { open = resolve; }); return { open, wait }; }
describeWithPostgres('reservation foundation (#665)', getDb => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(now); vi.clearAllMocks(); seam.reads = [];
    vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', 'true'); vi.stubEnv('STRIPE_SECRET_KEY', 'synthetic'); vi.stubEnv('STRIPE_WEBHOOK_SECRET', 'synthetic');
    seam.db = getDb().client;
    seam.refund.mockImplementation(async () => { expect(transaction.getStore()).not.toBe(true); return { id: 're_fixture', status: 'succeeded' }; });
    seam.create.mockRejectedValue(new Error('Unexpected provider create'));
    seam.retrieve.mockResolvedValue({ status: 'open', url: 'https://checkout.example.test/session' }); seam.expire.mockResolvedValue({ status: 'expired' });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });
  async function fixture(count = 2) {
    const db = getDb().client;
    const event = await db.event.create({ data: { name: 'Reservation', slug: randomUUID(), startDate: now, endDate: now, totalCapacity: count,
      ticketTypes: { create: { name: 'General', price: 1000, quantity: count } } }, include: { ticketTypes: true } });
    const discount = await db.discountCode.create({ data: { eventId: event.id, code: randomUUID(), maxUses: count, discountPercent: 10 } });
    const order = await db.ticketOrder.create({ data: { requestKey: randomUUID(), eventId: event.id, paymentMethod: 'STRIPE', stripeInvoiceId: `in_${randomUUID()}`,
      purchaserFirstName: 'Test', purchaserLastName: 'Buyer', purchaserEmail: 'test@example.com', billingCompany: 'Test', billingContactName: 'Test Buyer', billingEmail: 'test@example.com', billingAddress: 'Test', amountCents: 1000 * count, dueAt: due,
      invoice: { create: { number: randomUUID(), amountCents: 1000 * count, dueAt: due } },
      registrations: { create: Array.from({ length: count }, () => ({ eventId: event.id, ticketTypeId: event.ticketTypes[0].id, discountCodeId: discount.id,
        firstName: 'Test', lastName: 'Buyer', email: 'test@example.com', status: 'PENDING' as const, createdAt: new Date(now.getTime() - 7200_000), inventoryExpiresAt: due, stripeCheckoutSessionId: `cs_${event.id}` })) },
    }, include: { invoice: true, registrations: true } });
    const group = await db.groupOrder.create({ data: { requestKey: randomUUID(), eventId: event.id, ticketTypeId: event.ticketTypes[0].id,
      purchaserFirstName: 'Test', purchaserLastName: 'Buyer', purchaserEmail: 'test@example.com', quantity: count, unitPriceCents: 1000, amountCents: count * 1000,
      paymentMethod: 'STRIPE', claimExpiresAt: due, stripeCheckoutSessionId: `cs_${event.id}`,
      seats: { create: order.registrations.map(row => ({ registration: { connect: { id: row.id } } })) } } });
    const deliver = (subject: 'individual' | 'group') => POST(new NextRequest('http://localhost/api/webhooks/stripe', { method: 'POST', headers: { 'stripe-signature': 'synthetic' }, body: JSON.stringify({ type: 'checkout.session.completed', data: { object: {
      id: `cs_${event.id}`, payment_intent: `pi_${event.id}`, payment_status: 'paid', amount_total: count * 1000, currency: 'usd',
      metadata: { eventId: event.id, ...(subject === 'group' ? { groupOrderId: group.id } : { registrationId: order.registrations[0].id }) },
    } } }) }));
    const snapshot = () => db.registration.findMany({ where: { eventId: event.id }, orderBy: { id: 'asc' } });
    return { db, event, order, group, discount, deliver, snapshot };
  }
  function observeReaders(db: PrismaClient) {
    seam.db = db.$extends({ query: { registration: { findUnique: async ({ args, query }) => {
      if (args.include?.discountCode || args.select?.inventoryExpiresAt) { seam.reads.push((args.select ?? args.include)?.ticketOrder); }
      return query(args);
    } }, groupOrder: { findUnique: async ({ args, query }) => {
      if (args.include?.seats) { seam.reads.push((args.include.seats as { select: { registration: { select: { ticketOrder: unknown } } } }).select.registration.select.ticketOrder); }
      return query(args);
    } } } }) as unknown as PrismaClient;
  }
  it.each(['true', undefined, '', 'false', 'TRUE', '1', ' true '])('flag %s preserves the main contract unless exactly enabled', async flag => {
    const f = await fixture(1); vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', flag);
    const row = await f.db.registration.findUniqueOrThrow({ where: { id: f.order.registrations[0].id }, include: { ticketOrder: { include: { invoice: true } } } });
    expect(effectiveInventoryExpiresAt(row)).toEqual(flag === 'true' ? due : new Date(row.createdAt.getTime() + 3600_000));
    for (const time of [new Date(due.getTime() - 1), due, new Date(due.getTime() + 1)]) {
      const expected = flag !== 'true' || time < due ? 1 : 0;
      expect(await f.db.registration.count({ where: occupyingInventoryWhere({ eventId: f.event.id }, time) })).toBe(expected);
      expect(await f.db.$queryRaw(Prisma.sql`SELECT count(*)::int AS n FROM "Registration" r WHERE r."eventId" = ${f.event.id} AND (${activePendingInventorySql(time)})`)).toEqual([{ n: expected }]);
    }
  });
  it('object, Prisma and SQL policies agree across boundaries and ownership shapes', async () => {
    const f = await fixture(1);
    await f.db.groupSeat.deleteMany({ where: { groupOrderId: f.group.id } });
    for (const ownership of ['none', 'unbound', 'legacy', 'finite', 'empty binding', 'void', 'missing invoice'] as const) {
      await f.db.registration.deleteMany({ where: { eventId: f.event.id } });
      await f.db.ticketOrder.update({ where: { id: f.order.id }, data: { paymentMethod: ownership === 'legacy' ? 'INVOICE' : 'STRIPE', stripeInvoiceId: ownership === 'unbound' ? null : ownership === 'empty binding' ? '' : 'in_fixture' } });
      if (ownership === 'missing invoice') await f.db.ticketInvoice.delete({ where: { id: f.order.invoice!.id } });
      else await f.db.ticketInvoice.update({ where: { id: f.order.invoice!.id }, data: { status: ownership === 'void' ? 'VOID' : 'OUTSTANDING' } });
      const rows = [];
      for (const age of [0, 45 * 60_000 - 1, 45 * 60_000, 60 * 60_000 - 1, 60 * 60_000, 86400_000, now.getTime(), now.getTime() + 1]) for (const expiry of [null, new Date(now.getTime() - 1), now, new Date(now.getTime() + 1), due, STRIPE_INVOICE_OPEN_HOLD_UNTIL]) rows.push({
        eventId: f.event.id, ticketOrderId: ownership === 'none' ? null : f.order.id, ticketTypeId: f.event.ticketTypes[0].id, discountCodeId: f.discount.id,
        firstName: 'Policy', lastName: 'Fixture', email: 'test@example.com', status: 'PENDING' as const, createdAt: new Date(now.getTime() - age), inventoryExpiresAt: expiry,
      });
      await f.db.registration.createMany({ data: rows });
      const actual = await f.db.registration.findMany({ where: { eventId: f.event.id }, include: { ticketOrder: { include: { invoice: true } } } });
      // Independent oracle: catches a shared-policy mutation even if all three adapters drift together.
      const expected = actual.filter(row => (row.createdAt.getTime() > 0 && row.inventoryExpiresAt?.getTime() === STRIPE_INVOICE_OPEN_HOLD_UNTIL.getTime()) ||
        ((ownership === 'legacy' || ownership === 'finite' || ownership === 'empty binding') && (ownership === 'legacy' || row.inventoryExpiresAt === null || row.inventoryExpiresAt > now)) ||
        (row.createdAt.getTime() + (row.inventoryExpiresAt ? 3600_000 : 2700_000) > now.getTime() && (!row.inventoryExpiresAt || row.inventoryExpiresAt > now))).map(row => row.id).sort();
      expect(actual.filter(row => effectiveInventoryExpiresAt(row) > now).map(row => row.id).sort()).toEqual(expected);
      expect((await f.db.registration.findMany({ where: { eventId: f.event.id, ...activePendingWhere(now) }, select: { id: true } })).map(row => row.id).sort()).toEqual(expected);
      expect((await f.db.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT r.id FROM "Registration" r WHERE r."eventId" = ${f.event.id} AND (${activePendingInventorySql(now)})`)).map(row => row.id).sort()).toEqual(expected);
      expect(await f.db.registration.count({ where: { discountCodeId: f.discount.id, ...occupyingInventoryWhere({}, now) } })).toBe(expected.length);
    }
  });
  it('requires owning-order state before evaluating enabled inventory', async () => {
    const f = await fixture(1), row = await f.db.registration.findUniqueOrThrow({ where: { id: f.order.registrations[0].id } });
    // @ts-expect-error Deliberately exercise a reader missing the required relation.
    expect(() => effectiveInventoryExpiresAt(row)).toThrow('Invoice inventory state must be loaded');
  });
  it.each(['individual', 'group'] as const)('%s checkout selects owning orders and respects finite expiry', async subject => {
    for (const flag of ['true', 'false']) for (const expired of [false, true]) {
      const f = await fixture(subject === 'individual' ? 1 : 2); vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', flag); vi.setSystemTime(expired ? due : now); observeReaders(f.db);
      const response = await (subject === 'group' ? groupCheckout(new NextRequest(`http://localhost/api/checkout/group?eventSlug=${f.event.slug}&order=${f.group.accessToken}`)) : individualCheckout(new NextRequest(`http://localhost/api/checkout?eventSlug=${f.event.slug}&registrationId=${f.order.registrations[0].id}`)));
      expect(response.status).toBe(307);
      const active = subject === 'group' && flag === 'true' && !expired;
      expect(response.headers.get('location')).toContain(active ? 'checkout.example.test' : 'error=');
      expect((await f.snapshot()).every(row => row.status === (subject === 'individual' || active ? 'PENDING' : 'CANCELLED'))).toBe(true);
    }
    expect(seam.reads.length).toBeGreaterThan(0); expect(seam.reads).toEqual(seam.reads.map(() => relation));
  });
  it('provider refusal preserves finite invoice holds in a mixed group', async () => {
    const f = await fixture();
    await f.db.groupOrder.update({ where: { id: f.group.id }, data: { stripeCheckoutSessionId: null } });
    const seatsBefore = await f.snapshot(), groupBefore = await f.db.groupOrder.findUniqueOrThrow({ where: { id: f.group.id } });
    seam.create.mockRejectedValue(new Error('Synthetic provider expiry-range refusal'));
    const response = await groupCheckout(new NextRequest(`http://localhost/api/checkout/group?eventSlug=${f.event.slug}&order=${f.group.accessToken}`));
    expect(response.status).toBe(307); expect(response.headers.get('location')).toContain('error=');
    expect(seam.create).toHaveBeenCalledOnce();
    expect(await f.snapshot()).toEqual(seatsBefore);
    expect(await f.db.groupOrder.findUniqueOrThrow({ where: { id: f.group.id } })).toEqual(groupBefore);
    expect(seam.refund).not.toHaveBeenCalled(); expect(seam.expire).not.toHaveBeenCalled();
  });
  it.each(['individual', 'group'] as const)('%s stale captured session preserves ownership, discount counts and replay', async subject => {
    for (const flag of ['true', 'false']) for (const expiry of [due, now]) {
      const f = await fixture(subject === 'individual' ? 1 : 2); vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', flag); observeReaders(f.db);
      await f.db.registration.updateMany({ where: { eventId: f.event.id }, data: { inventoryExpiresAt: expiry } });
      const before = await f.snapshot(), refunds = seam.refund.mock.calls.length;
      expect((await f.deliver(subject)).status).toBe(200);
      const success = subject === 'group' && flag === 'true';
      // Expired finite seats reacquire sequentially; active finite seats consume their existing uses once.
      const settled = await f.snapshot();
      if (subject === 'individual') expect(settled).toEqual(before);
      else expect(settled.map(row => row.status)).toEqual(Array(2).fill(success ? 'GROUP_RESERVED' : 'CANCELLED'));
      expect(await f.db.registration.count({ where: { discountCodeId: f.discount.id, ...occupyingInventoryWhere({}, now) } })).toBe(subject === 'individual' ? (flag === 'true' && expiry <= now ? 0 : 1) : success ? 2 : 0);
      expect(seam.refund.mock.calls.length - refunds).toBe(success ? 0 : 1);
      expect((await f.deliver(subject)).status).toBe(200); expect(await f.snapshot()).toEqual(settled);
      expect(seam.refund.mock.calls.length - refunds).toBe(success ? 0 : 1);
    }
    expect(seam.reads.length).toBeGreaterThan(0); expect(seam.reads).toEqual(seam.reads.map(() => relation));
  });
  it.each(['individual', 'group'] as const)('%s no-order legacy card hold still confirms and replays with either flag', async subject => {
    for (const flag of ['true', 'false']) {
      const f = await fixture(subject === 'individual' ? 1 : 2); vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', flag); observeReaders(f.db);
      await f.db.registration.updateMany({ where: { eventId: f.event.id }, data: { ticketOrderId: null, createdAt: now, inventoryExpiresAt: null } });
      expect((await f.deliver(subject)).status).toBe(200);
      const settled = await f.snapshot(); expect(settled.map(row => row.status)).toEqual(Array(subject === 'individual' ? 1 : 2).fill(subject === 'individual' ? 'CONFIRMED' : 'GROUP_RESERVED'));
      expect((await f.deliver(subject)).status).toBe(200); expect(await f.snapshot()).toEqual(settled); expect(seam.refund).not.toHaveBeenCalled();
    }
  });
  it.each(['individual', 'group'] as const)('%s late card payment recounts competing finite invoice inventory and discounts', async subject => {
    for (const flag of ['true', 'false']) for (const expired of [false, true]) {
      const count = subject === 'individual' ? 1 : 2, f = await fixture(count);
      vi.stubEnv('STRIPE_INVOICE_DUE_DATE_HOLDS', flag); observeReaders(f.db);
      await f.db.registration.updateMany({ where: { ticketOrderId: f.order.id }, data: { inventoryExpiresAt: expired ? now : due } });
      const invoiceSeats = await f.snapshot();
      await f.db.groupSeat.deleteMany({ where: { groupOrderId: f.group.id } });
      const candidates: { id: string }[] = [];
      for (let index = 0; index < count; index++) candidates.push(await f.db.registration.create({ data: {
        eventId: f.event.id, ticketTypeId: f.event.ticketTypes[0].id, discountCodeId: f.discount.id,
        firstName: 'Late', lastName: 'Card', email: 'card@example.com', status: 'PENDING',
        createdAt: new Date(now.getTime() - 7200_000), inventoryExpiresAt: now,
        stripeCheckoutSessionId: `cs_${f.event.id}`, groupSeat: subject === 'group' ? { create: { groupOrderId: f.group.id } } : undefined,
      } }));
      const deliver = () => POST(new NextRequest('http://localhost/api/webhooks/stripe', { method: 'POST', headers: { 'stripe-signature': 'synthetic' }, body: JSON.stringify({ type: 'checkout.session.completed', data: { object: {
        id: `cs_${f.event.id}`, payment_intent: `pi_${f.event.id}`, payment_status: 'paid', amount_total: count * 1000, currency: 'usd',
        metadata: { eventId: f.event.id, ...(subject === 'group' ? { groupOrderId: f.group.id } : { registrationId: candidates[0].id }) },
      } } }) }));
      const refunds = seam.refund.mock.calls.length, success = flag === 'true' && expired;
      expect((await deliver()).status).toBe(200);
      const settled = await f.db.registration.findMany({ where: { id: { in: candidates.map(row => row.id) } }, orderBy: { id: 'asc' } });
      expect(settled.map(row => row.status)).toEqual(Array(count).fill(success ? subject === 'individual' ? 'CONFIRMED' : 'GROUP_RESERVED' : 'CANCELLED'));
      expect(await f.db.registration.findMany({ where: { ticketOrderId: f.order.id }, orderBy: { id: 'asc' } })).toEqual(invoiceSeats);
      expect(await f.db.registration.count({ where: { discountCodeId: f.discount.id, ...occupyingInventoryWhere({}, now) } })).toBe(count);
      expect((await deliver()).status).toBe(200);
      expect(await f.db.registration.findMany({ where: { id: { in: candidates.map(row => row.id) } }, orderBy: { id: 'asc' } })).toEqual(settled);
      expect(seam.refund.mock.calls.length - refunds).toBe(success ? 0 : 1);
    }
    expect(seam.reads.length).toBeGreaterThan(0); expect(seam.reads).toEqual(seam.reads.map(() => relation));
  });
  it.each(['initial read', 'locked read'])('sponsor grant retains finite hold at %s and replays', async phase => {
    const f = await fixture(1), row = f.order.registrations[0];
    if (phase === 'locked read') seam.db = f.db.$extends({ query: { registration: { findUnique: ({ args, query }) => query({ ...args, select: { ...args.select, ticketOrder: relation } }) } } }) as unknown as PrismaClient;
    const job = { registrationId: row.id, eventId: f.event.id, requestedAt: now.toISOString(), choicesBefore: null, holderDigest: badgeScanOptOutHolderDigest(row.id, row.email), grantSponsorSharing: { sponsorTierIds: 'all' as const } };
    expect(await recordLostBadgeScanOptOut(job)).toBe('recorded'); expect(await recordLostSponsorGrant(job)).toBe('recorded');
    expect(await f.db.attendeeConsent.findMany({ where: { eventId: f.event.id }, orderBy: { purpose: 'asc' } })).toEqual([expect.objectContaining({ purpose: 'sponsor_badge_scan', granted: false }), expect.objectContaining({ purpose: 'sponsor_data_sharing', granted: true })]);
    expect(await recordLostSponsorGrant(job)).toBe('superseded'); expect(await f.db.attendeeConsent.count({ where: { eventId: f.event.id } })).toBe(2);
  });
  it.each(['invoice', 'order'])('sponsor grant locks the owning %s until consent commits', async kind => {
    const f = await fixture(1), locked = signal(), release = signal(), row = f.order.registrations[0];
    seam.db = f.db.$extends({ query: { $queryRaw: async ({ args, query }) => { const result = await query(args); if (JSON.stringify(args).includes('Registration')) { locked.open(); await release.wait; } return result; } } }) as unknown as PrismaClient;
    const job = { registrationId: row.id, eventId: f.event.id, requestedAt: now.toISOString(), choicesBefore: null, holderDigest: badgeScanOptOutHolderDigest(row.id, row.email), grantSponsorSharing: { sponsorTierIds: 'all' as const } };
    const granting = recordLostSponsorGrant(job), writer = getDb().newClient();
    try {
      await Promise.race([locked.wait, granting.then(() => { throw new Error('Missed holder lock'); })]);
      const mutate = (tx: Prisma.TransactionClient) => kind === 'invoice' ? tx.ticketInvoice.update({ where: { id: f.order.invoice!.id }, data: { status: 'VOID' } }) : tx.ticketOrder.update({ where: { id: f.order.id }, data: { stripeInvoiceId: null } });
      await expect(writer.$transaction(async tx => { await tx.$executeRaw`SET LOCAL lock_timeout = '100ms'`; await mutate(tx); })).rejects.toThrow();
      release.open(); expect(await granting).toBe('recorded');
      await writer.$transaction(async tx => { await mutate(tx); }); expect(await recordLostSponsorGrant(job)).toBe('registration-inactive');
      expect(await f.db.attendeeConsent.count({ where: { eventId: f.event.id, granted: true } })).toBe(1);
    } finally { release.open(); await granting; await writer.$disconnect(); }
  });
}, { runChild: createSetsidPostgresRunner() });
