/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #499 — rate limit + honeypot on scholarship application submission.
 * Covers the public server action (email-bombing vector) and the v1 API POST.
 */
import programExample from '../../config/examples/scholarship-programs.example.json';
import { afterEach, afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { _resetRateLimitForTests } from '@/lib/rate-limit';

// Re-enable rate limiting for this suite (vitest defaults it off).
const _prevRateLimitDisabled = process.env.RATE_LIMIT_DISABLED;
process.env.RATE_LIMIT_DISABLED = 'false';


const mocks = vi.hoisted(() => ({
  headers: vi.fn(),
  eventFindUnique: vi.fn(),
  scholarshipCreate: vi.fn(),
  auditCreate: vi.fn(),
  sendEmail: vi.fn(),
  notifySlack: vi.fn(),
  notifyDiscord: vi.fn(),
  assertNotDemoEventBySlug: vi.fn(),
  assertNotBot: vi.fn(),
  validateApiKey: vi.fn(),
}));

vi.mock('next/headers', () => ({
  headers: mocks.headers,
}));

vi.mock('@/lib/bot-protection', () => ({
  assertNotBot: mocks.assertNotBot,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    scholarshipApplication: { create: mocks.scholarshipCreate },
    auditLog: { create: mocks.auditCreate },
  },
}));

vi.mock('@/lib/resend', () => ({ sendEmail: mocks.sendEmail }));
vi.mock('@/lib/demo-mode-guard', () => ({
  assertNotDemoEventBySlug: mocks.assertNotDemoEventBySlug,
}));
vi.mock('@/lib/auth', () => ({
  requireAdmin: vi.fn(),
}));
vi.mock('@/lib/integrations/slack-notifications', () => ({
  notifySlackRegistrationConfirmed: mocks.notifySlack,
}));
vi.mock('@/lib/integrations/discord-notifications', () => ({
  notifyDiscordRegistrationConfirmed: mocks.notifyDiscord,
  notifyDiscordCfpSubmission: vi.fn(),
  notifyDiscordAnnouncement: vi.fn(),
  retryFailedDiscordRegistrationConfirmation: vi.fn(),
}));

vi.mock('@/lib/api-auth', async (importOriginal) => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- #1322: import() type in test mock
  const original = await importOriginal<typeof import('@/lib/api-auth')>();
  return {
    ...original,
    validateApiKey: mocks.validateApiKey,
  };
});

import { submitScholarshipApplication } from '@/app/(public)/events/[eventSlug]/scholarships/actions';
import { POST as scholarshipsPOST } from '@/app/api/v1/events/[slug]/scholarships/route';

afterAll(() => {
  if (_prevRateLimitDisabled === undefined) delete process.env.RATE_LIMIT_DISABLED;
  else process.env.RATE_LIMIT_DISABLED = _prevRateLimitDisabled;
});

const VALID_FORM = {
  firstName: 'Jane',
  lastName: 'Doe',
  email: 'victim@example.com',
  phone: '+15551234567',
  organization: 'Acme Corp',
  homeState: 'NC',
  category: 'STUDENT' as const,
  careerSituation: 'A'.repeat(50),
  whyAttending: 'B'.repeat(50),
  linkedinUrl: '',
};

function mockIp(ip: string) {
  mocks.headers.mockResolvedValue({
    get: (name: string) => {
      if (name === 'x-forwarded-for') return ip;
      return null;
    },
  });
}

function makeApiRequest(
  body: unknown,
  opts?: { ip?: string }
): NextRequest {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (opts?.ip) {
    headers['x-forwarded-for'] = opts.ip;
  }
  return new NextRequest(
    'http://localhost/api/v1/events/test-event/scholarships',
    {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    }
  );
}

const paramsFor = (slug: string) => ({
  params: Promise.resolve({ slug }),
});

beforeEach(() => {
  vi.stubEnv('VERCEL', '');
  vi.stubEnv('TRUSTED_PROXY_HOPS', '1');
  vi.clearAllMocks();
  _resetRateLimitForTests();
  mocks.assertNotBot.mockResolvedValue({ ok: true });
  mocks.assertNotDemoEventBySlug.mockResolvedValue(undefined);
  mocks.eventFindUnique.mockResolvedValue({
    id: 'event-1',
    name: 'Test Conf',
    scholarshipOpen: true,
  });
  mocks.scholarshipCreate.mockResolvedValue({
    id: 'app-1',
    firstName: 'Jane',
    lastName: 'Doe',
    email: 'victim@example.com',
    category: 'STUDENT',
    status: 'PENDING',
    createdAt: new Date(),
  });
  mocks.sendEmail.mockResolvedValue(undefined);
  mocks.validateApiKey.mockResolvedValue({
    keyId: 'key-1',
    eventId: null,
    scopes: ['scholarships:write'],
  });
});

