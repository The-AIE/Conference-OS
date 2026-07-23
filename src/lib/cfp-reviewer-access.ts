/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { prisma } from '@/lib/db';
import { isClerkConfigured } from '@/lib/auth';
import { authorizeEventMember } from '@/lib/authz';
import { externalReviewerClerkId } from '@/lib/cfp-reviewer-invite';
import { getEventMemberAccess } from '@/lib/event-member';

export type CfpReviewerAccess =
  | { role: 'admin'; clerkUserId: string }
  | {
      role: 'reviewer';
      clerkUserId: string;
      reviewerId: string;
      /** How access was established. */
      via: 'clerk' | 'magic';
    };

/**
 * Event-scoped CFP review access. Fail-closed.
 *
 * 1. Clerk admin → admin access.
 * 2. Clerk user with non-REMOVED CfpReviewer (clerkUserId or verified email)
 *    → reviewer access; auto-link INVITED → ACTIVE.
 * 3. Dual-model bridge (#446): ACTIVE EventMember with OWNER/ADMIN/REVIEWER
 *    (matrix allows cfp:review) grants scoring access when no CfpReviewer row.
 * 4. Magic-link session cookie for this event → reviewer access without account
 *    (synthetic clerkUserId for CfpScore uniqueness).
 */
export async function getEventCfpReviewerAccess(
  eventId: string
): Promise<CfpReviewerAccess | null> {
  if (!eventId) {
    return null;
  }

  // Prefer Clerk when configured and signed in.
  if (isClerkConfigured) {
    let userId: string | null = null;
    let userRole: string | undefined;
    let verifiedEmail: string | undefined;

    try {
      const { auth, currentUser } = await import('@clerk/nextjs/server');
      const session = await auth();
      userId = session.userId;
      if (userId) {
        const user = await currentUser();
        if (user && user.id === userId) {
          userRole = (user.publicMetadata as { role?: string } | null)?.role;
          if (userRole === 'admin') {
            return { role: 'admin', clerkUserId: userId };
          }

          const primary = user.emailAddresses.find(
            (e) => e.id === user.primaryEmailAddressId
          );
          if (
            primary?.verification?.status === 'verified' &&
            primary.emailAddress
          ) {
            verifiedEmail = primary.emailAddress.trim().toLowerCase();
          }

          const orFilters: Array<
            | { clerkUserId: string }
            | { email: { equals: string; mode: 'insensitive' } }
          > = [{ clerkUserId: userId }];
          if (verifiedEmail) {
            orFilters.push({
              email: { equals: verifiedEmail, mode: 'insensitive' },
            });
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
            reviewer = null;
          }

          if (reviewer) {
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
              via: 'clerk',
            };
          }

          // #446: EventMember OWNER/ADMIN/REVIEWER can score without a
          // CfpReviewer row. Scores still key off clerkUserId.
          try {
            const memberAccess = await getEventMemberAccess(eventId);
            if (
              memberAccess?.kind === 'member' &&
              authorizeEventMember(memberAccess.eventMemberRole, 'cfp:review')
            ) {
              return {
                role: 'reviewer',
                clerkUserId: userId,
                reviewerId: memberAccess.memberId,
                via: 'clerk',
              };
            }
          } catch {
            // Fail closed for membership path; fall through to magic.
          }
        }
      }
    } catch {
      // Fall through to magic session.
    }
  }

  // Magic-link scoped session (no Clerk account required).
  try {
    const { readCfpReviewerSessionPayload } = await import(
      '@/lib/cfp-reviewer-session-server'
    );
    const session = await readCfpReviewerSessionPayload();
    if (!session || session.eid !== eventId) {
      return null;
    }

    const reviewer = await prisma.cfpReviewer.findFirst({
      where: {
        id: session.rid,
        eventId,
        status: { not: 'REMOVED' },
      },
      select: { id: true, status: true },
    });
    if (!reviewer) {
      return null;
    }

    return {
      role: 'reviewer',
      clerkUserId: externalReviewerClerkId(reviewer.id),
      reviewerId: reviewer.id,
      via: 'magic',
    };
  } catch {
    return null;
  }
}

/** Normalize reviewer email for storage and unique-key matching. */
export function normalizeCfpReviewerEmail(email: string): string {
  return email.trim().toLowerCase();
}
