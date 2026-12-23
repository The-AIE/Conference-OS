/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type * as ResendModule from "@/lib/resend";
import type * as LoggerModule from "@/lib/logger";
import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ find: vi.fn(), update: vi.fn(), getUser: vi.fn(), updateUser: vi.fn(), send: vi.fn(), error: vi.fn(), activity: vi.fn(), invite: vi.fn(), invites: vi.fn(), transaction: vi.fn(), sponsor: vi.fn(), bind: vi.fn(), redeem: vi.fn(), create: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { $transaction: m.transaction, partnerOnboardingInvite: { findUnique: m.invite, findMany: m.invites, update: m.redeem, create: m.create }, sponsor: { findFirst: m.find, update: m.update, findUnique: m.sponsor, updateMany: m.bind }, eventSponsor: { findUnique: async () => ({ id: "es", sponsorId: "sponsor", eventId: "event", notes: null, event: { name: "Event", slug: "event" } }) } } }));
vi.mock("@clerk/backend", () => ({ createClerkClient: () => ({ users: { getUser: m.getUser, updateUser: m.updateUser } }) }));
vi.mock("@/lib/resend", async (original) => ({ ...await original<typeof ResendModule>(), sendEmail: m.send }));
vi.mock("@/lib/logger", async (original) => ({ ...await original<typeof LoggerModule>(), createLogger: () => ({ error: m.error }) }));
vi.mock("@/lib/activity-write-server", () => ({ recordActivity: m.activity }));
import { sponsorForUser } from "@/lib/services/sponsorship";
import { createClerkInvitations } from "@/lib/identity/clerk-invitations";
import { authorizePartnerLogoUpload, createPrismaPartnerOnboardingPorts, issuePartnerOnboardingInviteWith, redeemPartnerOnboardingInviteWith } from "@/lib/partner-onboarding-server";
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
  await adapter.ensureSponsorRole("actor", { inviteId: "invite", sponsorId: "sponsor" }, {
    role: "admin", partnerOnboardingInviteId: "other", partnerOnboardingSponsorId: "other",
  });
  expect(m.updateUser).toHaveBeenCalledWith("actor", { publicMetadata: {
    role: "sponsor", partnerOnboardingInviteId: "invite", partnerOnboardingSponsorId: "sponsor",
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

it.each(["PENDING", "EXPIRED", "REVOKED", "complete", "removed", "wrong-event", "valid", "attendee", "speaker", "reviewer", "promoter", "checkin"])("logo upload enforces the grant: %s", async (state) => {
  m.invites.mockResolvedValue([{ id: "invite" }]);
  m.invite.mockResolvedValue({ id: "invite", status: ["PENDING", "EXPIRED", "REVOKED"].includes(state) ? state : "REDEEMED", clerkUserId: "actor", email: "ada@example.com", expiresAt: new Date("2099-01-01"), wizardStep: state, sponsorId: "sponsor", eventSponsorId: "es",
    sponsor: { id: "sponsor", contactEmail: state === "removed" ? "new@example.com" : "ada@example.com", contacts: [] }, eventSponsor: { id: "es", sponsorId: "sponsor", eventId: state === "wrong-event" ? "other" : "event" } });
  expect(await authorizePartnerLogoUpload("event", "actor", "ada@example.com", ["attendee", "speaker", "reviewer", "promoter", "checkin"].includes(state) ? state : "sponsor")).toEqual(state === "valid" ? { id: "invite", sponsorId: "sponsor" } : null);
});

it("a skipped or failed delivery is not reported as a sent invitation", async () => {
  m.send.mockResolvedValue({ success: false });
  await expect(createPrismaPartnerOnboardingPorts().sendExistingUserEmail({ inviteId: "invite", to: "ada@example.com", companyName: "Partner", eventName: null, signInUrl: "https://example.invalid/redeem" })).rejects.toThrow("Onboarding email unavailable");
});

it.each(["valid", "same-account", "different-account", "removed", "revoked", "expired", "completed", "write-failure"])("redemption revalidates and commits atomically after provider work: %s", async (state) => {
  const succeeds = state === "valid" || state === "same-account";
  const initialAccount = state === "same-account" ? "actor" : state === "different-account" ? "account-a" : null;
  let committed = {
    sponsor: { id: "sponsor", companyName: "Partner", contactEmail: "ada@example.com", contacts: [{ email: "ada@example.com" }], clerkUserId: initialAccount as string | null },
    invite: { id: "invite", sponsorId: "sponsor", eventSponsorId: "es", email: "ada@example.com", status: "PENDING", clerkUserId: null as string | null, expiresAt: new Date("2099-01-01"), revokedAt: null, completedAt: null, wizardStep: "profile" },
  };
  const initial = structuredClone(committed);
  let inTransaction = false;
  let bindingWritten = false;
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
        partnerOnboardingInvite: { findUnique: async () => ({ ...staged.invite, sponsor: staged.sponsor }), update: async ({ data }: { data: object }) => { if (state === "write-failure") throw new Error("write failed"); Object.assign(staged.invite, data); } },
        sponsor: { updateMany: async ({ where, data }: { where: { id: string; clerkUserId?: string | null; OR?: { clerkUserId: string | null }[] }; data: object }) => {
          if (where.id !== staged.sponsor.id || !(where.OR ?? [where]).some((condition) => condition.clerkUserId === staged.sponsor.clerkUserId)) return { count: 0 };
          bindingWritten = true; Object.assign(staged.sponsor, data); return { count: 1 };
        } },
        eventSponsor: { findUnique: async () => ({ id: "es", eventId: "event", sponsorId: "sponsor", notes: null }) },
        affiliateOrganization: { findFirst: async () => null },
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
  const result = await redeem().catch((error) => { expect(["write-failure", "different-account"]).toContain(state); expect(error.message).toBe(state === "write-failure" ? "write failed" : "Sponsor binding unavailable"); return { ok: false }; });
  expect(result.ok).toBe(succeeds);
  expect(committed.sponsor.clerkUserId).toBe(succeeds ? "actor" : initialAccount);
  expect(committed.invite.clerkUserId).toBe(succeeds ? "actor" : null);
  expect(committed.invite.status).toBe(succeeds ? "REDEEMED" : state === "revoked" ? "REVOKED" : "PENDING");
  expect(m.transaction).toHaveBeenCalledTimes(1);
  expect(bindingWritten).toBe(succeeds || state === "write-failure");
  expect(m.bind).not.toHaveBeenCalled();
  expect(m.redeem).not.toHaveBeenCalled();
  m.find.mockImplementation(async ({ where }) => committed.sponsor.clerkUserId === where.clerkUserId ? committed.sponsor : null);
  expect(Boolean(await sponsorForUser("actor", "ada@example.com"))).toBe(succeeds);
  if (state === "different-account" || state === "write-failure") expect(committed).toEqual(initial);
  if (state === "different-account") {
    await expect(redeem()).rejects.toThrow("Sponsor binding unavailable");
    expect(committed).toEqual(initial);
    expect(await sponsorForUser("actor", "ada@example.com")).toBeNull();
    expect(await sponsorForUser("account-a", "ada@example.com")).toMatchObject({ clerkUserId: "account-a" });
  }
  if (succeeds) {
    const after = structuredClone(committed);
    expect(await redeem()).toMatchObject({ ok: true, resumed: true });
    expect(committed).toEqual(after);
    expect(m.transaction).toHaveBeenCalledTimes(1);
  }
});

it("redemption refuses a binding after the event sponsorship detaches", async () => {
  let bound = false;
  m.invite.mockResolvedValue({
    id: "invite",
    sponsorId: "sponsor",
    eventSponsorId: "es",
    email: "ada@example.com",
    status: "PENDING",
    clerkUserId: null,
    expiresAt: new Date("2099-01-01"),
    revokedAt: null,
    completedAt: null,
    wizardStep: "profile",
  });
  m.sponsor.mockResolvedValue({
    id: "sponsor",
    companyName: "Partner",
    contactEmail: "ada@example.com",
    contacts: [{ email: "ada@example.com" }],
    clerkUserId: null,
  });
  m.transaction.mockImplementation(async (run) =>
    run({
      partnerOnboardingInvite: {
        findUnique: async () => ({
          id: "invite",
          sponsorId: "sponsor",
          eventSponsorId: "es",
          email: "ada@example.com",
          status: "PENDING",
          clerkUserId: null,
          expiresAt: new Date("2099-01-01"),
          revokedAt: null,
          completedAt: null,
          wizardStep: "profile",
          sponsor: {
            id: "sponsor",
            contactEmail: "ada@example.com",
            contacts: [{ email: "ada@example.com" }],
            clerkUserId: null,
          },
        }),
        update: async () => {
          throw new Error("invite should not be redeemed");
        },
      },
      sponsor: {
        updateMany: async () => {
          bound = true;
          return { count: 1 };
        },
      },
      eventSponsor: {
        findUnique: async () => ({ id: "es", eventId: "event", sponsorId: "tombstone", notes: null }),
      },
      affiliateOrganization: { findFirst: async () => null },
    }),
  );
  const ports = createPrismaPartnerOnboardingPorts({
    clerk: { ensureSponsorRole: async () => {} } as never,
  });
  const result = await redeemPartnerOnboardingInviteWith(ports, {
    inviteId: "invite",
    sessionUserId: "actor",
    sessionEmail: "ada@example.com",
    ticketPresented: false,
    role: "sponsor",
  });
  expect(result).toMatchObject({ ok: false });
  expect(bound).toBe(false);
});

it("issuance refuses an invite when retirement detaches the sponsorship before persistence", async () => {
  let stored = false;
  m.sponsor.mockResolvedValue({
    id: "sponsor",
    companyName: "Partner",
    contactEmail: "ada@example.com",
    clerkUserId: null,
    contacts: [],
  });
  m.invites.mockResolvedValue([]);
  m.create.mockImplementation(async () => {
    stored = true;
    return { id: "invite" };
  });
  m.transaction.mockImplementation(async (run) =>
    run({
      $queryRaw: async () => [{ id: "es" }],
      eventSponsor: {
        findUnique: async () => ({ id: "es", eventId: "event", sponsorId: "tombstone", notes: null }),
      },
      affiliateOrganization: { findFirst: async () => null },
      partnerOnboardingInvite: {
        create: async () => {
          stored = true;
          throw new Error("invite should not be stored");
        },
      },
    }),
  );
  const ports = createPrismaPartnerOnboardingPorts({
    clerk: { findUserByEmail: async () => null } as never,
  });
  const result = await issuePartnerOnboardingInviteWith(ports, {
    sponsorId: "sponsor",
    eventSponsorId: "es",
    email: "ada@example.com",
    issuedByUserId: "organizer",
  });
  expect(result).toMatchObject({ ok: false, code: "event_sponsor_mismatch" });
  expect(stored).toBe(false);
});

it("issuance does not report an unexpected invite insert failure as a missing sponsor", async () => {
  m.sponsor.mockResolvedValue({
    id: "sponsor",
    companyName: "Partner",
    contactEmail: "ada@example.com",
    clerkUserId: null,
    contacts: [],
  });
  m.invites.mockResolvedValue([]);
  m.transaction.mockRejectedValue(new Error("database unavailable"));
  const ports = createPrismaPartnerOnboardingPorts({
    clerk: { findUserByEmail: async () => null } as never,
  });
  await expect(
    issuePartnerOnboardingInviteWith(ports, {
      sponsorId: "sponsor",
      eventSponsorId: "es",
      email: "ada@example.com",
      issuedByUserId: "organizer",
    }),
  ).rejects.toThrow("database unavailable");
});

it("invite persistence refuses a sponsorship that detached before the insert", async () => {
  m.transaction.mockImplementation(async (run) =>
    run({
      $queryRaw: async () => [{ id: "es" }],
      eventSponsor: {
        findUnique: async () => ({ id: "es", eventId: "event", sponsorId: "tombstone", notes: null }),
      },
      affiliateOrganization: { findFirst: async () => null },
      partnerOnboardingInvite: {
        create: async () => {
          throw new Error("invite should not be stored");
        },
      },
    }),
  );
  await expect(
    createPrismaPartnerOnboardingPorts().createInvite({
      sponsorId: "sponsor",
      eventSponsorId: "es",
      email: "ada@example.com",
      clerkKind: "INVITATION",
      expiresAt: new Date("2099-01-01"),
      issuedByUserId: "organizer",
    }),
  ).rejects.toThrow("Sponsorship not found for this event.");
});

it("recent invite lookup ignores provenance-only rows", async () => {
  m.invites.mockResolvedValue([]);
  await createPrismaPartnerOnboardingPorts().listRecentInvites("ada@example.com", new Date("2026-12-01"));
  expect(m.invites).toHaveBeenCalledWith({
    where: {
      email: "ada@example.com",
      createdAt: { gte: new Date("2026-12-01") },
      NOT: {
        completedAt: { not: null },
        clerkInvitationId: null,
        clerkSignInTokenId: null,
        clerkUserId: { not: null },
      },
    },
    orderBy: { createdAt: "desc" },
  });
});
