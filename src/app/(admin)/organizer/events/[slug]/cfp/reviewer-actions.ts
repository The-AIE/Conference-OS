'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import { revalidatePath } from 'next/cache';
import { prisma } from '@/lib/db';
import { getCurrentUser } from '@/lib/auth';
import { requireEventPermission } from '@/lib/event-permission';
import { normalizeCfpReviewerEmail } from '@/lib/cfp-reviewer-access';
import {
  buildCfpReviewerClaimUrl,
  buildCfpReviewerInviteEmailHtml,
  buildCfpReviewerInviteEmailText,
  issueCfpReviewerInviteToken,
} from '@/lib/cfp-reviewer-invite';
import { assertNotDemoEvent, DemoModeMutationError } from '@/lib/demo-mode-guard';
import {
  softRemoveEventMemberReviewer,
  upsertEventMemberReviewer,
} from '@/lib/event-member';
import { isResendConfigured, sendEmail } from '@/lib/resend';

const log = createLogger("slug-cfp-reviewer-actions");

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function resolveEventForAdmin(
  slug: string,
  eventId: string
): Promise<
  | { id: string; slug: string; name: string; adminId: string }
  | { error: string }
> {
  const adminId = await requireEventPermission('event:manage', { eventId }).catch(() => null);
  if (!adminId) {
    return { error: 'Unauthorized' };
  }

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true },
  });
  if (!event || event.id !== eventId) {
    return { error: 'Event not found' };
  }

  try {
    await assertNotDemoEvent(event.id);
  } catch (error) {
    if (error instanceof DemoModeMutationError) {
      return { error: 'Demo mode is read-only' };
    }
    throw error;
  }

  return { ...event, adminId };
}

async function resolveOrganizerDisplayName(
  adminId: string
): Promise<string | null> {
  try {
    const user = await getCurrentUser();
    if (user?.id === adminId) {
      const parts = [user.firstName, user.lastName].filter(Boolean);
      if (parts.length) return parts.join(' ');
    }
  } catch {
    // Best-effort only.
  }
  return null;
}

/**
 * Invite or re-invite a CFP reviewer by email (assignment key).
 * Upserts on @@unique([eventId, email]); re-invite from REMOVED restores INVITED,
 * mints a new HMAC-signed magic-link token, and sends the invite email via Resend.
 */
