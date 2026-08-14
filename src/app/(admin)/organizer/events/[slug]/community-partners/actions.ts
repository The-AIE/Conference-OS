'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createLogger } from "@/lib/logger";
import { revalidatePath } from 'next/cache';
import { requireAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';
import {
  parseCommunityPartnerInput,
  type CommunityPartnerFormInput,
} from '@/lib/community-partners-core';
import {
  createCommunityPartner,
  deleteCommunityPartner,
  updateCommunityPartner,
} from '@/lib/community-partners';

const log = createLogger("slug-community-partners-actions");

interface ActionResult {
  success: boolean;
  error?: string;
  id?: string;
}

async function resolveEventBySlug(slug: string) {
  return prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true },
  });
}

function refresh(slug: string) {
  revalidatePath(`/organizer/events/${slug}/community-partners`);
  revalidatePath(`/organizer/events/${slug}/scholarships`);
  revalidatePath(`/organizer/events/${slug}/sponsorship`);
  revalidatePath(`/events/${slug}`);
  revalidatePath(`/events/${slug}/sponsors`);
}

export async function createCommunityPartnerAction(
  slug: string,
  eventId: string,
  input: CommunityPartnerFormInput
): Promise<ActionResult> {
  try {
    await requireAdmin();
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }

    const parsed = parseCommunityPartnerInput(input);
    if (!parsed.ok) return { success: false, error: parsed.error };

    const created = await createCommunityPartner(event.id, parsed.value);
    refresh(slug);
    return { success: true, id: created.id };
  } catch (error) {
    log.error('createCommunityPartnerAction failed:', error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : 'Failed to create community partner',
    };
  }
}

export async function updateCommunityPartnerAction(
  slug: string,
  partnerId: string,
  input: CommunityPartnerFormInput
): Promise<ActionResult> {
  try {
    await requireAdmin();
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const parsed = parseCommunityPartnerInput(input);
    if (!parsed.ok) return { success: false, error: parsed.error };

    await updateCommunityPartner(event.id, partnerId, parsed.value);
    refresh(slug);
    return { success: true, id: partnerId };
  } catch (error) {
    log.error('updateCommunityPartnerAction failed:', error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : 'Failed to update community partner',
    };
  }
}

export async function deleteCommunityPartnerAction(
  slug: string,
  partnerId: string
): Promise<ActionResult> {
  try {
    await requireAdmin();
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };

    await deleteCommunityPartner(event.id, partnerId);
    refresh(slug);
    return { success: true };
  } catch (error) {
    log.error('deleteCommunityPartnerAction failed:', error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : 'Failed to delete community partner',
    };
  }
}
