/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { Prisma } from "@prisma/client";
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
  karmaLedgerCount: vi.fn(),
  tryAwardKarma: vi.fn(),
  awardKarma: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock('@/lib/db', () => {
  const mockPrisma = {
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
      count: mocks.karmaLedgerCount,
    },
    // withSerializableRetry (src/lib/prisma-retry.ts) calls prisma.$transaction
    // with an interactive callback — simulate it by invoking the callback with
    // this same mock client, matching Prisma's TransactionClient shape closely
    // enough for these unit tests (no real isolation semantics needed here).
    $transaction: mocks.transaction,
  };
  mocks.transaction.mockImplementation((fn: (tx: typeof mockPrisma) => unknown) =>
    fn(mockPrisma)
  );
  return { prisma: mockPrisma };
});

vi.mock('@/lib/karma', () => ({
  tryAwardKarma: mocks.tryAwardKarma,
  awardKarma: mocks.awardKarma,
}));

import {
  attributeReferralConversion,
  ensureReferral,
  generateReferralCode,
  recordReferralClick,
  recordShareIntent,
  REFER_CLICK_CAP_PER_EVENT,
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
      'https://example.com/events/example-conf',
      'ABC12345',
      'linkedin'
    );
    expect(absolute).toContain('ref=ABC12345');
    expect(absolute).toContain('utm_source=linkedin');
    expect(absolute).toContain('utm_campaign=karma-share');
    expect(absolute).toContain('utm_content=ABC12345');

    const relative = buildTrackedShareUrl(
      '/events/example-conf/register?x=1',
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
      pageUrl: 'https://example.com/events/example-conf',
      title: 'Example Conf',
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
      pageUrl: 'https://example.com/events/example-conf',
      title: 'Example Conf',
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
      pageUrl: 'https://example.com/events/example-conf',
      title: 'Example Conf',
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
    mocks.referralFindUnique.mockResolvedValue({
      id: 'ref_1',
      clicks: 2,
      referrerClerkId: 'user_ref',
      eventId: 'evt_1',
    });
    mocks.referralUpdate.mockResolvedValue({ id: 'ref_1', clicks: 3 });
    // No visitor identity → no karma path queries needed beyond findUnique.

    const result = await recordReferralClick({
      code: 'ABC12345',
      alreadyCounted: false,
    });
    expect(result).toEqual({
      counted: true,
      referralId: 'ref_1',
      clicks: 3,
      karmaAwarded: false,
    });
    expect(mocks.referralUpdate).toHaveBeenCalledWith({
      where: { id: 'ref_1' },
      data: { clicks: { increment: 1 } },
      select: { id: true, clicks: true },
    });
    expect(mocks.awardKarma).not.toHaveBeenCalled();
  });

  it('skips click increment when already counted or invalid', async () => {
    mocks.referralFindUnique.mockResolvedValue({
      id: 'ref_1',
      clicks: 3,
      referrerClerkId: 'user_ref',
      eventId: 'evt_1',
    });

    await expect(
      recordReferralClick({ code: 'ABC12345', alreadyCounted: true })
    ).resolves.toEqual({
      counted: false,
      reason: 'already_counted',
      karmaAwarded: false,
    });

    await expect(
      recordReferralClick({ code: 'bad', alreadyCounted: false })
    ).resolves.toEqual({
      counted: false,
      reason: 'invalid_code',
      karmaAwarded: false,
    });

    expect(mocks.referralUpdate).not.toHaveBeenCalled();
  });

  it('awards refer_click once per visitor (ledger dedupe), not cookie-alone', async () => {
    mocks.referralFindUnique.mockResolvedValue({
      id: 'ref_1',
      clicks: 0,
      referrerClerkId: 'user_ref',
      eventId: 'evt_1',
    });
    mocks.referralUpdate.mockResolvedValue({ id: 'ref_1', clicks: 1 });
    mocks.karmaLedgerFindFirst.mockResolvedValueOnce(null);
    mocks.karmaLedgerCount.mockResolvedValueOnce(0);
    mocks.awardKarma.mockResolvedValue({
      awarded: true,
      entryId: 'k_click',
      points: 5,
      activityKey: 'refer_click',
    });

    const first = await recordReferralClick({
      code: 'ABC12345',
      alreadyCounted: false,
      visitorClerkId: 'user_visitor',
    });
    expect(first).toEqual({
      counted: true,
      referralId: 'ref_1',
      clicks: 1,
      karmaAwarded: true,
    });
    expect(mocks.awardKarma).toHaveBeenCalledWith(
      'user_ref',
      'refer_click',
      expect.objectContaining({
        eventId: 'evt_1',
        metadata: expect.objectContaining({
          visitorClerkId: 'user_visitor',
          referralId: 'ref_1',
          code: 'ABC12345',
        }),
      }),
      expect.anything()
    );

    // Same visitor again (cookie cleared so click re-counts) — no second award.
    mocks.referralUpdate.mockResolvedValue({ id: 'ref_1', clicks: 2 });
    mocks.karmaLedgerFindFirst.mockResolvedValueOnce({ id: 'k_click' });
    const second = await recordReferralClick({
      code: 'ABC12345',
      alreadyCounted: false,
      visitorClerkId: 'user_visitor',
    });
    expect(second.karmaAwarded).toBe(false);
    expect(mocks.awardKarma).toHaveBeenCalledTimes(1);
  });

  it('blocks self-referral for refer_click', async () => {
    mocks.referralFindUnique.mockResolvedValue({
      id: 'ref_1',
      clicks: 0,
      referrerClerkId: 'user_same',
      eventId: 'evt_1',
    });
    mocks.referralUpdate.mockResolvedValue({ id: 'ref_1', clicks: 1 });

    const result = await recordReferralClick({
      code: 'ABC12345',
      alreadyCounted: false,
      visitorClerkId: 'user_same',
    });
    expect(result.counted).toBe(true);
    expect(result.karmaAwarded).toBe(false);
    expect(mocks.awardKarma).not.toHaveBeenCalled();
    expect(mocks.karmaLedgerFindFirst).not.toHaveBeenCalled();
  });

  it('caps refer_click at 10 per referrer per event (10th awards, 11th does not)', async () => {
    mocks.referralFindUnique.mockResolvedValue({
      id: 'ref_1',
      clicks: 9,
      referrerClerkId: 'user_ref',
      eventId: 'evt_1',
    });
    mocks.referralUpdate.mockResolvedValue({ id: 'ref_1', clicks: 10 });
    mocks.karmaLedgerFindFirst.mockResolvedValue(null);
    mocks.karmaLedgerCount.mockResolvedValueOnce(REFER_CLICK_CAP_PER_EVENT - 1);
    mocks.awardKarma.mockResolvedValue({
      awarded: true,
      entryId: 'k_10',
      points: 5,
      activityKey: 'refer_click',
    });

    const tenth = await recordReferralClick({
      code: 'ABC12345',
      alreadyCounted: false,
      visitorClerkId: 'user_v10',
    });
    expect(tenth.karmaAwarded).toBe(true);
    expect(mocks.awardKarma).toHaveBeenCalledTimes(1);

    mocks.referralUpdate.mockResolvedValue({ id: 'ref_1', clicks: 11 });
    mocks.karmaLedgerCount.mockResolvedValueOnce(REFER_CLICK_CAP_PER_EVENT);
    const eleventh = await recordReferralClick({
      code: 'ABC12345',
      alreadyCounted: false,
      visitorClerkId: 'user_v11',
    });
    expect(eleventh.karmaAwarded).toBe(false);
    expect(mocks.awardKarma).toHaveBeenCalledTimes(1);
  });

  it('still tries karma when click cookie already counted (durable identity)', async () => {
    mocks.referralFindUnique.mockResolvedValue({
      id: 'ref_1',
      clicks: 5,
      referrerClerkId: 'user_ref',
      eventId: 'evt_1',
    });
    mocks.karmaLedgerFindFirst.mockResolvedValueOnce(null);
    mocks.karmaLedgerCount.mockResolvedValueOnce(2);
    mocks.awardKarma.mockResolvedValue({
      awarded: true,
      entryId: 'k_late',
      points: 5,
      activityKey: 'refer_click',
    });

    const result = await recordReferralClick({
      code: 'ABC12345',
      alreadyCounted: true,
      visitorClerkId: 'user_late_signin',
    });
    expect(result).toEqual({
      counted: false,
      reason: 'already_counted',
      karmaAwarded: true,
    });
    expect(mocks.referralUpdate).not.toHaveBeenCalled();
    expect(mocks.awardKarma).toHaveBeenCalledTimes(1);
  });

  it('wraps refer_click dedupe + cap check + award in one serializable transaction (Codex review, #1134: dedupe/cap were separate non-atomic reads before, racy under concurrent clicks)', async () => {
    mocks.referralFindUnique.mockResolvedValue({
      id: 'ref_1',
      clicks: 0,
      referrerClerkId: 'user_ref',
      eventId: 'evt_1',
    });
    mocks.referralUpdate.mockResolvedValue({ id: 'ref_1', clicks: 1 });
    mocks.karmaLedgerFindFirst.mockResolvedValueOnce(null);
    mocks.karmaLedgerCount.mockResolvedValueOnce(0);
    mocks.awardKarma.mockResolvedValue({
      awarded: true,
      entryId: 'k_click',
      points: 5,
      activityKey: 'refer_click',
    });

    await recordReferralClick({
      code: 'ABC12345',
      alreadyCounted: false,
      visitorClerkId: 'user_visitor',
    });

    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.transaction).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({ isolationLevel: 'Serializable' })
    );
  });

  it('does not award karma when the transaction fails (best-effort, matches tryAwardKarma contract)', async () => {
    mocks.referralFindUnique.mockResolvedValue({
      id: 'ref_1',
      clicks: 0,
      referrerClerkId: 'user_ref',
      eventId: 'evt_1',
    });
    mocks.referralUpdate.mockResolvedValue({ id: 'ref_1', clicks: 1 });
    mocks.transaction.mockRejectedValueOnce(new Error('serialization failure'));

    const result = await recordReferralClick({
      code: 'ABC12345',
      alreadyCounted: false,
      visitorClerkId: 'user_visitor',
    });

    expect(result).toEqual({
      counted: true,
      referralId: 'ref_1',
      clicks: 1,
      karmaAwarded: false,
    });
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

it.each([1, 3])("refer_click retries %i conflicts without repeating the click write", async conflicts => {
  mocks.referralFindUnique.mockResolvedValue({ id: 'ref_1', clicks: 0, referrerClerkId: 'user_ref', eventId: 'evt_1' });
  mocks.referralUpdate.mockResolvedValue({ id: 'ref_1', clicks: 1 });
  mocks.karmaLedgerFindFirst.mockResolvedValue(null);
  mocks.karmaLedgerCount.mockResolvedValue(0);
  mocks.tryAwardKarma.mockResolvedValue(null);
  let attempts = 0;
  mocks.awardKarma.mockImplementation(async () => {
    if (++attempts <= conflicts) throw new Prisma.PrismaClientKnownRequestError('private detail', { code: 'P2034', clientVersion: 'test' });
    return { awarded: true };
  });
  const result = await recordReferralClick({ code: 'ABC12345', alreadyCounted: false, visitorClerkId: 'user_visitor' });
  expect(result).toEqual({ counted: true, referralId: 'ref_1', clicks: 1, karmaAwarded: conflicts === 1 });
  expect(mocks.transaction).toHaveBeenCalledTimes(conflicts === 1 ? 2 : 3);
  expect(mocks.referralUpdate).toHaveBeenCalledTimes(1);
});
