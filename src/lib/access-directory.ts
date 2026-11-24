/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Site Admin → Users & roles: the pure rules behind "People with access".
 *
 * Access lives in three places — Clerk `publicMetadata.role === "admin"`
 * (site admin), ACTIVE `EventMember` rows (event team), and Clerk
 * `publicMetadata.mcpAdmin` (MCP access). This module unions them into one
 * row per person. It imports no Clerk, Prisma, or Next code, so the union
 * and the revocation rules are unit-testable and the client can share types.
 *
 * Matching is literal. Emails are trimmed and lowercased on both sides and
 * compared with `===`; nothing here (or in its callers) uses Prisma's
 * case-insensitive `equals` mode, which compiles to ILIKE and treats `_` and
 * `%` in an address as wildcards.
 *
 * - A membership with a `userId` belongs to that account.
 * - A membership without one belongs to the single account whose VERIFIED
 *   primary email equals the member's normalized email — the address
 *   `getEventMemberAccess` resolves access by at sign-in. (That sign-in
 *   resolver still compares case-insensitively in the database; hardening it
 *   is tracked separately, so the literal rule here covers this page only.)
 * - Otherwise it is an invitation keyed by the normalized email, shown as
 *   "Invited, hasn't signed in yet".
 */

import { normalizeEmailAddress } from "@/lib/identity/verified-emails";
import { SITE_ACCESS_SNAPSHOT_MAX_AGE_MS } from "./access-directory-snapshot";

/** The exact Clerk role string every site-admin guard compares against. */
export const SITE_ADMIN_ROLE = "admin";

/** Clerk's getUserList page-size ceiling ("less than 501"). */
export const SITE_ACCESS_SCAN_PAGE_SIZE = 500;

/**
 * Hard bound on the full account scan: 50 pages, about 25,000 accounts (each
 * page after the first re-reads its boundary account). Reaching it without a
 * short page means the list may be incomplete, which is reported as an error,
 * never silently truncated.
 */
export const SITE_ACCESS_SCAN_MAX_PAGES = 50;

/**
 * Wall-clock budget for one full account scan. Paging stops once this much
 * time has passed and the scan reports itself incomplete, so a slow identity
 * provider can't keep the page (or a revoke) waiting page after page. It sits
 * under the five-minute snapshot age bound so a scan that uses its whole
 * budget normally still finishes inside that bound.
 */
export const SITE_ACCESS_SCAN_TIME_BUDGET_MS = 4 * 60 * 1000;

/** Select value for "Site admin (all events)" in the Add organizer form. */
export const SITE_ADMIN_ACCESS_VALUE = "site-admin";

export const ACCESS_EVENT_ROLES = ["OWNER", "ADMIN", "REVIEWER"] as const;
export type AccessEventRole = (typeof ACCESS_EVENT_ROLES)[number];

export const ACCESS_EVENT_ROLE_LABELS: Readonly<Record<AccessEventRole, string>> = {
  OWNER: "Owner",
  ADMIN: "Admin",
  REVIEWER: "Reviewer",
};

/** One identity-provider account, reduced to what this page shows. */
export type AccessAccount = {
  id: string;
  /** Primary email for display (verified or not). */
  email: string | null;
  /** Normalized primary email, only when the provider marks it verified. */
  verifiedPrimaryEmail: string | null;
  firstName: string | null;
  lastName: string | null;
  role: string | null;
  mcpAdmin: boolean;
};

/** One ACTIVE EventMember row with its event's display fields. */
export type AccessMembership = {
  memberId: string;
  eventId: string;
  eventName: string;
  eventSlug: string;
  email: string;
  userId: string | null;
  role: AccessEventRole;
};

export type AccessPersonRow = {
  /** `user:<id>` for accounts, `email:<normalized>` for invitations. */
  key: string;
  userId: string | null;
  name: string | null;
  email: string | null;
  /** An account came back from the identity provider for this person. */
  hasAccount: boolean;
  /** A membership names a userId, but no such account was found. */
  accountMissing: boolean;
  siteAdmin: boolean;
  siteRole: string | null;
  mcpAdmin: boolean;
  memberships: AccessMembership[];
};