describe('submitScholarshipApplication rate limit + honeypot (#499)', () => {
  it('allows submissions under the per-IP limit', async () => {
    mockIp('10.0.0.1');
    const result = await submitScholarshipApplication('test-event', VALID_FORM);
    expect(result.success).toBe(true);
    expect(result.applicationId).toBe('app-1');
    expect(mocks.scholarshipCreate).toHaveBeenCalledTimes(1);
    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
    expect(mocks.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'victim@example.com' })
    );
    // No response-time promise in the confirmation email for an event
    // without program timing.
    const { html } = mocks.sendEmail.mock.calls[0][0] as { html: string };
    expect(html).not.toContain('business days');
    expect(html).toContain("We&#39;ll email you when we&#39;ve made a decision.");
    expect(mocks.scholarshipCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ homeState: 'NC' }),
      })
    );
  });

  it.each([undefined, '{', '{}', '{"example-conf-2027":{}}'])('production configuration %s refuses before persistence or delivery', async (raw) => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('SCHOLARSHIP_PROGRAMS_JSON', raw);
    mockIp('10.0.0.6');
    const result = await submitScholarshipApplication('example-conf-2027', VALID_FORM);
    expect(mocks.scholarshipCreate).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(result).toEqual({ success: false, error: 'Scholarship program information is unavailable.' });
  });

  it('tells a configured program its own award timing in the confirmation email', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('SCHOLARSHIP_PROGRAMS_JSON', JSON.stringify(programExample));
    mockIp('10.0.0.4');
    const result = await submitScholarshipApplication(
      'example-conf-2027',
      VALID_FORM,
    );
    expect(result).toEqual({ success: true, applicationId: 'app-1' });
    expect(result.success).toBe(true);
    expect(mocks.scholarshipCreate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ data: expect.objectContaining({ eventId: 'event-1', email: VALID_FORM.email, status: 'PENDING' }) }));
    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
    const { html } = mocks.sendEmail.mock.calls[0][0] as { html: string };
    expect(html).toContain(
      "We&#39;ll make the awards in 2027, most likely in early March, and we&#39;ll email you with our decision.",
    );
    expect(html).not.toContain('business days');
    expect(html).not.toContain("We&#39;ll email you when we&#39;ve made a decision.");
  });

  it('escapes configured timing only at the email HTML boundary', async () => {
    const timing = '<img src=x onerror="alert(1)"> & \'reply\' <scholarships@example.org>';
    vi.stubEnv('SCHOLARSHIP_PROGRAMS_JSON', JSON.stringify({ 'test-event': {
      ...programExample['example-conf-2027'], decisionTiming: timing,
    } }));
    mockIp('10.0.0.5');
    expect((await submitScholarshipApplication('test-event', VALID_FORM)).success).toBe(true);
    const { html } = mocks.sendEmail.mock.calls[0][0] as { html: string };
    expect(html).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &#39;reply&#39; &lt;scholarships@example.org&gt;');
    expect(html).not.toContain(timing);
    expect((await import('@/lib/scholarship-program-info')).scholarshipDecisionTiming('test-event')).toBe(timing);
  });

  it('requires a valid home state or OUTSIDE_US', async () => {
    mockIp('10.0.0.3');
    const { homeState: _omit, ...withoutLocation } = VALID_FORM;
    void _omit;
    const missing = await submitScholarshipApplication(
      'test-event',
      withoutLocation as typeof VALID_FORM
    );
    expect(missing.success).toBe(false);

    const bogus = await submitScholarshipApplication('test-event', {
      ...VALID_FORM,
      homeState: 'Narnia',
    });
    expect(bogus.success).toBe(false);
    expect(mocks.scholarshipCreate).not.toHaveBeenCalled();

    const abroad = await submitScholarshipApplication('test-event', {
      ...VALID_FORM,
      homeState: 'OUTSIDE_US',
    });
    expect(abroad.success).toBe(true);
    expect(mocks.scholarshipCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ homeState: 'OUTSIDE_US' }),
      })
    );
  });

  it('rate-limits the 21st submission from the same IP within one minute', async () => {
    // Unique IP so this test does not collide with other files sharing the
    // module-level Map (same pattern as subscribe / validate-discount).
    mockIp('203.0.113.50');

    for (let i = 0; i < 20; i++) {
      mocks.scholarshipCreate.mockResolvedValueOnce({ id: `app-${i}` });
      const result = await submitScholarshipApplication('test-event', {
        ...VALID_FORM,
        email: `user${i}@example.com`,
      });
      expect(result.success).toBe(true);
    }

    const blocked = await submitScholarshipApplication('test-event', {
      ...VALID_FORM,
      email: 'blocked@example.com',
    });
    expect(blocked.success).toBe(false);
    expect(blocked.error).toMatch(/too many requests/i);
    // 20 creates, not 21 — the 21st never reached the DB/email path
    expect(mocks.scholarshipCreate).toHaveBeenCalledTimes(20);
    expect(mocks.sendEmail).toHaveBeenCalledTimes(20);
  });

  it('does not rate-limit a different IP after another IP is exhausted', async () => {
    mockIp('203.0.113.51');
    for (let i = 0; i < 20; i++) {
      mocks.scholarshipCreate.mockResolvedValueOnce({ id: `a-${i}` });
      await submitScholarshipApplication('test-event', VALID_FORM);
    }
    const blocked = await submitScholarshipApplication('test-event', VALID_FORM);
    expect(blocked.success).toBe(false);

    mockIp('203.0.113.52');
    mocks.scholarshipCreate.mockResolvedValueOnce({ id: 'other-ip' });
    const other = await submitScholarshipApplication('test-event', VALID_FORM);
    expect(other.success).toBe(true);
    expect(other.applicationId).toBe('other-ip');
  });

  it('rejects a bot-classified request before any read or write (#963)', async () => {
    mockIp('203.0.113.61');
    mocks.assertNotBot.mockResolvedValue({ ok: false, error: 'blocked' });

    const result = await submitScholarshipApplication('test-event', VALID_FORM);

    expect(result).toEqual({ success: false, error: 'blocked' });
    // #963 cross-vendor review (Codex): assert the actual first DB read
    // (prisma.event.findUnique, called directly by this action) was never
    // reached, not just the later demo-guard/create/email mocks.
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.assertNotDemoEventBySlug).not.toHaveBeenCalled();
    expect(mocks.scholarshipCreate).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('honeypot: filled website pretends success without creating or emailing', async () => {
    mockIp('203.0.113.60');
    const honeypot = await submitScholarshipApplication('test-event', {
      ...VALID_FORM,
      website: 'https://spam-bot.example',
    });

    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.scholarshipCreate).not.toHaveBeenCalled();
    expect(mocks.auditCreate).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.notifySlack).not.toHaveBeenCalled();
    expect(mocks.notifyDiscord).not.toHaveBeenCalled();
    expect(mocks.assertNotDemoEventBySlug).not.toHaveBeenCalled();

    const realId = 'cm0scholarshipapplication01';
    mocks.scholarshipCreate.mockResolvedValueOnce({ id: realId });
    const genuine = await submitScholarshipApplication('test-event', VALID_FORM);

    const shape = (result: typeof genuine) => ({
      keys: Object.keys(result).sort(),
      successType: typeof result.success,
      applicationIdType: typeof result.applicationId,
    });
    expect(shape(honeypot)).toEqual(shape(genuine));
    expect(honeypot).toEqual({
      success: true,
      applicationId: expect.stringMatching(/^c[a-z0-9]{20,32}$/),
    });
    expect(genuine).toEqual({ success: true, applicationId: realId });
    expect(genuine.applicationId).toMatch(/^c[a-z0-9]{20,32}$/);
    expect(honeypot.applicationId).not.toBe(genuine.applicationId);
  });
});

