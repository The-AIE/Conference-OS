'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { revalidatePath } from 'next/cache';
import { prisma } from '@/lib/db';
import { requireAdmin } from '@/lib/auth';
import { normalizeCfpReviewerEmail } from '@/lib/cfp-reviewer-access';
import { assertNotDemoEvent, DemoModeMutationError } from '@/lib/demo-mode-guard';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function resolveEventForAdmin(
  slug: string,
  eventId: string
): Promise<{ id: string; slug: string; adminId: string } | { error: string }> {
  const adminId = await requireAdmin().catch(() => null);
  if (!adminId) {
    return { error: 'Unauthorized' };
  }

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true },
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

/**
 * Invite or re-invite a CFP reviewer by email (assignment key).
 * Upserts on @@unique([eventId, email]); re-invite from REMOVED restores INVITED.
 */
export async function addCfpReviewer(
  slug: string,
  eventId: string,
  email: string,
  name?: string | null
): Promise<{ success: boolean; error?: string; id?: string }> {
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
        // Re-invite: clear REMOVED, keep clerkUserId if they previously linked.
        status: 'INVITED',
        name: optionalName ?? undefined,
        invitedByClerkId: event.adminId,
      },
      select: { id: true },
    });

    revalidatePath(`/organizer/events/${event.slug}/cfp`);
    return { success: true, id: reviewer.id };
  } catch (error) {
    if (error instanceof DemoModeMutationError) {
      return { success: false, error: 'Demo mode is read-only' };
    }
    console.error('Error adding CFP reviewer:', error);
    return { success: false, error: 'Failed to add reviewer' };
  }
}

/**
 * Soft-remove a reviewer (status=REMOVED). Does not hard-delete or cascade scores.
 */
export async function removeCfpReviewer(
  slug: string,
  eventId: string,
  reviewerId: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const event = await resolveEventForAdmin(slug, eventId);
    if ('error' in event) {
      return { success: false, error: event.error };
    }

    if (!reviewerId) {
      return { success: false, error: 'Reviewer not found' };
    }

    const result = await prisma.cfpReviewer.updateMany({
      where: {
        id: reviewerId,
        eventId: event.id,
      },
      data: {
        status: 'REMOVED',
      },
    });

    if (result.count === 0) {
      return { success: false, error: 'Reviewer not found' };
    }

    revalidatePath(`/organizer/events/${event.slug}/cfp`);
    return { success: true };
  } catch (error) {
    if (error instanceof DemoModeMutationError) {
      return { success: false, error: 'Demo mode is read-only' };
    }
    console.error('Error removing CFP reviewer:', error);
    return { success: false, error: 'Failed to remove reviewer' };
  }
}
