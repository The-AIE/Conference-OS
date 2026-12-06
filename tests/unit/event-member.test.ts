/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUTH_ACTIONS,
  EVENT_MEMBER_PERMISSION_MATRIX,
  EVENT_MEMBER_ROLES,
  authorizeEventMember,
  isAuthzAction,
  isEventMemberRole,
} from "../../src/lib/authz";

const SNAPSHOT_ENV = { ...process.env };

function restoreEnv() {
  for (const key of Object.keys(process.env)) {
    if (!(key in SNAPSHOT_ENV)) delete process.env[key];
  }
  Object.assign(process.env, SNAPSHOT_ENV);
}

const mocks = {
  auth: vi.fn(),
  currentUser: vi.fn(),
  getUserList: vi.fn(),
  findFirst: vi.fn(),
  findMany: vi.fn(async (args: unknown) => {
    const row = await mocks.findFirst(args);
    return row ? [row] : [];
  }),
  update: vi.fn(),
  findUnique: vi.fn(),
  create: vi.fn(),
  updateMany: vi.fn(),
  eventFindUnique: vi.fn(),
  readDemoSessionCookies: vi.fn(),
};

// clerkClient() is the dedup-safe retry path resolveClerkAdminRole() uses on
// a transient currentUser() failure (#920) — a genuinely different mocked
// function from currentUser(), so a test asserting both were called proves
// the retry re-calls the mocked API rather than replaying currentUser().
vi.mock("@clerk/nextjs/server", () => ({
  auth: mocks.auth,
  currentUser: mocks.currentUser,
  clerkClient: async () => ({
    users: { getUserList: mocks.getUserList },
  }),
}));

vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    eventMember: {
      findFirst: mocks.findFirst,
      findMany: mocks.findMany,
      update: mocks.update,
      findUnique: mocks.findUnique,
      create: mocks.create,
      updateMany: mocks.updateMany,
    },
    event: {
      findUnique: mocks.eventFindUnique,
    },
  },
}));

vi.mock("@/lib/demo-mode-session-server", () => ({
  readDemoSessionCookies: () => mocks.readDemoSessionCookies(),
}));

async function freshMember() {
  vi.resetModules();
  return import("../../src/lib/event-member");
}

function verifiedUser(id: string, email: string, role?: string) {
  return {
    id,
    publicMetadata: role ? { role } : {},
    primaryEmailAddressId: "em_1",
    emailAddresses: [
      {
        id: "em_1",
        emailAddress: email,
        verification: { status: "verified" },
      },
    ],
  };
}

describe("EVENT_MEMBER_PERMISSION_MATRIX (#446)", () => {
  it("covers every EventMemberRole and only listed AuthzAction values", () => {
    for (const role of EVENT_MEMBER_ROLES) {
      expect(EVENT_MEMBER_PERMISSION_MATRIX[role]).toBeDefined();
      for (const action of EVENT_MEMBER_PERMISSION_MATRIX[role]) {
        expect(isAuthzAction(action)).toBe(true);
      }
    }
  });

  it("grants pure REVIEWER cfp:review and reviewer:queue only (not event:manage)", () => {
    expect(authorizeEventMember("REVIEWER", "cfp:review")).toBe(true);
    expect(authorizeEventMember("REVIEWER", "reviewer:queue")).toBe(true);
    expect(authorizeEventMember("REVIEWER", "event:manage")).toBe(false);
    expect(authorizeEventMember("REVIEWER", "organizer:view")).toBe(false);
    expect(authorizeEventMember("REVIEWER", "reports:view")).toBe(false);
    expect(authorizeEventMember("REVIEWER", "cfp:approve")).toBe(false);
    expect(authorizeEventMember("REVIEWER", "organizer:admin")).toBe(false);
  });

  it("grants OWNER/ADMIN full event manage + cfp approve", () => {
    for (const role of ["OWNER", "ADMIN"] as const) {
      expect(authorizeEventMember(role, "event:manage")).toBe(true);
      expect(authorizeEventMember(role, "organizer:view")).toBe(true);
      expect(authorizeEventMember(role, "cfp:review")).toBe(true);
      expect(authorizeEventMember(role, "cfp:approve")).toBe(true);
      expect(authorizeEventMember(role, "reports:export")).toBe(true);
    }
  });

  it("is fail-closed for unknown role / action", () => {
    expect(authorizeEventMember(undefined, "cfp:review")).toBe(false);
    expect(authorizeEventMember(null, "cfp:review")).toBe(false);
    expect(authorizeEventMember("SPEAKER", "cfp:review")).toBe(false);
    expect(authorizeEventMember("REVIEWER", "not:real")).toBe(false);
    expect(authorizeEventMember("OWNER", "")).toBe(false);
  });

  it("type guard recognizes EventMember roles", () => {
    expect(isEventMemberRole("OWNER")).toBe(true);
    expect(isEventMemberRole("ADMIN")).toBe(true);
    expect(isEventMemberRole("REVIEWER")).toBe(true);
    expect(isEventMemberRole("admin")).toBe(false);
    expect(isEventMemberRole("reviewer")).toBe(false);
  });

  it("does not invent actions outside AUTH_ACTIONS", () => {
    for (const role of EVENT_MEMBER_ROLES) {
      for (const action of EVENT_MEMBER_PERMISSION_MATRIX[role]) {
        expect(AUTH_ACTIONS).toContain(action);
      }
    }
  });
});

