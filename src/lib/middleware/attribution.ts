/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { NextRequest, NextResponse } from "next/server";
import {
  MARKETING_CONSENT_KEY,
  parseMarketingConsent,
} from "@/lib/marketing-consent";
import {
  ATTRIBUTION_COOKIE_MAX_AGE,
  ATTRIBUTION_FIRST_COOKIE,
  ATTRIBUTION_LAST_COOKIE,
  ATTRIBUTION_VISITOR_COOKIE,
  decodeUtmTouch,
  encodeUtmTouch,
  hasUtmTouch,
  utmTouchFromSearchParams,
} from "@/lib/marketing-attribution";
import {
  normalizeReferralCode,
  REFERRAL_COOKIE,
  REFERRAL_COOKIE_MAX_AGE,
} from "@/lib/referral-core";

function captureMarketingAttribution(req: NextRequest, response: NextResponse) {
  const consentGranted =
    parseMarketingConsent(req.cookies.get(MARKETING_CONSENT_KEY)?.value) ===
    "granted";
  // Clear historic identifiers even on a bare navigation after withdrawal.
  if (!consentGranted) {
    for (const name of [
      ATTRIBUTION_VISITOR_COOKIE,
      ATTRIBUTION_FIRST_COOKIE,
      ATTRIBUTION_LAST_COOKIE,
    ]) {
      if (req.cookies.has(name)) response.cookies.delete(name);
    }
  }
  const currentTouch = utmTouchFromSearchParams(req.nextUrl.searchParams);
  const refCode = normalizeReferralCode(req.nextUrl.searchParams.get("ref"));
  // Write attribution cookies only when UTM or referral data is present. Minting cos_vid on bare
  // event visits would force private/no-store responses and prevent public HTML cache hits.
  if (!hasUtmTouch(currentTouch) && !refCode) return response;

  const cookieOptions = {
    httpOnly: true,
    maxAge: ATTRIBUTION_COOKIE_MAX_AGE,
    path: "/",
    sameSite: "lax" as const,
    secure: req.nextUrl.protocol === "https:",
  };
  if (consentGranted) {
    const visitorId = req.cookies.get(ATTRIBUTION_VISITOR_COOKIE)?.value;
    if (!visitorId) {
      response.cookies.set(ATTRIBUTION_VISITOR_COOKIE, crypto.randomUUID(), {
        ...cookieOptions,
        maxAge: 365 * 24 * 60 * 60,
      });
    }

    if (hasUtmTouch(currentTouch)) {
      const firstTouch =
        decodeUtmTouch(req.cookies.get(ATTRIBUTION_FIRST_COOKIE)?.value) ??
        currentTouch;
      response.cookies.set(
        ATTRIBUTION_FIRST_COOKIE,
        encodeUtmTouch(firstTouch),
        cookieOptions,
      );
      response.cookies.set(
        ATTRIBUTION_LAST_COOKIE,
        encodeUtmTouch(currentTouch),
        cookieOptions,
      );
    }
  }

  // Persist inbound referral codes for conversion attribution. Count clicks in page/server helpers
  // because middleware does not access the database.
  if (refCode) {
    response.cookies.set(REFERRAL_COOKIE, refCode, {
      ...cookieOptions,
      maxAge: REFERRAL_COOKIE_MAX_AGE,
    });
  }

  return response;
}

export { captureMarketingAttribution };
