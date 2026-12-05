/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #1248 — organizer approve creates Sponsor + EventSponsor under MEDIA tier.
 * Atomic status claim; concurrent approvals materialize one EventSponsor.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { simulateConcurrentApprovalClaims } from '@/lib/media-partner-application';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  applicationFindUnique: vi.fn(),
  applicationUpdateMany: vi.fn(),
  applicationUpdate: vi.fn(),
  sponsorCreate: vi.fn(),
  eventSponsorCreate: vi.fn(),
  benefitStatusCreateMany: vi.fn(),
  transaction: vi.fn(),
  sendEmail: vi.fn(),
  recordActivity: vi.fn(),
  assertNotDemoEvent: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requireAdmin: mocks.requireAdmin,
  getCurrentUser: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    mediaPartnerApplication: {
      findUnique: mocks.applicationFindUnique,
      updateMany: mocks.applicationUpdateMany,
      update: mocks.applicationUpdate,
    },
    sponsor: { create: mocks.sponsorCreate },
    eventSponsor: { create: mocks.eventSponsorCreate },
    sponsorBenefitStatus: { createMany: mocks.benefitStatusCreateMany },
    $transaction: mocks.transaction,
  },
}));

vi.mock('@/lib/resend', () => ({ sendEmail: mocks.sendEmail }));
vi.mock('@/lib/demo-mode-guard', () => ({
  assertNotDemoEventBySlug: vi.fn(),
  assertNotDemoEvent: mocks.assertNotDemoEvent,
}));
vi.mock('@/lib/activity-write-server', () => ({
  recordActivity: mocks.recordActivity,
}));
vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
}));
vi.mock('@/lib/media-partner-tiers', () => ({
  ensureMediaPartnerTiers: vi.fn(),
  listMediaPartnerTiersForEvent: vi.fn(),
}));
vi.mock('@/lib/media-partner-thank-you', () => ({
  sendMediaPartnerThankYouEmail: vi.fn(),
}));
vi.mock('@/lib/bot-protection', () => ({
  assertNotBot: vi.fn().mockResolvedValue({ ok: true }),
}));
vi.mock('next/headers', () => ({
  headers: vi.fn().mockResolvedValue({ get: () => null }),
}));

import { updateMediaPartnerApplicationStatus } from '@/app/(public)/events/[eventSlug]/media-partners/actions';

const BASE_APP = {
  id: 'mpa-1',
  eventId: 'event-1',
  tierId: 'tier-media-1',
  orgName: 'Outlet Media',
  website: 'https://outlet.example',
  logoUrl: 'https://outlet.example/logo.png',
  description: 'Press',
  contactName: 'Alex',
  contactEmail: 'alex@outlet.example',
  ctaTitle: 'Read us',
  ctaDescription: null,
  ctaUrl: 'https://outlet.example',
  ctaLabel: 'Visit',
  status: 'SUBMITTED',
  reviewNotes: null,
  event: { id: 'event-1', name: 'Test Conf', slug: 'test-event' },
  tier: {
    id: 'tier-media-1',
    name: 'Media Partner — Logo',
    kind: 'MEDIA',
    eventId: 'event-1',
    benefitItems: [{ id: 'ben-1' }, { id: 'ben-2' }],
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAdmin.mockResolvedValue('admin-1');
  mocks.assertNotDemoEvent.mockResolvedValue(undefined);
  mocks.sendEmail.mockResolvedValue({ success: true });
  mocks.recordActivity.mockResolvedValue({ ok: true, id: 'a1', created: true });
  mocks.applicationFindUnique.mockResolvedValue(BASE_APP);
  mocks.transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
    const tx = {
      mediaPartnerApplication: {
        updateMany: mocks.applicationUpdateMany,
        update: mocks.applicationUpdate,
      },
      sponsor: { create: mocks.sponsorCreate },
      eventSponsor: { create: mocks.eventSponsorCreate },
      sponsorBenefitStatus: { createMany: mocks.benefitStatusCreateMany },
    };
    return fn(tx);
  });
  mocks.applicationUpdateMany.mockResolvedValue({ count: 1 });
  mocks.sponsorCreate.mockResolvedValue({ id: 'sponsor-1' });
  mocks.eventSponsorCreate.mockResolvedValue({ id: 'es-1' });
  mocks.applicationUpdate.mockResolvedValue({});
  mocks.benefitStatusCreateMany.mockResolvedValue({ count: 2 });
});

