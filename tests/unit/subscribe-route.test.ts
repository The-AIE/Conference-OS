/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const _prevRateLimitDisabled = process.env.RATE_LIMIT_DISABLED;
process.env.RATE_LIMIT_DISABLED = 'false';
afterAll(() => {
  if (_prevRateLimitDisabled === undefined) delete process.env.RATE_LIMIT_DISABLED;
  else process.env.RATE_LIMIT_DISABLED = _prevRateLimitDisabled;
});

import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  upsert: vi.fn(),
  findUnique: vi.fn(),
  eventIntegrationFindUnique: vi.fn(),
  resolveBeehiivSubscribeTarget: vi.fn(),
  pushEmailToBeehiiv: vi.fn(),
  resolveSignupFlowRedirectUrl: vi.fn(),
  assertNotBot: vi.fn(),
  resolveEspBinding: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    newsletterSubscriber: {
      upsert: mocks.upsert,
    },
    event: {
      findUnique: mocks.findUnique,
    },
    eventIntegration: {
      findUnique: mocks.eventIntegrationFindUnique,
    },
  },
}));

vi.mock('@/lib/bot-protection', () => ({ assertNotBot: mocks.assertNotBot }));

// #658 moved ESP config resolution to a deployment-wide singleton. This
// route now calls resolveEspBinding() before it ever pushes to Beehiiv;
// mock it at the module boundary rather than pulling in
// SiteIntegrationSettings/Event prisma calls this test suite doesn't own.
// Defaulting to the passed-through eventFallback reproduces this suite's
// pre-#658 behavior (no site-level row configured in these tests).
vi.mock('@/lib/site-integration-settings', () => ({
  resolveEspBinding: mocks.resolveEspBinding,
}));

vi.mock('@/lib/esp/newsletter-subscribe', async () => {
  const actual = await vi.importActual<
    // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- #1322: import() type in test mock
    typeof import('../../src/lib/esp/newsletter-subscribe')
  >('../../src/lib/esp/newsletter-subscribe');
  return {
    ...actual,
    resolveBeehiivSubscribeTarget: mocks.resolveBeehiivSubscribeTarget,
    pushEmailToBeehiiv: mocks.pushEmailToBeehiiv,
    resolveSignupFlowRedirectUrl: mocks.resolveSignupFlowRedirectUrl,
  };
});

import { POST } from '../../src/app/api/subscribe/route';

let testIpCounter = 0;

