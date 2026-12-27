'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { assertNotBot } from '@/lib/bot-protection';
import { ApplicationClosedError, applicationSchema, recordApplication } from '@/lib/community-partner-application';
import { prisma } from '@/lib/db';
import { assertNotDemoEvent, DemoModeMutationError } from '@/lib/demo-mode-guard';
import { assertPublicActionRateLimit } from '@/lib/rate-limit';
import { sendEmail } from '@/lib/resend';
import { escapeHtml } from '@/lib/safe-html';

// server-action-guard: public — /events/[eventSlug]/community-partners/apply accepts applications only after assertPublicActionRateLimit and assertNotBot.
export async function submitCommunityPartnerApplication(
  eventSlug: string,
  data: unknown,
  companyUrl: string
): Promise<{ success: true } | { success: false; error: string }> {
  const limit = await assertPublicActionRateLimit('public:community-partner-application-submit', 'publicForm');
  if (!limit.ok) return { success: false, error: limit.error };
  const bot = await assertNotBot();
  if (!bot.ok) return { success: false, error: bot.error };
  if (companyUrl !== '') return { success: true };

  const parsed = applicationSchema.safeParse(data);
  if (!parsed.success) {
    return { success: false, error: 'Check your group details, website and organizer names. Use a different valid email for each organizer.' };
  }
  if (typeof eventSlug !== 'string' || !eventSlug) return { success: false, error: 'Event unavailable.' };
  try {
    const event = await prisma.event.findUnique({
      where: { slug: eventSlug },
      select: { id: true, visibility: true, status: true },
    });
    if (!event || event.visibility === 'PRIVATE' || event.status !== 'PUBLISHED') {
      return { success: false, error: 'Applications are closed for this event.' };
    }
    await assertNotDemoEvent(event.id);
    await recordApplication(prisma, { id: event.id, slug: eventSlug }, parsed.data, (to, id, eventName) => {
      const text = `We received your community partner application for ${eventName}. The event team will review it. No organizer access has been granted.`;
      return sendEmail({
        to, subject: 'Community partner application received',
        text, html: `<p>${escapeHtml(text)}</p>`, idempotencyKey: `community-application-${id}`,
      });
    });
    return { success: true };
  } catch (error) {
    if (error instanceof ApplicationClosedError) {
      return { success: false, error: 'Applications are closed for this event.' };
    }
    if (error instanceof DemoModeMutationError) return { success: false, error: error.message };
    return { success: false, error: 'We could not confirm your application. Try again using this form.' };
  }
}
