/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { parseMarketingConsent } from "@/lib/marketing-consent-contract";
import type { NextRequest, NextResponse } from "next/server";
import { expireTrackingCookies } from "@/lib/marketing-attribution";

function captureMarketingAttribution(req: NextRequest, response: NextResponse) {
  if (parseMarketingConsent(req.headers.get("cookie")) === "denied") {
    expireTrackingCookies(req, response);
  }
  // /api/track owns attribution writes, including acceptance on the landing page.
  return response;
}

export { captureMarketingAttribution };
