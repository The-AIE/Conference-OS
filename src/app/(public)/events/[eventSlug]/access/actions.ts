'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { prisma } from '@/lib/db';
import { slugParam } from '@/lib/schemas';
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
// server-action-guard: public — /events/[eventSlug]/access checks the shared event password after checkEventAccessRateLimit
export async function verifyEventAccessPasswordAction(input: {
  eventSlug: string;
  password: string;
  nextPath?: string;
}): Promise<VerifyEventAccessResult> {
  const eventSlug = (input.eventSlug ?? '').trim();
  const password = input.password ?? '';

  if (!slugParam.safeParse(eventSlug).success) {
    return { ok: false, error: 'Invalid event.' };
  }

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: {
      status: true,
      visibility: true,
      accessPasswordHash: true,
    },
  });

  if (!event || !['PUBLISHED', 'COMPLETED'].includes(event.status) ||
    (event.visibility != null && event.visibility !== 'PUBLIC' && !eventNeedsPasswordGate(event.visibility, event.accessPasswordHash))) {
    return { ok: false, error: 'Event not found.' };
  }

  // Hidden body slugs match missing slugs before allocating any attempt bucket.
  const ip = await clientIpForEventAccess();
  const rl = await checkEventAccessRateLimit(`evt-access:${eventSlug}:${ip}`);
  if (!rl.allowed) {
    return {
      ok: false,
      error: 'Too many attempts. Please wait a few minutes and try again.',
    };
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

  try {
    await setEventAccessCookie(eventSlug, event.accessPasswordHash!);
  } catch {
    return { ok: false, error: 'Event access is temporarily unavailable. Please try again later.' };
  }
  return { ok: true, redirectTo: safeNextPath(eventSlug, input.nextPath) };
}
