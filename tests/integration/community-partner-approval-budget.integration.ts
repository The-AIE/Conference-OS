/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { describeWithPostgres } from "../helpers/postgres-harness";
import { ensureApprovalPassBudget } from "@/lib/community-partner-approval-budget";
import { encodeCommunityPartnerNotes } from "@/lib/community-partners-core";
import { readCommunityPartnerLink } from "@/lib/community-partner-link";
import {
  assertCanApproveScholarshipGrant, assertCanConsumeSponsorPasses,
  readAffiliatePartnerPassBudget, readSponsorPassBudget,
} from "@/lib/partner-pass-budget";
import { readAffiliatePartnerPassBudgetsForEvent, readSponsorPassBudgetsForEvent } from "@/lib/partner-pass-budget-event";
import { withSerializableRetryWithClient } from "@/lib/prisma-retry";

vi.mock("@/lib/db", () => ({ prisma: {} }));

// This fixture simulates only the winning decision inside an isolated
// transaction. Production authorization belongs to the review action.
describeWithPostgres("partner approval and the existing shared budget (#888)", getDb => {
  async function fixture() {
    const db = getDb().client;
    const { id: eventId } = await db.event.create({ data: {
      name: "Synthetic", slug: randomUUID(), startDate: new Date(), endDate: new Date(),
    } });
    const { id: tierId } = await db.sponsorTier.create({ data: {
      eventId, name: "Community Partner", price: 0, ticketsIncluded: 0, benefits: [], logoSize: "small",
    } });
    const { id: sponsorId } = await db.sponsor.create({ data: {
      companyName: "Synthetic club", contactName: "Contact", contactEmail: "contact@example.test",
    } });
    const org = await db.affiliateOrganization.create({ data: {
      eventId, name: "Synthetic club", quota: 5, notes: "  Keep this text\n\nIncluding whitespace.  ",
    } });
    const affiliateOrganizationId = org.id;
    const company = await db.eventSponsor.create({ data: {
      eventId, tierId, sponsorId, paid: true, affiliateOrganizationId, notes: "Keep sponsor notes",
      customBenefits: { compTicketAllotment: 2, partnerDiscountCodeId: "existing" },
      publishCodeOnPartnerPage: false,
    } });
    const eventSponsorId = company.id;
    const seat = await db.sponsorCompTicket.create({ data: {
      eventId, eventSponsorId, claimTokenHash: randomUUID(), status: "SENT",
    } });
    const scholarship = await db.scholarshipApplication.create({ data: {
      eventId, affiliateOrganizationId, status: "APPROVED", firstName: "Sample", lastName: "Guest",
      email: "student@example.test", careerSituation: "Test", whyAttending: "Test", category: "STUDENT",
    } });
    const { id: applicationId } = await db.communityPartnerApplication.create({ data: {
      eventId, groupName: "Synthetic club", retryKey: randomUUID(),
      organizers: { create: [
        { name: "First", email: "first@example.test" },
        { name: "Second", email: "second@example.test" },
      ] },
    } });
    const reviewedBy = "test-manager";
    const scope = { applicationId, eventId, eventSponsorId, affiliateOrganizationId, reviewedBy };
    const run = (fn: (tx: Prisma.TransactionClient) => Promise<unknown>) =>
      withSerializableRetryWithClient(db, fn, { classifier: "driver" });
    const reserve = async (tx: Prisma.TransactionClient) => {
      const changed = await tx.communityPartnerApplication.updateMany({
        where: { id: applicationId, eventId, status: "PENDING", NOT: { event: { demoMode: true } } },
        data: { status: "APPROVED", eventSponsorId, reviewedBy, reviewedAt: new Date() },
      });
      if (changed.count !== 1) throw new Error("Decision lost");
    };
    const approve = () => run(async tx => {
      await reserve(tx);
      return ensureApprovalPassBudget(tx, scope);
    });
    const read = async () => Promise.all([
      db.eventSponsor.findUniqueOrThrow({ where: { id: eventSponsorId } }),
      db.affiliateOrganization.findUniqueOrThrow({ where: { id: affiliateOrganizationId } }),
      db.communityPartnerApplication.findUniqueOrThrow({ where: { id: applicationId } }),
      db.sponsorCompTicket.findUniqueOrThrow({ where: { id: seat.id } }),
      db.scholarshipApplication.findUniqueOrThrow({ where: { id: scholarship.id } }),
    ]);
    return { scope, db, approve, reserve, read, run, org, company, seat, scholarship, tierId };
  }

  it("uses the restrictive allowance once across both writers and both dashboards", async () => {
    const f = await fixture();
    const { db, scope } = f;
    const { eventId, eventSponsorId, affiliateOrganizationId } = scope;
    expect(await readCommunityPartnerLink(db, eventId, eventSponsorId)).toEqual({ status: "typed", affiliateOrganizationId });
    const full = { allotment: 2, used: 2, remaining: 0 };
    expect(await f.approve()).toEqual(full);
    const after = await f.read();
    const marker = encodeCommunityPartnerNotes({ affiliateOrgId: affiliateOrganizationId, eventSponsorId });
    expect(after[0]).toEqual({ ...f.company, notes: marker + "\n" + f.company.notes });
    expect(after[1]).toEqual({ ...f.org, notes: marker + "\n" + f.org.notes });
    expect(after[3]).toEqual(f.seat);
    expect(after[4]).toEqual(f.scholarship);
    const views = [
      await readSponsorPassBudget(db, eventSponsorId),
      await readAffiliatePartnerPassBudget(db, scope),
      (await readSponsorPassBudgetsForEvent(db, eventId)).get(eventSponsorId),
      (await readAffiliatePartnerPassBudgetsForEvent(db, eventId)).get(affiliateOrganizationId),
    ];
    for (const view of views) expect(view).toMatchObject({ ...full, linkStatus: "linked" });
    await expect(assertCanConsumeSponsorPasses(db, { eventId, eventSponsorId, count: 1 })).rejects.toThrow(/allotment exceeded/i);
    await expect(assertCanApproveScholarshipGrant(db, scope)).rejects.toThrow(/full quota/i);
    await expect(f.approve()).rejects.toThrow("Decision lost");
    expect(await f.read()).toEqual(after);
    expect(await db.sponsorCompTicket.count({ where: { eventId } })).toBe(1);
    expect(await db.communityPartnerOrganizer.count({ where: { applicationId: scope.applicationId } })).toBe(2);
  }, 60_000);

  it("rolls back the first marker and decision when the second write fails", async () => {
    const f = await fixture();
    const before = await f.read();
    let first = 0, second = 0;
    const interrupted = f.db.$extends({ query: {
      eventSponsor: {
        async updateMany({ args, query }) {
          const result = await query(args);
          first += result.count;
          return result;
        },
      },
      affiliateOrganization: {
        async updateMany() {
          second++;
          throw new Error("Synthetic second marker failure");
        },
      },
    } });
    await expect(interrupted.$transaction(async tx => {
      const client = tx as unknown as Prisma.TransactionClient;
      await f.reserve(client);
      await ensureApprovalPassBudget(client, f.scope);
    }, { isolationLevel: "Serializable" })).rejects.toThrow("Synthetic second marker failure");
    expect([first, second]).toEqual([1, 1]);
    expect(await f.read()).toEqual(before);
    await expect(f.approve()).resolves.toEqual({ allotment: 2, used: 2, remaining: 0 });
  }, 60_000);

  it("preserves valid reciprocal notes without a typed backfill", async () => {
    const f = await fixture();
    const { eventSponsorId, affiliateOrganizationId } = f.scope;
    await f.db.eventSponsor.update({
      where: { id: eventSponsorId },
      data: { affiliateOrganizationId: null, notes: encodeCommunityPartnerNotes({ affiliateOrgId: affiliateOrganizationId }) },
    });
    await f.db.affiliateOrganization.update({
      where: { id: affiliateOrganizationId }, data: { notes: encodeCommunityPartnerNotes({ eventSponsorId }) },
    });
    const [company, org] = await f.read();
    expect(await f.approve()).toEqual({ allotment: 2, used: 2, remaining: 0 });
    const [afterCompany, afterOrg] = await f.read();
    expect(afterCompany).toEqual(company);
    expect(afterOrg).toEqual(org);
  }, 60_000);

  it.each(["indented", "second", "reverse", "mixed"] as const)("refuses a competing %s marker", async mode => {
    const f = await fixture();
    const { eventId, eventSponsorId, affiliateOrganizationId } = f.scope;
    if (mode === "reverse") {
      await f.db.affiliateOrganization.create({ data: {
        eventId, name: "Another club", quota: 1, notes: encodeCommunityPartnerNotes({ eventSponsorId }),
      } });
    } else if (mode === "mixed") {
      await f.db.eventSponsor.update({ where: { id: eventSponsorId },
        data: { notes: encodeCommunityPartnerNotes({ affiliateOrgId: "foreign" }) } });
    } else {
      const other = await f.db.sponsor.create({ data: {
        companyName: "Other", contactName: "Contact", contactEmail: "other@example.test",
      } });
      const note = encodeCommunityPartnerNotes({ affiliateOrgId: affiliateOrganizationId });
      const prefix = mode === "indented" ? "  " : encodeCommunityPartnerNotes({ affiliateOrgId: "different" }) + "\n";
      await f.db.eventSponsor.create({ data: { eventId, sponsorId: other.id, tierId: f.tierId, notes: prefix + note } });
    }
    const before = await f.read();
    await expect(f.approve()).rejects.toThrow("Community partner budget could not be verified.");
    expect(await f.read()).toEqual(before);
  }, 60_000);

  it.each(["applicationId", "eventId", "reviewedBy", "eventSponsorId", "affiliateOrganizationId"] as const)(
    "refuses an unrelated %s after the decision", async field => {
      const f = await fixture();
      const before = await f.read();
      await expect(f.run(async tx => {
        await f.reserve(tx);
        await ensureApprovalPassBudget(tx, { ...f.scope, [field]: randomUUID() });
      })).rejects.toThrow("Community partner budget could not be verified.");
      expect(await f.read()).toEqual(before);
    }, 60_000,
  );
});
