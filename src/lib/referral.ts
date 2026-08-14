/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Referral links (#246) + social-share karma (#247) + click karma (#1134).
 *
 * - Lazy-create a `Referral` row per signed-in user / event / channel.
 * - Share intents award `share_content` karma (idempotent per channel+UTC day).
 * - Landing `?ref=CODE` increments clicks (light browser dedupe) and awards
 *   `refer_click` to the referrer for unique signed-in visitors (ledger-deduped
 *   per code+visitor, capped at 10 per referrer per event, self-referral blocked).
 * - Registration conversion increments conversions + awards `refer_signup`
 *   once per registration (self-referral blocked).
 */

import { createLogger } from "@/lib/logger";
import 'server-only';

import { randomBytes } from 'node:crypto';

import { prisma } from '@/lib/db';
import { tryAwardKarma } from '@/lib/karma';
import { withSerializableRetry } from '@/lib/prisma-retry';
import {
  buildPlatformShareIntentUrl,
  buildTrackedShareUrl,
  isReferralChannel,
  normalizeReferralCode,
  REFERRAL_CODE_ALPHABET,
  resolveReferralCodeFromAttribution,
  utcDayKey,
  type ReferralChannel,
} from '@/lib/referral-core';

const log = createLogger("lib-referral");

export {
  REFERRAL_CHANNELS,
  REFERRAL_COOKIE,
  REFERRAL_COUNTED_COOKIE,
  REFERRAL_COOKIE_MAX_AGE,
  buildPlatformShareIntentUrl,
  buildTrackedShareUrl,
  isReferralChannel,
  normalizeReferralCode,
  resolveReferralCodeFromAttribution,
  utcDayKey,
  type ReferralChannel,
} from '@/lib/referral-core';

/**
 * Generate a short unique referral code (collision handled by caller).
 * Uses node:crypto randomBytes only — no Math.random fallback (#510).
 */
export function generateReferralCode(length = 8): string {
  const len = Math.min(Math.max(length, 6), 16);
  const bytes = randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) {
    out += REFERRAL_CODE_ALPHABET[bytes[i]! % REFERRAL_CODE_ALPHABET.length]!;
  }
  return out;
}

export type EnsureReferralInput = {
  referrerClerkId: string;
  eventId?: string | null;
  channel: ReferralChannel;
};

export type ReferralRow = {
  id: string;
  code: string;
  eventId: string | null;
  referrerClerkId: string;
  channel: string | null;
  clicks: number;
  conversions: number;
};

/**
 * Find an existing Referral for this user/event/channel or create one with a
 * short unique code. Concurrent creates retry on unique code collisions.
 */
export async function ensureReferral(
  input: EnsureReferralInput
): Promise<ReferralRow> {
  const referrerClerkId = input.referrerClerkId?.trim();
  if (!referrerClerkId) {
    throw new Error('referrerClerkId is required');
  }
  if (!isReferralChannel(input.channel)) {
    throw new Error(`Invalid referral channel: ${input.channel}`);
  }

  const eventId = input.eventId?.trim() || null;

  const existing = await prisma.referral.findFirst({
    where: {
      referrerClerkId,
      channel: input.channel,
      eventId,
    },
    select: {
      id: true,
      code: true,
      eventId: true,
      referrerClerkId: true,
      channel: true,
      clicks: true,
      conversions: true,
    },
  });
  if (existing) return existing;

  for (let attempt = 0; attempt < 6; attempt++) {
    const code = generateReferralCode(8);
    try {
      const created = await prisma.referral.create({
        data: {
          referrerClerkId,
          eventId,
          channel: input.channel,
          code,
        },
        select: {
          id: true,
          code: true,
          eventId: true,
          referrerClerkId: true,
          channel: true,
          clicks: true,
          conversions: true,
        },
      });
      return created;
    } catch (err) {
      // Unique code race — retry with a new code.
      const message = err instanceof Error ? err.message : String(err);
      if (!message.includes('Unique') && !message.includes('unique')) {
        throw err;
      }
    }
  }
  throw new Error('Failed to allocate a unique referral code');
}

export type RecordShareIntentResult =
  | {
      ok: true;
      code: string;
      referralId: string;
      trackedUrl: string;
      platformUrl: string | null;
      karmaAwarded: boolean;
      anonymous: false;
    }
  | {
      ok: true;
      code: null;
      trackedUrl: string;
      platformUrl: string | null;
      karmaAwarded: false;
      anonymous: true;
    }
  | { ok: false; error: string };

