'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { revalidatePath } from 'next/cache';
import { declineApplication, type ApplicationStatus } from '@/lib/community-partner-application-review';
import { prisma } from '@/lib/db';
import { requireEventMemberAction } from '@/lib/event-member';
import { createLogger } from '@/lib/logger';

const log = createLogger('community-applications-actions');

export type DeclineActionResult =
  | { success: true; status: 'DECLINED' }
  | { success: false; error: string; status?: ApplicationStatus };

const MESSAGES = {
  forbidden: 'Not authorized for this event',
  not_found: 'Application not found',
  demo: 'Changes are not saved in Demo Mode.',
} as const;

/** Decline one pending application. There is no approve action until #888. */
export async function declineCommunityApplicationAction(
  slug: string,
  eventId: string,
  applicationId: string,
): Promise<DeclineActionResult> {
  try {
    const access = await requireEventMemberAction(eventId, 'event:manage', { linkIdentity: false });
    if (!access) return { success: false, error: MESSAGES.forbidden };
    if (typeof slug !== 'string' || typeof applicationId !== 'string') {
      return { success: false, error: MESSAGES.not_found };
    }
    const event = await prisma.event.findUnique({ where: { slug }, select: { id: true } });
    if (!event || event.id !== eventId) return { success: false, error: MESSAGES.not_found };

    const result = await declineApplication({ eventId: event.id, applicationId });
    if (result.ok) {
      revalidatePath(`/organizer/events/${slug}/community-applications`);
      return { success: true, status: 'DECLINED' };
    }
    if (result.reason === 'already_decided') {
      revalidatePath(`/organizer/events/${slug}/community-applications`);
      return {
        success: false, status: result.status,
        error: result.status === 'DECLINED'
          ? 'This application was already declined. Nothing changed.'
          : 'This application was already decided. Nothing changed.',
      };
    }
    return { success: false, error: MESSAGES[result.reason] };
  } catch (error) {
    // Applicant details must never reach the log.
    log.error('declineCommunityApplicationAction failed', undefined, {
      name: error instanceof Error ? error.name : 'unknown',
    });
    return { success: false, error: 'Could not decline the application. Try again.' };
  }
}
