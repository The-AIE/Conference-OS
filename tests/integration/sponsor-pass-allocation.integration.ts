/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { createSetsidPostgresRunner, describeWithPostgres, withPostgresClient } from "../helpers/postgres-harness";
import { privateProof, pauseAfterFirstRead, runProofWorkers, traceTransactions, assertSerializationRetry } from "../helpers/transaction-proof";
import { allocateCompTicketsWithClient } from "@/lib/services/sponsor-passes";

describeWithPostgres("sponsor ticket allocation (#879)", getDb => {
  async function fixture() {
    const db = getDb().client;
    const event = await db.event.create({ data: {
      slug: randomUUID(), name: "Allocation test", startDate: new Date(), endDate: new Date(),
    } });
    const eventId = event.id;
    const tier = await db.sponsorTier.create({ data: {
      eventId, name: "Synthetic", price: 0, ticketsIncluded: 10, benefits: [], logoSize: "small",
    } });
    async function sponsor() {
      const company = await db.sponsor.create({ data: {
        companyName: randomUUID(), contactName: "Example", contactEmail: "owner@example.test",
      } });
      return db.eventSponsor.create({ data: { eventId, tierId: tier.id, sponsorId: company.id } });
    }
    const a = await sponsor(), b = await sponsor();
    await db.sponsorEntitlementPolicy.create({ data: { eventId, ticketsConfigured: true } });
    const source = await db.sponsorEntitlementSource.create({ data: { eventId, tierId: tier.id } });
    async function ticket(name: string, quantity: number, limit: number | null) {
      const t = await db.ticketType.create({ data: { eventId, name, price: 0, quantity, isComped: true } });
      await db.sponsorTicketRule.create({ data: {
        eventId, ticketTypeId: t.id, restricted: true, classification: name === "Workshop" ? "TRAINING" : "CONFERENCE",
      } });
      if (limit !== null) await db.sponsorTicketAllowance.create({ data: {
        eventId, sourceId: source.id, ticketTypeId: t.id, quantity: limit,
      } });
      return t.id;
    }
    const conf = await ticket("Conference", 10, 2), train = await ticket("Workshop", 6, 1);
    const scope = { eventId, eventSponsorId: a.id };
    const allocate = (ticketTypeId: string, count = 1) =>
      allocateCompTicketsWithClient(db, { ...scope, ticketTypeId, count });
    return { db, a, b, conf, train, ticket, scope, allocate };
  }

  it.each([null, 0])("refuses a crafted restricted ticket with limit %s", async limit => {
    const { db, ticket, allocate, scope } = await fixture();
    const hidden = await ticket("Invited", 9, limit);
    await expect(allocate(hidden)).rejects.toThrow(/unavailable/i);
    expect(await db.sponsorCompTicket.count({ where: scope })).toBe(0);
  });

  it("rejects per-type overages atomically and releases only the revoked type", async () => {
    const { db, allocate, scope, conf, train } = await fixture();
    await expect(allocate(conf, 3)).rejects.toThrow(/unavailable/i);
    expect(await db.sponsorCompTicket.count({ where: scope })).toBe(0);
    const [link] = (await allocate(train)).seats;
    await allocate(conf, 2);
    await expect(allocate(train)).rejects.toThrow(/unavailable/i);
    await db.sponsorCompTicket.update({ where: { id: link.id }, data: { status: "REVOKED" } });
    await allocate(train);
    await expect(allocate(conf)).rejects.toThrow(/unavailable/i);
    expect(await db.sponsorCompTicket.count({ where: { ...scope, status: "ALLOCATED" } })).toBe(3);
  });

  it("refuses stale grants and foreign types before writing", async () => {
    const { db, scope, conf, allocate } = await fixture();
    const foreign = await fixture();
    await expect(allocate(foreign.train)).rejects.toThrow(/not found|unavailable/i);
    await db.sponsorTicketAllowance.deleteMany({ where: { eventId: scope.eventId, ticketTypeId: conf } });
    await expect(allocate(conf)).rejects.toThrow(/unavailable/i);
    expect(await db.sponsorCompTicket.count({ where: scope })).toBe(0);
  });

  it("limits choices by budget, current open links and event scope", async () => {
    const { sponsorPassAvailability } = await import("@/lib/services/sponsor-pass-availability");
    const { db, b, scope, conf, train, ticket, allocate } = await fixture();
    const other = { ...scope, eventSponsorId: b.id };
    await ticket("Private", 5, null);
    expect(await sponsorPassAvailability(db, scope, 1)).toEqual(new Map([[conf, 1], [train, 1]]));
    expect(await sponsorPassAvailability(db, scope, 0)).toEqual(new Map());
    await db.event.update({ where: { id: scope.eventId }, data: { totalCapacity: 1 } });
    const [link] = (await allocate(train)).seats;
    expect(await sponsorPassAvailability(db, other, 3)).toEqual(new Map());
    await db.sponsorCompTicket.update({ where: { id: link.id }, data: { claimTokenExpiresAt: new Date(0) } });
    expect(await sponsorPassAvailability(db, other, 3)).toEqual(new Map([[conf, 1], [train, 1]]));
    expect(await sponsorPassAvailability(db, scope, 3)).toEqual(new Map([[conf, 1]]));
  });

  it.each(["inactive", "wrong-ticket", "non-selection", "empty-options"] as const)(
    "hides and refuses a newly unusable training choice (%s) without revoking an issued pass",
    async mode => {
      const { sponsorPassAvailability } = await import("@/lib/services/sponsor-pass-availability");
      const { db, b, scope, conf, train, allocate } = await fixture();
      const other = { ...scope, eventSponsorId: b.id };
      const question = await db.registrationQuestion.create({ data: {
        eventId: scope.eventId, label: "Choose workshop", type: "SELECT",
        options: ["Intro"], ticketTypeIds: [train], active: true,
      } });
      await db.sponsorTicketRule.update({
        where: { ticketTypeId_eventId: { ticketTypeId: train, eventId: scope.eventId } },
        data: { requiredTrainingQuestionId: question.id },
      });
      const [issued] = (await allocate(train)).seats;
      expect(await sponsorPassAvailability(db, other, 3)).toEqual(new Map([[conf, 2], [train, 1]]));
      const invalid = mode === "inactive" ? { active: false }
        : mode === "wrong-ticket" ? { ticketTypeIds: [conf] }
        : mode === "non-selection" ? { type: "TEXT" as const } : { options: ["", " "] };
      await db.registrationQuestion.update({ where: { id: question.id }, data: invalid });

      // The picker and the authoritative transaction must agree. The other
      // sponsor has not used any allowance and inventory remains available.
      expect(await sponsorPassAvailability(db, other, 3)).toEqual(new Map([[conf, 2]]));
      await expect(allocateCompTicketsWithClient(db, {
        ...other, ticketTypeId: train, count: 1,
      })).rejects.toThrow(/unavailable/i);
      expect(await db.sponsorCompTicket.count({ where: { eventId: scope.eventId } })).toBe(1);
      expect(await db.sponsorCompTicket.findUnique({ where: { id: issued.id }, select: { status: true } }))
        .toEqual({ status: "ALLOCATED" });
      expect(await db.registration.count({ where: { eventId: scope.eventId } })).toBe(0);

      // Reactivation with an applicable multi-choice restores new issuance;
      // the original pass must neither be reissued nor silently removed.
      await db.registrationQuestion.update({ where: { id: question.id }, data: {
        active: true, type: "MULTISELECT", options: ["Intro"], ticketTypeIds: [train],
      } });
      expect(await sponsorPassAvailability(db, other, 3)).toEqual(new Map([[conf, 2], [train, 1]]));
      await allocateCompTicketsWithClient(db, { ...other, ticketTypeId: train, count: 1 });
      expect(await db.sponsorCompTicket.count({ where: { eventId: scope.eventId } })).toBe(2);
      expect(await db.registration.count({ where: { eventId: scope.eventId } })).toBe(0);
    },
  );

  it.each(["type", "inventory", "event"] as const)("serializes the last %s slot", privateProof(async (mode) => {
    const { db, a, b, conf, train, scope } = await fixture();
    const { eventId } = scope;
    if (mode === "inventory") await db.ticketType.update({ where: { id: train }, data: { quantity: 1 } });
    if (mode === "event") await db.event.update({ where: { id: eventId }, data: { totalCapacity: 1 } });
    const traces = [{ attempts: 0, conflicts: 0 }, { attempts: 0, conflicts: 0 }];
    let snapshots = 0;
    const results = await runProofWorkers([0, 1].map(i => async wait => withPostgresClient(getDb(), async client => {
      const observed = pauseAfterFirstRead(client, "SponsorCompTicket", "findMany",
        () => true, wait, () => { snapshots++; });
      return allocateCompTicketsWithClient(traceTransactions(observed, traces[i]), {
        eventId, count: 1, eventSponsorId: i === 0 || mode === "type" ? a.id : b.id,
        ticketTypeId: i === 0 || mode !== "event" ? train : conf,
      });
    })));
    expect(snapshots).toBe(2);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    assertSerializationRetry(traces);
    const loser = results.find(r => r.status === "rejected");
    expect(loser?.reason.message).toMatch(/unavailable/i);
    expect(await db.sponsorCompTicket.count({ where: { eventId } })).toBe(1);
    expect(await db.registration.count({ where: { eventId } })).toBe(0);
  }));
}, { runChild: createSetsidPostgresRunner() });
