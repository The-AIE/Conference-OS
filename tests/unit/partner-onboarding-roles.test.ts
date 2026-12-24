/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #860 — sponsor onboarding preserves an existing account role. Drives the real redemption service,
 * the real Clerk writer (SDK faked), the wizard grant, the logo grant and a wizard write against one
 * in-memory store so every assertion reads the stored effect.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Meta = Record<string, unknown>;
type Store = {
  clerk: Record<string, Meta>;
  clerkWrites: number;
  failMembership?: boolean;
  rep?: Meta;
  receipt?: Meta;
  /** Every publicMetadata patch the writer sent, in order. */
  payloads: { method: string; userId: string; params: { publicMetadata: Meta } }[];
  sponsor: { id: string; companyName: string; contactEmail: string; clerkUserId: string | null; contacts: { email: string }[]; website: string | null; description: string | null; logoUrl: string | null };
  eventSponsor: { id: string; sponsorId: string; eventId: string; logoUrl: string | null } | null;
  invite: {
    id: string; sponsorId: string; eventSponsorId: string | null; email: string; clerkKind: string;
    clerkInvitationId: string | null; clerkSignInTokenId: string | null; clerkUserId: string | null;
    status: string; wizardStep: string; expiresAt: Date; redeemedAt: Date | null; revokedAt: Date | null;
    completedAt: Date | null; issuedByUserId: string; createdAt: Date; updatedAt: Date;
  };
  cfpReviewers: { id: string; eventId: string; clerkUserId: string | null; email: string; status: string }[];
  duringProvider?: () => void;
};

const h = vi.hoisted(() => ({ store: null as unknown as Store, actor: null as null | { id: string; email: string | undefined; verifiedEmails: string[]; role: string } }));

/** Clerk's updateUserMetadata semantics: deep merge, null deletes a key. */
function deepMerge(target: Meta, patch: Meta): Meta {
  const isObj = (v: unknown): v is Meta => typeof v === "object" && v !== null && !Array.isArray(v);
  const next: Meta = { ...target };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete next[key];
    else if (isObj(value) && isObj(next[key])) next[key] = deepMerge(next[key] as Meta, value);
    else next[key] = value;
  }
  return next;
}

function inviteWithRelations() {
  const s = h.store;
  const es = s.eventSponsor && s.invite.eventSponsorId === s.eventSponsor.id ? s.eventSponsor : null;
  return structuredClone({
    ...s.invite,
    sponsor: { ...s.sponsor, contacts: s.sponsor.contacts.map((c, i) => ({ id: `c${i}`, name: "C", role: null, isPrimary: i === 0, createdAt: new Date(0), ...c })) },
    eventSponsor: es ? { ...es, event: { id: es.eventId, name: "Event", slug: "event" }, tier: { name: "Gold" } } : null,
  });
}

