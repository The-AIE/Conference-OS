/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
const mocks = vi.hoisted(() => ({ event: vi.fn(), staff: vi.fn() }));
vi.mock('@/lib/db', () => ({ prisma: { event: { findUnique: mocks.event } } }));
vi.mock('@/lib/event-member', () => ({ getEventMemberAccess: mocks.staff }));
import middleware, { config } from '@/middleware';
import { resolvePublicEventAccess } from '@/lib/public-event-access';
import { eventAccessCookieName, issueEventAccessToken } from '@/lib/event-access';
const paths = [
  "/api/checkout?eventSlug=gated&registrationId=registration",
  '/api/public/quote-card-data?eventSlug=gated&quoteId=quote',
  '/api/public/session-card-data?eventSlug=gated&sessionId=session',
  '/api/public/brand?slug=gated',
  '/api/og/quote-card?eventSlug=gated&quoteId=quote',
  '/api/og/speaker-card?eventSlug=gated&sessionId=session',
  '/api/events/gated/banner',
  '/api/events/gated/tickets/validate-discount?code=discount',
  '/api/events/gated/notify',
];
beforeEach(() => {
  mocks.event.mockResolvedValue({ id: 'event', slug: 'gated', status: 'PUBLISHED', visibility: 'PRIVATE', accessPasswordHash: 'current-hash' });
  mocks.staff.mockResolvedValue(null);
  vi.stubEnv('EVENT_ACCESS_SECRET', 'unit-signing-key');
});
it.each(paths)('denies protected content before the handler: %s (#528)', async (path) => {
  for (const host of ['localhost', 'private.example']) {
    const response = await middleware(new NextRequest(`https://${host}${path}`, { headers: { host } }));
    expect(response.status).toBe(401);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.text()).not.toContain('current-hash');
  }
});
it.each(paths)('permits an event-bound unlock: %s (#528)', async (path) => {
  const response = await middleware(new NextRequest(`http://localhost${path}`, { headers: {
    cookie: `${eventAccessCookieName('gated')}=${issueEventAccessToken('gated', 'current-hash')}`,
  } }));
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
});
it.each(['DRAFT', 'CANCELLED', 'COMING_SOON'])('hides unpublished %s events from anonymous requests (#528)', async (status) => {
  mocks.event.mockResolvedValue({ id: 'event', slug: 'gated', status, visibility: 'PUBLIC', accessPasswordHash: null });
  expect(await resolvePublicEventAccess('gated', undefined)).toMatchObject({ ok: false, status: 404 });
});
it('denies private events without an unlock, but admits event staff (#528)', async () => {
  mocks.event.mockResolvedValue({ id: 'event', slug: 'gated', status: 'DRAFT', visibility: 'PRIVATE', accessPasswordHash: null });
  expect(await resolvePublicEventAccess('gated', undefined)).toMatchObject({ ok: false, status: 404 });
  mocks.staff.mockResolvedValue({ kind: 'member', eventMemberRole: 'ADMIN' });
  expect(await resolvePublicEventAccess('gated', undefined)).toMatchObject({ ok: true });
});
it.each(['logo.svg', 'feature.webp', 'sizzle-poster.jpg'])('keeps public event assets outside middleware: %s (#528)', (asset) => {
  expect(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url: `/events/ai-space-jam/${asset}` })).toBe(false);
});
it('still matches generated event documents and icons (#528)', () => {
  for (const path of ['calendar.ics', 'sponsors/prospectus/pdf', 'icon/dark', 'apple-icon']) {
    expect(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url: `/events/gated/${path}` })).toBe(true);
  }
});
