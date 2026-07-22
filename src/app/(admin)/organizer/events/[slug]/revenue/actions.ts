'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { requireAdmin, getCurrentUser } from '@/lib/auth';
import { revalidatePath } from 'next/cache';
import { setRevenueTarget } from '@/lib/services/revenue-dashboard';

interface ActionResult {
  success: boolean;
  error?: string;
}

export async function setRevenueTargetAction(
  slug: string,
  eventId: string,
  streamKey: string,
  targetCents: number
): Promise<ActionResult> {
  try {
    await requireAdmin();
    const user = await getCurrentUser();
    await setRevenueTarget(eventId, streamKey, targetCents, user?.id);
    revalidatePath(`/organizer/events/${slug}/revenue`);
    return { success: true };
  } catch (error) {
    console.error('Revenue target action failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Something went wrong',
    };
  }
}
