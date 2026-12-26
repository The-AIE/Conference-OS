/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { SITE_ADMIN_ROLE, type AccessAccount } from "@/lib/access-directory";
import { hashIdempotencyPayload, prismaIdempotencyStore } from "@/lib/idempotency";
import { logError } from "@/lib/logger";
import { getAccessAccount, setUserSiteAdmin } from "@/lib/mcp-admin-users";

/**
 * One lease row in the claim ledger (IdempotencyClaim) for every site-admin
 * revocation made from Users & roles. It is committed on its own, not inside
 * a transaction, so no transaction timeout can release it while a Clerk
 * write is still in flight.
 */
const LEASE_SCOPE = "users-and-roles.site-admin-revocation";
const LEASE_KEY = "lease";
/**
 * An unreleased lease blocks other revocations this long, then can be taken
 * over. This rests on an assumption, not a guarantee: that a Clerk metadata
 * write from a request that died has landed or failed within 15 minutes. It
 * is far longer than any request here can run, but Clerk offers no
 * conditional write or documented bound on when an accepted write applies,
 * so a write still in flight after takeover could land late. The guide's known limits say so too.
 */
export const REVOCATION_LEASE_TTL_MS = 15 * 60 * 1000;
/**
 * A holder sends its Clerk write only while its lease is younger than this,
 * checked before the target read and again after it, immediately before the
 * write (setUserSiteAdmin's `writeBy`). A request that stalled after taking
 * the lease gives up instead of writing after another request may have taken
 * the lease over. This narrows the gap the TTL assumption covers to a write
 * already sent; it can't close it, because Clerk has no conditional write.
 */
export const REVOCATION_WRITE_DEADLINE_MS = 60 * 1000;
const TOO_SLOW = "This change took too long to start, so nothing was changed. Try again.";
/** How long a revocation waits for one already running to finish. */
const LEASE_WAIT_MS = 5_000;
const LEASE_POLL_MS = 250;

type Lease = { id: string; claimedAt: Date };

export type SerializedRevocation =
  | { ok: true; account: AccessAccount; previousRole: string | null }
  | { ok: false; error: string; outcome: "refused" | "unknown" };

/**
 * Clear site admin from `userId` for `actorId`, one revocation at a time.
 * Clerk holds the role, so no database transaction can cover the
 * write; instead every Users & roles revocation must hold the lease while it
 * re-checks the actor and writes.
 *
 * Holding the lease, the actor is re-read and must still be a site admin.
 * The actor is never the target (the self check runs first), so each
 * revocation leaves its own actor an admin and none can leave zero. Two
 * admins revoking each other take turns; the second finds its actor revoked
 * and changes nothing.
 *
 * The lease is released only once the outcome is known. A Clerk failure is
 * settled by re-reading the target; when that fails too, the outcome is
 * unknown and the lease stays until it expires, so no other revocation can
 * run while a late write might still land.
 */
export async function revokeSiteAdminSerialized(input: {
  actorId: string | null;
  userId: string;
}): Promise<SerializedRevocation> {
  let lease: Lease | null;
  try {
    lease = await acquireLease(hashIdempotencyPayload({ actorId: input.actorId, userId: input.userId }));
  } catch (error) {
    logError("Users & roles revocation lease failed", error, { scope: "users-and-roles" });
    return refused("Couldn't start the change, so nothing was changed. Try again.");
  }
  if (!lease) {
    return refused(
      "Another site admin change is still running or couldn't be confirmed, so nothing was changed. If an earlier change couldn't be confirmed, an operator must check the outcome and release its lease; otherwise try again in a few minutes."
    );
  }

  // Mark the lease unknown before Clerk is called: if the write's outcome is
  // never confirmed (including a crash mid-write), no TTL takeover follows.
  // A confirmed or refused outcome releases it below.
  if (!(await markLeaseUnknown(lease, input))) {
    await releaseLease(lease);
    return refused("Couldn't start the change, so nothing was changed. Try again.");
  }

  let result: SerializedRevocation;
  try {
    result = await revokeHoldingLease(input, lease);
  } catch (error) {
    logError("Users & roles revocation failed", error, { scope: "users-and-roles" });
    result = unknown();
  }
  if (result.ok || result.outcome === "refused") await releaseLease(lease);
  return result;
}