vi.mock("@/lib/db", () => {
  const prisma = {
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => {
      const before = structuredClone(h.store.invite);
      try { return await run(prisma); }
      catch (error) { h.store.invite = before; throw error; }
    },
    auditLog: {
      findMany: async () => h.store.receipt ? [h.store.receipt] : [],
      create: async ({ data }: { data: Meta }) => { h.store.receipt = data; },
    },
    eventSponsorRep: {
      findUnique: async () => h.store.rep ?? null,
      createManyAndReturn: async ({ data }: { data: Meta[] }) => {
        if (h.store.failMembership) throw new Error("Membership unavailable");
        h.store.rep = { id: "rep", ...data[0] };
        return [h.store.rep];
      },
    },
    partnerOnboardingInvite: {
      findUnique: async () => inviteWithRelations(),
      findMany: async ({ where }: { where: { clerkUserId: string; status: string; eventSponsor: { eventId: string } } }) => {
        const row = inviteWithRelations();
        return row.clerkUserId === where.clerkUserId && row.status === where.status && row.eventSponsor?.eventId === where.eventSponsor.eventId ? [{ id: row.id }] : [];
      },
      updateMany: async ({ data }: { data: object }) => {
        Object.assign(h.store.invite, data);
        return { count: 1 };
      },
      update: async ({ data }: { data: object }) => { Object.assign(h.store.invite, data); },
    },
    sponsor: {
      findUnique: async () => structuredClone(h.store.sponsor),
      findFirst: async ({ where }: { where: { clerkUserId: string } }) => h.store.sponsor.clerkUserId === where.clerkUserId ? structuredClone(h.store.sponsor) : null,
      updateMany: async ({ where, data }: { where: { id: string; OR: { clerkUserId: string | null }[] }; data: object }) => {
        if (where.id !== h.store.sponsor.id || !where.OR.some((c) => c.clerkUserId === h.store.sponsor.clerkUserId)) return { count: 0 };
        Object.assign(h.store.sponsor, data);
        return { count: 1 };
      },
      update: async ({ data }: { data: object }) => { Object.assign(h.store.sponsor, data); },
    },
    eventSponsor: {
      findUnique: async () => h.store.eventSponsor ? { ...h.store.eventSponsor, event: { name: "Event", slug: "event" } } : null,
      update: async ({ data }: { data: object }) => { if (h.store.eventSponsor) Object.assign(h.store.eventSponsor, data); },
    },
    cfpReviewer: {
      findFirst: async ({ where }: { where: { eventId: string; OR: ({ clerkUserId: string } | { email: { equals: string } })[] } }) =>
        h.store.cfpReviewers.find((r) => r.eventId === where.eventId && r.status !== "REMOVED" &&
          where.OR.some((c) => ("clerkUserId" in c ? c.clerkUserId === r.clerkUserId : c.email.equals === r.email))) ?? null,
      update: async () => ({}),
    },
  };
  return { prisma };
});
vi.mock("@clerk/backend", () => ({
  createClerkClient: () => ({
    users: {
      getUser: async (id: string) => ({ publicMetadata: structuredClone(h.store.clerk[id] ?? {}) }),
      // Full replace: whatever the caller read is written back, so a change made in between is lost.
      updateUser: async (id: string, params: { publicMetadata: Meta }) => {
        h.store.duringProvider?.();
        h.store.clerkWrites += 1;
        h.store.payloads.push({ method: "updateUser", userId: id, params: structuredClone(params) });
        h.store.clerk[id] = structuredClone(params.publicMetadata);
      },
      // Clerk's updateUserMetadata: deep merge into the stored value, null deletes a key.
      updateUserMetadata: async (id: string, params: { publicMetadata: Meta }) => {
        h.store.duringProvider?.();
        h.store.clerkWrites += 1;
        h.store.payloads.push({ method: "updateUserMetadata", userId: id, params: structuredClone(params) });
        h.store.clerk[id] = deepMerge(h.store.clerk[id] ?? {}, params.publicMetadata);
      },
    },
    invitations: { revokeInvitation: async () => {} },
    signInTokens: { revokeSignInToken: async () => {} },
  }),
}));
vi.mock("@/lib/activity-write-server", () => ({ recordActivity: async () => {} }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth", () => ({
  requirePageActor: async () => { if (!h.actor) throw new Error("signed out"); return h.actor; },
  getCurrentUser: async () => h.actor,
  isIdentityProviderConfigured: () => true,
}));
vi.mock("@/lib/event-member", () => ({ getEventMemberAccess: async () => null }));
vi.mock("@/lib/identity/verified-email-match", () => ({ findIdsMatchingVerifiedEmails: async () => [] }));

import { authorize } from "@/lib/authz";
import { createClerkInvitations } from "@/lib/identity/clerk-invitations";
import { authorizePartnerLogoUpload, createPrismaPartnerOnboardingPorts, redeemPartnerOnboardingInviteWith, requireBoundInvite } from "@/lib/partner-onboarding-server";
import { onboardingRoleAfterRedeem } from "@/lib/partner-onboarding-core";
import { sponsorForUser } from "@/lib/services/sponsorship";
import { saveOnboardingLogoAction } from "@/app/(public)/sponsor/onboarding/wizard-actions";
import { getEventCfpReviewerAccess } from "@/lib/cfp-reviewer-access";
import { speakerPortalSubmissionWhere } from "@/lib/speaker-portal";

const EMAIL = "ada@example.com";
const PRESERVED = ["speaker", "reviewer", "promoter", "checkin"] as const;
const LOGO = "https://utfs.io/f/logo.png";