export async function addCfpReviewer(
  slug: string,
  eventId: string,
  email: string,
  name?: string | null
): Promise<{
  success: boolean;
  error?: string;
  id?: string;
  emailSent?: boolean;
  emailSkipped?: boolean;
}> {
  const adminId = await requireEventPermission('event:manage', { eventId }).catch(() => null);
  if (!adminId) {
    return { success: false, error: 'Unauthorized' };
  }
  try {
    const event = await resolveEventForAdmin(slug, eventId);
    if ('error' in event) {
      return { success: false, error: event.error };
    }

    const normalized = normalizeCfpReviewerEmail(email);
    if (!normalized || !EMAIL_RE.test(normalized)) {
      return { success: false, error: 'Enter a valid email address' };
    }

    const optionalName =
      typeof name === 'string' && name.trim() ? name.trim().slice(0, 120) : null;

    // Upsert first so we have a stable reviewer id for the signed token payload.
    const reviewer = await prisma.cfpReviewer.upsert({
      where: {
        eventId_email: {
          eventId: event.id,
          email: normalized,
        },
      },
      create: {
        eventId: event.id,
        email: normalized,
        name: optionalName,
        status: 'INVITED',
        invitedByClerkId: event.adminId,
      },
      update: {
        // Re-invite: clear REMOVED, keep clerkUserId if previously linked.
        status: 'INVITED',
        name: optionalName ?? undefined,
        invitedByClerkId: event.adminId,
        inviteTokenUsedAt: null,
      },
      select: { id: true, name: true },
    });

    const issued = issueCfpReviewerInviteToken({
      reviewerId: reviewer.id,
      eventId: event.id,
    });
    const now = new Date();

    await prisma.cfpReviewer.update({
      where: { id: reviewer.id },
      data: {
        inviteTokenJti: issued.jti,
        inviteTokenExpiresAt: issued.expiresAt,
        inviteTokenUsedAt: null,
        inviteSentAt: now,
      },
    });

    const claimUrl = buildCfpReviewerClaimUrl(event.slug, issued.token);
    const organizerName = await resolveOrganizerDisplayName(event.adminId);
    let emailSent = false;
    let emailSkipped = false;

    if (isResendConfigured()) {
      try {
        const result = await sendEmail({
          to: normalized,
          subject: `You're invited to review CFP submissions: ${event.name}`,
          html: buildCfpReviewerInviteEmailHtml({
            eventName: event.name,
            reviewerName: optionalName ?? reviewer.name,
            organizerName,
            claimUrl,
          }),
          text: buildCfpReviewerInviteEmailText({
            eventName: event.name,
            reviewerName: optionalName ?? reviewer.name,
            organizerName,
            claimUrl,
          }),
          idempotencyKey: `cfp-reviewer-invite:${reviewer.id}:${issued.jti.slice(0, 16)}`,
        });
        if (result.success) {
          emailSent = true;
        } else {
          emailSkipped = true;
          log.error('CFP reviewer invite email failed (non-fatal):', 'error' in result ? result.error : 'unknown');
        }
      } catch (err) {
        emailSkipped = true;
        log.error('CFP reviewer invite email failed (non-fatal):', err instanceof Error ? err.message : 'unknown');
      }
    } else {
      emailSkipped = true;
    }

    // Dual-model bridge (#446): keep EventMember REVIEWER in sync so route
    // guards and authorizeEventMember see the same invite.
    try {
      await upsertEventMemberReviewer({
        eventId: event.id,
        email: normalized,
      });
    } catch (syncError) {
      log.error('EventMember REVIEWER sync failed (non-fatal):', syncError);
    }

    revalidatePath(`/organizer/events/${event.slug}/cfp`);
    return {
      success: true,
      id: reviewer.id,
      emailSent,
      emailSkipped,
    };
  } catch (error) {
    if (error instanceof DemoModeMutationError) {
      return { success: false, error: 'Demo mode is read-only' };
    }
    log.error('Error adding CFP reviewer:', error);
    return { success: false, error: 'Failed to add reviewer' };
  }
}

/**
 * Soft-remove a reviewer (status=REMOVED). Invalidates outstanding invite
 * tokens. Does not hard-delete or cascade scores.
 */
export async function removeCfpReviewer(
  slug: string,
  eventId: string,
  reviewerId: string
): Promise<{ success: boolean; error?: string }> {
  const adminId = await requireEventPermission('event:manage', { eventId }).catch(() => null);
  if (!adminId) {
    return { success: false, error: 'Unauthorized' };
  }
  try {
    const event = await resolveEventForAdmin(slug, eventId);
    if ('error' in event) {
      return { success: false, error: event.error };
    }

    if (!reviewerId) {
      return { success: false, error: 'Reviewer not found' };
    }

    const existing = await prisma.cfpReviewer.findFirst({
      where: { id: reviewerId, eventId: event.id },
      select: { id: true, email: true },
    });
    if (!existing) {
      return { success: false, error: 'Reviewer not found' };
    }

    const result = await prisma.cfpReviewer.updateMany({
      where: {
        id: reviewerId,
        eventId: event.id,
      },
      data: {
        status: 'REMOVED',
        inviteTokenJti: null,
        inviteTokenExpiresAt: null,
        inviteTokenUsedAt: new Date(),
      },
    });

    if (result.count === 0) {
      return { success: false, error: 'Reviewer not found' };
    }

    try {
      await softRemoveEventMemberReviewer({
        eventId: event.id,
        email: existing.email,
      });
    } catch (syncError) {
      log.error('EventMember REVIEWER soft-remove sync failed (non-fatal):', syncError);
    }

    revalidatePath(`/organizer/events/${event.slug}/cfp`);
    return { success: true };
  } catch (error) {
    if (error instanceof DemoModeMutationError) {
      return { success: false, error: 'Demo mode is read-only' };
    }
    log.error('Error removing CFP reviewer:', error);
    return { success: false, error: 'Failed to remove reviewer' };
  }
}
