/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1248 — public media partner application: rate limit, validation, happy path.
 *
 * Do not mutate process.env at module scope. Vitest reuses workers across
 * files and shares process.env, so a top-level RATE_LIMIT_DISABLED flip
 * enables the in-memory limiter for unrelated suites (e.g. demo-mode)
 * until teardown — scheduling-dependent flake. Rate-limit coverage uses
 * vi.stubEnv scoped to the one test that needs the limiter on, plus a
 * distinct synthetic IP and _resetRateLimitForTests in teardown.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { _resetRateLimitForTests } from '@/lib/rate-limit';

const mocks = vi.hoisted(() => ({
  headers: vi.fn(),
  eventFindUnique: vi.fn(),
  ensureTiers: vi.fn(),
  tierFindFirst: vi.fn(),
  applicationCreate: vi.fn(),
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
    sponsorTier: { findFirst: mocks.tierFindFirst },
    mediaPartnerApplication: { create: mocks.applicationCreate },
  },
}));

vi.mock('@/lib/media-partner-tiers', () => ({
  ensureMediaPartnerTiers: mocks.ensureTiers,
  listMediaPartnerTiersForEvent: vi.fn(),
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
vi.mock('@/lib/services/sponsorship', () => ({
  ensureBenefitStatusRows: vi.fn(),
}));
vi.mock('@/lib/media-partner-thank-you', () => ({
  sendMediaPartnerThankYouEmail: vi.fn(),
}));

import { submitMediaPartnerApplication } from '@/app/(public)/events/[eventSlug]/media-partners/actions';

const VALID_FORM = {
  orgName: 'Outlet Media Group',
  website: 'https://outlet.example',
  logoUrl: 'https://outlet.example/logo.png',
  description: 'We cover enterprise AI.',
  contactName: 'Alex Editor',
  contactEmail: 'alex@outlet.example',
  tierId: 'tier-logo-1',
  ctaTitle: 'Subscribe',
  ctaUrl: 'https://outlet.example/subscribe',
  ctaLabel: 'Subscribe',
  ctaDescription: '',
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
  vi.clearAllMocks();
  _resetRateLimitForTests();
  mocks.assertNotBot.mockResolvedValue({ ok: true });
  mocks.assertNotDemoEventBySlug.mockResolvedValue(undefined);
  mocks.ensureTiers.mockResolvedValue({
    logo: { id: 'tier-logo-1', name: 'Media Partner — Logo', kind: 'MEDIA' },
    email: { id: 'tier-email-1', name: 'Media Partner — Email', kind: 'MEDIA' },
  });
  mocks.eventFindUnique.mockResolvedValue({
    id: 'event-1',
    name: 'Test Conf',
  });
  mocks.tierFindFirst.mockResolvedValue({
    id: 'tier-logo-1',
    name: 'Media Partner — Logo',
  });
  mocks.applicationCreate.mockResolvedValue({
    id: 'mpa-1',
    orgName: 'Outlet Media Group',
    contactName: 'Alex Editor',
  });
  mocks.sendEmail.mockResolvedValue({ success: true });
  mocks.recordActivity.mockResolvedValue({
    ok: true,
    id: 'act_1',
    created: true,
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  _resetRateLimitForTests();
});

describe('submitMediaPartnerApplication (#1248)', () => {
  it('happy path creates application, emails contact, records activity without PII email', async () => {
    // Distinct IP so even if limiter is on elsewhere we never touch "unknown".
    mockIp('10.0.20.1');
    const result = await submitMediaPartnerApplication('test-event', VALID_FORM);
    expect(result.success).toBe(true);
    expect(result.applicationId).toBe('mpa-1');
    // Public submit must never seed tiers (authorized-only path).
    expect(mocks.ensureTiers).not.toHaveBeenCalled();
    expect(mocks.applicationCreate).toHaveBeenCalledTimes(1);
    expect(mocks.applicationCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          eventId: 'event-1',
          tierId: 'tier-logo-1',
          orgName: 'Outlet Media Group',
          contactEmail: 'alex@outlet.example',
          status: 'SUBMITTED',
        }),
      })
    );
    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
    expect(mocks.recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'media_partner.application.submitted',
        fields: expect.not.objectContaining({
          contactEmail: expect.anything(),
          email: expect.anything(),
        }),
      })
    );
  });

  it('#1666: returns a real error instead of a raw throw on a demo-enabled event', async () => {
    const { DemoModeMutationError } = await import('@/lib/demo-mode-guard');
    mockIp('10.0.20.2');
    mocks.assertNotDemoEventBySlug.mockRejectedValueOnce(new DemoModeMutationError());
    const result = await submitMediaPartnerApplication('test-event', VALID_FORM);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Demo Mode/i);
    expect(mocks.applicationCreate).not.toHaveBeenCalled();
  });

  it('rejects invalid email (validation)', async () => {
    mockIp('10.0.20.2');
    const result = await submitMediaPartnerApplication('test-event', {
      ...VALID_FORM,
      contactEmail: 'not-an-email',
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/email/i);
    expect(mocks.applicationCreate).not.toHaveBeenCalled();
  });

  it('rejects missing org name', async () => {
    mockIp('10.0.20.3');
    const result = await submitMediaPartnerApplication('test-event', {
      ...VALID_FORM,
      orgName: 'x',
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/organization name/i);
    expect(mocks.applicationCreate).not.toHaveBeenCalled();
  });

  it('rejects unknown / non-MEDIA tier', async () => {
    mockIp('10.0.20.4');
    mocks.tierFindFirst.mockResolvedValueOnce(null);
    const result = await submitMediaPartnerApplication('test-event', VALID_FORM);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/valid media partner tier/i);
    expect(mocks.applicationCreate).not.toHaveBeenCalled();
  });

  it('rate-limits the 11th submission from the same IP within one minute', async () => {
    // Re-enable the real limiter only for this test (vitest defaults it off).
    // DOCUMENTED IP (TEST-NET-3) — never share the shared "unknown" bucket.
    vi.stubEnv('RATE_LIMIT_DISABLED', 'false');
    mockIp('203.0.113.250');

    for (let i = 0; i < 10; i++) {
      mocks.applicationCreate.mockResolvedValueOnce({
        id: `mpa-${i}`,
        orgName: 'Outlet Media Group',
        contactName: 'Alex Editor',
      });
      const result = await submitMediaPartnerApplication('test-event', {
        ...VALID_FORM,
        contactEmail: `user${i}@example.com`,
      });
      expect(result.success).toBe(true);
    }

    const blocked = await submitMediaPartnerApplication('test-event', {
      ...VALID_FORM,
      contactEmail: 'blocked@example.com',
    });
    expect(blocked.success).toBe(false);
    expect(blocked.error).toMatch(/too many requests/i);
    expect(mocks.applicationCreate).toHaveBeenCalledTimes(10);
  });

  it('honeypot: filled companyUrl pretends success without creating or emailing', async () => {
    mockIp('203.0.113.251');
    const result = await submitMediaPartnerApplication('test-event', {
      ...VALID_FORM,
      companyUrl: 'https://spam-bot.example',
    });
    expect(result.success).toBe(true);
    expect(result.applicationId).toBeUndefined();
    expect(mocks.applicationCreate).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });
});
