/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { NextResponse, type NextRequest } from 'next/server';
import { eventAccessCookieName, isEventAccessPath, eventTicketPath, eventCapabilityRoute } from '@/lib/event-access';
import { resolvePublicEventAccess, resolveEventAccessReference, hasEventTicketAccess } from '@/lib/public-event-access';
export { resolveEventAccessReference };
/** Run before any event render, including RSC navigation and custom-domain rewrites. */
export async function enforceEventAccess(req: NextRequest, pathname = req.nextUrl.pathname) {
  // Overwrite client input before forwarding a shell decision to server layouts.
  req.headers.set('x-event-shell', 'full');
  // Only files shipped in public/events bypass publication; suffixes never exempt dynamic pages.
  if ([
    '/events/ai-space-jam/feature.webp', '/events/ai-space-jam/keynotes/capt-solara-mink-mission-control.mp4',
    '/events/ai-space-jam/keynotes/cmdr-quasar-lune-polite-agents.mp4', '/events/ai-space-jam/keynotes/dr-nebula-vex-opening-keynote.mp4',
    '/events/ai-space-jam/logo-on-light.svg', '/events/ai-space-jam/logo.svg',
    '/events/ai-space-jam/sizzle-poster.jpg', '/events/ai-space-jam/sizzle.mp4',
    '/events/orbital-summit-2026/keynotes/noor-hale-polite-tools.mp4', '/events/orbital-summit-2026/keynotes/reed-calder-closing-talk.mp4',
    '/events/orbital-summit-2026/keynotes/sera-voss-opening-keynote.mp4', '/events/orbital-summit-2026/logo-on-light.svg',
    '/events/orbital-summit-2026/logo.svg', '/events/orbital-summit-2026/sizzle-poster.jpg',
    '/events/orbital-summit-2026/sizzle.mp4',
  ].includes(pathname)) return null;
  const match = /^\/(?:api\/)?events\/([^/]+)(?:\/|$)/.exec(pathname);
  const route = pathname.replace(/\/$/, '');
  const queryKey = route === '/api/public/brand' ? 'slug' : [
    '/api/checkout', '/api/checkout/group', '/api/public/quote-card-data',
    '/api/public/session-card-data', '/api/og/quote-card', '/api/og/speaker-card',
  ].includes(route) ? 'eventSlug' : null;
  const rawSlug = match?.[1] ?? (queryKey ? req.nextUrl.searchParams.get(queryKey) : null);
  const embed = /^\/embed\/([^/]+)\/schedule\/?$/.exec(pathname);
  const report = /^\/reports\/([^/]+)\/?$/.exec(pathname);
  if (!rawSlug && !embed && !report) return /^\/(embed|reports)(?:\/|$)/.test(pathname) ? new NextResponse(null, { status: 404, headers: { 'Cache-Control': 'private, no-store' } }) : null;
  try {
    const slug = rawSlug ? (match ? decodeURIComponent(rawSlug) : rawSlug)
      : await resolveEventAccessReference(embed ? 'embed' : 'report', decodeURIComponent((embed ?? report)![1]));
    if (!slug) return new NextResponse(null, { status: 404, headers: { 'Cache-Control': 'private, no-store' } });
    const access = await resolvePublicEventAccess(slug, req.cookies.get(eventAccessCookieName(slug))?.value, { request: req });
    if (access.ok && match && isEventAccessPath(pathname, match[1]) && !['PUBLISHED', 'COMPLETED'].includes(access.event.status)) return new NextResponse(null, { status: 404, headers: { 'Cache-Control': 'private, no-store' } });
    const capability = await hasEventTicketAccess(req, slug, pathname);
    if (capability || (match && isEventAccessPath(pathname, match[1]))) req.headers.set('x-event-shell', 'minimal');
    if (access.ok || capability || (access.status === 401 && match && isEventAccessPath(pathname, match[1]))) {
      // Next strips Flight headers in middleware; browser fetch destinations survive normalization.
      // Block searchless route-tree caching too, before a bearer query can be applied.
      if (req.method === 'GET' && req.headers.get('sec-fetch-mode') !== 'navigate' && !pathname.startsWith('/api/') && (req.headers.get('sec-fetch-dest') === 'empty' ||
          (req.headers.get('rsc') === '1' && ['next-router-state-tree', 'next-router-prefetch', 'next-router-segment-prefetch'].some(header => req.headers.has(header)))) &&
          (req.headers.get('x-event-shell') === 'minimal' || eventTicketPath(pathname, match?.[1] ?? slug) || eventCapabilityRoute(pathname)))
        return new NextResponse(null, { headers: { 'Content-Type': 'text/html', 'Cache-Control': 'private, no-store' } });
      return null;
    }
    const response = pathname.startsWith('/api/') || access.status === 404 ? new NextResponse(null, { status: access.status })
      : NextResponse.redirect(new URL(`/events/${encodeURIComponent(slug)}/access`, req.url));
    response.headers.set('Cache-Control', 'private, no-store');
    return response;
  } catch {
    // Fail closed without exposing database or signing-key details.
    return new NextResponse(null, { status: 503, headers: { 'Cache-Control': 'private, no-store' } });
  }
}
