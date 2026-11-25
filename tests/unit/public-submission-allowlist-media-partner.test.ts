/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * submitMediaPartnerApplication success payload is the caller's new
 * application id and whether the confirmation email was sent. A reviewer
 * or other applicant field on the stored row must not ride along.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const VICTIM = 'victim@example.com';
const CALLER_EMAIL = 'alex@outlet.example';

const mocks = vi.hoisted(() => ({
  headers: vi.fn(),
  eventFindUnique: vi.fn(),
  tierFindFirst: vi.fn(),
  applicationCreate: vi.fn(),
  applicationUpdate: vi.fn(),
  applicationUpdateMany: vi.fn(),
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
    mediaPartnerApplication: {
      create: mocks.applicationCreate,
      update: mocks.applicationUpdate,
      updateMany: mocks.applicationUpdateMany,
    },
  },
}));

vi.mock('@/lib/media-partner-tiers', () => ({
  ensureMediaPartnerTiers: vi.fn(),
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

const ACTIONS_PATH =
  'src/app/(public)/events/[eventSlug]/media-partners/actions.ts';
const MARKER =
  "// server-action-guard: public — public page /events/[eventSlug]/media-partners/apply creates the caller's own application after assertPublicActionRateLimit('public:media-partner-application-submit') and assertNotBot";

const VALID_FORM = {
  orgName: 'Outlet Media Group',
  website: 'https://outlet.example',
  logoUrl: 'https://outlet.example/logo.png',
  description: 'We cover enterprise AI.',
  contactName: 'Alex Editor',
  contactEmail: CALLER_EMAIL,
  tierId: 'tier-logo-1',
  ctaTitle: 'Subscribe',
  ctaUrl: 'https://outlet.example/subscribe',
  ctaLabel: 'Subscribe',
  ctaDescription: '',
};

describe('submitMediaPartnerApplication public success allowlist', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.headers.mockResolvedValue({
      get: () => null,
    });
    mocks.assertNotBot.mockResolvedValue({ ok: true });
    mocks.assertNotDemoEventBySlug.mockResolvedValue(undefined);
    mocks.eventFindUnique.mockResolvedValue({
      id: 'event-1',
      name: 'Test Conf',
    });
    mocks.tierFindFirst.mockResolvedValue({
      id: 'tier-logo-1',
      name: 'Media Partner — Logo',
    });
    mocks.applicationCreate.mockResolvedValue({
      id: 'mpa-caller-1',
      orgName: 'Outlet Media Group',
      contactName: 'Alex Editor',
      contactEmail: CALLER_EMAIL,
      reviewerEmail: VICTIM,
      otherApplicantEmail: VICTIM,
    });
    mocks.applicationUpdate.mockResolvedValue({
      id: 'other-partner-app',
      reviewerEmail: VICTIM,
    });
    mocks.applicationUpdateMany.mockResolvedValue({ count: 1 });
    mocks.sendEmail.mockResolvedValue({ success: true });
    mocks.recordActivity.mockResolvedValue({
      ok: true,
      id: 'act_1',
      created: true,
    });
  });

  it('returns only id and emailSent and writes the caller contact email', async () => {
    const result = await submitMediaPartnerApplication('test-event', VALID_FORM);

    expect(result.success).toBe(true);
    expect(Object.keys(result).sort()).toEqual([
      'applicationId',
      'emailSent',
      'success',
    ]);
    expect(result).toEqual({
      success: true,
      applicationId: 'mpa-caller-1',
      emailSent: true,
    });
    expect(JSON.stringify(result)).not.toContain(VICTIM);
    expect(JSON.stringify(result)).not.toContain('reviewerEmail');
    expect(JSON.stringify(result)).not.toContain('otherApplicantEmail');

    expect(mocks.applicationCreate).toHaveBeenCalledTimes(1);
    const created = mocks.applicationCreate.mock.calls[0][0] as {
      data: { contactEmail: string; id?: string };
      where?: { id?: string };
    };
    expect(created.data.contactEmail).toBe(CALLER_EMAIL);
    expect(created.data.id).toBeUndefined();
    expect(created.where).toBeUndefined();
    expect(mocks.applicationUpdate).not.toHaveBeenCalled();
    expect(mocks.applicationUpdateMany).not.toHaveBeenCalled();
  });

  it('is marked public for the apply page with the rate limit and bot gate', () => {
    const source = readFileSync(join(process.cwd(), ACTIONS_PATH), 'utf8');
    const marker = source
      .slice(
        0,
        source.indexOf('export async function submitMediaPartnerApplication'),
      )
      .split('\n')
      .at(-2);
    expect(marker).toBe(MARKER);
  });
});
