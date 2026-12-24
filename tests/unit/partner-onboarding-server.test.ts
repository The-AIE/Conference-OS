/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from "vitest";
import {
  issuePartnerOnboardingInviteWith,
  redeemPartnerOnboardingInviteWith,
  type PartnerOnboardingPorts,
} from "../../src/lib/partner-onboarding-server";
import {
  expiresAtFrom,
  type PartnerOnboardingClerkKind,
  type PartnerOnboardingInviteStatus,
} from "../../src/lib/partner-onboarding-core";

const now = new Date("2026-08-15T12:00:00.000Z");

type Row = {
  id: string;
  sponsorId: string;
  eventSponsorId: string | null;
  email: string;
  clerkKind: PartnerOnboardingClerkKind;
  clerkInvitationId: string | null;
  clerkSignInTokenId: string | null;
  clerkUserId: string | null;
  status: PartnerOnboardingInviteStatus;
  wizardStep: string;
  expiresAt: Date;
  redeemedAt: Date | null;
  revokedAt: Date | null;
  completedAt: Date | null;
  issuedByUserId: string;
  createdAt: Date;
};

function memoryPorts(opts?: {
  sponsor?: boolean;
  contacts?: { email: string }[];
  existingClerkUser?: { id: string; email: string } | null;
  rateLimitAllowed?: boolean;
}): {
  ports: PartnerOnboardingPorts;
  invites: Row[];
  invitations: { id: string; email: string; redirectUrl: string }[];
  tokens: { id: string; userId: string; token: string }[];
  emails: { to: string; signInUrl: string }[];
  roles: { userId: string; extras: Record<string, string> }[];
} {
  const invites: Row[] = [];
  const invitations: { id: string; email: string; redirectUrl: string }[] = [];
  const tokens: { id: string; userId: string; token: string }[] = [];
  const emails: { to: string; signInUrl: string }[] = [];
  const roles: { userId: string; extras: Record<string, string> }[] = [];
  let seq = 0;

  const ports: PartnerOnboardingPorts = {
    now: () => now,
    isEnabled: () => true,
    origin: () => "https://app.example.invalid",
    clerk: {
      async findUserByEmail(email) {
        return opts?.existingClerkUser?.email === email
          ? opts.existingClerkUser
          : null;
      },
      async createInvitation(input) {
        const id = `inv_${++seq}`;
        invitations.push({
          id,
          email: input.email,
          redirectUrl: input.redirectUrl,
        });
        return { id };
      },
      async revokeInvitation() {},
      async createSignInToken(input) {
        const id = `sit_${++seq}`;
        const token = `tok_${seq}`;
        tokens.push({ id, userId: input.userId, token });
        return { id, token };
      },
      async revokeSignInToken() {},
      async ensureSponsorRole(userId, binding) {
        roles.push({ userId, extras: binding });
      },
    },
    async checkIssueRateLimit() {
      return opts?.rateLimitAllowed !== false;
    },
    async findSponsor(id) {
      if (opts?.sponsor === false) return null;
      return {
        id,
        companyName: "Acme Robotics",
        contactEmail: "ada@partner.test",
        clerkUserId: null,
        contacts: opts?.contacts ?? [],
      };
    },
    async findEventSponsor(id) {
      return {
        id,
        sponsorId: "spn_1",
        eventId: "evt_1",
        eventName: "Example Conf",
        eventSlug: "example-conf",
      };
    },
    async listRecentInvites(email) {
      return invites.filter((i) => i.email === email);
    },
    async revokePendingInvites(email, sponsorId, eventSponsorId) {
      const prior = invites.filter(
        (i) => i.email === email && i.sponsorId === sponsorId && i.eventSponsorId === eventSponsorId && i.status === "PENDING"
      );
      for (const row of prior) {
        row.status = "REVOKED";
        row.revokedAt = now;
      }
      return prior;
    },
    async createInvite(data) {
      const row: Row = {
        id: `poi_${++seq}`,
        sponsorId: data.sponsorId,
        eventSponsorId: data.eventSponsorId,
        email: data.email,
        clerkKind: data.clerkKind,
        clerkInvitationId: null,
        clerkSignInTokenId: null,
        clerkUserId: null,
        status: "PENDING",
        wizardStep: "profile",
        expiresAt: data.expiresAt,
        redeemedAt: null,
        revokedAt: null,
        completedAt: null,
        issuedByUserId: data.issuedByUserId,
        createdAt: now,
      };
      invites.push(row);
      return row;
    },
    async attachClerkIds(id, ids) {
      const row = invites.find((i) => i.id === id);
      if (!row) return;
      if (ids.clerkInvitationId) row.clerkInvitationId = ids.clerkInvitationId;
      if (ids.clerkSignInTokenId) row.clerkSignInTokenId = ids.clerkSignInTokenId;
    },
    async markStatus(id, status, extra) {
      const row = invites.find((i) => i.id === id);
      if (!row) return;
      row.status = status;
      if (extra?.redeemedAt) row.redeemedAt = extra.redeemedAt;
      if (extra?.revokedAt) row.revokedAt = extra.revokedAt;
      if (extra?.clerkUserId) row.clerkUserId = extra.clerkUserId;
    },
    async findInvite(id) {
      const row = invites.find((i) => i.id === id);
      return row ? { ...row, eventId: "evt_1" } : null;
    },
    async redeemInvite(invite, clerkUserId) {
      if (invite.status === "REDEEMED") return "resumed";
      await ports.markStatus(invite.id, "REDEEMED", { redeemedAt: now, clerkUserId });
      return true;
    },
    async sendExistingUserEmail(input) {
      emails.push({ to: input.to, signInUrl: input.signInUrl });
    },
    async recordIssued() {},
    async recordRedeemed() {},
  };

  return { ports, invites, invitations, tokens, emails, roles };
}

