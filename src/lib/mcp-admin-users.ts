/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Keep Clerk account administration behind this allowlisted adapter, scanning all pages for
 * site-admin role or mcpAdmin metadata because server-side metadata filters are unavailable. Report
 * incomplete scans and deep-merge only the metadata key being changed so unrelated access flags
 * survive.
 */

import { logError } from "@/lib/logger";
import { createClerkClient } from "@clerk/backend";
import { asPublicMetadata, isMcpAdminEnabled } from "./mcp-admin-metadata";
import { isClerkConfigured } from "./auth";
import { normalizeEmailAddress } from "./identity/verified-emails";
import {
  SITE_ACCESS_SCAN_MAX_PAGES,
  SITE_ACCESS_SCAN_PAGE_SIZE,
  SITE_ADMIN_ROLE,
  hasSiteLevelAccess,
  scanAllPages,
  scanByCreatedAt,
  type AccessAccount,
  type SiteAccessScanResult,
} from "./access-directory";

type ClerkUserShape = {
  id: string;
  firstName: string | null;
  lastName: string | null;
  emailAddresses: {
    id: string;
    emailAddress: string;
    verification?: { status?: string | null } | null;
  }[];
  primaryEmailAddressId: string | null;
  publicMetadata: unknown;
};

export type AccessAccountWriteResult =
  | {
      ok: true;
      account: AccessAccount;
      previousRole: string | null;
      /** setUserMcpAdmin only: whether MCP access was on just before this call. */
      previousMcpAdmin?: boolean;
    }
  | {
      ok: false;
      error: string;
      /**
       * Why it failed, for callers to branch on (never the message):
       * "write-failed" is the only one where the write may have landed;
       * "rejected" means Clerk refused the request outright, so it can't have;
       * "deadline" means the caller's `writeBy` passed before anything was sent.
       */
      reason: "not-configured" | "invalid" | "read-failed" | "write-failed" | "rejected" | "deadline";
    };

/**
 * Shown when Clerk rejects a metadata write. Local errors ("Clerk is not
 * configured.") are returned as they are, since retrying can't fix them.
 */
export const ACCOUNT_WRITE_FAILED = "The account service didn't accept the change.";
/** Clerk rate-limited the write (HTTP 429), so it was not applied. */
export const ACCOUNT_WRITE_RATE_LIMITED =
  "The account service is busy and refused the change, so nothing was changed. Try again in a minute.";

/**
 * A failed metadata write. Clerk's 429 rejects the request before it is
 * applied, so that one is definitive; any other failure, including a lost
 * response, may still have landed.
 */
function writeFailure(err: unknown): Extract<AccessAccountWriteResult, { ok: false }> {
  const status = typeof err === "object" && err !== null ? (err as { status?: unknown }).status : undefined;
  // A 4xx is Clerk refusing the request, so the write did not land. 408 is the
  // exception: the request may have been processed before the timeout.
  const rejected =
    typeof status === "number" && status >= 400 && status < 500 && status !== 408;
  if (status === 429) return { ok: false, error: ACCOUNT_WRITE_RATE_LIMITED, reason: "rejected" };
  return rejected
    ? { ok: false, error: ACCOUNT_WRITE_FAILED, reason: "rejected" }
    : { ok: false, error: ACCOUNT_WRITE_FAILED, reason: "write-failed" };
}
/** The account couldn't be read before writing, so no write was sent. */
export const ACCOUNT_READ_FAILED = "Couldn't read that account, so nothing was changed.";

/** Read the account a write starts from; null when the read failed (nothing sent). */
async function readBeforeWrite(
  clerk: ReturnType<typeof clerkClient>,
  userId: string,
  scope: string
): Promise<AccessAccount | null> {
  try {
    return toAccessAccount(await clerk.users.getUser(userId));
  } catch (err) {
    logError(`${scope} read failed`, err, { scope: "mcp-admin-users" });
    return null;
  }
}

/** Clerk accepts up to 100 ids or emails per list filter. */
const LOOKUP_BATCH_SIZE = 100;
/** Pages read per email batch before the lookup fails closed. */
const EMAIL_LOOKUP_MAX_PAGES = 5;
export const ACCESS_SEARCH_RESULT_LIMIT = 20;

function clerkClient() {
  return createClerkClient({
    secretKey: process.env.CLERK_SECRET_KEY!,
  });
}

function assertClerkConfigured(): void {
  if (!isClerkConfigured) {
    throw new Error("Clerk is not configured.");
  }
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const batches: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    batches.push(items.slice(index, index + size));
  }
  return batches;
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { status?: unknown }).status === 404
  );
}

