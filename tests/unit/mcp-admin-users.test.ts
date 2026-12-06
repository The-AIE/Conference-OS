/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type FakeUser = {
  id: string;
  createdAt: number;
  firstName: string | null;
  lastName: string | null;
  primaryEmailAddressId: string | null;
  emailAddresses: {
    id: string;
    emailAddress: string;
    verification: { status: string } | null;
  }[];
  publicMetadata: Record<string, unknown>;
};

type ListParams = {
  limit?: number;
  offset?: number;
  orderBy?: string;
  userId?: string[];
  emailAddress?: string[];
  query?: string;
  createdAtAfter?: number;
};

const clerk = vi.hoisted(() => ({
  users: [] as FakeUser[],
  /** Runs at the start of every list request (1-based), before Clerk answers. */
  beforeList: null as null | ((call: number) => void),
  listCalls: 0,
  getUserList: vi.fn(),
  getUser: vi.fn(),
  updateUserMetadata: vi.fn(),
  replaceUserMetadata: vi.fn(),
  updateUser: vi.fn(),
}));

vi.mock("@clerk/backend", () => ({
  createClerkClient: () => ({
    users: {
      getUserList: clerk.getUserList,
      getUser: clerk.getUser,
      updateUserMetadata: clerk.updateUserMetadata,
      replaceUserMetadata: clerk.replaceUserMetadata,
      updateUser: clerk.updateUser,
    },
  }),
}));

vi.mock("@/lib/auth", () => ({ isClerkConfigured: true }));

import {
  getAccessAccount,
  lookupAccessAccountsByEmails,
  scanSiteAccessAccounts,
  searchAccessAccounts,
  ACCOUNT_READ_FAILED,
  ACCOUNT_WRITE_FAILED,
  ACCOUNT_WRITE_RATE_LIMITED,
  setUserMcpAdmin,
  setUserSiteAdmin,
  toAccessAccount,
} from "../../src/lib/mcp-admin-users";
import { summarizeSiteAccessScan } from "../../src/lib/access-directory";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Clerk's updateUserMetadata semantics: deep merge, null deletes a key. */
function deepMerge(
  target: Record<string, unknown>,
  patch: Record<string, unknown>
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...target };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      delete next[key];
    } else if (isPlainObject(value) && isPlainObject(next[key])) {
      next[key] = deepMerge(next[key] as Record<string, unknown>, value);
    } else {
      next[key] = value;
    }
  }
  return next;
}

function fakeUser(index: number, overrides: Partial<FakeUser> = {}): FakeUser {
  return {
    id: `user_${String(index).padStart(5, "0")}`,
    createdAt: index,
    firstName: null,
    lastName: null,
    primaryEmailAddressId: `em_${index}`,
    emailAddresses: [
      {
        id: `em_${index}`,
        emailAddress: `person${index}@example.com`,
        verification: { status: "verified" },
      },
    ],
    publicMetadata: {},
    ...overrides,
  };
}

function findUser(userId: string): FakeUser {
  const user = clerk.users.find((candidate) => candidate.id === userId);
  if (!user) throw Object.assign(new Error("not found"), { status: 404 });
  return user;
}

beforeEach(() => {
  vi.clearAllMocks();
  clerk.users = [];
  clerk.beforeList = null;
  clerk.listCalls = 0;

  clerk.getUserList.mockImplementation(async (params: ListParams) => {
    clerk.listCalls += 1;
    clerk.beforeList?.(clerk.listCalls);
    const limit = params.limit ?? 10;
    if (limit > 500) throw new Error("limit must be less than 501");
    let users = [...clerk.users];
    // Clerk: "created after the given date (with millisecond precision)" — strict.
    if (params.createdAtAfter !== undefined) {
      users = users.filter((u) => u.createdAt > params.createdAtAfter!);
    }
    if (params.userId) users = users.filter((u) => params.userId!.includes(u.id));
    if (params.emailAddress) {
      users = users.filter((u) =>
        u.emailAddresses.some((e) => params.emailAddress!.includes(e.emailAddress.toLowerCase()))
      );
    }
    if (params.query) {
      const query = params.query.toLowerCase();
      users = users.filter((u) =>
        [u.firstName, u.lastName, ...u.emailAddresses.map((e) => e.emailAddress)].some((value) =>
          value?.toLowerCase().includes(query)
        )
      );
    }
    users.sort((a, b) => a.createdAt - b.createdAt);
    const offset = params.offset ?? 0;
    return { data: users.slice(offset, offset + limit), totalCount: users.length };
  });
  clerk.getUser.mockImplementation(async (userId: string) => findUser(userId));
  clerk.updateUserMetadata.mockImplementation(
    async (userId: string, params: { publicMetadata?: Record<string, unknown> }) => {
      const user = findUser(userId);
      user.publicMetadata = deepMerge(user.publicMetadata, params.publicMetadata ?? {});
      return user;
    }
  );
  clerk.replaceUserMetadata.mockImplementation(
    async (userId: string, params: { publicMetadata?: Record<string, unknown> }) => {
      const user = findUser(userId);
      user.publicMetadata = { ...(params.publicMetadata ?? {}) };
      return user;
    }
  );
  clerk.updateUser.mockImplementation(
    async (userId: string, params: { publicMetadata?: Record<string, unknown> }) => {
      const user = findUser(userId);
      if (params.publicMetadata) user.publicMetadata = { ...params.publicMetadata };
      return user;
    }
  );
});

