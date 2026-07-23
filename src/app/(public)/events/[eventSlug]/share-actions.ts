'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { getCurrentUser } from '@/lib/auth';
import {
  ensureReferral,
  isReferralChannel,
  recordShareIntent,
  type ReferralChannel,
} from '@/lib/referral';
import { headers } from 'next/headers';

function originFromHeaders(h: Headers): string | null {
  const host = h.get('x-forwarded-host') ?? h.get('host');
  if (!host) return null;
  const proto = h.get('x-forwarded-proto') ?? 'https';
  return `${proto}://${host}`;
}

/**
 * Signed-in share intent: ensure Referral, award share_content (idempotent),
 * return tracked + platform URLs. Anonymous users get an untracked share URL.
 */
export async function shareEventIntent(input: {
  eventId: string;
  eventSlug: string;
  channel: string;
  /** Optional path override (session/speaker). Defaults to event page. */
  path?: string;
  title?: string;
}): Promise<
  | {
      ok: true;
      trackedUrl: string;
      platformUrl: string | null;
      code: string | null;
      karmaAwarded: boolean;
      signedIn: boolean;
    }
  | { ok: false; error: string }
> {
  if (!isReferralChannel(input.channel)) {
    return { ok: false, error: 'Unsupported share channel' };
  }
  const channel = input.channel as ReferralChannel;
  if (!input.eventId?.trim() || !input.eventSlug?.trim()) {
    return { ok: false, error: 'Missing event' };
  }

  const user = await getCurrentUser().catch(() => null);
  const h = await headers();
  const origin = originFromHeaders(h) ?? '';
  const path =
    input.path?.trim() ||
    `/events/${encodeURIComponent(input.eventSlug.trim())}`;
  const pageUrl = origin ? `${origin}${path.startsWith('/') ? path : `/${path}`}` : path;
  const title = input.title?.trim() || 'Join me at this event';

  const result = await recordShareIntent({
    clerkUserId: user?.id ?? null,
    eventId: input.eventId,
    channel,
    pageUrl,
    title,
  });

  if (!result.ok) {
    return { ok: false, error: result.error };
  }

  return {
    ok: true,
    trackedUrl: result.trackedUrl,
    platformUrl: result.platformUrl,
    code: result.code,
    karmaAwarded: result.karmaAwarded,
    signedIn: !result.anonymous,
  };
}

/**
 * Ensure a personal referral link (channel=link) for the signed-in user and
 * return the absolute tracked URL for the event/register page.
 */
export async function getOrCreatePersonalReferralLink(input: {
  eventId: string;
  eventSlug: string;
  /** Default: event register path. */
  path?: string;
}): Promise<
  | { ok: true; code: string; url: string; clicks: number; conversions: number }
  | { ok: false; error: string }
> {
  const user = await getCurrentUser().catch(() => null);
  if (!user?.id) {
    return { ok: false, error: 'Sign in to get a personal referral link' };
  }
  if (!input.eventId?.trim() || !input.eventSlug?.trim()) {
    return { ok: false, error: 'Missing event' };
  }

  const referral = await ensureReferral({
    referrerClerkId: user.id,
    eventId: input.eventId,
    channel: 'link',
  });

  const h = await headers();
  const origin = originFromHeaders(h) ?? '';
  const path =
    input.path?.trim() ||
    `/events/${encodeURIComponent(input.eventSlug.trim())}/register`;
  const base = origin
    ? `${origin}${path.startsWith('/') ? path : `/${path}`}`
    : path;

  const { buildTrackedShareUrl } = await import('@/lib/referral');
  const url = buildTrackedShareUrl(base, referral.code, 'link');

  return {
    ok: true,
    code: referral.code,
    url,
    clicks: referral.clicks,
    conversions: referral.conversions,
  };
}
