/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";

/**
 * Attach any pre-existing unowned registrations (imported via EventBrite/CSV,
 * or any future import source) to the CURRENTLY SIGNED-IN user, matched by
 * their own verified email. Never accepts an email parameter — always reads
 * it from the authenticated session itself, so there is no code path where a
 * caller could (accidentally or otherwise) claim registrations under a
 * different person's email. See canAccessRegistrationAsOwner in
 * registration-verify.ts for the same identity-boundary posture.
 */
export async function claimImportedRegistrationsForCurrentUser(): Promise<{
  claimed: number;
}> {
  const user = await getCurrentUser(); // src/lib/auth.ts — already verified-email-only
  if (!user?.email) return { claimed: 0 };

  const result = await prisma.registration.updateMany({
    where: {
      clerkUserId: null,
      email: { equals: user.email, mode: "insensitive" },
    },
    data: { clerkUserId: user.id },
  });
  return { claimed: result.count };
}
