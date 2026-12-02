/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it, vi } from "vitest";
import {
  SITE_ACCESS_SCAN_MAX_PAGES,
  SITE_ACCESS_SCAN_TIME_BUDGET_MS,
  SITE_ACCESS_SCAN_PAGE_SIZE,
  buildPeopleWithAccess,
  buildSearchRows,
  encodeEventAccessChoice,
  finalizeFreshness,
  lastSiteAdminRevocationError,
  normalizeOrganizerEmail,
  parseAccessChoice,
  scanAllPages,
  scanByCreatedAt,
  selfSiteAdminRevocationError,
  summarizeSiteAccessScan,
  summarizeSlowSiteAccessScan,
  summarizeStaleSiteAccessScan,
  type CreatedAtPageItem,
  type AccessAccount,
  type AccessMembership,
} from "../../src/lib/access-directory";

function account(overrides: Partial<AccessAccount> & { id: string }): AccessAccount {
  return {
    email: null,
    verifiedPrimaryEmail: null,
    firstName: null,
    lastName: null,
    role: null,
    mcpAdmin: false,
    ...overrides,
  };
}

function membership(
  overrides: Partial<AccessMembership> & { memberId: string }
): AccessMembership {
  return {
    eventId: "evt_example",
    eventName: "Example Conf 2027",
    eventSlug: "example-conf-2027",
    email: "someone@example.com",
    userId: null,
    role: "ADMIN",
    ...overrides,
  };
}

const ALEX = account({
  id: "user_alex",
  email: "alex@example.invalid",
  verifiedPrimaryEmail: "alex@example.invalid",
  firstName: "Alex",
  lastName: "Example",
  role: "admin",
  mcpAdmin: true,
});