/**
 * Why a scan could not prove it read every account.
 * - `page-limit`: SITE_ACCESS_SCAN_MAX_PAGES full pages, no end in sight.
 * - `unverifiable-page`: a page broke a paging invariant (out of creation
 *   order, ignored the creation-time filter, or too many accounts share one
 *   creation time to page past them).
 * - `time-budget`: SITE_ACCESS_SCAN_TIME_BUDGET_MS passed before the end.
 */
export type SiteAccessScanIncompleteReason =
  | "page-limit"
  | "unverifiable-page"
  | "time-budget";

/** Serializable result of the full account scan (safe to memoize). */
export type SiteAccessScanResult = {
  status: "complete" | "incomplete";
  /** Only accounts that are site admins or have MCP access. */
  accounts: AccessAccount[];
  accountsScanned: number;
  pagesRead: number;
  /** Set when `status` is "incomplete"; absent means "page-limit". */
  incompleteReason?: SiteAccessScanIncompleteReason;
  /** Plain-language detail for "unverifiable-page". */
  incompleteDetail?: string;
};

export type SiteAccessScanSummary =
  | { status: "complete"; accountsScanned: number }
  | { status: "incomplete"; accountsScanned: number; error: string }
  | {
      status: "stale";
      reason: SiteAccessStaleReason;
      accountsScanned: number;
      /** ISO time the scan behind the shown list STARTED. */
      scannedAt: string;
      error: string;
    }
  | { status: "error"; error: string };

/**
 * Why a list is shown as stale:
 * - `refresh-failed`: the snapshot expired and the rescan threw.
 * - `scan-too-slow`: the scan succeeded more than five minutes after it started.
 * - `expired-before-render`: fresh when read, but more than five minutes old
 *   by the time the page rendered.
 */
export type SiteAccessStaleReason =
  | "refresh-failed"
  | "scan-too-slow"
  | "expired-before-render";

export function isSiteAdminRole(role: string | null | undefined): boolean {
  return role === SITE_ADMIN_ROLE;
}

/** Accounts the full scan keeps: site admins and MCP users. */
export function hasSiteLevelAccess(account: AccessAccount): boolean {
  return isSiteAdminRole(account.role) || account.mcpAdmin === true;
}

export function accountDisplayName(account: {
  firstName: string | null;
  lastName: string | null;
}): string | null {
  const name = [account.firstName, account.lastName]
    .map((part) => (typeof part === "string" ? part.trim() : ""))
    .filter(Boolean)
    .join(" ");
  return name || null;
}

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Trimmed, lowercased address when it looks like an email; else null. */
export function normalizeOrganizerEmail(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 320) return null;
  const normalized = normalizeEmailAddress(value);
  return normalized && EMAIL_SHAPE.test(normalized) ? normalized : null;
}

export const ACCESS_SEARCH_MIN_LENGTH = 2;
export const ACCESS_SEARCH_MAX_LENGTH = 100;

export function normalizeSearchQuery(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const query = value.trim().replace(/\s+/g, " ");
  if (query.length < ACCESS_SEARCH_MIN_LENGTH) return null;
  if (query.length > ACCESS_SEARCH_MAX_LENGTH) return null;
  return query;
}

/**
 * Read every page by offset until a short page proves the end was reached.
 *
 * Offset paging can skip a row when an earlier row is deleted between
 * requests, so this is only for narrow filtered lookups whose results fit on
 * one page (for example up to 100 unique email addresses). The full account
 * scan uses scanByCreatedAt instead.
 *
 * Returns `complete: false` when `maxPages` full pages were read — the caller
 * must surface that as an error. Page size is clamped to 1..500.
 */
export async function scanAllPages<T>(
  fetchPage: (offset: number, limit: number) => Promise<readonly T[]>,
  onPage: (items: readonly T[]) => void,
  options: { pageSize: number; maxPages: number }
): Promise<{ complete: boolean; itemsSeen: number; pagesRead: number }> {
  const pageSize = Math.min(
    SITE_ACCESS_SCAN_PAGE_SIZE,
    Math.max(1, Math.floor(options.pageSize))
  );
  const maxPages = Math.max(1, Math.floor(options.maxPages));
  let itemsSeen = 0;
  for (let page = 0; page < maxPages; page += 1) {
    const items = await fetchPage(page * pageSize, pageSize);
    itemsSeen += items.length;
    onPage(items);
    if (items.length < pageSize) {
      return { complete: true, itemsSeen, pagesRead: page + 1 };
    }
  }
  return { complete: false, itemsSeen, pagesRead: maxPages };
}

