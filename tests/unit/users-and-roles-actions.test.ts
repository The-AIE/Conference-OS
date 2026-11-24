/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFile } from "node:fs/promises";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAdminApi: vi.fn(),
  getCurrentUser: vi.fn(),
  auditCreate: vi.fn(),
  eventFindUnique: vi.fn(),
  memberFindUnique: vi.fn(),
  memberFindFirst: vi.fn(),
  memberCreate: vi.fn(),
  memberUpdate: vi.fn(),
  memberUpdateMany: vi.fn(),
  findUserIdsWithVerifiedEmail: vi.fn(),
  getAccessAccount: vi.fn(),
  scanSiteAccessAccounts: vi.fn(),
  setUserMcpAdmin: vi.fn(),
  setUserSiteAdmin: vi.fn(),
  searchAccessDirectory: vi.fn(),
  listActiveAccessMemberships: vi.fn(),
  invalidateSiteAccessCache: vi.fn(),
  recordActivity: vi.fn(),
  revalidatePath: vi.fn(),
  logError: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  requireAdminApi: mocks.requireAdminApi,
  getCurrentUser: mocks.getCurrentUser,
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    auditLog: { create: mocks.auditCreate },
    event: { findUnique: mocks.eventFindUnique },
    eventMember: {
      findUnique: mocks.memberFindUnique,
      findFirst: mocks.memberFindFirst,
      create: mocks.memberCreate,
      update: mocks.memberUpdate,
      updateMany: mocks.memberUpdateMany,
    },
  },
}));
vi.mock("@/lib/identity/provider", () => ({
  findUserIdsWithVerifiedEmail: mocks.findUserIdsWithVerifiedEmail,
}));
vi.mock("@/lib/mcp-admin-users", () => ({
  getAccessAccount: mocks.getAccessAccount,
  scanSiteAccessAccounts: mocks.scanSiteAccessAccounts,
  setUserMcpAdmin: mocks.setUserMcpAdmin,
  setUserSiteAdmin: mocks.setUserSiteAdmin,
}));
vi.mock("@/lib/access-directory-server", () => ({
  searchAccessDirectory: mocks.searchAccessDirectory,
  listActiveAccessMemberships: mocks.listActiveAccessMemberships,
  invalidateSiteAccessCache: mocks.invalidateSiteAccessCache,
}));
vi.mock("@/lib/activity-write-server", () => ({
  recordActivity: mocks.recordActivity,
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("next/navigation", () => ({ redirect: vi.fn(), notFound: vi.fn() }));
vi.mock("@/lib/logger", () => ({
  logError: mocks.logError,
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
}));

import * as actions from "../../src/app/(admin)/organizer/admin/users/actions";

const EVENT = { id: "evt_example_conf", name: "Example Conf 2027", slug: "example-conf-2027" };
const ADMIN_ACCOUNT = {
  id: "user_admin",
  email: "mrhinkle@peripety.com",
  verifiedPrimaryEmail: "mrhinkle@peripety.com",
  firstName: "Mark",
  lastName: "Hinkle",
  role: "admin",
  mcpAdmin: false,
};
const BOB = { ...ADMIN_ACCOUNT, id: "user_bob", email: "bob@example.com", firstName: "Bob", lastName: null };
const ADA = {
  ...ADMIN_ACCOUNT,
  id: "user_ada",
  email: "ada@example.com",
  verifiedPrimaryEmail: "ada@example.com",
  firstName: "Ada",
  lastName: null,
  role: null,
};

const SIDE_EFFECTS = [
  "getCurrentUser",
  "auditCreate",
  "eventFindUnique",
  "memberFindUnique",
  "memberFindFirst",
  "memberCreate",
  "memberUpdate",
  "memberUpdateMany",
  "findUserIdsWithVerifiedEmail",
  "getAccessAccount",
  "scanSiteAccessAccounts",
  "setUserMcpAdmin",
  "setUserSiteAdmin",
  "searchAccessDirectory",
  "invalidateSiteAccessCache",
  "recordActivity",
  "revalidatePath",
] as const;

function sideEffectCalls(): string[] {
  return SIDE_EFFECTS.filter((name) => mocks[name].mock.calls.length > 0);
}

function auditActions(): string[] {
  return mocks.auditCreate.mock.calls.map(([arg]) => arg.data.action);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAdminApi.mockResolvedValue(null);
  mocks.getCurrentUser.mockResolvedValue({ id: "user_admin", role: "admin" });
  mocks.auditCreate.mockResolvedValue({ id: "audit_1" });
  mocks.eventFindUnique.mockResolvedValue(EVENT);
  mocks.memberFindUnique.mockResolvedValue(null);
  mocks.memberFindFirst.mockResolvedValue({ id: "mem_1", role: "REVIEWER" });
  mocks.memberCreate.mockResolvedValue({ id: "mem_new" });
  mocks.memberUpdate.mockResolvedValue({ id: "mem_1" });
  mocks.memberUpdateMany.mockResolvedValue({ count: 1 });
  mocks.findUserIdsWithVerifiedEmail.mockResolvedValue(["user_ada"]);
  mocks.getAccessAccount.mockResolvedValue(ADA);
  mocks.scanSiteAccessAccounts.mockResolvedValue({
    status: "complete",
    accounts: [ADMIN_ACCOUNT, BOB],
    accountsScanned: 3660,
    pagesRead: 8,
  });
  mocks.setUserSiteAdmin.mockImplementation(async (userId: string, enabled: boolean) => ({
    ok: true,
    account: { ...ADA, id: userId, role: enabled ? "admin" : null },
    previousRole: enabled ? null : "admin",
  }));
  mocks.setUserMcpAdmin.mockImplementation(async (userId: string, enabled: boolean) => ({
    ok: true,
    account: { ...ADA, id: userId, mcpAdmin: enabled },
    previousRole: null,
  }));
  mocks.searchAccessDirectory.mockResolvedValue([]);
  mocks.listActiveAccessMemberships.mockResolvedValue([]);
  mocks.recordActivity.mockResolvedValue({ ok: true });
});

describe("Users & roles actions are admin-gated", () => {
  const calls: ReadonlyArray<readonly [string, () => Promise<{ success: boolean }>]> = [
    ["searchAccessAction", () => actions.searchAccessAction("ada")],
    [
      "addOrganizerAction",
      () => actions.addOrganizerAction({ email: "ada@example.com", access: "event:evt_example_conf:ADMIN" }),
    ],
    [
      "addOrganizerAction",
      () =>
        actions.addOrganizerAction({
          email: "ada@example.com",
          access: "site-admin",
          confirmSiteAdmin: true,
        }),
    ],
    [
      "setSiteAdminAction",
      () => actions.setSiteAdminAction({ userId: "user_ada", enabled: true, confirmed: true }),
    ],
    [
      "setSiteAdminAction",
      () => actions.setSiteAdminAction({ userId: "user_bob", enabled: false, confirmed: true }),
    ],
    ["setMcpAccessAction", () => actions.setMcpAccessAction({ userId: "user_ada", enabled: true })],
    [
      "changeEventRoleAction",
      () =>
        actions.changeEventRoleAction({ eventId: "evt_example_conf", email: "ada@example.com", role: "OWNER" }),
    ],
    [
      "removeEventMembershipAction",
      () =>
        actions.removeEventMembershipAction({
          eventId: "evt_example_conf",
          email: "ada@example.com",
          confirmed: true,
        }),
    ],
    [
      "deletePersonAccessAction",
      () =>
        actions.deletePersonAccessAction({
          userId: "user_bob",
          memberships: [{ eventId: "evt_example_conf", email: "bob@example.com" }],
          confirmed: true,
        }),
    ],
    ["refreshAccessDirectoryAction", () => actions.refreshAccessDirectoryAction()],
  ];

  it("covers every exported action", () => {
    const exported = Object.entries(actions)
      .filter(([, value]) => typeof value === "function")
      .map(([name]) => name)
      .sort();
    expect([...new Set(calls.map(([name]) => name))].sort()).toEqual(exported);
  });

  it("denies non-admins on every action before reading or writing anything", async () => {
    mocks.requireAdminApi.mockResolvedValue(new Response(null, { status: 403 }));

    for (const [name, call] of calls) {
      const result = await call();
      expect(result, name).toEqual({ success: false, error: "Forbidden" });
      expect(sideEffectCalls(), name).toEqual([]);
    }
    expect(mocks.requireAdminApi).toHaveBeenCalledTimes(calls.length);
  });

  it("lets a site admin through the same guard", async () => {
    const result = await actions.setMcpAccessAction({ userId: "user_ada", enabled: true });
    expect(result.success).toBe(true);
    expect(mocks.requireAdminApi).toHaveBeenCalledTimes(1);
  });
});

describe("site admin grants", () => {
  it("refuses site admin for an email with no account", async () => {
    mocks.findUserIdsWithVerifiedEmail.mockResolvedValue([]);

    const result = await actions.addOrganizerAction({
      email: "  New.Organizer@Example.com ",
      access: "site-admin",
      confirmSiteAdmin: true,
    });

    expect(result).toEqual({
      success: false,
      error: "They need to sign in once with this email before they can be a site admin.",
    });
    expect(mocks.findUserIdsWithVerifiedEmail).toHaveBeenCalledWith("new.organizer@example.com");
    expect(mocks.setUserSiteAdmin).not.toHaveBeenCalled();
    expect(mocks.auditCreate).not.toHaveBeenCalled();
  });

  it("requires the confirm step before looking anything up", async () => {
    const result = await actions.addOrganizerAction({
      email: "ada@example.com",
      access: "site-admin",
    });
    expect(result.success).toBe(false);
    expect(mocks.findUserIdsWithVerifiedEmail).not.toHaveBeenCalled();
    expect(mocks.setUserSiteAdmin).not.toHaveBeenCalled();
  });

  it("refuses when more than one account verified the email", async () => {
    mocks.findUserIdsWithVerifiedEmail.mockResolvedValue(["user_a", "user_b"]);
    const result = await actions.addOrganizerAction({
      email: "shared@example.com",
      access: "site-admin",
      confirmSiteAdmin: true,
    });
    expect(result).toMatchObject({ success: false });
    expect(mocks.setUserSiteAdmin).not.toHaveBeenCalled();
  });

  it("grants site admin to the one verified account and writes an audit entry", async () => {
    const result = await actions.addOrganizerAction({
      email: "ada@example.com",
      access: "site-admin",
      confirmSiteAdmin: true,
    });

    expect(result).toEqual({ success: true, message: "Ada is now a site admin." });
    expect(mocks.setUserSiteAdmin).toHaveBeenCalledWith("user_ada", true);
    expect(mocks.auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorType: "HUMAN",
        actorId: "user_admin",
        action: "SITE_ADMIN_GRANTED",
        entityType: "clerk_user",
        entityId: "user_ada",
      }),
    });
    expect(mocks.invalidateSiteAccessCache).toHaveBeenCalled();
  });
});