describe("partner-onboarding-server (#1222)", () => {
  it("issues a Clerk application invitation for a new email on an existing sponsor", async () => {
    const { ports, invitations, invites } = memoryPorts();
    const result = await issuePartnerOnboardingInviteWith(ports, {
      sponsorId: "spn_1",
      eventSponsorId: "es_1",
      email: "ada@partner.test",
      issuedByUserId: "user_org",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.clerkKind).toBe("INVITATION");
    expect(invitations).toHaveLength(1);
    expect(invitations[0]?.email).toBe("ada@partner.test");
    expect(invitations[0]?.redirectUrl).toContain("/partner-onboarding/redeem");
    expect(invitations[0]?.redirectUrl).not.toContain("__clerk_ticket");
    expect(invites[0]?.clerkInvitationId).toBe(invitations[0]?.id);
    expect(invites[0]).not.toHaveProperty("token");
  });

  it("M3 — never creates a sponsor when the record is missing", async () => {
    const { ports, invitations, invites } = memoryPorts({ sponsor: false });
    const result = await issuePartnerOnboardingInviteWith(ports, {
      sponsorId: "missing",
      eventSponsorId: "es_1",
      email: "ada@partner.test",
      issuedByUserId: "user_org",
    });
    expect(result).toMatchObject({ ok: false, code: "sponsor_not_found" });
    expect(invitations).toHaveLength(0);
    expect(invites).toHaveLength(0);
  });

  it("M6 — fails closed when the rate limiter denies issuance", async () => {
    const { ports, invitations } = memoryPorts({ rateLimitAllowed: false });
    const result = await issuePartnerOnboardingInviteWith(ports, {
      sponsorId: "spn_1",
      eventSponsorId: "es_1",
      email: "ada@partner.test",
      issuedByUserId: "user_org",
    });
    expect(result).toMatchObject({ ok: false, code: "throttled" });
    expect(invitations).toHaveLength(0);
  });

  it("uses a Clerk sign-in token for an existing user and keeps the ticket out of storage", async () => {
    const { ports, tokens, emails, invites } = memoryPorts({
      existingClerkUser: { id: "user_ada", email: "ada@partner.test" },
    });
    const result = await issuePartnerOnboardingInviteWith(ports, {
      sponsorId: "spn_1",
      eventSponsorId: "es_1",
      email: "ada@partner.test",
      issuedByUserId: "user_org",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.clerkKind).toBe("SIGN_IN_TOKEN");
    expect(tokens).toHaveLength(1);
    expect(invites[0]?.clerkSignInTokenId).toBe(tokens[0]?.id);
    expect(JSON.stringify(invites[0])).not.toContain(tokens[0]?.token);
    expect(emails[0]?.signInUrl).toContain("__clerk_ticket=");
  });

  it("M1 — redeem then replay with the ticket fails closed", async () => {
    const ctx = memoryPorts();
    const issued = await issuePartnerOnboardingInviteWith(ctx.ports, {
      sponsorId: "spn_1",
      eventSponsorId: "es_1",
      email: "ada@partner.test",
      issuedByUserId: "user_org",
    });
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;

    const first = await redeemPartnerOnboardingInviteWith(ctx.ports, {
      inviteId: issued.inviteId,
      sessionUserId: "user_ada",
      sessionEmail: "ada@partner.test",
      ticketPresented: false,
      role: "sponsor",
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.redirectTo).toBe(`/sponsor/onboarding/${issued.inviteId}`);
    expect(first.redirectTo).not.toContain("ticket");

    const replay = await redeemPartnerOnboardingInviteWith(ctx.ports, {
      inviteId: issued.inviteId,
      sessionUserId: "user_ada",
      sessionEmail: "ada@partner.test",
      ticketPresented: true,
      role: "sponsor",
    });
    expect(replay).toMatchObject({ ok: false, code: "invite_replayed" });
  });

  it("M2 — expired pending invite cannot redeem", async () => {
    const ctx = memoryPorts();
    const issued = await issuePartnerOnboardingInviteWith(ctx.ports, {
      sponsorId: "spn_1",
      eventSponsorId: "es_1",
      email: "ada@partner.test",
      issuedByUserId: "user_org",
    });
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;
    const row = ctx.invites[0]!;
    row.expiresAt = new Date(now.getTime() - 1);

    const expired = await redeemPartnerOnboardingInviteWith(ctx.ports, {
      inviteId: issued.inviteId,
      sessionUserId: "user_ada",
      sessionEmail: "ada@partner.test",
      ticketPresented: false,
      role: "sponsor",
    });
    expect(expired).toMatchObject({ ok: false, code: "invite_expired" });
    expect(row.status).toBe("EXPIRED");
  });

  it("M3 — a different session email cannot redeem the bound invite", async () => {
    const ctx = memoryPorts();
    const issued = await issuePartnerOnboardingInviteWith(ctx.ports, {
      sponsorId: "spn_1",
      eventSponsorId: "es_1",
      email: "ada@partner.test",
      issuedByUserId: "user_org",
    });
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;

    const mismatch = await redeemPartnerOnboardingInviteWith(ctx.ports, {
      inviteId: issued.inviteId,
      sessionUserId: "user_mallory",
      sessionEmail: "mallory@other.test",
      ticketPresented: false,
      role: "sponsor",
    });
    expect(mismatch).toMatchObject({ ok: false, code: "email_mismatch" });
    expect(ctx.invites[0]?.status).toBe("PENDING");
  });

  // #860 replaces the former M4 blanket denial: an existing speaker, reviewer, promoter or check-in
  // account redeems like anyone else. The Clerk writer keeps its role (partner-onboarding-roles test);
  // the email, expiry, revocation and replay gates still apply to each role.
  it.each(["speaker", "reviewer", "promoter", "checkin"])("M4 — a %s session redeems its own partner invite", async (role) => {
    const ctx = memoryPorts({ existingClerkUser: { id: "user_ada", email: "ada@partner.test" } });
    const issued = await issuePartnerOnboardingInviteWith(ctx.ports, {
      sponsorId: "spn_1",
      eventSponsorId: "es_1",
      email: "ada@partner.test",
      issuedByUserId: "user_org",
    });
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;

    const mismatch = await redeemPartnerOnboardingInviteWith(ctx.ports, {
      inviteId: issued.inviteId, sessionUserId: "user_mallory", sessionEmail: "mallory@other.test", ticketPresented: false, role,
    });
    expect(mismatch).toMatchObject({ ok: false, code: "email_mismatch" });

    const first = await redeemPartnerOnboardingInviteWith(ctx.ports, {
      inviteId: issued.inviteId, sessionUserId: "user_ada", sessionEmail: "ada@partner.test", ticketPresented: false, role,
    });
    expect(first).toMatchObject({ ok: true, resumed: false, redirectTo: `/sponsor/onboarding/${issued.inviteId}` });
    expect(ctx.invites[0]).toMatchObject({ status: "REDEEMED", clerkUserId: "user_ada" });
    expect(ctx.roles).toEqual([{ userId: "user_ada", extras: { inviteId: issued.inviteId, sponsorId: "spn_1" } }]);

    const replay = await redeemPartnerOnboardingInviteWith(ctx.ports, {
      inviteId: issued.inviteId, sessionUserId: "user_ada", sessionEmail: "ada@partner.test", ticketPresented: true, role,
    });
    expect(replay).toMatchObject({ ok: false, code: "invite_replayed" });
    const resume = await redeemPartnerOnboardingInviteWith(ctx.ports, {
      inviteId: issued.inviteId, sessionUserId: "user_ada", sessionEmail: "ada@partner.test", ticketPresented: false, role,
    });
    expect(resume).toMatchObject({ ok: true, resumed: true });
    expect(ctx.roles).toHaveLength(1);
  });

  it.each(["speaker", "reviewer", "promoter", "checkin"])("M4 — revoked and expired invites still fail for a %s", async (role) => {
    for (const state of ["revoked", "expired"] as const) {
      const ctx = memoryPorts();
      const issued = await issuePartnerOnboardingInviteWith(ctx.ports, {
        sponsorId: "spn_1", eventSponsorId: "es_1", email: "ada@partner.test", issuedByUserId: "user_org",
      });
      expect(issued.ok).toBe(true);
      if (!issued.ok) return;
      if (state === "revoked") Object.assign(ctx.invites[0]!, { status: "REVOKED", revokedAt: now });
      else ctx.invites[0]!.expiresAt = new Date(now.getTime() - 1);
      const result = await redeemPartnerOnboardingInviteWith(ctx.ports, {
        inviteId: issued.inviteId, sessionUserId: "user_ada", sessionEmail: "ada@partner.test", ticketPresented: false, role,
      });
      expect(result).toMatchObject({ ok: false, code: state === "revoked" ? "invite_revoked" : "invite_expired" });
      expect(ctx.roles).toHaveLength(0);
    }
  });

  it("M4 — first redeem upgrades an attendee and stamps sponsor role", async () => {
    const ctx = memoryPorts();
    const issued = await issuePartnerOnboardingInviteWith(ctx.ports, {
      sponsorId: "spn_1",
      eventSponsorId: "es_1",
      email: "ada@partner.test",
      issuedByUserId: "user_org",
    });
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;

    const first = await redeemPartnerOnboardingInviteWith(ctx.ports, {
      inviteId: issued.inviteId,
      sessionUserId: "user_ada",
      sessionEmail: "ada@partner.test",
      ticketPresented: false,
      role: "attendee",
    });
    expect(first.ok).toBe(true);
    expect(ctx.roles[0]).toMatchObject({ userId: "user_ada" });
  });

  it("stamps expiry at 24h on issue", async () => {
    const { ports } = memoryPorts();
    const result = await issuePartnerOnboardingInviteWith(ports, {
      sponsorId: "spn_1",
      eventSponsorId: "es_1",
      email: "ada@partner.test",
      issuedByUserId: "user_org",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.expiresAt.getTime()).toBe(expiresAtFrom(now).getTime());
  });
});

it.each(["wrong-user", "expired", "completed", "removed"])("redemption cannot reopen a %s grant", async (state) => {
  const ctx = memoryPorts();
  const issued = await issuePartnerOnboardingInviteWith(ctx.ports, { sponsorId: "spn_1", eventSponsorId: "es_1", email: "ada@partner.test", issuedByUserId: "organizer" });
  expect(issued.ok).toBe(true);
  const invite = ctx.invites[0];
  Object.assign(invite, { status: "REDEEMED", clerkUserId: state === "wrong-user" ? "other" : "actor" });
  if (state === "expired") invite.expiresAt = new Date(0);
  if (state === "completed") invite.completedAt = now;
  if (state === "removed") ctx.ports.findSponsor = async () => null;
  expect(await redeemPartnerOnboardingInviteWith(ctx.ports, { inviteId: invite.id, sessionUserId: "actor", sessionEmail: invite.email, ticketPresented: false, role: "sponsor" })).toMatchObject({ ok: false });
  expect(ctx.roles).toHaveLength(0);
});
