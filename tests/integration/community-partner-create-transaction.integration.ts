/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { describeWithPostgres } from "../helpers/postgres-harness";

const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/db", () => ({ get prisma() { return state.client; } }));

import * as partners from "@/lib/community-partners";
import {
  isCommunityPartnerTier,
  parseCommunityPartnerNotes,
} from "@/lib/community-partners-core";

describeWithPostgres("new partner creation transaction (#888)", getDb => {
  async function fixture() {
    const db = getDb().client as PrismaClient;
    state.client = db;
    const event = await db.event.create({ data: {
      slug: randomUUID(), name: "Synthetic", startDate: new Date(), endDate: new Date(),
    } });
    const input = {
      name: "Synthetic " + randomUUID(), quota: 4, contactName: "Synthetic contact",
      contactEmail: randomUUID() + "@example.test", website: null, logoUrl: null, notes: "Keep notes",
    };
    async function snapshot() {
      return Promise.all([
        db.sponsorTier.count({ where: { eventId: event.id } }),
        db.affiliateOrganization.count({ where: { eventId: event.id } }),
        db.sponsor.count({ where: { companyName: input.name } }),
        db.eventSponsor.count({ where: { eventId: event.id } }),
        db.orgPartnerContact.count({ where: { email: input.contactEmail } }),
      ]);
    }
    return { db, event, input, snapshot };
  }

  it("rolls back even tier and both contact rows when the caller's later step fails", async () => {
    const { db, event, input, snapshot } = await fixture();
    const before = await snapshot();
    await expect(db.$transaction(async tx => {
      const create = partners.createCommunityPartnerInTransaction;
      const result = await create(tx, event.id, input);
      expect(await tx.eventSponsor.findUnique({ where: { id: result.eventSponsorId } }))
        .toMatchObject({ eventId: event.id, sponsorId: result.sponsorId, affiliateOrganizationId: result.id });
      expect(await tx.orgPartnerContact.count({ where: { email: input.contactEmail } })).toBe(2);
      throw new Error("synthetic later approval failure");
    }, { isolationLevel: "Serializable" })).rejects.toThrow("synthetic later approval failure");
    expect(await snapshot()).toEqual(before);
  });

  it("uses only an eligible same-event LEVEL tier, preserves typed and reciprocal links", async () => {
    const { db, event, input } = await fixture();
    const wrong = await db.sponsorTier.create({ data: {
      eventId: event.id, name: "Community Partner", kind: "MEDIA", price: 0, benefits: [], logoSize: "small",
    } });
    const created = await partners.createCommunityPartner(event.id, input);
    expect(Object.keys(created)).toEqual(["id"]);
    const org = await db.affiliateOrganization.findUniqueOrThrow({ where: { id: created.id } });
    const row = await db.eventSponsor.findFirstOrThrow({
      where: { eventId: event.id, sponsor: { companyName: input.name } },
      include: { tier: true },
    });
    expect(row.tierId).not.toBe(wrong.id);
    expect(isCommunityPartnerTier(row.tier)).toBe(true);
    expect(row.affiliateOrganizationId).toBe(org.id);
    for (const notes of [row.notes, org.notes]) {
      expect(parseCommunityPartnerNotes(notes)).toMatchObject({
        affiliateOrgId: org.id, eventSponsorId: row.id, freeText: input.notes,
      });
    }
    expect(await db.orgPartnerContact.count({ where: { email: input.contactEmail } })).toBe(2);
  });

  it("does not name-match an existing affiliate or change the previous rows", async () => {
    const { db, event, input, snapshot } = await fixture();
    await db.affiliateOrganization.create({ data: { eventId: event.id, name: input.name, quota: 2 } });
    const before = await snapshot();
    await expect(db.$transaction(tx => partners.createCommunityPartnerInTransaction(tx, event.id, input),
      { isolationLevel: "Serializable" })).rejects.toThrow("An affiliate organization with this name already exists.");
    expect(await snapshot()).toEqual(before);
  });
});
