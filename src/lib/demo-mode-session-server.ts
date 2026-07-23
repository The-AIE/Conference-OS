/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import 'server-only';
import { cookies } from 'next/headers';
import {
  DEMO_EVENT_SLUG_COOKIE,
  DEMO_SESSION_COOKIE,
  isDemoSessionCookieActive,
  parseDemoEventSlugCookie,
} from '@/lib/demo-mode';

/**
 * Read the UI-only demo session cookies on the server.
 *
 * Presence of the session cookie is the explicit "demo-preview opt-in"
 * signal used by requireAdminOrDemoEvent together with Event.demoMode
 * (#387). The cookie alone never grants access to non-demo events and
 * never authorizes mutations.
 */
export async function readDemoSessionCookies(): Promise<{
  active: boolean;
  eventSlug: string | null;
}> {
  const store = await cookies();
  return {
    active: isDemoSessionCookieActive(store.get(DEMO_SESSION_COOKIE)?.value),
    eventSlug: parseDemoEventSlugCookie(
      store.get(DEMO_EVENT_SLUG_COOKIE)?.value
    ),
  };
}