/** One row of a creation-ordered listing. */
export type CreatedAtPageItem = { id: string; createdAt: number };

export type CreatedAtScanOutcome =
  | { complete: true; itemsSeen: number; pagesRead: number }
  | {
      complete: false;
      itemsSeen: number;
      pagesRead: number;
      reason: SiteAccessScanIncompleteReason;
      detail: string;
    };

/**
 * Read every row in ascending creation order, paging by creation time (keyset
 * paging), never by offset.
 *
 * Request 1 has no filter. Every later request asks for rows created after
 * `cursor - 1`, where `cursor` is the newest creation time read so far. That
 * makes the boundary inclusive whether the provider treats "after" as `>` or
 * `>=`: rows created in the same millisecond as the previous page's last row
 * are read again, and ids are deduplicated.
 *
 * Why no row that exists for the whole scan can be skipped: after page k,
 * every such row created before `cursor_k` was on a page (the page was sorted
 * ascending and ended at `cursor_k`), and page k+1 starts at `cursor_k`.
 * Deleting or adding rows moves no other row's creation time, so unlike an
 * offset nothing shifts past the next page's start. A short page means fewer
 * than `limit` rows remain from the cursor onward, so the end was reached.
 *
 * Each page is checked before it is used, and the scan returns `complete:
 * false` (never a silent subset) when:
 * - a row has no numeric creation time, or rows are out of creation order;
 * - a row is older than the filter asked for (the filter was ignored);
 * - a full page does not move the cursor forward (too many rows share one
 *   creation time to page past them);
 * - `maxPages` full pages were read;
 * - more than `timeBudgetMs` passed (checked before each page after the
 *   first; default SITE_ACCESS_SCAN_TIME_BUDGET_MS). A single request already
 *   in progress is not cut off.
 *
 * Page size is clamped to 2..500 (a page of 1 could only ever re-read its
 * boundary row). `now` is injectable for tests.
 */
export async function scanByCreatedAt<T extends CreatedAtPageItem>(
  fetchPage: (request: {
    createdAtAfter: number | null;
    limit: number;
  }) => Promise<readonly T[]>,
  onItem: (item: T) => void,
  options: {
    pageSize: number;
    maxPages: number;
    timeBudgetMs?: number;
    now?: () => number;
  }
): Promise<CreatedAtScanOutcome> {
  const pageSize = Math.min(
    SITE_ACCESS_SCAN_PAGE_SIZE,
    Math.max(2, Math.floor(options.pageSize))
  );
  const maxPages = Math.max(1, Math.floor(options.maxPages));
  const timeBudgetMs = options.timeBudgetMs ?? SITE_ACCESS_SCAN_TIME_BUDGET_MS;
  const now = options.now ?? (() => Date.now());
  const startedAt = now();
  const seen = new Set<string>();
  let cursor: number | null = null;

  for (let page = 0; page < maxPages; page += 1) {
    if (page > 0 && now() - startedAt > timeBudgetMs) {
      return {
        complete: false,
        itemsSeen: seen.size,
        pagesRead: page,
        reason: "time-budget",
        detail: "Account scan exceeded its time budget",
      };
    }
    const createdAtAfter = cursor === null ? null : cursor - 1;
    const items = await fetchPage({ createdAtAfter, limit: pageSize });
    const pagesRead = page + 1;
    const unverifiable = (detail: string): CreatedAtScanOutcome => ({
      complete: false,
      itemsSeen: seen.size,
      pagesRead,
      reason: "unverifiable-page",
      detail,
    });

    if (items.length > pageSize) {
      return unverifiable(
        `a page returned ${items.length} accounts when at most ${pageSize} were requested`
      );
    }
    let previous = -Infinity;
    for (const item of items) {
      if (typeof item.createdAt !== "number" || !Number.isFinite(item.createdAt)) {
        return unverifiable("an account came back without a creation time");
      }
      if (createdAtAfter !== null && item.createdAt < createdAtAfter) {
        return unverifiable("the identity provider ignored the creation-time filter");
      }
      if (item.createdAt < previous) {
        return unverifiable("accounts came back out of creation order");
      }
      previous = item.createdAt;
    }

    for (const item of items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      onItem(item);
    }

    if (items.length < pageSize) {
      return { complete: true, itemsSeen: seen.size, pagesRead };
    }
    const last = items[items.length - 1].createdAt;
    if (cursor !== null && last <= cursor) {
      return unverifiable(
        `more than ${pageSize - 1} accounts share one creation time, so the scan couldn't page past them`
      );
    }
    cursor = last;
  }

  return {
    complete: false,
    itemsSeen: seen.size,
    pagesRead: maxPages,
    reason: "page-limit",
    detail: `stopped after ${maxPages} pages`,
  };
}

