/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAuthorized: vi.fn(),
  eventFindMany: vi.fn(),
  memberFindMany: vi.fn(),
  apiKeyFindMany: vi.fn(),
  scanSiteAccessAccounts: vi.fn(),
  lookupAccessAccountsByIds: vi.fn(),
  lookupAccessAccountsByEmails: vi.fn(),
  searchAccessAccounts: vi.fn(),
  headers: vi.fn(),
}));

vi.mock("@/lib/authz", () => ({ requireAuthorized: mocks.requireAuthorized }));

// #24: the MCP access page falls back to MCP_OAUTH_ACCESS_TOKEN_TTL_HOURS when
// the site setting is unset; pin it blank so the 365-day default is what shows.
beforeEach(() => {
  vi.stubEnv("MCP_OAUTH_ACCESS_TOKEN_TTL_HOURS", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
});
vi.mock("@/lib/db", () => ({
  prisma: {
    event: { findMany: mocks.eventFindMany },
    eventMember: { findMany: mocks.memberFindMany },
    apiKey: { findMany: mocks.apiKeyFindMany },
    // #24: the MCP access page reads the site lifetime setting; unset here.
    organization: { findFirst: async () => null },
  },
}));
vi.mock("@/lib/mcp-admin-users", () => ({
  scanSiteAccessAccounts: mocks.scanSiteAccessAccounts,
  lookupAccessAccountsByIds: mocks.lookupAccessAccountsByIds,
  lookupAccessAccountsByEmails: mocks.lookupAccessAccountsByEmails,
  searchAccessAccounts: mocks.searchAccessAccounts,
}));
vi.mock("next/cache", () => ({
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
  updateTag: vi.fn(),
  revalidatePath: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => "/organizer/admin/users",
}));
vi.mock("next/headers", () => ({ headers: mocks.headers }));
vi.mock("@/lib/logger", () => ({
  logError: vi.fn(),
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
}));
vi.mock("../../src/app/(admin)/organizer/admin/users/actions", () => ({
  addOrganizerAction: vi.fn(),
  changeEventRoleAction: vi.fn(),
  refreshAccessDirectoryAction: vi.fn(),
  removeEventMembershipAction: vi.fn(),
  searchAccessAction: vi.fn(),
  setMcpAccessAction: vi.fn(),
  setSiteAdminAction: vi.fn(),
}));

import UsersAndRolesPage from "../../src/app/(admin)/organizer/admin/users/page";
import McpAccessAdminPage from "../../src/app/(admin)/organizer/admin/mcp-access/page";
import SiteAdminPage from "../../src/app/(admin)/organizer/admin/page";
import {
  invalidateSiteAccessCache,
  loadAccessDirectory,
  resetSiteAccessSnapshotForTests,
} from "../../src/lib/access-directory-server";

const MARK = {
  id: "user_alex",
  email: "alex@example.invalid",
  verifiedPrimaryEmail: "alex@example.invalid",
  firstName: "Alex",
  lastName: "Example",
  role: "admin",
  mcpAdmin: true,
};
const TAYLOR = {
  id: "user_taylor",
  email: "taylor@example.com",
  verifiedPrimaryEmail: "taylor@example.com",
  firstName: "Taylor",
  lastName: "Sample",
  role: null,
  mcpAdmin: false,
};

function memberRow(overrides: Record<string, unknown>) {
  return {
    id: "mem_1",
    eventId: "evt_example_conf",
    email: "someone@example.com",
    userId: null,
    role: "ADMIN",
    event: { name: "Example Conf 2027", slug: "example-conf-2027" },
    ...overrides,
  };
}

function decode(markup: string): string {
  return markup.replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/&quot;/g, '"');
}

