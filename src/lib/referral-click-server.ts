/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import 'server-only';

import { cookies, headers } from 'next/headers';
import { hasMarketingConsent, MARKETING_CONSENT_RESET_KEY } from '@/lib/marketing-consent-contract';
import { getCurrentSubject } from '@/lib/auth';
import {
  normalizeReferralCode,
  recordReferralClick,
  REFERRAL_COOKIE,
  REFERRAL_COOKIE_MAX_AGE,
  REFERRAL_COUNTED_COOKIE,
} from '@/lib/referral';

const log = createLogger("lib-referral-click-server");

/**
 * Server-side landing capture: if `?ref=` (or the cos_ref cookie) is present,
 * increment Referral.clicks once per browser (counted cookie dedupe) and
 * best-effort award `refer_click` karma when the visitor is signed in.
 * Safe to call from any public page — never throws.
 */
export async function captureReferralClickFromRequest(input?: {
  /** Explicit ref from searchParams (preferred over cookie alone). */
  refParam?: string | string[] | null;
}): Promise<void> {
  try {
    const rawParam = Array.isArray(input?.refParam)
      ? input?.refParam[0]
      : input?.refParam;
    if (!hasMarketingConsent((await headers()).get("cookie"))) return;
    const cookieStore = await cookies();
    if (cookieStore.get(MARKETING_CONSENT_RESET_KEY)) return;
    const fromParam = normalizeReferralCode(rawParam ?? null);
    const fromCookie = normalizeReferralCode(
      cookieStore.get(REFERRAL_COOKIE)?.value
    );
    const code = fromParam ?? fromCookie;
    if (!code) return;

    // Preserve the consented referral for later conversion when cookies are writable.
    cookieStore.set(REFERRAL_COOKIE, code, {
      httpOnly: true,
      maxAge: REFERRAL_COOKIE_MAX_AGE,
      path: '/',
      sameSite: 'lax',
    });

    const counted = cookieStore.get(REFERRAL_COUNTED_COOKIE)?.value;
    const alreadyCounted =
      normalizeReferralCode(counted) === code;

    // Persist referral-click karma as a durable visitor signal with self-referral checks and ledger
    // deduplication; a cookie alone cannot award karma.
    let visitorClerkId: string | null = null;
    try {
      visitorClerkId = await getCurrentSubject();
    } catch {
      visitorClerkId = null;
    }

    const result = await recordReferralClick({
      code,
      alreadyCounted,
      visitorClerkId,
    });

    if (result.counted) {
      cookieStore.set(REFERRAL_COUNTED_COOKIE, code, {
        httpOnly: true,
        maxAge: 24 * 60 * 60, // light daily dedupe
        path: '/',
        sameSite: 'lax',
      });
    }
  } catch (err) {
    log.error('[referral] click capture failed:', err);
  }
}

/** Read the inbound referral code cookie (for conversion attribution). */
export async function readReferralCookieCode(): Promise<string | null> {
  try {
    if (!hasMarketingConsent((await headers()).get("cookie"))) return null;
    const cookieStore = await cookies();
    if (cookieStore.get(MARKETING_CONSENT_RESET_KEY)) return null;
    return normalizeReferralCode(cookieStore.get(REFERRAL_COOKIE)?.value);
  } catch {
    return null;
  }
}