describe("isReviewerAllowedOrganizerPath (#446)", () => {
  it("allows CFP organizer paths only", async () => {
    const { isReviewerAllowedOrganizerPath } = await freshMember();
    expect(
      isReviewerAllowedOrganizerPath("/organizer/events/example-conf/cfp")
    ).toBe(true);
    expect(
      isReviewerAllowedOrganizerPath("/organizer/events/example-conf/cfp/review")
    ).toBe(true);
    expect(
      isReviewerAllowedOrganizerPath("/organizer/events/example-conf/tickets")
    ).toBe(false);
    expect(
      isReviewerAllowedOrganizerPath("/organizer/events/example-conf")
    ).toBe(false);
    expect(
      isReviewerAllowedOrganizerPath("/organizer/events/example-conf/settings")
    ).toBe(false);
    expect(isReviewerAllowedOrganizerPath("/reviewer")).toBe(false);
  });
});

describe("organizer nav reachability for EventMember (#446)", () => {
  it("shows OWNER/ADMIN only pages with event-scoped guards and keeps REVIEWER fail-closed (#233)", async () => {
    const {
      isOrganizerNavReachableForEventMember,
      filterOrganizerNavForWorkspaceAccess,
    } = await import("../../src/lib/event-member-nav");

    for (const role of ["OWNER", "ADMIN"] as const) {
      expect(isOrganizerNavReachableForEventMember(role, "projects")).toBe(true);
      expect(isOrganizerNavReachableForEventMember(role, "speaker-cards")).toBe(true);
      for (const segment of ["", "overview", "cfp", "tickets", "settings"]) {
        expect(
          isOrganizerNavReachableForEventMember(role, segment)
        ).toBe(false);
      }
    }
    for (const segment of ["projects", "speaker-cards", "cfp"]) {
      expect(isOrganizerNavReachableForEventMember("REVIEWER", segment)).toBe(false);
    }
    expect(isOrganizerNavReachableForEventMember(null, "projects")).toBe(false);
    expect(isOrganizerNavReachableForEventMember(undefined, "projects")).toBe(false);

    const regs = [
      { segment: "overview", name: "Overview" },
      { segment: "cfp", name: "CFP" },
      { segment: "tickets", name: "Tickets" },
      { segment: "projects", name: "Projects" },
      { segment: "speaker-cards", name: "Speaker Cards" },
    ];
    expect(
      filterOrganizerNavForWorkspaceAccess(regs, {
        mode: "member",
        eventMemberRole: "REVIEWER",
      })
    ).toEqual([]);
    expect(
      filterOrganizerNavForWorkspaceAccess(regs, {
        mode: "member",
        eventMemberRole: "OWNER",
      })
    ).toEqual([
      { segment: "projects", name: "Projects" },
      { segment: "speaker-cards", name: "Speaker Cards" },
    ]);
    expect(
      filterOrganizerNavForWorkspaceAccess(regs, {
        mode: "admin",
        eventMemberRole: null,
      })
    ).toEqual(regs);
    expect(
      filterOrganizerNavForWorkspaceAccess(regs, {
        mode: "demo",
        eventMemberRole: null,
      })
    ).toEqual(regs);
  });
});

