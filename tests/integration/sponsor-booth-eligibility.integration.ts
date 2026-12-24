/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync } from "node:fs";
import { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { describeWithPostgres, withPostgresClient } from "../helpers/postgres-harness";
import { pauseAfterFirstRead, runProofWorkers, traceTransactions, assertSerializationRetry } from "../helpers/transaction-proof";
import { holdBoothWithClient, setBoothPurchaseAccess } from "@/lib/services/sponsor-booths";
import { holdBooth, confirmBooth, releaseBooth, listBoothsForSponsor } from "@/lib/services/sponsorship";

const store = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock("@/lib/db", () => ({ get prisma() { return store.client; } }));

describeWithPostgres("booth access (#867)", getDb => {
  async function fixture(boothIncluded = false) {
    const db = getDb().client;
    store.client = db;
    const { id: eventId } = await db.event.create({ data: {
      slug: randomUUID(), name: "Test event", startDate: new Date(), endDate: new Date(),
    } });
    const tier = await db.sponsorTier.create({ data: {
      eventId, name: "Test level", price: 0, benefits: [], logoSize: "small", boothIncluded,
    } });
    const sponsor = () => db.eventSponsor.create({ data: {
      event: { connect: { id: eventId } }, tier: { connect: { id: tier.id } },
      sponsor: { create: { companyName: randomUUID(), contactName: "Test", contactEmail: "test@example.com" } },
    } });
    const { id: es } = await sponsor();
    const { id: booth } = await db.boothSpace.create({ data: { eventId, boothNumber: "1", sizeLabel: "small" } });
    const row = () => db.boothSpace.findUniqueOrThrow({ where: { id: booth } });
    return { db, eventId, tier, es, sponsor, booth, row };
  }

  it("requires a grant before listing or holding, then honors a booth-specific tier match", async () => {
    const { db, eventId, tier, es, booth, row } = await fixture();
    expect(await listBoothsForSponsor(es)).toHaveLength(0);
    await expect(holdBooth(eventId, es, booth)).rejects.toThrow();
    await db.boothSpace.update({ where: { id: booth }, data: { tierIds: [tier.id] } });
    expect(await listBoothsForSponsor(es)).toHaveLength(1);
    await holdBooth(eventId, es, booth);
    await confirmBooth(eventId, es, booth);
    await db.boothSpace.update({ where: { id: booth }, data: { tierIds: [] } });
    expect(await listBoothsForSponsor(es)).toHaveLength(0);
    expect(await row()).toMatchObject({ status: "ASSIGNED", eventSponsorId: es });
  });

  it("rechecks tier, size and expiry at confirmation without writing on a refusal", async () => {
    const { db, eventId, tier, es, booth, row } = await fixture(true);
    await holdBooth(eventId, es, booth);
    const other = await db.sponsorTier.create({ data: {
      eventId, name: "New level", price: 0, benefits: [], logoSize: "small",
    } });
    await db.eventSponsor.update({ where: { id: es }, data: { tierId: other.id } });
    await expect(confirmBooth(eventId, es, booth)).rejects.toThrow();
    await db.eventSponsor.update({ where: { id: es }, data: { tierId: tier.id } });
    await db.sponsorTier.update({ where: { id: tier.id }, data: { boothSizeOptions: ["large"] } });
    await expect(confirmBooth(eventId, es, booth)).rejects.toThrow();
    await db.sponsorTier.update({ where: { id: tier.id }, data: { boothSizeOptions: [] } });
    const deadline = new Date(2030, 2, 5, 12);
    await db.boothSpace.update({ where: { id: booth }, data: { heldUntil: deadline } });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(deadline);
    try {
      expect((await listBoothsForSponsor(es))[0].isFree).toBe(true);
      await expect(confirmBooth(eventId, es, booth)).rejects.toThrow(/hold expired/);
    } finally {
      vi.useRealTimers();
    }
    expect(await row()).toMatchObject({ status: "HELD", eventSponsorId: es });
    expect(await db.eventSponsor.findUniqueOrThrow({ where: { id: es } })).toMatchObject({ boothNumber: null });
  });

  it("accepts only a designated purchase for this sponsorship and rechecks on every write", async () => {
    const { db, eventId, es, sponsor, booth, row } = await fixture();
    const initial = { compTickets: 7, note: "unrelated" };
    await db.eventSponsor.update({ where: { id: es }, data: { customBenefits: initial } });
    const addOn = await db.sponsorAddOn.create({ data: { eventId, name: "Booth", price: 0 } });
    const buy = () => db.eventSponsorAddOn.create({ data: { eventSponsorId: es, addOnId: addOn.id } });
    const purchase = await buy();
    const other = await sponsor();
    const foreign = await fixture();
    const otherAddon = await db.sponsorAddOn.create({ data: { eventId: foreign.eventId, name: "Booth", price: 0 } });
    const unrelated = await db.eventSponsorAddOn.create({ data: { eventSponsorId: es, addOnId: otherAddon.id } });
    await expect(setBoothPurchaseAccess(eventId, other.id, purchase.id, true)).rejects.toThrow(/Purchase not found/);
    await expect(setBoothPurchaseAccess(eventId, es, unrelated.id, true)).rejects.toThrow(/Purchase not found/);
    await expect(setBoothPurchaseAccess(foreign.eventId, es, purchase.id, true)).rejects.toThrow(/Sponsorship not found/);
    expect(await listBoothsForSponsor(es)).toHaveLength(0);
    await setBoothPurchaseAccess(eventId, es, purchase.id, true);
    expect(await listBoothsForSponsor(es)).toHaveLength(1);
    await holdBooth(eventId, es, booth);
    await setBoothPurchaseAccess(eventId, es, purchase.id, false);
    expect((await db.eventSponsor.findUniqueOrThrow({ where: { id: es } })).customBenefits).toEqual(initial);
    await expect(confirmBooth(eventId, es, booth)).rejects.toThrow(/unavailable/);
    await releaseBooth(eventId, booth, { eventSponsorId: es });
    expect((await row()).status).toBe("AVAILABLE");
    await setBoothPurchaseAccess(eventId, es, purchase.id, true);
    await db.eventSponsorAddOn.delete({ where: { id: purchase.id } });
    const replacement = await buy();
    expect(await listBoothsForSponsor(es)).toHaveLength(0);
    await setBoothPurchaseAccess(eventId, es, replacement.id, true);
    await holdBooth(eventId, es, booth);
    await confirmBooth(eventId, es, booth);
    expect((await row()).status).toBe("ASSIGNED");
  });

  it("counts partial, total and restored eligibility in the read-only impact query", async () => {
    const { db, eventId, es, tier } = await fixture();
    const query = Prisma.raw(readFileSync("docs/release-architecture/booth-access-impact.sql", "utf8"));
    const report = async () => (await db.$queryRaw<{eventId: string; lostAny: number; lostAll: number}[]>(query))
      .filter(row => row.eventId === eventId);
    expect(await report()).toMatchObject([{ lostAny: 1, lostAll: 1 }]);
    await db.boothSpace.create({ data: { eventId, boothNumber: "2", sizeLabel: "small", tierIds: [tier.id] } });
    expect(await report()).toMatchObject([{ lostAny: 1, lostAll: 0 }]);
    const addOn = await db.sponsorAddOn.create({ data: { eventId, name: "Extra", price: 0 } });
    const purchase = await db.eventSponsorAddOn.create({ data: { eventSponsorId: es, addOnId: addOn.id } });
    await setBoothPurchaseAccess(eventId, es, purchase.id, true);
    expect(await report()).toEqual([]);
  });

  it("serializes two claimants and rejects a stale confirm or release after reassignment", async () => {
    const { db, eventId, es, sponsor, booth, row } = await fixture(true);
    const ids = [es, (await sponsor()).id];
    const traces = ids.map(() => ({ attempts: 0, conflicts: 0 }));
    let reads = 0;
    const results = await runProofWorkers(ids.map((id, index) => async wait => withPostgresClient(getDb(), async client => {
      const observed = pauseAfterFirstRead(client, "BoothSpace", "findFirst",
        args => args.where?.id === booth, wait, () => { reads++; });
      return holdBoothWithClient(traceTransactions(observed, traces[index]), eventId, id, booth);
    })));
    expect(reads).toBe(2);
    assertSerializationRetry(traces);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    const winner = ids[results.findIndex(r => r.status === "fulfilled")];
    const loser = ids[results.findIndex(r => r.status === "rejected")];
    expect(await row()).toMatchObject({ status: "HELD", eventSponsorId: winner });
    await db.boothSpace.update({ where: { id: booth }, data: { heldUntil: new Date(0) } });
    await holdBooth(eventId, loser, booth);
    await expect(releaseBooth(eventId, booth, { eventSponsorId: winner })).rejects.toThrow(/not yours/);
    await expect(confirmBooth(eventId, winner, booth)).rejects.toThrow(/hold expired/);
    expect(await row()).toMatchObject({ status: "HELD", eventSponsorId: loser });
    await releaseBooth(eventId, booth, { eventSponsorId: loser });
    await expect(confirmBooth(eventId, loser, booth)).rejects.toThrow(/hold expired/);
    expect(await row()).toMatchObject({ status: "AVAILABLE", eventSponsorId: null });
  });
});
