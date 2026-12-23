'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { z } from 'zod';
import { prisma } from '@/lib/db';
import { getCurrentUser } from '@/lib/auth';
import { requireEventMemberAction } from '@/lib/event-member';
import { assertPublicActionRateLimit } from '@/lib/rate-limit';
import { isSchedulePublished } from '@/lib/schedule-visibility';
import { resolveVirtualSessionJoinUrl } from '@/lib/webinar-providers';
import { createLogger } from '@/lib/logger';

const log = createLogger('virtual-join');
const inputSchema = z.object({ eventSlug: z.string().min(1).max(200), sessionId: z.string().min(1).max(200) });
type JoinResult = { success: true; joinUrl: string | null } | { success: false; error: string };

// server-action-guard: public — rate-limited entry; confirmed event registration or event:manage required before reading join URLs
export async function getVirtualSessionJoinUrl(eventSlug: string, sessionId: string): Promise<JoinResult> {
  const rl = await assertPublicActionRateLimit('public:virtual-join', 'publicForm');
  if (!rl.ok) return { success: false, error: rl.error };
  if (!inputSchema.safeParse({ eventSlug, sessionId }).success) return { success: false, error: 'Invalid session.' };
  try {
    const user = await getCurrentUser();
    const denied: JoinResult = { success: false, error: 'Register for this event and sign in to join live sessions.' };
    if (!user) return denied;
    const session = await prisma.session.findFirst({
      where: { id: sessionId, isPublished: true, event: { slug: eventSlug } },
      select: { id: true, eventId: true, event: { select: { scheduleStatus: true } } },
    });
    if (!session || !isSchedulePublished(session.event.scheduleStatus)) return denied;
    const registration = await prisma.registration.findFirst({
      where: { eventId: session.eventId, clerkUserId: user.id, status: 'CONFIRMED' },
      select: { id: true },
    });
    if (!registration && !await requireEventMemberAction(session.eventId, 'event:manage')) return denied;
    const virtual = await prisma.virtualSession.findFirst({
      where: { sessionId: session.id, session: { eventId: session.eventId } },
      select: { provider: true, joinUrl: true, registrationUrl: true, streamUrl: true, youtubeVideoId: true },
    });
    return { success: true, joinUrl: virtual ? resolveVirtualSessionJoinUrl(virtual) : null };
  } catch (error) {
    log.error('Unable to load join details', { error });
    return { success: false, error: 'Unable to load join details.' };
  }
}
