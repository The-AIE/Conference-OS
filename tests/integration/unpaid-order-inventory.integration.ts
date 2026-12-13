/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { cleanupExpiredPendingRegistrationsWithClient,
  createRegistrationInInventoryTransaction,
  createRegistrationWithInventoryClient,
  occupyingInventoryWhere,
  runInventoryTransactionWithClient,
} from "@/app/(public)/events/[eventSlug]/register/inventory-core";
import { describeWithPostgres } from "../helpers/postgres-harness";
import { effectiveInventoryExpiresAt } from '@/lib/ticketing/inventory-policy';
import { activePendingWhere, expiredPendingWhere } from '@/app/(public)/events/[eventSlug]/register/inventory-core';
import { getDiscountCodePageWithClient } from '@/lib/ticketing-data';
import { parseDiscountCodeQuery } from '@/lib/ticketing-query';
const HOUR = 60 * 60 * 1000;
describeWithPostgres("unpaid order inventory holds (#524)", (getDb) => {
  async function fixture(kind: "invoice" | "group invoice" | "group card", age: number, paid = false) {
    const db = getDb().client;
    const now = new Date();
    const event = await db.event.create({ data: { name: "Bounded holds", slug: `holds-${randomUUID()}`,
        startDate: now, endDate: now, ticketSaleOpen: true, totalCapacity: 1,
        ticketTypes: { create: { name: "Last seat", price: 1000, quantity: 1 } }, },
      include: { ticketTypes: true }, }); const ticketTypeId = event.ticketTypes[0].id;
    const invoice = kind !== "group card" ? await db.ticketOrder.create({ data: { requestKey: randomUUID(), eventId: event.id,
        purchaserFirstName: "Test", purchaserLastName: "Buyer", purchaserEmail: "buyer@example.com",
        billingCompany: "Example", billingContactName: "Test Buyer", billingEmail: "buyer@example.com",
        billingAddress: "Example address", amountCents: 1000, dueAt: new Date(now.getTime() + 30 * 24 * HOUR), paymentStatus: paid ? "PAID" : "PENDING", },
    }) : null; const group = kind !== "invoice" ? await db.groupOrder.create({ data: { requestKey: randomUUID(), eventId: event.id, ticketTypeId,
        purchaserFirstName: "Test", purchaserLastName: "Buyer", purchaserEmail: "buyer@example.com",
        quantity: 1, unitPriceCents: 1000, amountCents: 1000,
        paymentMethod: kind === "group card" ? "STRIPE" : "INVOICE",
        paymentStatus: paid ? "PAID" : "PENDING", status: paid ? "ACTIVE" : "PENDING",
        claimExpiresAt: new Date(now.getTime() + 14 * 24 * HOUR), ticketOrderId: invoice?.id, },
    }) : null; const row = await db.registration.create({ data: { eventId: event.id, ticketTypeId, ticketOrderId: invoice?.id,
        firstName: "Unclaimed", lastName: "Seat", email: "buyer@example.com",
        status: paid ? (group ? "GROUP_RESERVED" : "CONFIRMED") : "PENDING",
        createdAt: new Date(now.getTime() - age),
        // Exercise pre-fix rows whose stored deadline is still days away.
        inventoryExpiresAt: new Date(now.getTime() + (kind === "group card" ? 24 : 30 * 24) * HOUR),
        ...(group ? { groupSeat: { create: { groupOrderId: group.id } } } : {}), }, });
    return { row, now, scope: { eventId: event.id },
      input: { requireTicketSalesOpen: true, data: { eventId: event.id, ticketTypeId, firstName: "Next", lastName: "Buyer", email: "next@example.com",
        status: "CONFIRMED" as const, } }, }; }
  async function releasesStale(kind: Parameters<typeof fixture>[0]) {
      const db = getDb();
      const f = await fixture(kind, HOUR);
      // Force both SERIALIZABLE transactions to observe the old seat before cleanup.
      let arrivals = 0;
      let open!: () => void;
      const barrier = new Promise<void>(resolve => { open = resolve; });
      const clients = [db.newClient(), db.newClient()];
      try {
        const outcomes = await Promise.allSettled(clients.map(client => {
          let firstAttempt = true;
          return runInventoryTransactionWithClient(client, async tx => {
            if (firstAttempt) { firstAttempt = false;
              await tx.registration.findUniqueOrThrow({ where: { id: f.row.id } });
              if (++arrivals === 2) open();
              await barrier; }
            return createRegistrationInInventoryTransaction(tx, f.input); }); }));
        expect(outcomes.filter(result => result.status === "fulfilled")).toHaveLength(1);
        const rejected = outcomes.find(result => result.status === "rejected");
        expect(rejected?.status === "rejected" && rejected.reason).toMatchObject({ code: "TICKET_SOLD_OUT" });
        expect(await db.client.registration.findUnique({ where: { id: f.row.id } })).toMatchObject({ status: "CANCELLED" });
        expect(await db.client.registration.count({ where: occupyingInventoryWhere(f.scope) })).toBe(1);
        expect(await cleanupExpiredPendingRegistrationsWithClient(db.client, f.scope)).toBe(0);
      } finally {
        for (const client of clients) await client.$disconnect(); } }
  async function sweepsStale(kind: Parameters<typeof fixture>[0]) {
      const f = await fixture(kind, HOUR);
      const db = getDb().client;
      expect(await cleanupExpiredPendingRegistrationsWithClient(db, f.scope, f.now)).toBe(1);
      expect(await cleanupExpiredPendingRegistrationsWithClient(db, f.scope, f.now)).toBe(0);
      expect(await db.registration.findUnique({ where: { id: f.row.id } })).toMatchObject({ status: "CANCELLED" }); }
  async function keepsFreshAndPaid(kind: Parameters<typeof fixture>[0]) {
      const db = getDb().client;
      for (const paid of [false, true]) {
        const f = await fixture(kind, paid ? 90 * 24 * HOUR : 10 * 60 * 1000, paid);
        expect(await cleanupExpiredPendingRegistrationsWithClient(db, f.scope, f.now)).toBe(0);
        await expect(createRegistrationWithInventoryClient(db, f.input)).rejects.toMatchObject({ code: "TICKET_SOLD_OUT" });
        expect(await db.registration.findUnique({ where: { id: f.row.id } })).toMatchObject({ status: f.row.status });
        expect(await db.registration.count({ where: f.scope })).toBe(1); } }
  it('releases a stale invoice to exactly one concurrent buyer', () => releasesStale('invoice'));
  it('sweeps a stale invoice idempotently at the exact deadline', () => sweepsStale('invoice'));
  it('keeps a fresh invoice and never releases a paid one', () => keepsFreshAndPaid('invoice'));
  it('releases a stale group invoice to exactly one concurrent buyer', () => releasesStale('group invoice'));
  it('sweeps a stale group invoice idempotently at the exact deadline', () => sweepsStale('group invoice'));
  it('keeps a fresh group invoice and never releases a paid one', () => keepsFreshAndPaid('group invoice'));
  it('releases a stale group card to exactly one concurrent buyer', () => releasesStale('group card'));
  it('sweeps a stale group card idempotently at the exact deadline', () => sweepsStale('group card'));
  it('keeps a fresh group card and never releases a paid one', () => keepsFreshAndPaid('group card'));
  it('agrees across pure, Prisma and SQL hold policies before, at and after every cutoff (#524)', async () => {
    const db = getDb().client;
    for (const kind of ['ceiling', 'explicit', 'legacy'] as const) {
      const f = await fixture('invoice', kind === 'ceiling' ? HOUR : kind === 'legacy' ? 45 * 60_000 : 10 * 60_000);
      const discount = await db.discountCode.create({ data: { eventId: f.scope.eventId, code: `BOUNDARY-${randomUUID()}`, discountPercent: 10 } });
      const row = await db.registration.update({ where: { id: f.row.id }, data: { discountCodeId: discount.id,
        inventoryExpiresAt: kind === 'legacy' ? null : kind === 'explicit' ? f.now : f.row.inventoryExpiresAt }, include: { ticketOrder: { include: { invoice: true } } } });
      expect(effectiveInventoryExpiresAt(row)).toEqual(f.now);
      for (const offset of [-1, 0, 1]) {
        const now = new Date(f.now.getTime() + offset);
        const active = offset < 0 ? 1 : 0;
        expect(Number(effectiveInventoryExpiresAt(row) > now)).toBe(active);
        expect(await db.registration.count({ where: { ...f.scope, ...activePendingWhere(now) } })).toBe(active);
        expect(await db.registration.count({ where: expiredPendingWhere(f.scope, now) })).toBe(1 - active);
        const page = await getDiscountCodePageWithClient(db, f.scope.eventId, parseDiscountCodeQuery({}), now);
        expect(page.rows[0].activeHoldCount).toBe(active); } } });
});
