/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1248 — public apply path must not create tiers; ensure is authorized-only.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  sponsorTierFindMany: vi.fn(),
  sponsorTierFindFirst: vi.fn(),
  sponsorTierCreate: vi.fn(),
  sponsorTierAggregate: vi.fn(),
  requireAdmin: vi.fn(),
  eventFindUnique: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    sponsorTier: {
      findMany: mocks.sponsorTierFindMany,
      findFirst: mocks.sponsorTierFindFirst,
      create: mocks.sponsorTierCreate,
      aggregate: mocks.sponsorTierAggregate,
    },
    event: { findUnique: mocks.eventFindUnique },
  },
}));

vi.mock('@/lib/auth', () => ({
  requireAdmin: mocks.requireAdmin,
}));

vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
}));

import { listMediaPartnerTiersForEvent } from '@/lib/media-partner-tiers';
import { ensureMediaPartnerTiersAction } from '@/app/(public)/events/[eventSlug]/media-partners/actions';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('listMediaPartnerTiersForEvent (public GET path) (#1248)', () => {
  it('reads published MEDIA tiers and creates nothing', async () => {
    mocks.sponsorTierFindMany.mockResolvedValue([
      {
        id: 'tier-1',
        name: 'Media Partner — Logo',
        description: 'Logo tier',
        emailMailings: 0,
        benefitItems: [],
      },
    ]);

    const tiers = await listMediaPartnerTiersForEvent('event-1');
    expect(tiers).toHaveLength(1);
    expect(mocks.sponsorTierFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { eventId: 'event-1', kind: 'MEDIA', isPublished: true },
      })
    );
    // Public list path must never write.
    expect(mocks.sponsorTierCreate).not.toHaveBeenCalled();
  });
});

describe('ensureMediaPartnerTiersAction authorization (#1248)', () => {
  it('is unreachable without organizer rights', async () => {
    mocks.requireAdmin.mockRejectedValueOnce(new Error('nope'));
    const result = await ensureMediaPartnerTiersAction('test-event');
    expect(result.success).toBe(false);
    expect(result.error).toBe('Unauthorized');
    expect(mocks.sponsorTierCreate).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
  });
});