/** Reduce a Clerk user to the fields Users & roles shows. */
export function toAccessAccount(user: ClerkUserShape): AccessAccount {
  const meta = asPublicMetadata(user.publicMetadata);
  const primary =
    user.emailAddresses.find((email) => email.id === user.primaryEmailAddressId) ??
    null;
  return {
    id: user.id,
    email: primary?.emailAddress ?? user.emailAddresses[0]?.emailAddress ?? null,
    verifiedPrimaryEmail:
      primary?.verification?.status === "verified"
        ? normalizeEmailAddress(primary.emailAddress)
        : null,
    firstName: user.firstName ?? null,
    lastName: user.lastName ?? null,
    role: typeof meta.role === "string" && meta.role.length > 0 ? meta.role : null,
    mcpAdmin: isMcpAdminEnabled(meta),
  };
}

/**
 * Scan accounts by creation-time cursor with a one-millisecond overlap so additions or deletions
 * cannot shift unread accounts past an offset boundary. Report incomplete results for broken
 * pagination, page limits, or time-budget exhaustion, and propagate Clerk failures instead of
 * returning a silent subset.
 */
export async function scanSiteAccessAccounts(
  options: {
    pageSize?: number;
    maxPages?: number;
    timeBudgetMs?: number;
    now?: () => number;
  } = {}
): Promise<SiteAccessScanResult> {
  assertClerkConfigured();
  const clerk = clerkClient();
  const found = new Map<string, AccessAccount>();

  const outcome = await scanByCreatedAt(
    async ({ createdAtAfter, limit }) => {
      const { data } = await clerk.users.getUserList({
        limit,
        orderBy: "+created_at",
        ...(createdAtAfter === null ? {} : { createdAtAfter }),
      });
      return data;
    },
    (user) => {
      const account = toAccessAccount(user);
      if (hasSiteLevelAccess(account)) {
        found.set(account.id, account);
      }
    },
    {
      pageSize: options.pageSize ?? SITE_ACCESS_SCAN_PAGE_SIZE,
      maxPages: options.maxPages ?? SITE_ACCESS_SCAN_MAX_PAGES,
      timeBudgetMs: options.timeBudgetMs,
      now: options.now,
    }
  );

  if (outcome.complete) {
    return {
      status: "complete",
      accounts: [...found.values()],
      accountsScanned: outcome.itemsSeen,
      pagesRead: outcome.pagesRead,
    };
  }
  return {
    status: "incomplete",
    accounts: [...found.values()],
    accountsScanned: outcome.itemsSeen,
    pagesRead: outcome.pagesRead,
    incompleteReason: outcome.reason,
    incompleteDetail: outcome.detail,
  };
}

/** Accounts for EventMember userIds, 100 ids per request. */
export async function lookupAccessAccountsByIds(
  userIds: readonly string[]
): Promise<AccessAccount[]> {
  const ids = [
    ...new Set(userIds.filter((id) => typeof id === "string" && id.length > 0)),
  ];
  if (ids.length === 0) return [];
  assertClerkConfigured();
  const clerk = clerkClient();
  const accounts: AccessAccount[] = [];
  for (const batch of chunk(ids, LOOKUP_BATCH_SIZE)) {
    const { data } = await clerk.users.getUserList({
      userId: batch,
      limit: LOOKUP_BATCH_SIZE,
    });
    accounts.push(...data.map(toAccessAccount));
  }
  return accounts;
}

/**
 * Accounts that carry any of these addresses. Clerk's filter only narrows the
 * list; access-directory decides a match by literal verified-primary equality.
 */
export async function lookupAccessAccountsByEmails(
  emails: readonly string[]
): Promise<AccessAccount[]> {
  const normalized = [
    ...new Set(
      emails
        .map((email) => normalizeEmailAddress(email))
        .filter((email): email is string => Boolean(email))
    ),
  ];
  if (normalized.length === 0) return [];
  assertClerkConfigured();
  const clerk = clerkClient();
  const accounts = new Map<string, AccessAccount>();
  for (const batch of chunk(normalized, LOOKUP_BATCH_SIZE)) {
    const { complete } = await scanAllPages(
      async (offset, limit) => {
        const { data } = await clerk.users.getUserList({
          emailAddress: batch,
          limit,
          offset,
        });
        return data;
      },
      (users) => {
        for (const user of users) accounts.set(user.id, toAccessAccount(user));
      },
      { pageSize: SITE_ACCESS_SCAN_PAGE_SIZE, maxPages: EMAIL_LOOKUP_MAX_PAGES }
    );
    if (!complete) {
      throw new Error("Too many accounts match these team emails to check them all.");
    }
  }
  return [...accounts.values()];
}