describe("scanSiteAccessAccounts: complete scan, no silent cap", () => {
  it("reads every account page at Clerk's maximum page size and keeps admins and MCP users from any page", async () => {
    clerk.users = Array.from({ length: 1203 }, (_, index) => fakeUser(index));
    clerk.users[0].publicMetadata = { role: "admin" };
    clerk.users[5].publicMetadata = { role: "speaker" };
    clerk.users[700].publicMetadata = { mcpAdmin: true };
    clerk.users[1202].publicMetadata = { role: "admin", mcpAdmin: true };

    const scan = await scanSiteAccessAccounts();

    expect(scan.status).toBe("complete");
    expect(scan.accountsScanned).toBe(1203);
    expect(scan.pagesRead).toBe(3);
    expect(scan.accounts.map((a) => a.id).sort()).toEqual([
      "user_00000",
      "user_00700",
      "user_01202",
    ]);
    // Keyset paging: no offsets. Each later page starts 1 ms before the newest
    // account already read, so the boundary account is re-read and deduped.
    expect(clerk.getUserList.mock.calls.map(([params]) => params)).toEqual([
      { limit: 500, orderBy: "+created_at" },
      { limit: 500, orderBy: "+created_at", createdAtAfter: 498 },
      { limit: 500, orderBy: "+created_at", createdAtAfter: 997 },
    ]);
    for (const [params] of clerk.getUserList.mock.calls) {
      expect(params).not.toHaveProperty("offset");
    }
  });

  it("reports an incomplete scan at the page bound instead of a partial list marked complete", async () => {
    clerk.users = Array.from({ length: 12 }, (_, index) => fakeUser(index));
    clerk.users[11].publicMetadata = { role: "admin" };

    const scan = await scanSiteAccessAccounts({ pageSize: 2, maxPages: 3 });

    expect(scan.status).toBe("incomplete");
    expect(scan.incompleteReason).toBe("page-limit");
    // Pages of 2 with a re-read boundary: 2 + 1 + 1 unique accounts.
    expect(scan.accountsScanned).toBe(4);
    expect(scan.pagesRead).toBe(3);
    expect(clerk.getUserList).toHaveBeenCalledTimes(3);
    const summary = summarizeSiteAccessScan(scan);
    expect(summary.status).toBe("incomplete");
    expect(summary.status !== "complete" && summary.error).toMatch(/safety limit/);
  });

  it("stops at the default 50-page bound (25,000 accounts) and says so", async () => {
    clerk.users = Array.from({ length: 25001 }, (_, index) => fakeUser(index));

    const scan = await scanSiteAccessAccounts();

    expect(clerk.getUserList).toHaveBeenCalledTimes(50);
    expect(scan.status).toBe("incomplete");
    // 500 on the first page, then 499 new per page (one boundary re-read).
    expect(scan.accountsScanned).toBe(500 + 49 * 499);
  });

  it("(b) Codex's slow-Clerk reproduction: 24,000 accounts at 6.5 s per list call stop at the 4-minute budget as incomplete", async () => {
    clerk.users = Array.from({ length: 24000 }, (_, index) => fakeUser(index));
    let clock = Date.UTC(2026, 8, 12, 15, 0, 0);
    clerk.beforeList = (call) => {
      clock += 6_500;
      // An account already read becomes a site admin after page one.
      if (call === 2) clerk.users[10].publicMetadata = { role: "admin" };
    };

    const scan = await scanSiteAccessAccounts({ now: () => clock });

    // 49 pages would take 318.5 s. Before page 38, 240.5 s have passed.
    expect(clerk.getUserList).toHaveBeenCalledTimes(37);
    expect(scan.status).toBe("incomplete");
    expect(scan.incompleteReason).toBe("time-budget");
    expect(scan.pagesRead).toBe(37);
    expect(scan.accountsScanned).toBe(500 + 36 * 499);
    const summary = summarizeSiteAccessScan(scan);
    expect(summary.status !== "complete" && summary.error).toMatch(/^Account scan exceeded its time budget/);
  });
});

