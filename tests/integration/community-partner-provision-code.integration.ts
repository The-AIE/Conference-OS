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

import { createCommunityPartnerInTransaction } from "@/lib/community-partners";
import { initializePartnerDiscountCodeInTransaction } from "@/lib/partner-discount-code-server";
import {
  isPartnerDiscountCodePublished,
  readPartnerDiscountCodeId,
} from "@/lib/partner-discount-code";

describeWithPostgres("compose partner creation and optional code (#888)", getDb => {
  async function fixture() {
    const db = getDb().client as PrismaClient;
    state.client = db;
    const event = await db.event.create({ data: {
      slug: randomUUID(), name: "Synthetic event", startDate: new Date(), endDate: new Date(),
      ticketSaleOpen: false,
    } });
    const code = await db.discountCode.create({ data: {
      eventId: event.id, code: randomUUID(), discountPercent: 10,
    } });
    function input() {
      return {
        name: "Synthetic " + randomUUID(), contactName: "Synthetic contact",
        contactEmail: randomUUID() + "@example.test", quota: 4,
        logoUrl: null, website: null, notes: null,
      };
    }
    type Input = ReturnType<typeof input>;
    async function provision(partner: Input, codeId: string | null, fail = false) {
      return db.$transaction(async tx => {
        const created = await createCommunityPartnerInTransaction(tx, event.id, partner);
        await initializePartnerDiscountCodeInTransaction(tx, event.id, created.eventSponsorId, codeId);
        if (fail) throw new Error("synthetic approval failure after code");
        return created;
      }, { isolationLevel: "Serializable" });
    }
    async function snapshot(partner: Input) {
      return Promise.all([
        db.sponsorTier.count({ where: { eventId: event.id } }),
        db.affiliateOrganization.count({ where: { eventId: event.id } }),
        db.sponsor.count({ where: { companyName: partner.name } }),
        db.eventSponsor.count({ where: { eventId: event.id } }),
        db.orgPartnerContact.count({ where: { email: partner.contactEmail } }),
      ]);
    }
    return { db, event, code, input, provision, snapshot };
  }

  it("first persists the reciprocal partner and its selected code without publishing or opening sales", async () => {
    const { db, event, code, input, provision } = await fixture();
    const partner = input();
    const created = await provision(partner, code.id);
    const row = await db.eventSponsor.findUniqueOrThrow({ where: { id: created.eventSponsorId } });
    expect(row).toMatchObject({ eventId: event.id, sponsorId: created.sponsorId, affiliateOrganizationId: created.id });
    expect(readPartnerDiscountCodeId(row.customBenefits)).toBe(code.id);
    expect(isPartnerDiscountCodePublished(row)).toBe(false);
    expect(await db.affiliateOrganization.findUniqueOrThrow({ where: { id: created.id } })).toMatchObject({ quota: 4 });
    expect(await db.orgPartnerContact.count({ where: { email: partner.contactEmail } })).toBe(2);
    expect(await db.event.findUniqueOrThrow({ where: { id: event.id } })).toMatchObject({ ticketSaleOpen: false });
  });

  it("an invalid code rolls back the newly created tier, affiliate, sponsor, sponsorship and contacts", async () => {
    const { input, provision, snapshot } = await fixture();
    const partner = input();
    const before = await snapshot(partner);
    await expect(provision(partner, randomUUID())).rejects.toThrow("Discount code not found");
    expect(await snapshot(partner)).toEqual(before);
  });

  it("a later approval failure rolls back the selected code together with all new partner rows", async () => {
    const { input, code, provision, snapshot, db } = await fixture();
    const partner = input();
    const before = await snapshot(partner);
    await expect(provision(partner, code.id, true)).rejects.toThrow("synthetic approval failure after code");
    expect(await snapshot(partner)).toEqual(before);
    expect(await db.discountCode.findUniqueOrThrow({ where: { id: code.id } })).toMatchObject({ uses: 0 });
    // A valid subsequent approval can claim the code; no hidden partial link survives.
    const retry = await provision(partner, code.id);
    expect(await db.eventSponsor.findUniqueOrThrow({ where: { id: retry.eventSponsorId } }))
      .toMatchObject({ customBenefits: { partnerDiscountCodeId: code.id } });
  });

  it("a second partner cannot take a linked code, and its rejected rows vanish; the original link survives", async () => {
    const { input, code, provision, snapshot, db } = await fixture();
    const first = await provision(input(), code.id);
    const second = input();
    const before = await snapshot(second);
    await expect(provision(second, code.id)).rejects.toThrow("already linked to another partner");
    expect(await snapshot(second)).toEqual(before);
    const row = await db.eventSponsor.findUniqueOrThrow({ where: { id: first.eventSponsorId } });
    expect(readPartnerDiscountCodeId(row.customBenefits)).toBe(code.id);
    expect(isPartnerDiscountCodePublished(row)).toBe(false);
    const retry = await provision(second, null);
    expect(await db.eventSponsor.findUniqueOrThrow({ where: { id: retry.eventSponsorId } }))
      .toMatchObject({ customBenefits: null });
  });
});
