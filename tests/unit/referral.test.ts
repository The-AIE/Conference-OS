/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  referralFindFirst: vi.fn(),
  referralFindUnique: vi.fn(),
  referralCreate: vi.fn(),
  referralUpdate: vi.fn(),
  referralFindMany: vi.fn(),
  karmaLedgerFindFirst: vi.fn(),
  karmaLedgerFindMany: vi.fn(),
  karmaLedgerAggregate: vi.fn(),
  tryAwardKarma: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    referral: {
      findFirst: mocks.referralFindFirst,
      findUnique: mocks.referralFindUnique,
      create: mocks.referralCreate,
      update: mocks.referralUpdate,
      findMany: mocks.referralFindMany,
    },
    karmaLedgerEntry: {
      findFirst: mocks.karmaLedgerFindFirst,
      findMany: mocks.karmaLedgerFindMany,
      aggregate: mocks.karmaLedgerAggregate,
    },
  },
}));

vi.mock('@/lib/karma', () => ({
  tryAwardKarma: mocks.tryAwardKarma,
}));

import {
  attributeReferralConversion,
  ensureReferral,
  generateReferralCode,
  recordReferralClick,
  recordShareIntent,
} from '@/lib/referral';
import {
  buildPlatformShareIntentUrl,
  buildTrackedShareUrl,
  normalizeReferralCode,
  REFERRAL_CODE_ALPHABET,
  resolveReferralCodeFromAttribution,
  utcDayKey,
} from '@/lib/referral-core';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('referral-core pure helpers', () => {
  it('normalizes and rejects invalid codes', () => {
    expect(normalizeReferralCode('  ab12cd34  ')).toBe('AB12CD34');
    expect(normalizeReferralCode('short')).toBeNull();
    expect(normalizeReferralCode('has-dash!')).toBeNull();
    expect(normalizeReferralCode(null)).toBeNull();
  });

  it('generates short alphanumeric codes via node:crypto randomBytes', () => {
    const code = generateReferralCode(8);
    expect(code).toHaveLength(8);
    expect(normalizeReferralCode(code)).toBe(code);
    for (const ch of code) {
      expect(REFERRAL_CODE_ALPHABET).toContain(ch);
    }
  });

  it('clamps generated code length to 6–16 and yields unique samples', () => {
    expect(generateReferralCode(2)).toHaveLength(6);
    expect(generateReferralCode(32)).toHaveLength(16);
    const samples = new Set(Array.from({ length: 40 }, () => generateReferralCode(8)));
    // Extremely unlikely to collide with CSPRNG over 40 draws of 32^8 space.
    expect(samples.size).toBe(40);
  });

  it('builds tracked URLs with ref + UTM', () => {
    const absolute = buildTrackedShareUrl(
      'https://example.com/events/ata',
      'ABC12345',
      'linkedin'
    );
    expect(absolute).toContain('ref=ABC12345');
    expect(absolute).toContain('utm_source=linkedin');
    expect(absolute).toContain('utm_campaign=karma-share');
    expect(absolute).toContain('utm_content=ABC12345');

    const relative = buildTrackedShareUrl(
      '/events/ata/register?x=1',
      'ABC12345',
      'link'
    );
    expect(relative).toContain('ref=ABC12345');
    expect(relative).toContain('utm_medium=referral');
    expect(relative).toContain('x=1');
  });

  it('builds platform share intent URLs', () => {
    const tracked = 'https://example.com/e?ref=ABC12345';
    expect(buildPlatformShareIntentUrl('linkedin', tracked, 'Hi')).toContain(
      'linkedin.com'
    );
    expect(buildPlatformShareIntentUrl('x', tracked, 'Hi')).toContain(
      'twitter.com/intent'
    );
    expect(buildPlatformShareIntentUrl('facebook', tracked, 'Hi')).toContain(
      'facebook.com/sharer'
    );
  });

  it('resolves code from cookie then utm_content', () => {
    expect(
      resolveReferralCodeFromAttribution({
        cookieCode: 'cookie12',
        utmContent: 'utmcont1',
      })
    ).toBe('COOKIE12');
    expect(
      resolveReferralCodeFromAttribution({
        cookieCode: null,
        utmContent: 'utmcont1',
      })
    ).toBe('UTMCONT1');
    expect(
      resolveReferralCodeFromAttribution({
        cookieCode: 'bad',
        utmContent: null,
      })
    ).toBeNull();
  });
});

