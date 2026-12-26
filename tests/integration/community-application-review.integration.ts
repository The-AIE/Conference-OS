/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { describeWithPostgres } from "../helpers/postgres-harness";

// Real authorization path: the review module calls requireEventMemberAction, which reads
// EventMember rows from the throwaway database. Only the signed-in identity is synthetic.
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

import {
  APPLICATION_PAGE_SIZE, declineApplication, getApplicationForReview, listApplicationsForReview,
} from "@/lib/community-partner-application-review";
import { requireEventScopedPageAccess, requireEventWorkspaceAccess } from "@/lib/event-member";

const as = <T>(actor: Actor | null, work: () => Promise<T>) => session.run(actor, work);
const person = (name: string, role = "attendee"): Actor =>
  ({ id: `user-${name}-${randomUUID()}`, role, email: `${name}-${randomUUID()}@example.test` });

describeWithPostgres("community application review (#885)", getDb => {
  async function fixture() {
    const db = getDb().client as PrismaClient;
    state.client = db;
    const event = (demoMode = false) => db.event.create({ data: {
      slug: randomUUID(), name: "Synthetic", startDate: new Date(), endDate: new Date(), demoMode,
    } });
    const [a, b, demo] = [await event(), await event(), await event(true)];
    const owner = person("owner"), admin = person("admin"), reviewer = person("reviewer"),
      removed = person("removed"), emailOnly = person("email-only"), outsider = person("outsider"),
      siteAdmin = person("site-admin", "admin");
    const member = (eventId: string, actor: Actor, role: "OWNER" | "ADMIN" | "REVIEWER", extra = {}) =>
      db.eventMember.create({ data: { eventId, userId: actor.id, email: actor.email!, role, ...extra } });
    await member(a.id, owner, "OWNER");
    await member(a.id, admin, "ADMIN");
    await member(a.id, reviewer, "REVIEWER");
    await member(a.id, removed, "OWNER", { status: "REMOVED" });
    // Matched by verified address only. The stored account ID must stay null after any attempt.
    await member(a.id, emailOnly, "ADMIN", { userId: null });
    await member(b.id, outsider, "OWNER");
    await member(demo.id, owner, "OWNER");
    const apply = (eventId: string, groupName: string, organizers = 2) => db.communityPartnerApplication.create({
      data: {
        eventId, retryKey: randomUUID(), groupName, website: "https://group.example.test", description: "Meetups",
        organizers: { create: Array.from({ length: organizers }, (_, i) => ({
          name: `Organizer ${i + 1}`, email: `organizer-${i + 1}-${randomUUID()}@example.test`,
        })) },
      },
    });
    return { db, a, b, demo, owner, admin, reviewer, removed, emailOnly, outsider, siteAdmin, apply };
  }

  /** Every row count in the schema, plus the full rows a review could plausibly touch. */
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
      members: await db.eventMember.findMany(order),
    };
  }

  it("requires event management on the exact event for every read", async () => {
    const f = await fixture();
    const first = await f.apply(f.a.id, "River Guild", 3);
    const second = await f.apply(f.a.id, "Harbor Club", 1);
    const foreign = await f.apply(f.b.id, "Other Event Group");
    await f.db.communityPartnerApplication.update({
      where: { id: second.id }, data: { status: "DECLINED", reviewedBy: "earlier", reviewedAt: new Date() },
    });
    const before = await snapshot(f.db);

    for (const actor of [f.owner, f.admin, f.emailOnly, f.siteAdmin]) {
      const listed = await as(actor, () => listApplicationsForReview({ eventId: f.a.id }));
      if (!listed.ok) throw new Error("expected access");
      expect(listed.applications.map(a => a.id).sort()).toEqual([first.id, second.id].sort());
      expect(listed.counts).toEqual({ PENDING: 1, APPROVED: 0, DECLINED: 1 });
      const opened = await as(actor, () => getApplicationForReview({ eventId: f.a.id, applicationId: first.id }));
      if (!opened.ok) throw new Error("expected access");
      expect(opened.application.organizers.map(o => o.name)).toEqual(["Organizer 1", "Organizer 2", "Organizer 3"]);
      expect(opened.application.organizers.every(o => o.email.endsWith("@example.test"))).toBe(true);
    }
    const pending = await as(f.owner, () => listApplicationsForReview({ eventId: f.a.id, status: "PENDING" }));
    expect(pending.ok && pending.applications.map(a => a.id)).toEqual([first.id]);
    const approved = await as(f.owner, () => listApplicationsForReview({ eventId: f.a.id, status: "APPROVED" }));
    expect(approved.ok && approved.applications).toEqual([]);

    for (const actor of [f.reviewer, f.removed, f.outsider, person("stranger"), null]) {
      expect(await as(actor, () => listApplicationsForReview({ eventId: f.a.id })))
        .toEqual({ ok: false, reason: "forbidden" });
      expect(await as(actor, () => getApplicationForReview({ eventId: f.a.id, applicationId: first.id })))
        .toEqual({ ok: false, reason: "forbidden" });
    }
    // A manager of one event reads nothing in another, by its event ID or by a foreign application ID.
    expect(await as(f.owner, () => listApplicationsForReview({ eventId: f.b.id }))).toEqual({ ok: false, reason: "forbidden" });
    expect(await as(f.owner, () => getApplicationForReview({ eventId: f.b.id, applicationId: foreign.id })))
      .toEqual({ ok: false, reason: "forbidden" });
    expect(await as(f.owner, () => getApplicationForReview({ eventId: f.a.id, applicationId: foreign.id })))
      .toEqual({ ok: false, reason: "not_found" });
    expect(await as(f.siteAdmin, () => getApplicationForReview({ eventId: f.a.id, applicationId: foreign.id })))
      .toEqual({ ok: false, reason: "not_found" });

    expect(await snapshot(f.db)).toEqual(before);
  }, 120_000);

  it("declines once, records only the deciding reviewer and creates nothing else", async () => {
    const f = await fixture();
    const application = await f.apply(f.a.id, "River Guild");
    const before = await snapshot(f.db);
    const decidedAt = new Date("2026-12-25T15:00:00.000Z");

    const result = await as(f.owner, () => declineApplication({ eventId: f.a.id, applicationId: application.id, now: decidedAt }));
    expect(result).toMatchObject({ ok: true, application: { status: "DECLINED", reviewedBy: f.owner.id, reviewedAt: decidedAt } });
    const decided = await snapshot(f.db);
    expect(decided.counts).toEqual(before.counts);
    expect(decided.organizers).toEqual(before.organizers);
    expect(decided.organizers.every(o => o.inviteId === null && o.deliveryState === null)).toBe(true);
    expect(decided.members).toEqual(before.members);
    expect(decided.applications.find(a => a.id === application.id))
      .toMatchObject({ status: "DECLINED", reviewedBy: f.owner.id, reviewedAt: decidedAt, eventSponsorId: null });
    expect(await f.db.sponsor.count()).toBe(0);
    expect(await f.db.eventSponsor.count()).toBe(0);
    expect(await f.db.partnerOnboardingInvite.count()).toBe(0);

    // Repeats by the same reviewer, another manager and a site administrator change nothing at all.
    for (const actor of [f.owner, f.admin, f.siteAdmin]) {
      expect(await as(actor, () => declineApplication({ eventId: f.a.id, applicationId: application.id })))
        .toEqual({ ok: false, reason: "already_decided", status: "DECLINED" });
    }
    expect(await snapshot(f.db)).toEqual(decided);
  }, 120_000);

  it("refuses unauthorized, cross-event and demo decisions with no effect", async () => {
    const f = await fixture();
    const mine = await f.apply(f.a.id, "River Guild");
    const foreign = await f.apply(f.b.id, "Other Event Group");
    const demo = await f.apply(f.demo.id, "Demo Group");
    const approved = await f.apply(f.a.id, "Already Approved");
    await f.db.communityPartnerApplication.update({
      where: { id: approved.id }, data: { status: "APPROVED", reviewedBy: "earlier", reviewedAt: new Date() },
    });
    const before = await snapshot(f.db);
    const decline = (actor: Actor | null, eventId: string, applicationId: string) =>
      as(actor, () => declineApplication({ eventId, applicationId }));

    for (const actor of [f.reviewer, f.removed, f.outsider, person("stranger"), null]) {
      expect(await decline(actor, f.a.id, mine.id)).toEqual({ ok: false, reason: "forbidden" });
    }
    // The outsider manages event B. Pairing B's authority with A's application fails, and the reverse.
    expect(await decline(f.outsider, f.b.id, mine.id)).toEqual({ ok: false, reason: "not_found" });
    expect(await decline(f.owner, f.a.id, foreign.id)).toEqual({ ok: false, reason: "not_found" });
    expect(await decline(f.owner, f.b.id, foreign.id)).toEqual({ ok: false, reason: "forbidden" });
    expect(await decline(f.siteAdmin, f.a.id, foreign.id)).toEqual({ ok: false, reason: "not_found" });
    expect(await decline(f.owner, f.a.id, "missing")).toEqual({ ok: false, reason: "not_found" });
    expect(await decline(f.owner, f.a.id, "")).toEqual({ ok: false, reason: "not_found" });
    // Demo events refuse the write even for their own manager and for a site administrator.
    expect(await decline(f.owner, f.demo.id, demo.id)).toEqual({ ok: false, reason: "demo" });
    expect(await decline(f.siteAdmin, f.demo.id, demo.id)).toEqual({ ok: false, reason: "demo" });
    // An approved application is never turned into a decline.
    expect(await decline(f.owner, f.a.id, approved.id)).toEqual({ ok: false, reason: "already_decided", status: "APPROVED" });

    expect(await snapshot(f.db)).toEqual(before);
  }, 120_000);

  it("reaches every application in a status through pages, oldest included", async () => {
    const f = await fixture();
    // More than 200 in one status, the size of the cap this paging replaced.
    const total = APPLICATION_PAGE_SIZE * 4 + 7;
    const pages = 5;
    expect(total).toBeGreaterThan(200);
    const start = Date.parse("2026-01-01T00:00:00Z");
    await f.db.communityPartnerApplication.createMany({ data: Array.from({ length: total }, (_, i) => ({
      eventId: f.a.id, retryKey: randomUUID(), groupName: `Group ${i}`, createdAt: new Date(start + i * 1000),
    })) });
    const declined = await f.apply(f.a.id, "Already Declined");
    await f.db.communityPartnerApplication.update({
      where: { id: declined.id }, data: { status: "DECLINED", reviewedBy: "earlier", reviewedAt: new Date() },
    });
    const pageOf = async (page: number | undefined, status: "PENDING" | "ALL" = "PENDING") => {
      const listed = await as(f.owner, () => listApplicationsForReview({ eventId: f.a.id, status, page }));
      if (!listed.ok) throw new Error("expected access");
      return listed;
    };

    const seen: string[] = [];
    for (let page = 1; page <= pages; page++) {
      const listed = await pageOf(page);
      expect(listed).toMatchObject({ page, pageCount: pages, counts: { PENDING: total, DECLINED: 1 } });
      expect(listed.applications).toHaveLength(page < pages ? APPLICATION_PAGE_SIZE : 7);
      seen.push(...listed.applications.map(a => a.groupName));
    }
    expect(new Set(seen).size).toBe(total);
    expect(seen[0]).toBe(`Group ${total - 1}`);
    expect(seen.at(-1)).toBe("Group 0");
    // The oldest pending application can be opened and declined without touching newer ones.
    const oldest = (await pageOf(pages)).applications.at(-1)!;
    expect(await as(f.owner, () => declineApplication({ eventId: f.a.id, applicationId: oldest.id })))
      .toMatchObject({ ok: true });
    expect((await pageOf(1)).counts).toMatchObject({ PENDING: total - 1, DECLINED: 2 });

    expect((await pageOf(undefined)).page).toBe(1);
    for (const page of [0, -3, 1.5, Number.NaN]) expect((await pageOf(page)).page).toBe(1);
    expect(await pageOf(99)).toMatchObject({ page: pages, pageCount: pages });
    expect(await pageOf(1, "ALL")).toMatchObject({ pageCount: pages });
    expect(await as(f.outsider, () => listApplicationsForReview({ eventId: f.a.id, page: 2 })))
      .toEqual({ ok: false, reason: "forbidden" });
  }, 120_000);

  it("refuses a decline whose manager is removed while the request is in flight", async () => {
    const f = await fixture();
    const locker = getDb().newClient();
    try {
      const original = await f.db.eventMember.findFirstOrThrow({ where: { eventId: f.a.id, userId: f.admin.id } });
      const successor = person("successor");
      const changes = [
        { status: "REMOVED" },
        { role: "REVIEWER" as const },
        // The same active admin row is handed to another person: role and status never change.
        { userId: successor.id, email: successor.email! },
        // Unlinked and re-addressed, as an address-matched membership would be.
        { userId: null, email: successor.email! },
      ];
      for (const change of changes) {
        const application = await f.apply(f.a.id, "Contested Group");
        const membership = original;
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        let started!: () => void;
        const removalStarted = new Promise<void>(resolve => { started = resolve; });
        // The removal is written but not yet committed when the decline passes its access check.
        const removal = locker.$transaction(async tx => {
          await tx.eventMember.update({ where: { id: membership.id }, data: change });
          started();
          await held;
        }, { timeout: 60_000 });
        await removalStarted;
        const decline = as(f.admin, () => declineApplication({ eventId: f.a.id, applicationId: application.id }));
        await expect.poll(async () => Number((await f.db.$queryRaw<{ n: bigint }[]>`
          SELECT count(*) AS n FROM pg_stat_activity
          WHERE wait_event_type = 'Lock' AND query ILIKE '%EventMember%FOR SHARE%'`)[0]!.n),
          { timeout: 30_000, interval: 50 }).toBe(1);
        release();
        await removal;

        expect(await decline).toEqual({ ok: false, reason: "forbidden" });
        expect(await f.db.communityPartnerApplication.findUniqueOrThrow({ where: { id: application.id } }))
          .toMatchObject({ status: "PENDING", reviewedBy: null, reviewedAt: null });
        // Another manager still can, and the removed one stays refused.
        expect(await as(f.admin, () => declineApplication({ eventId: f.a.id, applicationId: application.id })))
          .toEqual({ ok: false, reason: "forbidden" });
        if ("email" in change) {
          // The row's new holder is a manager and can decide; the old account cannot.
          expect(await as(successor, () => getApplicationForReview({ eventId: f.a.id, applicationId: application.id })))
            .toMatchObject({ ok: true });
        }
        await f.db.eventMember.update({ where: { id: membership.id }, data: {
          status: "ACTIVE", role: "ADMIN", userId: original.userId, email: original.email,
        } });
        expect(await as(f.admin, () => declineApplication({ eventId: f.a.id, applicationId: application.id })))
          .toMatchObject({ ok: true });
      }
    } finally {
      await locker.$disconnect();
    }
  }, 180_000);

  it("refuses a read whose manager is removed while the request is in flight", async () => {
    const f = await fixture();
    const locker = getDb().newClient();
    try {
      const membership = await f.db.eventMember.findFirstOrThrow({ where: { eventId: f.a.id, userId: f.admin.id } });
      const application = await f.apply(f.a.id, "Private Group");
      const successor = person("successor");
      const changes = [
        { status: "REMOVED" },
        { role: "REVIEWER" as const },
        { userId: successor.id, email: successor.email! },
      ];
      const reads: Array<() => Promise<{ ok: boolean }>> = [
        () => listApplicationsForReview({ eventId: f.a.id }),
        () => getApplicationForReview({ eventId: f.a.id, applicationId: application.id }),
      ];
      for (const change of changes) {
        for (const read of reads) {
          let release!: () => void;
          const held = new Promise<void>(resolve => { release = resolve; });
          let started!: () => void;
          const removalStarted = new Promise<void>(resolve => { started = resolve; });
          // The removal is written but not yet committed when the read passes its access check.
          const removal = locker.$transaction(async tx => {
            await tx.eventMember.update({ where: { id: membership.id }, data: change });
            started();
            await held;
          }, { timeout: 60_000 });
          await removalStarted;
          const pending = as(f.admin, read);
          await expect.poll(async () => Number((await f.db.$queryRaw<{ n: bigint }[]>`
            SELECT count(*) AS n FROM pg_stat_activity
            WHERE wait_event_type = 'Lock' AND query ILIKE '%EventMember%FOR SHARE%'`)[0]!.n),
            { timeout: 30_000, interval: 50 }).toBe(1);
          release();
          await removal;

          // Exactly the refusal: no applicant name, address or count leaves with it.
          expect(await pending).toEqual({ ok: false, reason: "forbidden" });
          await f.db.eventMember.update({ where: { id: membership.id }, data: {
            status: "ACTIVE", role: "ADMIN", userId: membership.userId, email: membership.email,
          } });
          expect(await as(f.admin, read)).toMatchObject({ ok: true });
        }
      }
    } finally {
      await locker.$disconnect();
    }
  }, 180_000);

  it("makes a removal wait behind a decline that already holds the grant", async () => {
    const f = await fixture();
    const application = await f.apply(f.a.id, "Held Group");
    const membership = await f.db.eventMember.findFirstOrThrow({ where: { eventId: f.a.id, userId: f.admin.id } });
    const locker = getDb().newClient();
    try {
      let release!: () => void;
      const held = new Promise<void>(resolve => { release = resolve; });
      let locked!: () => void;
      const lockTaken = new Promise<void>(resolve => { locked = resolve; });
      // Hold the application row so the decline stops after it has locked the grant.
      const lock = locker.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "CommunityPartnerApplication" WHERE id = ${application.id} FOR UPDATE`;
        locked();
        await held;
      }, { timeout: 60_000 });
      await lockTaken;
      const decline = as(f.admin, () => declineApplication({ eventId: f.a.id, applicationId: application.id }));
      const waiting = (pattern: string) => f.db.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query ILIKE ${pattern}`
        .then(rows => Number(rows[0]!.n));
      await expect.poll(() => waiting('%UPDATE%CommunityPartnerApplication%'), { timeout: 30_000, interval: 50 }).toBe(1);
      // Prisma queries are lazy, so start the removal explicitly.
      const removal = f.db.eventMember.update({ where: { id: membership.id }, data: { status: "REMOVED" } })
        .then(member => member);
      await expect.poll(() => waiting('%UPDATE%EventMember%'), { timeout: 30_000, interval: 50 }).toBe(1);
      release();
      await lock;

      expect(await decline).toMatchObject({ ok: true, application: { status: "DECLINED", reviewedBy: f.admin.id } });
      expect(await removal).toMatchObject({ status: "REMOVED" });
    } finally {
      await locker.$disconnect();
    }
  }, 180_000);

  it("opens the page for an address-matched manager without linking the account", async () => {
    const f = await fixture();
    const before = await snapshot(f.db);
    expect(await as(f.emailOnly, () =>
      requireEventScopedPageAccess(f.a.slug, f.a.id, "event:manage", "event:manage", { linkIdentity: false })))
      .toEqual({ mode: "member", readOnly: false });
    expect(await as(f.emailOnly, () =>
      requireEventWorkspaceAccess(f.a.slug, `/organizer/events/${f.a.slug}/community-applications`)))
      .toMatchObject({ mode: "member", readOnly: false });
    expect(await snapshot(f.db)).toEqual(before);
    expect(before.members.find(m => m.email === f.emailOnly.email)?.userId).toBeNull();
  }, 120_000);

  it("lets exactly one of two racing reviewers decide and leaves the loser without effect", async () => {
    const f = await fixture();
    const locker = getDb().newClient();
    try {
      for (let round = 0; round < 5; round++) {
        const application = await f.apply(f.a.id, `Raced Group ${round}`);
        const before = await snapshot(f.db);
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        let locked!: () => void;
        const lockTaken = new Promise<void>(resolve => { locked = resolve; });
        // Hold the row so both decline statements are in flight together before either can commit.
        const lock = locker.$transaction(async tx => {
          await tx.$queryRaw`SELECT id FROM "CommunityPartnerApplication" WHERE id = ${application.id} FOR UPDATE`;
          locked();
          await held;
        }, { timeout: 60_000 });
        await lockTaken;
        const racers = [f.owner, f.admin].map(actor =>
          as(actor, () => declineApplication({ eventId: f.a.id, applicationId: application.id })));
        await expect.poll(async () => Number((await f.db.$queryRaw<{ n: bigint }[]>`
          SELECT count(*) AS n FROM pg_stat_activity
          WHERE wait_event_type = 'Lock' AND query ILIKE '%CommunityPartnerApplication%'`)[0]!.n),
          { timeout: 30_000, interval: 50 }).toBe(2);
        release();
        await lock;
        const results = await Promise.all(racers);

        const winners = results.filter(r => r.ok);
        expect(winners).toHaveLength(1);
        const winner = [f.owner, f.admin][results.findIndex(r => r.ok)]!;
        expect(results.find(r => !r.ok)).toEqual({ ok: false, reason: "already_decided", status: "DECLINED" });
        const after = await snapshot(f.db);
        expect(after.counts).toEqual(before.counts);
        expect(after.organizers).toEqual(before.organizers);
        expect(after.members).toEqual(before.members);
        const row = after.applications.find(a => a.id === application.id)!;
        expect(row).toMatchObject({ status: "DECLINED", reviewedBy: winner.id, eventSponsorId: null });
        expect(winners[0]).toMatchObject({ application: { reviewedBy: winner.id, reviewedAt: row.reviewedAt } });
        expect(after.applications.filter(a => a.id !== application.id))
          .toEqual(before.applications.filter(a => a.id !== application.id));
      }
    } finally {
      await locker.$disconnect();
    }
  }, 180_000);
});
