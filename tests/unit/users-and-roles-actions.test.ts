/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFile } from "node:fs/promises";
import { beforeEach, describe, expect, it, vi } from "vitest";

const clerkWrites = vi.hoisted(() => ({ siteAdminOff: new Set<string>(), mcpOff: new Set<string>() }));
const mocks = vi.hoisted(() => ({
  requireAdminApi: vi.fn(),
  requireSiteAdmin: vi.fn(),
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
  listActiveAccessMembershipsFor: vi.fn(),
  invalidateSiteAccessCache: vi.fn(),
  recordActivity: vi.fn(),
  revalidatePath: vi.fn(),
  logError: vi.fn(),
  claimCreateMany: vi.fn(),
  claimFindUnique: vi.fn(),
  claimUpdateMany: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  requireAdminApi: mocks.requireAdminApi,
  getCurrentUser: mocks.getCurrentUser,
}));
vi.mock("@/lib/event-permission", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/event-permission")>();
  return { ...actual, requireSiteAdmin: mocks.requireSiteAdmin };
});
vi.mock("@/lib/db", () => ({
  prisma: {
    idempotencyClaim: {
      createMany: mocks.claimCreateMany,
      findUnique: mocks.claimFindUnique,
      updateMany: mocks.claimUpdateMany,
    },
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
  ACCOUNT_WRITE_FAILED: "The account service didn't accept the change.",
  getAccessAccount: async (id: string) => {
    const account = await mocks.getAccessAccount(id);
    if (!account || typeof account !== "object") return account;
    return {
      ...account,
      ...(clerkWrites.siteAdminOff.has(id) ? { role: null } : {}),
      ...(clerkWrites.mcpOff.has(id) ? { mcpAdmin: false } : {}),
    };
  },
  scanSiteAccessAccounts: mocks.scanSiteAccessAccounts,
  setUserMcpAdmin: async (id: string, enabled: boolean) => {
    const result = await mocks.setUserMcpAdmin(id, enabled);
    if (result?.ok && !enabled) clerkWrites.mcpOff.add(id);
    return result;
  },
  setUserSiteAdmin: async (id: string, enabled: boolean, ...rest: unknown[]) => {
    const result = await mocks.setUserSiteAdmin(id, enabled, ...rest);
    if (result?.ok && !enabled && result.previousRole === "admin") clerkWrites.siteAdminOff.add(id);
    return result;
  },
}));
vi.mock("@/lib/access-directory-server", () => ({
  searchAccessDirectory: mocks.searchAccessDirectory,
  listActiveAccessMemberships: mocks.listActiveAccessMemberships,
  listActiveAccessMembershipsFor: mocks.listActiveAccessMembershipsFor,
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
type UsersAndRolesResultForTest = Awaited<ReturnType<typeof actions.deletePersonAccessAction>>;

/**
 * Confirm a Delete the way the page does: take the server-issued preview of
 * the access first, then send its version back with the confirmation.
 */
async function deletePerson(
  input: Parameters<typeof actions.deletePersonAccessAction>[0]
): Promise<UsersAndRolesResultForTest> {
  if (input && typeof input === "object" && input.confirmed === true && input.previewVersion === undefined) {
    const preview = await actions.previewDeletePersonAction({ userId: input.userId, emails: input.emails });
    input = { ...input, previewVersion: preview.success ? preview.previewVersion : "f".repeat(32) };
  }
  return actions.deletePersonAccessAction(input);
}


const EVENT = { id: "evt_example_conf", name: "Example Conf 2027", slug: "example-conf-2027" };
const ADMIN_ACCOUNT = {
  id: "user_admin",
  email: "alex@example.invalid",
  verifiedPrimaryEmail: "alex@example.invalid",
  firstName: "Alex",
  lastName: "Example",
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
  "listActiveAccessMemberships",
  "listActiveAccessMembershipsFor",
  "claimCreateMany",
  "claimFindUnique",
  "claimUpdateMany",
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

type ClaimRow = {
  id: string;
  scope: string;
  idempotencyKey: string;
  requestHash: string;
  status: string;
  claimedAt: Date;
  completedAt: Date | null;
  createdAt: Date;
  result: unknown;
  lastError: string | null;
  attempts: number;
};

/**
 * The revocation lease row (IdempotencyClaim) in memory, answering the three
 * calls the lease makes. Its real behavior against PostgreSQL is covered in
 * site-admin-revocation-lock-postgres.test.ts.
 */
const claimTable = { row: null as ClaimRow | null };
function inMemoryClaims() {
  claimTable.row = null;
  mocks.claimCreateMany.mockImplementation(async ({ data: [data] }: { data: Partial<ClaimRow>[] }) => {
    if (claimTable.row) return { count: 0 };
    claimTable.row = {
      id: "claim_1", status: "CLAIMED", result: null, lastError: null, attempts: 1,
      completedAt: null, createdAt: new Date(), ...data,
    } as ClaimRow;
    return { count: 1 };
  });
  mocks.claimFindUnique.mockImplementation(async () => (claimTable.row ? { ...claimTable.row } : null));
  mocks.claimUpdateMany.mockImplementation(
    async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      const row = claimTable.row;
      if (!row) return { count: 0 };
      const matches = where.id
        ? row.id === where.id && row.status === where.status &&
          row.claimedAt.getTime() === (where.claimedAt as Date).getTime()
        : row.status !== "CLAIMED" ||
          row.claimedAt.getTime() < ((where.OR as [unknown, { claimedAt: { lt: Date } }])[1].claimedAt.lt).getTime();
      if (!matches) return { count: 0 };
      const { attempts, ...rest } = data;
      Object.assign(row, rest, attempts ? { attempts: row.attempts + 1 } : {});
      return { count: 1 };
    }
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  clerkWrites.siteAdminOff.clear();
  clerkWrites.mcpOff.clear();
  inMemoryClaims();
  // requireSiteAdmin resolves the admin's user id (requireRole), as main's
  // guard tests set it.
  mocks.requireSiteAdmin.mockResolvedValue("user_admin");
  mocks.requireAdminApi.mockResolvedValue(null);
  mocks.getCurrentUser.mockResolvedValue({ id: "user_admin", role: "admin" });
  mocks.auditCreate.mockResolvedValue({ id: "audit_1" });
  mocks.eventFindUnique.mockResolvedValue(EVENT);
  mocks.memberFindUnique.mockResolvedValue(null);
  mocks.memberFindFirst.mockResolvedValue({ id: "mem_1", role: "REVIEWER" });
  mocks.memberCreate.mockResolvedValue({ id: "mem_new" });
  mocks.memberUpdate.mockResolvedValue({ id: "mem_1" });
  mocks.memberUpdateMany.mockResolvedValue({ count: 1 });
  // Bob is the one account that has verified his addresses; any other
  // address belongs to Ada.
  mocks.findUserIdsWithVerifiedEmail.mockImplementation(async (email: string) =>
    email.startsWith("bob@") ? ["user_bob"] : ["user_ada"]
  );
  // The signed-in admin reads as a site admin (the post-revoke re-read);
  // any other id reads as Ada.
  mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : ADA));
  mocks.scanSiteAccessAccounts.mockResolvedValue({
    status: "complete",
    accounts: [ADMIN_ACCOUNT, BOB],
    accountsScanned: 3660,
    pagesRead: 8,
  });
  mocks.setUserSiteAdmin.mockImplementation(async (userId: string, enabled: boolean) => {
    // Like Clerk: a later read of this account sees the written role.
    if (!enabled) clerkWrites.siteAdminOff.add(userId);
    else clerkWrites.siteAdminOff.delete(userId);
    return {
      ok: true,
      account: { ...ADA, id: userId, role: enabled ? "admin" : null },
      previousRole: enabled ? null : "admin",
    };
  });
  mocks.setUserMcpAdmin.mockImplementation(async (userId: string, enabled: boolean) => {
    if (!enabled) clerkWrites.mcpOff.add(userId);
    else clerkWrites.mcpOff.delete(userId);
    // Like the real setter: reports whether MCP was on just before the call
    // (here, what the latest account read showed).
    const before = (await mocks.getAccessAccount.mock.results.at(-1)?.value) as
      | { mcpAdmin?: boolean }
      | undefined;
    return {
      ok: true,
      account: { ...ADA, id: userId, mcpAdmin: enabled },
      previousRole: null,
      previousMcpAdmin: before?.mcpAdmin === true,
    };
  });
  mocks.searchAccessDirectory.mockResolvedValue([]);
  mocks.listActiveAccessMemberships.mockResolvedValue([]);
  // Like the real read: ACTIVE rows carrying the user id, or whose stored
  // email trims and lowercases to one of the emails. Tests seed the table
  // through listActiveAccessMemberships; a row a removal write has targeted
  // is no longer ACTIVE, as in the database, so Delete's final read doesn't
  // see it again (it would report it as added back).
  mocks.listActiveAccessMembershipsFor.mockImplementation(
    async ({ userId, emails }: { userId: string | null; emails: string[] }) => {
      const keys = new Set(emails.map((email) => email.trim().toLowerCase()));
      // Only a write that changed the row (count > 0) took it out of ACTIVE.
      const removed = new Set(
        mocks.memberUpdateMany.mock.calls
          .filter((_call, index) => {
            const settled = mocks.memberUpdateMany.mock.settledResults[index];
            return settled?.type === "fulfilled" && ((settled.value as { count?: number } | undefined)?.count ?? 0) > 0;
          })
          .map(([arg]) => (arg as { where?: { id?: string } }).where?.id)
      );
      const all = (await mocks.listActiveAccessMemberships()) as Array<{
        memberId?: string;
        userId: string | null;
        email: string;
      }>;
      return all.filter(
        (row) =>
          !removed.has(row.memberId) &&
          ((userId !== null && row.userId === userId) || keys.has(row.email.trim().toLowerCase()))
      );
    }
  );
  mocks.recordActivity.mockResolvedValue({ ok: true });
});

describe("Users & roles actions are admin-gated", () => {
  const calls: ReadonlyArray<readonly [string, () => Promise<{ success: boolean }>]> = [
    ["searchAccessAction", () => actions.searchAccessAction("ada")],
    ["previewDeletePersonAction", () => actions.previewDeletePersonAction({ userId: "user_bob" })],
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
        deletePerson({
          userId: "user_bob",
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
    mocks.requireSiteAdmin.mockResolvedValue(null);

    for (const [name, call] of calls) {
      const result = await call();
      expect(result, name).toEqual({ success: false, error: "Forbidden" });
      expect(sideEffectCalls(), name).toEqual([]);
    }
    // The Delete entry takes the server preview first, which is gated too.
    expect(mocks.requireSiteAdmin).toHaveBeenCalledTimes(calls.length + 1);
    expect(mocks.requireAdminApi).not.toHaveBeenCalled();
    expect(mocks.getCurrentUser).not.toHaveBeenCalled();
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
    expect(mocks.setUserSiteAdmin).toHaveBeenCalledWith("user_bob", false, { writeBy: expect.any(Number) });
    expect(auditActions()).toEqual(["SITE_ADMIN_REVOKED"]);
    expect(mocks.invalidateSiteAccessCache).toHaveBeenCalled();
  });

  it("refuses without writing when the actor lost site admin before the revoke ran (#345)", async () => {
    // Another admin's revocation of this one landed first.
    mocks.getAccessAccount.mockImplementation(async (id: string) =>
      id === "user_admin" ? { ...ADMIN_ACCOUNT, role: null } : ADA
    );

    const result = await actions.setSiteAdminAction({ userId: "user_bob", enabled: false, confirmed: true });

    expect(result).toEqual({
      success: false,
      error: "Your own site admin access was removed (another site admin's change landed first), so nothing was changed.",
    });
    expect(mocks.claimCreateMany).toHaveBeenCalledTimes(1);
    expect(mocks.setUserSiteAdmin).not.toHaveBeenCalled();
    // A refusal changed nothing, so the lease is released at once.
    expect(claimTable.row?.status).toBe("COMPLETED");
    expect(auditActions()).toEqual([]);
  });

  it("refuses without writing when the actor's own account can't be re-read", async () => {
    mocks.getAccessAccount.mockImplementation(async (id: string) => {
      if (id === "user_admin") throw new Error("clerk 503");
      return ADA;
    });

    const result = await actions.setSiteAdminAction({ userId: "user_bob", enabled: false, confirmed: true });

    expect(result).toEqual({
      success: false,
      error: "Couldn't confirm your own site admin access, so nothing was changed.",
    });
    expect(mocks.setUserSiteAdmin).not.toHaveBeenCalled();
    expect(auditActions()).toEqual([]);
  });

  it("gives up without writing when the lease is over a minute old by the time it would write", async () => {
    // a holder that stalls after taking the lease
    // must not send its Clerk write once another revoke could have taken the
    // lease over. Here the actor re-read takes two minutes.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      mocks.getAccessAccount.mockImplementation(async (id: string) => {
        if (id === "user_admin") {
          vi.setSystemTime(Date.now() + 2 * 60 * 1000);
          return ADMIN_ACCOUNT;
        }
        return ADA;
      });

      const result = await actions.setSiteAdminAction({ userId: "user_bob", enabled: false, confirmed: true });

      expect(result).toEqual({
        success: false,
        error: "This change took too long to start, so nothing was changed. Try again.",
      });
      expect(mocks.setUserSiteAdmin).not.toHaveBeenCalled();
      expect(claimTable.row?.status).toBe("COMPLETED");
      expect(auditActions()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives the write a deadline one minute after the lease was taken, and refuses when it passes", async () => {
    // setUserSiteAdmin reads the target before it
    // writes, so the deadline also goes to it, to check after that read.
    const take = mocks.claimCreateMany.getMockImplementation()!;
    let claimedAt = 0;
    mocks.claimCreateMany.mockImplementation(async (...args: unknown[]) => {
      claimedAt = ((args[0] as { data: Array<{ claimedAt: Date }> }).data[0].claimedAt).getTime();
      return take(...(args as [never]));
    });
    mocks.setUserSiteAdmin.mockResolvedValue({
      ok: false,
      error: "The change took too long to start, so nothing was sent.",
      reason: "deadline",
    });

    const result = await actions.setSiteAdminAction({ userId: "user_bob", enabled: false, confirmed: true });

    expect(mocks.setUserSiteAdmin).toHaveBeenCalledWith("user_bob", false, { writeBy: claimedAt + 60_000 });
    expect(result).toEqual({
      success: false,
      error: "This change took too long to start, so nothing was changed. Try again.",
    });
    expect(claimTable.row?.status).toBe("COMPLETED");
    expect(auditActions()).toEqual([]);
  });

  it("takes the lease before re-reading the actor and writing, and releases it after", async () => {
    const order: string[] = [];
    const take = mocks.claimCreateMany.getMockImplementation()!;
    mocks.claimCreateMany.mockImplementation(async (...args: unknown[]) => {
      order.push("lease");
      return take(...(args as [never]));
    });
    mocks.getAccessAccount.mockImplementation(async (id: string) => {
      order.push(`read:${id}`);
      return id === "user_admin" ? ADMIN_ACCOUNT : ADA;
    });
    mocks.setUserSiteAdmin.mockImplementation(async (id: string) => {
      order.push(`write:${id}`);
      return { ok: true, account: { ...BOB, role: null }, previousRole: "admin" };
    });

    await actions.setSiteAdminAction({ userId: "user_bob", enabled: false, confirmed: true });

    expect(order).toEqual(["lease", "read:user_admin", "write:user_bob"]);
    expect(claimTable.row?.status).toBe("COMPLETED");
  });

  it("refuses without writing while another revocation holds the lease", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    try {
      claimTable.row = {
        id: "claim_other", scope: "users-and-roles.site-admin-revocation", idempotencyKey: "lease",
        requestHash: "other", status: "CLAIMED", claimedAt: new Date(), completedAt: null,
        createdAt: new Date(), result: null, lastError: null, attempts: 1,
      };

      const pending = actions.setSiteAdminAction({ userId: "user_bob", enabled: false, confirmed: true });
      await vi.advanceTimersByTimeAsync(6_000);
      const result = await pending;

      expect(result).toEqual({
        success: false,
        error:
          "Another site admin change is still running or couldn't be confirmed, so nothing was changed. If an earlier change couldn't be confirmed, an operator must check the outcome and release its lease; otherwise try again in a few minutes.",
      });
      expect(mocks.setUserSiteAdmin).not.toHaveBeenCalled();
      expect(claimTable.row?.id).toBe("claim_other");
      expect(claimTable.row?.status).toBe("CLAIMED");
    } finally {
      vi.useRealTimers();
    }
  });

  it("doesn't treat a lease another request took over before the insert's readback as its own", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    try {
      const insert = mocks.claimCreateMany.getMockImplementation()!;
      mocks.claimCreateMany.mockImplementationOnce(async (...args: unknown[]) => {
        const inserted = await insert(...(args as [never]));
        // This request stalls past the TTL; another takes the row over first.
        Object.assign(claimTable.row!, { requestHash: "other", claimedAt: new Date(Date.now() + 16 * 60 * 1000) });
        return inserted;
      });

      const pending = actions.setSiteAdminAction({ userId: "user_bob", enabled: false, confirmed: true });
      await vi.advanceTimersByTimeAsync(6_000);
      const result = await pending;

      expect(result).toEqual({
        success: false,
        error:
          "Another site admin change is still running or couldn't be confirmed, so nothing was changed. If an earlier change couldn't be confirmed, an operator must check the outcome and release its lease; otherwise try again in a few minutes.",
      });
      expect(mocks.setUserSiteAdmin).not.toHaveBeenCalled();
      // The other request's lease is untouched: not released by this one.
      expect(claimTable.row).toMatchObject({ requestHash: "other", status: "CLAIMED" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("takes over a lease left unreleased past its TTL", async () => {
    claimTable.row = {
      id: "claim_old", scope: "users-and-roles.site-admin-revocation", idempotencyKey: "lease",
      requestHash: "other", status: "CLAIMED", claimedAt: new Date(Date.now() - 16 * 60 * 1000),
      completedAt: null, createdAt: new Date(0), result: null, lastError: null, attempts: 1,
    };

    const result = await actions.setSiteAdminAction({ userId: "user_bob", enabled: false, confirmed: true });

    expect(result.success).toBe(true);
    expect(mocks.setUserSiteAdmin).toHaveBeenCalledWith("user_bob", false, { writeBy: expect.any(Number) });
    expect(claimTable.row).toMatchObject({ id: "claim_old", status: "COMPLETED", attempts: 2 });
  });

  it("refuses without writing when the lease can't be recorded", async () => {
    mocks.claimCreateMany.mockRejectedValue(new Error("db down"));

    const result = await actions.setSiteAdminAction({ userId: "user_bob", enabled: false, confirmed: true });

    expect(result).toEqual({ success: false, error: "Couldn't start the change, so nothing was changed. Try again." });
    expect(mocks.setUserSiteAdmin).not.toHaveBeenCalled();
  });

  it("refuses without writing when the target can't be read before the write", async () => {
    mocks.setUserSiteAdmin.mockResolvedValue({
      ok: false,
      error: "Couldn't read that account, so nothing was changed.",
      reason: "read-failed",
    });

    const result = await actions.setSiteAdminAction({ userId: "user_bob", enabled: false, confirmed: true });

    expect(result).toEqual({ success: false, error: "Couldn't read that account, so nothing was changed." });
    expect(auditActions()).toEqual([]);
    // No re-read of the target: a failed read sent no write, whatever the target shows now.
    expect(mocks.getAccessAccount.mock.calls.map(([id]) => id)).toEqual(["user_admin"]);
    expect(claimTable.row?.status).toBe("COMPLETED");
  });

  it("counts a failed Clerk write as done when the re-read shows it landed", async () => {
    mocks.setUserSiteAdmin.mockResolvedValue({ ok: false, error: "The account service didn't accept the change.", reason: "write-failed" });
    mocks.getAccessAccount.mockImplementation(async (id: string) =>
      id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, role: null }
    );

    const result = await actions.setSiteAdminAction({ userId: "user_bob", enabled: false, confirmed: true });

    expect(result).toMatchObject({ success: true, message: "Removed site admin from Bob." });
    expect(auditActions()).toEqual(["SITE_ADMIN_REVOKED"]);
  });

  it("keeps the lease when a failed write still reads as admin, since it can land later", async () => {
    // A write that failed in
    // transit can be applied after the re-read, so the role still showing
    // settles nothing.
    mocks.setUserSiteAdmin.mockResolvedValue({ ok: false, error: "The account service didn't accept the change.", reason: "write-failed" });
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : BOB));

    const result = await actions.setSiteAdminAction({ userId: "user_bob", enabled: false, confirmed: true });

    expect(result).toEqual({
      success: false,
      error:
        "The account service didn't confirm the change. Check the person's site admin status. Other site admin removals stay paused until an operator confirms the outcome and releases the lease.",
    });
    expect(auditActions()).toEqual(["SITE_ADMIN_REVOKE_UNCONFIRMED"]);
    expect(claimTable.row?.status).toBe("CLAIMED");
    expect(mocks.invalidateSiteAccessCache).toHaveBeenCalled();
  });

  it("releases the lease at once when Clerk rate-limits the write, since nothing was applied", async () => {
    mocks.setUserSiteAdmin.mockResolvedValue({
      ok: false,
      error: "The account service is busy and refused the change, so nothing was changed. Try again in a minute.",
      reason: "rejected",
    });
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : BOB));

    const result = await actions.setSiteAdminAction({ userId: "user_bob", enabled: false, confirmed: true });

    expect(result).toEqual({
      success: false,
      error: "The account service is busy and refused the change, so nothing was changed. Try again in a minute.",
    });
    expect(claimTable.row?.status).toBe("COMPLETED");
    expect(auditActions()).toEqual([]);
    // No settling re-read of the target: the rejection is already definitive.
    expect(mocks.getAccessAccount.mock.calls.map(([id]) => id)).toEqual(["user_admin"]);
  });

  it("reports an unknown outcome, drops cached access and keeps the lease when neither the write nor its re-read is confirmed", async () => {
    mocks.setUserSiteAdmin.mockResolvedValue({ ok: false, error: "The account service didn't accept the change.", reason: "write-failed" });
    let actorReads = 0;
    mocks.getAccessAccount.mockImplementation(async (id: string) => {
      if (id === "user_admin" && actorReads++ === 0) return ADMIN_ACCOUNT;
      throw new Error("clerk 503");
    });

    const result = await actions.setSiteAdminAction({ userId: "user_bob", enabled: false, confirmed: true });

    expect(result).toEqual({
      success: false,
      error:
        "The account service didn't confirm the change. Check the person's site admin status. Other site admin removals stay paused until an operator confirms the outcome and releases the lease.",
    });
    expect(auditActions()).toEqual(["SITE_ADMIN_REVOKE_UNCONFIRMED"]);
    expect(mocks.auditCreate.mock.calls[0][0].data).toMatchObject({
      actorId: "user_admin",
      entityId: "user_bob",
      diff: { outcome: "unknown" },
    });
    expect(mocks.auditCreate.mock.calls[0][0].data.diff).not.toHaveProperty("role");
    // The write may have landed, so cached access is dropped, and the lease
    // stays held so no other revocation can race a late write.
    expect(mocks.invalidateSiteAccessCache).toHaveBeenCalled();
    expect(claimTable.row?.status).toBe("CLAIMED");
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
      email: " Taylor@Example.com ",
      access: "event:evt_example_conf:ADMIN",
    });

    expect(result.success).toBe(true);
    expect(mocks.memberFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { eventId_email: { eventId: "evt_example_conf", email: "taylor@example.com" } },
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
      email: "reviewer@university.example.invalid",
      access: "event:evt_example_conf:REVIEWER",
    });

    expect(result).toEqual({
      success: true,
      message: "Added reviewer@university.example.invalid to Example Conf 2027 as Reviewer.",
    });
    expect(mocks.memberCreate).toHaveBeenCalledTimes(1);
    expect(mocks.memberCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          eventId: "evt_example_conf",
          email: "reviewer@university.example.invalid",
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
      select: { id: true, role: true, email: true, updatedAt: true },
    });
    expect(mocks.memberUpdateMany).toHaveBeenCalledWith({
      // The role it read is in the write, so the audit's previousRole is the
      // role this write replaced.
      where: { id: "mem_1", status: "ACTIVE", role: "REVIEWER", updatedAt: undefined },
      data: { role: "OWNER" },
    });
    expect(auditActions()).toEqual(["EVENT_MEMBER_ROLE_CHANGED"]);
  });

  it("refuses a role change when the row changed between the read and the write, without retrying", async () => {
    // ADMIN when read, changed by the time of the write. The guarded write
    // misses; it is not retried against whatever grant is active now, which
    // could be a replacement grant that reused the row id.
    mocks.memberFindFirst
      .mockResolvedValueOnce({ id: "mem_1", role: "ADMIN", email: "ada@example.com" })
      .mockResolvedValueOnce({ id: "mem_1", role: "REVIEWER", email: "ada@example.com" });
    mocks.memberUpdateMany.mockResolvedValueOnce({ count: 0 });

    const result = await actions.changeEventRoleAction({
      eventId: "evt_example_conf",
      email: "ada@example.com",
      role: "OWNER",
    });

    expect(result).toEqual({
      success: false,
      error: "Their access changed while this ran, so nothing was changed. Refresh and try again.",
    });
    expect(mocks.memberUpdateMany).toHaveBeenCalledTimes(1);
    expect(auditActions()).toEqual([]);
  });

  it("reports a role change on a row removed while it ran as no longer on the team", async () => {
    mocks.memberFindFirst
      .mockResolvedValueOnce({ id: "mem_1", role: "ADMIN", email: "ada@example.com" })
      .mockResolvedValueOnce(null);
    mocks.memberUpdateMany.mockResolvedValueOnce({ count: 0 });

    const result = await actions.changeEventRoleAction({
      eventId: "evt_example_conf",
      email: "ada@example.com",
      role: "OWNER",
    });

    expect(result).toEqual({ success: false, error: "That person is no longer on this event's team." });
    expect(mocks.memberUpdateMany).toHaveBeenCalledTimes(1);
    expect(auditActions()).toEqual([]);
  });

  it("changes the role on exactly the row the page showed, by id, and records its stored email", async () => {
    mocks.memberFindFirst.mockResolvedValue({ id: "mem_bobs", role: "REVIEWER", email: "Bob@example.com" });

    const result = await actions.changeEventRoleAction({
      eventId: "evt_example_conf",
      email: "someone-else@example.com",
      memberId: "mem_bobs",
      role: "ADMIN",
    });

    expect(result).toMatchObject({ success: true });
    expect(result.success && result.message).toMatch(/^Bob@example\.com is now/);
    expect(mocks.memberFindFirst).toHaveBeenCalledWith({
      where: { id: "mem_bobs", eventId: "evt_example_conf", status: "ACTIVE" },
      select: { id: true, role: true, email: true, updatedAt: true },
    });
    expect(mocks.auditCreate.mock.calls[0][0].data.diff).toMatchObject({ email: "Bob@example.com" });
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

describe("removing one event role", () => {
  it("removes exactly the row the page showed, by id, when it sends one", async () => {
    mocks.memberFindFirst.mockImplementation(async ({ where }: { where: { id?: string } }) =>
      where.id === "mem_bobs" ? { id: "mem_bobs", role: "ADMIN" } : { id: "mem_carols", role: "ADMIN" }
    );

    const result = await actions.removeEventMembershipAction({
      eventId: "evt_example_conf",
      email: "Bob@example.com",
      memberId: "mem_bobs",
      confirmed: true,
    });

    expect(result).toMatchObject({ success: true });
    // The lookup is scoped to the event as well as the id.
    expect(mocks.memberFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "mem_bobs", eventId: "evt_example_conf", status: "ACTIVE" },
      })
    );
    expect(mocks.memberUpdateMany).toHaveBeenCalledWith({
      where: { id: "mem_bobs", status: "ACTIVE", role: "ADMIN" },
      data: { status: "REMOVED" },
    });
  });
});

