/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #791 — rate limit + honeypot on public media registration submission.
 * Pattern copied from scholarship-submit-rate-limit.test.ts (#499).
 */
import { afterEach, afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { _resetRateLimitForTests } from '@/lib/rate-limit';

const _prevRateLimitDisabled = process.env.RATE_LIMIT_DISABLED;
process.env.RATE_LIMIT_DISABLED = 'false';

const mocks = vi.hoisted(() => ({
  headers: vi.fn(),
  eventFindUnique: vi.fn(),
  mediaCreate: vi.fn(),
  sendEmail: vi.fn(),
  assertNotDemoEventBySlug: vi.fn(),
  assertNotBot: vi.fn(),
  recordActivity: vi.fn(),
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
    mediaRegistration: { create: mocks.mediaCreate },
  },
}));

vi.mock('@/lib/resend', () => ({ sendEmail: mocks.sendEmail }));
vi.mock('@/lib/demo-mode-guard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/demo-mode-guard')>();
  return {
    ...actual,
    assertNotDemoEventBySlug: mocks.assertNotDemoEventBySlug,
    assertNotDemoEvent: vi.fn(),
  };
});
vi.mock('@/lib/auth', () => ({
  requireAdmin: vi.fn(),
}));
vi.mock('@/lib/activity-write-server', () => ({
  recordActivity: mocks.recordActivity,
}));
vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

import { submitMediaRegistration } from '@/app/(public)/events/[eventSlug]/media/actions';

afterAll(() => {
  if (_prevRateLimitDisabled === undefined) delete process.env.RATE_LIMIT_DISABLED;
  else process.env.RATE_LIMIT_DISABLED = _prevRateLimitDisabled;
});

const VALID_FORM = {
  firstName: 'Jane',
  lastName: 'Reporter',
  email: 'jane@outlet.example',
  outlet: 'Outlet News',
  roleTitle: 'Staff writer',
  portfolioUrl: 'https://outlet.example/jane',
  coverageIntent: 'Covering keynotes and startup product launches on the floor.',
  datesAttending: 'Day 1 only',
};

function mockIp(ip: string) {
  mocks.headers.mockResolvedValue({
    get: (name: string) => {
      if (name === 'x-forwarded-for') return ip;
      return null;
    },
  });
}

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
  });
  mocks.mediaCreate.mockResolvedValue({
    id: 'media-1',
    firstName: 'Jane',
    lastName: 'Reporter',
    outlet: 'Outlet News',
  });
  mocks.sendEmail.mockResolvedValue({ success: true });
  mocks.recordActivity.mockResolvedValue({
    ok: true,
    id: 'act_1',
    created: true,
  });
});

describe('submitMediaRegistration rate limit + honeypot (#791)', () => {
  it('allows submissions under the per-IP limit', async () => {
    mockIp('10.0.10.1');
    const result = await submitMediaRegistration('test-event', VALID_FORM);
    expect(result.success).toBe(true);
    expect(result.applicationId).toBe('media-1');
    expect(mocks.mediaCreate).toHaveBeenCalledTimes(1);
    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
    expect(mocks.recordActivity).toHaveBeenCalledTimes(1);
    // Email used for delivery only; activity must not include email field.
    expect(mocks.recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'media.application.submitted',
        fields: expect.not.objectContaining({ email: expect.anything() }),
      })
    );
  });

  it('#1666: returns a real error instead of a raw throw on a demo-enabled event', async () => {
    const { DemoModeMutationError } = await import('@/lib/demo-mode-guard');
    mockIp('10.0.10.2');
    mocks.assertNotDemoEventBySlug.mockRejectedValueOnce(new DemoModeMutationError());
    const result = await submitMediaRegistration('test-event', VALID_FORM);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Demo Mode/i);
    expect(mocks.mediaCreate).not.toHaveBeenCalled();
  });

  it('rate-limits the 11th submission from the same IP within one minute', async () => {
    // publicForm preset = 10/min
    mockIp('203.0.113.150');

    for (let i = 0; i < 10; i++) {
      mocks.mediaCreate.mockResolvedValueOnce({
        id: `media-${i}`,
        firstName: 'Jane',
        lastName: 'Reporter',
        outlet: 'Outlet News',
      });
      const result = await submitMediaRegistration('test-event', {
        ...VALID_FORM,
        email: `user${i}@example.com`,
      });
      expect(result.success).toBe(true);
    }

    const blocked = await submitMediaRegistration('test-event', {
      ...VALID_FORM,
      email: 'blocked@example.com',
    });
    expect(blocked.success).toBe(false);
    expect(blocked.error).toMatch(/too many requests/i);
    expect(mocks.mediaCreate).toHaveBeenCalledTimes(10);
    expect(mocks.sendEmail).toHaveBeenCalledTimes(10);
  });

  it('does not rate-limit a different IP after another IP is exhausted', async () => {
    mockIp('203.0.113.151');
    for (let i = 0; i < 10; i++) {
      mocks.mediaCreate.mockResolvedValueOnce({
        id: `a-${i}`,
        firstName: 'Jane',
        lastName: 'Reporter',
        outlet: 'Outlet News',
      });
      await submitMediaRegistration('test-event', VALID_FORM);
    }
    const blocked = await submitMediaRegistration('test-event', VALID_FORM);
    expect(blocked.success).toBe(false);

    mockIp('203.0.113.152');
    mocks.mediaCreate.mockResolvedValueOnce({
      id: 'other-ip',
      firstName: 'Jane',
      lastName: 'Reporter',
      outlet: 'Outlet News',
    });
    const other = await submitMediaRegistration('test-event', VALID_FORM);
    expect(other.success).toBe(true);
    expect(other.applicationId).toBe('other-ip');
  });

  it('rejects a bot-classified request before any read or write', async () => {
    mockIp('203.0.113.161');
    mocks.assertNotBot.mockResolvedValue({ ok: false, error: 'blocked' });

    const result = await submitMediaRegistration('test-event', VALID_FORM);

    expect(result).toEqual({ success: false, error: 'blocked' });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.assertNotDemoEventBySlug).not.toHaveBeenCalled();
    expect(mocks.mediaCreate).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('honeypot: filled website pretends success without creating or emailing', async () => {
    mockIp('203.0.113.160');
    const result = await submitMediaRegistration('test-event', {
      ...VALID_FORM,
      website: 'https://spam-bot.example',
    });
    expect(result.success).toBe(true);
    expect(result.applicationId).toBeUndefined();
    expect(mocks.mediaCreate).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.assertNotDemoEventBySlug).not.toHaveBeenCalled();
  });
});

afterEach(() => vi.unstubAllEnvs());
