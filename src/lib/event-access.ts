/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Password primitives only; public-event-access.ts also checks publication and staff access.
 * Password-protected events use bcrypt hashes and
 * short-lived event-slug-scoped httpOnly cookies signed with HMAC-SHA256, base64url encoding, and
 * timing-safe verification.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { resolveSigningSecret } from '@/lib/hmac-signing-secret';
import { checkRateLimitPreset, _resetRateLimitForTests } from '@/lib/rate-limit';

/** Cookie Max-Age / token TTL: 24 hours (short-lived unlock). */
const EVENT_ACCESS_COOKIE_MAX_AGE_SEC = 60 * 60 * 24;
export const EVENT_ACCESS_COOKIE_TTL_MS =
  EVENT_ACCESS_COOKIE_MAX_AGE_SEC * 1000;

/** bcrypt cost — matches `src/lib/api-keys.ts`. */
const EVENT_ACCESS_BCRYPT_ROUNDS = 10;

/** Password attempt rate limit: max attempts per window per key. */
export const EVENT_ACCESS_RATE_LIMIT_MAX = 10;

export type EventVisibilityValue = 'PUBLIC' | 'PRIVATE' | null | undefined;

export type EventAccessCookieEnv = Readonly<Record<string, string | undefined>>;

export type EventAccessCookiePayload = {
  /** Event slug the unlock is scoped to. */
  slug: string;
  /** Unix ms issued-at. */
  iat: number;
  kind: 'event_access';
};

function accessSecret(env: EventAccessCookieEnv = process.env): string {
  return resolveSigningSecret(
    ['EVENT_ACCESS_SECRET', 'NEXTAUTH_SECRET', 'CLERK_SECRET_KEY'],
    'event-access-dev-only',
    env,
    env.NODE_ENV === 'development'
  );
}

function passwordSigningKey(hash: string, env: EventAccessCookieEnv): string {
  // The password hash never enters the cookie. Rotation changes its signing key.
  return createHmac('sha256', accessSecret(env)).update(hash).digest('base64url');
}
function signBody(body: string, hash: string, env: EventAccessCookieEnv): string {
  return createHmac('sha256', passwordSigningKey(hash, env)).update(body).digest('base64url');
}

function verifySig(
  body: string,
  sig: string,
  hash: string,
  env: EventAccessCookieEnv = process.env
): boolean {
  const expected = signBody(body, hash, env);
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
    return true;
  } catch {
    return false;
  }
}

/** Only the exact password form is exempt; callers pass the request URL pathname. */
export function isEventAccessPath(pathname: string, eventSlug: string): boolean {
  return pathname === `/events/${eventSlug}/access` || pathname === `/events/${eventSlug}/access/`;
}