function reset(role: string | undefined, opts: { kind?: "INVITATION" | "SIGN_IN_TOKEN" } = {}) {
  const now = new Date();
  h.store = {
    clerk: role === undefined ? {} : { actor: { role, speakerNote: "keep-me" } },
    clerkWrites: 0,
    payloads: [],
    sponsor: { id: "sponsor", companyName: "Partner", contactEmail: EMAIL, clerkUserId: null, contacts: [{ email: EMAIL }], website: null, description: null, logoUrl: null },
    eventSponsor: { id: "es", sponsorId: "sponsor", eventId: "event", logoUrl: null },
    invite: {
      id: "invite", sponsorId: "sponsor", eventSponsorId: "es", email: EMAIL, clerkKind: opts.kind ?? (role === undefined ? "INVITATION" : "SIGN_IN_TOKEN"),
      clerkInvitationId: null, clerkSignInTokenId: null, clerkUserId: null, status: "PENDING", wizardStep: "profile",
      expiresAt: new Date(now.getTime() + 60 * 60 * 1000), redeemedAt: null, revokedAt: null, completedAt: null,
      issuedByUserId: "organizer", createdAt: now, updatedAt: now,
    },
    cfpReviewers: [],
  };
  h.actor = null;
}

/** Same derivation as mapClerkUserToActor: trusted provider metadata, attendee when absent. */
function storedRole(userId = "actor"): string {
  const raw = h.store.clerk[userId]?.role;
  return typeof raw === "string" && raw ? raw : "attendee";
}

function ports() {
  return createPrismaPartnerOnboardingPorts({ clerk: createClerkInvitations({ CLERK_SECRET_KEY: "local-test-only" } as never), recordRedeemed: async () => {} });
}

function redeem(o: { user?: string; email?: string | null; ticket?: boolean } = {}) {
  const user = o.user ?? "actor";
  return redeemPartnerOnboardingInviteWith(ports(), {
    inviteId: "invite", sessionUserId: user, sessionEmail: o.email === undefined ? EMAIL : o.email,
    ticketPresented: o.ticket ?? false, role: storedRole(user),
  });
}

function signIn(user = "actor", email = EMAIL) {
  h.actor = { id: user, email, verifiedEmails: [email], role: storedRole(user) };
  return h.actor;
}

async function wizardOk(user = "actor", email = EMAIL) {
  // The full session actor, role included, is what the pages and actions pass.
  const actor = { id: user, email, role: storedRole(user) };
  return (await requireBoundInvite("invite", actor)).ok;
}

beforeEach(() => reset("attendee"));

