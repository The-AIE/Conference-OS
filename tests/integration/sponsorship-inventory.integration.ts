/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { createSetsidPostgresRunner, describeWithPostgres, withPostgresClient } from "../helpers/postgres-harness";
import { privateProof, pauseAfterFirstRead, runProofWorkers, traceTransactions, assertSerializationRetry } from "../helpers/transaction-proof";

import { allocateCompTicketsWithClient } from "@/lib/services/sponsorship";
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
    await db.auditLog.create({ data: { actorType: "SYSTEM", actorId: "proof", action: "unrelated", entityType: "EventSponsor", entityId: randomUUID() } });
    const traces = [{ attempts: 0, conflicts: 0 }, { attempts: 0, conflicts: 0 }];
    let snapshots = 0;
    const attempts = await runProofWorkers([0, 1].map(worker => async wait => withPostgresClient(harness, async client => {
      // The extension only pauses a completed real query. Production owns the
      // transaction, Serializable isolation, conflict classification and retry.
      const observed = pauseAfterFirstRead(client, "SponsorCompTicket", "findMany",
        () => true, wait, () => { snapshots++; });
      return allocateCompTicketsWithClient(traceTransactions(observed, traces[worker]), input);
    })));
    expect(snapshots).toBe(2);
    assertSerializationRetry(traces);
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
      const auditScope = { entityId: { in: [event.id, sponsor.id, ...rows.map(row => row.id)] } };
      expect(await fresh.auditLog.count({ where: auditScope })).toBe(0);
      // A same-allocation row must be detected even with an unrelated audit already present.
      const audit = await fresh.auditLog.create({ data: { actorType: "SYSTEM", actorId: "proof", action: "allocation", entityType: "SponsorCompTicket", entityId: rows[0].id } });
      expect(await fresh.auditLog.count({ where: auditScope })).toBe(1);
      await fresh.auditLog.delete({ where: { id: audit.id } });
      expect(await fresh.domainEvent.count({ where: { eventId: event.id } })).toBe(0);
    });
    await expect(allocateCompTicketsWithClient(db, input)).rejects.toThrow("Allotment exceeded: 0 of 1 remaining; requested 1.");
  }));
}, { runChild: createSetsidPostgresRunner() });
