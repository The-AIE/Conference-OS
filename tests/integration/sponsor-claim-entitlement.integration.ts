/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { renderToStaticMarkup } from "react-dom/server";
import { encodeCommunityPartnerNotes } from "@/lib/community-partners-core";
import ClaimPage from "@/app/(public)/events/[eventSlug]/sponsor-claim/[claimToken]/page";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { describeWithPostgres } from "../helpers/postgres-harness";
import { issueCompClaimToken } from "@/lib/sponsor-comp-tickets";
import { claimCompTicket } from "@/lib/services/sponsor-passes";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/app/(public)/events/[eventSlug]/sponsor-claim/actions", () => ({ claimSponsorCompTicketAction: vi.fn() }));

const state = vi.hoisted(() => ({ client: undefined as PrismaClient | undefined }));
vi.mock("@/lib/db", () => ({ get prisma() { return state.client; } }));
vi.mock("@/lib/public-ticket-remaining-cache", () => ({ invalidatePublicTicketRemainingCounts: vi.fn() }));

describeWithPostgres("current sponsor claim entitlement (#879)", getDb => {
  async function fixture() {
    const db = getDb().client;
    state.client = db;
    const event = await db.event.create({ data: {
      slug: randomUUID(), name: "Synthetic", startDate: new Date(), endDate: new Date(),
    } });
    const eventId = event.id;
    const tier = await db.sponsorTier.create({ data: {
      eventId, name: "Test", logoSize: "small", benefits: [], price: 0, ticketsIncluded: 3,
    } });
    const sponsor = await db.sponsor.create({ data: {
      companyName: "Test", contactName: "Synthetic", contactEmail: "contact@example.test",
    } });
    const deal = await db.eventSponsor.create({ data: { eventId, tierId: tier.id, sponsorId: sponsor.id } });
    const ticket = await db.ticketType.create({ data: {
      eventId, name: "Workshop", quantity: 4, price: 0, isComped: true,
    } });
    const q = await db.registrationQuestion.create({ data: {
      eventId, type: "SELECT", label: "Choose workshop", options: ["East", "West"], required: false,
    } });
    await db.sponsorEntitlementPolicy.create({ data: { eventId, ticketsConfigured: true } });
    await db.sponsorTicketRule.create({ data: {
      eventId, ticketTypeId: ticket.id, classification: "TRAINING", restricted: true, requiredTrainingQuestionId: q.id,
    } });
    const source = await db.sponsorEntitlementSource.create({ data: { eventId, tierId: tier.id } });
    const grant = { eventId, sourceId: source.id, ticketTypeId: ticket.id };
    await db.sponsorTicketAllowance.create({ data: { ...grant, quantity: 2 } });
    let latest = "";
    async function issue() {
      const { token, tokenHash } = issueCompClaimToken();
      latest = token;
      const pass = await db.sponsorCompTicket.create({ data: {
        eventId, eventSponsorId: deal.id, ticketTypeId: ticket.id, claimTokenHash: tokenHash, status: "SENT",
      } });
      return (answer?: string | string[], extra: Record<string, string | string[]> = {}) => claimCompTicket({
        claimToken: token, eventSlug: event.slug, email: `${pass.id}@example.test`,
        firstName: "Synthetic", lastName: "Guest", answers: answer ? { ...extra, [q.id]: answer } : extra,
      });
    }
    async function counts() {
      return Promise.all([
        db.registration.count({ where: { eventId } }),
        db.registrationAnswer.count({ where: { registration: { eventId } } }),
        db.sponsorCompTicket.count({ where: { eventId, status: "CLAIMED" } }),
        db.sponsorCompTicket.count({ where: { eventId, status: "SENT" } }),
      ]);
    }
    async function render() {
      const params = Promise.resolve({ eventSlug: event.slug, claimToken: latest });
      return renderToStaticMarkup(await ClaimPage({ params }));
    }
    return { db, issue, counts, grant, q, ticket, deal, render };
  }

  it.each([
    ["SELECT", " North ", "North"],
    ["MULTISELECT", " North ", "North"],
    ["TEXT", "Track  B", "Track B"],
    ["TEXTAREA", "Track  B", "Track B"],
    ["URL", " https://example.test/ ", "https://example.test/"],
  ] as const)(
    "preserves the conditional %s ancestor of the claimed workshop after storage", async (type, expected, valid) => {
      const { sponsorPassAvailability } = await import("@/lib/services/sponsor-pass-availability");
      const { allocateCompTicketsWithClient } = await import("@/lib/services/sponsor-passes");
      const { db, issue, counts, q, ticket, deal, render } = await fixture();
      const scope = { eventId: ticket.eventId, eventSponsorId: deal.id };
      const claim = await issue();
      const track = await db.registrationQuestion.create({ data: {
        eventId: ticket.eventId, label: "Track", type,
        options: type === "SELECT" || type === "MULTISELECT" ? [expected, valid] : [],
      } });
      const level = await db.registrationQuestion.create({ data: {
        eventId: ticket.eventId, label: "Level", type: "SELECT", options: ["Intro"],
        conditionalQuestionId: track.id, conditionalEquals: expected,
      } });
      await db.registrationQuestion.update({ where: { id: q.id }, data: {
        conditionalQuestionId: level.id, conditionalEquals: "Intro",
      } });
      const answer = (value: string) => type === "MULTISELECT" ? [value] : value;
      const answers = (value: string) => ({ [track.id]: answer(value), [level.id]: "Intro" });
      expect.soft((await sponsorPassAvailability(db, scope, 2))?.has(ticket.id)).toBe(false);
      expect.soft((await render()).includes("<form")).toBe(false);
      await expect.soft(allocateCompTicketsWithClient(db, { ...scope, ticketTypeId: ticket.id, count: 1 }))
        .rejects.toThrow(/unavailable/i);
      await expect.soft(claim("West", answers(expected))).rejects.toThrow(/unavailable/i);
      expect.soft(await db.registrationAnswer.findMany({
        where: { questionId: track.id }, select: { value: true },
      })).toEqual([]);
      expect.soft(await counts()).toEqual([0, 0, 0, 1]);
      expect.soft(await db.sponsorCompTicket.count({ where: scope })).toBe(1);
      expect(await db.ticketType.findUniqueOrThrow({ where: { id: ticket.id } })).toEqual(ticket);
      await db.registrationQuestion.update({ where: { id: level.id }, data: { conditionalEquals: valid } });
      expect(await render()).toContain("<form");
      await claim("West", answers(valid));
      const saved = await db.registrationAnswer.findMany({
        where: { registration: { eventId: ticket.eventId } }, select: { questionId: true, value: true },
      });
      expect(Object.fromEntries(saved.map(row => [row.questionId, row.value]))).toEqual({
        ...answers(valid), [q.id]: "West",
      });
      await expect(claim("West", answers(valid))).rejects.toThrow();
      expect(await counts()).toEqual([1, 3, 1, 0]);
    },
  );

  it.each(["missing", "inactive", "wrong-type", "hidden", "removed", "zero"] as const)(
    "refuses %s without consuming the issued seat", async mode => {
      const { db, issue, counts, grant, q, ticket } = await fixture();
      const claim = await issue();
      const where = { id: q.id };
      if (mode === "inactive") await db.registrationQuestion.update({ where, data: { active: false } });
      if (mode === "wrong-type") await db.registrationQuestion.update({ where, data: { ticketTypeIds: ["other"] } });
      if (mode === "hidden") {
        const parent = await db.registrationQuestion.create({ data: {
          eventId: ticket.eventId, label: "Track", type: "SELECT", options: ["A", "B"],
        } });
        await db.registrationQuestion.update({ where, data: { conditionalQuestionId: parent.id, conditionalEquals: "A" } });
      }
      if (mode === "removed") await db.sponsorTicketAllowance.deleteMany({ where: grant });
      if (mode === "zero") await db.sponsorTicketAllowance.updateMany({ where: grant, data: { quantity: 0 } });
      await expect(claim(["removed", "zero", "hidden"].includes(mode) ? "East" : undefined))
        .rejects.toThrow(/workshop|training|unavailable/i);
      expect(await counts()).toEqual([0, 0, 0, 1]);
      expect(await db.ticketType.findUniqueOrThrow({ where: { id: ticket.id } })).toEqual(ticket);
    },
  );

  it.each([
    "inactive", "wrong-ticket", "missing-choice", "inactive-ancestor",
    "checkbox", "required-unchecked", "number", "invalid-date", "url",
  ] as const)(
    "does not offer an impossible conditional training question (%s)", async mode => {
      const { sponsorPassAvailability } = await import("@/lib/services/sponsor-pass-availability");
      const { allocateCompTicketsWithClient } = await import("@/lib/services/sponsor-passes");
      const { db, issue, counts, q, ticket, deal, render } = await fixture();
      const scope = { eventId: ticket.eventId, eventSponsorId: deal.id };
      const peer = await db.ticketType.create({ data: {
        eventId: ticket.eventId, name: "Other ticket", quantity: 4, price: 0, isComped: true,
      } });
      const parent = await db.registrationQuestion.create({ data: {
        eventId: ticket.eventId, label: "Track", type: "SELECT", options: ["A", "B"],
        ticketTypeIds: [ticket.id],
      } });
      await db.registrationQuestion.update({ where: { id: q.id }, data: {
        conditionalQuestionId: parent.id, conditionalEquals: "A",
      } });
      const claim = await issue();
      expect((await sponsorPassAvailability(db, scope, 2))?.get(ticket.id)).toBe(1);
      expect(await render()).toContain("<form");

      if (mode === "inactive-ancestor") {
        const ancestor = await db.registrationQuestion.create({ data: {
          eventId: ticket.eventId, label: "Level", type: "SELECT", options: ["Intro"], active: false,
        } });
        await db.registrationQuestion.update({ where: { id: parent.id }, data: {
          conditionalQuestionId: ancestor.id, conditionalEquals: "Intro",
        } });
      } else if (mode === "checkbox" || mode === "required-unchecked" ||
                 mode === "number" || mode === "invalid-date" || mode === "url") {
        await db.registrationQuestion.update({ where: { id: parent.id }, data: {
          type: mode === "number" ? "NUMBER" : mode === "invalid-date" ? "DATE" :
            mode === "url" ? "URL" : "CHECKBOX",
          required: mode === "required-unchecked", options: [],
        } });
        if (mode === "required-unchecked" || mode === "invalid-date") {
          await db.registrationQuestion.update({ where: { id: q.id }, data: {
            conditionalEquals: mode === "invalid-date" ? "2027-02-29" : "false",
          } });
        }
      } else {
        await db.registrationQuestion.update({ where: { id: parent.id }, data:
          mode === "inactive" ? { active: false } :
          mode === "wrong-ticket" ? { ticketTypeIds: [peer.id] } : { options: ["B"] },
        });
      }

      // Both advisory surfaces must deny independently of the authoritative
      // command. No extra pass, registration, or answer may be committed.
      expect.soft((await sponsorPassAvailability(db, scope, 2))?.has(ticket.id)).toBe(false);
      expect.soft(await render()).not.toContain("<form");
      await expect.soft(allocateCompTicketsWithClient(db, { ...scope, ticketTypeId: ticket.id, count: 1 }))
        .rejects.toThrow(/unavailable/i);
      await expect(claim("East")).rejects.toThrow(/training|unavailable/i);
      expect.soft(await counts()).toEqual([0, 0, 0, 1]);
      expect.soft(await db.sponsorCompTicket.count({ where: scope })).toBe(1);

      // Recover the original link without replacing it or changing the
      // general question's optional status.
      await db.registrationQuestion.update({ where: { id: parent.id }, data: {
        active: true, type: "SELECT", required: false, ticketTypeIds: [ticket.id], options: ["A", "B"],
        conditionalQuestionId: null, conditionalEquals: null,
      } });
      await db.registrationQuestion.update({ where: { id: q.id }, data: { conditionalEquals: "A" } });
      expect(await render()).toContain("<form");
      await claim("West", { [parent.id]: "A" });
      expect(await counts()).toEqual([1, 2, 1, 0]);
      expect((await db.registrationQuestion.findUniqueOrThrow({ where: { id: q.id } })).required).toBe(false);
    },
  );

  it.each([
    ["NUMBER", "0x10", "1.5"], ["NUMBER", "+7", "1.5"],
    ["NUMBER", "1.", "1.5"], ["NUMBER", "0b10", "1.5"],
    ["SELECT", " East ", "East"],
    ["CHECKBOX", " true ", "true"],
    ["DATE", " 2028-02-29 ", "2028-02-29"],
    ["DATE", "0000-01-01", "2028-02-29"],
    ["TEXT", "A\nB", "AB"],
    ["URL", "https://example.test/a\nb", "https://example.test/ab"],
    ["TEXTAREA", "A\rB", "A\nB"],
  ] as const)(
    "blocks an unreachable %s parent (case %#) and recovers the same issued pass", async (type, expected, valid) => {
      const { sponsorPassAvailability } = await import("@/lib/services/sponsor-pass-availability");
      const { allocateCompTicketsWithClient } = await import("@/lib/services/sponsor-passes");
      const { db, issue, counts, q, ticket, deal, render } = await fixture();
      const scope = { eventId: ticket.eventId, eventSponsorId: deal.id };
      const parent = await db.registrationQuestion.create({ data: {
        eventId: ticket.eventId, label: "Track", type, options: type === "SELECT" ? ["East"] : [],
      } });
      const claim = await issue();
      await db.registrationQuestion.update({ where: { id: q.id }, data: {
        conditionalQuestionId: parent.id, conditionalEquals: expected,
      } });
      expect.soft((await sponsorPassAvailability(db, scope, 2))?.has(ticket.id)).toBe(false);
      expect.soft((await render()).includes("<form")).toBe(false);
      await expect.soft(allocateCompTicketsWithClient(db, { ...scope, ticketTypeId: ticket.id, count: 1 }))
        .rejects.toThrow(/unavailable/i);
      await expect.soft(claim("East", { [parent.id]: expected })).rejects.toThrow(/unavailable/i);
      expect(await counts()).toEqual([0, 0, 0, 1]);
      expect(await db.ticketType.findUniqueOrThrow({ where: { id: ticket.id } })).toEqual(ticket);

      await db.registrationQuestion.update({ where: { id: q.id }, data: { conditionalEquals: valid } });
      expect((await sponsorPassAvailability(db, scope, 2))?.get(ticket.id)).toBe(1);
      expect(await render()).toContain("<form");
      await claim("East", { [parent.id]: valid });
      expect(await counts()).toEqual([1, 2, 1, 0]);
      await expect(claim("East", { [parent.id]: valid })).rejects.toThrow();
      expect(await counts()).toEqual([1, 2, 1, 0]);
    },
  );

  it.each(["SELECT", "MULTISELECT"] as const)(
    "withholds a %s training pass when every option fails validation", async type => {
      const { sponsorPassAvailability } = await import("@/lib/services/sponsor-pass-availability");
      const { allocateCompTicketsWithClient } = await import("@/lib/services/sponsor-passes");
      const { db, issue, counts, q, ticket, deal, render } = await fixture();
      const scope = { eventId: ticket.eventId, eventSponsorId: deal.id };
      const claim = await issue();
      const answer = (value: string) => type === "MULTISELECT" ? [value] : value;
      // Both synthetic labels use the reserved answer prefix.
      const options = ["enc:v1:East", "enc:v1:West"];
      await db.registrationQuestion.update({ where: { id: q.id }, data: { type, options } });
      expect((await sponsorPassAvailability(db, scope, 2))?.has(ticket.id)).toBe(false);
      expect(await render()).not.toContain("<form");
      await expect(allocateCompTicketsWithClient(db, { ...scope, ticketTypeId: ticket.id, count: 1 }))
        .rejects.toThrow(/unavailable/i);
      await expect(claim(answer("enc:v1:West"))).rejects.toThrow(/unavailable/i);
      expect(await counts()).toEqual([0, 0, 0, 1]);
      expect(await db.sponsorCompTicket.count({ where: scope })).toBe(1);
      expect(await db.ticketType.findUniqueOrThrow({ where: { id: ticket.id } })).toEqual(ticket);

      // One usable option is enough. The original pass can be claimed.
      await db.registrationQuestion.update({ where: { id: q.id }, data: { options: ["enc:v1:East", "West"] } });
      expect((await sponsorPassAvailability(db, scope, 2))?.get(ticket.id)).toBe(1);
      expect(await render()).toContain("<form");
      await claim(answer("West"));
      expect(await counts()).toEqual([1, 1, 1, 0]);
    },
  );

  it.each(["SELECT", "MULTISELECT"] as const)(
    "never stores a different %s workshop when trimming changes the choice", async type => {
      const { db, issue, counts, q, ticket, render } = await fixture();
      const claim = await issue();
      const answer = (value: string) => type === "MULTISELECT" ? [value] : value;
      const padded = " East ";
      await db.registrationQuestion.update({ where: { id: q.id }, data: {
        type, options: ["East", padded, "Track  B"],
      } });
      const form = await render();
      expect.soft(form).not.toContain('value=" East "');
      expect(form).toContain('value="Track  B"');
      await expect.soft(claim(answer(padded))).rejects.toThrow(/valid answer|training/i);
      const rows = () => db.registrationAnswer.findMany({ where: { questionId: q.id }, select: { value: true } });
      expect.soft(await rows()).toEqual([]);
      expect(await counts()).toEqual([0, 0, 0, 1]);
      expect(await db.ticketType.findUniqueOrThrow({ where: { id: ticket.id } })).toEqual(ticket);
      await claim(answer("Track  B"));
      expect(await rows()).toEqual([{ value: answer("Track  B") }]);
      await expect(claim(answer("East"))).rejects.toThrow();
      expect(await counts()).toEqual([1, 1, 1, 0]);
    },
  );

  it.each(["SELECT", "MULTISELECT"] as const)(
    "withholds %s when no training choice round-trips through storage", async type => {
      const { sponsorPassAvailability } = await import("@/lib/services/sponsor-pass-availability");
      const { allocateCompTicketsWithClient } = await import("@/lib/services/sponsor-passes");
      const { db, issue, counts, q, ticket, deal, render } = await fixture();
      const scope = { eventId: ticket.eventId, eventSponsorId: deal.id };
      const claim = await issue();
      await db.registrationQuestion.update({ where: { id: q.id }, data: { type, options: [" East "] } });
      expect.soft((await sponsorPassAvailability(db, scope, 2))?.has(ticket.id)).toBe(false);
      expect.soft(await render()).not.toContain("<form");
      await expect.soft(allocateCompTicketsWithClient(db, { ...scope, ticketTypeId: ticket.id, count: 1 }))
        .rejects.toThrow(/unavailable/i);
      await expect.soft(claim(type === "MULTISELECT" ? [" East "] : " East ")).rejects.toThrow(/unavailable/i);
      expect(await counts()).toEqual([0, 0, 0, 1]);
      await db.registrationQuestion.update({ where: { id: q.id }, data: { options: ["East"] } });
      await claim(type === "MULTISELECT" ? ["East"] : "East");
      expect(await counts()).toEqual([1, 1, 1, 0]);
    },
  );

  it("accepts one valid selection and leaves the general registration question optional", async () => {
    const { issue, counts, db, q } = await fixture();
    const claim = await issue();
    await expect(claim("Invalid")).rejects.toThrow(/valid answer/i);
    expect(await counts()).toEqual([0, 0, 0, 1]);
    await claim("East");
    expect(await counts()).toEqual([1, 1, 1, 0]);
    expect(await db.registrationQuestion.findUniqueOrThrow({ where: { id: q.id } })).toEqual(q);
  });

  it("keeps a training link unredeemed until the only granting add-on is paid", async () => {
    const { db, issue, counts, grant, q, ticket, deal } = await fixture();
    const claim = await issue();
    const eventId = deal.eventId;
    await db.sponsorTicketAllowance.deleteMany({ where: grant });
    const addOn = await db.sponsorAddOn.create({ data: {
      eventId, name: "Synthetic workshop add-on", price: 100,
    } });
    const source = await db.sponsorEntitlementSource.create({ data: {
      eventId, addOnId: addOn.id,
    } });
    await db.sponsorTicketAllowance.create({ data: {
      eventId, sourceId: source.id, ticketTypeId: ticket.id, quantity: 1,
    } });
    const purchase = await db.eventSponsorAddOn.create({ data: {
      eventSponsorId: deal.id, addOnId: addOn.id, paid: false,
    } });

    await expect(claim("East")).rejects.toThrow(/unavailable/i);
    expect(await counts()).toEqual([0, 0, 0, 1]);
    await db.eventSponsorAddOn.update({ where: { id: purchase.id }, data: { paid: true } });
    await expect(claim()).rejects.toThrow(/workshop|training/i);
    expect(await counts()).toEqual([0, 0, 0, 1]);
    await claim("East");
    expect(await counts()).toEqual([1, 1, 1, 0]);
    expect(await db.registrationQuestion.findUniqueOrThrow({ where: { id: q.id } })).toEqual(q);
  });

  it("counts a pass once when an open link becomes a registration", async () => {
    const { sponsorPassAvailability } = await import("@/lib/services/sponsor-pass-availability");
    const { db, issue, ticket, deal } = await fixture();
    const scope = { eventId: ticket.eventId, eventSponsorId: deal.id };
    await db.ticketType.update({ where: { id: ticket.id }, data: { quantity: 2 } });
    const remaining = async () => (await sponsorPassAvailability(db, scope, 2))?.get(ticket.id);
    expect(await remaining()).toBe(2);
    const claim = await issue();
    expect(await remaining()).toBe(1);
    await claim("East");
    expect(await remaining()).toBe(1);
  });

  it("renders a required choice and refuses a withdrawn grant after the form opens", async () => {
    const { db, issue, counts, grant, render } = await fixture();
    const claim = await issue();
    expect(await render()).toMatch(/<select[^>]+required/);
    await db.sponsorTicketAllowance.deleteMany({ where: grant });
    await expect(claim("West")).rejects.toThrow(/unavailable/i);
    expect(await render()).not.toContain("<form");
    expect(await counts()).toEqual([0, 0, 0, 1]);
  });

  for (const policy of ["absent", "staged", "configured"] as const) {
    it.each(["sponsor", "affiliate"] as const)(
      `refuses a typed partner with only the %s marker (${policy} ticket policy)`, async side => {
        const { readAffiliatePartnerPassBudgetsForEvent, readSponsorPassBudgetsForEvent } =
          await import("@/lib/partner-pass-budget-event");
        const { readSponsorPassBudget, readAffiliatePartnerPassBudget, assertCanConsumeSponsorPasses,
          assertCanApproveScholarshipGrant } = await import("@/lib/partner-pass-budget");
        const { sponsorClaimRequirements } = await import("@/lib/services/sponsor-claim-requirements");
        const { db, issue, counts, deal, ticket, q } = await fixture();
        const eventId = deal.eventId;
        if (policy === "absent") {
          await db.sponsorEntitlementSource.deleteMany({ where: { eventId } });
          await db.sponsorEntitlementPolicy.delete({ where: { eventId } });
        } else if (policy === "staged") {
          await db.sponsorEntitlementPolicy.update({ where: { eventId }, data: { ticketsConfigured: false } });
        }
        const org = await db.affiliateOrganization.create({ data: { eventId, name: "Partner", quota: 3 } });
        const pass = { eventId, eventSponsorId: deal.id, ticketTypeId: ticket.id };
        const partner = { eventId, affiliateOrganizationId: org.id };
        const notes = encodeCommunityPartnerNotes({ affiliateOrgId: org.id, eventSponsorId: deal.id });
        const claim = await issue();
        await db.eventSponsor.update({ where: { id: deal.id }, data: { affiliateOrganizationId: org.id } });
        async function budgets() {
          return [
            await readSponsorPassBudget(db, deal.id),
            await readAffiliatePartnerPassBudget(db, partner),
            (await readSponsorPassBudgetsForEvent(db, eventId)).get(deal.id),
            (await readAffiliatePartnerPassBudgetsForEvent(db, eventId)).get(org.id),
          ];
        }
        // A typed association without markers must keep ordinary budgets.
        for (const row of await budgets()) expect(row?.linkStatus).toBe("unlinked");
        expect(await sponsorClaimRequirements(db, pass, [q])).not.toBeNull();
        const markSponsor = () => db.eventSponsor.update({ where: { id: deal.id }, data: { notes } });
        const markAffiliate = () => db.affiliateOrganization.update({ where: { id: org.id }, data: { notes } });
        if (side === "sponsor") await markSponsor();
        else await markAffiliate();
        for (const row of await budgets()) {
          expect.soft(row).toMatchObject({ linkStatus: "invalid", remaining: 0 });
        }
        await expect.soft(assertCanConsumeSponsorPasses(db, { ...pass, count: 1 })).rejects.toThrow(/invalid/i);
        await expect.soft(assertCanApproveScholarshipGrant(db, partner)).rejects.toThrow(/invalid/i);
        expect.soft(await sponsorClaimRequirements(db, pass, [q])).toBeNull();
        await expect(claim("East")).rejects.toThrow(/unavailable/i);
        expect(await counts()).toEqual([0, 0, 0, 1]);
        if (side === "sponsor") await markAffiliate();
        else await markSponsor();
        for (const row of await budgets()) {
          expect(row).toMatchObject({ linkStatus: "linked", used: 1, remaining: 2 });
        }
        expect(await sponsorClaimRequirements(db, pass, [q])).not.toBeNull();
        await claim("East");
        expect(await counts()).toEqual([1, 1, 1, 0]);
        await expect(claim("East")).rejects.toThrow(/already been claimed/i);
        expect(await counts()).toEqual([1, 1, 1, 0]);
        for (const row of await budgets()) {
          expect(row).toMatchObject({ linkStatus: "linked", used: 1, remaining: 2 });
        }
      },
    );
  }

  it.each(["different affiliate", "different sponsor", "duplicate marker"] as const)(
    "rejects a conflicting partner association (%s) before consuming quota", async mode => {
      const { readCommunityPartnerLink } = await import("@/lib/community-partner-link");
      const { readSponsorPassBudget, readAffiliatePartnerPassBudget } = await import("@/lib/partner-pass-budget");
      const { allocateCompTicketsWithClient } = await import("@/lib/services/sponsor-passes");
      const { db, issue, counts, deal, ticket, render } = await fixture();
      const eventId = deal.eventId;
      const org = await db.affiliateOrganization.create({ data: { eventId, name: "Partner", quota: 3 } });
      const notes = encodeCommunityPartnerNotes({ affiliateOrgId: org.id, eventSponsorId: deal.id });
      const claim = await issue();
      await db.affiliateOrganization.update({ where: { id: org.id }, data: { notes } });
      const target = mode === "different affiliate"
        ? await db.affiliateOrganization.create({ data: { eventId, name: "Other", quota: 0 } }) : org;
      const other = mode === "different sponsor" ? await db.eventSponsor.create({ data: {
        event: { connect: { id: eventId } }, tier: { connect: { id: deal.tierId } },
        sponsor: { create: { companyName: "Other", contactName: "Test", contactEmail: "other@example.test" } },
        affiliateOrganization: { connect: { id: org.id } },
      } }) : null;
      await db.eventSponsor.update({ where: { id: deal.id }, data: {
        notes: mode === "duplicate marker" ? notes + "\n" + notes : notes,
        affiliateOrganizationId: other ? null : target.id,
      } });
      expect(await readCommunityPartnerLink(db, eventId, deal.id)).toEqual({ status: "invalid" });
      const { readAffiliatePartnerPassBudgetsForEvent, readSponsorPassBudgetsForEvent } =
        await import("@/lib/partner-pass-budget-event");
      const sponsorList = async () => (await readSponsorPassBudgetsForEvent(db, eventId)).get(deal.id);
      const partnerList = async () => (await readAffiliatePartnerPassBudgetsForEvent(db, eventId)).get(org.id);
      const sponsorBudget = () => readSponsorPassBudget(db, deal.id);
      const partnerBudget = () => readAffiliatePartnerPassBudget(db, { eventId, affiliateOrganizationId: org.id });
      for (const read of [sponsorBudget, partnerBudget, sponsorList, partnerList]) {
        expect.soft(await read()).toMatchObject({ linkStatus: "invalid", remaining: 0 });
      }
      expect.soft((await render()).includes("<form")).toBe(false);
      await expect.soft(allocateCompTicketsWithClient(db, {
        eventId, eventSponsorId: deal.id, ticketTypeId: ticket.id, count: 1,
      })).rejects.toThrow(/invalid/i);
      await expect.soft(claim("West")).rejects.toThrow(/unavailable/i);
      expect(await counts()).toEqual([0, 0, 0, 1]);
      expect(await db.sponsorCompTicket.count({ where: { eventId } })).toBe(1);

      if (other) await db.eventSponsor.update({ where: { id: other.id }, data: { affiliateOrganizationId: null } });
      await db.eventSponsor.update({ where: { id: deal.id }, data: { notes, affiliateOrganizationId: org.id } });
      await claim("East");
      await expect(claim("East")).rejects.toThrow();
      for (const read of [sponsorBudget, partnerBudget, sponsorList, partnerList]) {
        expect(await read()).toMatchObject({ linkStatus: "linked", used: 1, remaining: 2 });
      }
      expect(await counts()).toEqual([1, 1, 1, 0]);
    },
  );

  it("refuses an invalid link or reduced shared budget and counts the issued pass once", async () => {
    const { db, issue, counts, deal } = await fixture();
    const claim = await issue();
    const org = await db.affiliateOrganization.create({ data: {
      eventId: deal.eventId, name: "Synthetic partner", quota: 0,
    } });
    const notes = encodeCommunityPartnerNotes({ affiliateOrgId: org.id, eventSponsorId: deal.id });
    await db.eventSponsor.update({ where: { id: deal.id }, data: { notes } });
    await expect(claim("West")).rejects.toThrow(/unavailable/i);
    await db.affiliateOrganization.update({ where: { id: org.id }, data: { notes } });
    await expect(claim("West")).rejects.toThrow(/unavailable/i);
    expect(await counts()).toEqual([0, 0, 0, 1]);
    await db.affiliateOrganization.update({ where: { id: org.id }, data: { quota: 1 } });
    await claim("West");
    expect(await counts()).toEqual([1, 1, 1, 0]);
  });

  it.each(["absent", "staged"] as const)(
    "rechecks the shared partner budget with %s ticket policy and preserves the original pass", async mode => {
      const { db, issue, counts, deal, render, ticket } = await fixture();
      const eventId = deal.eventId;
      if (mode === "absent") {
        await db.sponsorEntitlementSource.deleteMany({ where: { eventId } });
        await db.sponsorEntitlementPolicy.delete({ where: { eventId } });
      } else {
        await db.sponsorEntitlementPolicy.update({ where: { eventId }, data: { ticketsConfigured: false } });
      }
      const org = await db.affiliateOrganization.create({ data: {
        eventId, name: "Synthetic partner", quota: 1,
      } });
      const notes = encodeCommunityPartnerNotes({ affiliateOrgId: org.id, eventSponsorId: deal.id });
      const claim = await issue();
      // Ordinary legacy sponsors can still show the form.
      expect(await render()).toContain("<form");
      await db.eventSponsor.update({ where: { id: deal.id }, data: { notes } });
      const expectBlocked = async () => {
        await expect(claim()).rejects.toThrow(/unavailable/i);
        expect(await render()).not.toContain("<form");
        expect(await counts()).toEqual([0, 0, 0, 1]);
        expect(await db.ticketType.findUniqueOrThrow({ where: { id: ticket.id } })).toEqual(ticket);
      };
      await expectBlocked(); // one-way link
      await db.affiliateOrganization.update({ where: { id: org.id }, data: { notes, quota: 0 } });
      await expectBlocked(); // reduced quota
      await db.affiliateOrganization.update({ where: { id: org.id }, data: { quota: 1 } });
      await db.scholarshipApplication.create({ data: {
        eventId, affiliateOrganizationId: org.id, status: "APPROVED", category: "STUDENT",
        firstName: "Synthetic", lastName: "Student", email: "scholar@example.test",
        careerSituation: "Student", whyAttending: "Synthetic fixture",
      } });
      await expectBlocked(); // one active scholarship plus the open pass
      await db.affiliateOrganization.update({ where: { id: org.id }, data: { quota: 2 } });
      expect(await render()).toContain("<form");
      await claim();
      expect(await counts()).toEqual([1, 0, 1, 0]);
    },
  );

  it("keeps a valid grant within actual last-seat inventory", async () => {
    const { db, issue, counts, ticket } = await fixture();
    const a = await issue();
    const b = await issue();
    await db.ticketType.update({ where: { id: ticket.id }, data: { quantity: 1 } });
    const results = await Promise.allSettled([a("East"), b("West")]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(await counts()).toEqual([1, 1, 1, 1]);
  });

  it("serializes claims after a reduction to one without revoking the other link", async () => {
    const { db, issue, counts, grant } = await fixture();
    const a = await issue();
    const b = await issue();
    await db.sponsorTicketAllowance.updateMany({ where: grant, data: { quantity: 1 } });
    const results = await Promise.allSettled([a("East"), b("West")]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(await counts()).toEqual([1, 1, 1, 1]);
    await db.sponsorTicketAllowance.updateMany({ where: grant, data: { quantity: 2 } });
    await (results[0].status === "rejected" ? a : b)("West");
    expect(await counts()).toEqual([2, 2, 2, 0]);
  });
});
