/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, it, vi } from "vitest";
import { describeWithPostgres } from "../helpers/postgres-harness";
import { barrier, fixture } from "./data-subject-erasure-fixture";
import { normalizeContactEmail } from "@/lib/org-partner-contacts-core";
import { eraseDataSubject, exportDataSubject } from "@/lib/data-subject-rights";
import { volunteerErasedAlias } from "@/lib/data-subject-rights/alias";

type Fixture = ReturnType<typeof fixture>;

const submission = (eventId: string) => ({
  eventId, retryKey: "retry-1", groupName: "River Guild", website: "https://group.example.test", description: "Meetups",
});

describeWithPostgres("community partner application storage (#881)", getDb => {
  async function withApplication(check: (f: Fixture, eventId: string) => Promise<void>) {
    vi.stubEnv("DATA_SUBJECT_ERASURE_KEY", "e".repeat(64));
    const f = fixture(getDb());
    try {
      await f.seed();
      await check(f, f.id("event"));
    } finally {
      await f.db.eventSponsor.deleteMany({ where: { sponsorId: f.id("company") } });
      await f.db.event.deleteMany({ where: { id: f.id("other") } });
      await f.cleanup();
      await f.close();
      vi.unstubAllEnvs();
    }
  }

  async function otherEvent(f: Fixture) {
    const id = f.id("other");
    await f.db.event.create({ data: { id, slug: id, name: "Another event", startDate: new Date(), endDate: new Date() } });
    return id;
  }

  async function sponsorship(f: Fixture, eventId: string) {
    const tier = await f.db.sponsorTier.create({ data: { eventId, name: "Tier", logoSize: "small", benefits: [], price: 0 } });
    const sponsor = await f.db.sponsor.create({ data: {
      id: f.id("company"), companyName: "Guild", contactName: "Contact", contactEmail: "contact@example.test",
    } });
    return f.db.eventSponsor.create({ data: { eventId, sponsorId: sponsor.id, tierId: tier.id } });
  }

  it("admits one concurrent submission per event and key, without merging competing contacts", async () => {
    await withApplication(async (f, eventId) => {
      const gate = barrier();
      const attempts = await Promise.allSettled([f.db, f.rival].map((db, i) => db.$transaction(async tx => {
        await gate();
        return tx.communityPartnerApplication.create({ data: {
          ...submission(eventId), organizers: { create: { name: "Member", email: f.email("member" + i) } },
        } });
      })));
      expect(attempts.filter(a => a.status === "fulfilled")).toHaveLength(1);
      expect(attempts.find(a => a.status === "rejected")).toMatchObject({ reason: { code: "P2002" } });
      const rows = await f.db.communityPartnerApplication.findMany({ where: { eventId }, include: { organizers: true } });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ status: "PENDING", reviewedBy: null, reviewedAt: null, eventSponsorId: null });
      expect(rows[0]!.organizers).toHaveLength(1);
      expect(rows[0]!.organizers[0]).toMatchObject({
        email: f.email("member" + attempts.findIndex(a => a.status === "fulfilled")), deliveryState: null, inviteId: null,
      });
      const other = await otherEvent(f);
      expect(await f.db.communityPartnerApplication.create({ data: submission(other) })).toMatchObject(submission(other));
    });
  }, 60_000);

  it("requires canonical organizer mailboxes and enforces uniqueness inside each application", async () => {
    await withApplication(async (f, eventId) => {
      const first = await f.db.communityPartnerApplication.create({ data: submission(eventId) });
      const email = f.email("member");
      const create = (address: string) => f.db.communityPartnerOrganizer.create({
        data: { applicationId: first.id, email: address, name: "Member" },
      });
      for (const invalid of ["", " ", "bad", email.toUpperCase(), " "+email, email+"\t", "ü "+email, "Ü"+email, email+"\u00a0"]) {
        await expect(create(invalid)).rejects.toThrow(/CommunityPartnerOrganizer_canonical_email/);
      }
      await create(email);
      await expect(create(normalizeContactEmail(" " + email.toUpperCase() + " ")!)).rejects.toMatchObject({ code: "P2002" });
      await f.db.communityPartnerApplication.create({ data: {
        ...submission(eventId), retryKey: "different", organizers: { create: { name: "Same member", email } },
      } });
      await expect(f.db.communityPartnerApplication.create({ data: { ...submission(eventId), retryKey: "" } }))
        .rejects.toThrow(/CommunityPartnerApplication_retry_key/);
    });
  }, 60_000);

  it("keeps one final decision, rejects foreign sponsorships and preserves decisions after unlinking", async () => {
    await withApplication(async (f, eventId) => {
      const deal = await sponsorship(f, eventId);
      const applications = f.db.communityPartnerApplication;
      const first = await applications.create({ data: submission(eventId) });
      const foreign = await otherEvent(f);
      const review = { reviewedBy: "user_Reviewer", reviewedAt: new Date() };
      const approved = { status: "APPROVED" as const, ...review, eventSponsorId: deal.id };
      await expect(applications.create({ data: { ...submission(foreign), ...approved } })).rejects.toMatchObject({ code: "P2003" });
      const where = { id: first.id, eventId, status: "PENDING" as const };
      await expect(applications.updateMany({ where, data: { status: "APPROVED" } })).rejects.toThrow(/Application_decision/);
      await expect(applications.updateMany({ where, data: review })).rejects.toThrow(/Application_decision/);
      await expect(applications.updateMany({ where, data: { ...approved, status: "DECLINED" } })).rejects.toThrow(/approved_link/);
      const gate = barrier();
      const decline = { status: "DECLINED" as const, reviewedBy: "user_Other", reviewedAt: new Date() };
      const results = await Promise.all([f.db, f.rival].map((db, i) => db.$transaction(async tx => {
        await gate();
        return tx.communityPartnerApplication.updateMany({ where, data: i ? decline : approved });
      })));
      expect(results.map(r => r.count).sort()).toEqual([0, 1]);
      expect(await applications.findUniqueOrThrow({ where: { id: first.id } })).toMatchObject(
        results[0]!.count ? approved : { ...decline, eventSponsorId: null },
      );
      const second = await applications.create({ data: { ...submission(eventId), retryKey: "second", ...approved } });
      await f.db.eventSponsor.delete({ where: { id: deal.id } });
      expect(await applications.findUniqueOrThrow({ where: { id: second.id } })).toEqual({ ...second, eventSponsorId: null });
    });
  }, 60_000);

  it("exports and erases only the verified organizer, fencing off an in-flight invite", async () => {
    await withApplication(async (f, eventId) => {
      const deal = await sponsorship(f, eventId);
      const email = f.email("member");
      const peer = f.email("peer");
      const group = await f.db.communityPartnerApplication.create({ data: {
        ...submission(eventId), status: "APPROVED", reviewedBy: "user_Manager", reviewedAt: new Date(), eventSponsorId: deal.id,
      } });
      const invite = await f.db.partnerOnboardingInvite.create({ data: {
        email, eventSponsorId: deal.id, sponsorId: deal.sponsorId, issuedByUserId: "user_Manager",
        clerkKind: "INVITATION", expiresAt: new Date("2099-01-01T00:00:00Z"),
      } });
      const organizers = f.db.communityPartnerOrganizer;
      const queued = { applicationId: group.id, name: "Member", email, deliveryState: "QUEUED" as const };
      await expect(organizers.create({ data: { ...queued, deliveryState: "SENDING" } })).rejects.toThrow(/Organizer_claim/);
      const member = await organizers.create({ data: {
        ...queued, inviteId: invite.id, deliveryState: "SENDING", deliveryClaimedAt: new Date(),
      } });
      const other = await organizers.create({ data: { ...queued, name: "Peer", email: peer } });
      await expect(organizers.update({ where: { id: other.id }, data: { inviteId: invite.id } })).rejects.toMatchObject({ code: "P2002" });
      const db = f.wrap(f.db);
      const subject = f.input(email.toUpperCase());
      const { bundle } = await exportDataSubject(db, subject);
      expect(bundle.models.CommunityPartnerOrganizer).toEqual([{
        id: expect.stringMatching(/^row-/), name: member.name, email, deliveryState: "SENDING",
        createdAt: member.createdAt.toISOString(), updatedAt: member.updatedAt.toISOString(),
      }]);
      expect(bundle.models).not.toHaveProperty("CommunityPartnerApplication");
      for (const value of [peer, group.id, group.retryKey, invite.id, other.id]) expect(JSON.stringify(bundle)).not.toContain(value);
      expect((await eraseDataSubject(db, subject)).status).toBe("COMPLETED");
      expect(await organizers.findUniqueOrThrow({ where: { id: member.id } })).toEqual({
        ...member, name: "Redacted", email: volunteerErasedAlias(email, member.id),
        deliveryState: null, deliveryClaimedAt: null, inviteId: null, updatedAt: expect.any(Date),
      });
      expect((await f.rival.communityPartnerOrganizer.updateMany({
        where: { id: member.id, deliveryState: "SENDING", deliveryClaimedAt: member.deliveryClaimedAt },
        data: { deliveryState: "SENT", deliveryClaimedAt: null },
      })).count).toBe(0);
      expect(await organizers.findUniqueOrThrow({ where: { id: other.id } })).toEqual(other);
      expect(await f.db.communityPartnerApplication.findUniqueOrThrow({ where: { id: group.id } })).toEqual(group);
      expect((await eraseDataSubject(db, subject)).alreadyErased).toBe(true);
      await f.db.communityPartnerApplication.delete({ where: { id: group.id } });
      expect(await organizers.count({ where: { applicationId: group.id } })).toBe(0);
    });
  }, 60_000);
});
