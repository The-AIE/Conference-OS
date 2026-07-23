"use server";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createClerkClient } from "@clerk/backend";
import { auth } from "@clerk/nextjs/server";
import { EULA_VERSION, isEulaAcceptanceSatisfied } from "@/lib/legal/eula";
import {
  hasAcceptedEulaVersion,
  recordEulaAcceptance,
} from "@/lib/legal/eula-acceptance";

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

export async function checkAdminExists(): Promise<boolean> {
  // Paginate through users to find one with role: "admin" in publicMetadata
  let offset = 0;
  const limit = 100;

  while (true) {
    const { data: users } = await clerk.users.getUserList({
      limit,
      offset,
    });

    if (users.length === 0) break;

    const adminUser = users.find(
      (u) => (u.publicMetadata as Record<string, unknown>)?.role === "admin"
    );

    if (adminUser) return true;

    if (users.length < limit) break;
    offset += limit;
  }

  return false;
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

  // Double-check that no admin exists yet
  const adminExists = await checkAdminExists();
  if (adminExists) {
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

  // Set the current user as admin
  await clerk.users.updateUserMetadata(userId, {
    publicMetadata: { role: "admin" },
  });

  return { success: true };
}