describe("People with access: union and grouping", () => {
  it("unions site admins, MCP users, and every ACTIVE membership into one row per person", () => {
    const taylor = account({
      id: "user_taylor",
      email: "taylor@example.com",
      verifiedPrimaryEmail: "taylor@example.com",
      firstName: "Taylor",
      lastName: "Sample",
    });
    const agent = account({
      id: "user_agent",
      email: "agent@example.com",
      verifiedPrimaryEmail: "agent@example.com",
      mcpAdmin: true,
    });

    const rows = buildPeopleWithAccess(
      [ALEX, taylor, agent],
      [
        membership({ memberId: "m1", email: "alex@example.invalid", userId: "user_alex", role: "OWNER" }),
        membership({ memberId: "m2", email: "taylor@example.com", userId: "user_taylor", role: "ADMIN" }),
        membership({ memberId: "m3", email: "reviewer@university.example.invalid", role: "REVIEWER" }),
      ]
    );

    expect(rows.map((row) => row.key)).toEqual([
      "user:user_alex",
      "user:user_agent",
      "email:reviewer@university.example.invalid",
      "user:user_taylor",
    ]);
    expect(rows[0]).toMatchObject({
      name: "Alex Example",
      siteAdmin: true,
      mcpAdmin: true,
      hasAccount: true,
    });
    expect(rows[0].memberships.map((m) => m.role)).toEqual(["OWNER"]);
    expect(rows[1]).toMatchObject({ siteAdmin: false, mcpAdmin: true, memberships: [] });
    expect(rows[2]).toMatchObject({
      userId: null,
      email: "reviewer@university.example.invalid",
      hasAccount: false,
      accountMissing: false,
    });
    expect(rows[3].memberships.map((m) => `${m.eventName} · ${m.role}`)).toEqual([
      "Example Conf 2027 · ADMIN",
    ]);
  });

  it("shows an invited member who hasn't signed in as their own row", () => {
    const rows = buildPeopleWithAccess(
      [],
      [membership({ memberId: "m1", email: "new.organizer@example.com", role: "ADMIN" })]
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      key: "email:new.organizer@example.com",
      userId: null,
      hasAccount: false,
      accountMissing: false,
      siteAdmin: false,
      mcpAdmin: false,
    });
  });

  it("matches an invited member to an account by trimmed, lowercased verified primary email", () => {
    const ada = account({
      id: "user_ada",
      email: "Ada@Example.com",
      verifiedPrimaryEmail: "ada@example.com",
      firstName: "Ada",
    });
    const rows = buildPeopleWithAccess(
      [ada],
      [
        membership({ memberId: "m1", email: "  ADA@example.COM \n", eventId: "evt_a", eventName: "Example Conf 2027" }),
        membership({ memberId: "m2", email: "ada@example.com", userId: "user_ada", eventId: "evt_b", eventName: "Build Day" }),
      ]
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].key).toBe("user:user_ada");
    expect(rows[0].hasAccount).toBe(true);
    // Memberships sort by event name (en, base), not insertion order.
    expect(rows[0].memberships.map((m) => m.eventName)).toEqual(["Build Day", "Example Conf 2027"]);
  });

  it("groups one invited person's memberships across events despite case and whitespace", () => {
    const rows = buildPeopleWithAccess(
      [],
      [
        membership({ memberId: "m1", email: " Ada@Example.com", eventId: "evt_a", eventName: "Example Conf 2027" }),
        membership({ memberId: "m2", email: "ada@example.com  ", eventId: "evt_b", eventName: "Build Day", role: "REVIEWER" }),
      ]
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].key).toBe("email:ada@example.com");
    expect(rows[0].memberships).toHaveLength(2);
  });

  it("compares emails literally: `_` and `%` are never wildcards", () => {
    const adaUnderscore = account({
      id: "user_ada",
      email: "ada_smith@example.com",
      verifiedPrimaryEmail: "ada_smith@example.com",
    });
    const rows = buildPeopleWithAccess(
      [adaUnderscore],
      [
        membership({ memberId: "m1", email: "ada.smith@example.com" }),
        membership({ memberId: "m2", email: "ada%smith@example.com" }),
      ]
    );
    expect(rows.map((row) => row.key).sort()).toEqual([
      "email:ada%smith@example.com",
      "email:ada.smith@example.com",
    ]);
    expect(rows.every((row) => !row.hasAccount)).toBe(true);
  });

  it("never matches through an unverified primary email", () => {
    const unverified = account({
      id: "user_unverified",
      email: "ada@example.com",
      verifiedPrimaryEmail: null,
    });
    const rows = buildPeopleWithAccess(
      [unverified],
      [membership({ memberId: "m1", email: "ada@example.com" })]
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ key: "email:ada@example.com", hasAccount: false });
  });

  it("does not guess when two accounts verified the same email", () => {
    const rows = buildPeopleWithAccess(
      [
        account({ id: "user_a", verifiedPrimaryEmail: "shared@example.com" }),
        account({ id: "user_b", verifiedPrimaryEmail: "shared@example.com" }),
      ],
      [membership({ memberId: "m1", email: "shared@example.com" })]
    );
    expect(rows.map((row) => row.key)).toEqual(["email:shared@example.com"]);
  });

  it("flags a membership whose userId has no account", () => {
    const rows = buildPeopleWithAccess(
      [],
      [membership({ memberId: "m1", email: "gone@example.com", userId: "user_deleted" })]
    );
    expect(rows[0]).toMatchObject({
      key: "user:user_deleted",
      hasAccount: false,
      accountMissing: true,
    });
  });

  it("leaves out accounts with no access at all", () => {
    const rows = buildPeopleWithAccess(
      [account({ id: "user_attendee", email: "a@example.com", verifiedPrimaryEmail: "a@example.com" })],
      []
    );
    expect(rows).toEqual([]);
  });

  it("sorts site admins first, then by name or email", () => {
    const rows = buildPeopleWithAccess(
      [
        account({ id: "user_zed", firstName: "Zed", role: "admin" }),
        account({ id: "user_amy", firstName: "amy", mcpAdmin: true }),
        account({ id: "user_bea", firstName: "Bea", role: "admin" }),
      ],
      [membership({ memberId: "m1", email: "carl@example.com" })]
    );
    expect(rows.map((row) => row.key)).toEqual([
      "user:user_bea",
      "user:user_zed",
      "user:user_amy",
      "email:carl@example.com",
    ]);
  });

  it("does not silently cap the number of people", () => {
    const memberships = Array.from({ length: 1200 }, (_, index) =>
      membership({ memberId: `m${index}`, email: `person${index}@example.com` })
    );
    expect(buildPeopleWithAccess([], memberships)).toHaveLength(1200);
  });
});

describe("search rows", () => {
  it("keeps the provider's order, includes matches with no access, and shows their access", () => {
    const ada = account({ id: "user_ada", firstName: "Ada", verifiedPrimaryEmail: "ada@example.com" });
    const rows = buildSearchRows(
      [ada, ALEX],
      [
        membership({ memberId: "m1", email: "ADA@example.com" }),
        membership({ memberId: "m2", email: "invited@example.com" }),
      ]
    );
    expect(rows.map((row) => row.key)).toEqual(["user:user_ada", "user:user_alex"]);
    expect(rows[0].memberships).toHaveLength(1);
    expect(rows[1].siteAdmin).toBe(true);
  });
});

