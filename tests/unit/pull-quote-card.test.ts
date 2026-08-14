/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    sessionPullQuote: { findFirst: mocks.findFirst },
  },
}));

vi.mock('next/og', () => ({
  ImageResponse: class extends Response {
    constructor() {
      super('rendered-image', {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      });
    }
  },
}));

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

  it('returns payload for SELECTED quotes', async () => {
    mocks.findFirst.mockResolvedValue({
      id: 'quote-one',
      quoteText: 'We must treat model evaluation as a product surface.',
      speakerName: null,
      status: 'SELECTED',
      session: {
        id: 'session-one',
        title: 'Eval as Product',
        speakerName: 'Ada Lovelace',
        speakerTitle: 'Engineer',
        speakerCompany: 'Analytical Engines',
        isPublished: true,
      },
      event: {
        name: 'All Things AI',
        slug: 'event-one',
        logoUrl: null,
        themePrimaryColor: '#307fe2',
        themeAccentColor: '#ef8b39',
        hashtag: 'AllThingsAI',
      },
    });

    const res = await getQuoteCardData(
      new NextRequest(
        'http://localhost/api/public/quote-card-data?eventSlug=event-one&quoteId=quote-one',
      ),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.speakerName).toBe('Ada Lovelace');
    expect(body.eventSlug).toBe('event-one');
    expect(body.quoteText).toContain('model evaluation');
  });
});

describe('quote-card OG route', () => {
  beforeEach(() => {
    mocks.fetch.mockReset();
    vi.stubGlobal('fetch', mocks.fetch);
    process.env.NEXT_PUBLIC_APP_URL = 'https://events.example';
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
          speakerName: 'Ada Lovelace',
          speakerTitle: 'Engineer',
          speakerCompany: 'Analytical Engines',
          sessionTitle: 'Governance',
          eventName: 'All Things AI',
          eventSlug: 'event-one',
          themePrimaryColor: null,
          themeAccentColor: null,
          hashtag: 'AllThingsAI',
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