describe("existing role first (#860)", () => {
  it.each([...PRESERVED, "admin", "sponsor"])("a %s account redeems, keeps its role and gains only this sponsor binding", async (role) => {
    reset(role);
    const result = await redeem();
    expect(result).toMatchObject({ ok: true, resumed: false });
    expect(storedRole()).toBe(role);
    expect(h.store.clerk.actor).toMatchObject({ speakerNote: "keep-me", partnerOnboardingInviteId: "invite", partnerOnboardingSponsorId: "sponsor" });
    expect(h.store.sponsor.clerkUserId).toBeNull();
    expect(h.store.rep).toMatchObject({ isSponsorAdmin: true, clerkUserId: "actor", eventSponsorId: "es" });
    expect(h.store.invite).toMatchObject({ status: "REDEEMED", clerkUserId: "actor" });
    expect(await wizardOk()).toBe(true);
    signIn();
    expect(await saveOnboardingLogoAction("invite", LOGO)).toEqual({ success: true });
    expect(h.store.sponsor.logoUrl).toBe(LOGO);
    expect(h.store.eventSponsor?.logoUrl).toBe(LOGO);
    expect(await authorizePartnerLogoUpload("event", "actor", EMAIL)).toEqual({ id: "invite", sponsorId: "sponsor" });
    expect(authorize(storedRole(), "organizer:view")).toBe(role === "admin");
    expect(authorize(storedRole(), "organizer:admin")).toBe(role === "admin");
    // Ticketless resume is allowed; the ticket itself never works twice.
    expect(await redeem()).toMatchObject({ ok: true, resumed: true });
    expect(await redeem({ ticket: true })).toMatchObject({ ok: false, code: "invite_replayed" });
    expect(storedRole()).toBe(role);
  });

  it.each([["attendee", "attendee"], ["new account", undefined]])("an %s is upgraded to sponsor", async (_label, role) => {
    reset(role);
    expect(await redeem()).toMatchObject({ ok: true });
    expect(storedRole()).toBe("sponsor");
    expect(await wizardOk()).toBe(true);
    expect(authorize(storedRole(), "organizer:view")).toBe(false);
  });

  it.each(["superadmin", "organizer", ""])("an unrecognised role %j never survives as an elevated role", async (role) => {
    reset(role);
    expect(await redeem()).toMatchObject({ ok: true });
    expect(storedRole()).toBe("sponsor");
  });

  const DENIALS = ["wrong-account", "wrong-email", "no-email", "revoked", "expired", "completed", "removed-contact", "event-sponsor-moved", "event-sponsor-missing"] as const;
  describe.each([...PRESERVED, "attendee", "admin"])("denial matrix for %s", (role) => {
    it.each(DENIALS)("%s fails closed without touching the role", async (state) => {
      reset(role);
      let user = "actor";
      let email: string | null = EMAIL;
      if (state === "wrong-account") {
        Object.assign(h.store.invite, { status: "REDEEMED", clerkUserId: "other" });
        h.store.sponsor.clerkUserId = "other";
      }
      if (state === "wrong-email") { user = "mallory"; email = "mallory@example.com"; h.store.clerk.mallory = { role }; }
      if (state === "no-email") email = null;
      if (state === "revoked") Object.assign(h.store.invite, { status: "REVOKED", revokedAt: new Date() });
      if (state === "expired") h.store.invite.expiresAt = new Date(Date.now() - 1);
      if (state === "completed") Object.assign(h.store.invite, { wizardStep: "complete", completedAt: new Date() });
      if (state === "removed-contact") h.store.sponsor.contacts = [{ email: "replacement@example.com" }];
      if (state === "event-sponsor-moved") h.store.eventSponsor!.sponsorId = "other-sponsor";
      if (state === "event-sponsor-missing") h.store.eventSponsor = null;
      const before = structuredClone(h.store.clerk);
      const result = await redeem({ user, email });
      expect(result.ok).toBe(false);
      expect(h.store.clerkWrites).toBe(0);
      expect(h.store.clerk).toEqual(before);
      expect(h.store.sponsor.clerkUserId).toBe(state === "wrong-account" ? "other" : null);
      expect(await wizardOk(user, email ?? EMAIL)).toBe(false);
      expect(await authorizePartnerLogoUpload("event", user, email)).toBeNull();
    });
  });
});

describe("provider update before the binding transaction (#860)", () => {
  it.each([...PRESERVED, "attendee"])("a failed binding leaves a %s with no sponsor access and its role intact", async (role) => {
    reset(role);
    h.store.sponsor.clerkUserId = "account-a";
    h.store.failMembership = true;
    await expect(redeem()).rejects.toThrow("Membership unavailable");
    expect(h.store.sponsor.clerkUserId).toBe("account-a");
    expect(h.store.invite).toMatchObject({ status: "PENDING", clerkUserId: null });
    expect(storedRole()).toBe(role === "attendee" ? "sponsor" : role);
    expect(await wizardOk()).toBe(false);
    expect(await authorizePartnerLogoUpload("event", "actor", EMAIL)).toBeNull();
    expect(await sponsorForUser("actor", EMAIL)).toBeNull();
    expect(authorize(storedRole(), "organizer:view")).toBe(false);
  });

  it.each([
    ["revoked", () => Object.assign(h.store.invite, { status: "REVOKED", revokedAt: new Date() })],
    ["removed-contact", () => { h.store.sponsor.contacts = [{ email: "replacement@example.com" }]; }],
    ["event-sponsor-moved", () => { h.store.eventSponsor!.sponsorId = "other-sponsor"; }],
    ["event-sponsor-missing", () => { h.store.eventSponsor = null; }],
  ] as const)("%s while the provider call is pending confers nothing", async (_state, mutate) => {
    for (const role of [...PRESERVED, "attendee"]) {
      reset(role);
      h.store.duringProvider = mutate;
      expect(await redeem()).toMatchObject({ ok: false, code: "invite_revoked" });
      expect(h.store.sponsor.clerkUserId).toBeNull();
      expect(h.store.invite.clerkUserId).toBeNull();
      expect(await wizardOk()).toBe(false);
      expect(await authorizePartnerLogoUpload("event", "actor", EMAIL)).toBeNull();
      expect(storedRole()).toBe(role === "attendee" ? "sponsor" : role);
    }
  });
});

