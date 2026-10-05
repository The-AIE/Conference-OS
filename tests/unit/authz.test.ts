/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const authMocks = vi.hoisted(() => ({
  redirect: vi.fn((url: string) => {
    const err = new Error(`REDIRECT:${url}`);
    throw err;
  }),
  requireAuth: vi.fn(),
  getCurrentUser: vi.fn(),
  isClerkConfigured: true,
}));

vi.mock("next/navigation", () => ({
  redirect: authMocks.redirect,
}));

vi.mock("@/lib/auth", () => ({
  requireAuth: authMocks.requireAuth,
  getCurrentUser: authMocks.getCurrentUser,
  get isClerkConfigured() {
    return authMocks.isClerkConfigured;
  },
}));

import {
  AUTH_ACTIONS,
  DEFAULT_ROLE_HOME_PATH,
  EVENT_MEMBER_PERMISSION_MATRIX,
  EVENT_MEMBER_ROLES,
  PERMISSION_MATRIX,
  ROLE_HOME_PATHS,
  authorize,
  authorizeEventMember,
  isAuthzAction,
  isEventMemberRole,
  isUserRole,
  requireAuthorized,
  resolvePostSignInPath,
  type AuthzAction,
} from "../../src/lib/authz";
import type { UserRole } from "../../src/lib/auth";

const ALL_ROLES: UserRole[] = [
  "admin",
  "speaker",
  "sponsor",
  "attendee",
  "reviewer",
  "promoter",
  "checkin",
];

describe("PERMISSION_MATRIX (#419)", () => {
  it("covers every UserRole and only listed AuthzAction values", () => {
    expect(Object.keys(PERMISSION_MATRIX).sort()).toEqual(
      [...ALL_ROLES].sort()
    );
    expect(Object.keys(PERMISSION_MATRIX)).toHaveLength(ALL_ROLES.length);
    for (const role of ALL_ROLES) {
      expect(PERMISSION_MATRIX[role].length).toBeGreaterThan(0);
      for (const action of PERMISSION_MATRIX[role]) {
        expect(AUTH_ACTIONS).toContain(action);
        expect(isAuthzAction(action)).toBe(true);
      }
    }
  });

  it("gives admin every action", () => {
    for (const action of AUTH_ACTIONS) {
      expect(authorize("admin", action)).toBe(true);
    }
  });

  it("does not grant checkin general organizer access", () => {
    expect(authorize("checkin", "checkin:kiosk")).toBe(true);
    expect(authorize("checkin", "organizer:view")).toBe(false);
    expect(authorize("checkin", "organizer:admin")).toBe(false);
    expect(authorize("checkin", "reports:view")).toBe(false);
    expect(authorize("checkin", "event:manage")).toBe(false);
    expect(authorize("checkin", "reports:export")).toBe(false);
  });

  it("scopes the Production Hub tasks:* actions to admin only (#970)", () => {
    expect(authorize("admin", "tasks:view")).toBe(true);
    expect(authorize("admin", "tasks:manage")).toBe(true);
    for (const role of ALL_ROLES.filter((r) => r !== "admin")) {
      expect(authorize(role, "tasks:view")).toBe(false);
      expect(authorize(role, "tasks:manage")).toBe(false);
    }
  });

  it("scopes portal roles to their portal + attendee home", () => {
    expect(authorize("speaker", "speaker:portal")).toBe(true);
    expect(authorize("speaker", "attendee:home")).toBe(true);
    expect(authorize("speaker", "sponsor:portal")).toBe(false);
    expect(authorize("sponsor", "sponsor:portal")).toBe(true);
    expect(authorize("sponsor", "attendee:home")).toBe(true);
    expect(authorize("sponsor", "reports:export")).toBe(false);
    expect(authorize("reviewer", "reviewer:queue")).toBe(true);
    expect(authorize("reviewer", "attendee:home")).toBe(true);
    expect(authorize("promoter", "promoter:dashboard")).toBe(true);
    expect(authorize("promoter", "attendee:home")).toBe(true);
    expect(authorize("attendee", "attendee:home")).toBe(true);
    expect(authorize("attendee", "organizer:admin")).toBe(false);
  });
});

describe("authorize() fail-closed (#419)", () => {
  it("denies known role + disallowed action", () => {
    expect(authorize("speaker", "organizer:admin")).toBe(false);
    expect(authorize("attendee", "reports:export")).toBe(false);
    expect(authorize("promoter", "checkin:kiosk")).toBe(false);
  });

  it("denies unknown action (fail-closed)", () => {
    expect(authorize("admin", "not:a:real:action")).toBe(false);
    expect(authorize("admin", "")).toBe(false);
    expect(authorize("admin", "organizer:view ")).toBe(false);
  });

  it("denies unknown / missing role (fail-closed)", () => {
    expect(authorize(undefined, "organizer:view")).toBe(false);
    expect(authorize(null, "organizer:view")).toBe(false);
    expect(authorize("", "organizer:view")).toBe(false);
    expect(authorize("superuser", "organizer:view")).toBe(false);
    expect(authorize("partner", "attendee:home")).toBe(false);
  });

  it("does not widen access when a resource is supplied", () => {
    expect(authorize("attendee", "organizer:admin", { type: "event", id: "e1" })).toBe(
      false
    );
    expect(authorize("attendee", "organizer:admin", "event:slug")).toBe(false);
    expect(authorize("admin", "reports:view", "event:slug")).toBe(true);
  });

  it("type guards recognize roles and actions", () => {
    expect(isUserRole("admin")).toBe(true);
    expect(isUserRole("checkin")).toBe(true);
    expect(isUserRole("nope")).toBe(false);
    expect(isAuthzAction("organizer:docs")).toBe(true);
    expect(isAuthzAction("mystery")).toBe(false);
  });
});

