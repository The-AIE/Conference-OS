/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createClerkClient } from "@clerk/backend";
import { getCurrentUser, isClerkConfigured } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { isEphemeralImportedClerkUser } from "@/lib/ephemeral-clerk-user";

/** Injectable Clerk surface for unit tests (never hit real Clerk in CI). */
export type RegistrationClaimClerkUsers = {
  getUser: (userId: string) => Promise<{
    id: string;
    publicMetadata?: unknown;
  }>;
};

export type ClaimImportedRegistrationsDeps = {
  clerkUsers?: RegistrationClaimClerkUsers;
};

function defaultClerkUsers(): RegistrationClaimClerkUsers | null {
  if (!isClerkConfigured) return null;
  const client = createClerkClient({
    secretKey: process.env.CLERK_SECRET_KEY!,
  });
  return client.users;
}

/**
 * Attach pre-existing imported registrations to the CURRENTLY SIGNED-IN user,
 * matched by their own verified email.
 *
 * After #1144, imports provision an ephemeral Clerk user per email (stamped
 * with publicMetadata.importedFrom) and store that id on Registration. When
 * the person later signs in as a real account with the same verified email,
 * this claim re-points those rows from the ephemeral clerkUserId to the real
 * user's id.
 *
 * Also claims legacy rows with clerkUserId = null (pre-#1144 / nullable
 * schema paths) by the same email match.
 *
 * Never accepts an email parameter — always reads it from the authenticated
 * session itself. See canAccessRegistrationAsOwner in registration-verify.ts
 * for the same identity-boundary posture.
 */
export async function claimImportedRegistrationsForCurrentUser(
  deps: ClaimImportedRegistrationsDeps = {},
): Promise<{
  claimed: number;
}> {
  const user = await getCurrentUser(); // src/lib/auth.ts — already verified-email-only
  if (!user?.email) return { claimed: 0 };

  const candidates = await prisma.registration.findMany({
    where: {
      email: { equals: user.email, mode: "insensitive" },
      OR: [{ clerkUserId: null }, { NOT: { clerkUserId: user.id } }],
    },
    select: { id: true, clerkUserId: true },
  });

  if (candidates.length === 0) return { claimed: 0 };

  const claimableIds: string[] = [];
  const ownerIdsToCheck = new Set<string>();

  for (const row of candidates) {
    if (!row.clerkUserId) {
      // Legacy unowned import rows (null clerkUserId).
      claimableIds.push(row.id);
      continue;
    }
    if (row.clerkUserId === user.id) continue;
    ownerIdsToCheck.add(row.clerkUserId);
  }

  if (ownerIdsToCheck.size > 0) {
    const clerkUsers = deps.clerkUsers ?? defaultClerkUsers();
    if (!clerkUsers) {
      // Cannot verify ephemeral metadata without Clerk — only null rows claim.
    } else {
      const ephemeralOwners = new Set<string>();
      for (const ownerId of ownerIdsToCheck) {
        try {
          const owner = await clerkUsers.getUser(ownerId);
          if (isEphemeralImportedClerkUser(owner.publicMetadata)) {
            ephemeralOwners.add(ownerId);
          }
        } catch {
          // Missing/deleted Clerk user: do not claim those rows blindly.
        }
      }
      for (const row of candidates) {
        if (row.clerkUserId && ephemeralOwners.has(row.clerkUserId)) {
          claimableIds.push(row.id);
        }
      }
    }
  }

  if (claimableIds.length === 0) return { claimed: 0 };

  const result = await prisma.registration.updateMany({
    where: {
      id: { in: claimableIds },
      // Re-check ownership boundary at write time (TOCTOU-safe enough for claim).
      OR: [{ clerkUserId: null }, { NOT: { clerkUserId: user.id } }],
    },
    data: { clerkUserId: user.id },
  });
  return { claimed: result.count };
}
