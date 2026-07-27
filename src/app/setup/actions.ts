"use server";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createClerkClient } from "@clerk/backend";
import { auth } from "@clerk/nextjs/server";
import { requireAuthorized } from "@/lib/authz";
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
import {
  runHardeningPass,
  type HardeningReport,
} from "@/lib/hardening";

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
 * First-run install readiness: security posture half of the install doctor
 * (issue #667). Services reachability remains `npm run bootstrap`; this is
 * the graded hardening report rendered in the setup wizard (same panel as
 * readiness — not a second competing UI).
 *
 * Report-only (no auto-fix). Fail-closed auth (PR #737):
 * - Signed-in caller while first-run setup is open (no admin yet), or
 * - Existing organizer admin via requireAuthorized("organizer:admin").
 * Never returns a partial report to unauthorized callers.
 */
export async function getSetupHardeningReport(): Promise<HardeningReport> {
  await assertCanReadSetupHardeningReport();
  return runHardeningPass({
    applyFixes: false,
    forceProduction:
      process.env.VERCEL_ENV === "production" ||
      process.env.NEXT_PUBLIC_APP_ENV === "production",
  });
}

/**
 * Gate for getSetupHardeningReport. First-run path mirrors claimAdminRole
 * (signed in + no admin yet). After setup completes, only organizer admins
 * may read the report (same spine as /organizer/admin/hardening).
 */
async function assertCanReadSetupHardeningReport(): Promise<void> {
  const { userId } = await auth();
  if (userId) {
    const adminExists = await checkAdminExists();
    if (!adminExists) {
      return;
    }
  }
  // Unsigned, or setup already complete: require organizer admin.
  // requireAuthorized redirects (fail-closed); never fall through to report.
  await requireAuthorized("organizer:admin");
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
