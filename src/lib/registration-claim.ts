/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createClerkClient } from "@clerk/backend";
import { getCurrentUser, isClerkConfigured } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { isEphemeralImportedClerkUser } from "@/lib/ephemeral-clerk-user";
import { findIdsMatchingVerifiedEmails } from "@/lib/identity/verified-email-match";
import { actorVerifiedEmails } from "@/lib/identity/verified-emails";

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
 * Owner-id prefixes that registration create paths write when there is no
 * real Clerk account (anonymous, group, invite, scholarship, media, sponsor
 * comp). These rows are never claimable by email.
 */
const SYNTHETIC_OWNER_ID_PREFIXES = [
  "anon_",
  "group_",
  "invite_claim_",
  "media_",
  "scholarship_",
  "sponsor_comp_",
] as const;

/**
 * True for a stored owner id that is not a Clerk account: a known synthetic
 * prefix, or an email address stored as the id (legacy v1 API rows).
 */
export function isSyntheticRegistrationOwnerId(ownerId: string): boolean {
  const id = ownerId.trim().toLowerCase();
  if (id.includes("@")) return true;
  return SYNTHETIC_OWNER_ID_PREFIXES.some((prefix) => id.startsWith(prefix));
}

/**
 * Attach pre-existing imported registrations to the CURRENTLY SIGNED-IN user,
 * matched by any of their own verified emails (#2001; primary only before).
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
 * Email matching is literal (verified-email-match.ts), never ILIKE. Never
 * claims rows owned by another real (non-imported) account, and never claims
 * synthetic owner ids (see isSyntheticRegistrationOwnerId).
 *
 * The write re-checks both boundaries: the row's email must still literally
 * match, and its owner must still be null or one of the owners this claim
 * verified as imported. A row re-pointed to anyone else meanwhile is skipped.
 *
 * Never accepts an email parameter — always reads verified emails from the
 * authenticated session itself. See canAccessRegistrationAsOwner in
 * registration-verify.ts for the same identity-boundary posture.
 */
export async function claimImportedRegistrationsForCurrentUser(
  deps: ClaimImportedRegistrationsDeps = {},
): Promise<{
  claimed: number;
}> {
  const user = await getCurrentUser(); // src/lib/auth.ts — verified emails only
  if (!user) return { claimed: 0 };
  const emails = actorVerifiedEmails(user);
  if (emails.length === 0) return { claimed: 0 };

  const matchingIds = await findIdsMatchingVerifiedEmails(
    "registration",
    emails,
  );
  if (matchingIds.length === 0) return { claimed: 0 };

  const candidates = await prisma.registration.findMany({
    where: {
      id: { in: matchingIds },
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
    // Synthetic owners are not Clerk accounts: never claim, never look up.
    if (isSyntheticRegistrationOwnerId(row.clerkUserId)) continue;
    ownerIdsToCheck.add(row.clerkUserId);
  }

  // Owners confirmed as ephemeral imported Clerk users during THIS claim.
  const importedOwnerIds = new Set<string>();
  if (ownerIdsToCheck.size > 0) {
    const clerkUsers = deps.clerkUsers ?? defaultClerkUsers();
    if (!clerkUsers) {
      // Cannot verify ephemeral metadata without Clerk — only null rows claim.
    } else {
      for (const ownerId of ownerIdsToCheck) {
        try {
          const owner = await clerkUsers.getUser(ownerId);
          if (isEphemeralImportedClerkUser(owner.publicMetadata)) {
            importedOwnerIds.add(ownerId);
          }
        } catch {
          // Missing/deleted Clerk user: do not claim those rows blindly.
        }
      }
      for (const row of candidates) {
        if (row.clerkUserId && importedOwnerIds.has(row.clerkUserId)) {
          claimableIds.push(row.id);
        }
      }
    }
  }

  if (claimableIds.length === 0) return { claimed: 0 };

  // Write-time email re-check: the Clerk lookups above take time, so a row
  // whose email no longer literally matches is dropped before the write.
  const stillMatching = new Set(
    await findIdsMatchingVerifiedEmails("registration", emails),
  );
  const writeIds = claimableIds.filter((id) => stillMatching.has(id));
  if (writeIds.length === 0) return { claimed: 0 };

  const result = await prisma.registration.updateMany({
    where: {
      id: { in: writeIds },
      // Write-time owner guard: still unowned, or still held by an owner this
      // claim verified as imported. Anyone else assigned meanwhile is skipped.
      OR: [
        { clerkUserId: null },
        ...(importedOwnerIds.size > 0
          ? [{ clerkUserId: { in: [...importedOwnerIds] } }]
          : []),
      ],
    },
    data: { clerkUserId: user.id },
  });
  return { claimed: result.count };
}
