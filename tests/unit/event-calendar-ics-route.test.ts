/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
  requirePublicEventAccess: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: { event: { findUnique: mocks.findUnique } },
}));

vi.mock('@/lib/public-event-access', () => ({
  requirePublicEventAccess: mocks.requirePublicEventAccess,
}));

vi.mock('@/lib/public-app-url', () => ({
  resolvePublicAppOrigin: () => 'https://events.allthingsai.org',
}));

import { GET } from '../../src/app/(public)/events/[eventSlug]/calendar.ics/route';

const SUMMIT_ROW = {
  slug: 'all-things-ai-executive-summit-2027',
  name: 'All Things AI Executive Summit',
  description:
    'An AI business summit for executives, the day after All Things AI 2027. A separate event with screened participation.',
  startDate: new Date('2027-04-21T12:00:00.000Z'),
  endDate: new Date('2027-04-21T22:00:00.000Z'),
  timezone: 'America/New_York',
  status: 'PUBLISHED',
  updatedAt: new Date('2026-09-27T12:00:00.000Z'),
  visibility: 'PUBLIC',
  accessPasswordHash: null,
  venue: { name: 'Venue to be announced', address: '', city: 'Raleigh', state: 'NC', zip: null },
};

function call(slug: string) {
  const req = new NextRequest(`https://events.allthingsai.org/events/${slug}/calendar.ics`);
  return GET(req, { params: Promise.resolve({ eventSlug: slug }) });
}

describe('GET /events/[eventSlug]/calendar.ics', () => {
  beforeEach(() => {
    mocks.findUnique.mockReset();
    mocks.requirePublicEventAccess.mockReset();
    mocks.requirePublicEventAccess.mockResolvedValue({ ok: true, event: {} });
  });

  it('serves text/calendar with an all-day, exclusive-end entry from the DB row', async () => {
    mocks.findUnique.mockResolvedValue(SUMMIT_ROW);
    const res = await call(SUMMIT_ROW.slug);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/calendar; charset=utf-8');
    expect(res.headers.get('content-disposition')).toBe(
      'attachment; filename="all-things-ai-executive-summit-2027.ics"'
    );
    const body = await res.text();
    expect(body).toContain('\r\nDTSTART;VALUE=DATE:20270421\r\n');
    expect(body).toContain('\r\nDTEND;VALUE=DATE:20270422\r\n');
    expect(body).toContain('\r\nSUMMARY:All Things AI Executive Summit\r\n');
    expect(body).toContain('\r\nLOCATION:Venue to be announced\\, Raleigh\\, NC\r\n');
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(mocks.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { slug: SUMMIT_ROW.slug } })
    );
  });

  it('404s for unknown and DRAFT events', async () => {
    mocks.findUnique.mockResolvedValue(null);
    expect((await call('nope')).status).toBe(404);
    mocks.findUnique.mockResolvedValue({ ...SUMMIT_ROW, status: 'DRAFT' });
    expect((await call(SUMMIT_ROW.slug)).status).toBe(404);
  });

  it('fails closed for password-gated private events, uncacheable', async () => {
    mocks.findUnique.mockResolvedValue({ ...SUMMIT_ROW, visibility: 'PRIVATE', accessPasswordHash: '$2a$hash' });
    mocks.requirePublicEventAccess.mockResolvedValue({
      ok: false,
      response: NextResponse.json({ error: 'This event requires an access password' }, { status: 401 }),
    });
    const res = await call(SUMMIT_ROW.slug);
    expect(res.status).toBe(401);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });

  it('unlocked password-gated event gets the ICS with private, no-store (never a shared cache)', async () => {
    mocks.findUnique.mockResolvedValue({ ...SUMMIT_ROW, visibility: 'PRIVATE', accessPasswordHash: '$2a$hash' });
    const res = await call(SUMMIT_ROW.slug);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });

  it('DRAFT + password-gated 404s before any password challenge', async () => {
    mocks.findUnique.mockResolvedValue({
      ...SUMMIT_ROW,
      status: 'DRAFT',
      visibility: 'PRIVATE',
      accessPasswordHash: '$2a$hash',
    });
    mocks.requirePublicEventAccess.mockResolvedValue({
      ok: false,
      response: NextResponse.json({ error: 'This event requires an access password' }, { status: 401 }),
    });
    const res = await call(SUMMIT_ROW.slug);
    expect(res.status).toBe(404);
    expect(mocks.requirePublicEventAccess).not.toHaveBeenCalled();
  });

  it('sanitizes the slug in Content-Disposition (CR/LF, quotes) without throwing', async () => {
    const nasty = 'evil"\r\nSet-Cookie: x=1;"slug';
    mocks.findUnique.mockResolvedValue({ ...SUMMIT_ROW, slug: nasty });
    const res = await call('evil');
    expect(res.status).toBe(200);
    const cd = res.headers.get('content-disposition') ?? '';
    expect(cd).toMatch(/^attachment; filename="[A-Za-z0-9_-]+\.ics"$/);
    expect(cd).not.toMatch(/[\r\n]/);
    expect(cd).toBe('attachment; filename="evil---Set-Cookie--x-1--slug.ics"');
  });
});