describe("complete account scan paging", () => {
  it("uses Clerk's maximum page size and a 50-page safety bound", () => {
    expect(SITE_ACCESS_SCAN_PAGE_SIZE).toBe(500);
    expect(SITE_ACCESS_SCAN_MAX_PAGES).toBe(50);
  });

  it("reads every page until a short page and reports complete", async () => {
    const items = Array.from({ length: 1234 }, (_, index) => index);
    const fetchPage = vi.fn(async (offset: number, limit: number) =>
      items.slice(offset, offset + limit)
    );
    const seen: number[] = [];

    const result = await scanAllPages(fetchPage, (page) => seen.push(...page), {
      pageSize: 500,
      maxPages: 50,
    });

    expect(result).toEqual({ complete: true, itemsSeen: 1234, pagesRead: 3 });
    expect(fetchPage.mock.calls).toEqual([
      [0, 500],
      [500, 500],
      [1000, 500],
    ]);
    expect(seen).toEqual(items);
  });

  it("needs the empty page to prove an exact multiple of the page size is complete", async () => {
    const items = Array.from({ length: 1000 }, (_, index) => index);
    const fetchPage = vi.fn(async (offset: number, limit: number) =>
      items.slice(offset, offset + limit)
    );
    const result = await scanAllPages(fetchPage, () => undefined, {
      pageSize: 500,
      maxPages: 50,
    });
    expect(result).toEqual({ complete: true, itemsSeen: 1000, pagesRead: 3 });
  });

  it("reports incomplete, never complete, when the page bound is hit", async () => {
    const fetchPage = vi.fn(async (_offset: number, limit: number) =>
      Array.from({ length: limit }, (_, index) => index)
    );
    const result = await scanAllPages(fetchPage, () => undefined, {
      pageSize: 10,
      maxPages: 3,
    });
    expect(result).toEqual({ complete: false, itemsSeen: 30, pagesRead: 3 });
    expect(fetchPage).toHaveBeenCalledTimes(3);
  });

  it("clamps the page size to Clerk's 500 limit", async () => {
    const fetchPage = vi.fn(async () => [] as number[]);
    await scanAllPages(fetchPage, () => undefined, { pageSize: 1000, maxPages: 1 });
    expect(fetchPage).toHaveBeenCalledWith(0, 500);
  });

  it("turns an incomplete scan into a visible error message", () => {
    const summary = summarizeSiteAccessScan({
      status: "incomplete",
      accounts: [],
      accountsScanned: 25000,
      pagesRead: 50,
    });
    expect(summary.status).toBe("incomplete");
    expect(summary.status !== "complete" && summary.error).toMatch(/safety limit/);
    expect(summary.status !== "complete" && summary.error).toContain("25,000 accounts");
  });
});

