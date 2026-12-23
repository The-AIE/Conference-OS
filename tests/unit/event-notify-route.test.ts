/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Re-enable rate limiting for this suite (vitest defaults it off).
const _prevRateLimitDisabled = process.env.RATE_LIMIT_DISABLED;
process.env.RATE_LIMIT_DISABLED = 'false';
afterAll(() => {
  if (_prevRateLimitDisabled === undefined) delete process.env.RATE_LIMIT_DISABLED;
  else process.env.RATE_LIMIT_DISABLED = _prevRateLimitDisabled;
});

import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
  update: vi.fn(),
  checkDemoEventBySlug: vi.fn(),
  assertNotBot: vi.fn(),
  acceptsSaveTheDateSignups: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: {
      findUnique: mocks.findUnique,
      update: mocks.update,
    },
  },
}));

vi.mock('@/lib/demo-mode-guard', () => ({
  checkDemoEventBySlug: mocks.checkDemoEventBySlug,
}));

vi.mock('@/lib/bot-protection', () => ({ assertNotBot: mocks.assertNotBot }));

// Pass-through spy on the shared rule, so a test can prove the route asks the
// helper rather than keeping its own status list (#288).
vi.mock('@/lib/save-the-date-availability', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/save-the-date-availability')>();
  mocks.acceptsSaveTheDateSignups.mockImplementation(
    actual.acceptsSaveTheDateSignups
  );
  return { ...actual, acceptsSaveTheDateSignups: mocks.acceptsSaveTheDateSignups };
});

import { POST } from '../../src/app/api/events/[eventSlug]/notify/route';

/** Unique IP per test so the in-memory rate limiter does not leak across cases. */
let testIpCounter = 0;

function makeRequest(
  body: unknown,
  options?: { ip?: string }
) {
  const ip = options?.ip ?? `203.0.113.${(testIpCounter++ % 200) + 1}`;
  return new NextRequest('https://events.example/api/events/example-conf-2027/notify', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-forwarded-for': ip,
    },
    body: JSON.stringify(body),
  });
}

