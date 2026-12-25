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
  declineApplication, getApplicationForReview, listApplicationsForReview,
} from "@/lib/community-partner-application-review";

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
