/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { publicEventListingWhere } from '@/lib/public-event-listing';


import 'server-only';
import { cookies } from 'next/headers';
import { prisma } from '@/lib/db';
import { isPubliclyListedVisibility } from '@/lib/event-access';
import {
  DEMO_EVENT_SLUG_COOKIE,
  DEMO_SESSION_COOKIE,
  isDemoSessionCookieActive,
  parseDemoEventSlugCookie,
} from '@/lib/demo-mode';

export type DemoSessionState = {
  /** Active only when the cookie is present and the database still enables demo preview for its scope. */
  active: boolean;
  eventSlug: string | null;
};

/**
 * Validate demo cookies against the database: a scoped cookie requires that public event's demoMode flag,
 * while an unscoped cookie requires at least one publicly listed demo event. Client claims never establish the flag
 * or grant access by themselves.
 */
export async function isDemoPreviewStillEnabled(
  eventSlug: string | null
): Promise<boolean> {
  if (eventSlug) {
    const event = await prisma.event.findUnique({
      where: { slug: eventSlug },
      select: { demoMode: true, visibility: true },
    });
    return event?.demoMode === true && isPubliclyListedVisibility(event.visibility);
  }
  const anyDemo = await prisma.event.findFirst({
    where: { AND: [publicEventListingWhere(), { demoMode: true }] },
    select: { id: true },
  });
  return anyDemo != null;
}

/**
 * Clear the UI-only demo session cookies on the outgoing response.
 * Safe to call from Server Actions and Server Components that may write cookies.
 */
export async function clearDemoSessionCookiesServer(): Promise<void> {
  try {
    const store = await cookies();
    store.delete(DEMO_SESSION_COOKIE);
    store.delete(DEMO_EVENT_SLUG_COOKIE);
  } catch {
    // cookies() can throw outside a request context (tests / build).
  }
}

/**
 * Combine the explicit opt-in cookie with database demoMode state; the cookie alone never grants
 * non-demo access or authorizes mutations. Clear stale cookies and report inactive when the
 * relevant demo scope is disabled so all readers agree.
 */
export async function readDemoSessionCookies(): Promise<DemoSessionState> {
  const store = await cookies();
  const cookieActive = isDemoSessionCookieActive(
    store.get(DEMO_SESSION_COOKIE)?.value
  );
  const eventSlug = parseDemoEventSlugCookie(
    store.get(DEMO_EVENT_SLUG_COOKIE)?.value
  );

  if (!cookieActive) {
    return { active: false, eventSlug: null };
  }

  let stillEnabled = false;
  try {
    stillEnabled = await isDemoPreviewStillEnabled(eventSlug);
  } catch {
    // DB error: fail closed for the UI session signal (do not show banner /
    // claim an active preview). Leave cookies in place so a transient blip
    // does not strand a valid session permanently; next successful read
    // re-validates.
    return { active: false, eventSlug: null };
  }

  if (!stillEnabled) {
    // Invalidate stale cookies when demo mode is disabled so the banner and other preview readers stop
    // treating the session as active.
    try {
      store.delete(DEMO_SESSION_COOKIE);
      store.delete(DEMO_EVENT_SLUG_COOKIE);
    } catch {
      // Ignore write failures (read-only cookie store in some RSC contexts).
      await clearDemoSessionCookiesServer();
    }
    return { active: false, eventSlug: null };
  }

  return { active: true, eventSlug };
}