describe("sponsor first (#860)", () => {
  it.each(["speaker", "reviewer"] as const)("a new sponsor who later becomes a %s resumes without a ticket", async (later) => {
    reset(undefined);
    expect(await redeem()).toMatchObject({ ok: true, resumed: false });
    expect(storedRole()).toBe("sponsor");
    // An organizer grants the new responsibility after redemption.
    h.store.clerk.actor = { ...h.store.clerk.actor, role: later };
    if (later === "reviewer") h.store.cfpReviewers.push({ id: "rev", eventId: "event", clerkUserId: "actor", email: EMAIL, status: "ACTIVE" });
    const writes = h.store.clerkWrites;
    expect(await redeem()).toMatchObject({ ok: true, resumed: true });
    expect(await redeem({ ticket: true })).toMatchObject({ ok: false, code: "invite_replayed" });
    expect(h.store.clerkWrites).toBe(writes);
    expect(storedRole()).toBe(later);
    expect(await wizardOk()).toBe(true);
    expect(await authorizePartnerLogoUpload("event", "actor", EMAIL)).toEqual({ id: "invite", sponsorId: "sponsor" });
    const actor = signIn();
    if (later === "speaker") {
      expect(await speakerPortalSubmissionWhere(actor)).toEqual({ clerkUserId: "actor" });
    } else {
      expect(await getEventCfpReviewerAccess("event")).toMatchObject({ role: "reviewer", reviewerId: "rev", clerkUserId: "actor" });
    }
    // Removing the sponsor contact ends sponsor access only.
    h.store.sponsor.contacts = [{ email: "replacement@example.com" }];
    expect(await wizardOk()).toBe(false);
    expect(await authorizePartnerLogoUpload("event", "actor", EMAIL)).toBeNull();
    expect(await sponsorForUser("actor", EMAIL)).toBeNull();
    expect(await redeem()).toMatchObject({ ok: false });
    expect(storedRole()).toBe(later);
    if (later === "reviewer") expect(await getEventCfpReviewerAccess("event")).toMatchObject({ role: "reviewer" });
    else expect(await speakerPortalSubmissionWhere(actor)).toEqual({ clerkUserId: "actor" });
  });
});

describe("role derivation (#860)", () => {
  it("keeps the four responsibilities, admin and sponsor; upgrades everything else", () => {
    for (const role of [...PRESERVED, "admin", "sponsor"]) expect(onboardingRoleAfterRedeem(role)).toBe(role);
    for (const role of ["attendee", undefined, null, "", "superadmin", 7, { role: "admin" }]) expect(onboardingRoleAfterRedeem(role)).toBe("sponsor");
  });
});

