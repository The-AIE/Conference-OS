/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  eventFindUnique: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    sessionPullQuote: { findFirst: mocks.findFirst },
    // All event fixtures here are published; individual fixtures supply visibility/password.
    event: { findUnique: async (...args: unknown[]) => { const row = await mocks.eventFindUnique(...args); return row && { status: 'PUBLISHED', ...row }; } },
  },
}));

vi.mock('next/og', () => ({
  ImageResponse: class extends Response {
    constructor(_body: unknown, options: ResponseInit) {
      super('rendered-image', {
        status: 200,
        headers: { 'Content-Type': 'image/png', ...options.headers },
      });
    }
  },
}));

import { eventAccessCookieName, issueEventAccessToken } from '@/lib/event-access';
import { ROUTE_AUTH_INVENTORY } from '@/lib/route-auth-inventory';
import { GET as getQuoteCardData } from '../../src/app/api/public/quote-card-data/route';
import { GET as getQuoteCard } from '../../src/app/api/og/quote-card/route';

const ENV_SNAPSHOT = { ...process.env };

function restoreEnv() {
  for (const key of Object.keys(process.env)) {
    if (!(key in ENV_SNAPSHOT)) delete process.env[key];
  }
  Object.assign(process.env, ENV_SNAPSHOT);
}

describe('quote-card-data API', () => {
  beforeEach(() => {
    mocks.findFirst.mockReset();
    mocks.eventFindUnique.mockResolvedValue({ id: "event-one", slug: "event-one", visibility: "PUBLIC", accessPasswordHash: null });
  });

  it('classifies quote cards as password guarded (#528)', () => {
    expect(ROUTE_AUTH_INVENTORY['src/app/api/public/quote-card-data/route.ts']).toBe('event_password');
  });

  it('denies gated events before reading quotes (#528)', async () => {
    mocks.eventFindUnique.mockResolvedValue({ id: 'event-one', slug: 'event-one', visibility: 'PRIVATE', accessPasswordHash: 'stored-hash' });
    mocks.findFirst.mockResolvedValue(null);
    const res = await getQuoteCardData(new NextRequest('http://localhost/api/public/quote-card-data?eventSlug=event-one&quoteId=quote-one'));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'This event requires an access password' });
    expect(mocks.findFirst).not.toHaveBeenCalled();
  });

  it.each(['CANDIDATE', 'SELECTED', 'PUBLISHED'])('excludes %s quotes on unpublished sessions (#528)', async (status) => {
    mocks.findFirst.mockImplementation(async ({ where }) => {
      const allowedStatus = typeof where.status === 'string' ? where.status === status : where.status.in.includes(status);
      return allowedStatus && !where.session?.isPublished ? {
        id: 'quote-one', status, quoteText: 'Unpublished quote',
        session: { isPublished: false, speakerName: 'Speaker' }, event: { slug: 'event-one' },
      } : null;
    });
    const res = await getQuoteCardData(new NextRequest('http://localhost/api/public/quote-card-data?eventSlug=event-one&quoteId=quote-one'));
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: expect.anything() });
  });

  it('keeps selected quotes private even on published sessions (#528)', async () => {
    mocks.findFirst.mockImplementation(async ({ where }) => where.status === 'PUBLISHED' ? null : {
      id: 'quote-one', status: 'SELECTED', quoteText: 'Selected but unpublished',
      session: { isPublished: true, speakerName: 'Speaker' }, event: { slug: 'event-one' },
    });
    const res = await getQuoteCardData(new NextRequest('http://localhost/api/public/quote-card-data?eventSlug=event-one&quoteId=quote-one'));
    expect(res.status).toBe(404);
  });

  it('rejects invalid identifiers', async () => {
    const res = await getQuoteCardData(
      new NextRequest('http://localhost/api/public/quote-card-data?eventSlug=bad slug&quoteId=x'),
    );
    expect(res.status).toBe(422);
  });

  it('returns 404 when quote missing', async () => {
    mocks.findFirst.mockResolvedValue(null);
    const res = await getQuoteCardData(
      new NextRequest(
        'http://localhost/api/public/quote-card-data?eventSlug=event-one&quoteId=quote-one',
      ),
    );
    expect(res.status).toBe(404);
  });

  it('returns payload for PUBLISHED quotes', async () => {
    mocks.findFirst.mockResolvedValue({
      id: 'quote-one',
      quoteText: 'We must treat model evaluation as a product surface.',
      speakerName: null,
      status: 'PUBLISHED',
      session: {
        id: 'session-one',
        title: 'Eval as Product',
        speakerName: 'Alex Rivera',
        speakerTitle: 'Engineer',
        speakerCompany: 'Acme Corp',
        isPublished: true,
      },
      event: {
        name: 'Example Conf',
        slug: 'event-one',
        logoUrl: null,
        themePrimaryColor: '#307fe2',
        themeAccentColor: '#ef8b39',
        hashtag: 'ExampleConf',
      },
    });

    const res = await getQuoteCardData(
      new NextRequest(
        'http://localhost/api/public/quote-card-data?eventSlug=event-one&quoteId=quote-one',
      ),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.speakerName).toBe('Alex Rivera');
    expect(body.eventSlug).toBe('event-one');
    expect(body.status).toBe('PUBLISHED');
    expect(body.quoteText).toContain('model evaluation');
  });
});

