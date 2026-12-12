/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import "server-only";

import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { verifiedEmailMatchIdsSql } from "@/lib/identity/verified-email-match";
import { normalizeEmailAddress } from "@/lib/identity/verified-emails";
import { logError } from "@/lib/logger";
import {
  buildPeopleWithAccess,
  buildSearchRows,
  finalizeFreshness,
  isAccessEventRole,
  summarizeSiteAccessScan,
  summarizeSlowSiteAccessScan,
  summarizeStaleSiteAccessScan,
  type AccessAccount,
  type AccessMembership,
  type AccessPersonRow,
  type SiteAccessScanResult,
  type SiteAccessScanSummary,
} from "@/lib/access-directory";
import { createSiteAccessSnapshotStore } from "@/lib/access-directory-snapshot";
import {
  lookupAccessAccountsByEmails,
  lookupAccessAccountsByIds,
  scanSiteAccessAccounts,
  searchAccessAccounts,
} from "@/lib/mcp-admin-users";

/**
 * Server loaders for Site Admin → Users & roles.
 *
 * The full Clerk scan (every account page, ~8 pages for ~3,660 accounts) is
 * held in a per-instance snapshot with a hard five-minute age bound
 * (access-directory-snapshot.ts). An older snapshot is never shown silently:
 * the page awaits a fresh scan first, and if that scan fails it shows the old
 * snapshot with a visible "as of" warning. A scan that succeeds but took more
 * than five minutes from its start is shown with a stale warning, never as
 * complete. Every display path (first render, the re-render after a write,
 * and Rescan accounts) reads through this one snapshot. Every write from the
 * page, and Rescan accounts, invalidates the snapshot. The snapshot is for DISPLAY
 * only — revoking a site admin re-scans before the last-admin check.
 *
 * Freshness is re-checked at render time, not only when the snapshot is read:
 * the loader and the page await other reads afterwards (event memberships,
 * member account lookups, the events list). `finalizeAccessDirectoryFreshness`
 * runs at the end of `loadAccessDirectory()` and again in the page after its
 * last await, so a scan whose START is more than five minutes old by then is
 * shown as stale (`expired-before-render`), never as complete.
 *
 * Event memberships are read fresh from the database on every render, and
 * the accounts they point at are looked up by id / email (1–2 requests).
 */

export type AccessDirectory = {
  rows: AccessPersonRow[];
  scan: SiteAccessScanSummary;
  /**
   * Epoch ms when the scan behind `scan` STARTED. Null only when no scan or
   * earlier snapshot could be read (`scan.status === "error"`).
   */
  scannedAt: number | null;
  /** Set when member account lookups failed, so "not signed in" may be wrong. */
  lookupError: string | null;
};

const siteAccessSnapshots = createSiteAccessSnapshotStore({
  scan: () => scanSiteAccessAccounts(),
});

async function readSiteAccessScan(): Promise<{
  result: SiteAccessScanResult | null;
  summary: SiteAccessScanSummary;
  scannedAt: number | null;
}> {
  const read = await siteAccessSnapshots.read();
  if (read.kind === "fresh") {
    return {
      result: read.result,
      summary: summarizeSiteAccessScan(read.result),
      scannedAt: read.scannedAt,
    };
  }
  if (read.kind === "stale" && read.reason === "scan-too-slow") {
    logError("Users & roles account scan outlived the freshness bound", undefined, {
      scope: "users-and-roles",
      scanStartedAt: new Date(read.scannedAt).toISOString(),
    });
    return {
      result: read.result,
      summary: summarizeSlowSiteAccessScan(read.result, read.scannedAt),
      scannedAt: read.scannedAt,
    };
  }

  logError("Users & roles account scan failed", read.error, {
    scope: "users-and-roles",
    servedStaleSnapshot: read.kind === "stale",
  });
  if (read.kind === "stale") {
    return {
      result: read.result,
      summary: summarizeStaleSiteAccessScan(read.result, read.scannedAt, read.error),
      scannedAt: read.scannedAt,
    };
  }
  const detail = read.error instanceof Error ? ` (${read.error.message})` : "";
  return {
    result: null,
    summary: {
      status: "error",
      error:
        `Couldn't read site admins and MCP access from the identity provider${detail}. ` +
        "People whose only access is site admin or MCP are missing from this list.",
    },
    scannedAt: null,
  };
}

const ACCESS_MEMBERSHIP_SELECT = {
  id: true,
  eventId: true,
  email: true,
  userId: true,
  role: true,
  event: { select: { name: true, slug: true } },
} as const;

function toAccessMemberships(
  rows: ReadonlyArray<{
    id: string;
    eventId: string;
    email: string;
    userId: string | null;
    role: string;
    event: { name: string; slug: string };
  }>
): AccessMembership[] {
  const memberships: AccessMembership[] = [];
  for (const row of rows) {
    if (!isAccessEventRole(row.role)) continue;
    memberships.push({
      memberId: row.id,
      eventId: row.eventId,
      eventName: row.event.name,
      eventSlug: row.event.slug,
      email: row.email,
      userId: row.userId,
      role: row.role,
    });
  }
  return memberships;
}

