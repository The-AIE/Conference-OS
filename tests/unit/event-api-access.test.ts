/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
const mocks = vi.hoisted(() => ({ event: vi.fn(), staff: vi.fn() }));
vi.mock('@/lib/db', () => ({ prisma: { event: { findUnique: mocks.event }, embedConfig: { findUnique: async () => ({ event: { slug: 'gated' } }) }, promoterReport: { findUnique: async () => ({ event: { slug: 'gated' } }) } } }));
vi.mock('@/lib/event-member', () => ({ getEventMemberAccess: mocks.staff }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock('next/navigation', () => ({ redirect: (url: string) => { throw new Error(url); }, notFound: () => { throw new Error('not found'); } }));
import DemoPreviewPage from '@/app/(public)/demo-preview/page';
import middleware, { config } from '@/middleware';
import { resolvePublicEventAccess } from '@/lib/public-event-access';
import { eventAccessCookieName, issueEventAccessToken } from '@/lib/event-access';
const paths = [
  "/api/checkout/group?eventSlug=gated&order=group",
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
  mocks.event.mockResolvedValue({ id: 'event', slug: 'gated', demoMode: true, status: 'PUBLISHED', visibility: 'PRIVATE', accessPasswordHash: 'current-hash' });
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
it('rejects forged, rotated, and other-event cookies on API requests (#528)', async () => {
  for (const token of ['forged.cookie', issueEventAccessToken('gated', 'old-hash'), issueEventAccessToken('other-event', 'current-hash')]) {
    const response = await middleware(new NextRequest('https://conference.example/api/public/brand?slug=gated', {
      headers: { cookie: `${eventAccessCookieName('gated')}=${token}` },
    }));
    expect(response.status).toBe(401);
  }
});
it('uses the first decoded query value just like parseQuery and rejects lookup failures (#528)', async () => {
  await middleware(new NextRequest('https://conference.example/api/public/brand?slug=%67ated&slug=other'));
  expect(mocks.event.mock.calls.at(-1)?.[0].where).toEqual({ slug: 'gated' });
  mocks.event.mockRejectedValue(new Error('unavailable'));
  const response = await middleware(new NextRequest('https://conference.example/api/public/brand?slug=gated'));
  expect(response.status).toBe(503);
  expect(await response.text()).toBe('');
});

it('gates a schedule embed capability before page content or metadata (#528)', async () => {
  const response = await middleware(new NextRequest('https://conference.example/embed/fixture-capability/schedule'));
  expect(response.status).toBe(307);
  expect(response.headers.get('location')).toContain('/events/gated/access');
});

it.each(['/reports/fixture-capability', '/demo-preview?event=gated'])('gates other event content at %s (#528)', async (path) => {
  const response = await middleware(new NextRequest(`https://conference.example${path}`));
  if (path.startsWith('/demo-preview')) {
    expect(response.status).toBe(200);
    await expect(DemoPreviewPage({ searchParams: Promise.resolve({ event: 'gated' }) })).rejects.toThrow('/events/gated/access');
  } else {
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toContain('/events/gated/access');
  }
});
it('keeps non-demo organizer sign-in reachable for unpublished events (#528)', async () => {
  mocks.event.mockResolvedValue({ id: 'event', slug: 'gated', demoMode: false, status: 'DRAFT' });
  expect((await middleware(new NextRequest('https://conference.example/demo-preview?event=gated'))).status).toBe(200);
  await expect(DemoPreviewPage({ searchParams: Promise.resolve({ event: 'gated' }) })).rejects.toThrow('/sign-in?');
  expect(mocks.staff).not.toHaveBeenCalled();
});
it('denies private custom-domain metadata from the public API (#528)', async () => {
  const { GET } = await import('@/app/api/public/custom-domain/route');
  const response = await GET(new NextRequest('https://conference.example/api/public/custom-domain?host=private.example'));
  expect(response.status).toBe(401);
  expect(await response.text()).not.toContain('PUBLISHED');
  expect(response.headers.get('cache-control')).toBe('private, no-store');
});