describe('POST /api/events/[eventSlug]/notify (#26, #500)', () => {
  beforeEach(() => {
    vi.stubEnv('VERCEL', '');
    vi.stubEnv('TRUSTED_PROXY_HOPS', '1');
    mocks.findUnique.mockReset();
    mocks.update.mockReset();
    mocks.checkDemoEventBySlug.mockReset();
    mocks.checkDemoEventBySlug.mockResolvedValue({ rejected: false });
    mocks.assertNotBot.mockReset();
    mocks.assertNotBot.mockResolvedValue({ ok: true });
  });

  it('stores save-the-date emails for COMING_SOON events', async () => {
    mocks.findUnique.mockResolvedValue({
      id: 'evt_1',
      earlyAccessEmails: [],
      status: 'COMING_SOON',
      cfpOpen: false,
    });
    mocks.update.mockResolvedValue({});

    const res = await POST(makeRequest({ email: 'Ada@Example.COM' }), {
      params: Promise.resolve({ eventSlug: 'example-conf-2027' }),
    });
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.kind).toBe('save_the_date');
    expect(mocks.update).toHaveBeenCalledWith({
      where: { id: 'evt_1' },
      data: { earlyAccessEmails: { push: 'ada@example.com' } },
    });
  });

  it('stores save-the-date emails for PUBLISHED events', async () => {
    mocks.findUnique.mockResolvedValue({
      id: 'evt_1',
      earlyAccessEmails: [],
      status: 'PUBLISHED',
      cfpOpen: false,
    });
    mocks.update.mockResolvedValue({});

    const res = await POST(makeRequest({ email: 'ada@example.com', kind: 'save_the_date' }), {
      params: Promise.resolve({ eventSlug: 'example-conf-2027' }),
    });
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.kind).toBe('save_the_date');
    expect(mocks.update).toHaveBeenCalledOnce();
  });

  it('rejects save-the-date signups for DRAFT through the shared availability helper', async () => {
    mocks.findUnique.mockResolvedValue({
      id: 'evt_1',
      earlyAccessEmails: [],
      status: 'DRAFT',
      cfpOpen: false,
    });

    const res = await POST(
      makeRequest({ email: 'ada@example.com', kind: 'save_the_date' }),
      { params: Promise.resolve({ eventSlug: 'example-conf-2027' }) }
    );
    const json = await res.json();

    expect(res.status).toBe(409);
    expect(json.error).toMatch(/not accepting save-the-date signups/i);
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.acceptsSaveTheDateSignups).toHaveBeenCalledWith('DRAFT');
  });

  it('follows the shared helper for save-the-date, not its own status list', async () => {
    mocks.findUnique.mockResolvedValue({
      id: 'evt_1',
      earlyAccessEmails: [],
      status: 'DRAFT',
      cfpOpen: false,
    });
    mocks.update.mockResolvedValue({});
    // If the helper said yes for DRAFT, the route must accept: an inline
    // COMING_SOON/PUBLISHED check in the route would still reject here.
    mocks.acceptsSaveTheDateSignups.mockReturnValueOnce(true);

    const res = await POST(
      makeRequest({ email: 'ada@example.com', kind: 'save_the_date' }),
      { params: Promise.resolve({ eventSlug: 'example-conf-2027' }) }
    );

    expect(res.status).toBe(200);
    expect(mocks.acceptsSaveTheDateSignups).toHaveBeenCalledWith('DRAFT');
    expect(mocks.update).toHaveBeenCalledOnce();
  });

  it.each(['CANCELLED', 'COMPLETED'] as const)(
    'rejects save-the-date for %s before the open-status helper',
    async (status) => {
      mocks.findUnique.mockResolvedValue({
        id: 'evt_1',
        earlyAccessEmails: [],
        status,
        cfpOpen: false,
      });

      const res = await POST(
        makeRequest({ email: 'ada@example.com', kind: 'save_the_date' }),
        { params: Promise.resolve({ eventSlug: 'example-conf-2027' }) }
      );
      const json = await res.json();

      expect(res.status).toBe(409);
      expect(json.error).toMatch(/no longer accepting interest signups/i);
      expect(mocks.update).not.toHaveBeenCalled();
    }
  );

  it('still stores cfp interest for a DRAFT event when the CFP is closed', async () => {
    mocks.findUnique.mockResolvedValue({
      id: 'evt_1',
      earlyAccessEmails: [],
      status: 'DRAFT',
      cfpOpen: false,
    });
    mocks.update.mockResolvedValue({});

    const res = await POST(
      makeRequest({ email: 'speaker@example.com', kind: 'cfp_interest' }),
      { params: Promise.resolve({ eventSlug: 'example-conf-2027' }) }
    );
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.kind).toBe('cfp_interest');
    expect(mocks.update).toHaveBeenCalledWith({
      where: { id: 'evt_1' },
      data: { earlyAccessEmails: { push: 'cfp:speaker@example.com' } },
    });
  });

  it('stores cfp interest with prefix when CFP is closed', async () => {
    mocks.findUnique.mockResolvedValue({
      id: 'evt_1',
      earlyAccessEmails: ['other@example.com'],
      status: 'PUBLISHED',
      cfpOpen: false,
    });
    mocks.update.mockResolvedValue({});

    const res = await POST(
      makeRequest({ email: 'speaker@example.com', kind: 'cfp_interest' }),
      { params: Promise.resolve({ eventSlug: 'example-conf-2027' }) }
    );
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.kind).toBe('cfp_interest');
    expect(mocks.update).toHaveBeenCalledWith({
      where: { id: 'evt_1' },
      data: { earlyAccessEmails: { push: 'cfp:speaker@example.com' } },
    });
  });

  it('rejects cfp interest when CFP is already open', async () => {
    mocks.findUnique.mockResolvedValue({
      id: 'evt_1',
      earlyAccessEmails: [],
      status: 'PUBLISHED',
      cfpOpen: true,
    });

    const res = await POST(
      makeRequest({ email: 'speaker@example.com', kind: 'cfp_interest' }),
      { params: Promise.resolve({ eventSlug: 'example-conf-2027' }) }
    );
    const json = await res.json();

    expect(res.status).toBe(409);
    expect(json.error).toMatch(/already open/i);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('returns alreadyRegistered without double-pushing', async () => {
    mocks.findUnique.mockResolvedValue({
      id: 'evt_1',
      earlyAccessEmails: ['cfp:speaker@example.com'],
      status: 'COMING_SOON',
      cfpOpen: false,
    });

    const res = await POST(
      makeRequest({ email: 'speaker@example.com', kind: 'cfp_interest' }),
      { params: Promise.resolve({ eventSlug: 'example-conf-2027' }) }
    );
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.alreadyRegistered).toBe(true);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('honeypot: filled website pretends success and skips persistence', async () => {
    const res = await POST(
      makeRequest({
        email: 'bot@example.com',
        website: 'https://spam.example',
        kind: 'save_the_date',
      }),
      { params: Promise.resolve({ eventSlug: 'example-conf-2027' }) }
    );
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(mocks.findUnique).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('rate-limits repeated requests from the same IP (20/min)', async () => {
    mocks.findUnique.mockResolvedValue({
      id: 'evt_1',
      earlyAccessEmails: [],
      status: 'COMING_SOON',
      cfpOpen: false,
    });
    mocks.update.mockResolvedValue({});

    const sharedIp = '198.51.100.50';
    const params = { params: Promise.resolve({ eventSlug: 'example-conf-2027' }) };

    // First 20 requests should not be rate-limited (each still needs a body parse).
    for (let i = 0; i < 20; i++) {
      const res = await POST(
        makeRequest({ email: `user${i}@example.com` }, { ip: sharedIp }),
        params
      );
      expect(res.status).not.toBe(429);
    }

    const limited = await POST(
      makeRequest({ email: 'over-limit@example.com' }, { ip: sharedIp }),
      params
    );
    const json = await limited.json();

    expect(limited.status).toBe(429);
    expect(json.error).toMatch(/too many requests/i);
    // 20 successful path updates max for this IP window; 21st never reaches DB.
    expect(mocks.update.mock.calls.length).toBeLessThanOrEqual(20);
    // #965 finding 3 review follow-up: the 21st (rate-limited) request must
    // never reach the bot check either — rate-limit gates before BotID.
    expect(mocks.assertNotBot.mock.calls.length).toBeLessThanOrEqual(20);
  });

  it('does not rate-limit a different IP after another IP hits the limit', async () => {
    mocks.findUnique.mockResolvedValue({
      id: 'evt_1',
      earlyAccessEmails: [],
      status: 'COMING_SOON',
      cfpOpen: false,
    });
    mocks.update.mockResolvedValue({});

    const otherIp = '198.51.100.99';
    const res = await POST(
      makeRequest({ email: 'other@example.com' }, { ip: otherIp }),
      { params: Promise.resolve({ eventSlug: 'example-conf-2027' }) }
    );

    expect(res.status).toBe(200);
    expect(mocks.update).toHaveBeenCalled();
  });

  // #963 item 4 / #965 finding 3.
  it('rejects a bot-classified request before any DB read/write', async () => {
    mocks.assertNotBot.mockResolvedValue({ ok: false, error: 'blocked' });

    const res = await POST(makeRequest({ email: 'user@example.com' }), {
      params: Promise.resolve({ eventSlug: 'example-conf-2027' }),
    });
    const json = await res.json();

    expect(res.status).toBe(403);
    expect(json.error).toBe('blocked');
    expect(mocks.findUnique).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('does not run the bot check on a honeypot-filled request (already short-circuited)', async () => {
    const res = await POST(
      makeRequest({
        email: 'bot@example.com',
        website: 'https://spam.example',
        kind: 'save_the_date',
      }),
      { params: Promise.resolve({ eventSlug: 'example-conf-2027' }) }
    );

    expect(res.status).toBe(200);
    expect(mocks.assertNotBot).not.toHaveBeenCalled();
  });
});

afterEach(() => vi.unstubAllEnvs());
