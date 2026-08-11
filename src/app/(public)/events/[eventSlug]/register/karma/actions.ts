'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { headers } from 'next/headers';
import { getCurrentUser, requireAuth } from '@/lib/auth';
import { prisma } from '@/lib/db';
import {
  awardClickOutKarma,
  subscribeNewsletterForKarma,
} from '@/lib/karma-signup';

export type KarmaStepActionResult =
  | {
      ok: true;
      awarded?: boolean;
      points?: number;
      alreadyAwarded?: boolean;
      targetUrl?: string | null;
      message?: string;
    }
  | { ok: false; error: string };

async function clientIp(): Promise<string | null> {
  try {
    const h = await headers();
    const fwd = h.get('x-forwarded-for');
    if (fwd) return fwd.split(',')[0]?.trim() || null;
    return h.get('x-real-ip');
  } catch {
    return null;
  }
}

/**
 * CLICK_OUT follow: award on click, return targetUrl for window.open.
 * No verification of the follow itself (#1066 constraint 1).
 */
export async function awardFollowClickAction(
  activityKey: string,
  eventId?: string | null
): Promise<KarmaStepActionResult> {
  try {
    const clerkUserId = await requireAuth();
    const result = await awardClickOutKarma({
      clerkUserId,
      activityKey,
      eventId: eventId ?? null,
    });

    if (!result.awarded) {
      if (result.reason === 'already_awarded') {
        return {
          ok: true,
          awarded: false,
          alreadyAwarded: true,
          targetUrl: 'targetUrl' in result ? result.targetUrl : null,
        };
      }
      if (result.reason === 'invalid_fulfillment') {
        return { ok: false, error: 'This action is not a click-out follow.' };
      }
      if (result.reason === 'missing_target') {
        return { ok: false, error: 'Follow URL is not configured yet.' };
      }
      if (result.reason === 'missing_activity') {
        return { ok: false, error: 'Activity not found.' };
      }
      if (result.reason === 'inactive_activity') {
        return { ok: false, error: 'This action is not available.' };
      }
      return { ok: false, error: 'Could not award karma.' };
    }

    return {
      ok: true,
      awarded: true,
      points: result.points,
      targetUrl: result.targetUrl,
    };
  } catch (err) {
    console.error('awardFollowClickAction failed:', err);
    return { ok: false, error: 'Could not award karma. Try signing in again.' };
  }
}

/**
 * Newsletter IN_APP subscribe with explicit consent + Beehiiv success gate.
 */
export async function subscribeNewsletterKarmaAction(input: {
  activityKey: string;
  consent: boolean;
  consentText: string;
  eventId?: string | null;
  eventSlug?: string | null;
}): Promise<KarmaStepActionResult> {
  try {
    const clerkUserId = await requireAuth();
    const user = await getCurrentUser();
    const email = user?.email?.trim().toLowerCase();
    if (!email) {
      return {
        ok: false,
        error: 'Your account needs an email address to subscribe.',
      };
    }

    let eventEsp: {
      slug: string;
      espEnabled: boolean;
      espProvider: string | null;
      espListId: string | null;
    } | null = null;

    if (input.eventId) {
      const event = await prisma.event.findUnique({
        where: { id: input.eventId },
        select: {
          slug: true,
          espEnabled: true,
          espProvider: true,
          espListId: true,
        },
      });
      if (event) {
        eventEsp = {
          slug: event.slug,
          espEnabled: event.espEnabled,
          espProvider: event.espProvider ? String(event.espProvider) : null,
          espListId: event.espListId,
        };
      }
    }

    const result = await subscribeNewsletterForKarma({
      clerkUserId,
      activityKey: input.activityKey,
      email,
      consent: input.consent === true,
      consentText: input.consentText,
      eventId: input.eventId ?? null,
      eventSlug: input.eventSlug ?? eventEsp?.slug ?? null,
      eventEsp,
      sourceIp: await clientIp(),
    });

    if (!result.ok) {
      return { ok: false, error: result.message };
    }

    return {
      ok: true,
      awarded: result.awarded,
      points: result.points,
      alreadyAwarded: result.alreadySubscribed,
      message: result.awarded
        ? undefined
        : result.alreadySubscribed
          ? 'Already completed.'
          : 'Subscribed.',
    };
  } catch (err) {
    console.error('subscribeNewsletterKarmaAction failed:', err);
    return { ok: false, error: 'Subscribe failed. Please try again.' };
  }
}
