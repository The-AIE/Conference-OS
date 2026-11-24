/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { SITE_ADMIN_ROLE } from "@/lib/access-directory";
import { logError } from "@/lib/logger";
import { getAccessAccount, setUserSiteAdmin } from "@/lib/mcp-admin-users";

/**
 * #345: nothing serializes the last-site-admin count with the Clerk write
 * (the role lives in Clerk, outside any transaction), so two admins revoking
 * each other at once can both pass the guard. Call this after a real
 * revocation of `userId` by `actorId`.
 *
 * It re-reads the actor. Still a site admin: the revocation stands. Not one,
 * or the read failed: another revocation raced this one, so the target's role
 * is restored, the restore is audited, and the result is a failure. The last
 * revocation to land is followed by its actor's re-read, which sees the
 * earlier one, so a site admin always remains. A false positive only undoes
 * the action of an admin who lost access during it.
 *
 * `invalidate` runs whenever a restore is attempted, because the role changed
 * at least once and callers skip their own cache invalidation on failure.
 */
export async function keepASiteAdminAfterRevocation(input: {
  actorId: string | null;
  userId: string;
  auditRestore: (diff: { previousRole: string | null; reason: string }) => Promise<void>;
  invalidate: () => void;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  let actorIsAdmin: boolean | null = null;
  try {
    actorIsAdmin =
      !!input.actorId && (await getAccessAccount(input.actorId))?.role === SITE_ADMIN_ROLE;
  } catch (error) {
    logError("Users & roles actor re-read failed", error, { scope: "users-and-roles" });
  }
  if (actorIsAdmin) return { ok: true };

  const restored = await setUserSiteAdmin(input.userId, true);
  input.invalidate();
  if (!restored.ok) {
    logError("Users & roles site admin restore failed", new Error(restored.error), {
      scope: "users-and-roles",
    });
    return {
      ok: false,
      error:
        "Another site admin's access changed at the same moment, and restoring this account's site admin role failed. Check that at least one account still has site admin, and restore it in Clerk if not.",
    };
  }
  const reason = actorIsAdmin === false ? "concurrent_revocation" : "actor_check_failed";
  await input.auditRestore({ previousRole: restored.previousRole, reason });
  return {
    ok: false,
    error:
      reason === "concurrent_revocation"
        ? "Your own site admin access was removed while this ran, so this change was undone to keep at least one site admin."
        : "Couldn't confirm your own site admin access after the change, so it was undone to keep at least one site admin.",
  };
}
