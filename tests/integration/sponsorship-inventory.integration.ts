/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { createSetsidPostgresRunner, describeWithPostgres, withPostgresClient } from "../helpers/postgres-harness";
import { privateProof, readBarrier } from "../helpers/transaction-proof";

const state = vi.hoisted(() => ({ context: undefined as AsyncLocalStorage<PrismaClient> | undefined }));
state.context = new AsyncLocalStorage<PrismaClient>();
vi.mock("@/lib/db", () => ({ get prisma() { return state.context!.getStore()!; } }));
import { allocateCompTickets } from "@/lib/services/sponsorship";

describeWithPostgres("sponsorship inventory contention (#428)", getDb => {
  it("allocates the final sponsor pass to one concurrent caller without partial inventory or audit state", privateProof(async () => {
    const harness = getDb(), db = harness.client;
    const event = await db.event.create({ data: {
      slug: randomUUID(), name: "Allocation proof", startDate: new Date(), endDate: new Date(),
      ticketTypes: { create: { name: "General", price: 0, quantity: 10 } },
    }, include: { ticketTypes: true } });
    const tier = await db.sponsorTier.create({ data: {
      eventId: event.id, name: "One pass", price: 0, ticketsIncluded: 1, benefits: [], logoSize: "small",
    } });
    const company = await db.sponsor.create({ data: {
      companyName: "Synthetic", contactName: "Synthetic", contactEmail: "proof@example.com",
    } });
    const sponsor = await db.eventSponsor.create({ data: {
      eventId: event.id, tierId: tier.id, sponsorId: company.id,
    } });
    const input = { eventId: event.id, eventSponsorId: sponsor.id, ticketTypeId: event.ticketTypes[0].id, count: 1 };
    const gate = readBarrier();
    let release!: () => void;
    const committed = new Promise<void>(resolve => { release = resolve; });
    let snapshots = 0;
    const attempts = await Promise.allSettled([0, 1].map(worker => withPostgresClient(harness, async client => {
      let first = true;
      // The extension only pauses a completed real query. Production owns the
      // transaction, Serializable isolation, conflict classification and retry.
      const observed = client.$extends({ query: { sponsorCompTicket: { findMany: async ({ args, query }) => {
        const rows = await query(args);
        if (first) {
          first = false; snapshots++; await gate();
          if (worker === 1) await committed;
        }
        return rows;
      } } } }) as unknown as PrismaClient;
      try { return await state.context!.run(observed, () => allocateCompTickets(input)); }
      finally { if (worker === 0) release(); }
    })));
    expect(snapshots).toBe(2);
    const winners = attempts.filter(result => result.status === "fulfilled");
    const losers = attempts.filter(result => result.status === "rejected");
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(losers[0].reason.message).toBe("Allotment exceeded: 0 of 1 remaining; requested 1.");
    await withPostgresClient(harness, async fresh => {
      const rows = await fresh.sponsorCompTicket.findMany({ where: { eventId: event.id } });
      expect(rows).toHaveLength(1);
      expect(rows[0].id === winners[0].value.seats[0].id).toBe(true);
      expect(rows[0].eventSponsorId === sponsor.id && rows[0].ticketTypeId === input.ticketTypeId).toBe(true);
      expect(rows[0].status).toBe("ALLOCATED");
      expect(rows[0].claimedByRegistrationId).toBeNull();
      expect(await fresh.registration.count({ where: { eventId: event.id } })).toBe(0);
      // This service has no audit/DomainEvent writer today. Assert that contract
      // explicitly rather than inventing a receipt or a new production effect.
      expect(await fresh.auditLog.count()).toBe(0);
      expect(await fresh.domainEvent.count({ where: { eventId: event.id } })).toBe(0);
    });
  }));
}, { runChild: createSetsidPostgresRunner() });