describe("keyset account scan (scanByCreatedAt)", () => {
  type Row = CreatedAtPageItem;

  function rows(createdAts: readonly number[]): Row[] {
    return createdAts.map((createdAt, index) => ({ id: `u${index}`, createdAt }));
  }

  /** A provider that sorts ascending and applies "after" as `>` or `>=`. */
  function provider(data: () => readonly Row[], semantics: ">" | ">=" = ">") {
    return vi.fn(
      async ({ createdAtAfter, limit }: { createdAtAfter: number | null; limit: number }) =>
        [...data()]
          .filter((row) =>
            createdAtAfter === null
              ? true
              : semantics === ">"
                ? row.createdAt > createdAtAfter
                : row.createdAt >= createdAtAfter
          )
          .sort((a, b) => a.createdAt - b.createdAt)
          .slice(0, limit)
    );
  }

  it("pages by creation time, re-reads each boundary row once, and reports each row once", async () => {
    const data = rows(Array.from({ length: 1234 }, (_, index) => index));
    const fetchPage = provider(() => data);
    const seen: string[] = [];

    const result = await scanByCreatedAt(fetchPage, (row) => seen.push(row.id), {
      pageSize: 500,
      maxPages: 50,
    });

    expect(result).toEqual({ complete: true, itemsSeen: 1234, pagesRead: 3 });
    expect(fetchPage.mock.calls.map(([request]) => request)).toEqual([
      { createdAtAfter: null, limit: 500 },
      { createdAtAfter: 498, limit: 500 },
      { createdAtAfter: 997, limit: 500 },
    ]);
    expect(seen).toEqual(data.map((row) => row.id));
  });

  it("reads rows that share a creation time across a page boundary, whether the provider's 'after' is > or >=", async () => {
    const data = rows([1, 2, 3, 3, 5, 6, 7, 8]);
    for (const semantics of [">", ">="] as const) {
      const seen: string[] = [];
      const result = await scanByCreatedAt(provider(() => data, semantics), (row) => seen.push(row.id), {
        pageSize: 4,
        maxPages: 10,
      });
      expect(result.complete, semantics).toBe(true);
      expect(seen.sort(), semantics).toEqual(data.map((row) => row.id).sort());
    }
  });

  it("reports incomplete when more rows share one creation time than a page holds", async () => {
    const data = rows(Array.from({ length: 10 }, () => 7));
    const result = await scanByCreatedAt(provider(() => data), () => undefined, {
      pageSize: 4,
      maxPages: 10,
    });
    expect(result).toMatchObject({ complete: false, reason: "unverifiable-page" });
    expect(!result.complete && result.detail).toMatch(/share one creation time/);
  });

  it("reports incomplete when the provider ignores the creation-time filter", async () => {
    const data = rows(Array.from({ length: 1200 }, (_, index) => index));
    const fetchPage = vi.fn(async ({ limit }: { limit: number }) => data.slice(0, limit));
    const result = await scanByCreatedAt(fetchPage, () => undefined, {
      pageSize: 500,
      maxPages: 50,
    });
    expect(result).toMatchObject({ complete: false, reason: "unverifiable-page", pagesRead: 2 });
    expect(!result.complete && result.detail).toMatch(/ignored the creation-time filter/);
  });

  it("reports incomplete when a page returns an account created before the filter", async () => {
    const data = rows(Array.from({ length: 1200 }, (_, index) => index));
    const fetchPage = vi.fn(async ({ createdAtAfter, limit }: { createdAtAfter: number | null; limit: number }) => {
      const page = data.filter((row) => createdAtAfter === null || row.createdAt > createdAtAfter).slice(0, limit);
      return createdAtAfter === null ? page : [{ id: "backdated", createdAt: 3 }, ...page.slice(1)];
    });
    const result = await scanByCreatedAt(fetchPage, () => undefined, { pageSize: 500, maxPages: 50 });
    expect(result).toMatchObject({ complete: false, reason: "unverifiable-page" });
  });

  it("reports incomplete when a page is out of creation order", async () => {
    const data = rows([5, 4, 3, 2, 1]);
    const result = await scanByCreatedAt(async () => data, () => undefined, {
      pageSize: 10,
      maxPages: 5,
    });
    expect(result).toMatchObject({ complete: false, reason: "unverifiable-page", itemsSeen: 0 });
    expect(!result.complete && result.detail).toMatch(/out of creation order/);
  });

  it("reports incomplete when an account has no creation time", async () => {
    const result = await scanByCreatedAt(
      async () => [{ id: "u1", createdAt: Number.NaN }],
      () => undefined,
      { pageSize: 10, maxPages: 5 }
    );
    expect(result).toMatchObject({ complete: false, reason: "unverifiable-page" });
  });

  it("reports incomplete at the page bound, never complete", async () => {
    let counter = 0;
    const fetchPage = vi.fn(async ({ createdAtAfter, limit }: { createdAtAfter: number | null; limit: number }) => {
      const start = createdAtAfter === null ? 0 : createdAtAfter + 1;
      counter += 1;
      return Array.from({ length: limit }, (_, index) => ({ id: `u${start + index}`, createdAt: start + index }));
    });
    const result = await scanByCreatedAt(fetchPage, () => undefined, { pageSize: 10, maxPages: 3 });
    expect(counter).toBe(3);
    expect(result).toEqual({
      complete: false,
      itemsSeen: 10 + 9 + 9,
      pagesRead: 3,
      reason: "page-limit",
      detail: "stopped after 3 pages",
    });
  });

  it("clamps the page size to 2..500", async () => {
    const fetchPage = vi.fn(
      async (_request: { createdAtAfter: number | null; limit: number }) => [] as Row[]
    );
    await scanByCreatedAt(fetchPage, () => undefined, { pageSize: 1000, maxPages: 1 });
    await scanByCreatedAt(fetchPage, () => undefined, { pageSize: 1, maxPages: 1 });
    expect(fetchPage.mock.calls.map(([request]) => request.limit)).toEqual([500, 2]);
  });

  it("(b) stops paging once the time budget passes and reports incomplete, never complete", async () => {
    expect(SITE_ACCESS_SCAN_TIME_BUDGET_MS).toBe(4 * 60 * 1000);
    // 1,000 rows at 100 per page would complete in 11 pages without a budget.
    const data = rows(Array.from({ length: 1000 }, (_, index) => index));
    const inner = provider(() => data);
    let clock = 0;
    const fetchPage = vi.fn(async (request: { createdAtAfter: number | null; limit: number }) => {
      clock += 61_000;
      return inner(request);
    });

    const result = await scanByCreatedAt(fetchPage, () => undefined, {
      pageSize: 100,
      maxPages: 50,
      timeBudgetMs: SITE_ACCESS_SCAN_TIME_BUDGET_MS,
      now: () => clock,
    });

    // Pages start at 0, 61, 122, 183 s; before the fifth, 244 s > 240 s.
    expect(fetchPage).toHaveBeenCalledTimes(4);
    expect(result).toEqual({
      complete: false,
      itemsSeen: 100 + 3 * 99,
      pagesRead: 4,
      reason: "time-budget",
      detail: "Account scan exceeded its time budget",
    });
  });

  it("(d) a scan that finishes inside its time budget is complete", async () => {
    const data = rows(Array.from({ length: 1000 }, (_, index) => index));
    const inner = provider(() => data);
    let clock = 0;
    const fetchPage = vi.fn(async (request: { createdAtAfter: number | null; limit: number }) => {
      clock += 1_000;
      return inner(request);
    });
    const result = await scanByCreatedAt(fetchPage, () => undefined, {
      pageSize: 100,
      maxPages: 50,
      now: () => clock,
    });
    expect(result).toEqual({ complete: true, itemsSeen: 1000, pagesRead: 11 });
  });

  it("turns a time-budget stop into a visible error", () => {
    const summary = summarizeSiteAccessScan({
      status: "incomplete",
      accounts: [],
      accountsScanned: 18_464,
      pagesRead: 37,
      incompleteReason: "time-budget",
      incompleteDetail: "Account scan exceeded its time budget",
    });
    expect(summary.status).toBe("incomplete");
    expect(summary.status !== "complete" && summary.error).toBe(
      "Account scan exceeded its time budget after 37 pages (18,464 accounts), " +
        "so this list may be missing site admins or people with MCP access. Use Rescan accounts to retry, " +
        "or search for a specific person to check them."
    );
  });

  it("turns an unverifiable page into a visible error naming what went wrong", () => {
    const summary = summarizeSiteAccessScan({
      status: "incomplete",
      accounts: [],
      accountsScanned: 999,
      pagesRead: 2,
      incompleteReason: "unverifiable-page",
      incompleteDetail: "accounts came back out of creation order",
    });
    expect(summary.status).toBe("incomplete");
    expect(summary.status !== "complete" && summary.error).toBe(
      "The account scan couldn't confirm it read every account (accounts came back out of creation order), " +
        "so this list may be missing site admins or people with MCP access. Use Rescan accounts to retry, " +
        "or search for a specific person to check them."
    );
  });
});

