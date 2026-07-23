/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure referral helpers (edge-safe). DB work lives in `@/lib/referral`.
 * Used by middleware (cookie capture) and share URL builders.
 */

/** Cookie holding the inbound referral code for conversion attribution. */
export const REFERRAL_COOKIE = 'cos_ref';

/**
 * Cookie set after a click is counted for a code (light per-browser dedupe).
 * Value is the code last counted.
 */
export const REFERRAL_COUNTED_COOKIE = 'cos_ref_counted';

export const REFERRAL_COOKIE_MAX_AGE = 90 * 24 * 60 * 60;

/** Channels that map to share intents / personal links. */
export const REFERRAL_CHANNELS = [
  'linkedin',
  'x',
  'facebook',
  'link',
] as const;

export type ReferralChannel = (typeof REFERRAL_CHANNELS)[number];

/** Short URL-safe codes: 6–16 alphanumerics (case-insensitive stored upper). */
const CODE_PATTERN = /^[A-Za-z0-9]{6,16}$/;

const CODE_ALPHABET =
  'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no ambiguous 0/O/1/I

export function isReferralChannel(value: string): value is ReferralChannel {
  return (REFERRAL_CHANNELS as readonly string[]).includes(value);
}

/** Normalize and validate a raw `?ref=` value. Returns uppercase or null. */
export function normalizeReferralCode(
  raw: string | null | undefined
): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().toUpperCase();
  if (!CODE_PATTERN.test(cleaned)) return null;
  return cleaned;
}

/** Generate a short unique referral code (collision handled by caller). */
export function generateReferralCode(length = 8): string {
  const len = Math.min(Math.max(length, 6), 16);
  let out = '';
  const bytes = new Uint8Array(len);
  // Prefer Web Crypto (edge + node); fall back for unit tests without crypto.
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < len; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  for (let i = 0; i < len; i++) {
    out += CODE_ALPHABET[bytes[i]! % CODE_ALPHABET.length];
  }
  return out;
}

/**
 * Append `?ref=CODE` (and optional UTM) to a path or absolute URL.
 * Preserves existing query string.
 */
export function buildTrackedShareUrl(
  baseUrl: string,
  code: string,
  channel: ReferralChannel
): string {
  const normalized = normalizeReferralCode(code);
  if (!normalized) return baseUrl;

  try {
    // Absolute URL
    if (/^https?:\/\//i.test(baseUrl)) {
      const url = new URL(baseUrl);
      url.searchParams.set('ref', normalized);
      url.searchParams.set('utm_source', channel);
      url.searchParams.set(
        'utm_medium',
        channel === 'link' ? 'referral' : 'social'
      );
      url.searchParams.set('utm_campaign', 'karma-share');
      url.searchParams.set('utm_content', normalized);
      return url.toString();
    }

    // Path-only (relative)
    const [pathAndQuery, hash = ''] = baseUrl.split('#', 2);
    const [path, existingQuery = ''] = (pathAndQuery ?? baseUrl).split('?', 2);
    const params = new URLSearchParams(existingQuery);
    params.set('ref', normalized);
    params.set('utm_source', channel);
    params.set('utm_medium', channel === 'link' ? 'referral' : 'social');
    params.set('utm_campaign', 'karma-share');
    params.set('utm_content', normalized);
    const qs = params.toString();
    const withQuery = qs ? `${path}?${qs}` : path;
    return hash ? `${withQuery}#${hash}` : withQuery!;
  } catch {
    return baseUrl;
  }
}

/** Platform share intent URLs (open in new tab / window). */
export function buildPlatformShareIntentUrl(
  channel: Exclude<ReferralChannel, 'link'>,
  trackedUrl: string,
  title: string
): string {
  const encodedUrl = encodeURIComponent(trackedUrl);
  const encodedTitle = encodeURIComponent(title);

  switch (channel) {
    case 'linkedin':
      return `https://www.linkedin.com/sharing/share-offsite/?url=${encodedUrl}`;
    case 'x':
      return `https://twitter.com/intent/tweet?url=${encodedUrl}&text=${encodedTitle}`;
    case 'facebook':
      return `https://www.facebook.com/sharer/sharer.php?u=${encodedUrl}`;
    default: {
      const _exhaustive: never = channel;
      return _exhaustive;
    }
  }
}

/**
 * Prefer cookie ref, then last-touch utm_content when it looks like a code.
 * Campaign "karma-share" alone is not enough without a code.
 */
export function resolveReferralCodeFromAttribution(input: {
  cookieCode?: string | null;
  utmContent?: string | null;
  utmCampaign?: string | null;
  utmSource?: string | null;
}): string | null {
  const fromCookie = normalizeReferralCode(input.cookieCode);
  if (fromCookie) return fromCookie;

  const fromContent = normalizeReferralCode(input.utmContent);
  if (fromContent) return fromContent;

  return null;
}

/** UTC calendar day key for share-intent idempotency (YYYY-MM-DD). */
export function utcDayKey(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}
