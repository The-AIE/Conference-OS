/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createLogger } from "@/lib/logger";
import 'server-only';

import { cookies } from 'next/headers';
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
    const cookieStore = await cookies();
    const fromParam = normalizeReferralCode(rawParam ?? null);
    const fromCookie = normalizeReferralCode(
      cookieStore.get(REFERRAL_COOKIE)?.value
    );
    const code = fromParam ?? fromCookie;
    if (!code) return;

    // Ensure attribution cookie is set for later conversion (pages without
    // middleware path coverage still get the code).
    cookieStore.set(REFERRAL_COOKIE, code, {
      httpOnly: true,
      maxAge: REFERRAL_COOKIE_MAX_AGE,
      path: '/',
      sameSite: 'lax',
    });

    const counted = cookieStore.get(REFERRAL_COUNTED_COOKIE)?.value;
    const alreadyCounted =
      normalizeReferralCode(counted) === code;

    // Durable visitor signal for refer_click karma (self-referral + ledger
    // dedupe). Cookie alone is not used for karma awards (#1134).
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
    const cookieStore = await cookies();
    return normalizeReferralCode(cookieStore.get(REFERRAL_COOKIE)?.value);
  } catch {
    return null;
  }
}