describe("site admin revocation guards", () => {
  it("doesn't audit a revocation when another admin already removed the role", async () => {
    mocks.setUserSiteAdmin.mockResolvedValue({
      ok: true,
      account: { ...BOB, role: null },
      previousRole: null,
    });

    const result = await actions.setSiteAdminAction({
      userId: "user_bob",
      enabled: false,
      confirmed: true,
    });

    expect(result).toEqual({ success: true, message: "Bob was already not a site admin." });
    expect(mocks.auditCreate).not.toHaveBeenCalled();
  });

  it("refuses removing your own site admin", async () => {
    const result = await actions.setSiteAdminAction({
      userId: "user_admin",
      enabled: false,
      confirmed: true,
    });

    expect(result).toMatchObject({ success: false });
    expect(result.success === false && result.error).toMatch(/your own site admin/);
    expect(mocks.setUserSiteAdmin).not.toHaveBeenCalled();
    expect(mocks.auditCreate).not.toHaveBeenCalled();
  });

  it("refuses removing the last remaining site admin", async () => {
    // A fresh scan shows the target as the only admin left (for example the
    // caller's own admin role was just revoked elsewhere).
    mocks.scanSiteAccessAccounts.mockResolvedValue({
      status: "complete",
      accounts: [BOB],
      accountsScanned: 3660,
      pagesRead: 8,
    });

    const result = await actions.setSiteAdminAction({
      userId: "user_bob",
      enabled: false,
      confirmed: true,
    });

    expect(result).toMatchObject({ success: false });
    expect(result.success === false && result.error).toMatch(/last site admin/);
    expect(mocks.setUserSiteAdmin).not.toHaveBeenCalled();
    expect(mocks.auditCreate).not.toHaveBeenCalled();
  });

  it("fails closed when the admin count comes from an incomplete scan", async () => {
    mocks.scanSiteAccessAccounts.mockResolvedValue({
      status: "incomplete",
      accounts: [ADMIN_ACCOUNT, BOB],
      accountsScanned: 25000,
      pagesRead: 50,
    });

    const result = await actions.setSiteAdminAction({
      userId: "user_bob",
      enabled: false,
      confirmed: true,
    });

    expect(result.success).toBe(false);
    expect(mocks.setUserSiteAdmin).not.toHaveBeenCalled();
  });

  it("(c) refuses the revoke when the admin count scan ran out of its time budget", async () => {
    mocks.scanSiteAccessAccounts.mockResolvedValue({
      status: "incomplete",
      accounts: [ADMIN_ACCOUNT, BOB],
      accountsScanned: 18464,
      pagesRead: 37,
      incompleteReason: "time-budget",
      incompleteDetail: "Account scan exceeded its time budget",
    });

    const result = await actions.setSiteAdminAction({
      userId: "user_bob",
      enabled: false,
      confirmed: true,
    });

    expect(result).toEqual({
      success: false,
      error:
        "The account scan couldn't confirm it read every account, so the remaining site admins can't be counted. Nothing was changed.",
    });
    expect(mocks.setUserSiteAdmin).not.toHaveBeenCalled();
    expect(auditActions()).toEqual([]);
    expect(mocks.invalidateSiteAccessCache).not.toHaveBeenCalled();
  });

  it("(c) refuses the revoke when the admin count scan completed but took more than five minutes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-09-12T15:00:00Z"));
      mocks.scanSiteAccessAccounts.mockImplementation(async () => {
        vi.setSystemTime(new Date("2026-09-12T15:05:18.500Z"));
        return {
          status: "complete",
          accounts: [ADMIN_ACCOUNT, BOB],
          accountsScanned: 24000,
          pagesRead: 49,
        };
      });

      const result = await actions.setSiteAdminAction({
        userId: "user_bob",
        enabled: false,
        confirmed: true,
      });

      expect(result).toEqual({
        success: false,
        error:
          "The account scan took longer than 5 minutes, so site admin access may have changed while it ran and the remaining site admins can't be counted. Nothing was changed. Try again.",
      });
      expect(mocks.setUserSiteAdmin).not.toHaveBeenCalled();
      expect(auditActions()).toEqual([]);
      expect(mocks.invalidateSiteAccessCache).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("revokes when another site admin remains, using an uncached scan, and audits it", async () => {
    const result = await actions.setSiteAdminAction({
      userId: "user_bob",
      enabled: false,
      confirmed: true,
    });

    expect(result.success).toBe(true);
    expect(mocks.scanSiteAccessAccounts).toHaveBeenCalledWith();
    expect(mocks.setUserSiteAdmin).toHaveBeenCalledWith("user_bob", false);
    expect(auditActions()).toEqual(["SITE_ADMIN_REVOKED"]);
    expect(mocks.invalidateSiteAccessCache).toHaveBeenCalled();
  });

  it("requires confirmation to revoke", async () => {
    const result = await actions.setSiteAdminAction({ userId: "user_bob", enabled: false });
    expect(result.success).toBe(false);
    expect(mocks.scanSiteAccessAccounts).not.toHaveBeenCalled();
    expect(mocks.setUserSiteAdmin).not.toHaveBeenCalled();
  });
});

