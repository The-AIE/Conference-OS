/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type * as ResendModule from "@/lib/resend";
import type * as LoggerModule from "@/lib/logger";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { authorize } from "@/lib/authz";
const m = vi.hoisted(() => ({ find: vi.fn(), update: vi.fn(), getUser: vi.fn(), updateUser: vi.fn(), updateUserMetadata: vi.fn(), send: vi.fn(), error: vi.fn(), activity: vi.fn(), invite: vi.fn(), invites: vi.fn(), transaction: vi.fn(), sponsor: vi.fn(), bind: vi.fn(), redeem: vi.fn(), eventSponsor: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { $transaction: m.transaction, auditLog: { findMany: async () => [] }, partnerOnboardingInvite: { findUnique: m.invite, findMany: m.invites, update: m.redeem }, sponsor: { findFirst: m.find, update: m.update, findUnique: m.sponsor, updateMany: m.bind }, eventSponsor: { findUnique: m.eventSponsor } } }));
vi.mock("@clerk/backend", () => ({ createClerkClient: () => ({ users: { getUser: m.getUser, updateUser: m.updateUser, updateUserMetadata: m.updateUserMetadata } }) }));
vi.mock("@/lib/resend", async (original) => ({ ...await original<typeof ResendModule>(), sendEmail: m.send }));
vi.mock("@/lib/logger", async (original) => ({ ...await original<typeof LoggerModule>(), createLogger: () => ({ error: m.error }) }));
vi.mock("@/lib/activity-write-server", () => ({ recordActivity: m.activity }));
import { sponsorForUser } from "@/lib/services/sponsorship";
import { createClerkInvitations } from "@/lib/identity/clerk-invitations";
import { authorizePartnerLogoUpload, createPrismaPartnerOnboardingPorts, issuePartnerOnboardingInviteWith, redeemPartnerOnboardingInviteWith, requireBoundInvite } from "@/lib/partner-onboarding-server";
beforeEach(() => vi.clearAllMocks());
it("contact email alone cannot acquire sponsor portal or disclosure authority", async () => {
  m.find.mockResolvedValueOnce(null).mockResolvedValue({ id: "sponsor", clerkUserId: null, contacts: [{ email: "added@example.com" }] });
  expect(await sponsorForUser("added-user", "added@example.com")).toBeNull();
  expect(m.update).not.toHaveBeenCalled();
});
it("a removed contact loses portal authority despite a persisted account binding", async () => {
  m.find.mockResolvedValue({ id: "sponsor", clerkUserId: "old-user", contactEmail: "new@example.com", contacts: [] });
  expect(await sponsorForUser("old-user", "old@example.com")).toBeNull();
  expect(await sponsorForUser("old-user", " NEW@example.com ")).toMatchObject({ id: "sponsor" });
});
it("hostile extra metadata cannot elevate role or redirect binding", async () => {
  m.getUser.mockResolvedValue({ publicMetadata: { role: "sponsor" } });
  const adapter = createClerkInvitations({ NODE_ENV: "test", CLERK_SECRET_KEY: "local-test-only" });
  const untyped = adapter.ensureSponsorRole as unknown as (u: string, b: object, e: object) => Promise<void>;
  await untyped("actor", { inviteId: "invite", sponsorId: "sponsor" }, {
    role: "admin", mcpAdmin: true, partnerOnboardingInviteId: "other", partnerOnboardingSponsorId: "other",
  });
  // A sponsor is preserved: the merge patch carries only the binding IDs, no role and no extras.
  expect(m.updateUser).not.toHaveBeenCalled();
  expect(m.updateUserMetadata).toHaveBeenCalledTimes(1);
  expect(m.updateUserMetadata).toHaveBeenCalledWith("actor", { publicMetadata: {
    partnerOnboardingInviteId: "invite", partnerOnboardingSponsorId: "sponsor",
  } });
});
it("delivery retries deduplicate per invite and reissues send separately", async () => {
  const delivered = new Set<string>();
  m.send.mockImplementation(async (input) => { delivered.add(input.idempotencyKey); return { success: true }; });
  const ports = createPrismaPartnerOnboardingPorts();
  for (const inviteId of ["first", "first", "reissue"]) {
    await ports.sendExistingUserEmail({ inviteId, to: "ada@example.com", companyName: "Partner", eventName: null, signInUrl: "https://example.invalid/redeem" });
  }
  expect([...delivered]).toEqual(["partner-onboarding:first", "partner-onboarding:reissue"]);
});
it("issuance errors and durable activity omit identifiers and provider errors", async () => {
  const ports = createPrismaPartnerOnboardingPorts({
    isEnabled: () => true, now: () => new Date(), checkIssueRateLimit: async () => true,
    findSponsor: async () => ({ id: "sponsor", companyName: "Partner", contactEmail: "ada@example.com", clerkUserId: null, contacts: [] }),
    findEventSponsor: async () => ({ id: "event-sponsor", sponsorId: "sponsor", eventId: "event", eventName: "Event", eventSlug: "event" }),
    listRecentInvites: async () => [], revokePendingInvites: async () => [],
    createInvite: async (data) => ({ ...data, id: "invite" } as never), markStatus: async () => {},
    clerk: { findUserByEmail: async () => ({ id: "actor", email: "ada@example.com" }), createSignInToken: async () => { throw new Error("ada@example.com provider credential"); } } as never,
  });
  expect(await issuePartnerOnboardingInviteWith(ports, { sponsorId: "sponsor", eventSponsorId: "event-sponsor", email: "ada@example.com", issuedByUserId: "organizer" })).toMatchObject({ ok: false });
  expect(m.error.mock.calls).toEqual([["Partner onboarding Clerk issuance failed"]]);
  await ports.recordIssued({ eventId: "event", inviteId: "invite", sponsorId: "sponsor", email: "ada@example.com" });
  await ports.recordRedeemed({ eventId: "event", inviteId: "invite", sponsorId: "sponsor", email: "ada@example.com" });
  expect(JSON.stringify(m.activity.mock.calls)).not.toContain("ada@example.com");
  expect(m.activity.mock.calls.map(([input]) => input.summary)).toEqual(["Onboarding invite sent", "Onboarding invite redeemed"]);
});

