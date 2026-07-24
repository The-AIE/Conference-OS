'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { prisma } from '@/lib/db';
import {
  checkEventAccessRateLimit,
  eventNeedsPasswordGate,
  verifyEventAccessPassword,
} from '@/lib/event-access';
import {
  clientIpForEventAccess,
  setEventAccessCookie,
} from '@/lib/event-access-server';

export type VerifyEventAccessResult =
  | { ok: true; redirectTo: string }
  | { ok: false; error: string };

function safeNextPath(eventSlug: string, raw: string | undefined): string {
  const fallback = `/events/${eventSlug}`;
  if (!raw || typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!trimmed.startsWith(`/events/${eventSlug}`)) return fallback;
  if (trimmed.includes('://') || trimmed.includes('//')) return fallback;
  if (trimmed.includes('\\')) return fallback;
  // Never bounce back to the access form itself.
  if (
    trimmed === `/events/${eventSlug}/access` ||
    trimmed.startsWith(`/events/${eventSlug}/access/`)
  ) {
    return fallback;
  }
  return trimmed;
}

/**
 * Verify shared event access password and issue short-lived unlock cookie.
 * Rate-limited; bcrypt compare is constant-time via bcryptjs.
 * Never returns or logs the password or stored hash.
 */
export async function verifyEventAccessPasswordAction(input: {
  eventSlug: string;
  password: string;
  nextPath?: string;
}): Promise<VerifyEventAccessResult> {
  const eventSlug = (input.eventSlug ?? '').trim();
  const password = input.password ?? '';

  if (!eventSlug) {
    return { ok: false, error: 'Invalid event.' };
  }

  const ip = await clientIpForEventAccess();
  const rl = checkEventAccessRateLimit(`evt-access:${eventSlug}:${ip}`);
  if (!rl.allowed) {
    return {
      ok: false,
      error: 'Too many attempts. Please wait a few minutes and try again.',
    };
  }

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: {
      visibility: true,
      accessPasswordHash: true,
    },
  });

  if (!event) {
    return { ok: false, error: 'Event not found.' };
  }

  if (!eventNeedsPasswordGate(event.visibility, event.accessPasswordHash)) {
    return { ok: true, redirectTo: safeNextPath(eventSlug, input.nextPath) };
  }

  // Always run bcrypt when a hash exists so timing is not password-dependent
  // for wrong vs right length edge cases (bcrypt handles constant-time compare).
  const valid = await verifyEventAccessPassword(
    password,
    event.accessPasswordHash
  );

  if (!valid) {
    return { ok: false, error: 'Incorrect password.' };
  }

  await setEventAccessCookie(eventSlug);
  return { ok: true, redirectTo: safeNextPath(eventSlug, input.nextPath) };
}