const SCAN_MAY_BE_MISSING =
  "so this list may be missing site admins or people with MCP access.";

/** User-facing summary of a scan; incomplete scans always carry an error. */
export function summarizeSiteAccessScan(
  scan: SiteAccessScanResult
): SiteAccessScanSummary {
  if (scan.status === "complete") {
    return { status: "complete", accountsScanned: scan.accountsScanned };
  }
  if (scan.incompleteReason === "unverifiable-page") {
    const detail = scan.incompleteDetail ? ` (${scan.incompleteDetail})` : "";
    return {
      status: "incomplete",
      accountsScanned: scan.accountsScanned,
      error:
        `The account scan couldn't confirm it read every account${detail}, ` +
        `${SCAN_MAY_BE_MISSING} Use Rescan accounts to retry, or search for a ` +
        "specific person to check them.",
    };
  }
  if (scan.incompleteReason === "time-budget") {
    return {
      status: "incomplete",
      accountsScanned: scan.accountsScanned,
      error:
        `Account scan exceeded its time budget after ${scan.pagesRead} pages ` +
        `(${scan.accountsScanned.toLocaleString("en-US")} accounts), ` +
        `${SCAN_MAY_BE_MISSING} Use Rescan accounts to retry, or search for a ` +
        "specific person to check them.",
    };
  }
  return {
    status: "incomplete",
    accountsScanned: scan.accountsScanned,
    error:
      `The account scan stopped at its safety limit (${scan.pagesRead} pages, ` +
      `${scan.accountsScanned.toLocaleString("en-US")} accounts) before reaching ` +
      `the end, ${SCAN_MAY_BE_MISSING} Search for a specific person to check them.`,
  };
}

/** "Sep 12, 2026, 3:04 PM UTC" — explicit zone, same on every server. */
export function formatSiteAccessScanTime(scannedAt: number): string {
  const time = new Date(scannedAt).toLocaleString("en-US", {
    timeZone: "UTC",
    dateStyle: "medium",
    timeStyle: "short",
  });
  return `${time} UTC`;
}

function refreshFailureReason(error: unknown): string {
  const message =
    error instanceof Error ? error.message.trim().replace(/[.\s]+$/, "") : "";
  if (!message) return "unknown error";
  return message.length > 200 ? `${message.slice(0, 199)}…` : message;
}

/**
 * The last snapshot is older than the age bound and a fresh scan failed:
 * show it, but say how old it is and why it wasn't refreshed.
 */
export function summarizeStaleSiteAccessScan(
  scan: SiteAccessScanResult,
  scannedAt: number,
  error: unknown
): SiteAccessScanSummary {
  let message =
    `Showing access as of ${formatSiteAccessScanTime(scannedAt)}. Refreshing the ` +
    `account list failed: ${refreshFailureReason(error)}. Use Rescan accounts to retry.`;
  const earlier = summarizeSiteAccessScan(scan);
  if (earlier.status === "incomplete") {
    message += ` That earlier scan was also incomplete: ${earlier.error}`;
  }
  return {
    status: "stale",
    reason: "refresh-failed",
    accountsScanned: scan.accountsScanned,
    scannedAt: new Date(scannedAt).toISOString(),
    error: message,
  };
}

export const SLOW_SITE_ACCESS_SCAN_WARNING =
  "This account scan took longer than 5 minutes, so access may have changed " +
  "while it ran. Use Rescan accounts to check again.";

/**
 * The scan finished, but more than the five-minute age bound passed between
 * its start and its result. Accounts read early may have changed since, so the
 * list is shown as stale, never as complete.
 */
