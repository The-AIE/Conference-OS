/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { describeWithPostgres } from "../helpers/postgres-harness";

// Real authorization, partner, contact, budget, page and code paths against a throwaway
// database. Only the signed-in identity is synthetic.
type Actor = { id: string; role: string; email: string | null };
const state = vi.hoisted(() => ({ client: null as unknown }));
const session = new AsyncLocalStorage<Actor | null>();

vi.mock("@/lib/db", () => ({ get prisma() { return state.client; } }));
vi.mock("@/lib/auth", () => ({
  isIdentityProviderConfigured: () => true,
  resolveCurrentIdentity: async () => {
    const actor = session.getStore();
    return actor ? { status: "ok", subject: actor.id, actor } : { status: "unauthenticated" };
  },
  getCurrentUser: async () => null,
  redirectFailClosed: () => { throw new Error("unexpected redirect"); },
  redirectToDemoPreviewInterstitial: () => { throw new Error("unexpected redirect"); },
}));

import { declineApplication } from "@/lib/community-partner-application-review";
import { approveApplication } from "@/lib/community-partner-provision";
import { assertDiscountUsable } from "@/lib/discount-usage";
import { createCommunityPartner } from "@/lib/community-partners";
import { isPartnerDiscountCodePublished, readPartnerDiscountCodeId } from "@/lib/partner-discount-code";
import { setPartnerDiscountCode } from "@/lib/partner-discount-code-server";
import { readAffiliatePartnerPassBudget, readSponsorPassBudget } from "@/lib/partner-pass-budget";

const as = <T>(actor: Actor | null, work: () => Promise<T>) => session.run(actor, work);
const person = (name: string, role = "attendee"): Actor =>
  ({ id: `user-${name}-${randomUUID()}`, role, email: `${name}-${randomUUID()}@example.test` });

