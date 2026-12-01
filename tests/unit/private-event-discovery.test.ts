/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextRequest } from 'next/server';
const db = vi.hoisted(() => ({
  organization: { findFirst: vi.fn() },
  event: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn() },
  ticketType: { findMany: vi.fn() },
  eventSponsor: { findUnique: vi.fn() },
}));
vi.mock('@/lib/db', () => ({ prisma: db }));
vi.mock('@/lib/nav-items-query', () => ({
  getSiteHeaderNav: async () => [], getSiteParentBarNav: async () => [],
  getEventHeaderNavOverride: async () => null,
}));
import AboutPage from '@/app/(public)/about/page';
import { getPublicFamilyNav } from '@/lib/public-brand';
import { ROUTE_AUTH_INVENTORY } from '@/lib/route-auth-inventory';
import { GET as brand } from '@/app/api/public/brand/route';
import { isEventDemoEnabled, isDemoModeEventSponsor } from '@/lib/demo-mode-server';
import { isDemoPreviewStillEnabled } from '@/lib/demo-mode-session-server';

function matches(row: Record<string, unknown>, where: Record<string, unknown> = {}): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (key === 'AND') return (value as Record<string, unknown>[]).every((v) => matches(row, v));
    if (key === 'OR') return (value as Record<string, unknown>[]).some((v) => matches(row, v));
    if (value && typeof value === 'object' && 'in' in value) return (value.in as unknown[]).includes(row[key]);
    return row[key] === value;
  });
}
const event = {
  id: 'event', slug: 'hidden-event', name: 'Private featured gathering',
  visibility: 'PRIVATE', accessPasswordHash: 'stored-hash', demoMode: true,
  status: 'PUBLISHED', startDate: new Date('2027-01-01'), endDate: new Date('2027-01-02'),
  timezone: 'UTC', ticketSaleOpen: false, features: {}, venue: null,
};
beforeEach(() => {
  vi.clearAllMocks();
  db.organization.findFirst.mockResolvedValue({
    name: 'Organization', parentSiteUrl: 'https://parent.example',
    featuredEventId: event.id, featuredEvent: event,
  });
  db.event.findUnique.mockResolvedValue(event);
  db.event.findMany.mockResolvedValue([]);
  db.ticketType.findMany.mockResolvedValue([]);
});
it.each([null, 'PUBLIC', 'PRIVATE'])('About and family navigation respect featured visibility %s (#528)', async (visibility) => {
  db.organization.findFirst.mockImplementation(async ({ select }) => ({
    name: 'Organization', parentSiteUrl: 'https://parent.example',
    featuredEventId: event.id, featuredEvent: matches({ ...event, visibility }, select.featuredEvent.where) ? { ...event, visibility } : null,
  }));
  db.event.findUnique.mockResolvedValue({ ...event, visibility });
  const html = renderToStaticMarkup(await AboutPage());
  const family = await getPublicFamilyNav();
  if (visibility === 'PRIVATE') {
    expect(html).not.toContain(event.name);
    expect(html).not.toContain(event.slug);
    expect(family?.featured).toBeNull();
  } else {
    expect(html).toContain(event.name);
    expect(family?.featured?.event.name).toBe(event.name);
  }
});
it.each(['DRAFT', 'COMING_SOON', 'CANCELLED'])('About and family navigation omit unpublished featured status %s (#528)', async (status) => {
  const featured = { ...event, visibility: 'PUBLIC', status };
  db.organization.findFirst.mockImplementation(async ({ select }) => ({
    name: 'Organization', parentSiteUrl: 'https://parent.example', featuredEventId: event.id,
    featuredEvent: matches(featured, select.featuredEvent.where) ? featured : null,
  }));
  db.event.findUnique.mockResolvedValue(featured);
  expect(renderToStaticMarkup(await AboutPage())).not.toContain(event.name);
  expect((await getPublicFamilyNav())?.featured).toBeNull();
});

it('denies private event brand data without an unlock (#528)', async () => {
  const response = await brand(new NextRequest('http://localhost/api/public/brand?slug=hidden-event'));
  expect(response.status).toBe(401);
  expect(await response.text()).not.toContain(event.name);
});
it('keeps event brand responses uncacheable after successful access (#528)', async () => {
  db.event.findUnique.mockResolvedValue({ ...event, visibility: 'PUBLIC' });
  const response = await brand(new NextRequest('http://localhost/api/public/brand?slug=hidden-event'));
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect((await response.json()).name).toBe(event.name);
});
it('rejects private demo opt-in and invalidates an existing scoped preview (#528)', async () => {
  expect(await isEventDemoEnabled(event.slug)).toBe(false);
  expect(await isDemoPreviewStillEnabled(event.slug)).toBe(false);
});
it('does not activate an unscoped preview when only private demos exist (#528)', async () => {
  db.event.findFirst.mockImplementation(async ({ where }) => matches(event, where) ? event : null);
  expect(await isDemoPreviewStillEnabled(null)).toBe(false);
});

it('does not expose a private demo sponsor portal (#528)', async () => {
  db.eventSponsor.findUnique.mockResolvedValue({ event });
  expect(await isDemoModeEventSponsor('sponsor')).toBe(false);
});

it('classifies event brand data as password guarded (#528)', () => {
  expect(ROUTE_AUTH_INVENTORY['src/app/api/public/brand/route.ts']).toBe('event_password');
});