/**
 * Share intent: ensure a Referral for the signed-in user, build a tracked URL,
 * award share_content karma once per channel per UTC day (per event).
 * Anonymous callers get an untracked URL and no karma.
 */
export async function recordShareIntent(input: {
  clerkUserId: string | null | undefined;
  eventId?: string | null;
  channel: ReferralChannel;
  /** Absolute or path URL of the page being shared. */
  pageUrl: string;
  title: string;
}): Promise<RecordShareIntentResult> {
  if (!isReferralChannel(input.channel)) {
    return { ok: false, error: 'Invalid channel' };
  }

  const pageUrl = input.pageUrl?.trim();
  if (!pageUrl) {
    return { ok: false, error: 'Missing page URL' };
  }

  const title = input.title?.trim() || 'Check this out';
  const clerkUserId = input.clerkUserId?.trim() || null;

  // Anonymous: still return a usable share URL, but no ref and no karma.
  if (!clerkUserId) {
    const platformUrl =
      input.channel === 'link'
        ? null
        : buildPlatformShareIntentUrl(input.channel, pageUrl, title);
    return {
      ok: true,
      code: null,
      trackedUrl: pageUrl,
      platformUrl,
      karmaAwarded: false,
      anonymous: true,
    };
  }

  const referral = await ensureReferral({
    referrerClerkId: clerkUserId,
    eventId: input.eventId,
    channel: input.channel,
  });

  const trackedUrl = buildTrackedShareUrl(
    pageUrl,
    referral.code,
    input.channel
  );
  const platformUrl =
    input.channel === 'link'
      ? null
      : buildPlatformShareIntentUrl(input.channel, trackedUrl, title);

  const karmaAwarded = await awardShareContentKarmaIfNeeded({
    clerkUserId,
    channel: input.channel,
    eventId: input.eventId ?? referral.eventId,
    referralId: referral.id,
  });

  return {
    ok: true,
    code: referral.code,
    referralId: referral.id,
    trackedUrl,
    platformUrl,
    karmaAwarded,
    anonymous: false,
  };
}

async function awardShareContentKarmaIfNeeded(input: {
  clerkUserId: string;
  channel: ReferralChannel;
  eventId?: string | null;
  referralId: string;
}): Promise<boolean> {
  const day = utcDayKey();
  const since = new Date(`${day}T00:00:00.000Z`);

  const recent = await prisma.karmaLedgerEntry.findMany({
    where: {
      clerkUserId: input.clerkUserId,
      activityKey: 'share_content',
      createdAt: { gte: since },
      ...(input.eventId ? { eventId: input.eventId } : {}),
    },
    select: { metadata: true },
    take: 50,
  });

  const already = recent.some((row) => {
    const meta = row.metadata as { channel?: string; day?: string } | null;
    return meta?.channel === input.channel && meta?.day === day;
  });
  if (already) return false;

  const result = await tryAwardKarma(input.clerkUserId, 'share_content', {
    eventId: input.eventId ?? null,
    metadata: {
      channel: input.channel,
      day,
      referralId: input.referralId,
    },
  });
  return result?.awarded === true;
}

/** Max `refer_click` awards per referrer per event (#1134). */
export const REFER_CLICK_CAP_PER_EVENT = 10;

export type RecordClickResult =
  | {
      counted: true;
      referralId: string;
      clicks: number;
      karmaAwarded: boolean;
    }
  | {
      counted: false;
      reason: 'invalid_code' | 'not_found' | 'already_counted';
      karmaAwarded: boolean;
    };

/**
 * Increment Referral.clicks once per browser (caller passes whether the
 * counted cookie already matches this code). Separately best-effort awards
 * `refer_click` karma to the referrer when the visitor has a durable identity
 * (signed-in clerkUserId) — cookie alone is not enough for karma dedupe.
 */
