'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { z } from 'zod';
import { revalidatePath } from 'next/cache';
import { prisma } from '@/lib/db';
import { requireEventPermission } from '@/lib/event-permission';
import { setBoothPurchaseAccess } from '@/lib/services/sponsor-booths';
import { sponsorshipActionFailure, type SponsorshipActionResult } from '@/lib/services/sponsorship-action-result';

export async function setBoothPurchaseAccessAction(
  slug: string, eventSponsorId: string, purchaseId: string, enabled: boolean,
): Promise<SponsorshipActionResult> {
  try {
    const id = z.string().min(1);
    z.tuple([id, id, id, z.boolean()]).parse([slug, eventSponsorId, purchaseId, enabled]);
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await prisma.event.findUnique({ where: { slug }, select: { id: true } });
    if (!event) return { success: false, error: 'Event not found' };
    await setBoothPurchaseAccess(event.id, eventSponsorId, purchaseId, enabled);
    revalidatePath(`/organizer/events/${slug}/sponsorship`);
    revalidatePath(`/sponsor/${eventSponsorId}`);
    return { success: true };
  } catch (error) {
    return sponsorshipActionFailure(error);
  }
}
