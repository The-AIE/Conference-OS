/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { NextResponse, type NextRequest } from 'next/server';
import { eventAccessCookieName, isEventAccessPath } from '@/lib/event-access';
import { resolvePublicEventAccess } from '@/lib/public-event-access';

/** Run before any event render, including RSC navigation and custom-domain rewrites. */
export async function enforceEventAccess(req: NextRequest, pathname = req.nextUrl.pathname) {
  const match = /^\/events\/([^/]+)(?:\/|$)/.exec(pathname);
  if (!match) return null;
  try {
    const slug = decodeURIComponent(match[1]);
    if (isEventAccessPath(pathname, match[1])) return null;
    const access = await resolvePublicEventAccess(slug, req.cookies.get(eventAccessCookieName(slug))?.value);
    if (access.ok) return null;
    const response = access.status === 404
      ? new NextResponse(null, { status: 404 })
      : NextResponse.redirect(new URL(`/events/${encodeURIComponent(slug)}/access`, req.url));
    response.headers.set('Cache-Control', 'private, no-store');
    return response;
  } catch {
    // Fail closed without exposing database or signing-key details.
    return new NextResponse(null, { status: 503, headers: { 'Cache-Control': 'private, no-store' } });
  }
}