describe("event team access from Users & roles", () => {
  it("upserts the existing (eventId, normalized email) row instead of creating a duplicate", async () => {
    mocks.memberFindUnique.mockResolvedValue({
      id: "mem_1",
      status: "REMOVED",
      role: "REVIEWER",
      userId: null,
    });

    const result = await actions.addOrganizerAction({
      email: " Todd@Example.com ",
      access: "event:evt_example_conf:ADMIN",
    });

    expect(result.success).toBe(true);
    expect(mocks.memberFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { eventId_email: { eventId: "evt_example_conf", email: "todd@example.com" } },
      })
    );
    expect(mocks.memberUpdate).toHaveBeenCalledWith({
      where: { id: "mem_1" },
      data: { status: "ACTIVE", role: "ADMIN" },
    });
    expect(mocks.memberCreate).not.toHaveBeenCalled();
    expect(mocks.auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "EVENT_MEMBER_ADDED",
        entityType: "event_member",
        entityId: "mem_1",
      }),
    });
  });

  it("creates one ACTIVE row for someone who has never been on the team, account or not", async () => {
    const result = await actions.addOrganizerAction({
      email: "reviewer@duke.edu",
      access: "event:evt_example_conf:REVIEWER",
    });

    expect(result).toEqual({
      success: true,
      message: "Added reviewer@duke.edu to Example Conf 2027 as Reviewer.",
    });
    expect(mocks.memberCreate).toHaveBeenCalledTimes(1);
    expect(mocks.memberCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          eventId: "evt_example_conf",
          email: "reviewer@duke.edu",
          role: "REVIEWER",
          status: "ACTIVE",
          userId: null,
        }),
      })
    );
    expect(mocks.findUserIdsWithVerifiedEmail).not.toHaveBeenCalled();
    expect(auditActions()).toEqual(["EVENT_MEMBER_ADDED"]);
  });

  it("changes a role on an ACTIVE membership with a literal email match and audits it", async () => {
    const result = await actions.changeEventRoleAction({
      eventId: "evt_example_conf",
      email: "Ada@Example.com",
      role: "OWNER",
    });

    expect(result.success).toBe(true);
    expect(mocks.memberFindFirst).toHaveBeenCalledWith({
      where: { eventId: "evt_example_conf", email: "ada@example.com", status: "ACTIVE" },
      select: { id: true, role: true },
    });
    expect(mocks.memberUpdateMany).toHaveBeenCalledWith({
      where: { id: "mem_1", status: "ACTIVE" },
      data: { role: "OWNER" },
    });
    expect(auditActions()).toEqual(["EVENT_MEMBER_ROLE_CHANGED"]);
  });

  it("soft-removes a membership only after confirmation, and audits it", async () => {
    const unconfirmed = await actions.removeEventMembershipAction({
      eventId: "evt_example_conf",
      email: "ada@example.com",
    });
    expect(unconfirmed.success).toBe(false);
    expect(mocks.memberUpdateMany).not.toHaveBeenCalled();

    const result = await actions.removeEventMembershipAction({
      eventId: "evt_example_conf",
      email: "ada@example.com",
      confirmed: true,
    });

    expect(result.success).toBe(true);
    expect(mocks.memberUpdateMany).toHaveBeenCalledWith({
      where: { eventId: "evt_example_conf", email: "ada@example.com", status: "ACTIVE" },
      data: { status: "REMOVED" },
    });
    expect(mocks.auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "EVENT_MEMBER_REMOVED",
        entityType: "event_member",
        entityId: "mem_1",
      }),
    });
  });
});

