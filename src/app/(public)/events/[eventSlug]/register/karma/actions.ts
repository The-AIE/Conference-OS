'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { getCurrentUser, requireAuth } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { createLogger } from '@/lib/logger';
import {
  checkRateLimitPreset,
  clientIpFromHeaders,
  rateLimitActionError,
} from '@/lib/rate-limit';
import {
  awardClickOutKarma,
  subscribeNewsletterForKarma,
} from '@/lib/karma-signup';

const log = createLogger('karma-step-actions');

export type KarmaStepActionResult =
  | {
      ok: true;
      awarded?: boolean;
      points?: number;
      alreadyAwarded?: boolean;
      targetUrl?: string | null;
      message?: string;
      confirmationPending?: boolean;
    }
  | { ok: false; error: string };

type KarmaEventContextInput = {
  eventId?: string | null;
  eventSlug?: string | null;
};

type KarmaEventContext = {
  id: string;
  slug: string;
  espEnabled: boolean;
  espProvider: string | null;
  espListId: string | null;
};

/** Resolve client routing hints to one canonical database event. */
async function resolveKarmaEventContext(
  input: KarmaEventContextInput = {}
): Promise<KarmaEventContext | null> {
  const requestedId = input.eventId?.trim() || null;
  const requestedSlug = input.eventSlug?.trim() || null;
  if (!requestedId && !requestedSlug) return null;

  const event = await prisma.event.findUnique({
    where: requestedSlug ? { slug: requestedSlug } : { id: requestedId! },
    select: {
      id: true,
      slug: true,
      espEnabled: true,
      espProvider: true,
      espListId: true,
    },
  });
  if (
    !event ||
    (requestedId !== null && event.id !== requestedId) ||
    (requestedSlug !== null && event.slug !== requestedSlug)
  ) {
    throw new Error('Event context does not match the requested route.');
  }

  return {
    id: event.id,
    slug: event.slug,
    espEnabled: event.espEnabled,
    espProvider: event.espProvider ? String(event.espProvider) : null,
    espListId: event.espListId,
  };
}

async function resolveSiteOrganizationId(): Promise<string | null> {
  const organization = await prisma.organization.findFirst({
    select: { id: true },
    orderBy: { createdAt: 'asc' },
  });
  return organization?.id ?? null;
}

/**
 * CLICK_OUT follow: award on click, return targetUrl for window.open.
 * No verification of the follow itself (#1066 constraint 1).
 */
export async function awardFollowClickAction(
  activityKey: string,
  eventContext: KarmaEventContextInput = {}
): Promise<KarmaStepActionResult> {
  try {
    const clerkUserId = await requireAuth();
    const [event, organizationId] = await Promise.all([
      resolveKarmaEventContext(eventContext),
      resolveSiteOrganizationId(),
    ]);
    const result = await awardClickOutKarma({
      clerkUserId,
      activityKey,
      eventId: event?.id ?? null,
      organizationId,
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
      if (result.reason === 'invalid_scope') {
        return { ok: false, error: 'This action is not available here.' };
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
    log.error('awardFollowClickAction failed:', err);
    return { ok: false, error: 'Could not award karma. Try signing in again.' };
  }
}

/**
 * Newsletter IN_APP subscribe with explicit consent + Beehiiv success gate.
 */
export async function subscribeNewsletterKarmaAction(input: {
  activityKey: string;
  consent: boolean;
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

    const [event, organizationId, sourceIp] = await Promise.all([
      resolveKarmaEventContext(input),
      resolveSiteOrganizationId(),
      clientIpFromHeaders(),
    ]);
    const rateLimit = await checkRateLimitPreset(
      'public:karma-newsletter',
      `${clerkUserId}:${sourceIp}`,
      'publicSensitive'
    );
    if (!rateLimit.allowed) {
      return {
        ok: false,
        error: rateLimitActionError(
          rateLimit,
          'Too many subscribe attempts. Try again in a minute.'
        ).error,
      };
    }

    const result = await subscribeNewsletterForKarma({
      clerkUserId,
      activityKey: input.activityKey,
      email,
      consent: input.consent === true,
      eventId: event?.id ?? null,
      eventSlug: event?.slug ?? null,
      organizationId,
      eventEsp: event,
      sourceIp: sourceIp === 'unknown' ? null : sourceIp,
    });

    if (!result.ok) {
      return { ok: false, error: result.message };
    }

    return {
      ok: true,
      awarded: result.awarded,
      points: result.points,
      alreadyAwarded: result.alreadySubscribed,
      confirmationPending: result.confirmationPending,
      message: result.confirmationPending
        ? 'Check your inbox and confirm the subscription, then try again to earn karma.'
        : result.awarded
          ? undefined
          : result.alreadySubscribed
            ? 'Already completed.'
            : 'Subscribed.',
    };
  } catch (err) {
    log.error('subscribeNewsletterKarmaAction failed:', err);
    return { ok: false, error: 'Subscribe failed. Please try again.' };
  }
}
