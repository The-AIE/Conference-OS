/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type * as ResendModule from "@/lib/resend";
import type * as LoggerModule from "@/lib/logger";
import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ find: vi.fn(), update: vi.fn(), getUser: vi.fn(), updateUser: vi.fn(), send: vi.fn(), error: vi.fn(), activity: vi.fn(), invite: vi.fn(), invites: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { partnerOnboardingInvite: { findUnique: m.invite, findMany: m.invites }, sponsor: { findFirst: m.find, update: m.update } } }));
vi.mock("@clerk/backend", () => ({ createClerkClient: () => ({ users: { getUser: m.getUser, updateUser: m.updateUser } }) }));
vi.mock("@/lib/resend", async (original) => ({ ...await original<typeof ResendModule>(), sendEmail: m.send }));
vi.mock("@/lib/logger", async (original) => ({ ...await original<typeof LoggerModule>(), createLogger: () => ({ error: m.error }) }));
vi.mock("@/lib/activity-write-server", () => ({ recordActivity: m.activity }));
import { sponsorForUser } from "@/lib/services/sponsorship";
import { createClerkInvitations } from "@/lib/identity/clerk-invitations";
import { authorizePartnerLogoUpload, createPrismaPartnerOnboardingPorts, issuePartnerOnboardingInviteWith } from "@/lib/partner-onboarding-server";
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

it.each(["PENDING", "EXPIRED", "REVOKED", "complete", "removed", "wrong-event", "valid"])("logo upload enforces the grant: %s", async (state) => {
  m.invites.mockResolvedValue([{ id: "invite" }]);
  m.invite.mockResolvedValue({ id: "invite", status: ["PENDING", "EXPIRED", "REVOKED"].includes(state) ? state : "REDEEMED", clerkUserId: "actor", email: "ada@example.com", expiresAt: new Date("2099-01-01"), wizardStep: state, sponsorId: "sponsor", eventSponsorId: "es",
    sponsor: { id: "sponsor", contactEmail: state === "removed" ? "new@example.com" : "ada@example.com", contacts: [] }, eventSponsor: { id: "es", sponsorId: "sponsor", eventId: state === "wrong-event" ? "other" : "event" } });
  expect(await authorizePartnerLogoUpload("event", "actor", "ada@example.com")).toEqual(state === "valid" ? { id: "invite", sponsorId: "sponsor" } : null);
});

it("a skipped or failed delivery is not reported as a sent invitation", async () => {
  m.send.mockResolvedValue({ success: false });
  await expect(createPrismaPartnerOnboardingPorts().sendExistingUserEmail({ inviteId: "invite", to: "ada@example.com", companyName: "Partner", eventName: null, signInUrl: "https://example.invalid/redeem" })).rejects.toThrow("Onboarding email unavailable");
});
