/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import 'server-only';
import { cookies, headers } from 'next/headers';
import {
  eventAccessCookieName,
  eventAccessCookieOptions,
  evaluateEventAccessGate,
  hasValidEventAccessCookie,
  issueEventAccessToken,
  type EventVisibilityValue,
} from '@/lib/event-access';

/**
 * Read the signed unlock cookie for an event slug (server components / actions).
 */
export async function readEventAccessCookie(
  eventSlug: string
): Promise<string | undefined> {
  const store = await cookies();
  return store.get(eventAccessCookieName(eventSlug))?.value;
}

/** True when the request already holds a valid unlock for this slug. */
export async function visitorHasEventAccess(
  eventSlug: string
): Promise<boolean> {
  const token = await readEventAccessCookie(eventSlug);
  return hasValidEventAccessCookie(token, eventSlug);
}

/**
 * Evaluate whether the visitor may see password-gated event content.
 * `isAccessPath` should be true for `/events/[slug]/access` to avoid loops.
 */
export async function resolveEventAccessGate(input: {
  visibility: EventVisibilityValue;
  accessPasswordHash: string | null | undefined;
  eventSlug: string;
  isAccessPath?: boolean;
}): Promise<ReturnType<typeof evaluateEventAccessGate>> {
  const token = await readEventAccessCookie(input.eventSlug);
  return evaluateEventAccessGate({
    visibility: input.visibility,
    accessPasswordHash: input.accessPasswordHash,
    cookieToken: token,
    eventSlug: input.eventSlug,
    isAccessPath: input.isAccessPath,
  });
}

/** Issue the unlock cookie after a successful password check. */
export async function setEventAccessCookie(eventSlug: string): Promise<void> {
  const store = await cookies();
  const token = issueEventAccessToken(eventSlug);
  store.set(
    eventAccessCookieName(eventSlug),
    token,
    eventAccessCookieOptions(eventSlug)
  );
}

/**
 * Best-effort client IP for rate-limit keying (x-forwarded-for / x-real-ip).
 */
export async function clientIpForEventAccess(): Promise<string> {
  const h = await headers();
  const fwd = h.get('x-forwarded-for');
  if (fwd) {
    const first = fwd.split(',')[0]?.trim();
    if (first) return first;
  }
  return h.get('x-real-ip')?.trim() || 'unknown';
}

/**
 * Detect the access-prompt path so the layout does not redirect-loop.
 * Prefer middleware-injected `x-pathname`; fall back to next-url header.
 */
export async function isEventAccessPath(eventSlug: string): Promise<boolean> {
  const h = await headers();
  const pathname =
    h.get('x-pathname')?.trim() ||
    h.get('x-invoke-path')?.trim() ||
    h.get('next-url')?.trim() ||
    '';
  if (!pathname) return false;
  // Match /events/{slug}/access and optional trailing slash / query is not in path.
  const prefix = `/events/${eventSlug}/access`;
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}