export async function recordReferralClick(input: {
  code: string | null | undefined;
  /** True when REFERRAL_COUNTED_COOKIE already equals this code. */
  alreadyCounted: boolean;
  /**
   * Signed-in visitor clerk id when known. Required for `refer_click` karma
   * (self-referral block + durable per-visitor dedupe via ledger metadata).
   */
  visitorClerkId?: string | null;
}): Promise<RecordClickResult> {
  const code = normalizeReferralCode(input.code);
  if (!code) {
    return { counted: false, reason: 'invalid_code', karmaAwarded: false };
  }

  const referral = await prisma.referral.findUnique({
    where: { code },
    select: {
      id: true,
      clicks: true,
      referrerClerkId: true,
      eventId: true,
    },
  });
  if (!referral) {
    return { counted: false, reason: 'not_found', karmaAwarded: false };
  }

  let clicks = referral.clicks;
  let counted = false;
  if (!input.alreadyCounted) {
    const updated = await prisma.referral.update({
      where: { id: referral.id },
      data: { clicks: { increment: 1 } },
      select: { id: true, clicks: true },
    });
    clicks = updated.clicks;
    counted = true;
  }

  const karmaAwarded = await awardReferClickKarmaIfNeeded({
    referrerClerkId: referral.referrerClerkId,
    visitorClerkId: input.visitorClerkId,
    eventId: referral.eventId,
    referralId: referral.id,
    code,
  });

  if (counted) {
    return {
      counted: true,
      referralId: referral.id,
      clicks,
      karmaAwarded,
    };
  }
  return {
    counted: false,
    reason: 'already_counted',
    karmaAwarded,
  };
}

/**
 * Award `refer_click` to the referrer for a unique signed-in visitor.
 * Durable dedupe = ledger lookup on (code, visitorClerkId) metadata — not
 * the browser cookie. Cap = {@link REFER_CLICK_CAP_PER_EVENT} per event.
 */
async function awardReferClickKarmaIfNeeded(input: {
  referrerClerkId: string;
  visitorClerkId?: string | null;
  eventId?: string | null;
  referralId: string;
  code: string;
}): Promise<boolean> {
  const visitor = input.visitorClerkId?.trim() || null;
  // No durable visitor identity → skip karma (click counter still works).
  if (!visitor) return false;
  if (visitor === input.referrerClerkId) return false;

  const eventId = input.eventId ?? null;

  // Dedup lookup, cap count, and the award insert must observe a single
  // consistent snapshot — otherwise two concurrent clicks from the same
  // visitor (or two clicks landing on the cap boundary) can each read
  // "not yet awarded" / "under cap" and both insert, over-awarding karma
  // (Codex review, #1134: confirmed raceable under concurrent requests).
  try {
    return await withSerializableRetry(async (tx) => {
      const prior = await tx.karmaLedgerEntry.findFirst({
        where: {
          clerkUserId: input.referrerClerkId,
          activityKey: 'refer_click',
          AND: [
            { metadata: { path: ['code'], equals: input.code } },
            { metadata: { path: ['visitorClerkId'], equals: visitor } },
          ],
        },
        select: { id: true },
      });
      if (prior) return false;

      const awardedForEvent = await tx.karmaLedgerEntry.count({
        where: {
          clerkUserId: input.referrerClerkId,
          activityKey: 'refer_click',
          eventId,
        },
      });
      if (awardedForEvent >= REFER_CLICK_CAP_PER_EVENT) return false;

      const result = await tryAwardKarma(
        input.referrerClerkId,
        'refer_click',
        {
          eventId,
          metadata: {
            visitorClerkId: visitor,
            referralId: input.referralId,
            code: input.code,
          },
        },
        tx
      );
      return result?.awarded === true;
    });
  } catch (err) {
    // Best-effort, matching tryAwardKarma's own contract: a karma failure
    // must never block the referral click itself from being counted.
    log.error(`[karma] refer_click award failed for ${input.referrerClerkId}:`, err);
    return false;
  }
}

export type ConversionResult =
  | {
      ok: true;
      referralId: string;
      conversions: number;
      karmaAwarded: boolean;
    }
  | {
      ok: false;
      reason:
        | 'invalid_code'
        | 'not_found'
        | 'self_referral'
        | 'already_converted'
        | 'missing_registration';
    };

/**
 * Attribute a registration conversion to a referral code: increment
 * conversions and award refer_signup karma once per registration.
 * Self-referral (referrer === converting user) is blocked.
 */