/** Every ACTIVE EventMember across all events, with event display fields. */
export async function listActiveAccessMemberships(): Promise<AccessMembership[]> {
  const rows = await prisma.eventMember.findMany({
    where: { status: "ACTIVE" },
    orderBy: { createdAt: "asc" },
    select: ACCESS_MEMBERSHIP_SELECT,
  });
  return toAccessMemberships(rows);
}

/**
 * ACTIVE memberships for one person: rows carrying `userId`, plus rows whose
 * stored email equals one of `emails` after trimming and lowercasing both
 * sides. The email comparison is literal (verified-email-match.ts), never
 * Prisma's ILIKE-backed case-insensitive filter, so `_` and `%` are not
 * wildcards. Callers still decide which of these rows are theirs.
 */
export async function listActiveAccessMembershipsFor(input: {
  userId: string | null;
  emails: readonly string[];
}): Promise<AccessMembership[]> {
  const keys = [
    ...new Set(
      input.emails
        .map((email) => normalizeEmailAddress(email) ?? email.trim().toLowerCase())
        .filter((email) => email.length > 0)
    ),
  ];
  const emailIds =
    keys.length > 0
      ? (
          await prisma.$queryRaw<Array<{ id: string }>>(
            verifiedEmailMatchIdsSql("eventMember", keys)
          )
        ).map((row) => row.id)
      : [];
  const or: Prisma.EventMemberWhereInput[] = [];
  if (input.userId) or.push({ userId: input.userId });
  if (emailIds.length > 0) or.push({ id: { in: emailIds } });
  if (or.length === 0) return [];
  const rows = await prisma.eventMember.findMany({
    where: { status: "ACTIVE", OR: or },
    orderBy: { createdAt: "asc" },
    select: ACCESS_MEMBERSHIP_SELECT,
  });
  return toAccessMemberships(rows);
}

/** "People with access": age-bounded admin/MCP snapshot ∪ fresh event memberships. */
export async function loadAccessDirectory(): Promise<AccessDirectory> {
  const [scan, memberships] = await Promise.all([
    readSiteAccessScan(),
    listActiveAccessMemberships(),
  ]);

  const accounts = new Map<string, AccessAccount>();
  for (const account of scan.result?.accounts ?? []) {
    accounts.set(account.id, account);
  }

  let lookupError: string | null = null;
  try {
    const userIds = memberships
      .map((membership) => membership.userId)
      .filter((id): id is string => Boolean(id));
    const invitedEmails = memberships
      .filter((membership) => !membership.userId)
      .map((membership) => membership.email);
    const [byId, byEmail] = await Promise.all([
      lookupAccessAccountsByIds(userIds),
      lookupAccessAccountsByEmails(invitedEmails),
    ]);
    // Fresh lookups win over the snapshot for the same account.
    for (const account of [...byId, ...byEmail]) {
      accounts.set(account.id, account);
    }
  } catch (error) {
    logError("Users & roles member account lookup failed", error, {
      scope: "users-and-roles",
    });
    lookupError =
      "Couldn't look up accounts for event team members, so some people may " +
      "show as not signed in yet. Reload to try again.";
  }

  // After every awaited read above (the membership query can settle after the
  // snapshot read, and the account lookups run after both): re-check the bound
  // against the clock now. The page checks again after its own last await.
  return finalizeAccessDirectoryFreshness({
    rows: buildPeopleWithAccess([...accounts.values()], memberships),
    scan: scan.summary,
    scannedAt: scan.scannedAt,
    lookupError,
  });
}

/**
 * Re-check the five-minute bound at this moment. Call it after the last await
 * before rendering: a complete list whose scan STARTED more than five minutes
 * ago comes back stale (`expired-before-render`), so the page shows the
 * warning and never "checked across all". Never rescans, so render time stays
 * bounded; Rescan accounts is the way to get a current list.
 */
export function finalizeAccessDirectoryFreshness(
  directory: AccessDirectory,
  now: number = Date.now()
): AccessDirectory {
  if (directory.scannedAt === null) return directory;
  const scan = finalizeFreshness(directory.scan, directory.scannedAt, now);
  if (scan === directory.scan) return directory;
  logError("Users & roles account list expired before render", undefined, {
    scope: "users-and-roles",
    scanStartedAt: new Date(directory.scannedAt).toISOString(),
  });
  return { ...directory, scan };
}

/** Search any account by email or name and show its current access. */
export async function searchAccessDirectory(query: string): Promise<AccessPersonRow[]> {
  const [accounts, memberships] = await Promise.all([
    searchAccessAccounts(query),
    listActiveAccessMemberships(),
  ]);
  return buildSearchRows(accounts, memberships);
}

/**
 * Invalidate the account snapshot after a write or Rescan accounts, so the
 * next render (the Server Action's own re-render included) scans again.
 */
export function invalidateSiteAccessCache(): void {
  siteAccessSnapshots.invalidate();
}

/** Tests only: drop the snapshot and its stale fallback. */
export function resetSiteAccessSnapshotForTests(): void {
  siteAccessSnapshots.reset();
}
