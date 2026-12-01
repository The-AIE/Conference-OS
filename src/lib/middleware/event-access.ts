/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { NextResponse, type NextRequest } from 'next/server';
import { eventAccessCookieName, isEventAccessPath } from '@/lib/event-access';
import { resolvePublicEventAccess } from '@/lib/public-event-access';

/** Run before any event render, including RSC navigation and custom-domain rewrites. */
export async function enforceEventAccess(req: NextRequest, pathname = req.nextUrl.pathname) {
  const match = /^\/(?:api\/)?events\/([^/]+)(?:\/|$)/.exec(pathname);
  const queryKey = ({
    '/api/checkout': 'eventSlug',
    '/api/public/brand': 'slug',
    '/api/public/quote-card-data': 'eventSlug',
    '/api/public/session-card-data': 'eventSlug',
    '/api/og/quote-card': 'eventSlug',
    '/api/og/speaker-card': 'eventSlug',
  } as Record<string, string>)[pathname.replace(/\/$/, '')];
  const rawSlug = match?.[1] ?? (queryKey ? req.nextUrl.searchParams.get(queryKey) : null);
  if (!rawSlug) return null;
  try {
    const slug = match ? decodeURIComponent(rawSlug) : rawSlug;
    if (match && isEventAccessPath(pathname, match[1])) return null;
    const access = await resolvePublicEventAccess(slug, req.cookies.get(eventAccessCookieName(slug))?.value, { request: req });
    if (access.ok) return null;
    const response = pathname.startsWith('/api/')
      ? new NextResponse(null, { status: access.status })
      : access.status === 404
      ? new NextResponse(null, { status: 404 })
      : NextResponse.redirect(new URL(`/events/${encodeURIComponent(slug)}/access`, req.url));
    response.headers.set('Cache-Control', 'private, no-store');
    return response;
  } catch {
    // Fail closed without exposing database or signing-key details.
    return new NextResponse(null, { status: 503, headers: { 'Cache-Control': 'private, no-store' } });
  }
}
