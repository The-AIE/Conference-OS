/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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
  findFirst: vi.fn(),
  update: vi.fn(),
  findUnique: vi.fn(),
  create: vi.fn(),
  updateMany: vi.fn(),
  eventFindUnique: vi.fn(),
  readDemoSessionCookies: vi.fn(),
};

vi.mock("@clerk/nextjs/server", () => ({
  auth: mocks.auth,
  currentUser: mocks.currentUser,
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
      isReviewerAllowedOrganizerPath("/organizer/events/ata/cfp")
    ).toBe(true);
    expect(
      isReviewerAllowedOrganizerPath("/organizer/events/ata/cfp/review")
    ).toBe(true);
    expect(
      isReviewerAllowedOrganizerPath("/organizer/events/ata/tickets")
    ).toBe(false);
    expect(
      isReviewerAllowedOrganizerPath("/organizer/events/ata")
    ).toBe(false);
    expect(
      isReviewerAllowedOrganizerPath("/organizer/events/ata/settings")
    ).toBe(false);
    expect(isReviewerAllowedOrganizerPath("/reviewer")).toBe(false);
  });
});

describe("organizer nav reachability for EventMember (#446)", () => {
  it("hides all organizer segments for every EventMember role (page gates are admin|demo only)", async () => {
    const {
      isOrganizerNavReachableForEventMember,
      filterOrganizerNavForWorkspaceAccess,
    } = await import("../../src/lib/event-member-nav");

    for (const role of ["OWNER", "ADMIN", "REVIEWER"] as const) {
      for (const segment of ["", "overview", "cfp", "tickets", "settings"]) {
        expect(
          isOrganizerNavReachableForEventMember(role, segment)
        ).toBe(false);
      }
    }

    const regs = [
      { segment: "overview", name: "Overview" },
      { segment: "cfp", name: "CFP" },
      { segment: "tickets", name: "Tickets" },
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
    ).toEqual([]);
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
    });
    const { getEventMemberAccess } = await freshMember();
    await getEventMemberAccess("event_1");
    expect(mocks.update).toHaveBeenCalledWith({
      where: { id: "em_2" },
      data: { userId: "user_new" },
    });
  });
});

describe("requireEventWorkspaceAccess pure REVIEWER paths (#446)", () => {
  beforeEach(() => {
    restoreEnv();
    mocks.auth.mockReset();
    mocks.currentUser.mockReset();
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
        "ata",
        "/organizer/events/ata/cfp/review"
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
      "/organizer/events/ata",
      "/organizer/events/ata/tickets",
      "/organizer/events/ata/settings",
      "/organizer/events/ata/schedule",
      "/organizer/events/ata/registrations",
    ];
    for (const path of nonCfpPaths) {
      await expect(
        requireEventWorkspaceAccess("ata", path)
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
      requireEventWorkspaceAccess("ata", "/organizer/events/ata/tickets")
    ).resolves.toEqual({
      mode: "member",
      readOnly: false,
      eventMemberRole: "OWNER",
      reviewerOnly: false,
    });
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

  it("does not demote OWNER when re-inviting as reviewer", async () => {
    mocks.findUnique.mockResolvedValue({ id: "em_o", role: "OWNER" });
    mocks.update.mockResolvedValue({});
    const { upsertEventMemberReviewer } = await freshMember();
    await upsertEventMemberReviewer({
      eventId: "event_1",
      email: "own@example.com",
    });
    expect(mocks.update).toHaveBeenCalledWith({
      where: { id: "em_o" },
      data: { status: "ACTIVE" },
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