describe("getEventMemberAccess (#446)", () => {
  beforeEach(() => {
    restoreEnv();
    mocks.auth.mockReset();
    mocks.currentUser.mockReset();
    mocks.findFirst.mockReset();
    mocks.update.mockReset();
    process.env.CLERK_SECRET_KEY = "sk_test_live_configured_key";
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY =
      "pk_test_live_configured_key";
    mocks.update.mockResolvedValue({});
  });

  afterEach(() => {
    restoreEnv();
    vi.clearAllMocks();
  });

  it("returns global_admin for Clerk admin without DB membership", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_admin" });
    mocks.currentUser.mockResolvedValue(
      verifiedUser("user_admin", "admin@example.com", "admin")
    );
    const { getEventMemberAccess, eventMemberAllows } = await freshMember();
    const access = await getEventMemberAccess("event_1");
    expect(access).toEqual({
      kind: "global_admin",
      clerkUserId: "user_admin",
      eventMemberRole: null,
    });
    expect(eventMemberAllows(access, "event:manage")).toBe(true);
    expect(eventMemberAllows(access, "cfp:approve")).toBe(true);
    expect(mocks.findFirst).not.toHaveBeenCalled();
  });

  it("returns member REVIEWER and denies event:manage", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_rev" });
    mocks.currentUser.mockResolvedValue(
      verifiedUser("user_rev", "rev@example.com")
    );
    mocks.findFirst.mockResolvedValue({
      id: "em_1",
      role: "REVIEWER",
      userId: "user_rev",
      status: "ACTIVE",
    });
    const { getEventMemberAccess, eventMemberAllows } = await freshMember();
    const access = await getEventMemberAccess("event_1");
    expect(access).toEqual({
      kind: "member",
      clerkUserId: "user_rev",
      eventMemberRole: "REVIEWER",
      memberId: "em_1",
    });
    expect(eventMemberAllows(access, "cfp:review")).toBe(true);
    expect(eventMemberAllows(access, "event:manage")).toBe(false);
    expect(eventMemberAllows(access, "cfp:approve")).toBe(false);
  });

  it("returns null when no membership (fail-closed)", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_x" });
    mocks.currentUser.mockResolvedValue(
      verifiedUser("user_x", "x@example.com")
    );
    mocks.findFirst.mockResolvedValue(null);
    const { getEventMemberAccess, eventMemberAllows } = await freshMember();
    const access = await getEventMemberAccess("event_1");
    expect(access).toBeNull();
    expect(eventMemberAllows(access, "cfp:review")).toBe(false);
  });

  it("does not carry a membership from one event into another", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_rev" });
    mocks.currentUser.mockResolvedValue(
      verifiedUser("user_rev", "rev@example.com")
    );
    mocks.findFirst.mockImplementation(
      ({ where }: { where: { eventId: string } }) =>
        where.eventId === "event_1"
          ? {
              id: "em_1",
              role: "REVIEWER",
              userId: "user_rev",
              status: "ACTIVE",
            }
          : null
    );

    const { getEventMemberAccess, eventMemberAllows } = await freshMember();
    const eventOne = await getEventMemberAccess("event_1");
    const eventTwo = await getEventMemberAccess("event_2");

    expect(eventMemberAllows(eventOne, "cfp:review")).toBe(true);
    expect(eventTwo).toBeNull();
    expect(eventMemberAllows(eventTwo, "cfp:review")).toBe(false);
    expect(mocks.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ eventId: "event_2" }),
      })
    );
  });

  it("auto-links userId when matched by email", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_new" });
    mocks.currentUser.mockResolvedValue(
      verifiedUser("user_new", "new@example.com")
    );
    mocks.findFirst.mockResolvedValue({
      id: "em_2",
      role: "ADMIN",
      userId: null,
      status: "ACTIVE",
      email: "new@example.com",
    });
    const { getEventMemberAccess } = await freshMember();
    await getEventMemberAccess("event_1");
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: { id: "em_2", status: "ACTIVE", userId: null },
      data: { userId: "user_new" },
    });
  });

  it("does not trust a stored user id whose email disagrees with the caller", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_poison" });
    mocks.currentUser.mockResolvedValue(
      verifiedUser("user_poison", "poison@example.com")
    );
    mocks.findFirst.mockResolvedValue({
      id: "em_poison",
      role: "OWNER",
      userId: "user_poison",
      status: "ACTIVE",
      email: "other@example.com",
    });
    const { getEventMemberAccess } = await freshMember();
    await expect(getEventMemberAccess("event_1")).resolves.toBeNull();
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it("prefers ADMIN on the current email over a CHECKIN row linked to an old email", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_lead" });
    mocks.currentUser.mockResolvedValue(
      verifiedUser("user_lead", "lead@example.com")
    );
    mocks.findMany.mockResolvedValueOnce([
      {
        id: "em_check",
        role: "CHECKIN",
        userId: "user_lead",
        status: "ACTIVE",
        email: "old@example.com",
      },
      {
        id: "em_admin",
        role: "ADMIN",
        userId: null,
        status: "ACTIVE",
        email: "lead@example.com",
      },
    ]);
    const { getEventMemberAccess } = await freshMember();
    await expect(getEventMemberAccess("event_1")).resolves.toEqual({
      kind: "member",
      clerkUserId: "user_lead",
      eventMemberRole: "ADMIN",
      memberId: "em_admin",
    });
  });
});

describe("requireEventWorkspaceAccess pure REVIEWER paths (#446)", () => {
  beforeEach(() => {
    restoreEnv();
    mocks.auth.mockReset();
    mocks.currentUser.mockReset();
    mocks.getUserList.mockReset();
    mocks.findFirst.mockReset();
    mocks.update.mockReset();
    mocks.eventFindUnique.mockReset();
    mocks.readDemoSessionCookies.mockReset();
    process.env.CLERK_SECRET_KEY = "sk_test_live_configured_key";
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY =
      "pk_test_live_configured_key";
    mocks.update.mockResolvedValue({});
    mocks.eventFindUnique.mockResolvedValue({
      id: "event_1",
      demoMode: false,
    });
  });

  afterEach(() => {
    restoreEnv();
    vi.clearAllMocks();
  });

  it("allows REVIEWER on CFP path", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_rev" });
    mocks.currentUser.mockResolvedValue(
      verifiedUser("user_rev", "rev@example.com")
    );
    mocks.findFirst.mockResolvedValue({
      id: "em_1",
      role: "REVIEWER",
      userId: "user_rev",
      status: "ACTIVE",
    });
    const { requireEventWorkspaceAccess } = await freshMember();
    await expect(
      requireEventWorkspaceAccess(
        "example-conf",
        "/organizer/events/example-conf/cfp/review"
      )
    ).resolves.toEqual({
      mode: "member",
      readOnly: false,
      eventMemberRole: "REVIEWER",
      reviewerOnly: true,
    });
  });

  it("redirects REVIEWER off non-CFP organizer path (fail-closed)", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_rev" });
    mocks.currentUser.mockResolvedValue(
      verifiedUser("user_rev", "rev@example.com")
    );
    mocks.findFirst.mockResolvedValue({
      id: "em_1",
      role: "REVIEWER",
      userId: "user_rev",
      status: "ACTIVE",
    });
    const { requireEventWorkspaceAccess } = await freshMember();
    // Non-CFP organizer surfaces must not remain reachable for pure REVIEWER.
    const nonCfpPaths = [
      "/organizer/events/example-conf",
      "/organizer/events/example-conf/tickets",
      "/organizer/events/example-conf/settings",
      "/organizer/events/example-conf/schedule",
      "/organizer/events/example-conf/registrations",
    ];
    for (const path of nonCfpPaths) {
      await expect(
        requireEventWorkspaceAccess("example-conf", path)
      ).rejects.toThrow("REDIRECT:/reviewer");
    }
  });

  it("allows OWNER full event workspace", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_own" });
    mocks.currentUser.mockResolvedValue(
      verifiedUser("user_own", "own@example.com")
    );
    mocks.findFirst.mockResolvedValue({
      id: "em_own",
      role: "OWNER",
      userId: "user_own",
      status: "ACTIVE",
    });
    const { requireEventWorkspaceAccess } = await freshMember();
    await expect(
      requireEventWorkspaceAccess("example-conf", "/organizer/events/example-conf/tickets")
    ).resolves.toEqual({
      mode: "member",
      readOnly: false,
      eventMemberRole: "OWNER",
      reviewerOnly: false,
    });
  });
});