export async function attributeReferralConversion(input: {
  code: string | null | undefined;
  registrationId: string;
  eventId: string;
  convertingClerkUserId?: string | null;
}): Promise<ConversionResult> {
  const registrationId = input.registrationId?.trim();
  if (!registrationId) {
    return { ok: false, reason: 'missing_registration' };
  }

  const code = normalizeReferralCode(input.code);
  if (!code) {
    return { ok: false, reason: 'invalid_code' };
  }

  const referral = await prisma.referral.findUnique({
    where: { code },
    select: {
      id: true,
      referrerClerkId: true,
      eventId: true,
      conversions: true,
    },
  });
  if (!referral) {
    return { ok: false, reason: 'not_found' };
  }

  const converting = input.convertingClerkUserId?.trim() || null;
  if (converting && converting === referral.referrerClerkId) {
    return { ok: false, reason: 'self_referral' };
  }

  // Idempotent: already awarded for this registration?
  const prior = await prisma.karmaLedgerEntry.findFirst({
    where: {
      clerkUserId: referral.referrerClerkId,
      activityKey: 'refer_signup',
      metadata: {
        path: ['registrationId'],
        equals: registrationId,
      },
    },
    select: { id: true },
  });
  if (prior) {
    return { ok: false, reason: 'already_converted' };
  }

  // Also treat conversion counter idempotency via ledger; only increment when
  // we are about to award (or when award is skipped for missing activity).
  const updated = await prisma.referral.update({
    where: { id: referral.id },
    data: { conversions: { increment: 1 } },
    select: { id: true, conversions: true },
  });

  const award = await tryAwardKarma(
    referral.referrerClerkId,
    'refer_signup',
    {
      eventId: input.eventId || referral.eventId,
      metadata: {
        referralId: referral.id,
        registrationId,
        code,
      },
    }
  );

  return {
    ok: true,
    referralId: updated.id,
    conversions: updated.conversions,
    karmaAwarded: award?.awarded === true,
  };
}

/**
 * Best-effort conversion hook for registration completion. Never throws.
 * Resolves the code from cookie + registration UTM content fields.
 */
export async function tryAttributeReferralOnRegistration(input: {
  registrationId: string;
  eventId: string;
  convertingClerkUserId?: string | null;
  cookieCode?: string | null;
  lastTouchUtmContent?: string | null;
  firstTouchUtmContent?: string | null;
}): Promise<ConversionResult | null> {
  try {
    const code = resolveReferralCodeFromAttribution({
      cookieCode: input.cookieCode,
      utmContent:
        input.lastTouchUtmContent ?? input.firstTouchUtmContent ?? null,
    });
    if (!code) return null;

    return await attributeReferralConversion({
      code,
      registrationId: input.registrationId,
      eventId: input.eventId,
      convertingClerkUserId: input.convertingClerkUserId,
    });
  } catch (err) {
    log.error('[referral] conversion attribution failed:', err);
    return null;
  }
}

export type ReferralStats = {
  totalClicks: number;
  totalConversions: number;
  referSignupKarma: number;
  shareContentKarma: number;
  links: Array<{
    id: string;
    code: string;
    channel: string | null;
    eventId: string | null;
    clicks: number;
    conversions: number;
    createdAt: Date;
  }>;
};

/** Aggregate referral stats for the profile/dashboard. */
export async function getReferralStats(
  clerkUserId: string
): Promise<ReferralStats> {
  const uid = clerkUserId?.trim();
  if (!uid) {
    return {
      totalClicks: 0,
      totalConversions: 0,
      referSignupKarma: 0,
      shareContentKarma: 0,
      links: [],
    };
  }

  const [referrals, referKarma, shareKarma] = await Promise.all([
    prisma.referral.findMany({
      where: { referrerClerkId: uid },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        code: true,
        channel: true,
        eventId: true,
        clicks: true,
        conversions: true,
        createdAt: true,
      },
    }),
    prisma.karmaLedgerEntry.aggregate({
      where: { clerkUserId: uid, activityKey: 'refer_signup' },
      _sum: { points: true },
    }),
    prisma.karmaLedgerEntry.aggregate({
      where: { clerkUserId: uid, activityKey: 'share_content' },
      _sum: { points: true },
    }),
  ]);

  return {
    totalClicks: referrals.reduce((sum, r) => sum + r.clicks, 0),
    totalConversions: referrals.reduce((sum, r) => sum + r.conversions, 0),
    referSignupKarma: referKarma._sum.points ?? 0,
    shareContentKarma: shareKarma._sum.points ?? 0,
    links: referrals,
  };
}
