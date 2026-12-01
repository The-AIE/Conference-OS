/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
const mocks = vi.hoisted(() => ({ brand: vi.fn(), event: vi.fn() }));
vi.mock('@/lib/public-brand', () => ({ getPublicBrand: mocks.brand }));
vi.mock('@/lib/db', () => ({ prisma: { event: { findFirst: mocks.event } } }));
vi.mock('next/og', () => ({ ImageResponse: class extends Response {
  constructor(_element: unknown, options: ResponseInit) { super('image', options); }
} }));
import { GET as brand } from '@/app/api/public/brand/route';
import { GET as banner } from '@/app/api/events/[eventSlug]/banner/route';
import { GET as quote } from '@/app/api/og/quote-card/route';
import { GET as speaker } from '@/app/api/og/speaker-card/route';
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
it('does not share-cache event branding or generated banner bytes (#528)', async () => {
  mocks.brand.mockResolvedValue({ eventSlug: 'gated', name: 'Confidential' });
  mocks.event.mockResolvedValue({ bannerUrl: 'data:image/png;base64,aW1hZ2U=' });
  const req = new NextRequest('http://localhost/api/public/brand?slug=gated');
  expect((await brand(req)).headers.get('cache-control')).toBe('private, no-store');
  expect((await banner(req, { params: Promise.resolve({ eventSlug: 'gated' }) })).headers.get('cache-control')).toBe('private, no-store');
});
it.each([quote, speaker])('passes request credentials only to the configured card-data origin and prevents shared caching (#528)', async (handler) => {
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://conference.example');
  const fetch = vi.fn().mockResolvedValue(Response.json({ eventSlug: 'gated', eventName: 'Event', title: 'Session', sessionTitle: 'Session', quoteText: 'Quote', speakerName: 'Speaker' }));
  vi.stubGlobal('fetch', fetch);
  const response = await handler(new NextRequest('https://spoofed.example/api/og/card?eventSlug=gated&quoteId=quote&sessionId=session', { headers: { cookie: 'unrelated=private; cos_evt_access_gated=fixture; __session=staff-session' } }));
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(String(fetch.mock.calls[0][0])).toMatch(/^https:\/\/conference\.example\/api\/public\//);
  expect(fetch.mock.calls[0][1]).toMatchObject({ cache: 'no-store', headers: { cookie: 'cos_evt_access_gated=fixture; __session=staff-session' } });
});

it.each([quote, speaker])('never forwards credentials to an HTTP card-data origin (#528)', async (handler) => {
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'http://conference.example');
  const fetch = vi.fn().mockResolvedValue(Response.json({ eventSlug: 'gated', eventName: 'Event', title: 'Session', sessionTitle: 'Session', quoteText: 'Quote', speakerName: 'Speaker' }));
  vi.stubGlobal('fetch', fetch);
  await handler(new NextRequest('https://conference.example/api/og/card?eventSlug=gated&quoteId=quote&sessionId=session', { headers: { cookie: 'cos_evt_access_gated=fixture; __session=staff-session' } }));
  expect(fetch.mock.calls[0][1].headers.cookie).toBe('');
});
