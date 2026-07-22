/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { prisma } from '@/lib/db';
import { isClerkConfigured } from '@/lib/auth';

export type CfpReviewerAccess =
  | { role: 'admin'; clerkUserId: string }
  | { role: 'reviewer'; clerkUserId: string; reviewerId: string };

/**
 * Event-scoped CFP review access. Fail-closed when logged out or Clerk is
 * unconfigured. Admins always get admin access. Otherwise a non-REMOVED
 * CfpReviewer row matching clerkUserId or verified primary email grants
 * reviewer access; first authenticated match auto-links clerkUserId and
 * promotes INVITED → ACTIVE.
 */
export async function getEventCfpReviewerAccess(
  eventId: string
): Promise<CfpReviewerAccess | null> {
  if (!eventId || !isClerkConfigured) {
    return null;
  }

  let userId: string | null = null;
  let userRole: string | undefined;
  let verifiedEmail: string | undefined;

  try {
    const { auth, currentUser } = await import('@clerk/nextjs/server');
    const session = await auth();
    userId = session.userId;
    if (!userId) {
      return null;
    }

    const user = await currentUser();
    if (!user || user.id !== userId) {
      return null;
    }

    userRole = (user.publicMetadata as { role?: string } | null)?.role;
    if (userRole === 'admin') {
      return { role: 'admin', clerkUserId: userId };
    }

    const primary = user.emailAddresses.find(
      (e) => e.id === user.primaryEmailAddressId
    );
    if (primary?.verification?.status === 'verified' && primary.emailAddress) {
      verifiedEmail = primary.emailAddress.trim().toLowerCase();
    }
  } catch {
    return null;
  }

  if (!userId) {
    return null;
  }

  const orFilters: Array<
    { clerkUserId: string } | { email: { equals: string; mode: 'insensitive' } }
  > = [{ clerkUserId: userId }];
  if (verifiedEmail) {
    orFilters.push({ email: { equals: verifiedEmail, mode: 'insensitive' } });
  }

  let reviewer: {
    id: string;
    clerkUserId: string | null;
    status: string;
  } | null = null;

  try {
    reviewer = await prisma.cfpReviewer.findFirst({
      where: {
        eventId,
        status: { not: 'REMOVED' },
        OR: orFilters,
      },
      select: {
        id: true,
        clerkUserId: true,
        status: true,
      },
    });
  } catch {
    return null;
  }

  if (!reviewer) {
    return null;
  }

  // Auto-link on first authenticated match: bind clerkUserId and mark ACTIVE.
  const needsLink =
    reviewer.clerkUserId !== userId || reviewer.status !== 'ACTIVE';
  if (needsLink) {
    try {
      await prisma.cfpReviewer.update({
        where: { id: reviewer.id },
        data: {
          clerkUserId: userId,
          status: 'ACTIVE',
        },
      });
    } catch {
      // Still grant access this request; link can retry next time.
    }
  }

  return {
    role: 'reviewer',
    clerkUserId: userId,
    reviewerId: reviewer.id,
  };
}

/** Normalize reviewer email for storage and unique-key matching. */
export function normalizeCfpReviewerEmail(email: string): string {
  return email.trim().toLowerCase();
}
