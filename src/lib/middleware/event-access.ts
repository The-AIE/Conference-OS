/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { NextResponse, type NextRequest } from 'next/server';
import { eventAccessCookieName, isEventAccessPath } from '@/lib/event-access';
import { resolvePublicEventAccess, resolveEventAccessReference } from '@/lib/public-event-access';

export { resolveEventAccessReference };

/** Run before any event render, including RSC navigation and custom-domain rewrites. */
export async function enforceEventAccess(req: NextRequest, pathname = req.nextUrl.pathname) {
  const match = /^\/(?:api\/)?events\/([^/]+)(?:\/|$)/.exec(pathname);
  const queryKey = ({
    '/demo-preview': 'event',
    '/api/checkout': 'eventSlug',
    '/api/checkout/group': 'eventSlug',
    '/api/public/brand': 'slug',
    '/api/public/quote-card-data': 'eventSlug',
    '/api/public/session-card-data': 'eventSlug',
    '/api/og/quote-card': 'eventSlug',
    '/api/og/speaker-card': 'eventSlug',
  } as Record<string, string>)[pathname.replace(/\/$/, '')];
  const rawSlug = match?.[1] ?? (queryKey ? req.nextUrl.searchParams.get(queryKey) : null);
  const embed = /^\/embed\/([^/]+)\/schedule\/?$/.exec(pathname);
  const report = /^\/reports\/([^/]+)\/?$/.exec(pathname);
  if (!rawSlug && !embed && !report) return null;
  try {
    const slug = rawSlug ? (match ? decodeURIComponent(rawSlug) : rawSlug)
      : await resolveEventAccessReference(embed ? 'embed' : 'report', decodeURIComponent((embed ?? report)![1]));
    if (!slug) return new NextResponse(null, { status: 404, headers: { 'Cache-Control': 'private, no-store' } });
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