// Exact bearer routes and the token checks their handlers already perform (#528).
export const EVENT_CAPABILITY_ROUTES = [
  ['/events/[^/]+/register/group', '(public)/events/[eventSlug]/register/group/page.tsx', 'prisma.groupOrder.findFirst'],
  ['/events/[^/]+/reviewer', '(public)/events/[eventSlug]/reviewer/page.tsx', 'getEventCfpReviewerAccess'],
  ['/events/[^/]+/invite/([^/]+)', '(public)/events/[eventSlug]/invite/[claimToken]/page.tsx', 'prisma.invitee.findUnique'],
  ['/events/[^/]+/sponsor-claim/([^/]+)', '(public)/events/[eventSlug]/sponsor-claim/[claimToken]/page.tsx', 'findCompTicketByClaimToken'],
  ['/events/[^/]+/reviewer-invite/([^/]+)', '(public)/events/[eventSlug]/reviewer-invite/[token]/page.tsx', 'verifyCfpReviewerInviteToken'],
  ['/events/[^/]+/register/group/claim/([^/]+)', '(public)/events/[eventSlug]/register/group/claim/[claimToken]/page.tsx', 'prisma.groupSeat.findUnique'],
  ['/events/[^/]+/media/resources/([^/]+)', '(public)/events/[eventSlug]/media/resources/[accessToken]/page.tsx', 'resolveMediaResourcesAccess'],
  ['/api/events/[^/]+/media/resources/([^/]+)/download', 'api/events/[eventSlug]/media/resources/[accessToken]/download/route.ts', 'resolveMediaResourcesAccess'],
  ['/events/[^/]+/connect/([^/]+)', '(public)/events/[eventSlug]/connect/[token]/page.tsx', 'resolveDirectoryConnectToken'],
  ['/embed/([^/]+)/schedule', '(embed)/embed/[token]/schedule/page.tsx', 'prisma.embedConfig.findUnique'],
  ['/reports/([^/]+)', '(public)/reports/[token]/page.tsx', 'prisma.promoterReport.findUnique'],
] as const;
export function eventCapabilityRoute(pathname: string) {
  return EVENT_CAPABILITY_ROUTES.find(([pattern]) => new RegExp(`^${pattern}/?$`).test(pathname));
}
/** Exact ticket service pages retain their own capability checks and use no event chrome. */
export function eventTicketPath(pathname: string, slug: string): string | null {
  const path = pathname.startsWith(`/events/${slug}/`) ? pathname.slice(`/events/${slug}/`.length).replace(/\/$/, '') : '';
  return /^(confirmation|verify(?:\/email)?|register\/transfer(?:\/[A-Za-z0-9_-]{43})?)$/.test(path) ? path : null;
}

/** True when the event is PRIVATE (explicit). Null/PUBLIC = not private. */
export function isPrivateVisibility(
  visibility: EventVisibilityValue
): boolean {
  return visibility === 'PRIVATE';
}

/**
 * True when the event may appear in public listings, sitemaps, and search.
 * Null visibility is treated as PUBLIC (legacy / default).
 */
export function isPubliclyListedVisibility(
  visibility: EventVisibilityValue
): boolean {
  return !isPrivateVisibility(visibility);
}

/**
 * Private + non-empty password hash → visitor must unlock via cookie.
 * Public or private-without-password never prompts.
 */
export function eventNeedsPasswordGate(
  visibility: EventVisibilityValue,
  accessPasswordHash: string | null | undefined
): boolean {
  if (!isPrivateVisibility(visibility)) return false;
  return Boolean(accessPasswordHash && accessPasswordHash.length > 0);
}

/**
 * Prisma `where` fragment: events that are publicly listed.
 * Includes null visibility (legacy rows) and PUBLIC.
 * Does not filter status — compose with status filters at call sites.
 */
export const PUBLICLY_LISTED_VISIBILITY_WHERE = {
  OR: [{ visibility: null }, { visibility: 'PUBLIC' as const }],
};

/** httpOnly cookie name scoped per event slug. */
export function eventAccessCookieName(eventSlug: string): string {
  // Slugs are [a-z0-9-]; keep cookie name conservative for browsers.
  const safe = eventSlug.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
  return `cos_evt_access_${safe}`;
}

/**
 * Cookie options for an unlock scoped by cookie *name* (per event slug).
 * Path is `/` so API routes under `/api/*` receive the unlock capability —
 * previously path `/events/{slug}` meant private-event APIs never saw the cookie.
 */
export function eventAccessCookieOptions(_eventSlug: string): {
  httpOnly: true;
  secure: boolean;
  sameSite: 'lax';
  path: string;
  maxAge: number;
} {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: EVENT_ACCESS_COOKIE_MAX_AGE_SEC,
  };
}

/** Hash a plaintext password for storage. Never log the plaintext. */
export async function hashEventAccessPassword(
  plaintext: string
): Promise<string> {
  return bcrypt.hash(plaintext, EVENT_ACCESS_BCRYPT_ROUNDS);
}

/**
 * Constant-time bcrypt compare. Returns false for empty inputs or missing hash.
 * Never logs password or hash.
 */
