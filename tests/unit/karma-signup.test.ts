/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  karmaActivityFindMany: vi.fn(),
  karmaActivityFindUnique: vi.fn(),
  karmaLedgerFindMany: vi.fn(),
  karmaLedgerFindFirst: vi.fn(),
  karmaLedgerCreate: vi.fn(),
  attendeeConsentCreate: vi.fn(),
  pushEmailToBeehiiv: vi.fn(),
  resolveBeehiivSubscribeTarget: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    karmaActivity: {
      findMany: mocks.karmaActivityFindMany,
      findUnique: mocks.karmaActivityFindUnique,
    },
    karmaLedgerEntry: {
      findMany: mocks.karmaLedgerFindMany,
      findFirst: mocks.karmaLedgerFindFirst,
      create: mocks.karmaLedgerCreate,
    },
    attendeeConsent: {
      create: mocks.attendeeConsentCreate,
    },
  },
}));

vi.mock('@/lib/esp/newsletter-subscribe', () => ({
  pushEmailToBeehiiv: mocks.pushEmailToBeehiiv,
  resolveBeehiivSubscribeTarget: mocks.resolveBeehiivSubscribeTarget,
}));

import {
  awardClickOutKarma,
  buildNewsletterKarmaConsentText,
  hasSignupKarmaStep,
  isSignupActionReady,
  listSignupKarmaActivities,
  subscribeNewsletterForKarma,
} from '@/lib/karma-signup';
import { normalizeKarmaTargetUrl } from '@/lib/karma-url';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.attendeeConsentCreate.mockResolvedValue({ id: 'consent_1' });
});

describe('isSignupActionReady', () => {
  it('requires targetUrl for CLICK_OUT', () => {
    expect(
      isSignupActionReady({
        key: 'follow_x',
        fulfillment: 'CLICK_OUT',
        targetUrl: null,
      })
    ).toBe(false);
    expect(
      isSignupActionReady({
        key: 'follow_x',
        fulfillment: 'CLICK_OUT',
        targetUrl: 'https://x.com/example',
      })
    ).toBe(true);
    expect(
      isSignupActionReady({
        key: 'follow_x',
        fulfillment: 'CLICK_OUT',
        targetUrl: 'javascript:alert(1)',
      })
    ).toBe(false);
    expect(normalizeKarmaTargetUrl('http://example.com')).toBeNull();
    expect(normalizeKarmaTargetUrl('https://127.0.0.1/private')).toBeNull();
    expect(normalizeKarmaTargetUrl('https://localhost/private')).toBeNull();
  });

  it('allows meetup_member and beehiiv IN_APP rows', () => {
    expect(
      isSignupActionReady({
        key: 'meetup_member',
        fulfillment: 'IN_APP',
      })
    ).toBe(true);
    expect(
      isSignupActionReady({
        key: 'newsletter_subscribe',
        fulfillment: 'IN_APP',
        providerKey: 'beehiiv',
      })
    ).toBe(true);
    expect(
      isSignupActionReady({
        key: 'mystery',
        fulfillment: 'IN_APP',
        providerKey: 'unknown',
      })
    ).toBe(false);
  });
});

describe('listSignupKarmaActivities / skip path', () => {
  it('returns empty when no active ready rows (skip the step)', async () => {
    mocks.karmaActivityFindMany.mockResolvedValue([
      {
        id: '1',
        key: 'follow_x',
        label: 'Follow',
        points: 15,
        description: null,
        eventDescription: null,
        isOneTime: true,
        fulfillment: 'CLICK_OUT',
        targetUrl: null,
        providerKey: null,
        providerConfig: null,
        incentiveCopy: null,
        category: 'social_follow',
        iconUrl: null,
        sortOrder: 10,
      },
    ]);
    const rows = await listSignupKarmaActivities({ clerkUserId: 'u1' });
    expect(rows).toEqual([]);
    expect(await hasSignupKarmaStep()).toBe(false);
    // No ledger lookup when nothing is ready.
    expect(mocks.karmaLedgerFindMany).not.toHaveBeenCalled();
  });

  it('orders ready rows and marks completed ledger keys', async () => {
    mocks.karmaActivityFindMany.mockResolvedValue([
      {
        id: 'a',
        key: 'follow_x',
        label: 'Follow X',
        points: 15,
        description: null,
        eventDescription: 'Follow us',
        isOneTime: true,
        fulfillment: 'CLICK_OUT',
        targetUrl: 'https://x.com/org',
        providerKey: null,
        providerConfig: null,
        incentiveCopy: 'Earn 15',
        category: 'social_follow',
        iconUrl: null,
        sortOrder: 10,
      },
      {
        id: 'b',
        key: 'meetup_member',
        label: 'Meetup',
        points: 25,
        description: null,
        eventDescription: null,
        isOneTime: true,
        fulfillment: 'IN_APP',
        targetUrl: null,
        providerKey: null,
        providerConfig: null,
        incentiveCopy: null,
        category: 'community',
        iconUrl: null,
        sortOrder: 40,
      },
    ]);
    mocks.karmaLedgerFindMany.mockResolvedValue([
      { activityKey: 'follow_x' },
    ]);

    const rows = await listSignupKarmaActivities({ clerkUserId: 'u1' });
    expect(rows).toHaveLength(2);
    expect(rows[0].key).toBe('follow_x');
    expect(rows[0].completed).toBe(true);
    expect(rows[1].key).toBe('meetup_member');
    expect(rows[1].completed).toBe(false);
    expect(await hasSignupKarmaStep()).toBe(true);
  });
});