describe('quote-card OG route', () => {
  beforeEach(() => {
    mocks.fetch.mockReset();
    vi.stubGlobal('fetch', mocks.fetch);
    process.env.NEXT_PUBLIC_APP_URL = 'https://events.example';
    process.env.EVENT_ACCESS_SECRET = 'unit-signing-key';
  });

  afterEach(() => {
    restoreEnv();
    vi.unstubAllGlobals();
  });

  it('requires configured origin', async () => {
    delete process.env.NEXT_PUBLIC_APP_URL;
    const res = await getQuoteCard(
      new NextRequest(
        'https://events.example/api/og/quote-card?eventSlug=event-one&quoteId=quote-one',
      ),
    );
    expect(res.status).toBe(503);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it('renders when data API succeeds', async () => {
    mocks.fetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          quoteText: 'Open source thrives when governance is clear.',
          speakerName: 'Alex Rivera',
          speakerTitle: 'Engineer',
          speakerCompany: 'Acme Corp',
          sessionTitle: 'Governance',
          eventName: 'Example Conf',
          eventSlug: 'event-one',
          themePrimaryColor: null,
          themeAccentColor: null,
          hashtag: 'ExampleConf',
        }),
        { status: 200 },
      ),
    );

    const res = await getQuoteCard(
      new NextRequest(
        'https://events.example/api/og/quote-card?eventSlug=event-one&quoteId=quote-one',
      ),
    );
    expect(res.status).toBe(200);
    expect(mocks.fetch).toHaveBeenCalledOnce();
    const calledUrl = String(mocks.fetch.mock.calls[0]![0]);
    expect(calledUrl).toContain('https://events.example/api/public/quote-card-data');
    expect(calledUrl).toContain('quoteId=quote-one');
  });

  it('does not render private quote content when the data route denies access (#528)', async () => {
    mocks.eventFindUnique.mockResolvedValue({ id: 'event-one', slug: 'event-one', visibility: 'PRIVATE', accessPasswordHash: 'stored-hash' });
    mocks.fetch.mockImplementation(async (url: URL) => getQuoteCardData(new NextRequest(url)));
    const response = await getQuoteCard(new NextRequest(
      'https://events.example/api/og/quote-card?eventSlug=event-one&quoteId=quote-one',
    ));
    expect(response.status).toBe(401);
    expect(await response.text()).toBe('Quote card data unavailable');
  });

  it('forwards only this event unlock and renders an uncacheable private card (#528)', async () => {
    mocks.eventFindUnique.mockResolvedValue({ id: 'event-one', slug: 'event-one', visibility: 'PRIVATE', accessPasswordHash: 'stored-hash' });
    mocks.findFirst.mockResolvedValue({ id: 'quote-one', quoteText: 'Published quote', status: 'PUBLISHED', session: { speakerName: 'Speaker', isPublished: true }, event: { slug: 'event-one', name: 'Event' } });
    mocks.fetch.mockImplementation(async (url: URL, init: RequestInit) => getQuoteCardData(new NextRequest(url, { headers: init.headers })));
    const name = eventAccessCookieName('event-one');
    const cookie = `${name}=${issueEventAccessToken('event-one', 'stored-hash')}`;
    const response = await getQuoteCard(new NextRequest('https://events.example/api/og/quote-card?eventSlug=event-one&quoteId=quote-one', { headers: { cookie: `${cookie}; unrelated=value` } }));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(mocks.fetch.mock.calls[0][1].headers).toEqual({ cookie });
  });

  it('never trusts request host for data fetch', async () => {
    mocks.fetch.mockResolvedValue(new Response('nope', { status: 404 }));
    await getQuoteCard(
      new NextRequest(
        'https://attacker.invalid/api/og/quote-card?eventSlug=event-one&quoteId=quote-one',
      ),
    );
    const calledUrl = String(mocks.fetch.mock.calls[0]![0]);
    expect(calledUrl.startsWith('https://events.example/')).toBe(true);
    expect(calledUrl).not.toContain('attacker.invalid');
  });
});
