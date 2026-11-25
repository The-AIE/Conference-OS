'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { cookies } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { assertNotBot } from '@/lib/bot-protection';
import { eventAccessCookieName } from '@/lib/event-access';
import {
  assertNotDemoEvent,
  DemoModeMutationError,
} from '@/lib/demo-mode-guard';
import { createLogger } from '@/lib/logger';
import { resolvePublicEventAccess } from '@/lib/public-event-access';
import { assertPublicActionRateLimit } from '@/lib/rate-limit';
import { submitVolunteerApplication } from '@/lib/volunteer-program-service';
import type { PublicWaiverText } from '@/lib/volunteer-program-core';

const log = createLogger('volunteer-interest-action');

const NOT_AVAILABLE = 'Volunteer interest is not available for this event.';
const GENERIC_FAILURE =
  'Volunteer interest could not be submitted. Please try again.';

export type VolunteerInterestActionResult =
  | { ok: true; value: { status: 'accepted' } }
  | {
      ok: false;
      code: string;
      message: string;
      waiver?: PublicWaiverText;
    };

/**
 * Public general-interest application. Rate limit and bot classification
 * run before any event lookup. Password access is checked on this action,
 * not inherited from the page. The service receives the event id from that
 * lookup. Client event ids, actor ids, and timestamps are not forwarded.
 */
// server-action-guard: public — /events/[eventSlug]/volunteers interest calls assertPublicActionRateLimit public:volunteer-interest, assertNotBot, and resolvePublicEventAccess
export async function submitVolunteerInterestAction(
  eventSlug: string,
  input: unknown,
): Promise<VolunteerInterestActionResult> {
  const rl = await assertPublicActionRateLimit(
    'public:volunteer-interest',
    'publicForm',
  );
  if (!rl.ok) {
    return { ok: false, code: 'rate_limited', message: rl.error };
  }

  const bot = await assertNotBot();
  if (!bot.ok) {
    return { ok: false, code: 'bot', message: bot.error };
  }

  const slug = typeof eventSlug === 'string' ? eventSlug : '';
  const store = await cookies();
  const token = store.get(eventAccessCookieName(slug))?.value;
  const access = await resolvePublicEventAccess(slug, token);
  if (!access.ok) {
    return { ok: false, code: 'not_available', message: NOT_AVAILABLE };
  }

  try {
    await assertNotDemoEvent(access.event.id);
  } catch (error) {
    if (error instanceof DemoModeMutationError) {
      return { ok: false, code: 'demo', message: error.message };
    }
    log.error('submitVolunteerInterest demo check failed', error, {
      eventId: access.event.id,
    });
    return { ok: false, code: 'unavailable', message: GENERIC_FAILURE };
  }

  try {
    const result = await submitVolunteerApplication(access.event.id, input);
    if (!result.ok) {
      return {
        ok: false,
        code: result.code,
        message: result.message,
        ...(result.waiver ? { waiver: result.waiver } : {}),
      };
    }
    revalidatePath(`/events/${access.event.slug}/volunteers`);
    revalidatePath(`/organizer/events/${access.event.slug}/volunteers`);
    return { ok: true, value: { status: 'accepted' } };
  } catch (error) {
    log.error('submitVolunteerInterest failed', error, {
      eventId: access.event.id,
    });
    return { ok: false, code: 'unavailable', message: GENERIC_FAILURE };
  }
}