describe("requireEventWorkspaceAccess demo interstitial (#1068)", () => {
  beforeEach(() => {
    restoreEnv();
    mocks.auth.mockReset();
    mocks.currentUser.mockReset();
    mocks.getUserList.mockReset();
    mocks.findFirst.mockReset();
    mocks.eventFindUnique.mockReset();
    mocks.readDemoSessionCookies.mockReset();
    process.env.CLERK_SECRET_KEY = "sk_test_live_configured_key";
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = "pk_test_live_configured_key";
    mocks.auth.mockResolvedValue({ userId: null });
    mocks.currentUser.mockResolvedValue(null);
    mocks.findFirst.mockResolvedValue(null);
    mocks.readDemoSessionCookies.mockResolvedValue({
      active: false,
      eventSlug: null,
    });
  });

  afterEach(() => {
    restoreEnv();
    vi.clearAllMocks();
  });

  it("redirects cold visitor on demoMode event to /demo-preview (not sign-in)", async () => {
    mocks.eventFindUnique.mockResolvedValue({ id: "event_1", demoMode: true });
    const { requireEventWorkspaceAccess } = await freshMember();
    await expect(
      requireEventWorkspaceAccess("example-conf", "/organizer/events/example-conf/checkin")
    ).rejects.toThrow(/REDIRECT:\/demo-preview\?event=example-conf/);
  });

  it("still fails closed to sign-in for non-demo events without membership", async () => {
    mocks.eventFindUnique.mockResolvedValue({ id: "event_1", demoMode: false });
    const { requireEventWorkspaceAccess } = await freshMember();
    await expect(
      requireEventWorkspaceAccess("example-conf", "/organizer/events/example-conf/checkin")
    ).rejects.toThrow(/REDIRECT:\/sign-in/);
  });
});