describe("requireAuthorized application gate (#419)", () => {
  beforeEach(() => {
    authMocks.redirect.mockClear();
    authMocks.requireAuth.mockReset();
    authMocks.getCurrentUser.mockReset();
    authMocks.isClerkConfigured = true;
  });

  it("rejects a signed-in attendee requesting organizer:admin with the unauthorized redirect", async () => {
    authMocks.requireAuth.mockResolvedValue("user_attendee");
    authMocks.getCurrentUser.mockResolvedValue({ role: "attendee" });

    await expect(requireAuthorized("organizer:admin")).rejects.toThrow(
      "REDIRECT:/unauthorized"
    );
    expect(authMocks.redirect).toHaveBeenCalledWith("/unauthorized");
    expect(authMocks.requireAuth).toHaveBeenCalled();
  });
});

describe("resolvePostSignInPath (#420)", () => {
  it("routes each known role to its portal home", () => {
    const expected: Record<UserRole, string> = {
      admin: "/organizer",
      speaker: "/speaker",
      sponsor: "/sponsor",
      reviewer: "/reviewer",
      promoter: "/promoter",
      checkin: "/checkin",
      attendee: "/profile",
    };
    for (const role of ALL_ROLES) {
      expect(resolvePostSignInPath(role)).toBe(expected[role]);
      expect(ROLE_HOME_PATHS[role]).toBe(expected[role]);
    }
    expect(resolvePostSignInPath("checkin")).not.toBe("/organizer");
  });

  it("falls back to attendee default for missing / unrecognized roles", () => {
    expect(DEFAULT_ROLE_HOME_PATH).toBe("/profile");
    expect(resolvePostSignInPath(undefined)).toBe("/profile");
    expect(resolvePostSignInPath(null)).toBe("/profile");
    expect(resolvePostSignInPath("")).toBe("/profile");
    expect(resolvePostSignInPath("partner")).toBe("/profile");
    expect(resolvePostSignInPath("organizer")).toBe("/profile");
  });
});

describe("matrix ↔ action catalog consistency", () => {
  it("every matrix action is in AUTH_ACTIONS", () => {
    const fromMatrix = new Set<AuthzAction>();
    for (const role of ALL_ROLES) {
      for (const action of PERMISSION_MATRIX[role]) {
        fromMatrix.add(action);
      }
    }
    for (const action of fromMatrix) {
      expect(AUTH_ACTIONS).toContain(action);
    }
  });
});

describe("EVENT_MEMBER_PERMISSION_MATRIX + authorizeEventMember (#446)", () => {
  it("denies pure REVIEWER non-CFP organizer actions", () => {
    expect(authorizeEventMember("REVIEWER", "cfp:review")).toBe(true);
    expect(authorizeEventMember("REVIEWER", "event:manage")).toBe(false);
    expect(authorizeEventMember("REVIEWER", "organizer:view")).toBe(false);
    expect(authorizeEventMember("REVIEWER", "cfp:approve")).toBe(false);
    expect(authorizeEventMember("REVIEWER", "reports:export")).toBe(false);
  });

  it("allows OWNER/ADMIN event manage and cfp approve", () => {
    expect(authorizeEventMember("OWNER", "event:manage")).toBe(true);
    expect(authorizeEventMember("OWNER", "cfp:approve")).toBe(true);
    expect(authorizeEventMember("ADMIN", "event:manage")).toBe(true);
    expect(authorizeEventMember("ADMIN", "cfp:approve")).toBe(true);
  });

  it("gives OWNER/ADMIN the Production Hub tasks:* actions, denies REVIEWER (#970)", () => {
    expect(authorizeEventMember("OWNER", "tasks:view")).toBe(true);
    expect(authorizeEventMember("OWNER", "tasks:manage")).toBe(true);
    expect(authorizeEventMember("ADMIN", "tasks:view")).toBe(true);
    expect(authorizeEventMember("ADMIN", "tasks:manage")).toBe(true);
    expect(authorizeEventMember("REVIEWER", "tasks:view")).toBe(false);
    expect(authorizeEventMember("REVIEWER", "tasks:manage")).toBe(false);
  });

  it("shares the AuthzAction catalog (no second ACL vocabulary)", () => {
    for (const role of EVENT_MEMBER_ROLES) {
      for (const action of EVENT_MEMBER_PERMISSION_MATRIX[role]) {
        expect(isAuthzAction(action)).toBe(true);
      }
    }
    expect(isEventMemberRole("REVIEWER")).toBe(true);
    expect(isEventMemberRole("reviewer")).toBe(false);
  });

  it("denies missing, unknown, lowercase, and prototype-name event roles plus unknown actions", () => {
    expect(authorizeEventMember(undefined, "cfp:review")).toBe(false);
    expect(authorizeEventMember(null, "cfp:review")).toBe(false);
    expect(authorizeEventMember("", "cfp:review")).toBe(false);
    expect(authorizeEventMember("reviewer", "cfp:review")).toBe(false);
    expect(authorizeEventMember("OWNER ", "event:manage")).toBe(false);
    expect(authorizeEventMember("__proto__", "cfp:review")).toBe(false);
    expect(authorizeEventMember("toString", "event:manage")).toBe(false);
    expect(authorizeEventMember("REVIEWER", "")).toBe(false);
    expect(authorizeEventMember("REVIEWER", "cfp:review ")).toBe(false);
    expect(authorizeEventMember("REVIEWER", "not:a:real:action")).toBe(false);
    expect(authorizeEventMember("OWNER", "organizer:admin")).toBe(false);
  });
});