async function revokeHoldingLease(
  input: { actorId: string | null; userId: string },
  lease: Lease
): Promise<SerializedRevocation> {
  let actorIsAdmin = false;
  try {
    actorIsAdmin =
      !!input.actorId && (await getAccessAccount(input.actorId))?.role === SITE_ADMIN_ROLE;
  } catch (error) {
    logError("Users & roles actor re-read failed", error, { scope: "users-and-roles" });
    return refused("Couldn't confirm your own site admin access, so nothing was changed.");
  }
  if (!actorIsAdmin) {
    return refused(
      "Your own site admin access was removed (another site admin's change landed first), so nothing was changed."
    );
  }

  const writeBy = lease.claimedAt.getTime() + REVOCATION_WRITE_DEADLINE_MS;
  if (Date.now() > writeBy) return refused(TOO_SLOW);
  const result = await setUserSiteAdmin(input.userId, false, { writeBy });
  if (result.ok) return result;
  if (result.reason === "deadline") return refused(TOO_SLOW);
  // Only a failed write can have landed; every other failure (the account
  // couldn't be read first, Clerk not configured, bad input, Clerk rejected
  // the request) applied nothing, so the lease is released.
  if (result.reason !== "write-failed") return refused(result.error);
  return resolveFailedWrite(input.userId);
}

/**
 * Settle a failed write by re-reading the target. Its read just before the
 * write showed a site admin, and no other revocation can run while this one
 * holds the lease, so a target that is no longer an admin means this write
 * landed. A target that still reads as an admin settles nothing: a write that
 * failed in transit can still be applied after this read, so the outcome is
 * unknown and the lease is kept until it expires.
 */
async function resolveFailedWrite(userId: string): Promise<SerializedRevocation> {
  try {
    const account = await getAccessAccount(userId);
    if (account && account.role !== SITE_ADMIN_ROLE) {
      return { ok: true, account, previousRole: SITE_ADMIN_ROLE };
    }
    return unknown();
  } catch (readError) {
    logError("Users & roles revocation outcome re-read failed", readError, { scope: "users-and-roles" });
    return unknown();
  }
}

function refused(error: string): SerializedRevocation {
  return { ok: false, error, outcome: "refused" };
}