describe("MCP access and audit durability", () => {
  it("reuses setUserMcpAdmin for the MCP toggle and audits it", async () => {
    mocks.setUserMcpAdmin.mockResolvedValue({
      ok: true,
      account: { ...ADA, mcpAdmin: false },
      previousRole: null,
      previousMcpAdmin: true,
    });
    const result = await actions.setMcpAccessAction({ userId: "user_ada", enabled: false });

    expect(result.success).toBe(true);
    expect(mocks.setUserMcpAdmin).toHaveBeenCalledWith("user_ada", false);
    expect(mocks.auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "MCP_ADMIN_DISABLED",
        entityType: "clerk_user",
        entityId: "user_ada",
        diff: { mcpAdmin: false, targetEmail: "ada@example.com", previousMcpAdmin: true },
      }),
    });
  });

  it("drops cached access after an MCP write that failed in transit, but not after a failed read", async () => {
    // CodeRabbit (review on 701054c, outside the diff): a write-failed
    // result may have landed, so the cached access must not keep showing
    // the old state.
    mocks.setUserMcpAdmin.mockResolvedValueOnce({ ok: false, error: "Couldn't update that account.", reason: "write-failed" });
    const failedWrite = await actions.setMcpAccessAction({ userId: "user_ada", enabled: false });
    expect(failedWrite.success).toBe(false);
    expect(mocks.invalidateSiteAccessCache).toHaveBeenCalledTimes(1);
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/organizer/admin/users");

    mocks.invalidateSiteAccessCache.mockClear();
    mocks.setUserMcpAdmin.mockResolvedValueOnce({ ok: false, error: "Couldn't read that account, so nothing was changed.", reason: "read-failed" });
    const failedRead = await actions.setMcpAccessAction({ userId: "user_ada", enabled: false });
    expect(failedRead.success).toBe(false);
    expect(mocks.invalidateSiteAccessCache).not.toHaveBeenCalled();
  });

  it("audits the clear but doesn't claim a change when MCP access read as off", async () => {
    mocks.setUserMcpAdmin.mockResolvedValue({
      ok: true,
      account: { ...ADA, mcpAdmin: false },
      previousRole: null,
      previousMcpAdmin: false,
    });

    const result = await actions.setMcpAccessAction({ userId: "user_ada", enabled: false });

    expect(result).toMatchObject({ success: true });
    // The state now, not "already off": a grant landing between the read and
    // the clear is cleared too.
    expect(result.success && result.message).toBe("MCP access is off for Ada.");
    // The clear is always written (a grant after the read is revoked by it),
    // so it is audited, with what the read showed.
    expect(auditActions()).toEqual(["MCP_ADMIN_DISABLED"]);
    expect(mocks.auditCreate.mock.calls[0][0].data.diff).toMatchObject({ previousMcpAdmin: false });
    // The flag was still cleared, so afterWrite drops the cached access
    // (directory and connector) as for any change;
    // earlier this path skipped it.
    expect(mocks.invalidateSiteAccessCache).toHaveBeenCalled();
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
  /** Ids of the rows the delete soft-removed, in order (it removes by row id). */
  const removedIds = () => mocks.memberUpdateMany.mock.calls.map(([arg]) => arg.where.id);

  beforeEach(() => {
    // Delete removes by row id: the row lookup answers for the id it's given.
    // The row lookup answers for the id it's given, with the stored email
    // and link the seeded memberships have.
    mocks.memberFindFirst.mockImplementation(async ({ where }: { where: { id?: string } }) => {
      if (!where.id) return { id: "mem_1", role: "REVIEWER" };
      const seeded = ((await mocks.listActiveAccessMemberships()) ?? []) as Array<{
        memberId: string;
        email: string;
        userId: string | null;
      }>;
      const row = seeded.find((membership) => membership.memberId === where.id);
      return { id: where.id, role: "ADMIN", email: row?.email ?? null, userId: row ? row.userId : null };
    });
  });

  it("requires the confirm step before reading or writing anything", async () => {
    const result = await deletePerson({ userId: "user_bob" });
    expect(result).toEqual({ success: false, error: "Confirm this change first." });
    expect(sideEffectCalls()).toEqual(["getCurrentUser"]);
  });

  it("rejects malformed input without touching anything", async () => {
    const inputs = [
      { confirmed: true },
      { userId: "bad id!", confirmed: true },
      { emails: ["  "], confirmed: true },
      { emails: [], confirmed: true },
      { emails: "jennifer@example.or", confirmed: true },
      { emails: [{ eventId: "evt_example_conf", email: "jennifer@example.or" }], confirmed: true },
      { emails: Array.from({ length: 51 }, (_, i) => `person${i}@example.com`), confirmed: true },
    ];
    for (const input of inputs) {
      const result = await deletePerson(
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
    const result = await deletePerson({
      userId: "user_admin",
      confirmed: true,
    });
    expect(result.success === false && result.error).toMatch(/your own access/);
    // The preview reads the account twice (the account, then its verified
    // address); Delete itself refuses before reading it.
    expect(mocks.getAccessAccount).toHaveBeenCalledTimes(2);
    expect(mocks.setUserSiteAdmin).not.toHaveBeenCalled();
    expect(mocks.memberUpdateMany).not.toHaveBeenCalled();
  });

  it("refuses to delete the last site admin and changes nothing", async () => {
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : BOB_ADMIN_MCP));
    mocks.scanSiteAccessAccounts.mockResolvedValue({
      status: "complete",
      accounts: [BOB],
      accountsScanned: 3660,
      pagesRead: 8,
    });

    const result = await deletePerson({
      userId: "user_bob",
      confirmed: true,
    });

    expect(result.success === false && result.error).toMatch(/last site admin/);
    expect(mocks.setUserSiteAdmin).not.toHaveBeenCalled();
    expect(mocks.setUserMcpAdmin).not.toHaveBeenCalled();
    expect(mocks.memberUpdateMany).not.toHaveBeenCalled();
    expect(mocks.auditCreate).not.toHaveBeenCalled();
  });

  it("removes site admin, MCP access, and every event role, re-reading the account first", async () => {
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : BOB_ADMIN_MCP));

    mocks.listActiveAccessMemberships.mockResolvedValue([BOB_ROLE]);

    const result = await deletePerson({
      userId: "user_bob",
      confirmed: true,
    });

    expect(result).toMatchObject({ success: true });
    expect(result.success && result.message).toMatch(/sign-in account was not deleted/);
    expect(mocks.getAccessAccount).toHaveBeenCalledWith("user_bob");
    expect(mocks.setUserSiteAdmin).toHaveBeenCalledWith("user_bob", false, { writeBy: expect.any(Number) });
    expect(mocks.setUserMcpAdmin).toHaveBeenCalledWith("user_bob", false);
    // Removed once, by the current database row's id.
    expect(mocks.memberUpdateMany).toHaveBeenCalledTimes(1);
    // The write repeats the owner check, so a row re-linked since the read stays.
    expect(mocks.memberUpdateMany).toHaveBeenCalledWith({
      where: { id: BOB_ROLE.memberId, status: "ACTIVE", role: "ADMIN", userId: "user_bob" },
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
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, role: "admin", mcpAdmin: false }));
    mocks.setUserSiteAdmin.mockResolvedValue({
      ok: true,
      account: { ...BOB, role: null, mcpAdmin: true },
      previousRole: "admin",
    });
    // The MCP setter reads the flag itself, so it sees the late grant.
    mocks.setUserMcpAdmin.mockResolvedValue({
      ok: true,
      account: { ...BOB, role: null, mcpAdmin: false },
      previousRole: null,
      previousMcpAdmin: true,
    });

    const result = await deletePerson({
      userId: "user_bob",
      confirmed: true,
    });

    expect(result).toMatchObject({ success: true });
    expect(result.success && result.message).toMatch(/MCP access/);
    expect(mocks.setUserMcpAdmin).toHaveBeenCalledWith("user_bob", false);
    expect(auditActions()).toEqual(["SITE_ADMIN_REVOKED", "MCP_ADMIN_DISABLED"]);
  });

  it("audits the MCP clear but doesn't list MCP access as removed for an account whose flag read as off", async () => {
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, role: null, mcpAdmin: false }));
    mocks.listActiveAccessMemberships.mockResolvedValue([BOB_ROLE]);

    const result = await deletePerson({
      userId: "user_bob",
      confirmed: true,
    });

    // The clear is reported as the state now, never as an MCP grant removed.
    expect(result).toEqual({
      success: true,
      message:
        "Deleted Bob from Users & roles (removed 1 event role). MCP access is off. Their sign-in account was not deleted.",
    });
    expect(mocks.setUserMcpAdmin).toHaveBeenCalledWith("user_bob", false);
    expect(auditActions()).toEqual(["MCP_ADMIN_DISABLED", "EVENT_MEMBER_REMOVED"]);
    expect(mocks.auditCreate.mock.calls[0][0].data.diff).toMatchObject({ previousMcpAdmin: false });
  });

  it("reports a role removal that threw as unknown, never 'Nothing was changed', and refreshes the Team page", async () => {
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, role: null, mcpAdmin: false }));
    mocks.memberUpdateMany.mockRejectedValue(new Error("db down"));
    mocks.listActiveAccessMemberships.mockResolvedValue([BOB_ROLE]);

    const result = await deletePerson({
      userId: "user_bob",
      confirmed: true,
    });

    expect(result.success).toBe(false);
    const error = result.success === false ? result.error : "";
    expect(error).toMatch(/Whether that role was removed is unknown/);
    expect(error).not.toMatch(/Nothing was changed|db down/);
    // The MCP clear is recorded; the unconfirmed removal is not.
    expect(auditActions()).toEqual(["MCP_ADMIN_DISABLED"]);
    expect(mocks.invalidateSiteAccessCache).toHaveBeenCalled();
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/organizer/events/${BOB_ROLE.eventSlug}/projects/team`);
  });

  it("says nothing was changed when a step fails before any write", async () => {
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, role: "admin", mcpAdmin: false }));
    // The read before the write failed, so nothing was sent.
    mocks.setUserSiteAdmin.mockResolvedValue({ ok: false, error: "Couldn't update that account.", reason: "read-failed" });

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    expect(result.success === false && result.error).toMatch(/Nothing was changed\. Try again\./);
    expect(auditActions()).toEqual([]);
    // A read failure isn't a possibly-landed write: no settlement re-read of
    // the target, and Delete stops before the MCP and membership steps.
    // Two of these are the preview's reads.
    expect(mocks.getAccessAccount.mock.calls.filter(([id]) => id === "user_bob")).toHaveLength(4);
    expect(mocks.setUserMcpAdmin).not.toHaveBeenCalled();
    expect(mocks.memberUpdateMany).not.toHaveBeenCalled();
  });

  it("lists what was removed before a later step fails", async () => {
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, role: "admin", mcpAdmin: false }));
    mocks.setUserSiteAdmin.mockResolvedValue({
      ok: true,
      account: { ...BOB, role: null, mcpAdmin: false },
      previousRole: "admin",
    });
    mocks.memberUpdateMany.mockRejectedValue(new Error("db down"));
    mocks.listActiveAccessMemberships.mockResolvedValue([BOB_ROLE]);

    const result = await deletePerson({
      userId: "user_bob",
      confirmed: true,
    });

    expect(result.success).toBe(false);
    expect(result.success === false && result.error).toMatch(/Already removed: site admin\./);
    expect(mocks.invalidateSiteAccessCache).toHaveBeenCalled();
  });

  it("deletes an invitation that never became an account (typo'd email)", async () => {
    mocks.listActiveAccessMemberships.mockResolvedValue([
      activeMembership("evt_example_conf", "jennifer@example.or", null),
    ]);

    const result = await deletePerson({
      userId: null,
      emails: ["jennifer@example.or"],
      confirmed: true,
    });

    expect(result).toMatchObject({ success: true });
    // Only the operator's own authority re-check reads an account.
    expect(mocks.getAccessAccount.mock.calls.every(([id]) => id === "user_admin")).toBe(true);
    expect(mocks.setUserSiteAdmin).not.toHaveBeenCalled();
    expect(mocks.setUserMcpAdmin).not.toHaveBeenCalled();
    expect(removedIds()).toEqual([
      activeMembership("evt_example_conf", "jennifer@example.or", null).memberId,
    ]);
    expect(auditActions()).toEqual(["EVENT_MEMBER_REMOVED"]);
  });

  it("refuses an invitation-only row at an address the acting admin has verified, before anything else (r4696390811)", async () => {
    // The admin verified admin.alt@example.com after the page loaded, so the
    // invitation-only row shown for it is now their own.
    const invitation = activeMembership("evt_example_conf", "admin.alt@example.com", null);
    mocks.listActiveAccessMemberships.mockResolvedValue([invitation]);
    mocks.findUserIdsWithVerifiedEmail.mockResolvedValue(["user_admin"]);

    const result = await deletePerson({
      userId: null,
      emails: ["admin.alt@example.com"],
      confirmed: true,
    });

    expect(result).toEqual({ success: false, error: "You can't delete your own access. Ask another site admin to do it." });
    expect(mocks.findUserIdsWithVerifiedEmail).toHaveBeenCalledWith("admin.alt@example.com");
    // Only the preview lists memberships; Delete refuses before its own read.
    expect(mocks.listActiveAccessMembershipsFor).toHaveBeenCalledTimes(1);
    expect(removedIds()).toEqual([]);

    // An owner lookup that fails refuses too (fail closed).
    mocks.findUserIdsWithVerifiedEmail.mockRejectedValueOnce(new Error("clerk down"));
    const unread = await deletePerson({
      userId: null,
      emails: ["admin.alt@example.com"],
      confirmed: true,
    });
    expect(unread.success === false && unread.error).toMatch(/Couldn't confirm whose invitations these are/);
    expect(removedIds()).toEqual([]);
  });

  it("removes a set-aside invitation Bob links while Delete runs, not reporting it as shared (r4696390820)", async () => {
    // shared@example.com has two verified owners, so selection sets the
    // invitation aside; Bob links it only after the first removal, past the
    // check after the account writes.
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : {
      ...BOB,
      verifiedPrimaryEmail: "shared@example.com",
      role: null,
      mcpAdmin: false,
    }));
    mocks.findUserIdsWithVerifiedEmail.mockResolvedValue(["user_bob", "user_twin"]);
    mocks.eventFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({
      id: where.id,
      name: `Event ${where.id}`,
      slug: where.id,
    }));
    const linked = activeMembership("evt_a", "bob@example.com", "user_bob");
    const invitation = activeMembership("evt_b", "shared@example.com", null);
    mocks.listActiveAccessMemberships.mockImplementation(async () =>
      mocks.memberUpdateMany.mock.calls.length === 0
        ? [linked, invitation]
        : [{ ...invitation, userId: "user_bob" }]
    );

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    expect(result).toMatchObject({ success: true });
    expect(removedIds()).toEqual([linked.memberId, invitation.memberId]);
    // Its write requires Bob's link, as a target's does.
    expect(JSON.stringify(mocks.memberUpdateMany.mock.calls[1][0].where)).toContain('"userId":"user_bob"');
    expect(result.success && result.message).toMatch(/2 event roles/);
    expect(result.success && result.message).not.toMatch(/Left in place/);
  });

  it("also removes an invitation a check set aside during the loop once Bob has linked it (r4696788926)", async () => {
    // Selected while only Bob had verified bob@example.com; the check before
    // it (after the first removal) finds a second owner and sets it aside;
    // Bob links it before Delete's final read.
    let ownerReads = 0;
    mocks.findUserIdsWithVerifiedEmail.mockImplementation(async () =>
      ++ownerReads <= 2 ? ["user_bob"] : ["user_bob", "user_twin"]
    );
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, verifiedPrimaryEmail: "bob@example.com", role: null, mcpAdmin: false }));
    mocks.eventFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({
      id: where.id,
      name: `Event ${where.id}`,
      slug: where.id,
    }));
    const linked = activeMembership("evt_a", "bob@example.com", "user_bob");
    const invitation = activeMembership("evt_b", "bob@example.com", null);
    mocks.listActiveAccessMemberships.mockImplementation(async () =>
      ownerReads >= 4 ? [linked, { ...invitation, userId: "user_bob" }] : [linked, invitation]
    );

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    expect(result).toMatchObject({ success: true });
    // Plus the extra read after a late row queued by the final read was removed.
    expect(ownerReads).toBe(5);
    expect(removedIds()).toEqual([linked.memberId, invitation.memberId]);
    expect(JSON.stringify(mocks.memberUpdateMany.mock.calls[1][0].where)).toContain('"userId":"user_bob"');
    expect(result.success && result.message).not.toMatch(/Left in place/);
  });

  it("reports a role another admin added back during the deletion, without removing it again (r4696888330)", async () => {
    // Bob's role is removed, then another admin re-adds it: the same row is
    // ACTIVE again by Delete's final read.
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, verifiedPrimaryEmail: "bob@example.com", role: null, mcpAdmin: false }));
    mocks.findUserIdsWithVerifiedEmail.mockResolvedValue(["user_bob"]);
    mocks.eventFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({
      id: where.id,
      name: `Event ${where.id}`,
      slug: where.id,
    }));
    const linked = activeMembership("evt_a", "bob@example.com", "user_bob");
    mocks.listActiveAccessMemberships.mockResolvedValue([linked]);
    mocks.listActiveAccessMembershipsFor.mockResolvedValue([linked]);

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    // Still theirs and active again, so the deletion is incomplete.
    expect(result.success).toBe(false);
    expect(removedIds()).toEqual([linked.memberId]);
    expect(!result.success && result.error).toMatch(/the deletion is incomplete/);
    expect(!result.success && result.error).toMatch(
      /Left in place: the Event evt_a role, which another admin added back during this deletion/
    );
  });

  it("reports a set-aside invitation another account linked meanwhile as linked, not shared (r4696899826)", async () => {
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, verifiedPrimaryEmail: "shared@example.com", role: null, mcpAdmin: false }));
    mocks.findUserIdsWithVerifiedEmail.mockResolvedValue(["user_bob", "user_twin"]);
    mocks.eventFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({
      id: where.id,
      name: `Event ${where.id}`,
      slug: where.id,
    }));
    const linked = activeMembership("evt_a", "bob@example.com", "user_bob");
    const invitation = activeMembership("evt_b", "shared@example.com", null);
    // The other owner links the invitation after Bob's role is removed.
    mocks.listActiveAccessMemberships.mockImplementation(async () =>
      mocks.memberUpdateMany.mock.calls.length === 0 ? [linked, invitation] : [linked, { ...invitation, userId: "user_twin" }]
    );

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    expect(result).toMatchObject({ success: true });
    expect(removedIds()).toEqual([linked.memberId]);
    expect(result.success && result.message).toMatch(
      /Left in place: the Event evt_b role addressed to shared@example\.com, which is linked to another account/
    );
    expect(result.success && result.message).not.toMatch(/more than one account has verified/);
  });

  it("checks an invitation-only row against the acting admin again just before removing it (r4697201314)", async () => {
    const invitation = activeMembership("evt_example_conf", "admin.alt@example.com", null);
    // Unverified at the start; the admin verifies it while Delete reads the
    // roles, so only a check after that read sees it (r4697776133). The
    // preview reads the roles first, so the verification lands on Delete's read.
    let reads = 0;
    let verified = false;
    mocks.listActiveAccessMemberships.mockImplementation(async () => {
      if (reads++ > 0) verified = true;
      return [invitation];
    });
    mocks.findUserIdsWithVerifiedEmail.mockImplementation(async () => (verified ? ["user_admin"] : []));

    const result = await deletePerson({
      userId: null,
      emails: ["admin.alt@example.com"],
      confirmed: true,
    });

    expect(result.success === false && result.error).toMatch(/that address is now verified on your account/);
    expect(mocks.findUserIdsWithVerifiedEmail).toHaveBeenCalledTimes(2);
    expect(removedIds()).toEqual([]);
  });

  describe("Delete's final read reports what it finds (CodeRabbit review on ffaa6c1)", () => {
    const named = () =>
      mocks.eventFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        name: `Event ${where.id}`,
        slug: where.id,
      }));

    it("drops a reported role that is gone by then (r4697201345)", async () => {
      mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, verifiedPrimaryEmail: "shared@example.com", role: null, mcpAdmin: false }));
      mocks.findUserIdsWithVerifiedEmail.mockResolvedValue(["user_bob", "user_twin"]);
      named();
      const linked = activeMembership("evt_a", "bob@example.com", "user_bob");
      const invitation = activeMembership("evt_b", "shared@example.com", null);
      // Another admin removes the shared invitation after Bob's role goes.
      mocks.listActiveAccessMemberships.mockImplementation(async () =>
        mocks.memberUpdateMany.mock.calls.length === 0 ? [linked, invitation] : [linked]
      );

      const result = await deletePerson({ userId: "user_bob", confirmed: true });

      expect(result).toMatchObject({ success: true });
      expect(removedIds()).toEqual([linked.memberId]);
      expect(result.success && result.message).not.toMatch(/Left in place/);
    });

    it("reports a role added back but linked to another account as linked (r4697201361)", async () => {
      mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, verifiedPrimaryEmail: "bob@example.com", role: null, mcpAdmin: false }));
      mocks.findUserIdsWithVerifiedEmail.mockResolvedValue(["user_bob"]);
      named();
      const linked = activeMembership("evt_a", "bob@example.com", "user_bob");
      mocks.listActiveAccessMemberships.mockResolvedValue([linked]);
      mocks.listActiveAccessMembershipsFor.mockImplementation(async () =>
        mocks.memberUpdateMany.mock.calls.length === 0 ? [linked] : [{ ...linked, userId: "user_carol" }]
      );

      const result = await deletePerson({ userId: "user_bob", confirmed: true });

      expect(result).toMatchObject({ success: true });
      expect(removedIds()).toEqual([linked.memberId]);
      expect(result.success && result.message).toMatch(
        /Left in place: the Event evt_a role addressed to bob@example\.com, which is linked to another account/
      );
      expect(result.success && result.message).not.toMatch(/added back/);
    });

    it("removes a role by the link the final read found, not the stale one (r4697201371)", async () => {
      // Linked to Bob when selected, linked to Carol at its removal (left in
      // place), then an unlinked invitation at Bob's own address by the
      // final read: removed while unlinked.
      mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, verifiedPrimaryEmail: "bob@example.com", role: null, mcpAdmin: false }));
      mocks.findUserIdsWithVerifiedEmail.mockResolvedValue(["user_bob"]);
      named();
      const row = activeMembership("evt_a", "bob@example.com", "user_bob");
      let reads = 0;
      mocks.listActiveAccessMembershipsFor.mockImplementation(async () =>
        mocks.memberUpdateMany.mock.calls.length > 0 ? [] : ++reads <= 2 ? [row] : [{ ...row, userId: null }]
      );
      mocks.listActiveAccessMemberships.mockImplementation(async () =>
        reads <= 2 ? [{ ...row, userId: "user_carol" }] : [{ ...row, userId: null }]
      );

      const result = await deletePerson({ userId: "user_bob", confirmed: true });

      expect(result).toMatchObject({ success: true });
      expect(removedIds()).toEqual([row.memberId]);
      expect(JSON.stringify(mocks.memberUpdateMany.mock.calls[0][0].where)).toContain('"userId":null');
      expect(result.success && result.message).not.toMatch(/linked to another account/);
    });

    it("reports a removed role back as an invitation at an address Bob now shares (r4697776117)", async () => {
      mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, verifiedPrimaryEmail: "bob@example.com", role: null, mcpAdmin: false }));
      named();
      const linked = activeMembership("evt_a", "bob@example.com", "user_bob");
      mocks.listActiveAccessMemberships.mockResolvedValue([linked]);
      // After the removal another admin reactivates the row unlinked, and a
      // second account has verified bob@example.com by then.
      const removed = () => mocks.memberUpdateMany.mock.calls.length > 0;
      mocks.listActiveAccessMembershipsFor.mockImplementation(async () =>
        removed() ? [{ ...linked, userId: null }] : [linked]
      );
      mocks.findUserIdsWithVerifiedEmail.mockImplementation(async () =>
        removed() ? ["user_bob", "user_twin"] : ["user_bob"]
      );

      const result = await deletePerson({ userId: "user_bob", confirmed: true });

      expect(result).toMatchObject({ success: true });
      expect(removedIds()).toEqual([linked.memberId]);
      expect(result.success && result.message).toMatch(
        /Left in place: the Event evt_a role addressed to bob@example\.com, which more than one account has verified/
      );
      expect(result.success && result.message).not.toMatch(/added back/);
    });

    it("checks an invitation the final read adds against its address owner before removing it (r4697776100)", async () => {
      // Bob has only MCP access when Delete selects. By its final read an
      // invitation at his address exists, and another account verifies that
      // address while the read runs. Nothing was removed before it, so it is
      // still checked before it goes.
      mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, verifiedPrimaryEmail: "bob@example.com", role: null, mcpAdmin: true }));
      named();
      const invitation = activeMembership("evt_a", "bob@example.com", null);
      const setMcp = mocks.setUserMcpAdmin.getMockImplementation()!;
      let mcpWriteDone = false;
      let twinVerified = false;
      mocks.setUserMcpAdmin.mockImplementation(async (...args: [string, boolean]) => {
        const written = await setMcp(...args);
        mcpWriteDone = true;
        return written;
      });
      mocks.listActiveAccessMemberships.mockImplementation(async () => {
        if (!mcpWriteDone) return [];
        twinVerified = true;
        return [invitation];
      });
      mocks.findUserIdsWithVerifiedEmail.mockImplementation(async () =>
        twinVerified ? ["user_bob", "user_twin"] : ["user_bob"]
      );

      const result = await deletePerson({ userId: "user_bob", confirmed: true });

      // The invitation did not exist when the operator confirmed, so it is
      // access added since: Delete stops and asks for a new confirmation
      // instead of removing it (#326 preview binding).
      expect(result.success).toBe(false);
      expect(result.success === false && result.error).toMatch(/their access changed since you confirmed/);
      expect(removedIds()).toEqual([]);
    });
  });

  it("removes an invitation at a primary address Bob verified during the request (review 6059547773)", async () => {
    // No invitation at bob@example.com when Delete read it; by the end his
    // primary address is bob.new@example.com, which only he has verified.
    let accountReads = 0;
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : {
      ...BOB,
      verifiedPrimaryEmail: accountReads++ < 4 ? "bob@example.com" : "bob.new@example.com",
      role: null,
      mcpAdmin: false,
    }));
    mocks.findUserIdsWithVerifiedEmail.mockResolvedValue(["user_bob"]);
    mocks.eventFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({
      id: where.id,
      name: `Event ${where.id}`,
      slug: where.id,
    }));
    const linked = activeMembership("evt_a", "bob@example.com", "user_bob");
    const invitation = activeMembership("evt_b", "bob.new@example.com", null);
    mocks.listActiveAccessMemberships.mockResolvedValue([linked, invitation]);

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    // The invitation at the address Bob verified during the request was not
    // on the confirmed list: Delete removes what was confirmed, then stops
    // and asks for a new confirmation instead of removing it (#326).
    expect(result.success).toBe(false);
    expect(result.success === false && result.error).toMatch(/their access changed since you confirmed/);
    expect(removedIds()).toEqual([linked.memberId]);
  });

  it("removes the selected row by id, never another person's row whose email differs only in case", async () => {
    // (eventId, email) is unique case-sensitively, so both rows can exist.
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : {
      ...BOB,
      verifiedPrimaryEmail: "bob@example.com",
      role: null,
      mcpAdmin: false,
    }));
    const bobs = activeMembership("evt_example_conf", "Bob@example.com", "user_bob");
    const carols = activeMembership("evt_example_conf", "bob@example.com", "user_carol");
    mocks.listActiveAccessMemberships.mockResolvedValue([bobs, carols]);

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    expect(result).toMatchObject({ success: true });
    expect(removedIds()).toEqual([bobs.memberId]);
    expect(mocks.memberFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: bobs.memberId, eventId: "evt_example_conf", status: "ACTIVE" } })
    );
    expect(result.success && result.message).toMatch(/Left in place: the Event evt_example_conf role/);
  });

  it("removes an invitation's unlinked roles and reports one that has since been linked to an account", async () => {
    // The invitee signed in to evt_b since; getEventMemberAccess linked it.
    // Reloading wouldn't change that, so it's reported, not a hard stop.
    mocks.eventFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({
      id: where.id,
      name: `Event ${where.id}`,
      slug: where.id,
    }));
    const unlinked = activeMembership("evt_a", "jennifer@example.org", null);
    const linked = activeMembership("evt_b", "jennifer@example.org", "user_jennifer");
    mocks.listActiveAccessMemberships.mockResolvedValue([unlinked, linked]);

    const result = await deletePerson({
      userId: null,
      emails: ["jennifer@example.org"],
      confirmed: true,
    });

    expect(result).toMatchObject({ success: true });
    expect(removedIds()).toEqual([unlinked.memberId]);
    expect(result.success && result.message).toMatch(
      /Left in place: the Event evt_b role addressed to jennifer@example\.org, which is linked to another account/
    );
  });

  it("removes event roles granted after the page loaded, read from the database", async () => {
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : {
      ...BOB,
      verifiedPrimaryEmail: "bob@example.com",
      role: null,
      mcpAdmin: false,
    }));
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
      // A row on Bob's verified email linked to another account: the page
      // shows it on that account's row, so it is left and reported.
      activeMembership("evt_e", "bob@example.com", "user_other"),
      // Someone else's roles.
      activeMembership("evt_a", "ada@example.com", "user_ada"),
      activeMembership("evt_d", "carol@example.com", null),
    ]);

    const result = await deletePerson({
      userId: "user_bob",
      confirmed: true,
    });

    expect(result).toMatchObject({ success: true });
    expect(result.success && result.message).toMatch(/3 event roles/);
    expect(result.success && result.message).toMatch(
      /Left in place: the Event evt_e role addressed to bob@example\.com, which is linked to another account/
    );
    expect(removedIds()).toEqual([
      activeMembership("evt_a", "bob@example.com", "user_bob").memberId,
      activeMembership("evt_b", "bob@example.com", "user_bob").memberId,
      activeMembership("evt_c", "Bob@Example.com", null).memberId,
    ]);
    expect(auditActions()).toEqual([
      "MCP_ADMIN_DISABLED",
      "EVENT_MEMBER_REMOVED",
      "EVENT_MEMBER_REMOVED",
      "EVENT_MEMBER_REMOVED",
    ]);
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/organizer/events/evt_b/projects/team");
  });

  it("leaves a submitted role alone once it belongs to another account", async () => {
    // The page showed this invitation on Bob's row; since then another account
    // signed in with the address and the row was linked to them.
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, role: null, mcpAdmin: false }));
    mocks.listActiveAccessMemberships.mockResolvedValue([
      activeMembership("evt_example_conf", "shared@example.com", "user_other"),
    ]);

    const result = await deletePerson({
      userId: "user_bob",
      confirmed: true,
    });

    expect(result).toMatchObject({ success: true });
    expect(mocks.memberUpdateMany).not.toHaveBeenCalled();
    expect(auditActions()).toEqual(["MCP_ADMIN_DISABLED"]);
  });

  it("doesn't treat an old address on the person's role as theirs for invitations", async () => {
    // Bob's linked role still carries his old address, which now belongs to
    // Carol's account; invitations to it show on Carol's row, not Bob's.
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : {
      ...BOB,
      verifiedPrimaryEmail: "bob@new.example.com",
      role: null,
      mcpAdmin: false,
    }));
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

    const result = await deletePerson({
      userId: "user_bob",
      confirmed: true,
    });

    expect(result).toMatchObject({ success: true });
    expect(removedIds()).toEqual([
      activeMembership("evt_a", "old@example.com", "user_bob").memberId,
      activeMembership("evt_c", "bob@new.example.com", null).memberId,
    ]);
  });

  it("leaves a role on the account's verified email that is linked to another account, and says so", async () => {
    // The page shows a row linked to another user id on that account's row,
    // so deleting this person must not take it away from them.
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : {
      ...BOB,
      verifiedPrimaryEmail: "bob@example.com",
      role: null,
      mcpAdmin: false,
    }));
    mocks.listActiveAccessMemberships.mockResolvedValue([
      activeMembership("evt_example_conf", "bob@example.com", "user_carol"),
    ]);

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    expect(result).toMatchObject({ success: true });
    expect(result.success && result.message).toMatch(/MCP access is off for Bob, and no other access was left to remove/);
    expect(result.success && result.message).toMatch(/Left in place: the Event evt_example_conf role/);
    expect(mocks.memberUpdateMany).not.toHaveBeenCalled();
  });

  it("removes unlinked roles on the verified email when this account is its one verified owner", async () => {
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : {
      ...BOB,
      verifiedPrimaryEmail: "bob@example.com",
      role: null,
      mcpAdmin: false,
    }));
    mocks.listActiveAccessMemberships.mockResolvedValue([
      activeMembership("evt_example_conf", "Bob@Example.com", null),
    ]);

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    expect(result).toMatchObject({ success: true });
    expect(result.success && result.message).toMatch(/1 event role/);
    // Invitations follow the
    // address only when one account has verified it, checked with Clerk.
    expect(mocks.findUserIdsWithVerifiedEmail).toHaveBeenCalledWith("bob@example.com");
  });

  it("still removes an invitation that linked to the person being deleted since it was read", async () => {
    // Bob loaded the event between the membership read and the removal, and
    // sign-in linked his invitation to his own account.
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, verifiedPrimaryEmail: "bob@example.com", role: null, mcpAdmin: false }));
    const invitation = activeMembership("evt_example_conf", "bob@example.com", null);
    mocks.listActiveAccessMemberships.mockResolvedValue([invitation]);
    mocks.memberFindFirst.mockResolvedValue({
      id: invitation.memberId, role: "ADMIN", email: "bob@example.com", userId: "user_bob",
    });

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    expect(result).toMatchObject({ success: true });
    expect(result.success && result.message).toMatch(/1 event role/);
    expect(result.success && result.message).not.toMatch(/Left in place/);
    expect(mocks.memberUpdateMany).toHaveBeenCalledWith({
      where: { id: invitation.memberId, status: "ACTIVE", role: "ADMIN", OR: [{ userId: null }, { userId: "user_bob" }] },
      data: { status: "REMOVED" },
    });
  });

  it("leaves an invitation that linked to someone else since it was read, even when deleting an account", async () => {
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, verifiedPrimaryEmail: "bob@example.com", role: null, mcpAdmin: false }));
    const invitation = activeMembership("evt_example_conf", "bob@example.com", null);
    mocks.listActiveAccessMemberships.mockResolvedValue([invitation]);
    mocks.memberFindFirst.mockResolvedValue({
      id: invitation.memberId, role: "ADMIN", email: "bob@example.com", userId: "user_carol",
    });

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    expect(result.success && result.message).toMatch(/Left in place: the .* role addressed to bob@example\.com/);
    expect(mocks.memberUpdateMany).not.toHaveBeenCalled();
  });

  it("leaves invitations at an address two accounts have verified, and says so", async () => {
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : {
      ...BOB,
      verifiedPrimaryEmail: "shared@example.com",
      role: null,
      mcpAdmin: false,
    }));
    mocks.findUserIdsWithVerifiedEmail.mockResolvedValue(["user_bob", "user_twin"]);
    mocks.eventFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({
      id: where.id,
      name: `Event ${where.id}`,
      slug: where.id,
    }));
    const linked = activeMembership("evt_a", "shared@example.com", "user_bob");
    const invitation = activeMembership("evt_b", "shared@example.com", null);
    mocks.listActiveAccessMemberships.mockResolvedValue([linked, invitation]);

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    expect(result).toMatchObject({ success: true });
    expect(removedIds()).toEqual([linked.memberId]);
    expect(result.success && result.message).toMatch(
      /Left in place: the Event evt_b role addressed to shared@example\.com, which more than one account has verified; remove it/
    );
  });

  it("selects invitations by the verified email read just before the first write", async () => {
    // Bob's address changed while the guards ran: the first read saw the old
    // one, the read before selecting sees the new one.
    let reads = 0;
    mocks.getAccessAccount.mockImplementation(async (id: string) =>
      id === "user_admin"
        ? ADMIN_ACCOUNT
        : { ...BOB, verifiedPrimaryEmail: reads++ === 0 ? "bob@old.example.com" : "bob@new.example.com", role: null, mcpAdmin: false }
    );
    const oldInvitation = activeMembership("evt_a", "bob@old.example.com", null);
    const newInvitation = activeMembership("evt_b", "bob@new.example.com", null);
    mocks.listActiveAccessMemberships.mockResolvedValue([oldInvitation, newInvitation]);

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    expect(result).toMatchObject({ success: true });
    expect(removedIds()).toEqual([newInvitation.memberId]);
    expect(mocks.findUserIdsWithVerifiedEmail).toHaveBeenCalledWith("bob@new.example.com");
  });

  it("changes nothing when it can't confirm who has verified the person's email", async () => {
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : BOB_ADMIN_MCP));
    mocks.findUserIdsWithVerifiedEmail.mockRejectedValue(new Error("clerk 503"));

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    expect(result).toEqual({
      success: false,
      error: "Couldn't read their current access, so nothing was changed. Try again.",
    });
    expect(mocks.setUserSiteAdmin).not.toHaveBeenCalled();
    expect(mocks.setUserMcpAdmin).not.toHaveBeenCalled();
    expect(mocks.memberUpdateMany).not.toHaveBeenCalled();
  });

  it("says MCP access is off, not that nothing was there, when it had nothing else to remove", async () => {
    // A grant between the read and the clear would be cleared too, so the
    // message reports the state now rather than assuming it was already off.
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, role: null, mcpAdmin: false }));
    mocks.listActiveAccessMemberships.mockResolvedValue([]);

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    expect(result).toEqual({
      success: true,
      message: "MCP access is off for Bob, and no other access was left to remove.",
    });
    expect(result.success && result.message).not.toMatch(/no access left to remove/);
    expect(auditActions()).toEqual(["MCP_ADMIN_DISABLED"]);
  });

  it("keeps 'no access left to remove' for an invitation-only row, where nothing is cleared", async () => {
    mocks.listActiveAccessMemberships.mockResolvedValue([]);

    const result = await deletePerson({ emails: ["bob@example.com"], confirmed: true });

    expect(result).toEqual({ success: true, message: "bob@example.com had no access left to remove." });
    expect(mocks.setUserMcpAdmin).not.toHaveBeenCalled();
  });

  it("reports MCP access as off beside what it removed when the clear wrote but MCP read as off", async () => {
    mocks.getAccessAccount.mockImplementation(async (id: string) =>
      id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, role: "admin", mcpAdmin: false }
    );
    mocks.listActiveAccessMemberships.mockResolvedValue([]);

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    expect(result).toEqual({
      success: true,
      message:
        "Deleted Bob from Users & roles (removed site admin). MCP access is off. Their sign-in account was not deleted.",
    });
  });

  it("reports MCP access as off when a later step stops, since the clear already wrote", async () => {
    mocks.getAccessAccount.mockImplementation(async (id: string) =>
      id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, role: "admin", mcpAdmin: false }
    );
    mocks.memberUpdateMany.mockRejectedValue(new Error("db down"));
    mocks.listActiveAccessMemberships.mockResolvedValue([BOB_ROLE]);

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    const error = result.success === false ? result.error : "";
    expect(error).toMatch(/Already removed: site admin\. MCP access is off\./);
    expect(auditActions()).toEqual(["SITE_ADMIN_REVOKED", "MCP_ADMIN_DISABLED"]);
  });

  it("treats a role another admin removed mid-delete as gone and carries on with the rest", async () => {
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, role: null, mcpAdmin: false }));
    mocks.eventFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({
      id: where.id,
      name: `Event ${where.id}`,
      slug: where.id,
    }));
    const a = activeMembership("evt_a", "bob@example.com", "user_bob");
    const b = activeMembership("evt_b", "bob@example.com", "user_bob");
    const c = activeMembership("evt_c", "bob@example.com", "user_bob");
    mocks.listActiveAccessMemberships.mockResolvedValue([a, b, c]);
    // B was removed by someone else between the read and this write.
    mocks.memberFindFirst.mockImplementation(async ({ where }: { where: { id?: string } }) =>
      where.id === b.memberId ? null : { id: where.id, role: "ADMIN", email: "bob@example.com", userId: "user_bob" }
    );

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    // The list read still shows B active, so it is reported as added back and
    // the deletion is incomplete.
    expect(result.success).toBe(false);
    expect(!result.success && result.error).toMatch(/^Removed 2 event roles for Bob, but the deletion is incomplete\./);
    expect(removedIds()).toEqual([a.memberId, c.memberId]);
    // Only real removals are audited.
    expect(auditActions()).toEqual(["MCP_ADMIN_DISABLED", "EVENT_MEMBER_REMOVED", "EVENT_MEMBER_REMOVED"]);
  });

  it("carries on when an event was deleted since the read, and ends each message sentence", async () => {
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, role: "admin", mcpAdmin: false }));
    const gone = activeMembership("evt_gone", "bob@example.com", "user_bob");
    const kept = activeMembership("evt_example_conf", "bob@example.com", "user_bob");
    mocks.listActiveAccessMemberships.mockResolvedValue([gone, kept]);
    mocks.eventFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === "evt_gone" ? null : EVENT
    );

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    // The list read still shows the deleted event's role, reported as added back.
    expect(result.success).toBe(false);
    expect(!result.success && result.error).toMatch(/the deletion is incomplete/);
    expect(removedIds()).toEqual([kept.memberId]);

    // A failure message keeps its sentence breaks even when the error has none.
    clerkWrites.siteAdminOff.clear();
    clerkWrites.mcpOff.clear();
    mocks.setUserSiteAdmin.mockResolvedValue({ ok: false, error: "Clerk is not configured", reason: "not-configured" });
    const failed = await deletePerson({ userId: "user_bob", confirmed: true });
    expect(failed.success === false && failed.error).toMatch(/Clerk is not configured\. Nothing was changed\. Try again\./);
  });

  it("counts and audits a removal that committed even when its activity write fails", async () => {
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, role: null, mcpAdmin: false }));
    mocks.eventFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({
      id: where.id,
      name: `Event ${where.id}`,
      slug: where.id,
    }));
    const first = activeMembership("evt_a", "bob@example.com", "user_bob");
    const second = activeMembership("evt_b", "bob@example.com", "user_bob");
    mocks.listActiveAccessMemberships.mockResolvedValue([first, second]);
    mocks.memberUpdateMany.mockResolvedValue({ count: 1 });
    // The first role's activity write fails after its soft-remove committed.
    // removeEventTeamMember still reports the committed removal, so nothing
    // has to infer it from the row's status (which can't tell who removed it).
    mocks.recordActivity.mockRejectedValueOnce(new Error("activity store down"));

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    expect(result).toMatchObject({ success: true });
    expect(result.success && result.message).toMatch(/2 event roles/);
    expect(mocks.memberFindUnique).not.toHaveBeenCalled();
    expect(mocks.memberUpdateMany).toHaveBeenCalledTimes(2);
    expect(auditActions()).toEqual(["MCP_ADMIN_DISABLED", "EVENT_MEMBER_REMOVED", "EVENT_MEMBER_REMOVED"]);
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/organizer/events/evt_a/projects/team");
  });

  it("stops without counting or auditing a removal it can't confirm, even if the row now reads as removed", async () => {
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, role: null, mcpAdmin: false }));
    mocks.eventFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({
      id: where.id,
      name: `Event ${where.id}`,
      slug: where.id,
    }));
    const first = activeMembership("evt_a", "bob@example.com", "user_bob");
    const second = activeMembership("evt_b", "bob@example.com", "user_bob");
    mocks.listActiveAccessMemberships.mockResolvedValue([first, second]);
    // The write throws; another admin's removal makes the row read REMOVED.
    // The id lookup this path uses (findFirst) answers ACTIVE before the
    // write and REMOVED on any later read of that row (r4690880192).
    mocks.memberUpdateMany.mockRejectedValueOnce(new Error("connection reset"));
    const lookUpRow = mocks.memberFindFirst.getMockImplementation()!;
    let firstRowReads = 0;
    mocks.memberFindFirst.mockImplementation(async (args: { where: { id?: string; status?: string } }) => {
      if (args.where.id !== first.memberId) return lookUpRow(args);
      firstRowReads += 1;
      if (firstRowReads === 1) {
        return { id: first.memberId, role: "ADMIN", email: first.email, userId: first.userId, status: "ACTIVE" };
      }
      return args.where.status === "ACTIVE"
        ? null
        : { id: first.memberId, role: "ADMIN", email: first.email, userId: first.userId, status: "REMOVED" };
    });

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    expect(result.success).toBe(false);
    expect(!result.success && result.error).toMatch(/Whether that role was removed is unknown/);
    expect(!result.success && result.error).not.toMatch(/connection reset/);
    expect(auditActions()).toEqual(["MCP_ADMIN_DISABLED"]);
    expect(mocks.memberUpdateMany).toHaveBeenCalledTimes(1);
    expect(firstRowReads).toBeGreaterThanOrEqual(1);
  });

  it("leaves an invitation role in place when it was linked to an account after the read", async () => {
    mocks.eventFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({
      id: where.id,
      name: `Event ${where.id}`,
      slug: where.id,
    }));
    const invite = activeMembership("evt_a", "jennifer@example.org", null);
    mocks.listActiveAccessMemberships.mockResolvedValue([invite]);
    // The invitee signed in between the read and the removal.
    mocks.memberFindFirst.mockImplementation(async ({ where }: { where: { id?: string } }) => ({
      id: where.id,
      role: "ADMIN",
      email: "jennifer@example.org",
      userId: "user_jennifer",
    }));

    const result = await deletePerson({
      userId: null,
      emails: ["jennifer@example.org"],
      confirmed: true,
    });

    expect(result).toMatchObject({ success: true });
    expect(removedIds()).toEqual([]);
    expect(auditActions()).toEqual([]);
    expect(result.success && result.message).toMatch(
      /Left in place: the Event evt_a role addressed to jennifer@example\.org, which is linked to another account/
    );
  });

  it("reports an invitation linked between the removal's read and its write as left in place", async () => {
    mocks.eventFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({
      id: where.id,
      name: `Event ${where.id}`,
      slug: where.id,
    }));
    const invite = activeMembership("evt_a", "jennifer@example.org", null);
    mocks.listActiveAccessMemberships.mockResolvedValue([invite]);
    // The helper's read sees the invitation unlinked; the invitee signs in
    // before its guarded write, which then changes nothing, and the re-read
    // finds it linked to them.
    mocks.memberFindFirst
      .mockResolvedValueOnce({ id: invite.memberId, role: "ADMIN", email: "jennifer@example.org", userId: null })
      // The status read right after the missed write: still active.
      .mockResolvedValueOnce({ status: "ACTIVE", userId: "user_jennifer" })
      .mockResolvedValueOnce({ id: invite.memberId, role: "ADMIN", email: "jennifer@example.org", userId: "user_jennifer" });
    mocks.memberUpdateMany.mockResolvedValue({ count: 0 });

    const result = await deletePerson({
      userId: null,
      emails: ["jennifer@example.org"],
      confirmed: true,
    });

    expect(result).toMatchObject({ success: true });
    expect(mocks.memberUpdateMany).toHaveBeenCalledWith({
      where: { id: invite.memberId, status: "ACTIVE", role: "ADMIN", updatedAt: undefined, userId: null },
      data: { status: "REMOVED" },
    });
    expect(mocks.memberUpdateMany).toHaveBeenCalledTimes(1);
    expect(auditActions()).toEqual([]);
    expect(result.success && result.message).toMatch(/Left in place: the Event evt_a role addressed to jennifer@example\.org/);
  });

  it("stops when a guarded write changes nothing yet the row is still active under the expected owner", async () => {
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, role: null, mcpAdmin: false }));
    mocks.listActiveAccessMemberships.mockResolvedValue([BOB_ROLE]);
    // Every read sees the row active under Bob, yet every guarded write
    // changes nothing (its role keeps changing under it).
    mocks.memberFindFirst.mockImplementation(async ({ where }: { where: { status?: string } }) =>
      where.status === "ACTIVE"
        ? { id: BOB_ROLE.memberId, role: "ADMIN", email: BOB_ROLE.email, userId: "user_bob" }
        : { status: "ACTIVE", userId: "user_bob" }
    );
    mocks.memberUpdateMany.mockResolvedValue({ count: 0 });

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    expect(result.success).toBe(false);
    expect(result.success === false && result.error).toMatch(/Couldn't confirm the removal/);
    // One guarded write, then the unconfirmed report: a retry could land on a
    // replacement grant that reused the row id.
    expect(mocks.memberUpdateMany).toHaveBeenCalledTimes(1);
    expect(auditActions()).toEqual(["MCP_ADMIN_DISABLED"]);
  });

  it("audits the role the removal actually removed when it changed between the read and the write", async () => {
    // ADMIN when read, REVIEWER by the time of the
    // write. The role is in the write's predicate, so the write misses. It is
    // not retried, because a miss can also be a replacement grant; the row is
    // reported unconfirmed and a fresh confirmation removes it.
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, role: null, mcpAdmin: false }));
    mocks.listActiveAccessMemberships.mockResolvedValue([BOB_ROLE]);
    mocks.memberFindFirst
      .mockResolvedValueOnce({ id: BOB_ROLE.memberId, role: "ADMIN", email: BOB_ROLE.email, userId: "user_bob" })
    mocks.memberUpdateMany.mockResolvedValueOnce({ count: 0 });

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    expect(result.success).toBe(false);
    expect(result.success === false && result.error).toMatch(/deletion is incomplete/);
    expect(mocks.memberUpdateMany.mock.calls.map(([arg]) => arg.where.role)).toEqual(["ADMIN"]);
    expect(auditActions()).not.toContain("EVENT_MEMBER_REMOVED");
  });

  it("leaves an invitation in place when its address changes hands during the account writes", async () => {
    // Bob owns bob@example.com when the targets are
    // read; by the time the site-admin and MCP writes finish, another account
    // has verified it too. The invitation is not removed, and says why.
    // Hold the MCP write open, and have the second ownership lookup record
    // whether that write had finished when it ran: the recheck must wait for
    // the write to finish, not just to start.
    const mcpWrite = Promise.withResolvers<void>();
    const setMcp = mocks.setUserMcpAdmin.getMockImplementation()!;
    let mcpWriteStarted = false;
    let mcpWriteDone = false;
    mocks.setUserMcpAdmin.mockImplementation(async (...args: [string, boolean]) => {
      mcpWriteStarted = true;
      await mcpWrite.promise;
      const written = await setMcp(...args);
      mcpWriteDone = true;
      return written;
    });
    let ownerReads = 0;
    // One observation per owner lookup after selection: [0] is the check
    // after the account writes, [1] Delete's final read (r4697201406).
    const sawWriteDone: boolean[] = [];
    mocks.findUserIdsWithVerifiedEmail.mockImplementation(async () => {
      if (ownerReads++ <= 1) return ["user_bob"];
      sawWriteDone.push(mcpWriteDone);
      return ["user_bob", "user_twin"];
    });
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, verifiedPrimaryEmail: "bob@example.com", role: null, mcpAdmin: false }));
    mocks.eventFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({
      id: where.id,
      name: `Event ${where.id}`,
      slug: where.id,
    }));
    const linked = activeMembership("evt_a", "bob@example.com", "user_bob");
    const invitation = activeMembership("evt_b", "bob@example.com", null);
    mocks.listActiveAccessMemberships.mockResolvedValue([linked, invitation]);

    const pending = deletePerson({ userId: "user_bob", confirmed: true });
    await vi.waitFor(() => expect(mcpWriteStarted).toBe(true));
    mcpWrite.resolve();
    const result = await pending;

    // Selection, the check after the account writes, and Delete's final read
    // for roles still Bob's.
    expect(ownerReads).toBe(4);
    expect(sawWriteDone).toEqual([true, true]);

    expect(result).toMatchObject({ success: true });
    expect(removedIds()).toEqual([linked.memberId]);
    // Plus the preview's lookup.
    expect(mocks.findUserIdsWithVerifiedEmail).toHaveBeenCalledTimes(4);
    expect(result.success && result.message).toMatch(
      /Left in place: the Event evt_b role addressed to bob@example\.com, which more than one account has verified/
    );
  });

  it("checks each later invitation's address again after an earlier removal, and leaves one that changed hands (r4690444991)", async () => {
    // Bob owns bob@example.com through the account writes and the first
    // invitation's removal; while that removal runs, another account verifies
    // the address. The second invitation is checked again on its own, left in
    // place, and reported.
    let firstRemovalDone = false;
    // One observation per owner lookup from the third on: [0] is the second
    // invitation's own check, [1] Delete's final read (r4697201406).
    const sawRemoval: boolean[] = [];
    let ownerReads = 0;
    mocks.findUserIdsWithVerifiedEmail.mockImplementation(async () => {
      ownerReads += 1;
      if (ownerReads <= 4) return ["user_bob"];
      sawRemoval.push(firstRemovalDone);
      return ["user_bob", "user_twin"];
    });
    const update = mocks.memberUpdateMany.getMockImplementation();
    mocks.memberUpdateMany.mockImplementation(async (...args: unknown[]) => {
      const written = update ? await update(...(args as [never])) : { count: 1 };
      firstRemovalDone = true;
      return written;
    });
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, verifiedPrimaryEmail: "bob@example.com", role: null, mcpAdmin: false }));
    mocks.eventFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({
      id: where.id,
      name: `Event ${where.id}`,
      slug: where.id,
    }));
    const first = activeMembership("evt_a", "bob@example.com", null);
    const second = activeMembership("evt_b", "bob@example.com", null);
    mocks.listActiveAccessMemberships.mockResolvedValue([first, second]);

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    expect(result).toMatchObject({ success: true });
    expect(removedIds()).toEqual([first.memberId]);
    // Selection, the check after the account writes, then the second
    // invitation's own check, run after the first removal had finished, and
    // the final read for roles still Bob's.
    // Plus the preview's lookup, and the last-moment check before each removal.
    expect(ownerReads).toBe(6);
    expect(sawRemoval[0]).toBe(true);
    expect(sawRemoval).toHaveLength(2);
    expect(result.success && result.message).toMatch(
      /Left in place: the Event evt_b role addressed to bob@example\.com, which more than one account has verified/
    );
  });

  describe("three invitations at Bob's address (r4690880179)", () => {
    const seedThree = () => {
      mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, verifiedPrimaryEmail: "bob@example.com", role: null, mcpAdmin: false }));
      mocks.eventFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        name: `Event ${where.id}`,
        slug: where.id,
      }));
      const invitations = ["evt_a", "evt_b", "evt_c"].map((eventId) => activeMembership(eventId, "bob@example.com", null));
      mocks.listActiveAccessMemberships.mockResolvedValue(invitations);
      return invitations;
    };

    it("removes only the first when the address changes hands after it, never letting one check cover a later removal", async () => {
      const [first] = seedThree();
      let ownerReads = 0;
      mocks.findUserIdsWithVerifiedEmail.mockImplementation(async () =>
        ++ownerReads <= 4 ? ["user_bob"] : ["user_bob", "user_twin"]
      );

      const result = await deletePerson({ userId: "user_bob", confirmed: true });

      expect(result).toMatchObject({ success: true });
      expect(removedIds()).toEqual([first.memberId]);
      expect(result.success && result.message).toMatch(/Event evt_b role/);
      expect(result.success && result.message).toMatch(/Event evt_c role/);
      expect(result.success && result.message).toMatch(/more than one account has verified/);
    });

    it("removes all three when the address stays Bob's, checking again before each one after a removal", async () => {
      const invitations = seedThree();
      mocks.findUserIdsWithVerifiedEmail.mockResolvedValue(["user_bob"]);

      const result = await deletePerson({ userId: "user_bob", confirmed: true });

      expect(result).toMatchObject({ success: true });
      expect(removedIds()).toEqual(invitations.map((invitation) => invitation.memberId));
      // Selection, the check after the account writes, then one before each
      // of the second and third removals, and the final read.
      // Plus the preview's lookup, and one right before each unlinked removal.
      expect(mocks.findUserIdsWithVerifiedEmail).toHaveBeenCalledTimes(9);
    });
  });

  it("removes an invitation set aside for a shared address once Bob has linked it, requiring his link (r4690880186)", async () => {
    // shared@example.com has two verified owners, so selection sets Bob's
    // invitation aside; Bob signs in and links it while the MCP clear runs.
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : {
      ...BOB,
      verifiedPrimaryEmail: "shared@example.com",
      role: null,
      mcpAdmin: false,
    }));
    mocks.findUserIdsWithVerifiedEmail.mockResolvedValue(["user_bob", "user_twin"]);
    mocks.eventFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({
      id: where.id,
      name: `Event ${where.id}`,
      slug: where.id,
    }));
    const invitation = activeMembership("evt_b", "shared@example.com", null);
    mocks.listActiveAccessMemberships
      .mockResolvedValueOnce([invitation])
      .mockResolvedValueOnce([invitation])
      .mockResolvedValue([{ ...invitation, userId: "user_bob" }]);

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    expect(result).toMatchObject({ success: true });
    expect(removedIds()).toEqual([invitation.memberId]);
    const where = mocks.memberUpdateMany.mock.calls[0][0].where;
    expect(JSON.stringify(where)).toContain('"userId":"user_bob"');
    expect(JSON.stringify(where)).not.toContain('"userId":null');
    expect(result.success && result.message).not.toMatch(/Left in place/);
  });

  it("still leaves a set-aside invitation in place when it stays unlinked", async () => {
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : {
      ...BOB,
      verifiedPrimaryEmail: "shared@example.com",
      role: null,
      mcpAdmin: false,
    }));
    mocks.findUserIdsWithVerifiedEmail.mockResolvedValue(["user_bob", "user_twin"]);
    const invitation = activeMembership("evt_b", "shared@example.com", null);
    mocks.listActiveAccessMemberships.mockResolvedValue([invitation]);

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    expect(result).toMatchObject({ success: true });
    expect(mocks.memberUpdateMany).not.toHaveBeenCalled();
    expect(result.success && result.message).toMatch(/Left in place: .*shared@example\.com, which more than one account has verified/);
  });

  it("leaves every unlinked invitation in place when the recheck can't be read", async () => {
    let ownerReads = 0;
    mocks.findUserIdsWithVerifiedEmail.mockImplementation(async () => {
      if (ownerReads++ <= 1) return ["user_bob"];
      throw new Error("clerk 503");
    });
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, verifiedPrimaryEmail: "bob@example.com", role: null, mcpAdmin: false }));
    const linked = activeMembership("evt_a", "bob@example.com", "user_bob");
    const invitation = activeMembership("evt_b", "bob@example.com", null);
    mocks.listActiveAccessMemberships.mockResolvedValue([linked, invitation]);

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    // The owner lookup keeps failing, so Delete's final read fails too: it
    // reports what it removed and what it left, and doesn't claim it finished.
    expect(result.success).toBe(false);
    expect(removedIds()).toEqual([linked.memberId]);
    expect(result.success === false && result.error).toMatch(/the final check for roles still theirs failed/);
    expect(result.success === false && result.error).toMatch(/Already removed: [^.]+ role\./);
    expect(result.success === false && result.error).toMatch(/which Delete couldn't confirm still belongs to Bob/);
  });

  it("still removes an invitation the account linked during the writes, even when its address changed hands", async () => {
    // Bob signs in and links the invitation while the
    // account writes run, and by the recheck another account has verified
    // bob@example.com too. The row is Bob's now, so Delete removes it, and
    // only while it stays linked to Bob.
    let ownerReads = 0;
    mocks.findUserIdsWithVerifiedEmail.mockImplementation(async () =>
      ownerReads++ <= 1 ? ["user_bob"] : ["user_bob", "user_twin"]
    );
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, verifiedPrimaryEmail: "bob@example.com", role: null, mcpAdmin: false }));
    const invitation = activeMembership("evt_b", "bob@example.com", null);
    mocks.listActiveAccessMemberships
      .mockResolvedValueOnce([invitation])
      .mockResolvedValueOnce([invitation])
      .mockResolvedValue([{ ...invitation, userId: "user_bob" }]);

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    expect(result).toMatchObject({ success: true });
    expect(mocks.memberUpdateMany).toHaveBeenCalledWith({
      where: { id: invitation.memberId, status: "ACTIVE", role: "ADMIN", userId: "user_bob" },
      data: { status: "REMOVED" },
    });
    expect(result.success && result.message).toMatch(/1 event role/);
    expect(result.success && result.message).not.toMatch(/Left in place/);
  });

  it("leaves the invitation in place when its address changed hands and its link can't be re-read", async () => {
    let ownerReads = 0;
    mocks.findUserIdsWithVerifiedEmail.mockImplementation(async () =>
      ownerReads++ <= 1 ? ["user_bob"] : ["user_bob", "user_twin"]
    );
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, verifiedPrimaryEmail: "bob@example.com", role: null, mcpAdmin: false }));
    const invitation = activeMembership("evt_b", "bob@example.com", null);
    mocks.listActiveAccessMemberships.mockResolvedValue([invitation]);
    // The first read (the targets) works; the link re-read fails.
    const readMemberships = mocks.listActiveAccessMembershipsFor.getMockImplementation()!;
    let membershipReads = 0;
    mocks.listActiveAccessMembershipsFor.mockImplementation(async (...args: Parameters<typeof readMemberships>) => {
      if (membershipReads++ <= 1) return readMemberships(...args);
      throw new Error("db timeout");
    });

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    // The final read for roles still Bob's fails the same way, so Delete
    // doesn't report itself finished.
    expect(result.success).toBe(false);
    expect(membershipReads).toBe(4);
    expect(result.success === false && result.error).toMatch(/the final check for roles still theirs failed/);
    expect(removedIds()).toEqual([]);
    expect(result.success === false && result.error).toMatch(
      /Left in place: the Event evt_b role addressed to bob@example\.com, which more than one account has verified/
    );
  });

  it("lists the roles it set aside when a later removal fails", async () => {
    // The recheck sets Bob's invitation aside,
    // then the removal of his linked role fails. The failure says which role
    // failed and that the invitation is still there.
    let ownerReads = 0;
    mocks.findUserIdsWithVerifiedEmail.mockImplementation(async () => {
      if (ownerReads++ <= 1) return ["user_bob"];
      throw new Error("clerk 503");
    });
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, verifiedPrimaryEmail: "bob@example.com", role: null, mcpAdmin: false }));
    mocks.eventFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({
      id: where.id,
      name: `Event ${where.id}`,
      slug: where.id,
    }));
    const linked = activeMembership("evt_a", "bob@example.com", "user_bob");
    const invitation = activeMembership("evt_b", "bob@example.com", null);
    mocks.listActiveAccessMemberships.mockResolvedValue([linked, invitation]);
    mocks.memberUpdateMany.mockRejectedValueOnce(new Error("connection reset"));

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    expect(result.success).toBe(false);
    const error = !result.success ? result.error : "";
    expect(error).toMatch(/^Couldn't remove the Event evt_a role for Bob:/);
    expect(error).toMatch(
      /Left in place: the Event evt_b role addressed to bob@example\.com, which Delete couldn't confirm still belongs to Bob/
    );
    expect(error).not.toMatch(/Already removed/);
    expect(error).not.toMatch(/connection reset/);
    expect(removedIds()).toEqual([linked.memberId]);
  });

  it("says it couldn't confirm the owner, not that the address is shared, when the lookup returns someone else", async () => {
    // the account read says bob@example.com, the
    // owner lookup returns only Carol.
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, verifiedPrimaryEmail: "bob@example.com", role: null, mcpAdmin: false }));
    mocks.findUserIdsWithVerifiedEmail.mockResolvedValue(["user_carol"]);
    mocks.eventFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({
      id: where.id,
      name: `Event ${where.id}`,
      slug: where.id,
    }));
    const invitation = activeMembership("evt_b", "bob@example.com", null);
    mocks.listActiveAccessMemberships.mockResolvedValue([invitation]);

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    expect(result).toMatchObject({ success: true });
    expect(removedIds()).toEqual([]);
    expect(result.success && result.message).toMatch(
      /Left in place: the Event evt_b role addressed to bob@example\.com, which Delete couldn't confirm still belongs to Bob/
    );
    expect(result.success && result.message).not.toMatch(/more than one account/);
  });

  it("lists each role it left in place beside its own address", async () => {
    // an invitation-only row shown with two
    // addresses, each with a role since linked to another account.
    mocks.eventFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({
      id: where.id,
      name: `Event ${where.id}`,
      slug: where.id,
    }));
    const atFirst = activeMembership("evt_a", "jo@example.org", "user_other");
    const atSecond = activeMembership("evt_b", "jo@work.example.org", "user_other");
    mocks.listActiveAccessMemberships.mockResolvedValue([atFirst, atSecond]);

    const result = await deletePerson({
      userId: null,
      emails: ["jo@example.org", "jo@work.example.org"],
      confirmed: true,
    });

    expect(result).toMatchObject({ success: true });
    expect(result.success && result.message).toMatch(
      /Left in place: the Event evt_a role addressed to jo@example\.org, which is linked to another account; the Event evt_b role addressed to jo@work\.example\.org, which is linked to another account;/
    );
  });

  it("validates the request with Zod before reading anything", async () => {
    // Unconfirmed (or no request) is refused as
    // unconfirmed; a malformed person is refused as no person.
    const refusals = await Promise.all([
      deletePerson(undefined as never),
      deletePerson({ userId: "user_bob", confirmed: "yes" as never }),
      deletePerson({ userId: "bad id!", confirmed: true }),
      deletePerson({ userId: null, emails: ["   "], confirmed: true }),
      deletePerson({ userId: null, emails: "jo@example.org" as never, confirmed: true }),
      deletePerson({ userId: null, emails: [`${"a".repeat(320)}@example.org`], confirmed: true }),
    ]);
    expect(refusals).toEqual([
      { success: false, error: "Confirm this change first." },
      { success: false, error: "Confirm this change first." },
      { success: false, error: "Choose a person first." },
      { success: false, error: "Choose a person first." },
      { success: false, error: "Choose a person first." },
      { success: false, error: "Choose a person first." },
    ]);
    expect(mocks.getAccessAccount).not.toHaveBeenCalled();
    expect(mocks.listActiveAccessMemberships).not.toHaveBeenCalled();
    expect(mocks.memberUpdateMany).not.toHaveBeenCalled();
  });

  it("accepts an invitation row whose many case variants collapse to one address", async () => {
    const invite = activeMembership("evt_a", "jo@example.org", null);
    mocks.listActiveAccessMemberships.mockResolvedValue([invite]);
    const variants = Array.from({ length: 60 }, (_, i) =>
      [..."jo@example.org"].map((c, j) => ((i >> j) & 1 ? c.toUpperCase() : c)).join("")
    );

    const result = await deletePerson({ userId: null, emails: variants, confirmed: true });

    expect(result).toMatchObject({ success: true });
    expect(removedIds()).toEqual([invite.memberId]);
    // Still bounded: more than 50 distinct addresses is refused.
    const many = Array.from({ length: 51 }, (_, i) => `person${i}@example.org`);
    const refused = await deletePerson({ userId: null, emails: many, confirmed: true });
    expect(refused.success).toBe(false);
  });

  it("doesn't audit or report a site-admin revocation another admin already made", async () => {
    // Another admin revoked it first; like Clerk, later reads show Bob without site admin.
    let revokedElsewhere = false;
    mocks.getAccessAccount.mockImplementation(async (id: string) =>
      id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, role: revokedElsewhere ? null : "admin", mcpAdmin: false }
    );
    mocks.setUserSiteAdmin.mockImplementation(async () => {
      revokedElsewhere = true;
      return {
      ok: true,
      account: { ...BOB, role: null, mcpAdmin: false },
      previousRole: null,
    };
    });

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    expect(result).toMatchObject({ success: true });
    expect(result.success && result.message).not.toMatch(/site admin/);
    expect(auditActions()).toEqual(["MCP_ADMIN_DISABLED"]);
  });

  it("doesn't list site admin as removed when a grant lands after revoking it", async () => {
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, role: "admin", mcpAdmin: true }));
    mocks.setUserMcpAdmin.mockResolvedValue({
      ok: true,
      account: { ...BOB, role: "admin", mcpAdmin: false },
      previousRole: null,
      previousMcpAdmin: true,
    });

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    expect(result.success).toBe(false);
    expect(result.success === false && result.error).toMatch(/Couldn't remove site admin/);
    expect(result.success === false && result.error).toMatch(/Already removed: MCP access\./);
  });

  it("says site admin was removed then restored, never 'Nothing was changed', when MCP was already off", async () => {
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, role: "admin", mcpAdmin: false }));
    mocks.setUserMcpAdmin.mockResolvedValue({
      ok: true,
      account: { ...BOB, role: "admin", mcpAdmin: false },
      previousRole: "admin",
      previousMcpAdmin: false,
    });

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    expect(result.success).toBe(false);
    const error = result.success === false ? result.error : "";
    expect(error).toMatch(/Site admin was removed, then another admin restored it\./);
    expect(error).not.toMatch(/Nothing was changed/);
    expect(auditActions()).toEqual(["SITE_ADMIN_REVOKED", "MCP_ADMIN_DISABLED"]);
  });

  it("ignores emails sent with an account, so a long or odd list can't block it", async () => {
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, role: null, mcpAdmin: false }));
    mocks.listActiveAccessMemberships.mockResolvedValue([BOB_ROLE]);

    const result = await deletePerson({
      userId: "user_bob",
      emails: Array.from({ length: 250 }, () => ""),
      confirmed: true,
    });

    expect(result).toMatchObject({ success: true });
    expect(mocks.memberUpdateMany).toHaveBeenCalledTimes(1);
  });

  it("deletes an invitation-only row stored without an @, as the page groups it", async () => {
    mocks.listActiveAccessMemberships.mockResolvedValue([
      activeMembership("evt_example_conf", "jennifer.allthingsai.org", null),
    ]);

    const result = await deletePerson({
      userId: null,
      emails: ["jennifer.allthingsai.org"],
      confirmed: true,
    });

    expect(result).toMatchObject({ success: true });
    expect(mocks.memberUpdateMany).toHaveBeenCalledTimes(1);
  });

  it("changes nothing when it can't read the person's current event roles", async () => {
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : BOB_ADMIN_MCP));
    mocks.listActiveAccessMemberships.mockRejectedValue(new Error("db down"));

    const result = await deletePerson({
      userId: "user_bob",
      confirmed: true,
    });

    expect(result).toEqual({
      success: false,
      error: "Couldn't read their current access, so nothing was changed. Try again.",
    });
    expect(mocks.setUserSiteAdmin).not.toHaveBeenCalled();
    expect(mocks.setUserMcpAdmin).not.toHaveBeenCalled();
    expect(mocks.memberUpdateMany).not.toHaveBeenCalled();
    expect(mocks.auditCreate).not.toHaveBeenCalled();
  });

  it("stops instead of reporting success when a site-admin grant lands mid-deletion", async () => {
    // The pre-read shows no site admin, so there is nothing to revoke; the
    // MCP write then returns metadata in which another admin has granted it.
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, role: null, mcpAdmin: true }));
    mocks.setUserMcpAdmin.mockResolvedValue({
      ok: true,
      account: { ...BOB, role: "admin", mcpAdmin: false },
      previousRole: null,
      previousMcpAdmin: true,
    });

    const result = await deletePerson({
      userId: "user_bob",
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
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : BOB_ADMIN_MCP));
    mocks.setUserMcpAdmin.mockResolvedValue({ ok: false, error: "The account service didn't accept the change.", reason: "write-failed" });

    const result = await deletePerson({
      userId: "user_bob",
      confirmed: true,
    });

    expect(result.success).toBe(false);
    expect(result.success === false && result.error).toMatch(
      /Couldn't remove MCP access for .*: The account service didn't accept the change\. Whether MCP access was removed is unknown; check their access\. Already removed: site admin\. Try again\./
    );
    expect(mocks.memberUpdateMany).not.toHaveBeenCalled();
    expect(auditActions()).toEqual(["SITE_ADMIN_REVOKED"]);
    expect(mocks.invalidateSiteAccessCache).toHaveBeenCalled();
  });

  it("reports an MCP clear whose response was lost as unknown, never 'Nothing was changed', and drops cached access", async () => {
    // Site admin already off, so the MCP clear is the first write.
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, role: null, mcpAdmin: false }));
    mocks.setUserMcpAdmin.mockResolvedValue({ ok: false, error: "The account service didn't accept the change.", reason: "write-failed" });

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    expect(result.success).toBe(false);
    const error = result.success === false ? result.error : "";
    expect(error).toMatch(/Whether MCP access was removed is unknown; check their access\./);
    expect(error).not.toMatch(/Nothing was changed/);
    expect(mocks.invalidateSiteAccessCache).toHaveBeenCalled();
    expect(mocks.memberUpdateMany).not.toHaveBeenCalled();
  });

  it("still says 'Nothing was changed' when the MCP step stops before any call", async () => {
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, role: null, mcpAdmin: false }));
    mocks.setUserMcpAdmin.mockResolvedValue({ ok: false, error: "Clerk is not configured.", reason: "not-configured" });

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    expect(result.success === false && result.error).toMatch(/Clerk is not configured\. Nothing was changed\. Try again\./);
    expect(mocks.invalidateSiteAccessCache).not.toHaveBeenCalled();
  });

  it("reports a site-admin revocation with an unknown outcome as unknown in Delete", async () => {
    mocks.getAccessAccount.mockImplementation(async (id: string) => {
      if (id === "user_admin") return ADMIN_ACCOUNT;
      if (mocks.setUserSiteAdmin.mock.calls.length > 0) throw new Error("clerk 503");
      return BOB_ADMIN_MCP;
    });
    mocks.setUserSiteAdmin.mockResolvedValue({ ok: false, error: "The account service didn't accept the change.", reason: "write-failed" });

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    const error = result.success === false ? result.error : "";
    expect(error).toMatch(/Whether site admin was removed is unknown; check their access\./);
    expect(error).not.toMatch(/Nothing was changed|clerk 503/);
    expect(mocks.setUserMcpAdmin).not.toHaveBeenCalled();
    expect(mocks.invalidateSiteAccessCache).toHaveBeenCalled();
    // Audited as unconfirmed, with who attempted it and from where, never as a revocation.
    expect(mocks.auditCreate).toHaveBeenCalledTimes(1);
    expect(mocks.auditCreate.mock.calls[0][0].data).toEqual({
      actorType: "HUMAN",
      actorId: "user_admin",
      action: "SITE_ADMIN_REVOKE_UNCONFIRMED",
      entityType: "clerk_user",
      entityId: "user_bob",
      diff: { outcome: "unknown", source: "delete-person" },
    });
  });

  it("runs the site-admin gate before reading or changing anything", async () => {
    // Like every other Users & roles action since the listed gate, a refused gate is
    // Forbidden, not a thrown redirect, and nothing is read or changed.
    mocks.requireSiteAdmin.mockRejectedValue(new Error("NEXT_REDIRECT"));

    await expect(deletePerson({ userId: "user_bob", confirmed: true })).resolves.toEqual({
      success: false,
      error: "Forbidden",
    });
    // The preview and Delete each take the gate.
    expect(mocks.requireSiteAdmin).toHaveBeenCalledTimes(2);
    expect(sideEffectCalls()).toEqual([]);
    expect(mocks.requireAdminApi).not.toHaveBeenCalled();
  });

  it("refuses to delete when it can't tell who the acting admin is", async () => {
    mocks.getCurrentUser.mockResolvedValue(null);

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    expect(result.success === false && result.error).toMatch(/Couldn't confirm who you are/);
    expect(mocks.getAccessAccount).not.toHaveBeenCalled();
    expect(mocks.setUserMcpAdmin).not.toHaveBeenCalled();
    expect(mocks.memberUpdateMany).not.toHaveBeenCalled();
  });

  it("reads only this person's candidate rows, by user id and verified email", async () => {
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : { ...BOB, verifiedPrimaryEmail: "Bob@Example.com", role: null, mcpAdmin: false }));

    await deletePerson({ userId: "user_bob", confirmed: true });

    expect(mocks.listActiveAccessMembershipsFor).toHaveBeenCalledWith({
      userId: "user_bob",
      emails: ["bob@example.com"],
    });
  });


  it("reports an invitation-only role another admin added back, instead of success", async () => {
    const a = activeMembership("evt_a", "pat@example.com", null);
    const b = activeMembership("evt_b", "pat@example.com", null);
    mocks.listActiveAccessMemberships.mockResolvedValue([a, b]);
    // The default read hides removed rows. Here another admin re-adds A
    // (same row id, ACTIVE again) after this Delete removed it.
    const base = mocks.listActiveAccessMembershipsFor.getMockImplementation()!;
    mocks.listActiveAccessMembershipsFor.mockImplementation(async (args: { userId: string | null; emails: string[] }) => {
      const rows = (await base(args)) as Array<{ memberId: string }>;
      const removedA = mocks.memberUpdateMany.mock.calls.some(([arg]) => arg.where.id === a.memberId);
      return removedA && !rows.some((row) => row.memberId === a.memberId) ? [...rows, a] : rows;
    });

    const result = await deletePerson({ userId: null, emails: ["pat@example.com"], confirmed: true });

    expect(removedIds()).toEqual([a.memberId, b.memberId]);
    expect(result.success).toBe(false);
    expect(result.success === false && result.error).toMatch(/the deletion is incomplete/);
    expect(result.success === false && result.error).toMatch(
      /Left in place: the Event evt_a role, which another admin added back during this deletion/
    );
  });

  it("stops when a previewed invitation changes role before the final read links it", async () => {
    // shared@example.com has two verified owners, so the invitation is kept
    // and shown as left in place, with role ADMIN. Another admin changes it
    // to OWNER and Bob links it before Delete's final read.
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id === "user_admin" ? ADMIN_ACCOUNT : {
      ...BOB,
      verifiedPrimaryEmail: "shared@example.com",
      role: null,
      mcpAdmin: false,
    }));
    mocks.findUserIdsWithVerifiedEmail.mockResolvedValue(["user_bob", "user_twin"]);
    mocks.eventFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({
      id: where.id,
      name: "Event " + where.id,
      slug: where.id,
    }));
    const linked = activeMembership("evt_a", "bob@example.com", "user_bob");
    const invitation = activeMembership("evt_b", "shared@example.com", null);
    mocks.listActiveAccessMemberships.mockImplementation(async () =>
      mocks.memberUpdateMany.mock.calls.length === 0
        ? [linked, invitation]
        : [{ ...invitation, userId: "user_bob", role: "OWNER" }]
    );
    mocks.memberFindFirst.mockImplementation(async ({ where }: { where: { id?: string } }) => {
      if (where.id === invitation.memberId) {
        return { id: invitation.memberId, role: "OWNER", email: invitation.email, userId: "user_bob" };
      }
      return { id: where.id, role: "ADMIN", email: linked.email, userId: "user_bob" };
    });

    const result = await deletePerson({ userId: "user_bob", confirmed: true });

    expect(result.success).toBe(false);
    expect(result.success === false && result.error).toMatch(/their access changed since you confirmed/);
    expect(removedIds()).toEqual([linked.memberId]);
  });


});

describe("concurrent mutual site-admin revocation (#345)", () => {
  /**
   * A stand-in for Clerk: one role per account, read and written through the
   * same mocks the real code uses. Each scan reads the roles, then waits until
   * both actions have scanned, so both last-admin guards count two admins.
   */
  function racingClerk() {
    const roles: Record<string, string | null> = { user_admin: "admin", user_bob: "admin" };
    const account = (id: string) => ({ ...ADMIN_ACCOUNT, id, email: `${id}@example.com`, role: roles[id] ?? null });
    mocks.getAccessAccount.mockImplementation(async (id: string) => (id in roles ? account(id) : null));
    mocks.setUserSiteAdmin.mockImplementation(async (id: string, enabled: boolean) => {
      const previousRole = roles[id] ?? null;
      if (enabled) roles[id] = "admin";
      else if (previousRole === "admin") roles[id] = null;
      return { ok: true, account: account(id), previousRole };
    });
    let scanned = 0;
    let releaseScans!: () => void;
    const bothScanned = new Promise<void>((resolve) => (releaseScans = resolve));
    mocks.scanSiteAccessAccounts.mockImplementation(async () => {
      const accounts = Object.keys(roles).map(account);
      scanned += 1;
      if (scanned === 2) releaseScans();
      await bothScanned;
      return { status: "complete", accounts, accountsScanned: 2, pagesRead: 1 };
    });
    // The first action runs as the admin, the second as Bob.
    mocks.getCurrentUser
      .mockResolvedValueOnce({ id: "user_admin", role: "admin" })
      .mockResolvedValueOnce({ id: "user_bob", role: "admin" });
    return { admins: () => Object.values(roles).filter((role) => role === "admin").length };
  }

  it("never leaves zero site admins when two admins revoke each other through Revoke", async () => {
    const clerk = racingClerk();

    const results = await Promise.all([
      actions.setSiteAdminAction({ userId: "user_bob", enabled: false, confirmed: true }),
      actions.setSiteAdminAction({ userId: "user_admin", enabled: false, confirmed: true }),
    ]);

    // Both guards passed (each counted two admins), but the lock let only
    // one revocation write; the other found its actor revoked and wrote nothing.
    expect(mocks.scanSiteAccessAccounts).toHaveBeenCalledTimes(2);
    expect(mocks.setUserSiteAdmin.mock.calls.filter(([, enabled]) => enabled === false)).toHaveLength(1);
    expect(mocks.setUserSiteAdmin.mock.calls.filter(([, enabled]) => enabled === true)).toHaveLength(0);
    expect(clerk.admins()).toBe(1);
    expect(results.filter((result) => result.success === false)).toHaveLength(1);
    expect(auditActions()).toEqual(["SITE_ADMIN_REVOKED"]);
  });

  it("never leaves zero site admins when two admins delete each other", async () => {
    const clerk = racingClerk();
    // Each Delete first takes its preview as its own actor, then runs as it.
    // Take both previews first, as each admin does before confirming, so the
    // two confirmed Deletes race as the admin and then as Bob.
    const previewBob = await actions.previewDeletePersonAction({ userId: "user_bob" });
    const previewAdmin = await actions.previewDeletePersonAction({ userId: "user_admin" });
    if (!previewBob.success || !previewAdmin.success) throw new Error("preview failed");
    mocks.getCurrentUser
      .mockReset()
      .mockResolvedValueOnce({ id: "user_admin", role: "admin" })
      .mockResolvedValueOnce({ id: "user_bob", role: "admin" });

    const results = await Promise.all([
      deletePerson({ userId: "user_bob", confirmed: true, previewVersion: previewBob.previewVersion }),
      deletePerson({ userId: "user_admin", confirmed: true, previewVersion: previewAdmin.previewVersion }),
    ]);

    expect(mocks.scanSiteAccessAccounts).toHaveBeenCalledTimes(2);
    expect(mocks.setUserSiteAdmin.mock.calls.filter(([, enabled]) => enabled === false)).toHaveLength(1);
    expect(clerk.admins()).toBe(1);
    const refused = results.filter((result) => result.success === false);
    expect(refused).toHaveLength(1);
    // The refused delete wrote nothing, and says so.
    expect(refused[0].success === false && refused[0].error).toMatch(/Nothing was changed\./);
    expect(auditActions()).not.toContain("SITE_ADMIN_RESTORED");
  });
});