describe("requireEventWorkspaceAccess global-admin + transient Clerk failure paths (#920)", () => {
  beforeEach(() => {
    restoreEnv();
    mocks.auth.mockReset();
    mocks.currentUser.mockReset();
    mocks.getUserList.mockReset();
    mocks.findFirst.mockReset();
    mocks.update.mockReset();
    mocks.eventFindUnique.mockReset();
    mocks.readDemoSessionCookies.mockReset();
    process.env.CLERK_SECRET_KEY = "sk_test_live_configured_key";
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY =
      "pk_test_live_configured_key";
    mocks.readDemoSessionCookies.mockResolvedValue({
      active: false,
      eventSlug: null,
    });
    mocks.eventFindUnique.mockResolvedValue({
      id: "event_1",
      demoMode: false,
    });
    // No EventMember row matches unless a test overrides it.
    mocks.findFirst.mockResolvedValue(null);
  });

  afterEach(() => {
    restoreEnv();
    vi.clearAllMocks();
  });

  it("allows global admin (Clerk role=admin) full workspace mode on the clean, non-retried path", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_admin" });
    mocks.currentUser.mockResolvedValue(
      verifiedUser("user_admin", "admin@example.com", "admin")
    );
    const { requireEventWorkspaceAccess } = await freshMember();
    await expect(
      requireEventWorkspaceAccess("example-conf", "/organizer/events/example-conf")
    ).resolves.toEqual({
      mode: "admin",
      readOnly: false,
      eventMemberRole: null,
      reviewerOnly: false,
    });
    // Admin short-circuit must not touch the DB at all.
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.getUserList).not.toHaveBeenCalled();
  });

  it("retries via clerkClient().users.getUserList() on a transient currentUser() failure and still grants global admin (#920)", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_admin" });
    mocks.currentUser.mockRejectedValueOnce(new Error("clerk backend blip"));
    mocks.getUserList.mockResolvedValueOnce({
      data: [{ id: "user_admin", publicMetadata: { role: "admin" } }],
      totalCount: 1,
    });
    const { requireEventWorkspaceAccess } = await freshMember();
    await expect(
      requireEventWorkspaceAccess("example-conf", "/organizer/events/example-conf")
    ).resolves.toEqual({
      mode: "admin",
      readOnly: false,
      eventMemberRole: null,
      reviewerOnly: false,
    });
    expect(mocks.currentUser).toHaveBeenCalledTimes(1);
    // Proves the retry genuinely re-calls a DIFFERENT mocked API, not just
    // currentUser() again (the ineffective PR #944 approach, defeated by
    // Next's per-request fetch deduplication).
    expect(mocks.getUserList).toHaveBeenCalledTimes(1);
    expect(mocks.getUserList).toHaveBeenCalledWith({
      userId: ["user_admin"],
      limit: 1,
    });
  });

  it("fails closed to /auth-retry (not /unauthorized) when both the currentUser() call and the retry fail, with no EventMember/demo access either", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_admin" });
    mocks.currentUser.mockRejectedValue(new Error("clerk backend down"));
    mocks.getUserList.mockRejectedValue(new Error("clerk backend still down"));

    const { requireEventWorkspaceAccess } = await freshMember();
    await expect(
      requireEventWorkspaceAccess("example-conf", "/organizer/events/example-conf")
    ).rejects.toThrow(/^REDIRECT:\/auth-retry/);
    // resolveClerkAdminRole() makes one currentUser() attempt plus one
    // getUserList() retry attempt. getEventMemberAccess() now shares the
    // same dedup-safe resolveClerkCurrentUser() helper (fixing a real gap a
    // cross-vendor review round found: a raw currentUser() call there could
    // replay resolveClerkAdminRole()'s cached rejection and incorrectly
    // fail-closed a legitimate non-admin EventMember even when the retry
    // endpoint had a real answer), so on a genuine both-attempts-fail
    // outage it makes its own full two-attempt pass too: 2 currentUser()
    // calls and 2 getUserList() calls in total. The important structural
    // assertion is unchanged from before: the fail-closed fallback at the
    // bottom of requireEventWorkspaceAccess does NOT re-derive the admin
    // check a THIRD time via a redundant resolveClerkAdminRole() call (that
    // would triple the worst-case latency of an already-transient failure).
    expect(mocks.currentUser).toHaveBeenCalledTimes(2);
    expect(mocks.getUserList).toHaveBeenCalledTimes(2);
  });

  it("a transient currentUser() failure that resolves via retry to a non-admin role does not incorrectly fail-closed a real EventMember", async () => {
    // Regression coverage for a cross-vendor review finding: before
    // getEventMemberAccess() shared resolveClerkCurrentUser(), it made its
    // own raw currentUser() call, which replayed resolveClerkAdminRole()'s
    // cached rejection from attempt 1 and fail-closed this user to
    // /unauthorized even though the retry (getUserList) had already
    // confirmed a real, non-admin identity with an active EventMember row.
    mocks.auth.mockResolvedValue({ userId: "user_rev" });
    mocks.currentUser.mockRejectedValue(new Error("clerk backend blip"));
    mocks.getUserList.mockResolvedValue({
      data: [verifiedUser("user_rev", "rev@example.com")],
      totalCount: 1,
    });
    mocks.findFirst.mockResolvedValue({
      id: "em_1",
      role: "REVIEWER",
      userId: "user_rev",
      status: "ACTIVE",
    });
    const { requireEventWorkspaceAccess } = await freshMember();
    await expect(
      requireEventWorkspaceAccess("example-conf", "/organizer/events/example-conf/cfp/review")
    ).resolves.toEqual({
      mode: "member",
      readOnly: false,
      eventMemberRole: "REVIEWER",
      reviewerOnly: true,
    });
    // Both resolveClerkAdminRole() (the global-admin check) and
    // getEventMemberAccess()'s own resolveClerkCurrentUser() call hit the
    // same rejected currentUser() and retry via getUserList() — proving
    // getEventMemberAccess shares the dedup-safe retry rather than an
    // unprotected currentUser() call.
    expect(mocks.currentUser).toHaveBeenCalledTimes(2);
    expect(mocks.getUserList).toHaveBeenCalledTimes(2);
  });

  it("a clean non-admin, non-member result fails closed to /unauthorized (not /auth-retry) and never retries", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_attendee" });
    mocks.currentUser.mockResolvedValue(
      verifiedUser("user_attendee", "attendee@example.com", "attendee")
    );

    const { requireEventWorkspaceAccess } = await freshMember();
    await expect(
      requireEventWorkspaceAccess("example-conf", "/organizer/events/example-conf")
    ).rejects.toThrow("REDIRECT:/unauthorized");
    expect(mocks.getUserList).not.toHaveBeenCalled();
  });
});