describe("stale snapshot warning", () => {
  const COMPLETE = {
    status: "complete" as const,
    accounts: [],
    accountsScanned: 3660,
    pagesRead: 8,
  };
  const AT = Date.UTC(2026, 8, 12, 15, 4);

  it("says how old the list is, why it wasn't refreshed, and how to retry", () => {
    const summary = summarizeStaleSiteAccessScan(COMPLETE, AT, new Error("Clerk API returned 503."));
    expect(summary).toEqual({
      status: "stale",
      reason: "refresh-failed",
      accountsScanned: 3660,
      scannedAt: "2026-09-12T15:04:00.000Z",
      error:
        "Showing access as of Sep 12, 2026, 3:04 PM UTC. Refreshing the account list failed: " +
        "Clerk API returned 503. Use Rescan accounts to retry.",
    });
  });

  it("keeps an earlier incomplete scan's warning and names an unknown error", () => {
    const summary = summarizeStaleSiteAccessScan(
      { ...COMPLETE, status: "incomplete", accountsScanned: 25000, pagesRead: 50 },
      AT,
      "not an Error"
    );
    expect(summary.status).toBe("stale");
    expect(summary.status === "stale" && summary.error).toMatch(
      /failed: unknown error\. Use Rescan accounts to retry\. That earlier scan was also incomplete: The account scan stopped at its safety limit/
    );
  });
});

