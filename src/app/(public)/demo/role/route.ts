/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { NextResponse, type NextRequest } from 'next/server';
import {
  DEMO_EVENT_SLUG_COOKIE,
  DEMO_SESSION_COOKIE,
  DEMO_SESSION_COOKIE_MAX_AGE_SEC,
  DEMO_SESSION_COOKIE_VALUE,
  getDemoDefaultProfileHref,
  isDemoRole,
  isSecureDemoCookieHost,
  parseDemoEventSlugCookie,
  type DemoRole,
} from '@/lib/demo-mode';
import {
  isEventDemoEnabled,
  resolveRepresentativeDemoEventSponsor,
} from '@/lib/demo-mode-server';

/**
 * GET /demo/role?role=sponsor&event=ai-space-jam
 *
 * Resolves Demo Mode persona homes that need a DB lookup (#1116), stamps the
 * UI-only demo session cookie, and redirects to the real role home. Never
 * grants access on non-demo events.
 */
export async function GET(request: NextRequest) {
  const url = request.nextUrl;
  const roleRaw = url.searchParams.get('role');
  const role: DemoRole | null = isDemoRole(roleRaw) ? roleRaw : null;
  const eventSlug = parseDemoEventSlugCookie(url.searchParams.get('event'));

  if (!role || !eventSlug) {
    return NextResponse.redirect(new URL('/?demo=1', request.url));
  }

  const demoEnabled = await isEventDemoEnabled(eventSlug);
  if (!demoEnabled) {
    return NextResponse.redirect(new URL('/?demo=1', request.url));
  }

  let target: string;
  if (role === 'sponsor') {
    const picked = await resolveRepresentativeDemoEventSponsor(eventSlug);
    target = picked
      ? getDemoDefaultProfileHref('sponsor', eventSlug, {
          eventSponsorId: picked.eventSponsorId,
        })
      : `/events/${eventSlug}/sponsors?demo=sponsor`;
  } else {
    target = getDemoDefaultProfileHref(role, eventSlug);
  }

  const response = NextResponse.redirect(new URL(target, request.url));
  const host = request.nextUrl.hostname;
  const secure = isSecureDemoCookieHost(host);
  const cookieOpts = {
    path: '/',
    maxAge: DEMO_SESSION_COOKIE_MAX_AGE_SEC,
    sameSite: 'lax' as const,
    secure,
    httpOnly: false,
  };
  response.cookies.set(
    DEMO_SESSION_COOKIE,
    DEMO_SESSION_COOKIE_VALUE,
    cookieOpts
  );
  response.cookies.set(DEMO_EVENT_SLUG_COOKIE, eventSlug, cookieOpts);
  return response;
}