describe("requireEventScopedPageAccess (#972 round 2 — page-level authz)", () => {
  // Cross-vendor review, HIGH finding: the Production Hub project pages
  // called requireAdminOrDemoEvent (admin|demo only) even though the
  // drawer's own server actions already use event-scoped tasks:view /
  // tasks:manage — an OWNER/ADMIN EventMember who passes the event
  // workspace layout could never reach the page itself. This proves the
  // real end-to-end authorization chain (identity → getEventMemberAccess →
  // eventMemberAllows), not just a mocked gate — see also the page-level
  // render test in tests/unit/projects-page-authz.test.ts.
  beforeEach(() => {
    restoreEnv();
    mocks.auth.mockReset();
    mocks.currentUser.mockReset();
    mocks.getUserList.mockReset();
    mocks.findFirst.mockReset();
    mocks.update.mockReset();
    mocks.eventFindUnique.mockReset();
    mocks.readDemoSessionCookies.mockReset();
    process.env.CLERK_SECRET_KEY = "sk_test_live_configured_key";
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY =
      "pk_test_live_configured_key";
    mocks.update.mockResolvedValue({});
    mocks.readDemoSessionCookies.mockResolvedValue({
      active: false,
      eventSlug: null,
    });
    mocks.eventFindUnique.mockResolvedValue({
      id: "event_1",
      demoMode: false,
    });
  });

  afterEach(() => {
    restoreEnv();
    vi.clearAllMocks();
  });

  it("grants a real site admin full access without ever querying EventMember", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_admin" });
    mocks.currentUser.mockResolvedValue(
      verifiedUser("user_admin", "admin@example.com", "admin")
    );
    const { requireEventScopedPageAccess } = await freshMember();
    await expect(
      requireEventScopedPageAccess("example-conf", "event_1", "tasks:view", "tasks:manage")
    ).resolves.toEqual({ mode: "admin", readOnly: false });
    expect(mocks.findFirst).not.toHaveBeenCalled();
  });

  it("admits an event OWNER (not a site-global admin) holding tasks:view, fully read-write via tasks:manage", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_own" });
    mocks.currentUser.mockResolvedValue(
      verifiedUser("user_own", "own@example.com")
    );
    mocks.findFirst.mockResolvedValue({
      id: "em_own",
      role: "OWNER",
      userId: "user_own",
      status: "ACTIVE",
    });
    const { requireEventScopedPageAccess } = await freshMember();
    await expect(
      requireEventScopedPageAccess("example-conf", "event_1", "tasks:view", "tasks:manage")
    ).resolves.toEqual({ mode: "member", readOnly: false });
  });

  it("admits an ADMIN event member the same way", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_adm" });
    mocks.currentUser.mockResolvedValue(
      verifiedUser("user_adm", "adm@example.com")
    );
    mocks.findFirst.mockResolvedValue({
      id: "em_adm",
      role: "ADMIN",
      userId: "user_adm",
      status: "ACTIVE",
    });
    const { requireEventScopedPageAccess } = await freshMember();
    await expect(
      requireEventScopedPageAccess("example-conf", "event_1", "tasks:view", "tasks:manage")
    ).resolves.toEqual({ mode: "member", readOnly: false });
  });

  it("marks readOnly:true for a member holding the view action but not the manage action", async () => {
    // No real EventMemberRole is tasks:view-without-tasks:manage today, so
    // this exercises the readOnly mechanism generically with a role/action
    // pair that IS split that way: REVIEWER has cfp:review but not
    // cfp:approve.
    mocks.auth.mockResolvedValue({ userId: "user_rev" });
    mocks.currentUser.mockResolvedValue(
      verifiedUser("user_rev", "rev@example.com")
    );
    mocks.findFirst.mockResolvedValue({
      id: "em_rev",
      role: "REVIEWER",
      userId: "user_rev",
      status: "ACTIVE",
    });
    const { requireEventScopedPageAccess } = await freshMember();
    await expect(
      requireEventScopedPageAccess("example-conf", "event_1", "cfp:review", "cfp:approve")
    ).resolves.toEqual({ mode: "member", readOnly: true });
  });

  it("fails closed to /unauthorized for a REVIEWER lacking the required view action (tasks:view)", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_rev" });
    mocks.currentUser.mockResolvedValue(
      verifiedUser("user_rev", "rev@example.com")
    );
    mocks.findFirst.mockResolvedValue({
      id: "em_rev",
      role: "REVIEWER",
      userId: "user_rev",
      status: "ACTIVE",
    });
    const { requireEventScopedPageAccess } = await freshMember();
    await expect(
      requireEventScopedPageAccess("example-conf", "event_1", "tasks:view", "tasks:manage")
    ).rejects.toThrow("REDIRECT:/unauthorized");
  });

  it("fails closed to /unauthorized for a signed-in non-member with no demo mode", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_attendee" });
    mocks.currentUser.mockResolvedValue(
      verifiedUser("user_attendee", "attendee@example.com", "attendee")
    );
    mocks.findFirst.mockResolvedValue(null);
    const { requireEventScopedPageAccess } = await freshMember();
    await expect(
      requireEventScopedPageAccess("example-conf", "event_1", "tasks:view", "tasks:manage")
    ).rejects.toThrow("REDIRECT:/unauthorized");
  });

  it("admits an opted-in demo-preview session as read-only", async () => {
    mocks.auth.mockResolvedValue({ userId: null });
    mocks.currentUser.mockResolvedValue(null);
    mocks.eventFindUnique.mockResolvedValue({ id: "event_1", demoMode: true });
    mocks.readDemoSessionCookies.mockResolvedValue({
      active: true,
      eventSlug: "example-conf",
    });
    const { requireEventScopedPageAccess } = await freshMember();
    await expect(
      requireEventScopedPageAccess("example-conf", "event_1", "tasks:view", "tasks:manage")
    ).resolves.toEqual({ mode: "demo", readOnly: true });
  });

  it("sends cold demoMode visitor without cookie to interstitial (#1068)", async () => {
    mocks.auth.mockResolvedValue({ userId: null });
    mocks.currentUser.mockResolvedValue(null);
    mocks.eventFindUnique.mockResolvedValue({ id: "event_1", demoMode: true });
    mocks.readDemoSessionCookies.mockResolvedValue({
      active: false,
      eventSlug: null,
    });
    const { requireEventScopedPageAccess } = await freshMember();
    await expect(
      requireEventScopedPageAccess("example-conf", "event_1", "tasks:view", "tasks:manage")
    ).rejects.toThrow(/REDIRECT:\/demo-preview\?event=example-conf/);
  });
});