beforeEach(() => {
  vi.clearAllMocks();
  // The account snapshot is module state; start every test without one.
  resetSiteAccessSnapshotForTests();
  mocks.requireAuthorized.mockResolvedValue("user_alex");
  mocks.eventFindMany.mockResolvedValue([{ id: "evt_example_conf", name: "Example Conf 2027", slug: "example-conf-2027" }]);
  mocks.memberFindMany.mockResolvedValue([
    memberRow({ id: "mem_mark", email: "alex@example.invalid", userId: "user_alex", role: "OWNER" }),
    memberRow({ id: "mem_taylor", email: "taylor@example.com", userId: "user_taylor", role: "ADMIN" }),
    memberRow({ id: "mem_rev", email: "reviewer@university.example.invalid", role: "REVIEWER" }),
  ]);
  mocks.scanSiteAccessAccounts.mockResolvedValue({
    status: "complete",
    accounts: [MARK],
    accountsScanned: 3660,
    pagesRead: 8,
  });
  mocks.lookupAccessAccountsByIds.mockResolvedValue([MARK, TAYLOR]);
  mocks.lookupAccessAccountsByEmails.mockResolvedValue([]);
  mocks.headers.mockResolvedValue(new Headers({ host: "cos.example.com" }));
});

describe("Users & roles page", () => {
  it("requires organizer:admin before loading any account or membership", async () => {
    mocks.requireAuthorized.mockRejectedValue(new Error("REDIRECT:/unauthorized"));

    await expect(UsersAndRolesPage()).rejects.toThrow("REDIRECT:/unauthorized");
    expect(mocks.requireAuthorized).toHaveBeenCalledWith("organizer:admin");
    expect(mocks.scanSiteAccessAccounts).not.toHaveBeenCalled();
    expect(mocks.memberFindMany).not.toHaveBeenCalled();
    expect(mocks.eventFindMany).not.toHaveBeenCalled();
  });

  it("renders the wireframe: search, people with access, and add organizer", async () => {
    const text = decode(renderToStaticMarkup(await UsersAndRolesPage()));
    const table = text.slice(text.indexOf("People with access"), text.indexOf("Add organizer"));

    expect(text).toContain("Search by email or name");
    expect(text).toMatch(/<th scope="col"[^>]*>Person<\/th>/);
    for (const column of ["Site", "Events", "MCP"]) {
      expect(table).toMatch(new RegExp(`<th scope="col"[^>]*>${column}</th>`));
    }
    expect(table).toContain("Example Conf 2027 · Owner");
    expect(table).toContain("Example Conf 2027 · Reviewer");
    expect(table).toContain("Invited, hasn't signed in yet");
    expect(table).toContain("3 people");
    expect(table).toContain("checked across all 3,660 accounts");
    // Site admins first, then by name or email.
    expect(table.indexOf("Alex Example")).toBeLessThan(table.indexOf("reviewer@university.example.invalid"));
    expect(table.indexOf("reviewer@university.example.invalid")).toBeLessThan(table.indexOf("Taylor Sample"));
    expect(text).toContain("Site admin (all events)");
    expect(text).not.toContain('role="alert"');
  });

  it("shows a visible error when the account scan hits its safety bound", async () => {
    mocks.scanSiteAccessAccounts.mockResolvedValue({
      status: "incomplete",
      accounts: [MARK],
      accountsScanned: 25000,
      pagesRead: 50,
    });

    const text = decode(renderToStaticMarkup(await UsersAndRolesPage()));

    expect(text).toMatch(/role="alert"[^>]*>The account scan stopped at its safety limit/);
    expect(text).toContain("25,000 accounts");
    expect(text).not.toContain("checked across all");
  });

  it("shows an error, and still lists event teams, when Clerk can't be read", async () => {
    mocks.scanSiteAccessAccounts.mockRejectedValue(new Error("Clerk unavailable"));

    const text = decode(renderToStaticMarkup(await UsersAndRolesPage()));

    expect(text).toMatch(/role="alert"[^>]*>Couldn't read site admins and MCP access/);
    expect(text).toContain("Taylor Sample");
    expect(text).toContain("reviewer@university.example.invalid");
  });
});

describe("loadAccessDirectory", () => {
  it("reads every ACTIVE membership with no cap and looks up invited emails", async () => {
    mocks.memberFindMany.mockResolvedValue(
      Array.from({ length: 250 }, (_, index) =>
        memberRow({ id: `mem_${index}`, email: `person${index}@example.com` })
      )
    );
    mocks.lookupAccessAccountsByIds.mockResolvedValue([]);

    const directory = await loadAccessDirectory();

    expect(directory.rows.filter((row) => !row.hasAccount)).toHaveLength(250);
    const query = mocks.memberFindMany.mock.calls[0][0];
    expect(query.where).toEqual({ status: "ACTIVE" });
    expect(query).not.toHaveProperty("take");
    expect(mocks.lookupAccessAccountsByEmails.mock.calls[0][0]).toHaveLength(250);
  });

  it("reports a member lookup failure instead of silently marking people as not signed in", async () => {
    mocks.lookupAccessAccountsByEmails.mockRejectedValue(new Error("rate limited"));

    const directory = await loadAccessDirectory();

    expect(directory.lookupError).toMatch(/Couldn't look up accounts/);
  });
});

describe("account snapshot age bound on the page", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const ADA_ADMIN = {
    id: "user_ada",
    email: "ada@example.com",
    verifiedPrimaryEmail: "ada@example.com",
    firstName: "Ada",
    lastName: "Admin",
    role: "admin",
    mcpAdmin: false,
  };

  it("serves the snapshot for up to five minutes, then rescans before rendering", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-12T15:00:00Z"));
    await loadAccessDirectory();
    vi.setSystemTime(new Date("2026-09-12T15:05:00Z"));
    await loadAccessDirectory();
    expect(mocks.scanSiteAccessAccounts).toHaveBeenCalledTimes(1);

    // A site admin granted in the Clerk dashboard in the meantime.
    mocks.scanSiteAccessAccounts.mockResolvedValue({
      status: "complete",
      accounts: [MARK, ADA_ADMIN],
      accountsScanned: 3661,
      pagesRead: 8,
    });
    vi.setSystemTime(new Date("2026-09-12T15:05:01Z"));
    const directory = await loadAccessDirectory();

    expect(mocks.scanSiteAccessAccounts).toHaveBeenCalledTimes(2);
    expect(directory.scan).toEqual({ status: "complete", accountsScanned: 3661 });
    expect(directory.rows.map((row) => row.userId)).toContain("user_ada");
  });

  it("shows the old list with a visible 'as of' warning when the rescan fails, never as complete", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-12T15:00:00Z"));
    await loadAccessDirectory();

    mocks.scanSiteAccessAccounts.mockRejectedValue(new Error("Clerk API returned 503."));
    vi.setSystemTime(new Date("2026-09-12T15:06:00Z"));
    const directory = await loadAccessDirectory();
    expect(directory.scan.status).toBe("stale");

    const text = decode(renderToStaticMarkup(await UsersAndRolesPage()));
    expect(text).toMatch(
      /role="alert" data-scan-status="stale"[^>]*>Showing access as of Sep 12, 2026, 3:00 PM UTC\. Refreshing the account list failed: Clerk API returned 503\. Use Rescan accounts to retry\.</
    );
    expect(text).toContain("Alex Example");
    expect(text).not.toContain("checked across all");
  });

  it("a write (or Rescan accounts) invalidates the snapshot, so the next render rescans", async () => {
    await loadAccessDirectory();
    await loadAccessDirectory();
    expect(mocks.scanSiteAccessAccounts).toHaveBeenCalledTimes(1);

    invalidateSiteAccessCache();
    await loadAccessDirectory();
    expect(mocks.scanSiteAccessAccounts).toHaveBeenCalledTimes(2);
  });

  it("(a) a scan that succeeds after more than five minutes renders the stale warning, never 'checked across all'", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-12T15:00:00Z"));
    mocks.scanSiteAccessAccounts.mockImplementation(async () => {
      // 49 pages at 6.5 s each finish 318.5 s after the scan started.
      vi.setSystemTime(new Date("2026-09-12T15:05:18.500Z"));
      return { status: "complete", accounts: [MARK], accountsScanned: 24000, pagesRead: 49 };
    });

    const directory = await loadAccessDirectory();
    expect(directory.scan).toEqual({
      status: "stale",
      reason: "scan-too-slow",
      accountsScanned: 24000,
      scannedAt: "2026-09-12T15:00:00.000Z",
      error:
        "This account scan took longer than 5 minutes, so access may have changed while it ran. " +
        "Use Rescan accounts to check again.",
    });

    resetSiteAccessSnapshotForTests();
    vi.setSystemTime(new Date("2026-09-12T15:00:00Z"));
    const text = decode(renderToStaticMarkup(await UsersAndRolesPage()));
    expect(text).toMatch(
      /role="alert" data-scan-status="stale"[^>]*>This account scan took longer than 5 minutes, so access may have changed while it ran\. Use Rescan accounts to check again\.</
    );
    expect(text).toContain("Alex Example");
    expect(text).not.toContain("checked across all");
  });

  describe("freshness is re-checked at render time (#2015 review, round 3)", () => {
    const EXPIRED_ALERT =
      /role="alert" data-scan-status="stale" data-scan-reason="expired-before-render"[^>]*>This account list is more than 5 minutes old, so access may have changed\. Use Rescan accounts to check again\.</;

    /** Codex's repro: a complete scan cached at 0:00, an admin granted at 0:01, a request at 4:59. */
    async function cacheScanAtZeroThenRequestAt459() {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-09-12T15:00:00Z"));
      expect((await loadAccessDirectory()).scan).toEqual({
        status: "complete",
        accountsScanned: 3660,
      });
      // 0:01: another account is granted site admin in the Clerk dashboard.
      mocks.scanSiteAccessAccounts.mockResolvedValue({
        status: "complete",
        accounts: [MARK, ADA_ADMIN],
        accountsScanned: 3661,
        pagesRead: 8,
      });
      vi.setSystemTime(new Date("2026-09-12T15:04:59Z"));
    }

    it("(a) a member lookup that runs from 4:59 to 5:09 makes the result stale, never 'checked across all'", async () => {
      await cacheScanAtZeroThenRequestAt459();
      mocks.lookupAccessAccountsByIds.mockImplementation(async () => {
        // The cached scan was fresh when read at 4:59; this lookup takes 10 s.
        vi.setSystemTime(new Date("2026-09-12T15:05:09Z"));
        return [MARK, TAYLOR];
      });

      const directory = await loadAccessDirectory();
      expect(directory.scannedAt).toBe(Date.parse("2026-09-12T15:00:00Z"));
      expect(directory.scan).toEqual({
        status: "stale",
        reason: "expired-before-render",
        accountsScanned: 3660,
        scannedAt: "2026-09-12T15:00:00.000Z",
        error:
          "This account list is more than 5 minutes old, so access may have changed. " +
          "Use Rescan accounts to check again.",
      });

      vi.setSystemTime(new Date("2026-09-12T15:04:59Z"));
      const text = decode(renderToStaticMarkup(await UsersAndRolesPage()));
      expect(text).toMatch(EXPIRED_ALERT);
      expect(text).not.toContain("checked across all");
      expect(text).toContain("Alex Example");
      // Downgrading is the whole fix: no rescan during render, so the new admin
      // is still missing and the warning is what tells the reader.
      expect(mocks.scanSiteAccessAccounts).toHaveBeenCalledTimes(1);
      expect(text).not.toContain("Ada Admin");
    });

    it("(b) an await in the page after the loader returns pushes past the bound, and the render is stale", async () => {
      await cacheScanAtZeroThenRequestAt459();
      mocks.eventFindMany.mockImplementation(async () => {
        // Every loader mock settles in microtasks, so the loader has already
        // returned its 4:59 result by the time this macrotask runs; then the
        // events query takes 10 s.
        await new Promise((resolve) => setTimeout(resolve, 0));
        // Once for the 0:00 cache, once in this render's loader (already done).
        expect(mocks.lookupAccessAccountsByIds).toHaveBeenCalledTimes(2);
        vi.setSystemTime(new Date("2026-09-12T15:05:09Z"));
        return [{ id: "evt_example_conf", name: "Example Conf 2027", slug: "example-conf-2027" }];
      });

      const text = decode(renderToStaticMarkup(await UsersAndRolesPage()));

      expect(text).toMatch(EXPIRED_ALERT);
      expect(text).not.toContain("checked across all");
      expect(text).toContain("Example Conf 2027 · Owner");
      expect(mocks.scanSiteAccessAccounts).toHaveBeenCalledTimes(1);
    });

    it("(c) when no time passes after the read, the list stays complete", async () => {
      await cacheScanAtZeroThenRequestAt459();

      const directory = await loadAccessDirectory();
      expect(directory.scan).toEqual({ status: "complete", accountsScanned: 3660 });

      const text = decode(renderToStaticMarkup(await UsersAndRolesPage()));
      expect(text).toContain("checked across all 3,660 accounts");
      expect(text).not.toContain('role="alert"');
    });

    it("(d) a list already stale for a failed refresh keeps its own warning past the bound", async () => {
      await cacheScanAtZeroThenRequestAt459();
      mocks.scanSiteAccessAccounts.mockRejectedValue(new Error("Clerk API returned 503."));
      vi.setSystemTime(new Date("2026-09-12T15:06:00Z"));
      mocks.lookupAccessAccountsByIds.mockImplementation(async () => {
        vi.setSystemTime(new Date("2026-09-12T15:06:10Z"));
        return [MARK, TAYLOR];
      });

      const text = decode(renderToStaticMarkup(await UsersAndRolesPage()));

      expect(text).toMatch(
        /role="alert" data-scan-status="stale" data-scan-reason="refresh-failed"[^>]*>Showing access as of Sep 12, 2026, 3:00 PM UTC\. Refreshing the account list failed: Clerk API returned 503\./
      );
      expect(text).not.toContain("more than 5 minutes old");
    });
  });
});