// #860: role and invite state are independent inputs. The grant follows the invite state only; no
// site role opens or closes it (the earlier fixture asserted refusal for speaker/reviewer/etc.).
const LOGO_ROLES = ["sponsor", "attendee", "speaker", "reviewer", "promoter", "checkin", "admin"] as const;
const LOGO_STATES = ["valid", "wrong-account", "wrong-email", "PENDING", "EXPIRED", "REVOKED", "expired-at", "completed-at", "complete", "removed", "wrong-company", "wrong-event", "no-event-sponsor"] as const;
describe.each(LOGO_ROLES)("logo upload grant for a %s account", (role) => {
  it.each(LOGO_STATES)("%s", async (state) => {
    m.invites.mockResolvedValue([{ id: "invite" }]);
    m.invite.mockResolvedValue({
      id: "invite", status: ["PENDING", "EXPIRED", "REVOKED"].includes(state) ? state : "REDEEMED",
      clerkUserId: state === "wrong-account" ? "other" : "actor", email: "ada@example.com",
      expiresAt: state === "expired-at" ? new Date(0) : new Date("2099-01-01"),
      wizardStep: state === "complete" ? "complete" : "logo", completedAt: state === "completed-at" ? new Date(0) : null,
      revokedAt: state === "REVOKED" ? new Date(0) : null, sponsorId: "sponsor", eventSponsorId: "es",
      sponsor: { id: "sponsor", clerkUserId: "actor", contactEmail: state === "removed" ? "new@example.com" : "ada@example.com", contacts: [] },
      eventSponsor: state === "no-event-sponsor" ? null : { id: "es", sponsorId: state === "wrong-company" ? "other" : "sponsor", eventId: state === "wrong-event" ? "other" : "event" },
    });
    const email = state === "wrong-email" ? "mallory@example.com" : "ada@example.com";
    const actor = { id: "actor", email, role };
    const granted = state === "valid";
    expect(await authorizePartnerLogoUpload("event", actor.id, actor.email)).toEqual(granted ? { id: "invite", sponsorId: "sponsor" } : null);
    // A logo request for another event fails, but the wizard for the invite's own event stays open.
    expect((await requireBoundInvite("invite", actor)).ok).toBe(granted || state === "wrong-event");
    // The grant is this partner's onboarding only; it never confers organizer or admin authority.
    expect(authorize(role, "organizer:view")).toBe(role === "admin");
  });
});

it("a skipped or failed delivery is not reported as a sent invitation", async () => {
  m.send.mockResolvedValue({ success: false });
  await expect(createPrismaPartnerOnboardingPorts().sendExistingUserEmail({ inviteId: "invite", to: "ada@example.com", companyName: "Partner", eventName: null, signInUrl: "https://example.invalid/redeem" })).rejects.toThrow("Onboarding email unavailable");
});

