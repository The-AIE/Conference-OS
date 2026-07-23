/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  badgeFindMany: vi.fn(),
  userBadgeFindMany: vi.fn(),
  userBadgeCreate: vi.fn(),
  badgeUpsert: vi.fn(),
  karmaScore: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    badge: {
      findMany: mocks.badgeFindMany,
      upsert: mocks.badgeUpsert,
    },
    userBadge: {
      findMany: mocks.userBadgeFindMany,
      create: mocks.userBadgeCreate,
    },
  },
}));

vi.mock('@/lib/karma', () => ({
  karmaScore: mocks.karmaScore,
}));

import {
  awardEligibleBadges,
  DEFAULT_BADGES,
  evaluateBadgeCriteria,
  parseBadgeCriteria,
  seedDefaultBadges,
} from '@/lib/badges';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('parseBadgeCriteria / evaluateBadgeCriteria', () => {
  it('parses minKarma and role criteria', () => {
    expect(parseBadgeCriteria({ minKarma: 100 })).toEqual({ minKarma: 100 });
    expect(parseBadgeCriteria({ role: 'Speaker' })).toEqual({
      role: 'speaker',
    });
    expect(parseBadgeCriteria({ minKarma: '50', role: 'sponsor' })).toEqual({
      minKarma: 50,
      role: 'sponsor',
    });
    expect(parseBadgeCriteria({})).toBeNull();
    expect(parseBadgeCriteria(null)).toBeNull();
    expect(parseBadgeCriteria('nope')).toBeNull();
  });

  it('evaluates minKarma thresholds', () => {
    expect(
      evaluateBadgeCriteria({ minKarma: 100 }, { karmaScore: 99, roles: [] })
    ).toMatchObject({ met: false });
    expect(
      evaluateBadgeCriteria({ minKarma: 100 }, { karmaScore: 100, roles: [] })
    ).toMatchObject({ met: true });
    expect(
      evaluateBadgeCriteria({ minKarma: 25 }, { karmaScore: 50, roles: [] })
    ).toMatchObject({ met: true });
  });

  it('evaluates role criteria (case-insensitive)', () => {
    expect(
      evaluateBadgeCriteria(
        { role: 'speaker' },
        { karmaScore: 0, roles: ['attendee'] }
      )
    ).toMatchObject({ met: false });
    expect(
      evaluateBadgeCriteria(
        { role: 'speaker' },
        { karmaScore: 0, roles: ['Speaker'] }
      )
    ).toMatchObject({ met: true });
  });

  it('requires all criteria fields (AND)', () => {
    const criteria = { minKarma: 50, role: 'sponsor' };
    expect(
      evaluateBadgeCriteria(criteria, {
        karmaScore: 100,
        roles: ['attendee'],
      })
    ).toMatchObject({ met: false });
    expect(
      evaluateBadgeCriteria(criteria, {
        karmaScore: 100,
        roles: ['sponsor'],
      })
    ).toMatchObject({ met: true });
  });

  it('does not auto-award empty criteria', () => {
    expect(
      evaluateBadgeCriteria(null, { karmaScore: 999, roles: ['admin'] })
    ).toEqual({ met: false, reasons: ['no_criteria'] });
  });
});

describe('awardEligibleBadges', () => {
  it('awards badges that meet criteria and is idempotent on re-run', async () => {
    mocks.karmaScore.mockResolvedValue(100);
    mocks.badgeFindMany.mockResolvedValue([
      {
        id: 'b_orbit',
        key: 'orbit',
        name: 'Orbit',
        criteria: { minKarma: 100 },
      },
      {
        id: 'b_speaker',
        key: 'role_speaker',
        name: 'Speaker',
        criteria: { role: 'speaker' },
      },
      {
        id: 'b_interstellar',
        key: 'interstellar',
        name: 'Interstellar',
        criteria: { minKarma: 1000 },
      },
    ]);

    // First pass: no existing awards.
    mocks.userBadgeFindMany.mockResolvedValueOnce([]);
    mocks.userBadgeCreate
      .mockResolvedValueOnce({ id: 'ub1' })
      .mockResolvedValueOnce({ id: 'ub2' });

    const first = await awardEligibleBadges('user_1', {
      roles: ['speaker'],
      karmaScore: 100,
    });

    expect(first.filter((b) => b.newlyAwarded).map((b) => b.key).sort()).toEqual(
      ['orbit', 'role_speaker']
    );
    expect(mocks.userBadgeCreate).toHaveBeenCalledTimes(2);
    // Interstellar not met.
    expect(first.find((b) => b.key === 'interstellar')).toBeUndefined();

    // Second pass: both already awarded — no new creates.
    mocks.userBadgeFindMany.mockResolvedValueOnce([
      { badgeId: 'b_orbit' },
      { badgeId: 'b_speaker' },
    ]);
    const second = await awardEligibleBadges('user_1', {
      roles: ['speaker'],
      karmaScore: 100,
    });
    expect(second.every((b) => !b.newlyAwarded)).toBe(true);
    // Still only 2 creates total.
    expect(mocks.userBadgeCreate).toHaveBeenCalledTimes(2);
  });

  it('treats unique constraint races as already awarded', async () => {
    mocks.badgeFindMany.mockResolvedValue([
      {
        id: 'b_liftoff',
        key: 'liftoff',
        name: 'Liftoff',
        criteria: { minKarma: 25 },
      },
    ]);
    mocks.userBadgeFindMany.mockResolvedValue([]);
    mocks.userBadgeCreate.mockRejectedValueOnce({ code: 'P2002' });

    const result = await awardEligibleBadges('user_1', {
      karmaScore: 50,
      roles: [],
    });
    expect(result).toEqual([
      {
        badgeId: 'b_liftoff',
        key: 'liftoff',
        name: 'Liftoff',
        newlyAwarded: false,
      },
    ]);
  });
});

describe('DEFAULT_BADGES catalog', () => {
  it('includes ladder + role badges', () => {
    const keys = DEFAULT_BADGES.map((b) => b.key);
    expect(keys).toEqual(
      expect.arrayContaining([
        'liftoff',
        'orbit',
        'moonwalker',
        'voyager',
        'interstellar',
        'role_speaker',
        'role_sponsor',
        'role_community_partner',
      ])
    );
  });

  it('seedDefaultBadges upserts without overwriting edits', async () => {
    mocks.badgeUpsert.mockResolvedValue({});
    const n = await seedDefaultBadges();
    expect(n).toBe(DEFAULT_BADGES.length);
    expect(mocks.badgeUpsert).toHaveBeenCalledTimes(DEFAULT_BADGES.length);
    expect(mocks.badgeUpsert.mock.calls[0][0].update).toEqual({});
  });
});
