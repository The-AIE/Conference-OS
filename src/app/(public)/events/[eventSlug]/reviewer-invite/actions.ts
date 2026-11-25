/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
'use server';

import { createLogger } from "@/lib/logger";
import { prisma } from '@/lib/db';
import { getCurrentUser, isClerkConfigured } from '@/lib/auth';
import { assertNotBot } from '@/lib/bot-protection';
import { normalizeCfpReviewerEmail } from '@/lib/cfp-reviewer-access';
import {
  cfpReviewerInviteUnavailableReason,
  verifyCfpReviewerInviteToken,
} from '@/lib/cfp-reviewer-invite';
import { setCfpReviewerSessionCookie } from '@/lib/cfp-reviewer-session-server';
import { assertPublicActionRateLimit } from '@/lib/rate-limit';

const log = createLogger("eventslug-reviewer-invite-actions");

export type ClaimCfpReviewerInviteResult =
  | {
      success: true;
      eventSlug: string;
      eventName: string;
      alreadyActive: boolean;
      linkedClerk: boolean;
    }
  | { success: false; error: string; code?: string };

/**
 * Claim a CFP reviewer magic-link invite.
 *
 * - Verifies HMAC signature, TTL, single-use jti, and non-REMOVED status.
 * - Always grants a scoped session cookie (no full account required).
 * - When the visitor is signed in with a matching verified email, also binds
 *   clerkUserId for score accountability.
 * - INVITED → ACTIVE; clears inviteTokenJti (single-use).
 */
// server-action-guard: public — public page /events/[eventSlug]/reviewer-invite rate-limits public:reviewer-invite-claim, rejects bots, and verifies the HMAC invite token
export async function claimCfpReviewerInviteAction(input: {
  eventSlug: string;
  token: string;
}): Promise<ClaimCfpReviewerInviteResult> {
  const rl = await assertPublicActionRateLimit(
    'public:reviewer-invite-claim',
    'publicForm'
  );
  if (!rl.ok) return { success: false, error: rl.error };

  const bot = await assertNotBot();
  if (!bot.ok) return { success: false, error: bot.error };

  try {
    const rawToken = decodeURIComponent(input.token?.trim() || '');
    const payload = verifyCfpReviewerInviteToken(rawToken);
    if (!payload) {
      return {
        success: false,
        error:
          'This invitation link is invalid or has expired. Ask the organizer for a new invite.',
        code: 'invalid',
      };
    }

    const event = await prisma.event.findUnique({
      where: { slug: input.eventSlug },
      select: { id: true, slug: true, name: true },
    });
    if (!event || event.id !== payload.eid) {
      return {
        success: false,
        error: 'This invitation link is invalid for this event.',
        code: 'invalid',
      };
    }

    const reviewer = await prisma.cfpReviewer.findUnique({
      where: { id: payload.rid },
      select: {
        id: true,
        email: true,
        status: true,
        clerkUserId: true,
        inviteTokenJti: true,
        inviteTokenExpiresAt: true,
        inviteTokenUsedAt: true,
        eventId: true,
      },
    });

    if (!reviewer || reviewer.eventId !== event.id) {
      return {
        success: false,
        error:
          'This invitation link is invalid or has already been used. Ask the organizer for a new invite.',
        code: 'invalid',
      };
    }

    const unavailable = cfpReviewerInviteUnavailableReason({
      status: reviewer.status,
      inviteTokenJti: reviewer.inviteTokenJti,
      inviteTokenExpiresAt: reviewer.inviteTokenExpiresAt,
      inviteTokenUsedAt: reviewer.inviteTokenUsedAt,
      eventId: reviewer.eventId,
      expectedEventId: event.id,
      payloadJti: payload.jti,
    });
    if (unavailable) {
      const expired =
        reviewer.inviteTokenExpiresAt &&
        new Date(reviewer.inviteTokenExpiresAt).getTime() <= Date.now();
      return {
        success: false,
        error: unavailable,
        code:
          reviewer.status === 'REMOVED'
            ? 'revoked'
            : reviewer.inviteTokenUsedAt
              ? 'used'
              : expired
                ? 'expired'
                : 'invalid',
      };
    }

    // Optional Clerk link when signed in with matching verified email.
    let linkedClerkId: string | null = null;
    if (isClerkConfigured) {
      try {
        const user = await getCurrentUser();
        if (user?.email) {
          const verified = normalizeCfpReviewerEmail(user.email);
          if (verified && verified === normalizeCfpReviewerEmail(reviewer.email)) {
            linkedClerkId = user.id;
          }
        }
      } catch {
        // Magic-session path does not require Clerk.
      }
    }

    const now = new Date();
    // Race-safe single-use: only succeed while jti still matches and unused.
    const claimed = await prisma.cfpReviewer.updateMany({
      where: {
        id: reviewer.id,
        inviteTokenJti: payload.jti,
        inviteTokenUsedAt: null,
        status: { not: 'REMOVED' },
      },
      data: {
        status: 'ACTIVE',
        inviteTokenJti: null,
        inviteTokenExpiresAt: null,
        inviteTokenUsedAt: now,
        ...(linkedClerkId ? { clerkUserId: linkedClerkId } : {}),
      },
    });

    if (claimed.count !== 1) {
      return {
        success: false,
        error:
          'This invitation could not be claimed. It may have been used or revoked.',
        code: 'invalid',
      };
    }

    await setCfpReviewerSessionCookie({
      reviewerId: reviewer.id,
      eventId: event.id,
    });

    const alreadyActive =
      reviewer.status === 'ACTIVE' &&
      (!!linkedClerkId ? reviewer.clerkUserId === linkedClerkId : true);

    return {
      success: true,
      eventSlug: event.slug,
      eventName: event.name,
      alreadyActive,
      linkedClerk: !!linkedClerkId,
    };
  } catch (error) {
    log.error('claimCfpReviewerInviteAction failed:', error instanceof Error ? error.message : 'unknown');
    return {
      success: false,
      error:
        'Could not accept this invitation. Try again or contact the organizer.',
      code: 'error',
    };
  }
}