export function summarizeSlowSiteAccessScan(
  scan: SiteAccessScanResult,
  scannedAt: number
): SiteAccessScanSummary {
  let message = SLOW_SITE_ACCESS_SCAN_WARNING;
  const earlier = summarizeSiteAccessScan(scan);
  if (earlier.status === "incomplete") {
    message += ` That scan was also incomplete: ${earlier.error}`;
  }
  return {
    status: "stale",
    reason: "scan-too-slow",
    accountsScanned: scan.accountsScanned,
    scannedAt: new Date(scannedAt).toISOString(),
    error: message,
  };
}

export const EXPIRED_SITE_ACCESS_LIST_WARNING =
  "This account list is more than 5 minutes old, so access may have changed. " +
  "Use Rescan accounts to check again.";

/**
 * The last freshness check, run at render time (#2015 review, round 3).
 *
 * The snapshot decides freshness when it is read, but the loader and the page
 * still await other reads after that. So, after the last await, a `complete`
 * summary whose scan STARTED more than `maxAgeMs` before `now` is downgraded
 * to stale (`expired-before-render`) and is never shown as complete. A scan
 * start in the future (the clock moved back) counts as expired, as in the
 * snapshot store. Summaries that are already stale, incomplete, or an error
 * come back unchanged (the same object). This never rescans.
 */
export function finalizeFreshness(
  summary: SiteAccessScanSummary,
  scannedAt: number,
  now: number,
  maxAgeMs: number = SITE_ACCESS_SNAPSHOT_MAX_AGE_MS
): SiteAccessScanSummary {
  if (summary.status !== "complete") return summary;
  const age = now - scannedAt;
  if (age >= 0 && age <= maxAgeMs) return summary;
  return {
    status: "stale",
    reason: "expired-before-render",
    accountsScanned: summary.accountsScanned,
    scannedAt: new Date(scannedAt).toISOString(),
    error: EXPIRED_SITE_ACCESS_LIST_WARNING,
  };
}

function emptyRow(key: string): AccessPersonRow {
  return {
    key,
    userId: null,
    name: null,
    email: null,
    hasAccount: false,
    accountMissing: false,
    siteAdmin: false,
    siteRole: null,
    mcpAdmin: false,
    memberships: [],
  };
}

function accountRow(account: AccessAccount): AccessPersonRow {
  return {
    ...emptyRow(`user:${account.id}`),
    userId: account.id,
    name: accountDisplayName(account),
    email: account.email,
    hasAccount: true,
    siteAdmin: isSiteAdminRole(account.role),
    siteRole: account.role,
    mcpAdmin: account.mcpAdmin === true,
  };
}

/**
 * The key an event membership is grouped by: its normalized email, or the
 * trimmed raw value when it isn't a well-formed address. Anything that has to
 * find the same rows the page shows (deleting an invitation-only row) uses
 * this, so the two can't drift.
 */
export function accessEmailKey(email: string): string {
  return normalizeEmailAddress(email) ?? email.trim();
}

/**
 * One row per person: every account passed in, plus every membership placed
 * on its account (by userId, then by unique verified primary email) or on an
 * invitation row keyed by normalized email.
 */
export function groupAccess(
  accounts: readonly AccessAccount[],
  memberships: readonly AccessMembership[]
): AccessPersonRow[] {
  const accountsById = new Map<string, AccessAccount>();
  for (const account of accounts) {
    accountsById.set(account.id, account);
  }

  const ownersByEmail = new Map<string, string[]>();
  for (const account of accountsById.values()) {
    const email = normalizeEmailAddress(account.verifiedPrimaryEmail);
    if (!email) continue;
    const owners = ownersByEmail.get(email) ?? [];
    owners.push(account.id);
    ownersByEmail.set(email, owners);
  }

  const rows = new Map<string, AccessPersonRow>();
  for (const account of accountsById.values()) {
    rows.set(`user:${account.id}`, accountRow(account));
  }

  for (const membership of memberships) {
    const normalizedEmail = accessEmailKey(membership.email);
    let row: AccessPersonRow | undefined;

    if (membership.userId) {
      const key = `user:${membership.userId}`;
      row = rows.get(key);
      if (!row) {
        row = {
          ...emptyRow(key),
          userId: membership.userId,
          email: normalizedEmail,
          accountMissing: true,
        };
        rows.set(key, row);
      }
    } else {
      const owners = ownersByEmail.get(normalizedEmail) ?? [];
      if (owners.length === 1) {
        row = rows.get(`user:${owners[0]}`);
      }
      if (!row) {
        const key = `email:${normalizedEmail}`;
        row = rows.get(key);
        if (!row) {
          row = { ...emptyRow(key), email: normalizedEmail };
          rows.set(key, row);
        }
      }
    }

    row.memberships.push(membership);
  }

  for (const row of rows.values()) {
    row.memberships.sort(
      (a, b) =>
        a.eventName.localeCompare(b.eventName, "en", { sensitivity: "base" }) ||
        a.eventId.localeCompare(b.eventId)
    );
  }
  return [...rows.values()];
}