describe('ensureReferral + recordShareIntent', () => {
  it('reuses an existing Referral and awards share karma once per channel/day', async () => {
    mocks.referralFindFirst.mockResolvedValue({
      id: 'ref_1',
      code: 'EXISTING1',
      eventId: 'evt_1',
      referrerClerkId: 'user_ref',
      channel: 'linkedin',
      clicks: 0,
      conversions: 0,
    });
    mocks.karmaLedgerFindMany.mockResolvedValue([]);
    mocks.tryAwardKarma.mockResolvedValue({
      awarded: true,
      entryId: 'k1',
      points: 15,
      activityKey: 'share_content',
    });

    const first = await recordShareIntent({
      clerkUserId: 'user_ref',
      eventId: 'evt_1',
      channel: 'linkedin',
      pageUrl: 'https://example.com/events/ata',
      title: 'ATA',
    });

    expect(first.ok).toBe(true);
    if (!first.ok || first.anonymous) throw new Error('expected signed-in share');
    expect(first.code).toBe('EXISTING1');
    expect(first.trackedUrl).toContain('ref=EXISTING1');
    expect(first.platformUrl).toContain('linkedin.com');
    expect(first.karmaAwarded).toBe(true);
    expect(mocks.referralCreate).not.toHaveBeenCalled();
    expect(mocks.tryAwardKarma).toHaveBeenCalledWith(
      'user_ref',
      'share_content',
      expect.objectContaining({
        eventId: 'evt_1',
        metadata: expect.objectContaining({
          channel: 'linkedin',
          day: utcDayKey(),
        }),
      })
    );

    // Second share same channel/day: no new karma.
    mocks.karmaLedgerFindMany.mockResolvedValue([
      { metadata: { channel: 'linkedin', day: utcDayKey() } },
    ]);
    const second = await recordShareIntent({
      clerkUserId: 'user_ref',
      eventId: 'evt_1',
      channel: 'linkedin',
      pageUrl: 'https://example.com/events/ata',
      title: 'ATA',
    });
    expect(second.ok).toBe(true);
    if (!second.ok || second.anonymous) throw new Error('expected signed-in');
    expect(second.karmaAwarded).toBe(false);
    expect(mocks.tryAwardKarma).toHaveBeenCalledTimes(1);
  });

  it('creates a Referral when none exists', async () => {
    mocks.referralFindFirst.mockResolvedValue(null);
    mocks.referralCreate.mockResolvedValue({
      id: 'ref_new',
      code: 'NEWCODE1',
      eventId: 'evt_1',
      referrerClerkId: 'user_ref',
      channel: 'x',
      clicks: 0,
      conversions: 0,
    });
    mocks.karmaLedgerFindMany.mockResolvedValue([]);
    mocks.tryAwardKarma.mockResolvedValue({
      awarded: true,
      entryId: 'k2',
      points: 15,
      activityKey: 'share_content',
    });

    // Force known code via create mock; ensureReferral still calls generate.
    const row = await ensureReferral({
      referrerClerkId: 'user_ref',
      eventId: 'evt_1',
      channel: 'x',
    });
    expect(row.code).toBe('NEWCODE1');
    expect(mocks.referralCreate).toHaveBeenCalled();
  });

  it('anonymous share returns untracked URL and no karma', async () => {
    const result = await recordShareIntent({
      clerkUserId: null,
      eventId: 'evt_1',
      channel: 'facebook',
      pageUrl: 'https://example.com/events/ata',
      title: 'ATA',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected ok');
    expect(result.anonymous).toBe(true);
    expect(result.karmaAwarded).toBe(false);
    expect(result.code).toBeNull();
    expect(mocks.referralFindFirst).not.toHaveBeenCalled();
    expect(mocks.tryAwardKarma).not.toHaveBeenCalled();
  });
});

describe('recordReferralClick', () => {
  it('increments clicks when not already counted', async () => {
    mocks.referralFindUnique.mockResolvedValue({ id: 'ref_1', clicks: 2 });
    mocks.referralUpdate.mockResolvedValue({ id: 'ref_1', clicks: 3 });

    const result = await recordReferralClick({
      code: 'ABC12345',
      alreadyCounted: false,
    });
    expect(result).toEqual({
      counted: true,
      referralId: 'ref_1',
      clicks: 3,
    });
    expect(mocks.referralUpdate).toHaveBeenCalledWith({
      where: { id: 'ref_1' },
      data: { clicks: { increment: 1 } },
      select: { id: true, clicks: true },
    });
  });

  it('skips when already counted or invalid', async () => {
    await expect(
      recordReferralClick({ code: 'ABC12345', alreadyCounted: true })
    ).resolves.toEqual({ counted: false, reason: 'already_counted' });

    await expect(
      recordReferralClick({ code: 'bad', alreadyCounted: false })
    ).resolves.toEqual({ counted: false, reason: 'invalid_code' });

    expect(mocks.referralUpdate).not.toHaveBeenCalled();
  });
});

describe('attributeReferralConversion', () => {
  it('increments conversions and awards refer_signup once', async () => {
    mocks.referralFindUnique.mockResolvedValue({
      id: 'ref_1',
      referrerClerkId: 'user_ref',
      eventId: 'evt_1',
      conversions: 0,
    });
    mocks.karmaLedgerFindFirst.mockResolvedValueOnce(null);
    mocks.referralUpdate.mockResolvedValue({ id: 'ref_1', conversions: 1 });
    mocks.tryAwardKarma.mockResolvedValue({
      awarded: true,
      entryId: 'k_ref',
      points: 40,
      activityKey: 'refer_signup',
    });

    const first = await attributeReferralConversion({
      code: 'ABC12345',
      registrationId: 'reg_1',
      eventId: 'evt_1',
      convertingClerkUserId: 'user_new',
    });
    expect(first).toEqual({
      ok: true,
      referralId: 'ref_1',
      conversions: 1,
      karmaAwarded: true,
    });
    expect(mocks.tryAwardKarma).toHaveBeenCalledWith(
      'user_ref',
      'refer_signup',
      expect.objectContaining({
        eventId: 'evt_1',
        metadata: expect.objectContaining({
          referralId: 'ref_1',
          registrationId: 'reg_1',
        }),
      })
    );

    // Idempotent second call for same registration.
    mocks.karmaLedgerFindFirst.mockResolvedValueOnce({ id: 'k_ref' });
    const second = await attributeReferralConversion({
      code: 'ABC12345',
      registrationId: 'reg_1',
      eventId: 'evt_1',
      convertingClerkUserId: 'user_new',
    });
    expect(second).toEqual({ ok: false, reason: 'already_converted' });
    expect(mocks.referralUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.tryAwardKarma).toHaveBeenCalledTimes(1);
  });

  it('blocks self-referral', async () => {
    mocks.referralFindUnique.mockResolvedValue({
      id: 'ref_1',
      referrerClerkId: 'user_same',
      eventId: 'evt_1',
      conversions: 0,
    });

    await expect(
      attributeReferralConversion({
        code: 'ABC12345',
        registrationId: 'reg_self',
        eventId: 'evt_1',
        convertingClerkUserId: 'user_same',
      })
    ).resolves.toEqual({ ok: false, reason: 'self_referral' });

    expect(mocks.referralUpdate).not.toHaveBeenCalled();
    expect(mocks.tryAwardKarma).not.toHaveBeenCalled();
  });
});
