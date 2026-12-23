/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const _prevRateLimitDisabled = process.env.RATE_LIMIT_DISABLED;
process.env.RATE_LIMIT_DISABLED = 'false';
afterAll(() => {
  if (_prevRateLimitDisabled === undefined) {
    delete process.env.RATE_LIMIT_DISABLED;
  } else {
    process.env.RATE_LIMIT_DISABLED = _prevRateLimitDisabled;
  }
});

import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  assertNotBot: vi.fn(),
  sendEmail: vi.fn(),
  isResendConfigured: vi.fn(),
  persistIntake: vi.fn(),
  publicAppUrl: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    organization: {
      findFirst: mocks.findFirst,
    },
  },
}));

vi.mock('@/lib/bot-protection', () => ({
  assertNotBot: mocks.assertNotBot,
}));

vi.mock('@/lib/resend', () => ({
  isResendConfigured: mocks.isResendConfigured,
  sendEmail: mocks.sendEmail,
}));

vi.mock('@/lib/support/form-intake', () => ({
  persistContactFormIntake: mocks.persistIntake,
}));

vi.mock('@/lib/public-app-url', () => ({
  publicAppUrl: mocks.publicAppUrl,
}));

import { POST } from '../../src/app/api/public/contact/route';

const SUBMISSION_ID = '550e8400-e29b-41d4-a716-446655440000';
let testIpCounter = 0;

function makeRequest(body: unknown, explicitIp?: string) {
  const ip = explicitIp ?? `203.0.113.${(testIpCounter++ % 200) + 1}`;
  const requestBody =
    body && typeof body === 'object' && !Array.isArray(body)
      ? { submissionId: SUBMISSION_ID, ...body }
      : body;
  return new NextRequest('https://events.example/api/public/contact', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-forwarded-for': ip,
    },
    body: JSON.stringify(requestBody),
  });
}

function validBody(overrides: Record<string, unknown> = {}) {
  return {
    email: 'Visitor@Example.COM',
    category: 'Sponsor',
    name: 'Ada',
    message: 'We want to sponsor.',
    website: '',
    ...overrides,
  };
}

