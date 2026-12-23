/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';
import { Prisma, type PrismaClient } from '@prisma/client';
import { createSetsidPostgresRunner, describeWithPostgres } from '../helpers/postgres-harness';
const m = vi.hoisted(() => ({ client: undefined as unknown, active: false, log: vi.fn(), effect: vi.fn(), cleanup: vi.fn(), invoice: vi.fn(), intent: vi.fn() }));
vi.mock('@/lib/db', () => ({ get prisma() { if (m.active) throw new Error('Root client inside callback'); return m.client; } }));
vi.mock('@/lib/event-permission', () => ({ requireEventPermission: async () => 'actor', requireSiteAdmin: async () => 'actor' }));
vi.mock('@/lib/auth', () => ({ requireAdmin: async () => 'actor' }));
vi.mock('@/lib/logger', async original => ({ ...await original<typeof import('@/lib/logger')>(), createLogger: () => ({ error: m.log, warn: m.log }) }));
vi.mock('next/cache', () => ({ revalidatePath: m.effect, revalidateTag: m.effect, updateTag: m.effect, unstable_cache: (fn: unknown) => fn }));
vi.mock('@/lib/uploadthing-cleanup', () => ({ deleteUploadThingFiles: m.cleanup }));
vi.mock('@/lib/stripe', () => ({ stripe: { invoices: { retrieve: m.invoice }, paymentIntents: { retrieve: m.intent } } }));
vi.mock('@/lib/ticketing/invoice-due-holds', () => ({ invoiceDueDateHoldsEnabled: () => false }));
import { assignAddOnAction } from '@/app/(admin)/organizer/events/[slug]/sponsorship/actions';
import { deleteEvent } from '@/app/(admin)/organizer/events/[slug]/settings/actions/lifecycle';
import { saveOrganization } from '@/app/(admin)/organizer/organization/actions';
import { upsertNavItem } from '@/lib/nav-items-actions';
import { handleTicketInvoiceEvent } from '@/lib/payments/ticket-invoice';