describe("MCP access and audit durability", () => {
  it("reuses setUserMcpAdmin for the MCP toggle and audits it", async () => {
    const result = await actions.setMcpAccessAction({ userId: "user_ada", enabled: false });

    expect(result.success).toBe(true);
    expect(mocks.setUserMcpAdmin).toHaveBeenCalledWith("user_ada", false);
    expect(mocks.auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "MCP_ADMIN_DISABLED",
        entityType: "clerk_user",
        entityId: "user_ada",
        diff: { mcpAdmin: false, targetEmail: "ada@example.com" },
      }),
    });
  });

  it("logs a failed audit write instead of dropping it silently", async () => {
    mocks.auditCreate.mockRejectedValue(new Error("db down"));

    const result = await actions.setMcpAccessAction({ userId: "user_ada", enabled: true });

    expect(result.success).toBe(true);
    expect(mocks.logError).toHaveBeenCalledWith(
      "Users & roles audit-log write failed",
      expect.any(Error),
      expect.objectContaining({ action: "MCP_ADMIN_ENABLED", entityId: "user_ada" })
    );
  });
});

describe("literal email matching", () => {
  it("never uses Prisma's case-insensitive mode in the Users & roles code path", async () => {
    const files = [
      "src/app/(admin)/organizer/admin/users/actions.ts",
      "src/lib/access-directory.ts",
      "src/lib/access-directory-server.ts",
      "src/lib/event-team.ts",
      "src/lib/mcp-admin-users.ts",
    ];
    for (const file of files) {
      const source = await readFile(file, "utf8");
      expect(source, file).not.toMatch(/mode:\s*["']insensitive["']/);
    }
  });
});

describe("delete a person from Users & roles", () => {
  const BOB_ADMIN_MCP = { ...BOB, role: "admin", mcpAdmin: true };
  const activeMembership = (eventId: string, email: string, userId: string | null) => ({
    memberId: `mem_${eventId}_${email}_${userId ?? "invite"}`,
    eventId,
    eventName: `Event ${eventId}`,
    eventSlug: eventId,
    email,
    userId,
    role: "ADMIN",
  });
  const BOB_ROLE = activeMembership("evt_example_conf", "bob@example.com", "user_bob");

  it("requires the confirm step before reading or writing anything", async () => {
    const result = await actions.deletePersonAccessAction({ userId: "user_bob" });
    expect(result).toEqual({ success: false, error: "Confirm this change first." });
    expect(sideEffectCalls()).toEqual(["getCurrentUser"]);
  });

  it("rejects malformed input without touching anything", async () => {
    const inputs = [
      { confirmed: true },
      { userId: "bad id!", confirmed: true },
      { memberships: [{ eventId: "evt_example_conf", email: "  " }], confirmed: true },
      { memberships: [], confirmed: true },
      { memberships: "evt_example_conf", confirmed: true },
    ];
    for (const input of inputs) {
      const result = await actions.deletePersonAccessAction(
        input as Parameters<typeof actions.deletePersonAccessAction>[0]
      );
      expect(result, JSON.stringify(input)).toEqual({
        success: false,
        error: "Choose a person first.",
      });
    }
    expect(sideEffectCalls()).toEqual(["getCurrentUser"]);
  });

  it("refuses to delete your own access", async () => {
    const result = await actions.deletePersonAccessAction({
      userId: "user_admin",
      confirmed: true,
    });
    expect(result.success === false && result.error).toMatch(/your own access/);
    expect(mocks.getAccessAccount).not.toHaveBeenCalled();
    expect(mocks.setUserSiteAdmin).not.toHaveBeenCalled();
    expect(mocks.memberUpdateMany).not.toHaveBeenCalled();
  });

  it("refuses to delete the last site admin and changes nothing", async () => {
    mocks.getAccessAccount.mockResolvedValue(BOB_ADMIN_MCP);
    mocks.scanSiteAccessAccounts.mockResolvedValue({
      status: "complete",
      accounts: [BOB],
      accountsScanned: 3660,
      pagesRead: 8,
    });

    const result = await actions.deletePersonAccessAction({
      userId: "user_bob",
      memberships: [{ eventId: "evt_example_conf", email: "bob@example.com" }],
      confirmed: true,
    });

    expect(result.success === false && result.error).toMatch(/last site admin/);
    expect(mocks.setUserSiteAdmin).not.toHaveBeenCalled();
    expect(mocks.setUserMcpAdmin).not.toHaveBeenCalled();
    expect(mocks.memberUpdateMany).not.toHaveBeenCalled();
    expect(mocks.auditCreate).not.toHaveBeenCalled();
  });

  it("removes site admin, MCP access, and every event role, re-reading the account first", async () => {
    mocks.getAccessAccount.mockResolvedValue(BOB_ADMIN_MCP);

    mocks.listActiveAccessMemberships.mockResolvedValue([BOB_ROLE]);

    const result = await actions.deletePersonAccessAction({
      userId: "user_bob",
      memberships: [
        { eventId: "evt_example_conf", email: "bob@example.com" },
        { eventId: "evt_example_conf", email: "BOB@example.com " },
      ],
      confirmed: true,
    });

    expect(result).toMatchObject({ success: true });
    expect(result.success && result.message).toMatch(/sign-in account was not deleted/);
    expect(mocks.getAccessAccount).toHaveBeenCalledWith("user_bob");
    expect(mocks.setUserSiteAdmin).toHaveBeenCalledWith("user_bob", false);
    expect(mocks.setUserMcpAdmin).toHaveBeenCalledWith("user_bob", false);
    // Removed once, from the current database row, despite the duplicate.
    expect(mocks.memberUpdateMany).toHaveBeenCalledTimes(1);
    expect(mocks.memberUpdateMany).toHaveBeenCalledWith({
      where: { eventId: "evt_example_conf", email: "bob@example.com", status: "ACTIVE" },
      data: { status: "REMOVED" },
    });
    expect(auditActions()).toEqual([
      "SITE_ADMIN_REVOKED",
      "MCP_ADMIN_DISABLED",
      "EVENT_MEMBER_REMOVED",
    ]);
    for (const [arg] of mocks.auditCreate.mock.calls) {
      expect(arg.data.diff).toMatchObject({ source: "delete-person" });
    }
    expect(mocks.invalidateSiteAccessCache).toHaveBeenCalled();
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/organizer/admin/users");
  });

  it("still turns MCP off when it was granted while the admin count scan ran", async () => {
    // Pre-read: admin, MCP off. The site-admin write returns the newer state,
    // in which another admin has since switched MCP on.
    mocks.getAccessAccount.mockResolvedValue({ ...BOB, role: "admin", mcpAdmin: false });
    mocks.setUserSiteAdmin.mockResolvedValue({
      ok: true,
      account: { ...BOB, role: null, mcpAdmin: true },
      previousRole: "admin",
    });

    const result = await actions.deletePersonAccessAction({
      userId: "user_bob",
      confirmed: true,
    });

    expect(result).toMatchObject({ success: true });
    expect(result.success && result.message).toMatch(/MCP access/);
    expect(mocks.setUserMcpAdmin).toHaveBeenCalledWith("user_bob", false);
    expect(auditActions()).toEqual(["SITE_ADMIN_REVOKED", "MCP_ADMIN_DISABLED"]);
  });

  it("clears MCP for any account and audits the write, marked as not previously known on", async () => {
    mocks.getAccessAccount.mockResolvedValue({ ...BOB, role: null, mcpAdmin: false });

    mocks.listActiveAccessMemberships.mockResolvedValue([BOB_ROLE]);

    const result = await actions.deletePersonAccessAction({
      userId: "user_bob",
      memberships: [{ eventId: "evt_example_conf", email: "bob@example.com" }],
      confirmed: true,
    });

    expect(result).toMatchObject({ success: true });
    expect(result.success && result.message).not.toMatch(/MCP access/);
    expect(mocks.setUserMcpAdmin).toHaveBeenCalledWith("user_bob", false);
    expect(auditActions()).toEqual(["MCP_ADMIN_DISABLED", "EVENT_MEMBER_REMOVED"]);
    expect(mocks.auditCreate.mock.calls[0][0].data.diff).toMatchObject({
      mcpAdmin: false,
      previouslyKnownOn: false,
    });
  });

  it("after a silent MCP clear, a later failure still refreshes caches and doesn't claim nothing changed", async () => {
    mocks.getAccessAccount.mockResolvedValue({ ...BOB, role: null, mcpAdmin: false });
    mocks.memberUpdateMany.mockRejectedValue(new Error("db down"));

    mocks.listActiveAccessMemberships.mockResolvedValue([BOB_ROLE]);

    const result = await actions.deletePersonAccessAction({
      userId: "user_bob",
      memberships: [{ eventId: "evt_example_conf", email: "bob@example.com" }],
      confirmed: true,
    });

    expect(result.success).toBe(false);
    expect(result.success === false && result.error).toMatch(/Already removed: MCP access \(cleared\)/);
    expect(result.success === false && result.error).not.toMatch(/Nothing was changed/);
    expect(mocks.invalidateSiteAccessCache).toHaveBeenCalled();
    expect(auditActions()).toEqual(["MCP_ADMIN_DISABLED"]);
  });

  it("lists a precautionary MCP clear alongside other completed removals when a later step fails", async () => {
    mocks.getAccessAccount.mockResolvedValue({ ...BOB, role: "admin", mcpAdmin: false });
    mocks.setUserSiteAdmin.mockResolvedValue({
      ok: true,
      account: { ...BOB, role: null, mcpAdmin: false },
      previousRole: "admin",
    });
    mocks.memberUpdateMany.mockRejectedValue(new Error("db down"));

    mocks.listActiveAccessMemberships.mockResolvedValue([BOB_ROLE]);

    const result = await actions.deletePersonAccessAction({
      userId: "user_bob",
      memberships: [{ eventId: "evt_example_conf", email: "bob@example.com" }],
      confirmed: true,
    });

    expect(result.success).toBe(false);
    expect(result.success === false && result.error).toMatch(
      /Already removed: site admin, MCP access \(cleared\)\./
    );
  });

  it("deletes an invitation that never became an account (typo'd email)", async () => {
    mocks.listActiveAccessMemberships.mockResolvedValue([
      activeMembership("evt_example_conf", "jennifer@example.or", null),
    ]);

    const result = await actions.deletePersonAccessAction({
      userId: null,
      memberships: [{ eventId: "evt_example_conf", email: "jennifer@example.or" }],
      confirmed: true,
    });

    expect(result).toMatchObject({ success: true });
    expect(mocks.getAccessAccount).not.toHaveBeenCalled();
    expect(mocks.setUserSiteAdmin).not.toHaveBeenCalled();
    expect(mocks.setUserMcpAdmin).not.toHaveBeenCalled();
    expect(mocks.memberUpdateMany).toHaveBeenCalledWith({
      where: { eventId: "evt_example_conf", email: "jennifer@example.or", status: "ACTIVE" },
      data: { status: "REMOVED" },
    });
    expect(auditActions()).toEqual(["EVENT_MEMBER_REMOVED"]);
  });

  it("removes event roles granted after the page loaded, read from the database", async () => {
    mocks.getAccessAccount.mockResolvedValue({
      ...BOB,
      verifiedPrimaryEmail: "bob@example.com",
      role: null,
      mcpAdmin: false,
    });
    mocks.eventFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({
      id: where.id,
      name: `Event ${where.id}`,
      slug: where.id,
    }));
    mocks.listActiveAccessMemberships.mockResolvedValue([
      // On the page when it loaded.
      activeMembership("evt_a", "bob@example.com", "user_bob"),
      // Granted after the page loaded: by user id, and as an invitation.
      activeMembership("evt_b", "bob@example.com", "user_bob"),
      activeMembership("evt_c", "Bob@Example.com", null),
      // A row on Bob's verified email still linked to an older account: it
      // gives Bob access, so it goes too.
      activeMembership("evt_e", "bob@example.com", "user_other"),
      // Someone else's roles.
      activeMembership("evt_a", "ada@example.com", "user_ada"),
      activeMembership("evt_d", "carol@example.com", null),
    ]);

    mocks.findUserIdsWithVerifiedEmail.mockResolvedValue(["user_bob"]);
    const result = await actions.deletePersonAccessAction({
      userId: "user_bob",
      memberships: [{ eventId: "evt_a", email: "bob@example.com" }],
      confirmed: true,
    });

    expect(result).toMatchObject({ success: true });
    expect(result.success && result.message).toMatch(/4 event roles/);
    const removed = mocks.memberUpdateMany.mock.calls.map(([arg]) => [
      arg.where.eventId,
      arg.where.email,
    ]);
    expect(removed).toEqual([
      ["evt_a", "bob@example.com"],
      ["evt_b", "bob@example.com"],
      ["evt_c", "bob@example.com"],
      ["evt_e", "bob@example.com"],
    ]);
    expect(auditActions()).toEqual([
      "MCP_ADMIN_DISABLED",
      "EVENT_MEMBER_REMOVED",
      "EVENT_MEMBER_REMOVED",
      "EVENT_MEMBER_REMOVED",
      "EVENT_MEMBER_REMOVED",
    ]);
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/organizer/events/evt_b/projects/team");
  });

  it("leaves a submitted role alone once it belongs to another account", async () => {
    // The page showed this invitation on Bob's row; since then another account
    // signed in with the address and the row was linked to them.
    mocks.getAccessAccount.mockResolvedValue({ ...BOB, role: null, mcpAdmin: false });
    mocks.listActiveAccessMemberships.mockResolvedValue([
      activeMembership("evt_example_conf", "shared@example.com", "user_other"),
    ]);

    const result = await actions.deletePersonAccessAction({
      userId: "user_bob",
      memberships: [{ eventId: "evt_example_conf", email: "shared@example.com" }],
      confirmed: true,
    });

    expect(result).toMatchObject({ success: true });
    expect(mocks.memberUpdateMany).not.toHaveBeenCalled();
    expect(auditActions()).toEqual(["MCP_ADMIN_DISABLED"]);
  });

  it("doesn't treat an old address on the person's role as theirs for invitations", async () => {
    // Bob's linked role still carries his old address, which now belongs to
    // Carol's account; invitations to it show on Carol's row, not Bob's.
    mocks.getAccessAccount.mockResolvedValue({
      ...BOB,
      verifiedPrimaryEmail: "bob@new.example.com",
      role: null,
      mcpAdmin: false,
    });
    mocks.eventFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({
      id: where.id,
      name: `Event ${where.id}`,
      slug: where.id,
    }));
    mocks.listActiveAccessMemberships.mockResolvedValue([
      activeMembership("evt_a", "old@example.com", "user_bob"),
      activeMembership("evt_b", "old@example.com", null),
      activeMembership("evt_c", "bob@new.example.com", null),
    ]);

    mocks.findUserIdsWithVerifiedEmail.mockResolvedValue(["user_bob"]);
    const result = await actions.deletePersonAccessAction({
      userId: "user_bob",
      memberships: [{ eventId: "evt_a", email: "old@example.com" }],
      confirmed: true,
    });

    expect(result).toMatchObject({ success: true });
    const removed = mocks.memberUpdateMany.mock.calls.map(([arg]) => [
      arg.where.eventId,
      arg.where.email,
    ]);
    expect(removed).toEqual([
      ["evt_a", "old@example.com"],
      ["evt_c", "bob@new.example.com"],
    ]);
  });

  it("removes a role on the account's verified email even when the row carries an old user id", async () => {
    // getEventMemberAccess grants access on the verified email, whatever the
    // row's user id, so delete has to remove it too.
    mocks.getAccessAccount.mockResolvedValue({
      ...BOB,
      verifiedPrimaryEmail: "bob@example.com",
      role: null,
      mcpAdmin: false,
    });
    mocks.findUserIdsWithVerifiedEmail.mockResolvedValue(["user_bob"]);
    mocks.listActiveAccessMemberships.mockResolvedValue([
      activeMembership("evt_example_conf", "bob@example.com", "user_deleted_account"),
    ]);

    const result = await actions.deletePersonAccessAction({ userId: "user_bob", confirmed: true });

    expect(result).toMatchObject({ success: true });
    expect(result.success && result.message).toMatch(/1 event role/);
    expect(mocks.memberUpdateMany).toHaveBeenCalledWith({
      where: { eventId: "evt_example_conf", email: "bob@example.com", status: "ACTIVE" },
      data: { status: "REMOVED" },
    });
  });

  it("leaves roles on a verified email another account shares, and says so", async () => {
    mocks.getAccessAccount.mockResolvedValue({
      ...BOB,
      verifiedPrimaryEmail: "shared@example.com",
      role: null,
      mcpAdmin: false,
    });
    mocks.findUserIdsWithVerifiedEmail.mockResolvedValue(["user_bob", "user_twin"]);
    mocks.listActiveAccessMemberships.mockResolvedValue([
      activeMembership("evt_example_conf", "shared@example.com", null),
    ]);

    const result = await actions.deletePersonAccessAction({ userId: "user_bob", confirmed: true });

    expect(result).toMatchObject({ success: true });
    expect(result.success && result.message).toMatch(
      /shared@example\.com were left in place because another account has verified the same email/
    );
    expect(mocks.memberUpdateMany).not.toHaveBeenCalled();
  });

  it("stops instead of reporting success when a role it read as active doesn't change", async () => {
    mocks.getAccessAccount.mockResolvedValue({ ...BOB, role: null, mcpAdmin: false });
    mocks.listActiveAccessMemberships.mockResolvedValue([
      activeMembership("evt_example_conf", "Bob@Example.com", "user_bob"),
    ]);
    mocks.memberUpdateMany.mockResolvedValue({ count: 0 });

    const result = await actions.deletePersonAccessAction({ userId: "user_bob", confirmed: true });

    expect(result.success).toBe(false);
    expect(result.success === false && result.error).toMatch(
      /Couldn't remove the Event evt_example_conf role .*still on the event team/
    );
    expect(result.success === false && result.error).toMatch(/Already removed: MCP access \(cleared\)/);
  });

  it("reports and audits a role whose removal committed before an error", async () => {
    mocks.getAccessAccount.mockResolvedValue({ ...BOB, role: null, mcpAdmin: false });
    const role = activeMembership("evt_example_conf", "bob@example.com", "user_bob");
    mocks.listActiveAccessMemberships.mockResolvedValue([role]);
    mocks.memberUpdateMany.mockResolvedValue({ count: 1 });
    mocks.recordActivity.mockRejectedValue(new Error("activity store down"));
    mocks.memberFindUnique.mockResolvedValue({ status: "REMOVED" });

    const result = await actions.deletePersonAccessAction({ userId: "user_bob", confirmed: true });

    expect(result.success).toBe(false);
    expect(result.success === false && result.error).toMatch(
      /Already removed: Event evt_example_conf role, MCP access \(cleared\)\./
    );
    expect(mocks.memberFindUnique).toHaveBeenCalledWith({
      where: { id: role.memberId },
      select: { status: true },
    });
    expect(auditActions()).toEqual(["MCP_ADMIN_DISABLED", "EVENT_MEMBER_REMOVED"]);
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/organizer/events/evt_example_conf/projects/team");
  });

  it("doesn't audit or report a site-admin revocation another admin already made", async () => {
    mocks.getAccessAccount.mockResolvedValue({ ...BOB, role: "admin", mcpAdmin: false });
    mocks.setUserSiteAdmin.mockResolvedValue({
      ok: true,
      account: { ...BOB, role: null, mcpAdmin: false },
      previousRole: null,
    });

    const result = await actions.deletePersonAccessAction({ userId: "user_bob", confirmed: true });

    expect(result).toMatchObject({ success: true });
    expect(result.success && result.message).not.toMatch(/site admin/);
    expect(auditActions()).toEqual(["MCP_ADMIN_DISABLED"]);
  });

  it("doesn't list site admin as removed when a grant lands after revoking it", async () => {
    mocks.getAccessAccount.mockResolvedValue({ ...BOB, role: "admin", mcpAdmin: true });
    mocks.setUserMcpAdmin.mockResolvedValue({
      ok: true,
      account: { ...BOB, role: "admin", mcpAdmin: false },
      previousRole: null,
    });

    const result = await actions.deletePersonAccessAction({ userId: "user_bob", confirmed: true });

    expect(result.success).toBe(false);
    expect(result.success === false && result.error).toMatch(/Couldn't remove site admin/);
    expect(result.success === false && result.error).toMatch(/Already removed: MCP access\./);
  });

  it("ignores the submitted role list for an account, so a long or odd list can't block it", async () => {
    mocks.getAccessAccount.mockResolvedValue({ ...BOB, role: null, mcpAdmin: false });
    mocks.listActiveAccessMemberships.mockResolvedValue([BOB_ROLE]);
    const many = Array.from({ length: 250 }, (_, i) => ({ eventId: `evt_${i}`, email: "" }));

    const result = await actions.deletePersonAccessAction({
      userId: "user_bob",
      memberships: many,
      confirmed: true,
    });

    expect(result).toMatchObject({ success: true });
    expect(mocks.memberUpdateMany).toHaveBeenCalledTimes(1);
  });

  it("deletes an invitation-only row stored without an @, as the page groups it", async () => {
    mocks.listActiveAccessMemberships.mockResolvedValue([
      activeMembership("evt_example_conf", "jennifer.allthingsai.org", null),
    ]);

    const result = await actions.deletePersonAccessAction({
      userId: null,
      memberships: [{ eventId: "evt_example_conf", email: "jennifer.allthingsai.org" }],
      confirmed: true,
    });

    expect(result).toMatchObject({ success: true });
    expect(mocks.memberUpdateMany).toHaveBeenCalledTimes(1);
  });

  it("changes nothing when it can't read the person's current event roles", async () => {
    mocks.getAccessAccount.mockResolvedValue(BOB_ADMIN_MCP);
    mocks.listActiveAccessMemberships.mockRejectedValue(new Error("db down"));

    const result = await actions.deletePersonAccessAction({
      userId: "user_bob",
      memberships: [{ eventId: "evt_example_conf", email: "bob@example.com" }],
      confirmed: true,
    });

    expect(result).toEqual({
      success: false,
      error: "Couldn't read their event roles, so nothing was changed. Try again.",
    });
    expect(mocks.setUserSiteAdmin).not.toHaveBeenCalled();
    expect(mocks.setUserMcpAdmin).not.toHaveBeenCalled();
    expect(mocks.memberUpdateMany).not.toHaveBeenCalled();
    expect(mocks.auditCreate).not.toHaveBeenCalled();
  });

  it("stops instead of reporting success when a site-admin grant lands mid-deletion", async () => {
    // The pre-read shows no site admin, so there is nothing to revoke; the
    // MCP write then returns metadata in which another admin has granted it.
    mocks.getAccessAccount.mockResolvedValue({ ...BOB, role: null, mcpAdmin: true });
    mocks.setUserMcpAdmin.mockResolvedValue({
      ok: true,
      account: { ...BOB, role: "admin", mcpAdmin: false },
      previousRole: null,
    });

    const result = await actions.deletePersonAccessAction({
      userId: "user_bob",
      memberships: [{ eventId: "evt_example_conf", email: "bob@example.com" }],
      confirmed: true,
    });

    expect(result.success).toBe(false);
    expect(result.success === false && result.error).toMatch(/Couldn't remove site admin/);
    expect(result.success === false && result.error).toMatch(/Already removed: MCP access\./);
    expect(mocks.setUserSiteAdmin).not.toHaveBeenCalled();
    expect(mocks.memberUpdateMany).not.toHaveBeenCalled();
    expect(auditActions()).toEqual(["MCP_ADMIN_DISABLED"]);
    expect(mocks.invalidateSiteAccessCache).toHaveBeenCalled();
  });

  it("stops at the first failure and says what was already removed", async () => {
    mocks.getAccessAccount.mockResolvedValue(BOB_ADMIN_MCP);
    mocks.setUserMcpAdmin.mockResolvedValue({ ok: false, error: "Clerk is down." });

    const result = await actions.deletePersonAccessAction({
      userId: "user_bob",
      memberships: [{ eventId: "evt_example_conf", email: "bob@example.com" }],
      confirmed: true,
    });

    expect(result.success).toBe(false);
    expect(result.success === false && result.error).toMatch(/MCP access/);
    expect(result.success === false && result.error).toMatch(/Already removed: site admin/);
    expect(mocks.memberUpdateMany).not.toHaveBeenCalled();
    expect(auditActions()).toEqual(["SITE_ADMIN_REVOKED"]);
    expect(mocks.invalidateSiteAccessCache).toHaveBeenCalled();
  });
});