function makeRequest(body: unknown, origin?: string) {
  const ip = `198.51.100.${(testIpCounter++ % 200) + 1}`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-forwarded-for': ip,
  };
  if (origin) headers.Origin = origin;
  return new NextRequest('https://events.example/api/subscribe', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

describe('POST /api/subscribe (#720)', () => {
  beforeEach(() => {
    vi.stubEnv('VERCEL', '');
    vi.stubEnv('TRUSTED_PROXY_HOPS', '1');
    mocks.upsert.mockReset();
    mocks.findUnique.mockReset();
    mocks.eventIntegrationFindUnique.mockReset();
    mocks.resolveBeehiivSubscribeTarget.mockReset();
    mocks.pushEmailToBeehiiv.mockReset();
    mocks.resolveSignupFlowRedirectUrl.mockReset();
    mocks.upsert.mockResolvedValue({});
    mocks.resolveBeehiivSubscribeTarget.mockReturnValue(null);
    mocks.eventIntegrationFindUnique.mockResolvedValue(null);
    mocks.assertNotBot.mockReset();
    mocks.assertNotBot.mockResolvedValue({ ok: true });
    mocks.resolveEspBinding.mockReset();
    mocks.resolveEspBinding.mockImplementation(
      async (opts?: { eventFallback?: unknown }) =>
        opts?.eventFallback ?? { espEnabled: false, espProvider: null, espListId: null }
    );
  });

  it('stores homepage subscribers locally when Beehiiv is not configured', async () => {
    const res = await POST(makeRequest({ email: 'Ada@Example.COM', website: '' }));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.beehiiv).toBe('skipped');
    expect(mocks.upsert).toHaveBeenCalledWith({
      where: { email: 'ada@example.com' },
      update: { source: 'homepage' },
      create: { email: 'ada@example.com', source: 'homepage' },
    });
    expect(mocks.pushEmailToBeehiiv).not.toHaveBeenCalled();
  });

  it('accepts allowlisted source for organizer skills lead magnet (#759)', async () => {
    const res = await POST(
      makeRequest({
        email: 'lead@example.com',
        website: '',
        source: 'organizer-skills-lead',
      })
    );
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(mocks.upsert).toHaveBeenCalledWith({
      where: { email: 'lead@example.com' },
      update: { source: 'organizer-skills-lead' },
      create: { email: 'lead@example.com', source: 'organizer-skills-lead' },
    });
  });

  it('ignores free-form source values (not allowlisted)', async () => {
    const res = await POST(
      makeRequest({
        email: 'safe@example.com',
        website: '',
        source: 'anything-else',
      })
    );
    expect(res.status).toBe(200);
    expect(mocks.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: { email: 'safe@example.com', source: 'homepage' },
      })
    );
  });

  it('scopes to an event and pushes to Beehiiv when configured', async () => {
    mocks.findUnique.mockResolvedValue({
      slug: 'ai-space-jam',
      espEnabled: true,
      espProvider: 'BEEHIIV',
      espListId: 'pub_event',
    });
    mocks.resolveBeehiivSubscribeTarget.mockReturnValue({
      publicationId: 'pub_event',
      fromEvent: true,
    });
    mocks.pushEmailToBeehiiv.mockResolvedValue({
      ok: true,
      externalId: 'sub_1',
    });

    const res = await POST(
      makeRequest({
        email: 'bee@example.com',
        website: '',
        eventSlug: 'ai-space-jam',
      })
    );
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.beehiiv).toBe('synced');
    expect(mocks.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: {
          email: 'bee@example.com',
          source: 'event:ai-space-jam',
        },
      })
    );
    expect(mocks.pushEmailToBeehiiv).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'bee@example.com',
        eventSlug: 'ai-space-jam',
        publicationId: 'pub_event',
      })
    );
  });

  it('includes redirectUrl when the event has a configured signup flow (#79)', async () => {
    mocks.findUnique.mockResolvedValue({
      id: 'evt_1',
      slug: 'ai-space-jam',
      espEnabled: true,
      espProvider: 'BEEHIIV',
      espListId: 'pub_event',
    });
    mocks.resolveBeehiivSubscribeTarget.mockReturnValue({
      publicationId: 'pub_event',
      fromEvent: true,
    });
    mocks.pushEmailToBeehiiv.mockResolvedValue({ ok: true, externalId: 'sub_1' });
    mocks.eventIntegrationFindUnique.mockResolvedValue({
      config: { signupRouting: { newsletterBoxSignupFlowId: 'flow_1' } },
    });
    mocks.resolveSignupFlowRedirectUrl.mockResolvedValue(
      'https://news.example.com/?modal=recs',
    );

    const res = await POST(
      makeRequest({
        email: 'bee@example.com',
        website: '',
        eventSlug: 'ai-space-jam',
      })
    );
    const json = await res.json();

    expect(json.success).toBe(true);
    expect(json.beehiiv).toBe('synced');
    expect(json.redirectUrl).toBe('https://news.example.com/?modal=recs');
    expect(mocks.eventIntegrationFindUnique).toHaveBeenCalledWith({
      where: { eventId_integrationId: { eventId: 'evt_1', integrationId: 'beehiiv' } },
      select: { config: true },
    });
    expect(mocks.resolveSignupFlowRedirectUrl).toHaveBeenCalledWith({
      publicationId: 'pub_event',
      signupFlowId: 'flow_1',
    });
  });

  it('omits redirectUrl when no signup flow is configured for the event', async () => {
    mocks.findUnique.mockResolvedValue({
      id: 'evt_1',
      slug: 'ai-space-jam',
      espEnabled: true,
      espProvider: 'BEEHIIV',
      espListId: 'pub_event',
    });
    mocks.resolveBeehiivSubscribeTarget.mockReturnValue({
      publicationId: 'pub_event',
      fromEvent: true,
    });
    mocks.pushEmailToBeehiiv.mockResolvedValue({ ok: true, externalId: 'sub_1' });
    // eventIntegrationFindUnique defaults to null (beforeEach) — no signupRouting saved.

    const res = await POST(
      makeRequest({
        email: 'bee@example.com',
        website: '',
        eventSlug: 'ai-space-jam',
      })
    );
    const json = await res.json();

    expect(json.beehiiv).toBe('synced');
    expect(json.redirectUrl).toBeUndefined();
    expect(mocks.resolveSignupFlowRedirectUrl).not.toHaveBeenCalled();
  });

  it('never fails the subscribe response when the routing lookup itself throws (#79)', async () => {
    mocks.findUnique.mockResolvedValue({
      id: 'evt_1',
      slug: 'ai-space-jam',
      espEnabled: true,
      espProvider: 'BEEHIIV',
      espListId: 'pub_event',
    });
    mocks.resolveBeehiivSubscribeTarget.mockReturnValue({
      publicationId: 'pub_event',
      fromEvent: true,
    });
    mocks.pushEmailToBeehiiv.mockResolvedValue({ ok: true, externalId: 'sub_1' });
    mocks.eventIntegrationFindUnique.mockRejectedValue(new Error('DB unavailable'));

    const res = await POST(
      makeRequest({
        email: 'bee@example.com',
        website: '',
        eventSlug: 'ai-space-jam',
      })
    );
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.beehiiv).toBe('synced');
    expect(json.redirectUrl).toBeUndefined();
  });

  it('returns 404 for unknown eventSlug', async () => {
    mocks.findUnique.mockResolvedValue(null);
    const res = await POST(
      makeRequest({ email: 'x@example.com', eventSlug: 'missing' })
    );
    expect(res.status).toBe(404);
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it('still succeeds when Beehiiv push fails (local upsert already done)', async () => {
    mocks.findUnique.mockResolvedValue({
      slug: 'ai-space-jam',
      espEnabled: true,
      espProvider: 'BEEHIIV',
      espListId: 'pub_event',
    });
    mocks.resolveBeehiivSubscribeTarget.mockReturnValue({
      publicationId: 'pub_event',
      fromEvent: true,
    });
    mocks.pushEmailToBeehiiv.mockResolvedValue({
      ok: false,
      error: 'upstream down',
    });

    const res = await POST(
      makeRequest({
        email: 'soft@example.com',
        eventSlug: 'ai-space-jam',
      })
    );
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.beehiiv).toBe('failed');
    expect(json.warning).toMatch(/temporarily unavailable/i);
  });

  it('honeypot pretends success without writing', async () => {
    const res = await POST(
      makeRequest({ email: 'bot@example.com', website: 'http://spam' })
    );
    expect(res.status).toBe(200);
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it('rejects invalid email', async () => {
    const res = await POST(makeRequest({ email: 'not-an-email' }));
    expect(res.status).toBe(422);
  });

  // #963 item 4 / #965 finding 3.
  it('rejects a bot-classified request before any DB read/write', async () => {
    mocks.assertNotBot.mockResolvedValue({ ok: false, error: 'blocked' });

    const res = await POST(makeRequest({ email: 'user@example.com' }));
    const json = await res.json();

    expect(res.status).toBe(403);
    expect(json.error).toBe('blocked');
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.findUnique).not.toHaveBeenCalled();
    expect(mocks.pushEmailToBeehiiv).not.toHaveBeenCalled();
  });

  it('does not run the bot check on a honeypot-filled request (already short-circuited)', async () => {
    const res = await POST(
      makeRequest({ email: 'bot@example.com', website: 'http://spam' })
    );

    expect(res.status).toBe(200);
    expect(mocks.assertNotBot).not.toHaveBeenCalled();
  });

  // #963 item 4 / #965 finding 3 — the external-marketing-origin exemption.
  it('skips the bot check for a request from the known external marketing origin', async () => {
    const res = await POST(
      makeRequest({ email: 'lead@example.com' }, 'https://conferenceos.io')
    );

    expect(res.status).toBe(200);
    expect(mocks.assertNotBot).not.toHaveBeenCalled();
    expect(mocks.upsert).toHaveBeenCalled();
  });

  it('skips the bot check for the www variant of the external marketing origin', async () => {
    const res = await POST(
      makeRequest({ email: 'lead@example.com' }, 'https://www.conferenceos.io')
    );

    expect(res.status).toBe(200);
    expect(mocks.assertNotBot).not.toHaveBeenCalled();
  });

  it('still runs the bot check for a request from an unrecognized origin', async () => {
    mocks.assertNotBot.mockResolvedValue({ ok: false, error: 'blocked' });

    const res = await POST(
      makeRequest({ email: 'user@example.com' }, 'https://not-a-known-origin.example')
    );

    expect(res.status).toBe(403);
    expect(mocks.assertNotBot).toHaveBeenCalled();
  });
});

afterEach(() => vi.unstubAllEnvs());