export function hasAnyAccess(row: AccessPersonRow): boolean {
  return row.siteAdmin || row.mcpAdmin || row.memberships.length > 0;
}

function sortLabel(row: AccessPersonRow): string {
  return (row.name ?? row.email ?? row.userId ?? "").toLocaleLowerCase("en");
}

/** Site admins first, then by name (or email when there is no name). */
export function sortAccessRows(rows: readonly AccessPersonRow[]): AccessPersonRow[] {
  return [...rows].sort((a, b) => {
    if (a.siteAdmin !== b.siteAdmin) return a.siteAdmin ? -1 : 1;
    return (
      sortLabel(a).localeCompare(sortLabel(b), "en") ||
      (a.email ?? "").localeCompare(b.email ?? "") ||
      a.key.localeCompare(b.key)
    );
  });
}

/** "People with access": the union, filtered to rows that hold any access. */
export function buildPeopleWithAccess(
  accounts: readonly AccessAccount[],
  memberships: readonly AccessMembership[]
): AccessPersonRow[] {
  return sortAccessRows(groupAccess(accounts, memberships).filter(hasAnyAccess));
}

/** Search results keep the provider's order and show each match's access. */
export function buildSearchRows(
  accounts: readonly AccessAccount[],
  memberships: readonly AccessMembership[]
): AccessPersonRow[] {
  const rows = new Map(
    groupAccess(accounts, memberships).map((row) => [row.key, row])
  );
  const seen = new Set<string>();
  const ordered: AccessPersonRow[] = [];
  for (const account of accounts) {
    const key = `user:${account.id}`;
    const row = rows.get(key);
    if (row && !seen.has(key)) {
      seen.add(key);
      ordered.push(row);
    }
  }
  return ordered;
}

export type AccessChoice =
  | { kind: "site-admin" }
  | { kind: "event"; eventId: string; role: AccessEventRole };

export function encodeEventAccessChoice(eventId: string, role: AccessEventRole): string {
  return `event:${eventId}:${role}`;
}

const EVENT_ID_SHAPE = /^[A-Za-z0-9_-]{1,64}$/;

export function isAccessEventRole(value: unknown): value is AccessEventRole {
  return (
    typeof value === "string" &&
    (ACCESS_EVENT_ROLES as readonly string[]).includes(value)
  );
}

export function parseAccessChoice(value: unknown): AccessChoice | null {
  if (value === SITE_ADMIN_ACCESS_VALUE) return { kind: "site-admin" };
  if (typeof value !== "string") return null;
  const parts = value.split(":");
  if (parts.length !== 3 || parts[0] !== "event") return null;
  const [, eventId, role] = parts;
  if (!EVENT_ID_SHAPE.test(eventId) || !isAccessEventRole(role)) return null;
  return { kind: "event", eventId, role };
}

/** Refuse removing your own site admin. Null when allowed. */
export function selfSiteAdminRevocationError(
  actorId: string | null | undefined,
  targetUserId: string
): string | null {
  if (!actorId) {
    return "Couldn't confirm who is signed in, so nothing was changed.";
  }
  if (actorId === targetUserId) {
    return "You can't remove your own site admin access. Ask another site admin to do it.";
  }
  return null;
}

/**
 * Refuse removing the last remaining site admin. `currentAdminIds` must come
 * from a COMPLETE, fresh scan. Null when allowed.
 */
export function lastSiteAdminRevocationError(
  targetUserId: string,
  currentAdminIds: readonly string[]
): string | null {
  if (!currentAdminIds.includes(targetUserId)) {
    return "That account isn't a site admin.";
  }
  const remaining = currentAdminIds.filter((id) => id !== targetUserId);
  if (remaining.length === 0) {
    return "They're the last site admin. Make someone else a site admin first.";
  }
  return null;
}
