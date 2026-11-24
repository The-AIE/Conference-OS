/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { prisma } from "@/lib/db";
import { SITE_ADMIN_ROLE, type AccessAccount } from "@/lib/access-directory";
import { logError } from "@/lib/logger";
import {
  ACCOUNT_WRITE_FAILED,
  getAccessAccount,
  setUserSiteAdmin,
} from "@/lib/mcp-admin-users";

/** One key for every site-admin revocation made from Users & roles. */
const REVOCATION_LOCK_KEY = "users-and-roles:site-admin-revocation";

export type SerializedRevocation =
  | { ok: true; account: AccessAccount; previousRole: string | null }
  | { ok: false; error: string; outcome: "refused" | "unknown" };

/**
 * Clear site admin from `userId` for `actorId`, serialized with every other
 * revocation (#345). The role lives in Clerk, so no database transaction can
 * cover it; instead a transaction-scoped advisory lock is held across the
 * re-check and the Clerk write, and every Users & roles revocation takes it.
 *
 * Under the lock the actor is re-read and must still be a site admin. The
 * actor is never the target (the self check runs first), so the actor is a
 * site admin who remains: no revocation can leave zero. Two admins revoking
 * each other queue on the lock; the second finds its actor revoked and
 * changes nothing.
 *
 * A Clerk failure leaves the write's outcome unknown, so the target is re-read
 * before the lock is released: still a site admin means nothing changed; not
 * one means the write landed. Only when that re-read fails too is the outcome
 * reported as unknown.
 */
export async function revokeSiteAdminSerialized(input: {
  actorId: string | null;
  userId: string;
}): Promise<SerializedRevocation> {
  try {
    return await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${REVOCATION_LOCK_KEY}, 0))`;

        let actorIsAdmin = false;
        try {
          actorIsAdmin =
            !!input.actorId &&
            (await getAccessAccount(input.actorId))?.role === SITE_ADMIN_ROLE;
        } catch (error) {
          logError("Users & roles actor re-read failed", error, { scope: "users-and-roles" });
          return refused("Couldn't confirm your own site admin access, so nothing was changed.");
        }
        if (!actorIsAdmin) {
          return refused(
            "Your own site admin access was removed (another site admin's change landed first), so nothing was changed."
          );
        }

        const result = await setUserSiteAdmin(input.userId, false);
        if (result.ok) return result;
        return resolveFailedWrite(input.userId, result.error);
      },
      // A few Clerk calls; the wait covers another revocation in progress.
      { maxWait: 10_000, timeout: 20_000 }
    );
  } catch (error) {
    // The lock wait or the transaction ran out: nothing was written yet if
    // this happened before the Clerk call, but that can't be told from here.
    logError("Users & roles serialized revocation failed", error, { scope: "users-and-roles" });
    return {
      ok: false,
      error: "Another site admin change was in progress or the change timed out. Check the person's site admin status before trying again.",
      outcome: "unknown",
    };
  }
}

function refused(error: string): SerializedRevocation {
  return { ok: false, error, outcome: "refused" };
}

/** Settle a failed Clerk write by re-reading the target, still under the lock. */
async function resolveFailedWrite(userId: string, error: string): Promise<SerializedRevocation> {
  // Only a provider failure can follow a write that landed; the others
  // (not configured, bad input) stop before any call.
  if (error !== ACCOUNT_WRITE_FAILED) return refused(error);
  try {
    const account = await getAccessAccount(userId);
    if (!account) return refused("That account no longer exists.");
    if (account.role === SITE_ADMIN_ROLE) return refused(error);
    // The write landed (the guard read the target as a site admin).
    return { ok: true, account, previousRole: SITE_ADMIN_ROLE };
  } catch (readError) {
    logError("Users & roles revocation outcome re-read failed", readError, { scope: "users-and-roles" });
    return {
      ok: false,
      error: "The account service didn't confirm the change. Check the person's site admin status.",
      outcome: "unknown",
    };
  }
}