describe("scanSiteAccessAccounts under account churn: an existing admin is never silently missing", () => {
  const ADMIN = "user_00500";

  function seedWithAdminAt500(count = 1001) {
    clerk.users = Array.from({ length: count }, (_, index) => fakeUser(index));
    clerk.users[500].publicMetadata = { role: "admin" };
  }

  function removeUser(userId: string) {
    const before = clerk.users.length;
    clerk.users = clerk.users.filter((user) => user.id !== userId);
    expect(clerk.users.length).toBe(before - 1);
  }

  /** The contract: the admin is listed, or the scan says it is incomplete. */
  function expectAdminListedOrIncomplete(
    scan: Awaited<ReturnType<typeof scanSiteAccessAccounts>>,
    adminId: string
  ) {
    if (scan.status === "complete") {
      expect(scan.accounts.map((account) => account.id)).toContain(adminId);
    }
  }

  it("deleting an already-read account between pages does not shift the admin past the next page (the review's 1,001-account case)", async () => {
    seedWithAdminAt500();
    clerk.beforeList = (call) => {
      if (call === 2) removeUser("user_00010");
    };

    const scan = await scanSiteAccessAccounts();

    expectAdminListedOrIncomplete(scan, ADMIN);
    expect(scan.status).toBe("complete");
    expect(scan.accounts.map((account) => account.id)).toEqual([ADMIN]);
  });

  it("deleting the last account of the previous page (the cursor row) still reads the admin", async () => {
    seedWithAdminAt500();
    clerk.beforeList = (call) => {
      if (call === 2) removeUser("user_00499");
    };

    const scan = await scanSiteAccessAccounts();

    expectAdminListedOrIncomplete(scan, ADMIN);
    expect(scan.status).toBe("complete");
    expect(scan.accounts.map((account) => account.id)).toContain(ADMIN);
  });

  it("deleting an unread account reads every remaining admin and drops only the deleted one", async () => {
    seedWithAdminAt500();
    clerk.users[700].publicMetadata = { mcpAdmin: true };
    clerk.users[900].publicMetadata = { role: "admin" };
    clerk.beforeList = (call) => {
      if (call === 2) removeUser("user_00700");
    };

    const scan = await scanSiteAccessAccounts();

    expectAdminListedOrIncomplete(scan, ADMIN);
    expectAdminListedOrIncomplete(scan, "user_00900");
    expect(scan.status).toBe("complete");
    expect(scan.accounts.map((account) => account.id).sort()).toEqual([ADMIN, "user_00900"]);
  });

  it("an account added mid-scan does not hide the admin, and a new admin appears too", async () => {
    seedWithAdminAt500();
    clerk.beforeList = (call) => {
      if (call === 2) {
        clerk.users.push(fakeUser(5000, { publicMetadata: { role: "admin" } }));
      }
    };

    const scan = await scanSiteAccessAccounts();

    expectAdminListedOrIncomplete(scan, ADMIN);
    expect(scan.status).toBe("complete");
    expect(scan.accounts.map((account) => account.id).sort()).toEqual([ADMIN, "user_05000"]);
  });

  it("an add plus a delete in the same scan (total count unchanged) still reads the admin", async () => {
    seedWithAdminAt500();
    clerk.beforeList = (call) => {
      if (call === 2) {
        removeUser("user_00010");
        clerk.users.push(fakeUser(5000));
      }
    };

    const scan = await scanSiteAccessAccounts();

    expect(clerk.users).toHaveLength(1001);
    expectAdminListedOrIncomplete(scan, ADMIN);
    expect(scan.status).toBe("complete");
    expect(scan.accounts.map((account) => account.id)).toEqual([ADMIN]);
  });

  it("churn before every page request (one read account deleted, one account added) never hides the admin", async () => {
    seedWithAdminAt500();
    let next = 10_000;
    clerk.beforeList = (call) => {
      if (call < 2) return;
      removeUser(clerk.users[0].id);
      clerk.users.push(fakeUser(next++));
    };

    const scan = await scanSiteAccessAccounts({ pageSize: 50, maxPages: 100 });

    expect(clerk.getUserList.mock.calls.length).toBeGreaterThan(20);
    expectAdminListedOrIncomplete(scan, ADMIN);
    expect(scan.status).toBe("complete");
    expect(scan.accounts.map((account) => account.id)).toEqual([ADMIN]);
  });

  it("accounts created in the same millisecond across a page boundary are all read", async () => {
    seedWithAdminAt500();
    clerk.users[500].publicMetadata = {};
    for (let index = 495; index <= 505; index += 1) clerk.users[index].createdAt = 495;
    clerk.users[502].publicMetadata = { role: "admin" };

    const scan = await scanSiteAccessAccounts();

    expectAdminListedOrIncomplete(scan, "user_00502");
    expect(scan.status).toBe("complete");
    expect(scan.accountsScanned).toBe(1001);
    expect(scan.accounts.map((account) => account.id)).toEqual(["user_00502"]);
  });

  it("a Clerk that ignores the creation-time filter yields incomplete, never a silent subset", async () => {
    seedWithAdminAt500();
    clerk.getUserList.mockImplementation(async (params: ListParams) => ({
      data: [...clerk.users]
        .sort((a, b) => a.createdAt - b.createdAt)
        .slice(0, params.limit ?? 10),
      totalCount: clerk.users.length,
    }));

    const scan = await scanSiteAccessAccounts();

    expect(scan.status).toBe("incomplete");
    expect(scan.incompleteReason).toBe("unverifiable-page");
    const summary = summarizeSiteAccessScan(scan);
    expect(summary.status !== "complete" && summary.error).toMatch(
      /couldn't confirm it read every account \(the identity provider ignored the creation-time filter\)/
    );
  });
});

