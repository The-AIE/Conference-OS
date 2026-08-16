/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  karmaActivityFindUnique: vi.fn(),
  karmaLedgerFindFirst: vi.fn(),
  karmaLedgerCreate: vi.fn(),
  karmaLedgerAggregate: vi.fn(),
  karmaLedgerFindMany: vi.fn(),
  karmaActivityUpsert: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    karmaActivity: {
      findUnique: mocks.karmaActivityFindUnique,
      upsert: mocks.karmaActivityUpsert,
    },
    karmaLedgerEntry: {
      findFirst: mocks.karmaLedgerFindFirst,
      create: mocks.karmaLedgerCreate,
      aggregate: mocks.karmaLedgerAggregate,
      findMany: mocks.karmaLedgerFindMany,
    },
  },
}));

import {
  awardKarma,
  DEFAULT_KARMA_ACTIVITIES,
  isOneTimeActivity,
  isProfileCompleteEnough,
  karmaScore,
  ONE_TIME_ACTIVITY_KEYS,
  seedDefaultKarmaActivities,
} from '@/lib/karma';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('isOneTimeActivity / profile completeness', () => {
  it('treats seed-default one-time keys as one-time (including #1066 community)', () => {
    expect(isOneTimeActivity('profile_complete')).toBe(true);
    expect(ONE_TIME_ACTIVITY_KEYS.has('profile_complete')).toBe(true);
    expect(isOneTimeActivity('meetup_member')).toBe(true);
    expect(ONE_TIME_ACTIVITY_KEYS.has('meetup_member')).toBe(true);
    expect(isOneTimeActivity('follow_x')).toBe(true);
    expect(isOneTimeActivity('newsletter_subscribe')).toBe(true);
    expect(isOneTimeActivity('cfp_submit')).toBe(false);
    expect(isOneTimeActivity('session_signup')).toBe(false);
    expect(isOneTimeActivity('meetup_attendance')).toBe(false);
  });

  it('requires bio + two supporting fields for profile completeness', () => {
    expect(
      isProfileCompleteEnough({
        bio: 'Short',
        workplace: 'Acme',
        jobTitle: 'Engineer',
      })
    ).toBe(false);

    expect(
      isProfileCompleteEnough({
        bio: 'I build conference tooling for organizers and speakers.',
        workplace: 'Acme',
        jobTitle: 'Engineer',
      })
    ).toBe(true);

    expect(
      isProfileCompleteEnough({
        bio: 'I build conference tooling for organizers and speakers.',
        workplace: 'Acme',
      })
    ).toBe(false);

    expect(
      isProfileCompleteEnough({
        bio: 'I build conference tooling for organizers and speakers.',
        workplace: 'Acme',
        city: 'Raleigh',
      })
    ).toBe(true);
  });
});