describe("freshness re-checked at render (finalizeFreshness)", () => {
  const START = Date.UTC(2026, 8, 12, 15, 0);
  const FIVE_MINUTES = 5 * 60 * 1000;
  const COMPLETE_SUMMARY = { status: "complete" as const, accountsScanned: 3660 };
  const EXPIRED = {
    status: "stale",
    reason: "expired-before-render",
    accountsScanned: 3660,
    scannedAt: "2026-09-12T15:00:00.000Z",
    error:
      "This account list is more than 5 minutes old, so access may have changed. " +
      "Use Rescan accounts to check again.",
  };

  it("(a) downgrades a complete list whose scan started more than 5 minutes before now", () => {
    expect(finalizeFreshness(COMPLETE_SUMMARY, START, START + FIVE_MINUTES + 9_000)).toEqual(
      EXPIRED
    );
    expect(finalizeFreshness(COMPLETE_SUMMARY, START, START + FIVE_MINUTES + 1)).toEqual(EXPIRED);
  });

  it("(c) keeps a complete list as is when no time passed, and up to exactly 5 minutes", () => {
    expect(finalizeFreshness(COMPLETE_SUMMARY, START, START)).toBe(COMPLETE_SUMMARY);
    expect(finalizeFreshness(COMPLETE_SUMMARY, START, START + FIVE_MINUTES)).toBe(
      COMPLETE_SUMMARY
    );
  });

  it("(d) leaves stale, incomplete, and error summaries unchanged, however old", () => {
    const scan = { status: "complete" as const, accounts: [], accountsScanned: 3660, pagesRead: 8 };
    const summaries = [
      summarizeStaleSiteAccessScan(scan, START, new Error("Clerk API returned 503.")),
      summarizeSlowSiteAccessScan(scan, START),
      summarizeSiteAccessScan({ ...scan, status: "incomplete", accountsScanned: 25000, pagesRead: 50 }),
      { status: "error" as const, error: "Couldn't read site admins and MCP access." },
    ];
    for (const summary of summaries) {
      expect(finalizeFreshness(summary, START, START + 60 * 60 * 1000)).toBe(summary);
    }
    expect(summaries.map((summary) => summary.status === "stale" && summary.reason)).toEqual([
      "refresh-failed",
      "scan-too-slow",
      false,
      false,
    ]);
  });

  it("treats a scan start in the future (the clock moved back) as expired", () => {
    expect(finalizeFreshness(COMPLETE_SUMMARY, START, START - 1)).toEqual(EXPIRED);
  });
});

describe("site admin revocation rules", () => {
  it("refuses removing your own site admin", () => {
    expect(selfSiteAdminRevocationError("user_alex", "user_alex")).toMatch(/your own/);
    expect(selfSiteAdminRevocationError(null, "user_alex")).toMatch(/who is signed in/);
    expect(selfSiteAdminRevocationError("user_alex", "user_taylor")).toBeNull();
  });

  it("refuses removing the last remaining site admin", () => {
    expect(lastSiteAdminRevocationError("user_alex", ["user_alex"])).toMatch(/last site admin/);
    expect(lastSiteAdminRevocationError("user_alex", ["user_alex", "user_taylor"])).toBeNull();
    expect(lastSiteAdminRevocationError("user_alex", ["user_taylor"])).toMatch(/isn't a site admin/);
  });
});

describe("access choices and emails", () => {
  it("parses site admin and event role choices, rejecting anything else", () => {
    expect(parseAccessChoice("site-admin")).toEqual({ kind: "site-admin" });
    expect(parseAccessChoice(encodeEventAccessChoice("cm123abc", "REVIEWER"))).toEqual({
      kind: "event",
      eventId: "cm123abc",
      role: "REVIEWER",
    });
    expect(parseAccessChoice("event:cm123abc:SUPERUSER")).toBeNull();
    expect(parseAccessChoice("event:cm1:ADMIN:extra")).toBeNull();
    expect(parseAccessChoice("event:../x:ADMIN")).toBeNull();
    expect(parseAccessChoice("admin")).toBeNull();
    expect(parseAccessChoice(undefined)).toBeNull();
  });

  it("normalizes organizer emails and rejects malformed ones", () => {
    expect(normalizeOrganizerEmail("  Taylor@Example.COM ")).toBe("taylor@example.com");
    expect(normalizeOrganizerEmail("taylor@example")).toBeNull();
    expect(normalizeOrganizerEmail("to dd@example.com")).toBeNull();
    expect(normalizeOrganizerEmail(42)).toBeNull();
  });
});