it.each(["valid", "same-account", "different-account", "removed", "revoked", "expired", "completed", "write-failure"])("redemption revalidates and commits atomically after provider work: %s", async (state) => {
  const succeeds = ["valid", "same-account", "different-account"].includes(state);
  const initialAccount = state === "same-account" ? "actor" : state === "different-account" ? "account-a" : null;
  let committed = {
    sponsor: { id: "sponsor", companyName: "Partner", contactEmail: "ada@example.com", contacts: [{ email: "ada@example.com" }], clerkUserId: initialAccount as string | null },
    rep: null as Record<string, unknown> | null,
    receipt: null as Record<string, unknown> | null,
    invite: { id: "invite", createdAt: new Date(), sponsorId: "sponsor", eventSponsorId: "es", email: "ada@example.com", status: "PENDING", clerkUserId: null as string | null, expiresAt: new Date("2099-01-01"), revokedAt: null, completedAt: null, wizardStep: "profile" },
    eventSponsor: { id: "es", sponsorId: "sponsor", eventId: "event" },
  };
  m.eventSponsor.mockImplementation(async () => { expect(inTransaction).toBe(false); return { ...committed.eventSponsor, event: { name: "Event", slug: "event" } }; });
  const initial = structuredClone(committed);
  let inTransaction = false;
  let membershipAttempted = false;
  m.invite.mockImplementation(async () => { expect(inTransaction).toBe(false); return structuredClone(committed.invite); });
  m.sponsor.mockImplementation(async () => { expect(inTransaction).toBe(false); return structuredClone(committed.sponsor); });
  m.bind.mockImplementation(async ({ data }) => { Object.assign(committed.sponsor, data); return { count: 1 }; });
  m.redeem.mockImplementation(async ({ data }) => { if (state === "write-failure") throw new Error("write failed"); Object.assign(committed.invite, data); });
  m.transaction.mockImplementation(async (run, options) => {
    expect(options).toEqual({ isolationLevel: "Serializable" });
    const staged = structuredClone(committed);
    inTransaction = true;
    try {
      const result = await run({
        partnerOnboardingInvite: {
          findUnique: async () => ({ ...staged.invite, sponsor: staged.sponsor, eventSponsor: staged.eventSponsor }),
          updateMany: async ({ data }: { data: object }) => {
            Object.assign(staged.invite, data);
            return { count: 1 };
          },
        },
        auditLog: {
          findMany: async () => staged.receipt ? [staged.receipt] : [],
          create: async ({ data }: { data: Record<string, unknown> }) => { staged.receipt = data; },
        },
        eventSponsorRep: {
          findUnique: async () => staged.rep,
          createManyAndReturn: async ({ data }: { data: object[] }) => {
            expect(staged.invite.status).toBe("REDEEMED");
            membershipAttempted = true;
            if (state === "write-failure") throw new Error("write failed");
            staged.rep = { id: "rep", ...data[0] };
            return [staged.rep];
          },
        },
      });
      committed = staged;
      return result;
    } finally { inTransaction = false; }
  });
  const ports = createPrismaPartnerOnboardingPorts({ clerk: { ensureSponsorRole: async () => {
    expect(inTransaction).toBe(false);
    await Promise.resolve(); // Contact removal commits while the provider call is pending.
    if (state === "removed") committed.sponsor.contacts = [{ email: "replacement@example.com" }];
    if (state === "revoked") committed.invite.status = "REVOKED";
    if (state === "expired") committed.invite.expiresAt = new Date(0);
    if (state === "completed") committed.invite.wizardStep = "complete";
  } } as never });
  const redeem = () => redeemPartnerOnboardingInviteWith(ports, { inviteId: "invite", sessionUserId: "actor", sessionEmail: "ada@example.com", ticketPresented: false, role: "sponsor" });
  const result = await redeem().catch((error) => { expect(state).toBe("write-failure"); expect(error.message).toBe("write failed"); return { ok: false }; });
  expect(result.ok).toBe(succeeds);
  expect(committed.sponsor.clerkUserId).toBe(initialAccount);
  expect(committed.rep).toEqual(succeeds ? { id: "rep", eventSponsorId: "es", clerkUserId: "actor", isSponsorAdmin: true, addedByUserId: null } : null);
  expect(committed.invite.clerkUserId).toBe(succeeds ? "actor" : null);
  expect(committed.invite.status).toBe(succeeds ? "REDEEMED" : state === "revoked" ? "REVOKED" : "PENDING");
  expect(m.transaction).toHaveBeenCalledTimes(1);
  expect(membershipAttempted).toBe(succeeds || state === "write-failure");
  expect(m.bind).not.toHaveBeenCalled();
  expect(m.redeem).not.toHaveBeenCalled();
  m.find.mockImplementation(async ({ where }) => committed.sponsor.clerkUserId === where.clerkUserId ? committed.sponsor : null);
  expect(Boolean(await sponsorForUser("actor", "ada@example.com"))).toBe(state === "same-account");
  if (state === "write-failure") expect(committed).toEqual(initial);
  if (state === "different-account") {
    expect(await sponsorForUser("actor", "ada@example.com")).toBeNull();
    expect(await sponsorForUser("account-a", "ada@example.com")).toMatchObject({ clerkUserId: "account-a" });
  }
  if (succeeds) {
    const after = structuredClone(committed);
    expect(await redeem()).toMatchObject({ ok: true, resumed: true });
    expect(committed).toEqual(after);
    expect(m.transaction).toHaveBeenCalledTimes(2);
  }
});