describe('awardKarma', () => {
  it('skips missing and inactive activities', async () => {
    mocks.karmaActivityFindUnique.mockResolvedValueOnce(null);
    await expect(awardKarma('user_1', 'missing_key')).resolves.toEqual({
      awarded: false,
      reason: 'missing_activity',
      activityKey: 'missing_key',
    });

    mocks.karmaActivityFindUnique.mockResolvedValueOnce({
      key: 'profile_complete',
      points: 50,
      isActive: false,
      isOneTime: true,
    });
    await expect(awardKarma('user_1', 'profile_complete')).resolves.toEqual({
      awarded: false,
      reason: 'inactive_activity',
      activityKey: 'profile_complete',
    });
    expect(mocks.karmaLedgerCreate).not.toHaveBeenCalled();
  });

  it('is idempotent for one-time activities when isOneTime column is true', async () => {
    mocks.karmaActivityFindUnique.mockResolvedValue({
      key: 'profile_complete',
      points: 50,
      isActive: true,
      isOneTime: true,
    });

    mocks.karmaLedgerFindFirst.mockResolvedValueOnce(null);
    mocks.karmaLedgerCreate.mockResolvedValueOnce({
      id: 'entry_1',
      points: 50,
    });

    const first = await awardKarma('user_1', 'profile_complete');
    expect(first).toEqual({
      awarded: true,
      entryId: 'entry_1',
      points: 50,
      activityKey: 'profile_complete',
    });
    expect(mocks.karmaLedgerCreate).toHaveBeenCalledTimes(1);
    expect(mocks.karmaLedgerCreate.mock.calls[0][0].data.oneTimeKey).toBe(
      '6:user_1:profile_complete'
    );

    // Second award: ledger already has the one-time row.
    mocks.karmaLedgerFindFirst.mockResolvedValueOnce({ id: 'entry_1' });
    const second = await awardKarma('user_1', 'profile_complete');
    expect(second).toEqual({
      awarded: false,
      reason: 'already_awarded',
      activityKey: 'profile_complete',
    });
    expect(mocks.karmaLedgerCreate).toHaveBeenCalledTimes(1);
  });

  it('never double-awards a runtime one-time key (follow_x) from the column', async () => {
    mocks.karmaActivityFindUnique.mockResolvedValue({
      key: 'follow_x',
      points: 15,
      isActive: true,
      isOneTime: true,
    });
    mocks.karmaLedgerFindFirst.mockResolvedValueOnce(null);
    mocks.karmaLedgerCreate.mockResolvedValueOnce({ id: 'e1', points: 15 });

    const first = await awardKarma('user_1', 'follow_x');
    expect(first.awarded).toBe(true);

    mocks.karmaLedgerFindFirst.mockResolvedValueOnce({ id: 'e1' });
    const second = await awardKarma('user_1', 'follow_x');
    expect(second).toEqual({
      awarded: false,
      reason: 'already_awarded',
      activityKey: 'follow_x',
    });
    expect(mocks.karmaLedgerCreate).toHaveBeenCalledTimes(1);
  });

  it('maps a concurrent one-time unique collision to already_awarded', async () => {
    mocks.karmaActivityFindUnique.mockResolvedValue({
      key: 'follow_x',
      points: 15,
      isActive: true,
      isOneTime: true,
    });
    mocks.karmaLedgerFindFirst.mockResolvedValueOnce(null);
    mocks.karmaLedgerCreate.mockRejectedValueOnce({ code: 'P2002' });

    await expect(awardKarma('user_1', 'follow_x')).resolves.toEqual({
      awarded: false,
      reason: 'already_awarded',
      activityKey: 'follow_x',
    });
  });

  it('allows multi-award when isOneTime is false even if key was historically one-time shaped', async () => {
    mocks.karmaActivityFindUnique.mockResolvedValue({
      key: 'custom_repeatable',
      points: 5,
      isActive: true,
      isOneTime: false,
    });
    mocks.karmaLedgerCreate
      .mockResolvedValueOnce({ id: 'e1', points: 5 })
      .mockResolvedValueOnce({ id: 'e2', points: 5 });

    const a = await awardKarma('user_1', 'custom_repeatable');
    const b = await awardKarma('user_1', 'custom_repeatable');
    expect(a.awarded).toBe(true);
    expect(b.awarded).toBe(true);
    expect(mocks.karmaLedgerFindFirst).not.toHaveBeenCalled();
    expect(mocks.karmaLedgerCreate).toHaveBeenCalledTimes(2);
    expect(mocks.karmaLedgerCreate.mock.calls[0][0].data.oneTimeKey).toBeNull();
  });

  it('allows multi-award activities and snapshots points', async () => {
    mocks.karmaActivityFindUnique.mockResolvedValue({
      key: 'session_signup',
      points: 10,
      isActive: true,
      isOneTime: false,
    });
    mocks.karmaLedgerCreate
      .mockResolvedValueOnce({ id: 'e1', points: 10 })
      .mockResolvedValueOnce({ id: 'e2', points: 10 });

    const a = await awardKarma('user_1', 'session_signup', {
      eventId: 'evt_1',
      metadata: { sessionId: 's1' },
    });
    const b = await awardKarma('user_1', 'session_signup', {
      eventId: 'evt_1',
      metadata: { sessionId: 's2' },
    });

    expect(a.awarded).toBe(true);
    expect(b.awarded).toBe(true);
    expect(mocks.karmaLedgerFindFirst).not.toHaveBeenCalled();
    expect(mocks.karmaLedgerCreate).toHaveBeenCalledTimes(2);
    expect(mocks.karmaLedgerCreate.mock.calls[0][0].data.points).toBe(10);
  });

  it('sums ledger points for karmaScore', async () => {
    mocks.karmaLedgerAggregate.mockResolvedValue({ _sum: { points: 85 } });
    await expect(karmaScore('user_1')).resolves.toBe(85);

    mocks.karmaLedgerAggregate.mockResolvedValue({ _sum: { points: null } });
    await expect(karmaScore('user_1')).resolves.toBe(0);
  });
});