describe("Clerk writer sends a merge patch, never a replay (#860)", () => {
  const BINDING = { inviteId: "invite", sponsorId: "sponsor" };
  const IDS = { partnerOnboardingInviteId: "invite", partnerOnboardingSponsorId: "sponsor" };
  const writer = () => createClerkInvitations({ CLERK_SECRET_KEY: "local-test-only" } as never);
  /** Calls the writer the way an untyped caller could, with a third argument the contract does not have. */
  const writeWithExtra = (extra: Meta) =>
    (writer().ensureSponsorRole as unknown as (u: string, b: typeof BINDING, e: Meta) => Promise<void>)("actor", BINDING, extra);
  /** A concurrent provider write (setUserMcpAdmin / setUserSiteAdmin) landing between getUser and the update. */
  const between = (patch: Meta) => { h.store.duringProvider = () => { h.store.clerk.actor = deepMerge(h.store.clerk.actor ?? {}, patch); }; };

  it.each([...PRESERVED, "admin", "sponsor"])("a preserved %s gets a patch of only the two binding IDs, no role key", async (role) => {
    reset(role);
    h.store.clerk.actor.mcpAdmin = true;
    await writer().ensureSponsorRole("actor", BINDING);
    expect(h.store.payloads).toEqual([{ method: "updateUserMetadata", userId: "actor", params: { publicMetadata: IDS } }]);
    expect(h.store.clerk.actor).toEqual({ role, speakerNote: "keep-me", mcpAdmin: true, ...IDS });
  });

  it.each([["attendee", "attendee"], ["new account", undefined], ["unrecognised role", "superadmin"]])("%s: the patch is sponsor plus the binding IDs and nothing else", async (_label, role) => {
    reset(role);
    await writer().ensureSponsorRole("actor", BINDING);
    expect(h.store.payloads).toEqual([{ method: "updateUserMetadata", userId: "actor", params: { publicMetadata: { role: "sponsor", ...IDS } } }]);
  });

  it.each([...PRESERVED, "admin", "sponsor", "attendee"])("MCP access revoked from %s between read and write stays revoked", async (role) => {
    reset(role);
    h.store.clerk.actor.mcpAdmin = true;
    between({ mcpAdmin: null });
    expect(await redeem()).toMatchObject({ ok: true });
    expect(h.store.clerk.actor).not.toHaveProperty("mcpAdmin");
    expect(h.store.payloads.map((p) => p.method)).toEqual(["updateUserMetadata"]);
    expect(h.store.payloads[0].params.publicMetadata).not.toHaveProperty("mcpAdmin");
  });

  it.each(["admin", "sponsor", ...PRESERVED])("a site role revoked from %s between read and write stays revoked", async (role) => {
    reset(role);
    between({ role: null });
    expect(await redeem()).toMatchObject({ ok: true });
    expect(h.store.payloads[0].params.publicMetadata).toEqual(IDS);
    expect(h.store.clerk.actor).toEqual({ speakerNote: "keep-me", ...IDS });
    expect(storedRole()).toBe("attendee");
    expect(authorize(storedRole(), "organizer:view")).toBe(false);
  });

  it.each([...PRESERVED, "sponsor"])("a site role granted to %s between read and write is kept", async (role) => {
    reset(role);
    between({ role: "admin" });
    expect(await redeem()).toMatchObject({ ok: true });
    expect(h.store.payloads[0].params.publicMetadata).toEqual(IDS);
    expect(storedRole()).toBe("admin");
  });

  it("residual window: an account read as attendee is written as sponsor even if a role lands in between", async () => {
    // Clerk metadata has no compare-and-set. The patch for an attendee must carry role: sponsor, so a
    // grant committed in the window is overwritten to sponsor (never elevated); the organizer re-grants.
    reset("attendee");
    between({ role: "speaker" });
    expect(await redeem()).toMatchObject({ ok: true });
    expect(h.store.payloads[0].params.publicMetadata).toEqual({ role: "sponsor", ...IDS });
    expect(storedRole()).toBe("sponsor");
  });

  it.each([...PRESERVED, "admin", "sponsor", "attendee"])("hostile extra metadata, mcpAdmin included, never reaches the provider for %s", async (role) => {
    reset(role);
    await writeWithExtra({
      role: "admin", mcpAdmin: true, partnerOnboardingInviteId: "other", partnerOnboardingSponsorId: "other", unrelated: "x",
    });
    const expected = role === "attendee" ? { role: "sponsor", ...IDS } : IDS;
    expect(h.store.payloads).toEqual([{ method: "updateUserMetadata", userId: "actor", params: { publicMetadata: expected } }]);
    expect(h.store.clerk.actor).toEqual({ role: role === "attendee" ? "sponsor" : role, speakerNote: "keep-me", ...IDS });
  });

  it("hostile extra metadata cannot re-grant MCP access revoked between read and write", async () => {
    reset("speaker");
    h.store.clerk.actor.mcpAdmin = true;
    between({ mcpAdmin: null });
    await writeWithExtra({ mcpAdmin: true });
    expect(h.store.payloads[0].params.publicMetadata).toEqual(IDS);
    expect(h.store.clerk.actor).toEqual({ role: "speaker", speakerNote: "keep-me", ...IDS });
  });
});
