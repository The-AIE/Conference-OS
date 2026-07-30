/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Centralized public-event access guard for pages, API routes, and actions.
 *
 * Password-gated private events require a valid cos_evt_access_* cookie.
 * Without it, public content APIs must fail closed the same way the layout does.
 */

import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import {
  eventAccessCookieName,
  eventNeedsPasswordGate,
  evaluateEventAccessGate,
  type EventVisibilityValue,
} from '@/lib/event-access';

export type PublicEventAccessRow = {
  id: string;
  slug: string;
  visibility: EventVisibilityValue;
  accessPasswordHash: string | null;
};

export type PublicEventAccessResult =
  | { ok: true; event: PublicEventAccessRow }
  | { ok: false; status: 404 | 401; error: string };

/**
 * Resolve whether a request may access public event content for `slug`.
 * Reads the unlock cookie from the request (works for /api/* when cookie path is /).
 */
export async function resolvePublicEventAccess(
  slug: string,
  cookieToken: string | undefined | null,
  options: { isAccessPath?: boolean; now?: number } = {}
): Promise<PublicEventAccessResult> {
  const event = await prisma.event.findUnique({
    where: { slug },
    select: {
      id: true,
      slug: true,
      visibility: true,
      accessPasswordHash: true,
    },
  });

  if (!event) {
    return { ok: false, status: 404, error: 'Event not found' };
  }

  const gate = evaluateEventAccessGate({
    visibility: event.visibility,
    accessPasswordHash: event.accessPasswordHash,
    cookieToken,
    eventSlug: event.slug,
    isAccessPath: options.isAccessPath,
    now: options.now,
  });

  if (!gate.allowed) {
    return {
      ok: false,
      status: 401,
      error: 'This event requires an access password',
    };
  }

  return { ok: true, event };
}

/** Read the per-event unlock cookie from a NextRequest (API routes). */
export function eventAccessTokenFromRequest(
  req: NextRequest,
  eventSlug: string
): string | undefined {
  return req.cookies.get(eventAccessCookieName(eventSlug))?.value;
}

/**
 * Fail-closed guard for public API routes serving event content.
 * Returns a NextResponse error, or the authorized event row.
 */
export async function requirePublicEventAccess(
  req: NextRequest,
  slug: string
): Promise<
  | { ok: true; event: PublicEventAccessRow }
  | { ok: false; response: NextResponse }
> {
  const token = eventAccessTokenFromRequest(req, slug);
  const result = await resolvePublicEventAccess(slug, token);
  if (!result.ok) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: result.error },
        { status: result.status }
      ),
    };
  }
  return { ok: true, event: result.event };
}

/** True when the event row needs a password unlock (for callers with preloaded rows). */
export function publicEventNeedsUnlock(
  visibility: EventVisibilityValue,
  accessPasswordHash: string | null | undefined
): boolean {
  return eventNeedsPasswordGate(visibility, accessPasswordHash);
}
