/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { NextRequest, NextResponse } from "next/server";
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
  const currentTouch = utmTouchFromSearchParams(req.nextUrl.searchParams);
  const refCode = normalizeReferralCode(req.nextUrl.searchParams.get("ref"));
  // Only write attribution cookies when there is something to attribute
  // (UTM and/or referral). Bare event-page visits used to mint cos_vid on
  // every hit, which forced Cache-Control: private/no-store and CDN MISS
  // on every public event HTML request (#399).
  if (!hasUtmTouch(currentTouch) && !refCode) return response;

  const cookieOptions = {
    httpOnly: true,
    maxAge: ATTRIBUTION_COOKIE_MAX_AGE,
    path: "/",
    sameSite: "lax" as const,
    secure: req.nextUrl.protocol === "https:",
  };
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

  // #246: persist inbound referral code for conversion attribution.
  // Click counting happens in page/server helpers (not middleware — no DB).
  if (refCode) {
    response.cookies.set(REFERRAL_COOKIE, refCode, {
      ...cookieOptions,
      maxAge: REFERRAL_COOKIE_MAX_AGE,
    });
  }

  return response;
}

export {
  captureMarketingAttribution,
};