describe("metadata writes preserve every other publicMetadata key", () => {
  it("grants site admin by merging only `role`", async () => {
    clerk.users = [
      fakeUser(1, {
        publicMetadata: { role: "speaker", mcpAdmin: true, onboarding: { step: 3 } },
      }),
    ];

    const result = await setUserSiteAdmin("user_00001", true);

    expect(result).toMatchObject({ ok: true, previousRole: "speaker" });
    expect(clerk.users[0].publicMetadata).toEqual({
      role: "admin",
      mcpAdmin: true,
      onboarding: { step: 3 },
    });
    expect(clerk.updateUserMetadata).toHaveBeenCalledWith("user_00001", {
      publicMetadata: { role: "admin" },
    });
    expect(clerk.replaceUserMetadata).not.toHaveBeenCalled();
    expect(clerk.updateUser).not.toHaveBeenCalled();
  });

  it("revokes site admin by deleting only `role`", async () => {
    clerk.users = [
      fakeUser(1, { publicMetadata: { role: "admin", mcpAdmin: true, theme: "dark" } }),
    ];

    const result = await setUserSiteAdmin("user_00001", false);

    expect(result).toMatchObject({ ok: true, previousRole: "admin" });
    expect(clerk.users[0].publicMetadata).toEqual({ mcpAdmin: true, theme: "dark" });
  });

  it("sends nothing when the caller's writeBy passes while the account is read", async () => {
    // the deadline is checked after the read, right
    // before the write, so a read that stalls can't lead to a late write.
    clerk.users = [fakeUser(1, { publicMetadata: { role: "admin" } })];
    const writeBy = Date.now() + 1_000;
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      clerk.getUser.mockImplementationOnce(async (userId: string) => {
        vi.setSystemTime(writeBy + 1);
        return findUser(userId);
      });

      const result = await setUserSiteAdmin("user_00001", false, { writeBy });

      expect(result).toMatchObject({ ok: false, reason: "deadline" });
      expect(clerk.updateUserMetadata).not.toHaveBeenCalled();
      expect(clerk.users[0].publicMetadata).toEqual({ role: "admin" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("writes when writeBy hasn't passed", async () => {
    clerk.users = [fakeUser(1, { publicMetadata: { role: "admin" } })];

    const result = await setUserSiteAdmin("user_00001", false, { writeBy: Date.now() + 60_000 });

    expect(result).toMatchObject({ ok: true, previousRole: "admin" });
    expect(clerk.users[0].publicMetadata).toEqual({});
  });

  it("never clears a non-admin role when revoking", async () => {
    clerk.users = [fakeUser(1, { publicMetadata: { role: "checkin" } })];

    await setUserSiteAdmin("user_00001", false);

    expect(clerk.users[0].publicMetadata).toEqual({ role: "checkin" });
    expect(clerk.updateUserMetadata).not.toHaveBeenCalled();
  });

  it("toggles MCP access without touching role or other keys", async () => {
    clerk.users = [fakeUser(1, { publicMetadata: { role: "admin", theme: "dark" } })];

    await setUserMcpAdmin("user_00001", true);
    expect(clerk.users[0].publicMetadata).toEqual({
      role: "admin",
      theme: "dark",
      mcpAdmin: true,
    });

    const off = await setUserMcpAdmin("user_00001", false);
    expect(off).toMatchObject({ ok: true, account: { mcpAdmin: false, role: "admin" } });
    expect(clerk.users[0].publicMetadata).toEqual({ role: "admin", theme: "dark" });
    expect(clerk.replaceUserMetadata).not.toHaveBeenCalled();
  });

  it("hides Clerk's error text behind a fixed message for both setters", async () => {
    clerk.users = [fakeUser(1, { publicMetadata: { role: "admin", mcpAdmin: true } })];
    clerk.updateUserMetadata.mockRejectedValue(new Error("Clerk 500: internal trace id abc123"));

    const site = await setUserSiteAdmin("user_00001", false);
    const mcp = await setUserMcpAdmin("user_00001", false);

    expect(site).toEqual({ ok: false, error: ACCOUNT_WRITE_FAILED, reason: "write-failed" });
    expect(mcp).toEqual({ ok: false, error: ACCOUNT_WRITE_FAILED, reason: "write-failed" });
  });

  it("reports Clerk's 429 as a rejection that wasn't applied, for both setters", async () => {
    clerk.users = [fakeUser(1, { publicMetadata: { role: "admin", mcpAdmin: true } })];
    clerk.updateUserMetadata.mockRejectedValue(
      Object.assign(new Error("Too Many Requests"), { status: 429, retryAfter: 10 })
    );

    const site = await setUserSiteAdmin("user_00001", false);
    const mcp = await setUserMcpAdmin("user_00001", false);

    expect(site).toEqual({ ok: false, error: ACCOUNT_WRITE_RATE_LIMITED, reason: "rejected" });
    expect(mcp).toEqual({ ok: false, error: ACCOUNT_WRITE_RATE_LIMITED, reason: "rejected" });
    expect(clerk.users[0].publicMetadata).toEqual({ role: "admin", mcpAdmin: true });
  });

  it("keeps a 5xx or a lost response as a write that may have landed", async () => {
    clerk.users = [fakeUser(1, { publicMetadata: { role: "admin" } })];
    clerk.updateUserMetadata.mockRejectedValueOnce(Object.assign(new Error("Bad Gateway"), { status: 502 }));
    clerk.updateUserMetadata.mockRejectedValueOnce(new TypeError("fetch failed"));

    await expect(setUserSiteAdmin("user_00001", false)).resolves.toMatchObject({ reason: "write-failed" });
    await expect(setUserSiteAdmin("user_00001", false)).resolves.toMatchObject({ reason: "write-failed" });
  });

  it("reports a failed read before the write as nothing sent, for both setters", async () => {
    clerk.users = [fakeUser(1, { publicMetadata: { role: "admin", mcpAdmin: true } })];
    clerk.getUser.mockRejectedValue(new Error("Clerk 503"));

    const site = await setUserSiteAdmin("user_00001", false);
    const mcp = await setUserMcpAdmin("user_00001", false);

    // Distinct from a failed write, whose outcome callers must treat as unknown.
    expect(site).toEqual({ ok: false, error: ACCOUNT_READ_FAILED, reason: "read-failed" });
    expect(mcp).toEqual({ ok: false, error: ACCOUNT_READ_FAILED, reason: "read-failed" });
    expect(clerk.updateUserMetadata).not.toHaveBeenCalled();
    expect(clerk.users[0].publicMetadata).toEqual({ role: "admin", mcpAdmin: true });
  });

  it("reports whether MCP was on, and still writes the clear when the flag read as off", async () => {
    // Skipping the write
    // when the read showed "off" let a grant landing after that read survive
    // a reported turn-off.
    clerk.users = [
      fakeUser(1, { publicMetadata: { mcpAdmin: true } }),
      fakeUser(2, { publicMetadata: { role: "checkin" } }),
    ];

    await expect(setUserMcpAdmin("user_00001", false)).resolves.toMatchObject({
      ok: true,
      previousMcpAdmin: true,
      account: { mcpAdmin: false },
    });
    clerk.updateUserMetadata.mockClear();

    await expect(setUserMcpAdmin("user_00002", false)).resolves.toMatchObject({
      ok: true,
      previousMcpAdmin: false,
      account: { mcpAdmin: false, role: "checkin" },
    });
    expect(clerk.updateUserMetadata).toHaveBeenCalledWith("user_00002", {
      publicMetadata: { mcpAdmin: null },
    });
    expect(clerk.users[1].publicMetadata).toEqual({ role: "checkin" });
  });

  it("turns off a grant that lands after the read", async () => {
    clerk.users = [fakeUser(1)];
    // Another admin grants MCP access between this call's read and its write.
    clerk.getUser.mockImplementationOnce(async (userId: string) => {
      const user = clerk.users.find((u) => u.id === userId) as FakeUser;
      const snapshot = { ...user, publicMetadata: { ...user.publicMetadata } };
      user.publicMetadata = { ...user.publicMetadata, mcpAdmin: true };
      return snapshot;
    });

    await expect(setUserMcpAdmin("user_00001", false)).resolves.toMatchObject({
      ok: true,
      previousMcpAdmin: false,
      account: { mcpAdmin: false },
    });
    expect(clerk.users[0].publicMetadata).toEqual({});
  });

  it("doesn't report a turn-off whose write still shows MCP on", async () => {
    clerk.users = [fakeUser(1, { publicMetadata: { mcpAdmin: true } })];
    clerk.updateUserMetadata.mockImplementationOnce(async (userId: string) =>
      clerk.users.find((u) => u.id === userId) as FakeUser
    );

    await expect(setUserMcpAdmin("user_00001", false)).resolves.toEqual({
      ok: false,
      error: expect.any(String),
      reason: "write-failed",
    });
  });
});

describe("account lookups", () => {
  it("searches Clerk with the query and a small result limit", async () => {
    clerk.users = [
      fakeUser(1, { firstName: "Ada", lastName: "Lovelace" }),
      fakeUser(2, { firstName: "Grace" }),
    ];

    const accounts = await searchAccessAccounts("lovelace");

    expect(clerk.getUserList).toHaveBeenCalledWith({ query: "lovelace", limit: 20 });
    expect(accounts.map((a) => a.id)).toEqual(["user_00001"]);
  });

  it("looks up invited emails in batches of 100, normalized", async () => {
    clerk.users = [fakeUser(3)];
    const emails = Array.from({ length: 150 }, (_, index) => ` Person${index}@Example.com `);

    const accounts = await lookupAccessAccountsByEmails(emails);

    const batches = clerk.getUserList.mock.calls.map(
      ([params]) => (params as ListParams).emailAddress ?? []
    );
    expect(batches.map((batch) => batch.length)).toEqual([100, 50]);
    expect(batches[0][3]).toBe("person3@example.com");
    expect(accounts.map((a) => a.id)).toEqual(["user_00003"]);
  });

  it("returns null for an account Clerk doesn't have", async () => {
    await expect(getAccessAccount("user_missing")).resolves.toBeNull();
  });

  it("exposes a primary email for matching only when it is verified", () => {
    const verified = toAccessAccount(fakeUser(1));
    expect(verified.verifiedPrimaryEmail).toBe("person1@example.com");

    const unverified = fakeUser(2);
    unverified.emailAddresses[0].verification = { status: "unverified" };
    expect(toAccessAccount(unverified)).toMatchObject({
      email: "person2@example.com",
      verifiedPrimaryEmail: null,
    });
  });
});