describe('POST /api/v1/events/[slug]/scholarships rate limit + honeypot (#499)', () => {
  const apiBody = {
    firstName: 'Ada',
    lastName: 'Lovelace',
    email: 'ada@example.com',
    category: 'STUDENT',
    careerSituation: 'A'.repeat(50),
    whyAttending: 'B'.repeat(50),
  };

  it('rate-limits the 21st POST from the same IP', async () => {
    const ip = '198.51.100.50';
    for (let i = 0; i < 20; i++) {
      mocks.scholarshipCreate.mockResolvedValueOnce({
        id: `api-${i}`,
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: 'ada@example.com',
        category: 'STUDENT',
        status: 'PENDING',
        createdAt: new Date(),
      });
      const res = await scholarshipsPOST(
        makeApiRequest(apiBody, { ip }),
        paramsFor('test-event')
      );
      // apiResponse always returns 200; created is signaled via meta
      expect(res.status).toBe(200);
    }

    const blocked = await scholarshipsPOST(
      makeApiRequest(apiBody, { ip }),
      paramsFor('test-event')
    );
    expect(blocked.status).toBe(429);
    const json = await blocked.json();
    expect(json.error).toMatch(/too many requests/i);
    expect(mocks.scholarshipCreate).toHaveBeenCalledTimes(20);
    // Rate limit fires before API-key validation
    expect(mocks.validateApiKey).toHaveBeenCalledTimes(20);
  });

  it('honeypot: filled website pretends success without creating', async () => {
    const res = await scholarshipsPOST(
      makeApiRequest(
        { ...apiBody, website: 'https://bot.example' },
        { ip: '198.51.100.60' }
      ),
      paramsFor('test-event')
    );
    expect(res.status).toBe(200);
    expect(mocks.scholarshipCreate).not.toHaveBeenCalled();
  });
});

afterEach(() => vi.unstubAllEnvs());