describe('POST /api/public/contact (#1216)', () => {
  beforeEach(() => {
    vi.stubEnv('VERCEL', '');
    vi.stubEnv('TRUSTED_PROXY_HOPS', '1');
    mocks.findFirst.mockReset();
    mocks.assertNotBot.mockReset();
    mocks.sendEmail.mockReset();
    mocks.isResendConfigured.mockReset();
    mocks.persistIntake.mockReset();
    mocks.publicAppUrl.mockReset();
    mocks.assertNotBot.mockResolvedValue({ ok: true });
    mocks.isResendConfigured.mockReturnValue(true);
    mocks.findFirst.mockResolvedValue({
      contactEmail: 'hello@example.org',
      name: 'Example Org',
      featuredEvent: { id: 'event-featured', slug: 'featured-event' },
    });
    mocks.persistIntake.mockResolvedValue({
      ok: true,
      created: true,
      caseId: 'case-42',
      caseNumber: 42,
    });
    mocks.publicAppUrl.mockImplementation(
      (path: string) => `https://events.example${path}`,
    );
    mocks.sendEmail.mockResolvedValue({ success: true, data: { id: 're_1' } });
  });

  it('persists first, then sends an idempotent case-linked organizer email', async () => {
    const res = await POST(makeRequest(validBody()));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json).toEqual({ success: true, saved: true });
    expect(mocks.persistIntake).toHaveBeenCalledWith({
      eventId: 'event-featured',
      eventSlug: 'featured-event',
      orgName: 'Example Org',
      submissionId: SUBMISSION_ID,
      category: 'Sponsor',
      visitorEmail: 'Visitor@example.com',
      visitorName: 'Ada',
      message: 'We want to sponsor.',
    });
    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
    const args = mocks.sendEmail.mock.calls[0][0];
    expect(args).toMatchObject({
      to: 'hello@example.org',
      subject: '[CASE-42] [Contact · Sponsor] Example Org',
      replyTo: 'Visitor@example.com',
      idempotencyKey: `contact-form-notify-${SUBMISSION_ID}`,
    });
    expect(args.text).toContain(
      'https://events.example/organizer/events/featured-event/support/cases/case-42',
    );
    expect(mocks.persistIntake.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.sendEmail.mock.invocationCallOrder[0],
    );
  });

  it('ignores spoofed event, slug, and queue scope fields', async () => {
    await POST(
      makeRequest(
        validBody({
          eventId: 'event-other',
          slug: 'other-event',
          queueId: 'other-sponsors',
        }),
      ),
    );

    expect(mocks.persistIntake).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 'event-featured',
        eventSlug: 'featured-event',
      }),
    );
    expect(mocks.persistIntake).toHaveBeenCalledWith(
      expect.not.objectContaining({ queueId: expect.anything() }),
    );
  });

  it('rejects missing category before persistence', async () => {
    const res = await POST(
      makeRequest({ email: 'a@example.com', website: '' }),
    );
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatch(/category/i);
    expect(mocks.persistIntake).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('rejects invalid email or submission id before persistence', async () => {
    const invalidEmail = await POST(
      makeRequest({
        email: 'not-an-email',
        category: 'General',
        website: '',
      }),
    );
    const invalidId = await POST(
      makeRequest(validBody({ submissionId: 'not-a-uuid' })),
    );

    expect(invalidEmail.status).toBe(422);
    expect(invalidId.status).toBe(422);
    expect(mocks.persistIntake).not.toHaveBeenCalled();
  });

  it('strips control characters and bounds public name/message input', async () => {
    await POST(
      makeRequest(
        validBody({
          name: `Ada\u0000${'n'.repeat(200)}`,
          message: `Hello\u0000${'m'.repeat(3_000)}`,
        }),
      ),
    );

    const input = mocks.persistIntake.mock.calls[0][0];
    expect(input.visitorName).not.toContain('\u0000');
    expect(input.visitorName).toHaveLength(120);
    expect(input.message).not.toContain('\u0000');
    expect(input.message).toHaveLength(2_000);
  });

  it('honeypot pretends success without BotID, persistence, or email', async () => {
    const res = await POST(
      makeRequest(validBody({ website: 'http://spam.example' })),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, saved: true });
    expect(mocks.assertNotBot).not.toHaveBeenCalled();
    expect(mocks.persistIntake).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('blocks when BotID fails without persistence', async () => {
    mocks.assertNotBot.mockResolvedValue({
      ok: false,
      error: 'This request looks automated and was blocked.',
    });

    const res = await POST(makeRequest(validBody({ category: 'Volunteer' })));

    expect(res.status).toBe(403);
    expect(mocks.persistIntake).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('returns configuration failure before persistence for no featured event', async () => {
    mocks.findFirst.mockResolvedValue({
      contactEmail: 'hello@example.org',
      name: 'Example Org',
      featuredEvent: null,
    });

    const res = await POST(makeRequest(validBody()));

    expect(res.status).toBe(503);
    expect(mocks.persistIntake).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('returns 409 without case details when the id is reused for changed content', async () => {
    mocks.persistIntake.mockResolvedValue({
      ok: false,
      reason: 'idempotency_conflict',
    });

    const res = await POST(makeRequest(validBody()));
    const json = await res.json();

    expect(res.status).toBe(409);
    expect(json).toEqual({
      success: false,
      error: 'This submission identifier was already used.',
    });
    expect(JSON.stringify(json)).not.toContain('case-');
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('returns configuration failure when the event queue cannot be resolved', async () => {
    mocks.persistIntake.mockResolvedValue({
      ok: false,
      reason: 'queue_unavailable',
    });

    const res = await POST(makeRequest(validBody({ category: 'Partner' })));

    expect(res.status).toBe(503);
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it.each([
    ['missing organizer email', 'missing_email'],
    ['unconfigured Resend', 'unconfigured_resend'],
    ['provider failure', 'provider_failure'],
  ])(
    'keeps a durable saved-success response after %s',
    async (_label, mode) => {
      if (mode === 'missing_email') {
        mocks.findFirst.mockResolvedValue({
          contactEmail: null,
          name: 'Example Org',
          featuredEvent: { id: 'event-featured', slug: 'featured-event' },
        });
      } else if (mode === 'unconfigured_resend') {
        mocks.isResendConfigured.mockReturnValue(false);
      } else {
        mocks.sendEmail.mockResolvedValue({
          success: false,
          error: 'fail',
          code: 'ERR_EMAIL_002',
        });
      }

      const res = await POST(makeRequest(validBody()));

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ success: true, saved: true });
      expect(mocks.persistIntake).toHaveBeenCalledTimes(1);
      if (mode === 'missing_email' || mode === 'unconfigured_resend') {
        expect(mocks.sendEmail).not.toHaveBeenCalled();
      }
    },
  );

  it('replay retries notification with the same provider idempotency key', async () => {
    mocks.sendEmail
      .mockResolvedValueOnce({
        success: false,
        error: 'fail',
        code: 'ERR_EMAIL_002',
      })
      .mockResolvedValueOnce({ success: true, data: { id: 're_1' } });
    mocks.persistIntake
      .mockResolvedValueOnce({
        ok: true,
        created: true,
        caseId: 'case-42',
        caseNumber: 42,
      })
      .mockResolvedValueOnce({
        ok: true,
        created: false,
        caseId: 'case-42',
        caseNumber: 42,
      });

    const first = await POST(makeRequest(validBody()));
    const replay = await POST(makeRequest(validBody()));

    expect(first.status).toBe(200);
    expect(replay.status).toBe(200);
    expect(mocks.sendEmail).toHaveBeenCalledTimes(2);
    expect(mocks.sendEmail.mock.calls[0][0].idempotencyKey).toBe(
      mocks.sendEmail.mock.calls[1][0].idempotencyKey,
    );
  });

  it('rate-limits the sixth same-IP request before any public-form work', async () => {
    const ip = '198.51.100.77';
    const statuses: number[] = [];
    for (let requestNumber = 0; requestNumber < 6; requestNumber += 1) {
      const res = await POST(makeRequest(validBody(), ip));
      statuses.push(res.status);
    }

    expect(statuses.slice(0, 5)).toEqual([200, 200, 200, 200, 200]);
    expect(statuses[5]).toBe(429);
    expect(mocks.persistIntake).toHaveBeenCalledTimes(5);
    expect(mocks.sendEmail).toHaveBeenCalledTimes(5);
  });
});

afterEach(() => vi.unstubAllEnvs());