/** Clerk's partial-match search across email, name, username, and id. */
export async function searchAccessAccounts(
  query: string,
  limit = ACCESS_SEARCH_RESULT_LIMIT
): Promise<AccessAccount[]> {
  assertClerkConfigured();
  const { data } = await clerkClient().users.getUserList({
    query,
    limit: Math.min(Math.max(1, Math.floor(limit)), LOOKUP_BATCH_SIZE),
  });
  return data.map(toAccessAccount);
}

/** One account by id; null when Clerk says it doesn't exist. */
export async function getAccessAccount(userId: string): Promise<AccessAccount | null> {
  assertClerkConfigured();
  try {
    return toAccessAccount(await clerkClient().users.getUser(userId));
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

/**
 * Grant (`role: "admin"`) or revoke site admin. Revoking only ever clears the
 * admin role; a different role this page did not set is left alone.
 *
 * `writeBy` (epoch ms) is checked after the account read, immediately before
 * the write: once it has passed, nothing is sent (reason "deadline"). The
 * serialized revocation uses it so a request that stalled on that read can't
 * write after its lease could have been taken over.
 */
export async function setUserSiteAdmin(
  userId: string,
  enabled: boolean,
  options: { writeBy?: number } = {}
): Promise<AccessAccountWriteResult> {
  if (!isClerkConfigured) {
    return { ok: false, error: "Clerk is not configured.", reason: "not-configured" };
  }
  if (!userId || typeof userId !== "string") {
    return { ok: false, error: "userId is required.", reason: "invalid" };
  }

  try {
    const clerk = clerkClient();
    const before = await readBeforeWrite(clerk, userId, "Clerk site admin update");
    if (!before) return { ok: false, error: ACCOUNT_READ_FAILED, reason: "read-failed" };
    if (!enabled && before.role !== SITE_ADMIN_ROLE) {
      return { ok: true, account: before, previousRole: before.role };
    }
    if (options.writeBy !== undefined && Date.now() > options.writeBy) {
      return { ok: false, error: "The change took too long to start, so nothing was sent.", reason: "deadline" };
    }
    // Merge-only update: send just `role` (null deletes it). mcpAdmin and every
    // other publicMetadata key are preserved by Clerk's deep merge.
    const updated = await clerk.users.updateUserMetadata(userId, {
      publicMetadata: { role: enabled ? SITE_ADMIN_ROLE : null },
    });
    return {
      ok: true,
      account: toAccessAccount(updated),
      previousRole: before.role,
    };
  } catch (err) {
    // The provider's message goes to the log, never to the page (AGENTS.md).
    logError("Clerk site admin update failed", err, { scope: "mcp-admin-users" });
    return writeFailure(err);
  }
}

export async function setUserMcpAdmin(
  userId: string,
  enabled: boolean
): Promise<AccessAccountWriteResult> {
  if (!isClerkConfigured) {
    return { ok: false, error: "Clerk is not configured.", reason: "not-configured" };
  }
  if (!userId || typeof userId !== "string") {
    return { ok: false, error: "userId is required.", reason: "invalid" };
  }

  try {
    const clerk = clerkClient();
    // previousMcpAdmin is only used when turning access off, so turning it on
    // skips the read: one Clerk call, and a failed read cannot block the grant.
    let previousMcpAdmin: boolean | undefined;
    if (!enabled) {
      // Read first, as setUserSiteAdmin does, so callers audit and report only
      // a real change (previousMcpAdmin).
      const before = await readBeforeWrite(clerk, userId, "Clerk MCP access update");
      if (!before) return { ok: false, error: ACCOUNT_READ_FAILED, reason: "read-failed" };
      previousMcpAdmin = before.mcpAdmin === true;
    }
    // Always write, even when the read showed the flag already off: a grant
    // that lands after that read must not survive a reported turn-off.
    // Merge-only update: set true, or null to remove (Clerk treats null as delete).
    // Other publicMetadata keys (role, etc.) are preserved.
    const updated = await clerk.users.updateUserMetadata(userId, {
      publicMetadata: enabled ? { mcpAdmin: true } : { mcpAdmin: null },
    });
    const account = toAccessAccount(updated);
    // The write's own result is the state now; a turn-off that doesn't show
    // as off is not reported as done.
    if (!enabled && account.mcpAdmin === true) {
      return { ok: false, error: ACCOUNT_WRITE_FAILED, reason: "write-failed" };
    }
    return { ok: true, account, previousRole: account.role, previousMcpAdmin };
  } catch (err) {
    logError("Clerk MCP access update failed", err, { scope: "mcp-admin-users" });
    return writeFailure(err);
  }
}