describeWithPostgres('retry effect boundaries and fixed transports (#429)', getDb => {
  beforeEach(() => { vi.resetAllMocks(); m.active = false; m.client = getDb().client; m.cleanup.mockResolvedValue(undefined); });
  // A separate connection commits after this transaction takes its snapshot. The final UPDATE
  // produces a real PostgreSQL serialization failure and rolls back the entire business callback.
  async function contention(conflicts: number) {
    const db = getDb().client;
    const competitor = getDb().newClient();
    const row = await db.newsletterSubscriber.create({ data: { email: `${randomUUID()}@example.com`, source: '0' } });
    let attempts = 0;
    const codes: string[] = [];
    m.client = new Proxy(db, { get(target, key, receiver) {
      if (key !== '$transaction') return Reflect.get(target, key, receiver);
      return async (work: (tx: Prisma.TransactionClient) => Promise<unknown>, options: object) => {
        attempts++;
        let release!: () => void;
        let collide = false;
        const snapshotReady = new Promise<void>(resolve => { release = resolve; });
        const competingWrite = snapshotReady.then(async () => {
          if (collide) await competitor.newsletterSubscriber.update({ where: { id: row.id }, data: { source: String(attempts) } });
        });
        try {
          return await target.$transaction(async tx => {
            m.active = true;
            try {
              await tx.newsletterSubscriber.findUniqueOrThrow({ where: { id: row.id } });
              const result = await work(tx);
              collide = attempts <= conflicts;
              release();
              await competingWrite;
              await tx.newsletterSubscriber.update({ where: { id: row.id }, data: { source: 'committed' } });
              return result;
            } finally { m.active = false; }
          }, options);
        } catch (error) {
          if (error instanceof Prisma.PrismaClientKnownRequestError) codes.push(error.code);
          throw error;
        } finally { release(); await competingWrite; }
      };
    } });
    return { attempts: () => attempts, codes, stop: () => competitor.$disconnect() };
  }
  it.each([1, 3])('organization commits once or returns exact exhaustion after %s real conflicts', async conflicts => {
    const db = getDb().client;
    await db.organization.deleteMany();
    const org = await db.organization.create({ data: { name: 'Before' } });
    const race = await contention(conflicts);
    try {
      expect(await saveOrganization({ name: 'After' })).toEqual(conflicts === 3
        ? { ok: false, code: 'ERR_API_006', status: 409, message: 'Request conflicts with current resource state' } : { ok: true });
      expect(race.codes).toEqual(Array(conflicts).fill('P2034'));
      expect(race.attempts()).toBe(conflicts === 3 ? 3 : 2);
      expect((await db.organization.findUniqueOrThrow({ where: { id: org.id } })).name).toBe(conflicts === 3 ? 'Before' : 'After');
      expect(m.effect).toHaveBeenCalledTimes(conflicts === 3 ? 0 : 4);
    } finally { await race.stop(); }
  });
  async function sponsorshipFixture() {
    const db = getDb().client;
    const event = await db.event.create({ data: { name: 'Sponsorship race', slug: randomUUID(), startDate: new Date(), endDate: new Date() } });
    const tier = await db.sponsorTier.create({ data: { eventId: event.id, name: 'Gold', price: 0, benefits: [], logoSize: 'medium' } });
    const sponsor = await db.sponsor.create({ data: { companyName: 'Company', contactName: 'Person', contactEmail: 'person@example.com' } });
    const es = await db.eventSponsor.create({ data: { eventId: event.id, tierId: tier.id, sponsorId: sponsor.id } });
    const addon = await db.sponsorAddOn.create({ data: { eventId: event.id, name: 'Addon', price: 0, inventory: 5 } });
    return { event, es, addon };
  }
  it('sponsorship returns canonical conflict after three real P2034 races, without purchase or effects', async () => {
    const { event, es, addon } = await sponsorshipFixture();
    const race = await contention(3);
    try {
      expect(await assignAddOnAction(event.slug, es.id, addon.id)).toEqual({ success: false, error: 'Request conflicts with current resource state', code: 'ERR_API_006', status: 409 });
      expect(race.codes).toEqual(['P2034', 'P2034', 'P2034']);
      expect(await getDb().client.eventSponsorAddOn.count({ where: { eventSponsorId: es.id } })).toBe(0);
      expect(m.effect).not.toHaveBeenCalled();
      expect(m.log.mock.calls).toEqual([['Sponsorship action failed:', undefined, { name: 'AppError', code: 'ERR_API_006' }]]);
    } finally { await race.stop(); }
  });
  it('sponsorship maps a real concurrent P2002 purchase loser without retry or post-commit effects', async () => {
    const db = getDb().client, competitor = getDb().newClient();
    const { event, es, addon } = await sponsorshipFixture();
    let attempts = 0;
    const codes: string[] = [];
    m.client = new Proxy(db, { get(target, key, receiver) {
      if (key !== '$transaction') return Reflect.get(target, key, receiver);
      return (work: (tx: Prisma.TransactionClient) => Promise<unknown>, options: object) => target.$transaction(async tx => {
        attempts++;
        return work(new Proxy(tx, { get(client, model, receiver) {
          if (model !== 'eventSponsorAddOn') return Reflect.get(client, model, receiver);
          return new Proxy(client.eventSponsorAddOn, { get(delegate, method, receiver) {
            if (method !== 'create') return Reflect.get(delegate, method, receiver);
            return async (args: Prisma.EventSponsorAddOnCreateArgs) => {
              await competitor.eventSponsorAddOn.create({ data: { eventSponsorId: es.id, addOnId: addon.id } });
              try { return await delegate.create(args); } catch (error) {
                if (error instanceof Prisma.PrismaClientKnownRequestError) codes.push(error.code);
                throw error;
              }
            };
          } });
        } }));
      }, options);
    } });
    try {
      expect(await assignAddOnAction(event.slug, es.id, addon.id)).toEqual({ success: false, error: 'Request conflicts with current resource state', code: 'ERR_API_006', status: 409 });
      expect(codes).toEqual(['P2002']); expect(attempts).toBe(1);
      expect(await db.eventSponsorAddOn.count({ where: { eventSponsorId: es.id } })).toBe(1);
      expect(m.effect).not.toHaveBeenCalled();
      expect(m.log.mock.calls).toEqual([['Sponsorship action failed:', undefined, { name: 'AppError', code: 'ERR_API_006' }]]);
    } finally { await competitor.$disconnect(); }
  });
  it('navigation commits its write and preserves an ordinary post-commit P2034 failure', async () => {
    const db = getDb().client;
    const error = new Prisma.PrismaClientKnownRequestError('SYNTHETIC_PRIVATE_429', { code: 'P2034', clientVersion: 'test' });
    m.effect.mockImplementation(() => { throw error; });
    const label = randomUUID();
    await expect(upsertNavItem({ scope: 'SITE', placement: 'HEADER', label, href: '/about', external: false, visible: true })).rejects.toBe(error);
    expect(await db.navItem.count({ where: { label } })).toBe(1);
    expect(m.effect).toHaveBeenCalledTimes(1);
  });
  it('unrelated foreign key rolls back deletion and emits one fixed marker after the callback', async () => {
    const db = getDb().client;
    const event = await db.event.create({ data: { name: 'SYNTHETIC_PRIVATE_429', slug: randomUUID(), startDate: new Date(), endDate: new Date() } });
    await db.$executeRaw`CREATE TABLE "RetryBoundaryFixture" ("eventId" TEXT REFERENCES "Event"("id") ON DELETE RESTRICT)`;
    try {
      await db.$executeRaw`INSERT INTO "RetryBoundaryFixture" ("eventId") VALUES (${event.id})`;
      const phases: boolean[] = []; m.log.mockImplementation(() => phases.push(m.active));
      const race = await contention(0);
      try {
        await expect(deleteEvent(event.id)).rejects.toThrow('Failed to delete event.');
        expect(await db.event.count({ where: { id: event.id } })).toBe(1);
        expect(m.log.mock.calls).toEqual([['deleteEvent rolled back on an unrelated foreign key', undefined, { name: 'UnrelatedForeignKeyPreventsDeletion', code: 'ERR_DB_002' }]]);
        expect(phases).toEqual([false]);
        expect(m.cleanup).not.toHaveBeenCalled(); expect(m.effect).not.toHaveBeenCalled();
        expect(JSON.stringify(m.log.mock.calls)).not.toContain(event.id);
      } finally { await race.stop(); }
    } finally { await db.$executeRaw`DROP TABLE "RetryBoundaryFixture"`; }
  });
  it.each([2, 4])('invoice observations remain outside %s real conflicting attempts with mock providers', async conflicts => {
    const db: PrismaClient = getDb().client;
    const event = await db.event.create({ data: { name: 'Invoice boundary', slug: randomUUID(), startDate: new Date(), endDate: new Date() } });
    const order = await db.ticketOrder.create({ data: { requestKey: randomUUID(), eventId: event.id, amountCents: 100, dueAt: new Date(),
      purchaserFirstName: 'Fixture', purchaserLastName: 'Buyer', purchaserEmail: 'fixture@example.com', billingCompany: 'Fixture', billingContactName: 'Fixture', billingEmail: 'fixture@example.com', billingAddress: 'Fixture',
      stripeInvoiceId: `in_${randomUUID()}`, invoice: { create: { number: randomUUID(), amountCents: 100, dueAt: new Date() } },
    }, include: { invoice: true } });
    m.invoice.mockImplementation(async () => {
      expect(m.active).toBe(false);
      // Evidence changes after the root read but before the transaction, without provider I/O.
      await db.ticketInvoice.update({ where: { id: order.invoice!.id }, data: { amountCents: 101 } });
      return { id: order.stripeInvoiceId, status: 'paid', currency: 'usd', amount_paid: 100, amount_due: 100, payments: { has_more: false, data: [{ status: 'paid', amount_paid: 100, currency: 'usd', payment: { type: 'payment_intent', payment_intent: 'pi_fixture' } }] } };
    });
    m.intent.mockImplementation(async () => { expect(m.active).toBe(false); return { id: 'pi_fixture', status: 'succeeded', amount: 100, amount_received: 100, currency: 'usd' }; });
    const phases: boolean[] = []; m.log.mockImplementation(() => phases.push(m.active));
    const race = await contention(conflicts);
    try {
      const action = handleTicketInvoiceEvent({ type: 'invoice.paid', data: { object: { id: order.stripeInvoiceId! } } });
      if (conflicts === 4) await expect(action).rejects.toMatchObject({ code: 'P2034' }); else await action;
      expect(race.codes).toEqual(Array(conflicts).fill('P2034'));
      expect(race.attempts()).toBe(conflicts === 4 ? 4 : 3);
      expect(phases).toEqual(conflicts === 4 ? [] : [false]);
      expect(m.log.mock.calls).toEqual(conflicts === 4 ? [] : [['Ticket invoice evidence rejected', { reason: 'local_evidence_changed' }]]);
      expect(m.invoice).toHaveBeenCalledTimes(1); expect(m.intent).toHaveBeenCalledTimes(1);
      expect((await db.ticketInvoice.findUniqueOrThrow({ where: { id: order.invoice!.id } })).status).toBe('OUTSTANDING');
    } finally { await race.stop(); }
  });
}, { runChild: createSetsidPostgresRunner() });