describe("hasDemoPreviewViewAccess (#972 round 10 review, MEDIUM finding)", () => {
  // Server-Action-safe counterpart to requireEventScopedPageAccess's demo
  // branch above — same authoritative signal (DB demoMode column AND an
  // explicit demo-preview session cookie opt-in), just returning a boolean
  // instead of redirecting, since Server Actions can't redirect(). Added so
  // task-collab-actions.ts's listTaskCollabAction can grant demo-preview
  // visitors the SAME read access the page already decided to show them,
  // without duplicating the page gate's full redirect-based contract.
  beforeEach(() => {
    mocks.eventFindUnique.mockReset();
    mocks.readDemoSessionCookies.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("grants access when demoMode is true AND the demo-preview session cookie is active", async () => {
    mocks.eventFindUnique.mockResolvedValue({ demoMode: true });
    mocks.readDemoSessionCookies.mockResolvedValue({
      active: true,
      eventSlug: "example-conf",
    });
    const { hasDemoPreviewViewAccess } = await freshMember();
    await expect(hasDemoPreviewViewAccess("event_1")).resolves.toBe(true);
  });

  it("denies when demoMode is true but there is no active session cookie (never auto-grants on demoMode alone)", async () => {
    mocks.eventFindUnique.mockResolvedValue({ demoMode: true });
    mocks.readDemoSessionCookies.mockResolvedValue({
      active: false,
      eventSlug: null,
    });
    const { hasDemoPreviewViewAccess } = await freshMember();
    await expect(hasDemoPreviewViewAccess("event_1")).resolves.toBe(false);
  });

  it("denies when demoMode is false, even with an active session cookie (a forged/stale cookie can't grant access to a real event)", async () => {
    mocks.eventFindUnique.mockResolvedValue({ demoMode: false });
    mocks.readDemoSessionCookies.mockResolvedValue({
      active: true,
      eventSlug: "example-conf",
    });
    const { hasDemoPreviewViewAccess } = await freshMember();
    await expect(hasDemoPreviewViewAccess("event_1")).resolves.toBe(false);
  });

  it("fails closed (false) when the event lookup throws", async () => {
    mocks.eventFindUnique.mockRejectedValue(new Error("db down"));
    const { hasDemoPreviewViewAccess } = await freshMember();
    await expect(hasDemoPreviewViewAccess("event_1")).resolves.toBe(false);
  });

  it("fails closed (false) when the event does not exist", async () => {
    mocks.eventFindUnique.mockResolvedValue(null);
    const { hasDemoPreviewViewAccess } = await freshMember();
    await expect(hasDemoPreviewViewAccess("event_1")).resolves.toBe(false);
  });
});

describe("upsert/softRemove EventMember REVIEWER bridge (#446)", () => {
  beforeEach(() => {
    restoreEnv();
    mocks.findUnique.mockReset();
    mocks.create.mockReset();
    mocks.update.mockReset();
    mocks.updateMany.mockReset();
  });

  afterEach(() => {
    restoreEnv();
    vi.clearAllMocks();
  });

  it("creates REVIEWER membership when none exists", async () => {
    mocks.findUnique.mockResolvedValue(null);
    mocks.create.mockResolvedValue({ id: "em_new" });
    const { upsertEventMemberReviewer } = await freshMember();
    await expect(
      upsertEventMemberReviewer({
        eventId: "event_1",
        email: "  Ada@Example.COM ",
      })
    ).resolves.toEqual({ id: "em_new" });
    expect(mocks.create).toHaveBeenCalledWith({
      data: {
        eventId: "event_1",
        email: "ada@example.com",
        role: "REVIEWER",
        status: "ACTIVE",
        userId: null,
      },
      select: { id: true },
    });
  });

  it("does not demote or reactivate CHECKIN when re-inviting as reviewer", async () => {
    mocks.findUnique.mockResolvedValue({ id: "em_c", role: "CHECKIN" });
    const { upsertEventMemberReviewer } = await freshMember();
    await expect(
      upsertEventMemberReviewer({
        eventId: "event_1",
        email: "door@example.com",
      }),
    ).resolves.toEqual({ id: "em_c" });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("does not demote or reactivate OWNER when re-inviting as reviewer", async () => {
    mocks.findUnique.mockResolvedValue({ id: "em_o", role: "OWNER" });
    const { upsertEventMemberReviewer } = await freshMember();
    await expect(
      upsertEventMemberReviewer({
        eventId: "event_1",
        email: "own@example.com",
      }),
    ).resolves.toEqual({ id: "em_o" });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("reactivates a removed REVIEWER without changing the role", async () => {
    mocks.findUnique.mockResolvedValue({ id: "em_r", role: "REVIEWER" });
    mocks.update.mockResolvedValue({});
    const { upsertEventMemberReviewer } = await freshMember();
    await upsertEventMemberReviewer({
      eventId: "event_1",
      email: "rev@example.com",
    });
    expect(mocks.update).toHaveBeenCalledWith({
      where: { id: "em_r" },
      data: { status: "ACTIVE", role: "REVIEWER" },
    });
  });

  it("soft-removes only REVIEWER rows", async () => {
    mocks.updateMany.mockResolvedValue({ count: 1 });
    const { softRemoveEventMemberReviewer } = await freshMember();
    await softRemoveEventMemberReviewer({
      eventId: "event_1",
      email: "rev@example.com",
    });
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: {
        eventId: "event_1",
        email: "rev@example.com",
        role: "REVIEWER",
        status: "ACTIVE",
      },
      data: { status: "REMOVED" },
    });
  });
});

describe("general upsert/softRemove EventMember (#970 Production Hub team page)", () => {
  beforeEach(() => {
    restoreEnv();
    mocks.findUnique.mockReset();
    mocks.create.mockReset();
    mocks.update.mockReset();
    mocks.updateMany.mockReset();
  });

  afterEach(() => {
    restoreEnv();
    vi.clearAllMocks();
  });

  it("reports changed:true and sets the requested role when creating a brand-new member", async () => {
    mocks.findUnique.mockResolvedValue(null);
    mocks.create.mockResolvedValue({ id: "em_new" });
    const { upsertEventMember } = await freshMember();
    await expect(
      upsertEventMember({ eventId: "event_1", email: "new@example.com", role: "ADMIN" })
    ).resolves.toEqual({ id: "em_new", changed: true });
    expect(mocks.create).toHaveBeenCalledWith({
      data: {
        eventId: "event_1",
        email: "new@example.com",
        role: "ADMIN",
        status: "ACTIVE",
        userId: null,
      },
      select: { id: true },
    });
  });

  it("DOES change role on an existing row, unlike the REVIEWER-only bridge above", async () => {
    mocks.findUnique.mockResolvedValue({
      id: "em_1",
      status: "ACTIVE",
      role: "REVIEWER",
      userId: null,
    });
    mocks.update.mockResolvedValue({});
    const { upsertEventMember } = await freshMember();
    const result = await upsertEventMember({
      eventId: "event_1",
      email: "promote@example.com",
      role: "ADMIN",
    });
    expect(result).toEqual({ id: "em_1", changed: true });
    expect(mocks.update).toHaveBeenCalledWith({
      where: { id: "em_1" },
      data: { status: "ACTIVE", role: "ADMIN" },
    });
  });

  it("reports changed:false for a genuine no-op — already ACTIVE, same role, no new userId", async () => {
    mocks.findUnique.mockResolvedValue({
      id: "em_1",
      status: "ACTIVE",
      role: "ADMIN",
      userId: null,
    });
    mocks.update.mockResolvedValue({});
    const { upsertEventMember } = await freshMember();
    const result = await upsertEventMember({
      eventId: "event_1",
      email: "same@example.com",
      role: "ADMIN",
    });
    expect(result).toEqual({ id: "em_1", changed: false });
  });

  it("reports changed:true when reactivating a REMOVED row even with the same role", async () => {
    mocks.findUnique.mockResolvedValue({
      id: "em_1",
      status: "REMOVED",
      role: "ADMIN",
      userId: null,
    });
    mocks.update.mockResolvedValue({});
    const { upsertEventMember } = await freshMember();
    const result = await upsertEventMember({
      eventId: "event_1",
      email: "reactivate@example.com",
      role: "ADMIN",
    });
    expect(result).toEqual({ id: "em_1", changed: true });
  });

  it("removes any ACTIVE role (not REVIEWER-only) and reports removed:true", async () => {
    mocks.updateMany.mockResolvedValue({ count: 1 });
    const { softRemoveEventMember } = await freshMember();
    await expect(
      softRemoveEventMember({ eventId: "event_1", email: "owner@example.com" })
    ).resolves.toEqual({ removed: true });
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: { eventId: "event_1", email: "owner@example.com", status: "ACTIVE" },
      data: { status: "REMOVED" },
    });
  });

  it("reports removed:false for an unknown email or an already-REMOVED row", async () => {
    mocks.updateMany.mockResolvedValue({ count: 0 });
    const { softRemoveEventMember } = await freshMember();
    await expect(
      softRemoveEventMember({ eventId: "event_1", email: "ghost@example.com" })
    ).resolves.toEqual({ removed: false });
  });
});

it("picks CHECKIN when it is the only event role", async () => {
  const { pickHighestEventMemberRole } = await freshMember();
  expect(pickHighestEventMemberRole(["CHECKIN"])).toBe("CHECKIN");
  expect(pickHighestEventMemberRole([])).toBeNull();
  expect(pickHighestEventMemberRole(["CHECKIN", "REVIEWER"])).toBe("REVIEWER");
  expect(pickHighestEventMemberRole(["ADMIN", "CHECKIN"])).toBe("ADMIN");
});

it("private demos never grant member-layout, action-page, or read-action preview access (#528)", async () => {
  mocks.auth.mockResolvedValue({ userId: null });
  mocks.eventFindUnique.mockResolvedValue({ id: "private", demoMode: true, visibility: "PRIVATE" });
  mocks.readDemoSessionCookies.mockResolvedValue({ active: true, eventSlug: "public-demo" });
  const member = await freshMember();
  expect(await member.hasDemoPreviewViewAccess("private")).toBe(false);
  await expect(member.requireEventWorkspaceAccess("private-demo")).rejects.toThrow();
  await expect(member.requireEventScopedPageAccess("private-demo", "private", "tasks:view", "tasks:manage")).rejects.toThrow();
});
