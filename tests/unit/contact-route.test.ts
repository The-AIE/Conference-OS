/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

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

import { POST } from '../../src/app/api/public/contact/route';

let testIpCounter = 0;

function makeRequest(body: unknown) {
  const ip = `203.0.113.${(testIpCounter++ % 200) + 1}`;
  return new NextRequest('https://events.example/api/public/contact', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-forwarded-for': ip,
    },
    body: JSON.stringify(body),
  });
}

describe('POST /api/public/contact (#1123)', () => {
  beforeEach(() => {
    mocks.findFirst.mockReset();
    mocks.assertNotBot.mockReset();
    mocks.sendEmail.mockReset();
    mocks.isResendConfigured.mockReset();
    mocks.assertNotBot.mockResolvedValue({ ok: true });
    mocks.isResendConfigured.mockReturnValue(true);
    mocks.findFirst.mockResolvedValue({
      contactEmail: 'hello@example.org',
      name: 'Example Org',
    });
    mocks.sendEmail.mockResolvedValue({ success: true, data: { id: 're_1' } });
  });

  it('sends email to org.contactEmail with category in subject and replyTo', async () => {
    const res = await POST(
      makeRequest({
        email: 'Visitor@Example.COM',
        category: 'Sponsor',
        name: 'Ada',
        message: 'We want to sponsor.',
        website: '',
      }),
    );
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
    const args = mocks.sendEmail.mock.calls[0][0];
    expect(args.to).toBe('hello@example.org');
    expect(args.subject).toBe('[Contact · Sponsor] Example Org');
    expect(args.replyTo).toBe('Visitor@example.com');
    expect(args.text).toContain('We want to sponsor.');
    expect(args.html).toContain('Sponsor');
  });

  it('rejects missing category', async () => {
    const res = await POST(
      makeRequest({ email: 'a@example.com', website: '' }),
    );
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toMatch(/category/i);
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('rejects invalid email', async () => {
    const res = await POST(
      makeRequest({ email: 'not-an-email', category: 'General', website: '' }),
    );
    expect(res.status).toBe(400);
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('honeypot pretends success without sending', async () => {
    const res = await POST(
      makeRequest({
        email: 'bot@example.com',
        category: 'General',
        website: 'http://spam.example',
      }),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).success).toBe(true);
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('returns 503 when contactEmail is not configured', async () => {
    mocks.findFirst.mockResolvedValue({ contactEmail: null, name: 'Org' });
    const res = await POST(
      makeRequest({
        email: 'a@example.com',
        category: 'General',
        website: '',
      }),
    );
    expect(res.status).toBe(503);
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('returns 503 when Resend is unconfigured', async () => {
    mocks.isResendConfigured.mockReturnValue(false);
    const res = await POST(
      makeRequest({
        email: 'a@example.com',
        category: 'Partner',
        website: '',
      }),
    );
    expect(res.status).toBe(503);
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('blocks when assertNotBot fails', async () => {
    mocks.assertNotBot.mockResolvedValue({
      ok: false,
      error: 'This request looks automated and was blocked.',
    });
    const res = await POST(
      makeRequest({
        email: 'a@example.com',
        category: 'Volunteer',
        website: '',
      }),
    );
    expect(res.status).toBe(403);
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('returns 502 when sendEmail fails', async () => {
    mocks.sendEmail.mockResolvedValue({
      success: false,
      error: 'fail',
      code: 'ERR_EMAIL_002',
    });
    const res = await POST(
      makeRequest({
        email: 'a@example.com',
        category: 'Speak',
        website: '',
      }),
    );
    expect(res.status).toBe(502);
  });
});
