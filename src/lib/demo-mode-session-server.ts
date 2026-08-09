/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import 'server-only';
import { cookies } from 'next/headers';
import { prisma } from '@/lib/db';
import {
  DEMO_EVENT_SLUG_COOKIE,
  DEMO_SESSION_COOKIE,
  isDemoSessionCookieActive,
  parseDemoEventSlugCookie,
} from '@/lib/demo-mode';

export type DemoSessionState = {
  /** True only when cookie is present AND Event.demoMode still enables preview (#1210). */
  active: boolean;
  eventSlug: string | null;
};

/**
 * Whether a demo-preview session cookie is still valid against the DB flag.
 *
 * - Cookie with event slug → that event must have `demoMode === true`.
 * - Cookie without slug → at least one event must still have demoMode on.
 *
 * Pure decision inputs come from the DB; never trusts client claims about
 * demoMode. Does not grant access by itself (#387).
 */
export async function isDemoPreviewStillEnabled(
  eventSlug: string | null
): Promise<boolean> {
  if (eventSlug) {
    const event = await prisma.event.findUnique({
      where: { slug: eventSlug },
      select: { demoMode: true },
    });
    return event?.demoMode === true;
  }
  const anyDemo = await prisma.event.findFirst({
    where: { demoMode: true },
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
 * Read the UI-only demo session cookies on the server, paired with Event.demoMode.
 *
 * Presence of the session cookie is the explicit "demo-preview opt-in" signal
 * used by requireAdminOrDemoEvent together with Event.demoMode (#387). The
 * cookie alone never grants access to non-demo events and never authorizes
 * mutations.
 *
 * #1210: when the cookie is present but demo mode is no longer enabled for
 * the relevant scope, clear the cookies and report inactive so the banner and
 * every other reader of this function agree.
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
    // Stale cookie after demo mode was turned off — invalidate so other
    // paths (client indicator, middleware bypass chrome) stop treating it
    // as an active preview (#1210).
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