describe('DEFAULT_KARMA_ACTIVITIES catalog', () => {
  it('includes launch keys plus #1066 community signup seeds', () => {
    const keys = DEFAULT_KARMA_ACTIVITIES.map((a) => a.key);
    expect(keys).toEqual(
      expect.arrayContaining([
        'profile_complete',
        'session_signup',
        'review_submit',
        'refer_click',
        'refer_signup',
        'share_content',
        'cfp_submit',
        'meetup_member',
        'meetup_attendance',
        'follow_x',
        'follow_linkedin',
        'newsletter_subscribe',
        'follow_linkedin_person',
        'newsletter_subscribe_alt',
        'profile_photo',
        'follow_facebook',
        'follow_instagram',
      ])
    );
    expect(keys).toHaveLength(17);
  });

  it('sets refer_click=5 and refer_signup=50 (#1134)', () => {
    const byKey = Object.fromEntries(
      DEFAULT_KARMA_ACTIVITIES.map((a) => [a.key, a])
    );
    expect(byKey.refer_click?.points).toBe(5);
    expect(byKey.refer_signup?.points).toBe(50);
  });

  it('seeds community follow/newsletter as one-time with fulfillment metadata', () => {
    const byKey = Object.fromEntries(
      DEFAULT_KARMA_ACTIVITIES.map((a) => [a.key, a])
    );
    expect(byKey.follow_x?.fulfillment).toBe('CLICK_OUT');
    expect(byKey.follow_x?.isOneTime).toBe(true);
    expect(byKey.follow_x?.isActive).toBe(false);
    expect(byKey.newsletter_subscribe?.fulfillment).toBe('IN_APP');
    expect(byKey.newsletter_subscribe?.providerKey).toBe('beehiiv');
    expect(byKey.meetup_member?.fulfillment).toBe('IN_APP');
    expect(byKey.meetup_member?.isOneTime).toBe(true);
    expect(byKey.follow_facebook?.fulfillment).toBe('CLICK_OUT');
    expect(byKey.follow_facebook?.isOneTime).toBe(true);
    expect(byKey.follow_facebook?.isActive).toBe(false);
    expect(byKey.follow_instagram?.fulfillment).toBe('CLICK_OUT');
    expect(byKey.follow_instagram?.isOneTime).toBe(true);
    expect(byKey.follow_instagram?.isActive).toBe(false);
    expect(byKey.profile_photo?.fulfillment).toBe('AUTOMATIC');
    expect(byKey.profile_photo?.isOneTime).toBe(true);
  });

  it('seedDefaultKarmaActivities upserts each catalog row by key', async () => {
    mocks.karmaActivityUpsert.mockResolvedValue({});
    const n = await seedDefaultKarmaActivities();
    expect(n).toBe(DEFAULT_KARMA_ACTIVITIES.length);
    expect(mocks.karmaActivityUpsert).toHaveBeenCalledTimes(
      DEFAULT_KARMA_ACTIVITIES.length
    );
    const firstCall = mocks.karmaActivityUpsert.mock.calls[0][0];
    expect(firstCall.where).toEqual({ key: 'profile_complete' });
    expect(firstCall.create.key).toBe('profile_complete');
    expect(firstCall.create.isOneTime).toBe(true);
    // Re-seed must not overwrite organizer edits.
    expect(firstCall.update).toEqual({});
  });
});