function unknown(): SerializedRevocation {
  return {
    ok: false,
    error:
      "The account service didn't confirm the change. Check the person's site admin status. Other site admin removals stay paused until an operator confirms the outcome and releases the lease.",
    outcome: "unknown",
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Take the lease, waiting briefly for a revocation already running. */
async function acquireLease(requestHash: string): Promise<Lease | null> {
  const deadline = Date.now() + LEASE_WAIT_MS;
  for (;;) {
    const lease = await tryAcquireLease(requestHash);
    if (lease || Date.now() >= deadline) return lease;
    await sleep(LEASE_POLL_MS);
  }
}

async function tryAcquireLease(requestHash: string): Promise<Lease | null> {
  const claimedAt = new Date();
  try {
    // First use: inserting the row is taking the lease. The insert's readback
    // is a separate query, so a request delayed past the TTL can read a row
    // another request has since taken over; the claim time tells them apart.
    const lease = await prismaIdempotencyStore.createClaim({
      scope: LEASE_SCOPE,
      idempotencyKey: LEASE_KEY,
      requestHash,
      claimedAt,
    });
    return lease.claimedAt.getTime() === claimedAt.getTime() ? lease : null;
  } catch (error) {
    if ((error as { code?: unknown })?.code !== "P2002") throw error;
  }
  // The row exists: take it only if it was released, or left past its TTL
  // without an unknown outcome. A lease whose Clerk write may still land is
  // never taken over by time alone: a late write after takeover could remove
  // the last site admin. It stays held until the outcome is reconciled.
  // One UPDATE, so of two callers at most one wins.
  const taken = await prisma.idempotencyClaim.updateMany({
    where: {
      scope: LEASE_SCOPE,
      idempotencyKey: LEASE_KEY,
      OR: [
        { status: { not: "CLAIMED" } },
        {
          claimedAt: { lt: new Date(claimedAt.getTime() - REVOCATION_LEASE_TTL_MS) },
          // SQL NOT (lastError = ...) drops NULL rows, so name NULL explicitly.
          OR: [{ lastError: null }, { lastError: { not: LEASE_UNKNOWN } }],
        },
      ],
    },
    data: {
      status: "CLAIMED",
      claimedAt,
      requestHash,
      completedAt: null,
      lastError: null,
      result: Prisma.JsonNull,
      attempts: { increment: 1 },
    },
  });
  if (taken.count !== 1) return null;
  const row = await prismaIdempotencyStore.findByScopeKey(LEASE_SCOPE, LEASE_KEY);
  return row && row.claimedAt.getTime() === claimedAt.getTime()
    ? { id: row.id, claimedAt: row.claimedAt }
    : null;
}

const LEASE_UNKNOWN = "unknown-outcome";

// Manual recovery for a lease marked unknown-outcome (it is never taken over
// by time). The lease's result names the actor and target. Seeing the target
// still an admin does not prove the earlier Clerk write won't land late, so
// release only when the outcome is settled: the target is no longer a site
// admin, or a site admin other than the target and the actor exists and will
// not be revoked meanwhile. Then release the lease, fenced on the claim you
// inspected (read its id and claimedAt first), so a repeated release cannot
// clear a later revocation's pause:
//   SELECT id, "claimedAt", result FROM "IdempotencyClaim"
//   WHERE scope = 'users-and-roles.site-admin-revocation' AND "idempotencyKey" = 'lease';
//   UPDATE "IdempotencyClaim" SET status = 'COMPLETED', "lastError" = NULL
//   WHERE id = '<inspected id>' AND "claimedAt" = '<inspected claimedAt>'
//     AND status = 'CLAIMED' AND "lastError" = 'unknown-outcome';
// Until then, site admin removals stay paused rather than risk the last admin.
// A crash before the Clerk call leaves the same mark, and nobody can tell the
// two apart. If the rule above cannot be met, an independent site admin must
// be established and kept before the lease is released.

/** Record an unknown outcome on the lease, fenced on its claim time, so no TTL takeover follows. */
async function markLeaseUnknown(
  lease: Lease,
  subject: { actorId: string | null; userId: string }
): Promise<boolean> {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      await prisma.idempotencyClaim.updateMany({
        where: { id: lease.id, status: "CLAIMED", claimedAt: lease.claimedAt },
        // Keep the actor and target on the lease so an operator can see whose
        // revocation is unresolved (the request hash alone doesn't name them).
        data: {
          lastError: LEASE_UNKNOWN,
          result: { actorId: subject.actorId, userId: subject.userId, markedAt: new Date().toISOString() },
        },
      });
      return true;
    } catch (error) {
      logError("Users & roles revocation lease unknown-outcome mark failed", error, { scope: "users-and-roles", attempt });
    }
  }
  return false;
}

/** Release the lease, fenced on its claim time so a stale holder can't release another's. */
async function releaseLease(lease: Lease): Promise<void> {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      await prismaIdempotencyStore.complete({
        id: lease.id,
        claimedAt: lease.claimedAt,
        result: null,
        completedAt: new Date(),
      });
      return;
    } catch (error) {
      logError("Users & roles revocation lease release failed", error, { scope: "users-and-roles", attempt });
    }
  }
  // The outcome is known, so the unknown-outcome mark no longer applies:
  // clear it so the lease expires after its TTL instead of blocking revocations.
  try {
    await prisma.idempotencyClaim.updateMany({
      where: { id: lease.id, status: "CLAIMED", claimedAt: lease.claimedAt, lastError: LEASE_UNKNOWN },
      data: { lastError: null },
    });
  } catch (error) {
    logError("Users & roles revocation lease release fallback failed", error, { scope: "users-and-roles" });
  }
}