describe('concurrent approval claim model (#1248)', () => {
  it('two simultaneous approvals materialize exactly one EventSponsor', () => {
    const result = simulateConcurrentApprovalClaims({ attempts: 2 });
    expect(result.claimed).toBe(1);
    expect(result.rejected).toBe(1);
    expect(result.eventSponsorsMaterialized).toBe(1);
  });

  it('retried approval after claim is rejected (no double-create)', () => {
    const result = simulateConcurrentApprovalClaims({ attempts: 5 });
    expect(result.claimed).toBe(1);
    expect(result.eventSponsorsMaterialized).toBe(1);
    expect(result.rejected).toBe(4);
  });
});

describe('updateMediaPartnerApplicationStatus approve (#1248)', () => {
  it('creates Sponsor + EventSponsor under MEDIA tier on approve', async () => {
    const result = await updateMediaPartnerApplicationStatus('mpa-1', 'APPROVED');
    expect(result.success).toBe(true);
    expect(result.eventSponsorId).toBe('es-1');
    expect(mocks.applicationUpdateMany).toHaveBeenCalledWith({
      where: { id: 'mpa-1', status: 'SUBMITTED' },
      data: expect.objectContaining({ status: 'APPROVED' }),
    });
    expect(mocks.sponsorCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        companyName: 'Outlet Media',
        contactEmail: 'alex@outlet.example',
      }),
    });
    expect(mocks.eventSponsorCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        eventId: 'event-1',
        sponsorId: 'sponsor-1',
        tierId: 'tier-media-1',
        paid: true,
        pipelineStage: 'COMMITTED',
        ctaUrl: 'https://outlet.example',
      }),
    });
    // Benefit checklist rows are created inside the same transaction.
    expect(mocks.benefitStatusCreateMany).toHaveBeenCalledWith({
      data: [
        { eventSponsorId: 'es-1', benefitId: 'ben-1', completed: false },
        { eventSponsorId: 'es-1', benefitId: 'ben-2', completed: false },
      ],
      skipDuplicates: true,
    });
    expect(mocks.recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'media_partner.application.approved',
        fields: expect.objectContaining({ eventSponsorId: 'es-1' }),
      })
    );
  });

  it('rejects unauthorized callers (approve unreachable without organizer rights)', async () => {
    mocks.requireAdmin.mockRejectedValueOnce(new Error('nope'));
    const result = await updateMediaPartnerApplicationStatus('mpa-1', 'APPROVED');
    expect(result.success).toBe(false);
    expect(result.error).toBe('Unauthorized');
    expect(mocks.sponsorCreate).not.toHaveBeenCalled();
    expect(mocks.applicationUpdateMany).not.toHaveBeenCalled();
  });

  it('rejects unauthorized callers for deny as well', async () => {
    mocks.requireAdmin.mockRejectedValueOnce(new Error('nope'));
    const result = await updateMediaPartnerApplicationStatus('mpa-1', 'DENIED');
    expect(result.success).toBe(false);
    expect(result.error).toBe('Unauthorized');
    expect(mocks.applicationUpdateMany).not.toHaveBeenCalled();
  });

  it('deny path does not create Sponsor rows', async () => {
    // Deny uses prisma.mediaPartnerApplication.updateMany (not $transaction).
    mocks.applicationUpdateMany.mockResolvedValue({ count: 1 });
    const result = await updateMediaPartnerApplicationStatus('mpa-1', 'DENIED');
    expect(result.success).toBe(true);
    expect(mocks.sponsorCreate).not.toHaveBeenCalled();
    expect(mocks.eventSponsorCreate).not.toHaveBeenCalled();
    expect(mocks.applicationUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'mpa-1', status: 'SUBMITTED' },
        data: expect.objectContaining({ status: 'DENIED' }),
      })
    );
  });

  it('rejects double-approve when status guard loses the race', async () => {
    mocks.applicationUpdateMany.mockResolvedValueOnce({ count: 0 });
    const result = await updateMediaPartnerApplicationStatus('mpa-1', 'APPROVED');
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/already been decided/i);
    expect(mocks.sponsorCreate).not.toHaveBeenCalled();
    expect(mocks.eventSponsorCreate).not.toHaveBeenCalled();
  });
});

 afterEach(() => vi.unstubAllEnvs());
 it('approval email links to the configured install origin', async () => {
   vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://events.example.invalid');
   await updateMediaPartnerApplicationStatus('mpa-1', 'APPROVED');
   expect(mocks.sendEmail.mock.calls[0][0].html).toContain('https://events.example.invalid/events/');
 });
