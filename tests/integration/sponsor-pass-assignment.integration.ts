/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { describeWithPostgres } from "../helpers/postgres-harness";
import { hashCompClaimToken, issueCompClaimToken } from "@/lib/sponsor-comp-tickets";
import { deliverSponsorPass } from "@/lib/services/sponsor-pass-delivery";
import { changeSponsorPass } from "@/lib/services/sponsor-pass-assignment";
import { claimCompTicket, markCompTicketSent, revokeCompTicket } from "@/lib/services/sponsor-passes";

// Exercise the real assignment, message builder and send wrapper. The capture
// replaces the provider itself. Only synthetic addresses and local DB rows.
const inbox = vi.hoisted(() => ({ send: vi.fn(), wait: vi.fn() }));
vi.mock("resend", () => ({ Resend: class { emails = { send: inbox.send }; } }));
vi.mock("@/lib/resend-rate-limit", () => ({ waitForResendSendSlot: inbox.wait }));

const state = vi.hoisted(() => ({ db: undefined as PrismaClient | undefined }));
vi.mock("@/lib/db", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/public-ticket-remaining-cache", () => ({ invalidatePublicTicketRemainingCounts: vi.fn() }));

describeWithPostgres("sponsor pass assignment (#882)", getDb => {
  const first = { email: "first@example.test", name: "First" };
  const next = { email: "next@example.test", name: null };
  async function fixture() {
    const db = getDb().client;
    state.db = db;
    const actor = { id: randomUUID(), email: "member@example.test", role: "speaker",
      verifiedEmails: ["member@example.test"], firstName: null, lastName: null, imageUrl: null };
    const { id: eventId, slug } = await db.event.create({ data: {
      name: "Test", slug: randomUUID(), startDate: new Date(), endDate: new Date(),
    } });
    const { id: sponsorId } = await db.sponsor.create({ data: {
      companyName: "Fixture", contactName: "Owner", contactEmail: actor.email,
    } });
    const { id: tierId } = await db.sponsorTier.create({ data: {
      eventId, name: "Synthetic", benefits: [], price: 0, logoSize: "small", ticketsIncluded: 1,
    } });
    const { id: eventSponsorId } = await db.eventSponsor.create({ data: { eventId, sponsorId, tierId } });
    const rep = await db.eventSponsorRep.create({ data: { eventSponsorId, clerkUserId: actor.id, isSponsorAdmin: true } });
    const ticket = await db.ticketType.create({ data: { eventId, name: "Entry", price: 0, quantity: 10 } });
    const old = issueCompClaimToken();
    const { id, updatedAt } = await db.sponsorCompTicket.create({ data: {
      eventId, eventSponsorId, ticketTypeId: ticket.id, claimTokenHash: old.tokenHash,
    } });
    const scope = { eventId, eventSponsorId, id };
    const read = () => db.sponsorCompTicket.findUniqueOrThrow({ where: { id } });
    const current = async () => ({ ...scope, expectedVersion: (await read()).updatedAt.getTime() });
    const start = { ...scope, expectedVersion: updatedAt.getTime(), operation: "assign", ...first };
    const audits = () => db.auditLog.findMany({ where: { entityId: id } });
    const run = (input: unknown, send: (msg: { path: string; email: string; beforeProviderSend: () => Promise<boolean> }) => Promise<boolean>) =>
      changeSponsorPass(actor, input, send);
    const claim = (claimToken: string) => claimCompTicket({ claimToken, eventSlug: slug,
      firstName: "Sample", lastName: "Person", email: "claimant@example.test" });
    return { db, scope, start, old, rep, read, current, run, claim, audits, actor, tierId, ticketId: ticket.id };
  }

  it.each(["blank", "non-string", "withdrawn"] as const)(
    "keeps a %s delivery retryable until the provider returns an id", async mode => {
      const f = await fixture();
      const origin = "https://preview.example.test";
      vi.stubEnv("NEXT_PUBLIC_APP_URL", origin);
      vi.stubEnv("VERCEL_ENV", "preview");
      vi.stubEnv("VERCEL_URL", "preview.example.test");
      vi.stubEnv("RESEND_FROM_EMAIL", "fixture@sender.example.org.testunit");
      vi.stubEnv("RESEND_API_KEY", "synthetic-no-network");
      // Preview must not deliver to the assignee. Redirect keeps the mocked
      // provider in the loop while rewriting the recipient.
      vi.stubEnv("MAIL_CAPTURE_TO", "sink@example-mail.org");
      vi.stubEnv("MAIL_CAPTURE_MODE", "");
      inbox.send.mockReset().mockResolvedValue({ data: { id: "accepted" }, error: null });
      inbox.wait.mockReset();
      const { eventId, eventSponsorId } = f.scope;
      try {
        if (mode === "withdrawn") {
          inbox.wait.mockImplementationOnce(async () => {
            await f.db.sponsorEntitlementPolicy.create({ data: { eventId, ticketsConfigured: true } });
          });
        } else {
          inbox.send.mockResolvedValueOnce({ data: { id: mode === "blank" ? "   " : 42 }, error: null });
        }
        const result = await f.run(f.start, deliverSponsorPass);
        expect(inbox.wait).toHaveBeenCalledTimes(1);
        expect(inbox.send).toHaveBeenCalledTimes(mode === "withdrawn" ? 0 : 1);
        expect(result).toBe("retry");
        const pending = await f.read();
        expect(pending.status).toBe("ALLOCATED");
        expect(pending.lastSentAt).toBeNull();
        expect((await f.audits()).map(row => row.action).sort()).toEqual([
          "sponsor_pass.assign", "sponsor_pass.delivery_failed",
        ]);
        if (mode === "withdrawn") {
          await f.db.sponsorEntitlementPolicy.update({ where: { eventId }, data: { ticketsConfigured: false } });
        }
        expect(await f.run({ ...await f.current(), operation: "resend" }, deliverSponsorPass)).toBe("sent");
        expect(inbox.wait).toHaveBeenCalledTimes(2);
        expect(inbox.send).toHaveBeenCalledTimes(mode === "withdrawn" ? 1 : 2);
        const message = inbox.send.mock.calls.at(-1)![0];
        expect(message.to).toBe("sink@example-mail.org");
        const link = message.text.split("\n").at(-1);
        expect(link.startsWith(origin + "/events/")).toBe(true);
        expect(message.html.includes('href="' + link + '"')).toBe(true);
        const token = link.split("/").at(-1);
        const sent = await f.read();
        expect(sent.status).toBe("SENT");
        expect(sent.lastSentAt).toBeInstanceOf(Date);
        expect(sent.claimTokenHash === hashCompClaimToken(token)).toBe(true);
        expect(sent.claimTokenHash !== pending.claimTokenHash).toBe(true);
        expect(await f.db.sponsorCompTicket.count({ where: { eventId, eventSponsorId } })).toBe(1);
        if (mode !== "withdrawn") {
          const previous = inbox.send.mock.calls[0][0].text.split("/").at(-1);
          await expect(f.claim(previous)).rejects.toThrow(/invalid/i);
        }
        await f.claim(token);
        await expect(f.claim(token)).rejects.toThrow();
        expect(await f.db.registration.count({ where: { eventId } })).toBe(1);
        expect((await f.audits()).filter(row => row.action === "sponsor_pass.sent")).toHaveLength(1);
      } finally {
        vi.unstubAllEnvs();
        inbox.send.mockReset();
        inbox.wait.mockReset();
      }
    }, 60_000,
  );

  it("commits before delivery, retries on the only seat and invalidates each old link", async () => {
    const f = await fixture();
    const paths: string[] = [];
    let observed = await f.read();
    const result = await f.run(f.start, async ({ path }) => {
      observed = await f.read();
      paths.push(path);
      throw new Error(path);
    });
    expect(result).toBe("retry");
    expect(observed).toMatchObject({ assigneeEmail: first.email, status: "ALLOCATED", lastSentAt: null });
    expect(observed.claimTokenHash).toBe(hashCompClaimToken(paths[0].split("/").pop()!));
    expect((await f.read()).claimTokenHash).toBe(observed.claimTokenHash);
    const accepted = vi.fn(async ({ path }: { path: string; email: string }) => { paths.push(path); return true; });
    expect(await f.run({ ...await f.current(), operation: "resend" }, accepted)).toBe("sent");
    expect((await f.read()).lastSentAt).toBeInstanceOf(Date);
    expect(await f.run({ ...await f.current(), operation: "reassign", ...next }, accepted)).toBe("sent");
    expect(accepted.mock.calls.map(([msg]) => msg.email)).toEqual([first.email, next.email]);
    expect(await f.db.sponsorCompTicket.count({ where: { eventSponsorId: f.scope.eventSponsorId } })).toBe(1);
    const tokens = [f.old.token, ...paths.map(path => path.split("/").pop()!)];
    expect(new Set(tokens).size).toBe(4);
    for (const token of tokens.slice(0, 3)) await expect(f.claim(token)).rejects.toThrow(/invalid/i);
    expect(await f.db.registration.count({ where: { eventId: f.scope.eventId } })).toBe(0);
    const records = await f.audits();
    expect(records.map(row => row.action).sort()).toEqual([
      "sponsor_pass.assign", "sponsor_pass.delivery_failed", "sponsor_pass.reassign",
      "sponsor_pass.resend", "sponsor_pass.sent", "sponsor_pass.sent",
    ]);
    for (const value of [...tokens, ...tokens.map(hashCompClaimToken), first.email, next.email]) {
      expect(JSON.stringify(records)).not.toContain(value);
    }
    await f.claim(tokens[3]);
    const fresh = await f.current();
    expect(await f.run({ ...fresh, operation: "revoke" }, accepted)).toBe("conflict");
    expect(await f.run({ ...fresh, operation: "reassign", ...first }, accepted)).toBe("conflict");
    expect(accepted).toHaveBeenCalledTimes(2);
    expect((await f.read()).status).toBe("CLAIMED");
  }, 60_000);

  it.each(["reassign", "revoke", "claim", "remove", "hash"] as const)("rejects a receipt after %s", async change => {
    const f = await fixture();
    let intervening = "";
    const result = await f.run(f.start, async ({ path }) => {
      const current = await f.current();
      if (change === "claim") {
        await f.claim(path.split("/").pop()!);
        intervening = "claimed";
      } else if (change === "remove") {
        await f.db.eventSponsorRep.update({ where: { id: f.rep.id }, data: { removedAt: new Date() } });
        intervening = "removed";
      } else if (change === "hash") {
        // Hold every other field constant to isolate the token predicate.
        await f.db.sponsorCompTicket.update({ where: { id: f.scope.id },
          data: { claimTokenHash: issueCompClaimToken().tokenHash, updatedAt: new Date(current.expectedVersion) } });
        intervening = "rotated";
      } else {
        intervening = await f.run({ ...current, operation: change, ...(change === "reassign" ? next : {}) }, async () => false);
      }
      return true;
    });
    expect(intervening).toBe({ reassign: "retry", revoke: "revoked", claim: "claimed",
      remove: "removed", hash: "rotated" }[change]);
    expect(result).toBe("conflict");
    const row = await f.read();
    expect(row.lastSentAt).toBeNull();
    expect(row.status).toBe(change === "claim" ? "CLAIMED" : change === "revoke" ? "REVOKED" : "ALLOCATED");
    if (change === "reassign") expect(row.assigneeEmail).toBe(next.email);
    expect((await f.audits()).some(record => record.action === "sponsor_pass.sent")).toBe(false);
  }, 60_000);

  it("allows one resend per observed version even with no spare seats", async () => {
    const f = await fixture();
    expect(await f.run(f.start, async () => false)).toBe("retry");
    const input = { ...await f.current(), operation: "resend" };
    const deliver = vi.fn(async () => true);
    const outcomes = await Promise.all([f.run(input, deliver), f.run(input, deliver)]);
    expect(outcomes.sort()).toEqual(["conflict", "sent"]);
    expect(deliver).toHaveBeenCalledTimes(1);
    expect((await f.audits()).filter(record => record.action === "sponsor_pass.resend")).toHaveLength(1);
  }, 60_000);

  it("rejects a sibling seat, a foreign event, a stale version and a removed grant", async () => {
    const f = await fixture();
    const send = vi.fn(async () => true);
    const sponsor = await f.db.sponsor.create({ data: {
      companyName: "Other", contactName: "Other", contactEmail: "other@example.test",
    } });
    const sibling = await f.db.eventSponsor.create({ data: {
      eventId: f.scope.eventId, tierId: f.tierId, sponsorId: sponsor.id,
    } });
    await f.db.eventSponsorRep.create({ data: { eventSponsorId: sibling.id,
      clerkUserId: f.actor.id, isSponsorAdmin: true } });
    for (const override of [{ eventSponsorId: sibling.id }, { eventId: randomUUID() },
      { expectedVersion: f.start.expectedVersion - 1 }]) {
      expect(await f.run({ ...f.start, ...override }, send)).toBe("conflict");
      expect(await f.run({ ...await f.current(), ...override, operation: "revoke" }, send)).toBe("conflict");
    }
    await f.db.eventSponsorRep.update({ where: { id: f.rep.id }, data: { removedAt: new Date() } });
    expect(await f.run(f.start, send)).toBe("conflict");
    expect(await f.run({ ...await f.current(), operation: "revoke" }, send)).toBe("conflict");
    expect(send).not.toHaveBeenCalled();
    expect(await f.audits()).toHaveLength(0);
    expect((await f.read()).claimTokenHash).toBe(f.old.tokenHash);
  }, 60_000);

  it("refuses expiry and a withdrawn type while preserving revocation", async () => {
    const f = await fixture();
    const send = vi.fn(async () => true);
    const where = { id: f.scope.id };
    await f.db.sponsorCompTicket.update({ where, data: { claimTokenExpiresAt: new Date(0) } });
    expect(await f.run({ ...f.start, ...await f.current() }, send)).toBe("conflict");
    await f.db.sponsorCompTicket.update({ where, data: { claimTokenExpiresAt: null } });
    await f.db.sponsorEntitlementPolicy.create({ data: { eventId: f.scope.eventId, ticketsConfigured: true } });
    expect(await f.run({ ...f.start, ...await f.current() }, send)).toBe("conflict");
    expect(await f.run({ ...await f.current(), operation: "revoke" }, send)).toBe("revoked");
    expect(send).not.toHaveBeenCalled();
    expect((await f.audits()).map(row => row.action)).toEqual(["sponsor_pass.revoke"]);
  }, 60_000);

  it.each(["unsent", "sent"] as const)("keeps legacy commands off an assigned %s seat", async state => {
    const f = await fixture();
    expect(await f.run(f.start, async () => state === "sent")).toBe(state === "sent" ? "sent" : "retry");
    const before = await f.read();
    for (const legacy of [markCompTicketSent, revokeCompTicket]) {
      await expect(legacy(f.scope.eventId, f.scope.id)).rejects.toThrow(/not found/i);
      expect(await f.read()).toEqual(before);
    }
    expect(await f.run({ ...await f.current(), operation: "revoke" }, async () => false)).toBe("revoked");
    expect((await f.audits()).filter(row => row.action === "sponsor_pass.revoke")).toHaveLength(1);
  }, 60_000);

  it.each(["current", "removed", "withdrawn", "erased", "rotated", "claimed", "revoked"] as const)(
    "rechecks %s after the provider wait", async change => {
      const f = await fixture();
      let checked = false, requests = 0;
      const result = await f.run(f.start, async ({ beforeProviderSend, path }) => {
        if (change === "removed") {
          await f.db.eventSponsorRep.update({ where: { id: f.rep.id }, data: { removedAt: new Date() } });
        } else if (change === "withdrawn") {
          await f.db.sponsorEntitlementPolicy.create({ data: { eventId: f.scope.eventId, ticketsConfigured: true } });
        } else if (change === "erased") {
          await f.db.sponsorCompTicket.update({ where: { id: f.scope.id },
            data: { assigneeEmail: null, assigneeName: null, lastSentAt: null } });
        } else if (change === "rotated") {
          const newer = await f.run({ ...await f.current(), operation: "resend" }, async () => false);
          if (newer !== "retry") throw new Error("Expected a newer assignment");
        } else if (change === "claimed") {
          await f.claim(path.split("/").pop()!);
        } else if (change === "revoked") {
          const newer = await f.run({ ...await f.current(), operation: "revoke" }, async () => false);
          if (newer !== "revoked") throw new Error("Expected revocation");
        }
        const open = await beforeProviderSend();
        checked = true;
        if (open) requests++;
        return open;
      });
      expect(checked).toBe(true);
      expect(requests).toBe(change === "current" ? 1 : 0);
      expect(result).toBe(change === "current" ? "sent" : change === "withdrawn" ? "retry" : "conflict");
      expect(Boolean((await f.read()).lastSentAt)).toBe(change === "current");
    }, 60_000,
  );

  it.each(["reassign", "revoke"] as const)("loses a paused claim to a concurrent %s", async operation => {
    const f = await fixture();
    let token = "";
    expect(await f.run(f.start, async ({ path }) => {
      token = path.split("/").pop()!;
      return true;
    })).toBe("sent");
    const request = { ...await f.current(), operation, ...(operation === "reassign" ? next : {}) };
    let attempted = false, winner = "";
    const stock = () => f.db.ticketType.findUniqueOrThrow({
      where: { id: f.ticketId }, select: { sold: true },
    });
    const before = await stock();
    state.db = f.db.$extends({ query: { sponsorCompTicket: {
      async findFirst({ args, query }) {
        const row = await query(args);
        if (row && !attempted && args.where?.claimTokenHash === hashCompClaimToken(token)) {
          attempted = true;
          winner = await f.run(request, async () => true);
        }
        return row;
      },
    } } }) as unknown as PrismaClient;
    try {
      await expect(f.claim(token)).rejects.toThrow(operation === "reassign" ? /invalid/i : /revoked/i);
    } finally {
      state.db = f.db;
    }
    expect(winner).toBe(operation === "reassign" ? "sent" : "revoked");
    expect(await f.db.registration.count({ where: { eventId: f.scope.eventId } })).toBe(0);
    expect(await stock()).toEqual(before);
    expect(await f.read()).toMatchObject({ claimedByRegistrationId: null, claimedByEmail: null,
      status: operation === "reassign" ? "SENT" : "REVOKED",
      assigneeEmail: operation === "reassign" ? next.email : first.email });
  }, 60_000);
});