describeWithPostgres("community partner approval (#888)", getDb => {
  async function fixture() {
    const db = getDb().client as PrismaClient;
    state.client = db;
    const event = (demoMode = false) => db.event.create({ data: {
      slug: randomUUID(), name: "Synthetic", startDate: new Date(), endDate: new Date(), demoMode,
    } });
    const [a, b, demo] = [await event(), await event(), await event(true)];
    const owner = person("owner"), admin = person("admin"), reviewer = person("reviewer"),
      outsider = person("outsider");
    const member = (eventId: string, actor: Actor, role: "OWNER" | "ADMIN" | "REVIEWER") =>
      db.eventMember.create({ data: { eventId, userId: actor.id, email: actor.email!, role } });
    const ownerGrant = await member(a.id, owner, "OWNER");
    await member(a.id, admin, "ADMIN");
    await member(a.id, reviewer, "REVIEWER");
    await member(b.id, outsider, "OWNER");
    await member(demo.id, owner, "OWNER");
    const apply = (eventId: string, groupName: string, organizers = 2) => db.communityPartnerApplication.create({
      data: {
        eventId, retryKey: randomUUID(), groupName, website: "https://group.example.test", description: "Meetups",
        organizers: { create: Array.from({ length: organizers }, (_, i) => ({
          name: `Organizer ${i + 1}`, email: `organizer-${i + 1}-${randomUUID()}@example.test`,
        })) },
      },
      include: { organizers: { orderBy: { createdAt: "asc" } } },
    });
    const code = (eventId: string, data = {}) => db.discountCode.create({
      data: { eventId, code: randomUUID().toUpperCase(), discountPercent: 10, ...data },
    });
    return { db, a, b, demo, owner, ownerGrant, admin, reviewer, outsider, apply, code };
  }

  /** Every row count in the schema, plus the full rows an approval could touch. */
  async function snapshot(db: PrismaClient) {
    const tables = await db.$queryRaw<{ name: string }[]>`
      SELECT table_name AS name FROM information_schema.tables
      WHERE table_schema = current_schema() AND table_type = 'BASE TABLE' ORDER BY table_name`;
    const counts: Record<string, number> = {};
    for (const { name } of tables) {
      const [row] = await db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM "${name.replaceAll('"', '""')}"`);
      counts[name] = Number(row!.n);
    }
    const order = { orderBy: { id: "asc" } } as const;
    return {
      counts,
      applications: await db.communityPartnerApplication.findMany(order),
      organizers: await db.communityPartnerOrganizer.findMany(order),
      sponsors: await db.sponsor.findMany(order),
      sponsorships: await db.eventSponsor.findMany(order),
      organizations: await db.affiliateOrganization.findMany(order),
      contacts: await db.orgPartnerContact.findMany(order),
      pages: await db.partnerPage.findMany(order),
      tiers: await db.sponsorTier.findMany(order),
    };
  }

  const fresh = (quota = 5) => ({ kind: "new" as const, quota });

  it("creates one partner, its contacts, page, pass limit and queued delivery in one decision", async () => {
    const f = await fixture();
    const application = await f.apply(f.a.id, "River Guild", 3);
    const decidedAt = new Date("2027-01-01T15:00:00.000Z");

    const result = await as(f.owner, () => approveApplication({
      eventId: f.a.id, applicationId: application.id, match: fresh(7), now: decidedAt,
    }));
    if (!result.ok) throw new Error(`expected approval, got ${result.reason}`);
    expect(result).toMatchObject({
      createdPartner: true,
      application: { status: "APPROVED", reviewedBy: f.owner.id, reviewedAt: decidedAt },
    });

    const sponsorship = await f.db.eventSponsor.findUniqueOrThrow({
      where: { id: result.eventSponsorId },
      include: { sponsor: { include: { contacts: true } }, affiliateOrganization: { include: { contacts: true } },
        partnerPage: true, tier: true },
    });
    expect(sponsorship).toMatchObject({ eventId: f.a.id, paid: true, tier: { price: 0, kind: "LEVEL" } });
    expect(sponsorship.sponsor.companyName).toBe("River Guild");
    expect(sponsorship.affiliateOrganization).toMatchObject({ eventId: f.a.id, name: "River Guild", quota: 7 });
    const emails = application.organizers.map(o => o.email).sort();
    for (const contacts of [sponsorship.sponsor.contacts, sponsorship.affiliateOrganization!.contacts]) {
      expect(contacts.map(c => c.email).sort()).toEqual(emails);
      expect(contacts.filter(c => c.isPrimary).map(c => c.email)).toEqual([application.organizers[0]!.email]);
    }
    expect(sponsorship.partnerPage).toMatchObject({
      eventId: f.a.id, status: "DRAFT", slug: "river-guild", publishedRevision: null,
      draft: { name: "River Guild", website: "https://group.example.test/" },
    });

    const stored = await f.db.communityPartnerApplication.findUniqueOrThrow({
      where: { id: application.id }, include: { organizers: true },
    });
    expect(stored.eventSponsorId).toBe(result.eventSponsorId);
    expect(stored.organizers.map(o => [o.deliveryState, o.inviteId, o.deliveryClaimedAt]))
      .toEqual(Array(3).fill(["QUEUED", null, null]));

    const budget = await readSponsorPassBudget(f.db, result.eventSponsorId);
    const grants = await readAffiliatePartnerPassBudget(f.db, {
      eventId: f.a.id, affiliateOrganizationId: sponsorship.affiliateOrganizationId!,
    });
    expect(budget).toMatchObject({ linkStatus: "linked", allotment: 7, used: 0, remaining: 7 });
    expect(grants).toMatchObject({ linkStatus: "linked", allotment: 7, used: 0, remaining: 7 });

    // No invitation, account, message or code was created by approval itself.
    expect(await f.db.partnerOnboardingInvite.count()).toBe(0);
    expect(readPartnerDiscountCodeId(sponsorship.customBenefits)).toBeNull();
    expect(await f.db.auditLog.findMany({
      where: { entityType: "CommunityPartnerApplication", entityId: application.id },
      select: { action: true, actorId: true, diff: true },
    })).toEqual([{
      action: "COMMUNITY_PARTNER_APPLICATION_APPROVED", actorId: f.owner.id,
      diff: { eventSponsorId: result.eventSponsorId, match: "new", pageCreated: true, codeLinked: false, organizers: 3 },
    }]);
  }, 120_000);

  it("changes nothing on a repeat approval, a later decline or a different match", async () => {
    const f = await fixture();
    const application = await f.apply(f.a.id, "River Guild");
    const first = await as(f.owner, () => approveApplication({ eventId: f.a.id, applicationId: application.id, match: fresh() }));
    if (!first.ok) throw new Error("expected approval");
    const after = await snapshot(f.db);

    const already = { ok: false, reason: "already_decided", status: "APPROVED" };
    expect(await as(f.admin, () => approveApplication({ eventId: f.a.id, applicationId: application.id, match: fresh(99) })))
      .toEqual(already);
    expect(await as(f.owner, () => approveApplication({
      eventId: f.a.id, applicationId: application.id, match: { kind: "existing", eventSponsorId: first.eventSponsorId },
    }))).toEqual(already);
    expect(await as(f.owner, () => declineApplication({ eventId: f.a.id, applicationId: application.id })))
      .toEqual(already);
    expect(await snapshot(f.db)).toEqual(after);
  }, 120_000);

  it("lets exactly one of several concurrent approvals create the partner", async () => {
    const f = await fixture();
    const application = await f.apply(f.a.id, "River Guild");
    const results = await Promise.all([f.owner, f.admin, f.owner, f.admin].map((actor, i) =>
      as(actor, () => approveApplication({ eventId: f.a.id, applicationId: application.id, match: fresh(i + 1) }))));
    const won = results.filter(r => r.ok);
    expect(won).toHaveLength(1);
    expect(results.filter(r => !r.ok)).toEqual(Array(3).fill({ ok: false, reason: "already_decided", status: "APPROVED" }));
    expect(await f.db.affiliateOrganization.count({ where: { eventId: f.a.id } })).toBe(1);
    expect(await f.db.eventSponsor.count({ where: { eventId: f.a.id } })).toBe(1);
    expect(await f.db.partnerPage.count({ where: { eventId: f.a.id } })).toBe(1);
    const only = await f.db.eventSponsor.findFirstOrThrow({ where: { eventId: f.a.id } });
    expect(await f.db.orgPartnerContact.count({ where: { sponsorId: only.sponsorId } })).toBe(2);
    expect(await f.db.orgPartnerContact.count({ where: { affiliateOrganizationId: only.affiliateOrganizationId } })).toBe(2);
    expect(await f.db.auditLog.count({
      where: { entityType: "CommunityPartnerApplication", entityId: application.id },
    })).toBe(1);
  }, 120_000);

  it.each([["approve-first"], ["decline-first"]])(
    "races approval against decline and keeps exactly one decision (%s)",
    async order => {
      const f = await fixture();
      for (let round = 0; round < 6; round++) {
        const application = await f.apply(f.a.id, `Guild ${round} ${randomUUID()}`);
        const before = await snapshot(f.db);
        const approve = () => as(f.owner, () =>
          approveApplication({ eventId: f.a.id, applicationId: application.id, match: fresh() }));
        const decline = () => as(f.admin, () =>
          declineApplication({ eventId: f.a.id, applicationId: application.id }));
        const [approved, declined] = order === "approve-first"
          ? await Promise.all([approve(), decline()])
          : (await Promise.all([decline(), approve()])).reverse() as [Awaited<ReturnType<typeof approve>>, Awaited<ReturnType<typeof decline>>];
        expect([approved.ok, declined.ok].filter(Boolean)).toHaveLength(1);
        const stored = await f.db.communityPartnerApplication.findUniqueOrThrow({
          where: { id: application.id }, include: { organizers: true },
        });
        if (approved.ok) {
          expect(declined).toEqual({ ok: false, reason: "already_decided", status: "APPROVED" });
          expect(stored).toMatchObject({ status: "APPROVED", reviewedBy: f.owner.id, eventSponsorId: approved.eventSponsorId });
        } else {
          expect(approved).toEqual({ ok: false, reason: "already_decided", status: "DECLINED" });
          expect(stored).toMatchObject({ status: "DECLINED", reviewedBy: f.admin.id, eventSponsorId: null });
          // The losing approval left no partner, page, contact, tier or queued delivery behind.
          const after = await snapshot(f.db);
          expect(after.counts).toEqual(before.counts);
          expect(stored.organizers.every(o => o.deliveryState === null)).toBe(true);
        }
      }
    }, 180_000);

  it("refuses every caller and target that may not approve, and writes nothing", async () => {
    const f = await fixture();
    const application = await f.apply(f.a.id, "River Guild");
    const foreign = await f.apply(f.b.id, "Other Event Group");
    const inDemo = await f.apply(f.demo.id, "Demo Group");
    const attempt = (actor: Actor | null, eventId: string, applicationId: string, match: unknown = fresh()) =>
      as(actor, () => approveApplication({ eventId, applicationId, match: match as ReturnType<typeof fresh> }));

    for (const actor of [f.reviewer, f.outsider, person("stranger"), null]) {
      expect(await attempt(actor, f.a.id, application.id)).toEqual({ ok: false, reason: "forbidden" });
    }
    const unused = await f.code(f.a.id);
    const before = await snapshot(f.db);
    expect(await attempt(f.owner, f.b.id, foreign.id)).toEqual({ ok: false, reason: "forbidden" });
    expect(await attempt(f.owner, f.a.id, foreign.id)).toEqual({ ok: false, reason: "not_found" });
    expect(await attempt(f.owner, f.a.id, "missing")).toEqual({ ok: false, reason: "not_found" });
    expect(await attempt(f.owner, f.demo.id, inDemo.id)).toEqual({ ok: false, reason: "demo" });
    for (const match of [
      null, {}, { kind: "new" }, { kind: "new", quota: -1 }, { kind: "new", quota: 1.5 },
      { kind: "new", quota: 100_001 }, { kind: "existing" }, { kind: "existing", eventSponsorId: "" },
      { kind: "merge", eventSponsorId: "x" },
    ]) {
      expect(await attempt(f.owner, f.a.id, application.id, match)).toEqual({ ok: false, reason: "invalid" });
    }
    expect(await attempt(f.owner, f.a.id, application.id, { kind: "existing", eventSponsorId: "missing" }))
      .toEqual({ ok: false, reason: "match_not_found" });
    // A code is never linked to an existing partner, and a malformed code is not read as "no code".
    const anyCode = unused;
    for (const [match, discountCodeId] of [
      [{ kind: "existing", eventSponsorId: "missing" }, anyCode.id], [fresh(), 42], [fresh(), ""], [fresh(), {}],
    ] as const) {
      expect(await as(f.owner, () => approveApplication({
        eventId: f.a.id, applicationId: application.id, match: match as ReturnType<typeof fresh>,
        discountCodeId: discountCodeId as string,
      }))).toEqual({ ok: false, reason: "invalid" });
    }
    expect(await snapshot(f.db)).toEqual(before);
  }, 120_000);

  it("denies a manager whose grant is withdrawn before the decision", async () => {
    const f = await fixture();
    const application = await f.apply(f.a.id, "River Guild");
    await f.db.eventMember.update({ where: { id: f.ownerGrant.id }, data: { status: "REMOVED" } });
    const before = await snapshot(f.db);
    expect(await as(f.owner, () => approveApplication({ eventId: f.a.id, applicationId: application.id, match: fresh() })))
      .toEqual({ ok: false, reason: "forbidden" });
    expect(await snapshot(f.db)).toEqual(before);
  }, 120_000);

  it("denies a manager whose grant is withdrawn after the first check but before the claim", async () => {
    const f = await fixture();
    const application = await f.apply(f.a.id, "River Guild");
    // The removal commits after approveApplication's first authorization and before its transaction.
    const real = f.db.$transaction.bind(f.db);
    const spy = vi.spyOn(f.db, "$transaction").mockImplementation((async (work: unknown, options: unknown) => {
      await f.db.eventMember.update({ where: { id: f.ownerGrant.id }, data: { status: "REMOVED" } });
      return real(work as never, options as never);
    }) as never);
    const result = await as(f.owner, () => approveApplication({ eventId: f.a.id, applicationId: application.id, match: fresh() }));
    spy.mockRestore();
    expect(result).toEqual({ ok: false, reason: "forbidden" });
    expect(await f.db.communityPartnerApplication.findUniqueOrThrow({ where: { id: application.id } }))
      .toMatchObject({ status: "PENDING", reviewedBy: null, eventSponsorId: null });
    expect(await f.db.eventSponsor.count({ where: { eventId: f.a.id } })).toBe(0);
    expect(await f.db.affiliateOrganization.count({ where: { eventId: f.a.id } })).toBe(0);
  }, 120_000);

  it("never merges by name: a taken name is refused and the application stays pending", async () => {
    const f = await fixture();
    await createCommunityPartner(f.a.id, {
      name: "River Guild", quota: 3, logoUrl: null, website: null, notes: null,
      contactName: "Existing Lead", contactEmail: "lead@example.test",
    });
    // The same name in another event is not a conflict.
    await createCommunityPartner(f.b.id, {
      name: "Harbor Club", quota: 3, logoUrl: null, website: null, notes: null,
      contactName: "Other Lead", contactEmail: "other@example.test",
    });
    const taken = await f.apply(f.a.id, "River Guild");
    const free = await f.apply(f.a.id, "Harbor Club");
    const before = await snapshot(f.db);
    expect(await as(f.owner, () => approveApplication({ eventId: f.a.id, applicationId: taken.id, match: fresh() })))
      .toEqual({ ok: false, reason: "name_taken" });
    expect(await snapshot(f.db)).toEqual(before);
    expect(await as(f.owner, () => approveApplication({ eventId: f.a.id, applicationId: free.id, match: fresh() })))
      .toMatchObject({ ok: true, createdPartner: true });
    expect(await f.db.affiliateOrganization.count({ where: { eventId: f.a.id, name: "Harbor Club" } })).toBe(1);
  }, 120_000);

  it("attaches an explicitly chosen partner and preserves its page, limit, code and contacts", async () => {
    const f = await fixture();
    const { id: organizationId } = await createCommunityPartner(f.a.id, {
      name: "River Guild", quota: 4, logoUrl: null, website: null, notes: null,
      contactName: "Existing Lead", contactEmail: "lead@example.test",
    });
    const existing = await f.db.eventSponsor.findFirstOrThrow({ where: { affiliateOrganizationId: organizationId } });
    const memberCode = await f.code(f.a.id);
    await setPartnerDiscountCode(f.a.id, existing.id, memberCode.id);
    const page = await f.db.partnerPage.create({ data: {
      eventId: f.a.id, eventSponsorId: existing.id, slug: "river-guild-original", status: "PUBLISHED",
      draft: { name: "Edited draft" }, published: { name: "Live" }, revision: 4, publishedRevision: 3,
      publishedAt: new Date(), publishedBy: "user_editor", updatedBy: "user_editor",
    } });
    const application = await f.apply(f.a.id, "A Different Spelling", 2);
    const before = await snapshot(f.db);

    const result = await as(f.owner, () => approveApplication({
      eventId: f.a.id, applicationId: application.id, match: { kind: "existing", eventSponsorId: existing.id },
    }));
    expect(result).toMatchObject({ ok: true, createdPartner: false, eventSponsorId: existing.id });

    const after = await snapshot(f.db);
    // Exactly the two organizers were added to each contact list. Nothing else was created.
    expect(after.counts).toEqual({
      ...before.counts, OrgPartnerContact: before.counts.OrgPartnerContact! + 4, AuditLog: before.counts.AuditLog! + 1,
    });
    expect(after.pages).toEqual(before.pages);
    expect(after.pages.filter(p => p.eventId === f.a.id))
      .toEqual([expect.objectContaining({ id: page.id, status: "PUBLISHED", revision: 4 })]);
    expect(after.tiers).toEqual(before.tiers);
    expect(after.organizations).toEqual(before.organizations);
    expect(after.organizations.filter(o => o.eventId === f.a.id).map(o => [o.id, o.name, o.quota]))
      .toEqual([[organizationId, "River Guild", 4]]);
    expect(after.sponsors).toEqual(before.sponsors);
    expect(after.sponsorships).toEqual(before.sponsorships);
    const sponsorship = after.sponsorships.find(row => row.id === existing.id)!;
    expect(readPartnerDiscountCodeId(sponsorship.customBenefits)).toBe(memberCode.id);
    expect(isPartnerDiscountCodePublished(sponsorship)).toBe(false);
    for (const where of [{ sponsorId: sponsorship.sponsorId }, { affiliateOrganizationId: organizationId }]) {
      const contacts = await f.db.orgPartnerContact.findMany({ where });
      expect(contacts.map(c => c.email).sort())
        .toEqual(["lead@example.test", ...application.organizers.map(o => o.email)].sort());
      expect(contacts.filter(c => c.isPrimary).map(c => c.email)).toEqual(["lead@example.test"]);
    }
    const budget = await readSponsorPassBudget(f.db, existing.id);
    expect(budget).toMatchObject({ linkStatus: "linked", allotment: 4 });

    // A second application matched to the same partner adds only its own new addresses.
    const second = await f.db.communityPartnerApplication.create({ data: {
      eventId: f.a.id, retryKey: randomUUID(), groupName: "Same Group Again",
      organizers: { create: [
        { name: "Organizer 1", email: application.organizers[0]!.email },
        { name: "New Person", email: `new-${randomUUID()}@example.test` },
      ] },
    } });
    expect(await as(f.admin, () => approveApplication({
      eventId: f.a.id, applicationId: second.id, match: { kind: "existing", eventSponsorId: existing.id },
    }))).toMatchObject({ ok: true, createdPartner: false });
    const final = await snapshot(f.db);
    expect(final.counts.OrgPartnerContact).toBe(after.counts.OrgPartnerContact! + 2);
    expect(final.organizations).toEqual(before.organizations);
    expect(final.pages).toEqual(before.pages);
  }, 120_000);

  it("refuses a match outside the event or that is not a linked community partner", async () => {
    const f = await fixture();
    const { id: foreignOrg } = await createCommunityPartner(f.b.id, {
      name: "Foreign Guild", quota: 3, logoUrl: null, website: null, notes: null,
      contactName: "Lead", contactEmail: "foreign@example.test",
    });
    const foreign = await f.db.eventSponsor.findFirstOrThrow({ where: { affiliateOrganizationId: foreignOrg } });
    const paidTier = await f.db.sponsorTier.create({ data: { eventId: f.a.id, name: "Gold", price: 500000, benefits: {}, logoSize: "large" } });
    const company = await f.db.sponsor.create({ data: {
      companyName: "Paying Sponsor", contactName: "Buyer", contactEmail: "buyer@example.test",
    } });
    const paid = await f.db.eventSponsor.create({ data: { eventId: f.a.id, sponsorId: company.id, tierId: paidTier.id } });
    // A linked pair whose sponsorship sits on a tier that is not the community partner tier.
    const { id: movedOrg } = await createCommunityPartner(f.a.id, {
      name: "Moved Group", quota: 2, logoUrl: null, website: null, notes: null,
      contactName: "Lead", contactEmail: "moved@example.test",
    });
    const moved = await f.db.eventSponsor.findFirstOrThrow({ where: { affiliateOrganizationId: movedOrg } });
    await f.db.eventSponsor.update({ where: { id: moved.id }, data: { tierId: paidTier.id } });
    // A linked pair in this event whose community tier belongs to another event.
    const { id: strayOrg } = await createCommunityPartner(f.a.id, {
      name: "Stray Group", quota: 2, logoUrl: null, website: null, notes: null,
      contactName: "Lead", contactEmail: "stray@example.test",
    });
    const stray = await f.db.eventSponsor.findFirstOrThrow({ where: { affiliateOrganizationId: strayOrg } });
    await f.db.eventSponsor.update({ where: { id: stray.id }, data: { tierId: foreign.tierId } });
    const application = await f.apply(f.a.id, "River Guild");
    const before = await snapshot(f.db);
    for (const eventSponsorId of [foreign.id, paid.id, moved.id, stray.id]) {
      expect(await as(f.owner, () => approveApplication({
        eventId: f.a.id, applicationId: application.id, match: { kind: "existing", eventSponsorId },
      }))).toEqual({ ok: false, reason: "match_not_found" });
    }
    expect(await snapshot(f.db)).toEqual(before);
  }, 120_000);

  it("attaches a partner whose community tier is shared and belongs to no event", async () => {
    const f = await fixture();
    const { id: organizationId } = await createCommunityPartner(f.a.id, {
      name: "River Guild", quota: 4, logoUrl: null, website: null, notes: null,
      contactName: "Existing Lead", contactEmail: "lead@example.test",
    });
    const existing = await f.db.eventSponsor.findFirstOrThrow({
      where: { affiliateOrganizationId: organizationId }, include: { tier: true },
    });
    const shared = await f.db.sponsorTier.create({ data: {
      eventId: null, name: existing.tier.name, price: existing.tier.price, kind: existing.tier.kind,
      benefits: {}, logoSize: existing.tier.logoSize,
    } });
    await f.db.eventSponsor.update({ where: { id: existing.id }, data: { tierId: shared.id } });
    const application = await f.apply(f.a.id, "River Guild Chapter", 2);
    const result = await as(f.owner, () => approveApplication({
      eventId: f.a.id, applicationId: application.id, match: { kind: "existing", eventSponsorId: existing.id },
    }));
    expect(result).toMatchObject({ ok: true, createdPartner: false, eventSponsorId: existing.id });
    const sponsorship = await f.db.eventSponsor.findUniqueOrThrow({ where: { id: existing.id }, include: { partnerPage: true } });
    expect(sponsorship.tierId).toBe(shared.id);
    expect(sponsorship.partnerPage).toMatchObject({ status: "DRAFT" });
    expect(await f.db.communityPartnerApplication.findUniqueOrThrow({ where: { id: application.id } }))
      .toMatchObject({ status: "APPROVED", eventSponsorId: existing.id });
  }, 120_000);

  it("refuses to add a new address to a partner whose account is already bound", async () => {
    const f = await fixture();
    const { id: organizationId } = await createCommunityPartner(f.a.id, {
      name: "River Guild", quota: 4, logoUrl: null, website: null, notes: null,
      contactName: "Existing Lead", contactEmail: "lead@example.test",
    });
    const existing = await f.db.eventSponsor.findFirstOrThrow({ where: { affiliateOrganizationId: organizationId } });
    await f.db.sponsor.update({ where: { id: existing.sponsorId }, data: { clerkUserId: "user_bound" } });
    const application = await f.apply(f.a.id, "River Guild Chapter");
    const before = await snapshot(f.db);
    expect(await as(f.owner, () => approveApplication({
      eventId: f.a.id, applicationId: application.id, match: { kind: "existing", eventSponsorId: existing.id },
    }))).toEqual({ ok: false, reason: "contact_conflict" });
    expect(await snapshot(f.db)).toEqual(before);
  }, 120_000);

  it.each([
    ["has no name", null, false],
    ["is a complete contact", "Legacy Lead", true],
  ])("never replaces a partner's stored primary that %s and has no contact row", async (_label, contactName, approves) => {
    const f = await fixture();
    const { id: organizationId } = await createCommunityPartner(f.a.id, {
      name: "River Guild", quota: 4, logoUrl: null, website: null, notes: null,
      contactName: "Existing Lead", contactEmail: "lead@example.test",
    });
    const existing = await f.db.eventSponsor.findFirstOrThrow({ where: { affiliateOrganizationId: organizationId } });
    // The state older partners are in: the primary lives only in the embedded columns.
    await f.db.orgPartnerContact.deleteMany({ where: { affiliateOrganizationId: organizationId } });
    await f.db.affiliateOrganization.update({
      where: { id: organizationId }, data: { contactName, contactEmail: "legacy-primary@example.test" },
    });
    const application = await f.apply(f.a.id, "River Guild Chapter", 2);
    const before = await snapshot(f.db);
    const result = await as(f.owner, () => approveApplication({
      eventId: f.a.id, applicationId: application.id, match: { kind: "existing", eventSponsorId: existing.id },
    }));
    if (!approves) {
      expect(result).toEqual({ ok: false, reason: "contact_conflict" });
      expect(await snapshot(f.db)).toEqual(before);
      return;
    }
    expect(result).toMatchObject({ ok: true, createdPartner: false });
    const organization = await f.db.affiliateOrganization.findUniqueOrThrow({ where: { id: organizationId } });
    expect([organization.contactName, organization.contactEmail]).toEqual(["Legacy Lead", "legacy-primary@example.test"]);
    const contacts = await f.db.orgPartnerContact.findMany({ where: { affiliateOrganizationId: organizationId } });
    expect(contacts.filter(c => c.isPrimary).map(c => c.email)).toEqual(["legacy-primary@example.test"]);
    expect(contacts.map(c => c.email).sort())
      .toEqual(["legacy-primary@example.test", ...application.organizers.map(o => o.email)].sort());
  }, 120_000);

  it("links one eligible member code and rolls the whole decision back when the code is not eligible", async () => {
    const f = await fixture();
    const good = await f.code(f.a.id);
    const foreign = await f.code(f.b.id);
    const scholarship = await f.code(f.a.id, { isScholarship: true });
    const held = await f.code(f.a.id);
    const { id: holderOrg } = await createCommunityPartner(f.a.id, {
      name: "Holder", quota: 1, logoUrl: null, website: null, notes: null,
      contactName: "Holder", contactEmail: "holder@example.test",
    });
    const holder = await f.db.eventSponsor.findFirstOrThrow({ where: { affiliateOrganizationId: holderOrg } });
    await setPartnerDiscountCode(f.a.id, holder.id, held.id);
    const application = await f.apply(f.a.id, "River Guild");
    const before = await snapshot(f.db);

    for (const discountCodeId of [foreign.id, scholarship.id, held.id, "missing"]) {
      expect(await as(f.owner, () => approveApplication({
        eventId: f.a.id, applicationId: application.id, match: fresh(), discountCodeId,
      }))).toEqual({ ok: false, reason: "code_unavailable" });
      expect(await snapshot(f.db)).toEqual(before);
    }

    const result = await as(f.owner, () => approveApplication({
      eventId: f.a.id, applicationId: application.id, match: fresh(), discountCodeId: good.id,
    }));
    if (!result.ok) throw new Error("expected approval");
    const sponsorship = await f.db.eventSponsor.findUniqueOrThrow({ where: { id: result.eventSponsorId } });
    expect(readPartnerDiscountCodeId(sponsorship.customBenefits)).toBe(good.id);
    // Linking is not publishing: the public opt-in stays separate and off.
    expect(isPartnerDiscountCodePublished(sponsorship)).toBe(false);
    expect(readPartnerDiscountCodeId(
      (await f.db.eventSponsor.findUniqueOrThrow({ where: { id: holder.id } })).customBenefits,
    )).toBe(held.id);

    // The linked code is usable at checkout under the existing rules, and only in its own event.
    expect(await assertDiscountUsable(f.db, { eventId: f.a.id, discountCodeId: good.id }))
      .toMatchObject({ id: good.id, eventId: f.a.id, discountPercent: 10 });
    expect(await assertDiscountUsable(f.db, { eventId: f.a.id, code: good.code.toLowerCase() }))
      .toMatchObject({ id: good.id });
    await expect(assertDiscountUsable(f.db, { eventId: f.b.id, discountCodeId: good.id }))
      .rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(assertDiscountUsable(f.db, { eventId: f.b.id, code: good.code }))
      .rejects.toMatchObject({ code: "NOT_FOUND" });
    await f.db.discountCode.update({ where: { id: good.id }, data: { expiresAt: new Date("2020-01-01T00:00:00Z") } });
    await expect(assertDiscountUsable(f.db, { eventId: f.a.id, discountCodeId: good.id }))
      .rejects.toMatchObject({ code: "EXPIRED" });
  }, 120_000);

  it("rolls back every write when a late step fails, and the retry then succeeds", async () => {
    const f = await fixture();
    const application = await f.apply(f.a.id, "River Guild", 2);
    const before = await snapshot(f.db);
    // The last two writes of the transaction: queuing delivery, then the approval's own audit
    // entry. Each failure happens after the partner, contacts, page and its audit entry exist.
    for (const failing of ["communityPartnerOrganizer", "auditLog"] as const) {
      const failOnce = vi.fn(() => { throw new Error("synthetic failure"); });
      const passed: string[] = [];
      const real = f.db.$transaction.bind(f.db);
      const spy = vi.spyOn(f.db, "$transaction").mockImplementation(((work: unknown, options: unknown) =>
        real(async (tx: Record<string, unknown>) => {
          const wrapped = new Proxy(tx, { get(target, key, receiver) {
            if (key !== failing) return Reflect.get(target, key, receiver);
            return new Proxy(target[key] as object, { get(model, method, inner) {
              const original = Reflect.get(model, method, inner) as (...args: unknown[]) => unknown;
              if (failing === "communityPartnerOrganizer") return method === "updateMany" ? failOnce : original;
              if (method !== "create") return original;
              // Only the approval's own entry fails. The page entry written earlier goes through.
              return (args: { data: { action: string } }) => {
                if (args.data.action === "COMMUNITY_PARTNER_APPLICATION_APPROVED") return failOnce();
                passed.push(args.data.action);
                return original.call(model, args);
              };
            } });
          } });
          return (work as (client: unknown) => Promise<unknown>)(wrapped);
        }, options as never)) as never);
      await expect(as(f.owner, () => approveApplication({ eventId: f.a.id, applicationId: application.id, match: fresh() })))
        .rejects.toThrow("synthetic failure");
      spy.mockRestore();
      expect(failOnce).toHaveBeenCalledTimes(1);
      if (failing === "auditLog") expect(passed).toEqual(["PARTNER_PAGE_CREATED_ON_APPROVAL"]);
      expect(await snapshot(f.db)).toEqual(before);
    }
    expect(await as(f.owner, () => approveApplication({ eventId: f.a.id, applicationId: application.id, match: fresh() })))
      .toMatchObject({ ok: true, createdPartner: true });
  }, 120_000);

  it("retries the whole approval when the budget check meets a serialization conflict", async () => {
    const f = await fixture();
    const application = await f.apply(f.a.id, "River Guild", 2);
    // The budget check is the only step of the transaction that lists affiliate organizations.
    let conflicts = 0;
    let attempts = 0;
    const real = f.db.$transaction.bind(f.db);
    const spy = vi.spyOn(f.db, "$transaction").mockImplementation(((work: unknown, options: unknown) =>
      real(async (tx: Record<string, unknown>) => {
        attempts += 1;
        const wrapped = new Proxy(tx, { get(target, key, receiver) {
          if (key !== "affiliateOrganization") return Reflect.get(target, key, receiver);
          return new Proxy(target[key] as object, { get(model, method, inner) {
            const original = Reflect.get(model, method, inner) as (...args: unknown[]) => unknown;
            if (method !== "findMany" || conflicts > 0) return original;
            return () => {
              conflicts += 1;
              throw Object.assign(new Error("could not serialize access due to concurrent update"), { code: "P2034" });
            };
          } });
        } });
        return (work as (client: unknown) => Promise<unknown>)(wrapped);
      }, options as never)) as never);
    const result = await as(f.owner, () => approveApplication({ eventId: f.a.id, applicationId: application.id, match: fresh() }));
    spy.mockRestore();
    expect(conflicts).toBe(1);
    expect(attempts).toBe(2);
    expect(result).toMatchObject({ ok: true, createdPartner: true });
    expect(await f.db.eventSponsor.count({ where: { eventId: f.a.id } })).toBe(1);
  }, 120_000);

  it("approves a group whose name is longer than a page name allows", async () => {
    const f = await fixture();
    const groupName = "Long Community Group ".repeat(9).slice(0, 179) + "X";
    expect(groupName).toHaveLength(180);
    const application = await f.apply(f.a.id, groupName);
    const result = await as(f.owner, () => approveApplication({ eventId: f.a.id, applicationId: application.id, match: fresh() }));
    if (!result.ok) throw new Error(`expected approval, got ${result.reason}`);
    const sponsorship = await f.db.eventSponsor.findUniqueOrThrow({
      where: { id: result.eventSponsorId }, include: { sponsor: true, partnerPage: true, affiliateOrganization: true },
    });
    // The partner keeps its whole name. Only the editable draft page name is cut to fit.
    expect(sponsorship.sponsor.companyName).toBe(groupName);
    expect(sponsorship.affiliateOrganization!.name).toBe(groupName);
    const draft = sponsorship.partnerPage!.draft as { name: string };
    expect(draft.name).toBe(groupName.slice(0, 120).trim());
    expect(draft.name.length).toBeLessThanOrEqual(120);
    expect(sponsorship.partnerPage).toMatchObject({ status: "DRAFT", publishedRevision: null });
  }, 120_000);

  it.each([
    ["an emoji across the page-name limit", "A".repeat(119) + "\u{1F600} Group", "A".repeat(119)],
    ["characters a page name refuses", "Makers <North> Guild", "Makers North Guild"],
    ["a refused character and then more space than a page name holds", "<" + " ".repeat(120) + "Guild", "Guild"],
    ["nothing a page name can hold", "<>", "Community partner"],
  ])("approves a group whose name has %s", async (_label, groupName, pageName) => {
    const f = await fixture();
    const application = await f.apply(f.a.id, groupName);
    const result = await as(f.owner, () => approveApplication({ eventId: f.a.id, applicationId: application.id, match: fresh() }));
    if (!result.ok) throw new Error(`expected approval, got ${result.reason}`);
    const sponsorship = await f.db.eventSponsor.findUniqueOrThrow({
      where: { id: result.eventSponsorId }, include: { sponsor: true, partnerPage: true },
    });
    expect(sponsorship.sponsor.companyName).toBe(groupName);
    expect((sponsorship.partnerPage!.draft as { name: string }).name).toBe(pageName);
  }, 120_000);

  it("keeps a second group's path apart from the first and gives each exactly one page", async () => {
    const f = await fixture();
    const first = await f.apply(f.a.id, "River Guild!");
    const second = await f.apply(f.a.id, "River Guild?");
    const results = await Promise.all([first, second].map(application =>
      as(f.owner, () => approveApplication({ eventId: f.a.id, applicationId: application.id, match: fresh() }))));
    expect(results.every(r => r.ok)).toBe(true);
    const pages = await f.db.partnerPage.findMany({ where: { eventId: f.a.id }, orderBy: { slug: "asc" } });
    expect(pages).toHaveLength(2);
    expect(new Set(pages.map(p => p.slug)).size).toBe(2);
    expect(new Set(pages.map(p => p.eventSponsorId)).size).toBe(2);
    // No path of one page, canonical or legacy, is a path of the other.
    const [one, two] = pages.map(p => new Set([p.slug, p.legacySlug, p.legacyLongSlug].filter(Boolean)));
    expect([...one!].filter(path => two!.has(path))).toEqual([]);
  }, 120_000);
});
