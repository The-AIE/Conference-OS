"use server";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createClerkClient } from "@clerk/backend";
import { auth } from "@clerk/nextjs/server";
import { prisma } from "@/lib/db";
import { EULA_VERSION, isEulaAcceptanceSatisfied } from "@/lib/legal/eula";
import {
  hasAcceptedEulaVersion,
  recordEulaAcceptance,
} from "@/lib/legal/eula-acceptance";
import {
  hasAdminClaimMarker,
  releaseAdminClaimIfOwner,
  tryClaimAdminSlot,
} from "@/lib/setup/admin-claim";

const clerk = createClerkClient({
  secretKey: process.env.CLERK_SECRET_KEY!,
});

export type ClaimAdminRoleInput = {
  /**
   * Explicit checkbox confirmation from the setup UI. Server-side gate still
   * verifies this (or an existing EulaAcceptance for EULA_VERSION).
   */
  eulaAccepted?: boolean;
};

/**
 * Whether any Clerk user already has publicMetadata.role === "admin".
 * Used as a defense-in-depth check for pre-migration installs that may have
 * an admin without an AdminClaim row.
 */
async function checkClerkAdminExists(
  excludeUserId?: string
): Promise<boolean> {
  let offset = 0;
  const limit = 100;

  while (true) {
    const { data: users } = await clerk.users.getUserList({
      limit,
      offset,
    });

    if (users.length === 0) break;

    const adminUser = users.find((u) => {
      if (excludeUserId && u.id === excludeUserId) return false;
      return (u.publicMetadata as Record<string, unknown>)?.role === "admin";
    });

    if (adminUser) return true;

    if (users.length < limit) break;
    offset += limit;
  }

  return false;
}

/**
 * True when first-run setup is complete: either the DB claim marker exists
 * (#506 atomic gate) or a Clerk user already has role admin (legacy / UI).
 */
export async function checkAdminExists(): Promise<boolean> {
  if (await hasAdminClaimMarker()) return true;
  return checkClerkAdminExists();
}

/**
 * Whether the current EULA version already has a recorded acceptance.
 * Used by the setup UI to avoid re-blocking when re-running setup after
 * acceptance (idempotent for EULA_VERSION).
 */
export async function hasAcceptedCurrentEula(): Promise<boolean> {
  return hasAcceptedEulaVersion(EULA_VERSION);
}

/**
 * First-run admin claim. Authorized when the caller is signed in and no admin
 * exists yet (first-run path — not requireAdmin, which needs an existing
 * admin). Blocks completion until the current EULA is accepted or already
 * recorded for EULA_VERSION.
 *
 * Atomicity (#506): the AdminClaim unique row is the compare-and-set. Only the
 * winner of that insert may write Clerk admin metadata. Concurrent losers
 * receive a clear error without ever becoming admin.
 */
export async function claimAdminRole(
  input: ClaimAdminRoleInput = {}
): Promise<{ success: true } | { success: false; error: string }> {
  const { userId } = await auth();
  if (!userId) {
    return { success: false, error: "You must be signed in." };
  }

  const alreadyAcceptedCurrentVersion = await hasAcceptedEulaVersion(
    EULA_VERSION
  );
  const acceptedInRequest = Boolean(input.eulaAccepted);

  if (
    !isEulaAcceptanceSatisfied({
      alreadyAcceptedCurrentVersion,
      acceptedInRequest,
    })
  ) {
    return {
      success: false,
      error:
        "You must accept the End-User License Agreement to complete setup.",
    };
  }

  // Atomic claim — unique AdminClaim.claimKey enforces single winner.
  const slot = await tryClaimAdminSlot(userId);
  if (slot.outcome === "taken") {
    return {
      success: false,
      error:
        "An admin user already exists. Contact your administrator for access.",
    };
  }

  // Defense-in-depth for pre-#506 installs that already have a Clerk admin
  // but no AdminClaim row. If we just inserted the marker, release it so a
  // future legitimate re-claim path stays consistent after ops cleanup.
  const otherClerkAdmin = await checkClerkAdminExists(userId);
  if (otherClerkAdmin) {
    if (slot.outcome === "claimed") {
      await releaseAdminClaimIfOwner(userId);
    }
    return {
      success: false,
      error:
        "An admin user already exists. Contact your administrator for access.",
    };
  }

  // Record acceptance only when this request is the first for the version.
  if (!alreadyAcceptedCurrentVersion) {
    let acceptedByEmail: string | undefined;
    try {
      const user = await clerk.users.getUser(userId);
      const primary = user.emailAddresses.find(
        (e) => e.id === user.primaryEmailAddressId
      );
      acceptedByEmail = primary?.emailAddress;
    } catch {
      // Email is optional on the ledger; continue without it.
    }

    await recordEulaAcceptance({
      acceptedByClerkId: userId,
      acceptedByEmail,
    });
  }

  // Set the current user as admin (only after winning the atomic claim).
  await clerk.users.updateUserMetadata(userId, {
    publicMetadata: { role: "admin" },
  });

  await prisma.auditLog.create({
    data: {
      actorType: "HUMAN",
      actorId: userId,
      action: "admin.claim_first_run",
      entityType: "User",
      entityId: userId,
      diff: {
        role: "admin",
        eulaVersion: EULA_VERSION,
        eulaAcceptedInRequest: acceptedInRequest,
        eulaAlreadyAccepted: alreadyAcceptedCurrentVersion,
      },
    },
  });

  return { success: true };
}