describe("pages that point at Users & roles", () => {
  it("MCP access keeps the connection instructions and links to Users & roles instead of a 200-user list", async () => {
    mocks.apiKeyFindMany.mockResolvedValue([]);
    const text = decode(renderToStaticMarkup(await McpAccessAdminPage()));

    expect(text).toContain('href="/organizer/admin/users"');
    expect(text).toContain("Connect a client");
    expect(text).not.toContain("Enable MCP admin");
    expect(mocks.scanSiteAccessAccounts).not.toHaveBeenCalled();
  });

  it("MCP access states the sign-in lifetimes and lists recent OAuth sign-ins", async () => {
    mocks.apiKeyFindMany.mockResolvedValue([
      {
        id: "k1",
        name: "MCP OAuth · mcp_oauth_abc",
        createdBy: "user_1",
        createdAt: new Date("2026-10-22T09:00:00Z"),
        expiresAt: new Date(Date.now() + 3 * 3600_000 + 5 * 60_000),
        lastUsedAt: null,
        isActive: true,
      },
      {
        id: "k2",
        name: "MCP OAuth · mcp_oauth_def",
        createdBy: "user_2",
        createdAt: new Date("2026-10-20T09:00:00Z"),
        expiresAt: new Date("2026-10-21T09:00:00Z"),
        lastUsedAt: null,
        isActive: false,
      },
    ]);
    mocks.lookupAccessAccountsByIds.mockResolvedValue([
      { id: "user_1", firstName: "Alex", lastName: "Example", email: "m@example.com" },
    ]);

    const text = decode(renderToStaticMarkup(await McpAccessAdminPage()));

    expect(text).toContain("Sign-in lifetime");
    // #24 default; the source is named next to it.
    expect(text).toContain("365 days");
    expect(text).toContain("(the default)");
    expect(text).toContain("10 minutes");
    expect(text).toContain("Alex Example");
    expect(text).toMatch(/3 hours (4|5) minutes? left/);
    expect(text).toContain("Revoked");
    // A person whose name cannot be resolved still shows by id.
    expect(text).toContain("user_2");
  });

  it("MCP access says so when nobody has signed in yet", async () => {
    mocks.apiKeyFindMany.mockResolvedValue([]);
    const text = decode(renderToStaticMarkup(await McpAccessAdminPage()));
    expect(text).toContain("No one has signed in to MCP");
  });

  it("the admin index lists Users & roles under Available now, not Coming next", async () => {
    const text = decode(renderToStaticMarkup(await SiteAdminPage()));
    const available = text.slice(text.indexOf("Available now"), text.indexOf("Coming next"));
    const comingNext = text.slice(text.indexOf("Coming next"));

    expect(available).toContain('href="/organizer/admin/users"');
    expect(available).toContain("Users & roles");
    expect(comingNext).not.toContain("Users & roles");
  });
});
