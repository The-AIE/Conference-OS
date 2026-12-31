/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { PrismaClient } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { describeWithPostgres } from "../helpers/postgres-harness";
import { fixture } from "./data-subject-erasure-fixture";
import { eraseDataSubject, exportDataSubject } from "@/lib/data-subject-rights";
import { anonymizeEmail } from "@/lib/data-subject-rights/alias";
import { subjectCoverageContext } from "@/lib/data-subject-rights/coverage";
import { discoverErasure, inspectErasureObservation } from "@/lib/data-subject-rights/erasure-discovery";
import { issueCompClaimToken } from "@/lib/sponsor-comp-tickets";
import { findCompTicketByClaimToken } from "@/lib/services/sponsorship-read";
import { claimCompTicket, markCompTicketSent, revokeCompTicket } from "@/lib/services/sponsor-passes";

const state = vi.hoisted(() => ({ client: undefined as PrismaClient | undefined }));
vi.mock("@/lib/db", () => ({ get prisma() { return state.client; } }));
vi.mock("@/lib/public-ticket-remaining-cache", () => ({ invalidatePublicTicketRemainingCounts: vi.fn() }));

describeWithPostgres("sponsor pass recipient privacy (#878)", getDb => {
  async function withPasses(check: (context: {
    f: ReturnType<typeof fixture>;
    scope: { eventId: string; eventSponsorId: string; ticketTypeId: string };
  }) => Promise<void>) {
    vi.stubEnv("DATA_SUBJECT_ERASURE_KEY", "e".repeat(64));
    state.client = getDb().client;
    const f = fixture(getDb());
    try {
      await f.seed();
      const eventId = f.id("event");
      const tier = await f.db.sponsorTier.create({ data: { eventId, name: "Tier", logoSize: "small", benefits: [], price: 0 } });
      const sponsor = await f.db.sponsor.create({ data: {
        id: f.id("company"), companyName: "Synthetic", contactName: "Organizer", contactEmail: "contact@example.test",
      } });
      const deal = await f.db.eventSponsor.create({ data: { eventId, sponsorId: sponsor.id, tierId: tier.id } });
      await check({ f, scope: { eventId, eventSponsorId: deal.id, ticketTypeId: f.id("ticket") } });
    } finally {
      state.client = undefined;
      await f.db.eventSponsor.deleteMany({ where: { eventId: f.id("event") } });
      await f.cleanup();
      await f.close();
      vi.unstubAllEnvs();
    }
  }

  it.each(["before-write", "during-write"] as const)("rolls back an expiring claim %s", async phase => {
    await withPasses(async ({ f, scope }) => {
      const { token, tokenHash } = issueCompClaimToken();
      const expires = new Date(Date.now() + 60_000);
      const pass = await f.db.sponsorCompTicket.create({ data: {
        ...scope, claimTokenHash: tokenHash, claimTokenExpiresAt: expires, status: "SENT",
      } });
      const inventory = () => f.db.registration.count({ where: { eventId: scope.eventId, ticketTypeId: scope.ticketTypeId } });
      const answers = () => f.db.registrationAnswer.count({ where: { registration: { eventId: scope.eventId } } });
      const before = await Promise.all([inventory(), answers()]);
      let predicate: unknown;
      let insertedAnswers = 0;
      state.client = f.db.$extends({ query: {
        registration: {
          async create({ args, query }) {
            const row = await query(args);
            if (phase === "before-write") vi.setSystemTime(expires);
            return row;
          },
        },
        registrationAnswer: {
          async createMany({ args, query }) {
            const rows = await query(args);
            insertedAnswers = rows.count;
            return rows;
          },
        },
        sponsorCompTicket: {
          async updateMany({ args, query }) {
            predicate = args.where;
            if (phase === "during-write") vi.setSystemTime(expires);
            return query(args);
          },
        },
      } }) as unknown as PrismaClient;
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        await expect(claimCompTicket({
          claimToken: token, eventSlug: f.id("event"), email: f.email("expired"),
          firstName: "Synthetic", lastName: "Guest", answers: { [f.id("question")]: "Synthetic answer" },
        })).rejects.toThrow("This claim link has expired.");
      } finally {
        vi.useRealTimers();
        state.client = getDb().client;
      }
      expect(insertedAnswers).toBe(1);
      expect(predicate).toMatchObject({
        ...scope, id: pass.id, claimTokenHash: tokenHash, claimedByRegistrationId: null,
        status: { in: ["ALLOCATED", "SENT"] }, claimTokenExpiresAt: { equals: expires, gt: expect.anything() },
      });
      expect(await Promise.all([inventory(), answers()])).toEqual(before);
      expect(await f.db.sponsorCompTicket.findUniqueOrThrow({ where: { id: pass.id } })).toEqual(pass);
    });
  }, 60_000);

  it.each(["rotate", "revoke"] as const)("rechecks a concurrent %s after link lookup", async change => {
    await withPasses(async ({ f, scope }) => {
      const { token, tokenHash } = issueCompClaimToken();
      const pass = await f.db.sponsorCompTicket.create({ data: {
        ...scope, claimTokenHash: tokenHash, status: "SENT",
      } });
      const next = issueCompClaimToken();
      const email = f.email("loser");
      let changed = false;
      state.client = f.db.$extends({ query: { sponsorCompTicket: {
        async findFirst({ args, query }) {
          const row = await query(args);
          if (row && !changed) {
            changed = true;
            await f.rival.sponsorCompTicket.update({
              where: { id: pass.id },
              data: change === "rotate" ? { claimTokenHash: next.tokenHash } : { status: "REVOKED" },
            });
          }
          return row;
        },
      } } }) as unknown as PrismaClient;
      const redeem = (claimToken: string) => claimCompTicket({
        claimToken, eventSlug: f.id("event"), email, firstName: "Synthetic", lastName: "Guest",
      });
      try {
        await expect(redeem(token)).rejects.toThrow(change === "rotate" ? /invalid/ : /revoked/);
      } finally {
        state.client = getDb().client;
      }
      expect(changed).toBe(true);
      expect(await f.db.registration.count({ where: { eventId: scope.eventId, email } })).toBe(0);
      expect(await f.db.sponsorCompTicket.findUniqueOrThrow({ where: { id: pass.id } })).toMatchObject({
        status: change === "rotate" ? "SENT" : "REVOKED", claimedByRegistrationId: null, claimedByEmail: null,
        claimTokenHash: change === "rotate" ? next.tokenHash : tokenHash,
      });
      if (change === "rotate") {
        await redeem(next.token);
        expect(await f.db.registration.count({ where: { eventId: scope.eventId, email } })).toBe(1);
      }
    });
  }, 60_000);

  it.each(["sent", "revoke"] as const)("rejects stale %s after a same-status rotation", async operation => {
    await withPasses(async ({ f, scope }) => {
      const { tokenHash } = issueCompClaimToken();
      const pass = await f.db.sponsorCompTicket.create({ data: {
        ...scope, claimTokenHash: tokenHash, status: "ALLOCATED",
      } });
      const next = issueCompClaimToken();
      let switched = false;
      state.client = f.db.$extends({ query: { sponsorCompTicket: {
        async findFirst({ args, query }) {
          const row = await query(args);
          if (row && !switched) {
            await f.rival.sponsorCompTicket.update({
              where: { id: pass.id }, data: { claimTokenHash: next.tokenHash },
            });
            switched = true;
          }
          return row;
        },
      } } }) as unknown as PrismaClient;
      const command = operation === "sent" ? markCompTicketSent : revokeCompTicket;
      try {
        await expect(command(scope.eventId, pass.id).then(() => "changed")).rejects.toThrow(/not found/i);
      } finally {
        state.client = getDb().client;
      }
      expect(switched).toBe(true);
      const current = await f.db.sponsorCompTicket.findUniqueOrThrow({ where: { id: pass.id } });
      expect(current.status).toBe("ALLOCATED");
      expect(current.claimTokenHash === next.tokenHash).toBe(true);
      await command(scope.eventId, pass.id);
      const saved = await f.db.sponsorCompTicket.findUniqueOrThrow({ where: { id: pass.id } });
      expect(saved.status).toBe(operation === "sent" ? "SENT" : "REVOKED");
    });
  }, 60_000);

  it.each(["sent", "revoke"] as const)("keeps a committed claim ahead of %s", async operation => {
    await withPasses(async ({ f, scope }) => {
      const { token, tokenHash } = issueCompClaimToken();
      const pass = await f.db.sponsorCompTicket.create({ data: {
        ...scope, claimTokenHash: tokenHash, status: "ALLOCATED",
      } });
      let registrationId: string | undefined;
      const email = f.email("first-claim");
      state.client = f.db.$extends({ query: { sponsorCompTicket: {
        async updateMany({ args, query }) {
          if (args.data.status === "SENT" || args.data.status === "REVOKED") {
            state.client = f.rival;
            const claim = await claimCompTicket({
              claimToken: token, eventSlug: f.id("event"), email, firstName: "Synthetic", lastName: "First",
            });
            registrationId = claim.registrationId;
          }
          return query(args);
        },
      } } }) as unknown as PrismaClient;
      const command = operation === "sent" ? markCompTicketSent : revokeCompTicket;
      try {
        await expect(command(scope.eventId, pass.id).then(() => "changed")).rejects.toThrow(/not found/i);
      } finally {
        state.client = getDb().client;
      }
      expect(registrationId).toBeTruthy();
      const row = await f.db.sponsorCompTicket.findUniqueOrThrow({ where: { id: pass.id } });
      expect(row.status).toBe("CLAIMED");
      expect(row.claimedByRegistrationId).toBe(registrationId);
      expect(await f.db.registration.count({ where: { eventId: scope.eventId, email } })).toBe(1);
    });
  }, 60_000);

  it.each(["ALLOCATED", "SENT"] as const)("preserves a legacy %s link without inventing an assignee", async status => {
    await withPasses(async ({ f, scope }) => {
      const { token, tokenHash } = issueCompClaimToken();
      const pass = await f.db.sponsorCompTicket.create({ data: { ...scope, claimTokenHash: tokenHash, status } });
      const empty = { assigneeName: null, assigneeEmail: null, lastSentAt: null };
      expect(pass).toMatchObject(empty);
      const email = f.email("redeemed");
      const { registrationId } = await claimCompTicket({
        claimToken: token, eventSlug: f.id("event"), email, firstName: "Synthetic", lastName: "Guest",
      });
      expect(await f.db.sponsorCompTicket.findUniqueOrThrow({ where: { id: pass.id } })).toMatchObject({
        ...empty, claimTokenHash: tokenHash, status: "CLAIMED", claimedByEmail: email, claimedByRegistrationId: registrationId,
      });
    });
  }, 60_000);

  it.each(["recipient", "claimant", "same", "unsent"])("isolates both mailboxes through export and repeated erasure for %s", async role => {
    await withPasses(async ({ f, scope }) => {
      const db = f.wrap(f.db);
      const recipient = f.email("recipient");
      const claimant = role === "same" ? recipient : f.email("claimant");
      const unsent = role === "unsent";
      const subject = role === "claimant" ? claimant : recipient;
      const assignment = {
        assigneeEmail: recipient.toUpperCase(), assigneeName: "Intended Guest", lastSentAt: unsent ? null : new Date("2026-01-01T12:30:00Z"),
      };
      const { token, tokenHash } = issueCompClaimToken();
      const pass = await f.db.sponsorCompTicket.create({ data: {
        ...scope, ...assignment, claimTokenHash: tokenHash, claimedByEmail: unsent ? null : claimant,
        claimedByRegistrationId: unsent ? null : f.id("private"), status: unsent ? "ALLOCATED" : "CLAIMED",
      } });
      const detail = await findCompTicketByClaimToken(token);
      expect(Object.keys(detail!).sort()).toEqual(["claimTokenExpiresAt", "event", "eventSponsor", "status", "ticketTypeId"]);
      const rows = (await exportDataSubject(db, f.input(subject))).bundle.models.SponsorCompTicket;
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        assigneeName: role === "claimant" ? "[redacted]" : assignment.assigneeName,
        assigneeEmail: role === "claimant" ? "[redacted]" : recipient,
        lastSentAt: role === "claimant" ? null : (assignment.lastSentAt?.toISOString() ?? null),
        claimedByEmail: unsent ? null : role === "recipient" ? "[redacted]" : claimant,
      });
      for (const field of ["claimedByRegistrationId", "claimTokenHash", "claimTokenExpiresAt"]) {
        expect(rows[0]).not.toHaveProperty(field);
      }
      expect((await eraseDataSubject(db, f.input(subject))).status).toBe("COMPLETED");
      const read = () => f.db.sponsorCompTicket.findUniqueOrThrow({ where: { id: pass.id } });
      const erased = await read();
      expect(erased).toEqual({
        ...pass, updatedAt: expect.any(Date),
        ...(role === "claimant" ? assignment : { assigneeName: null, assigneeEmail: null, lastSentAt: null }),
        claimedByEmail: unsent ? null : role === "recipient" ? claimant : anonymizeEmail(claimant),
      });
      expect((await eraseDataSubject(db, f.input(subject))).alreadyErased).toBe(true);
      expect(await read()).toEqual(erased);
    });
  }, 60_000);

  it("hides assignment presence and delivery from a different claimant (#882)", async () => {
    await withPasses(async ({ f, scope }) => {
      const claimant = f.email("claimant");
      const recipient = f.email("recipient");
      const sent = new Date("2026-01-01T12:30:00Z");
      for (const assignment of [
        { assigneeEmail: null, assigneeName: null, lastSentAt: null },
        { assigneeEmail: recipient, assigneeName: null, lastSentAt: null },
        { assigneeEmail: recipient, assigneeName: "Guest", lastSentAt: null },
        { assigneeEmail: recipient, assigneeName: "Guest", lastSentAt: sent },
      ]) {
        await f.db.sponsorCompTicket.create({ data: {
          ...scope, ...assignment, claimTokenHash: issueCompClaimToken().tokenHash,
          status: "CLAIMED", claimedByEmail: claimant,
        } });
      }
      const rows = (await exportDataSubject(f.wrap(f.db), f.input(claimant))).bundle.models.SponsorCompTicket;
      expect(rows).toHaveLength(4);
      for (const row of rows) {
        expect(row).toMatchObject({
          assigneeName: "[redacted]", assigneeEmail: "[redacted]", lastSentAt: null, claimedByEmail: claimant,
        });
      }
    });
  }, 60_000);

  it("rechecks ownership after discovery when an unused seat is reassigned", async () => {
    await withPasses(async ({ f, scope }) => {
      const subjectEmail = f.email("first");
      const pass = await f.db.sponsorCompTicket.create({ data: {
        ...scope, assigneeEmail: subjectEmail, assigneeName: "First", claimTokenHash: issueCompClaimToken().tokenHash,
      } });
      const observed = await discoverErasure(f.db, subjectCoverageContext({ subjectEmail }));
      expect(observed.ids.SponsorCompTicket).toEqual([pass.id]);
      const replacement = await f.db.sponsorCompTicket.update({
        where: { id: pass.id },
        data: { assigneeEmail: f.email("next"), assigneeName: "Next", claimTokenHash: issueCompClaimToken().tokenHash },
      });
      await expect(inspectErasureObservation(f.db, observed)).rejects.toThrow("ownership changed");
      expect(await f.db.sponsorCompTicket.findUnique({ where: { id: pass.id } })).toEqual(replacement);
    });
  }, 60_000);
});