describe('awardClickOutKarma', () => {
  it('awards once for CLICK_OUT and returns targetUrl', async () => {
    mocks.karmaActivityFindUnique
      .mockResolvedValueOnce({
        key: 'follow_x',
        isActive: true,
        fulfillment: 'CLICK_OUT',
        targetUrl: 'https://x.com/org',
      })
      // awardKarma second lookup
      .mockResolvedValueOnce({
        key: 'follow_x',
        points: 15,
        isActive: true,
        isOneTime: true,
      });
    mocks.karmaLedgerFindFirst.mockResolvedValueOnce(null);
    mocks.karmaLedgerCreate.mockResolvedValueOnce({ id: 'e1', points: 15 });

    const result = await awardClickOutKarma({
      clerkUserId: 'user_1',
      activityKey: 'follow_x',
    });
    expect(result.awarded).toBe(true);
    if (result.awarded) {
      expect(result.points).toBe(15);
      expect(result.targetUrl).toBe('https://x.com/org');
    }
  });

  it('rejects re-click double award for one-time follow', async () => {
    mocks.karmaActivityFindUnique
      .mockResolvedValueOnce({
        key: 'follow_x',
        isActive: true,
        fulfillment: 'CLICK_OUT',
        targetUrl: 'https://x.com/org',
      })
      .mockResolvedValueOnce({
        key: 'follow_x',
        points: 15,
        isActive: true,
        isOneTime: true,
      });
    mocks.karmaLedgerFindFirst.mockResolvedValueOnce({ id: 'existing' });

    const result = await awardClickOutKarma({
      clerkUserId: 'user_1',
      activityKey: 'follow_x',
    });
    expect(result).toMatchObject({
      awarded: false,
      reason: 'already_awarded',
      activityKey: 'follow_x',
    });
    expect(mocks.karmaLedgerCreate).not.toHaveBeenCalled();
  });

  it('rejects non-CLICK_OUT fulfillment', async () => {
    mocks.karmaActivityFindUnique.mockResolvedValueOnce({
      key: 'newsletter_subscribe',
      isActive: true,
      fulfillment: 'IN_APP',
      targetUrl: null,
    });
    const result = await awardClickOutKarma({
      clerkUserId: 'user_1',
      activityKey: 'newsletter_subscribe',
    });
    expect(result).toEqual({
      awarded: false,
      reason: 'invalid_fulfillment',
      activityKey: 'newsletter_subscribe',
    });
  });

  it('rejects a click-out activity outside the deployment organization', async () => {
    mocks.karmaActivityFindUnique.mockResolvedValueOnce({
      key: 'follow_x',
      isActive: true,
      fulfillment: 'CLICK_OUT',
      targetUrl: 'https://x.com/org',
      organizationId: 'org_other',
    });
    const result = await awardClickOutKarma({
      clerkUserId: 'user_1',
      activityKey: 'follow_x',
      organizationId: 'org_current',
    });
    expect(result).toEqual({
      awarded: false,
      reason: 'invalid_scope',
      activityKey: 'follow_x',
    });
    expect(mocks.karmaLedgerCreate).not.toHaveBeenCalled();
  });
});