export async function verifyEventAccessPassword(
  plaintext: string,
  hash: string | null | undefined
): Promise<boolean> {
  if (!plaintext || !hash) return false;
  try {
    return await bcrypt.compare(plaintext, hash);
  } catch {
    return false;
  }
}

/** Issue a short-lived signed unlock token for one event slug. */
export function issueEventAccessToken(
  eventSlug: string,
  passwordHash: string,
  now = Date.now(),
  env: EventAccessCookieEnv = process.env
): string {
  const payload: EventAccessCookiePayload = {
    slug: eventSlug,
    iat: now,
    kind: 'event_access',
  };
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = signBody(body, passwordHash, env);
  return `${body}.${sig}`;
}

/**
 * Verify signature + shape + TTL + slug scope. Returns payload or null.
 * Constant-time signature compare.
 */
export function verifyEventAccessToken(
  token: string,
  expectedSlug: string,
  passwordHash: string,
  now = Date.now(),
  env: EventAccessCookieEnv = process.env
): EventAccessCookiePayload | null {
  if (!token || typeof token !== 'string' || !expectedSlug) return null;
  const parts = token.trim().split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  if (!body || !sig) return null;
  if (!verifySig(body, sig, passwordHash, env)) return null;
  try {
    const parsed = JSON.parse(
      Buffer.from(body, 'base64url').toString('utf8')
    ) as Partial<EventAccessCookiePayload>;
    if (parsed.kind !== 'event_access') return null;
    if (typeof parsed.slug !== 'string' || !parsed.slug) return null;
    if (typeof parsed.iat !== 'number') return null;
    if (parsed.slug !== expectedSlug) return null;
    if (now - parsed.iat > EVENT_ACCESS_COOKIE_TTL_MS) return null;
    if (parsed.iat > now + 60_000) return null; // clock skew
    return {
      slug: parsed.slug,
      iat: parsed.iat,
      kind: 'event_access',
    };
  } catch {
    return null;
  }
}

/** True when cookie value unlocks the given event slug. */
export function hasValidEventAccessCookie(
  token: string | undefined | null,
  eventSlug: string,
  passwordHash: string,
  now = Date.now(),
  env: EventAccessCookieEnv = process.env
): boolean {
  if (!token) return false;
  return verifyEventAccessToken(token, eventSlug, passwordHash, now, env) !== null;
}

/** Shared preset; production defaults to durable event/address buckets across instances. */
export async function checkEventAccessRateLimit(key: string, now = Date.now()) {
  return checkRateLimitPreset('event-access', key, 'eventPassword', now);
}

/** Test-only: reset the shared limiter. */
export function _resetEventAccessRateLimitForTests(): void {
  _resetRateLimitForTests();
}

/**
 * Pure gate decision for unit tests and server layout.
 * Does not touch Prisma or cookies store — pass preloaded values.
 */
export function evaluateEventAccessGate(input: {
  visibility: EventVisibilityValue;
  accessPasswordHash: string | null | undefined;
  cookieToken: string | null | undefined;
  eventSlug: string;
  /** When true, skip gate (e.g. on the access prompt path itself). */
  isAccessPath?: boolean;
  now?: number;
  env?: EventAccessCookieEnv;
}): {
  allowed: boolean;
  reason: 'public' | 'unlisted_open' | 'cookie' | 'needs_password' | 'access_path';
} {
  const {
    visibility,
    accessPasswordHash,
    cookieToken,
    eventSlug,
    isAccessPath = false,
    now = Date.now(),
    env = process.env,
  } = input;

  if (!eventNeedsPasswordGate(visibility, accessPasswordHash)) {
    if (isPrivateVisibility(visibility)) {
      return { allowed: true, reason: 'unlisted_open' };
    }
    return { allowed: true, reason: 'public' };
  }

  if (isAccessPath) {
    return { allowed: true, reason: 'access_path' };
  }

  if (hasValidEventAccessCookie(cookieToken, eventSlug, accessPasswordHash!, now, env)) {
    return { allowed: true, reason: 'cookie' };
  }

  return { allowed: false, reason: 'needs_password' };
}
