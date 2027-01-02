/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Dashboard benefits must not request every EventSponsor scalar. An include
 * without select asks Prisma for later columns a rollout database may lack.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  eventSponsorFindFirst: vi.fn(),
  sponsorTierFindMany: vi.fn(),
  sponsorBenefitFindMany: vi.fn(),
  sponsorBenefitStatusFindMany: vi.fn(),
  sponsorBenefitStatusCreateMany: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    eventSponsor: { findFirst: mocks.eventSponsorFindFirst },
    sponsorTier: { findMany: mocks.sponsorTierFindMany },
    sponsorBenefit: { findMany: mocks.sponsorBenefitFindMany },
    sponsorBenefitStatus: {
      findMany: mocks.sponsorBenefitStatusFindMany,
      createMany: mocks.sponsorBenefitStatusCreateMany,
    },
  },
}));

import { getEffectiveBenefitsForEventSponsor } from '@/lib/services/sponsorship';

const BENEFIT = {
  id: 'benefit_logo',
  name: 'Logo on website',
  description: 'Logo on website',
  quantity: null,
  displayOrder: 1,
  alsoGrantedByAddOnIds: [],
  tierId: 'tier_gold',
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.eventSponsorFindFirst.mockResolvedValue({
    id: 'es_1',
    eventId: 'event_1',
    tierId: 'tier_gold',
    tier: { benefitItems: [BENEFIT] },
    addOns: [],
  });
  mocks.sponsorTierFindMany.mockResolvedValue([
    { id: 'tier_gold', benefitItems: [BENEFIT] },
  ]);
  mocks.sponsorBenefitFindMany.mockResolvedValue([{ id: BENEFIT.id }]);
  mocks.sponsorBenefitStatusFindMany.mockResolvedValue([
    { benefitId: BENEFIT.id, completed: false },
  ]);
  mocks.sponsorBenefitStatusCreateMany.mockResolvedValue({ count: 0 });
});

describe('getEffectiveBenefitsForEventSponsor rollout read', () => {
  it('selects only the EventSponsor fields the checklist needs', async () => {
    const result = await getEffectiveBenefitsForEventSponsor('event_1', 'es_1');

    expect(result.benefits.map((benefit) => benefit.id)).toEqual([BENEFIT.id]);
    expect(mocks.eventSponsorFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'es_1', eventId: 'event_1' },
        select: expect.objectContaining({
          id: true,
          eventId: true,
          addOns: { select: { addOnId: true } },
        }),
      }),
    );

    const query = mocks.eventSponsorFindFirst.mock.calls[0]?.[0] as {
      include?: unknown;
      select?: Record<string, unknown>;
    };
    expect(query.include).toBeUndefined();
    expect(query.select).toBeDefined();
    expect(query.select).not.toHaveProperty('publishCodeOnPartnerPage');
    expect(Object.keys(query.select ?? {}).sort()).toEqual([
      'addOns',
      'eventId',
      'id',
      'tier',
    ]);
  });
});