describe('subscribeNewsletterForKarma', () => {
  const baseActivity = {
    key: 'newsletter_subscribe',
    isActive: true,
    fulfillment: 'IN_APP' as const,
    providerKey: 'beehiiv',
    providerConfig: { publicationId: 'pub_abc' },
    label: 'ATA Newsletter',
  };

  it('requires explicit consent', async () => {
    const result = await subscribeNewsletterForKarma({
      clerkUserId: 'user_1',
      activityKey: 'newsletter_subscribe',
      email: 'a@example.com',
      consent: false,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('consent_required');
    expect(mocks.pushEmailToBeehiiv).not.toHaveBeenCalled();
    expect(mocks.attendeeConsentCreate).not.toHaveBeenCalled();
  });

  it('logs consent and awards only after Beehiiv success', async () => {
    mocks.karmaActivityFindUnique
      .mockResolvedValueOnce(baseActivity)
      .mockResolvedValueOnce({
        key: 'newsletter_subscribe',
        points: 20,
        isActive: true,
        isOneTime: true,
      });
    mocks.pushEmailToBeehiiv.mockResolvedValueOnce({
      ok: true,
      externalId: 'sub_1',
      status: 'active',
      active: true,
    });
    mocks.karmaLedgerFindFirst.mockResolvedValueOnce(null);
    mocks.karmaLedgerCreate.mockResolvedValueOnce({ id: 'e1', points: 20 });

    const result = await subscribeNewsletterForKarma({
      clerkUserId: 'user_1',
      activityKey: 'newsletter_subscribe',
      email: 'a@example.com',
      consent: true,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.awarded).toBe(true);
      expect(result.points).toBe(20);
      expect(result.externalId).toBe('sub_1');
    }
    expect(mocks.attendeeConsentCreate).toHaveBeenCalledTimes(1);
    expect(mocks.attendeeConsentCreate.mock.calls[0][0].data.granted).toBe(
      true
    );
    expect(mocks.attendeeConsentCreate.mock.calls[0][0].data.consentText).toBe(
      buildNewsletterKarmaConsentText(baseActivity)
    );
    expect(mocks.pushEmailToBeehiiv).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'a@example.com',
        publicationId: 'pub_abc',
        timeoutMs: 3_000,
      })
    );
  });

  it('does not award while Beehiiv double opt-in is pending', async () => {
    mocks.karmaActivityFindUnique.mockResolvedValueOnce(baseActivity);
    mocks.pushEmailToBeehiiv.mockResolvedValueOnce({
      ok: true,
      externalId: 'sub_pending',
      status: 'validating',
      active: false,
    });

    const result = await subscribeNewsletterForKarma({
      clerkUserId: 'user_1',
      activityKey: 'newsletter_subscribe',
      email: 'a@example.com',
      consent: true,
    });

    expect(result).toMatchObject({
      ok: true,
      awarded: false,
      points: 0,
      confirmationPending: true,
    });
    expect(mocks.attendeeConsentCreate).toHaveBeenCalledTimes(1);
    expect(mocks.karmaLedgerCreate).not.toHaveBeenCalled();
  });

  it('does not award when Beehiiv fails (consent still logged)', async () => {
    mocks.karmaActivityFindUnique.mockResolvedValueOnce(baseActivity);
    mocks.pushEmailToBeehiiv.mockResolvedValueOnce({
      ok: false,
      error: 'API down',
    });

    const result = await subscribeNewsletterForKarma({
      clerkUserId: 'user_1',
      activityKey: 'newsletter_subscribe',
      email: 'a@example.com',
      consent: true,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('beehiiv_failed');
    expect(mocks.attendeeConsentCreate).toHaveBeenCalledTimes(1);
    expect(mocks.karmaLedgerCreate).not.toHaveBeenCalled();
  });

  it('does not award when Beehiiv is unconfigured', async () => {
    mocks.karmaActivityFindUnique.mockResolvedValueOnce({
      ...baseActivity,
      providerConfig: {},
    });
    mocks.resolveBeehiivSubscribeTarget.mockReturnValueOnce(null);

    const result = await subscribeNewsletterForKarma({
      clerkUserId: 'user_1',
      activityKey: 'newsletter_subscribe',
      email: 'a@example.com',
      consent: true,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('beehiiv_unconfigured');
    expect(mocks.attendeeConsentCreate).not.toHaveBeenCalled();
    expect(mocks.karmaLedgerCreate).not.toHaveBeenCalled();
  });

  it('rejects a newsletter activity outside the deployment organization', async () => {
    mocks.karmaActivityFindUnique.mockResolvedValueOnce({
      ...baseActivity,
      organizationId: 'org_other',
    });

    const result = await subscribeNewsletterForKarma({
      clerkUserId: 'user_1',
      activityKey: 'newsletter_subscribe',
      email: 'a@example.com',
      consent: true,
      organizationId: 'org_current',
    });

    expect(result).toMatchObject({ ok: false, reason: 'invalid_scope' });
    expect(mocks.attendeeConsentCreate).not.toHaveBeenCalled();
    expect(mocks.pushEmailToBeehiiv).not.toHaveBeenCalled();
    expect(mocks.karmaLedgerCreate).not.toHaveBeenCalled();
  });

  it('buildNewsletterKarmaConsentText names the list', () => {
    const text = buildNewsletterKarmaConsentText({
      label: 'All Things AI',
      providerConfig: { publicationId: 'pub_x' },
    });
    expect(text).toContain('All Things AI');
    expect(text).toContain('pub_x');
    expect(text.toLowerCase()).toContain('optional');
  });
});
