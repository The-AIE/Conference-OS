/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { captureMarketingAttribution } from "@/lib/middleware/attribution";
import {
  ATTRIBUTION_VISITOR_COOKIE,
  ATTRIBUTION_FIRST_COOKIE,
  ATTRIBUTION_LAST_COOKIE,
} from "@/lib/marketing-attribution";

describe("middleware attribution consent (#529)", () => {
  it.each([undefined, "denied", "invalid", "%67ranted", "granted%20", "granted; __Host-cos_consent=denied", "denied; __Host-cos_consent=granted", "granted; __Host-cos_consent", '"granted"'])(
    "does not mint attribution cookies without consent (%s)",
    (choice) => {
      const request = new NextRequest(
        "https://conference.example/events/demo?utm_source=search&ref=partner",
        {
          headers: choice ? { cookie: `__Host-cos_consent=${choice}` } : {},
        },
      );
      const response = captureMarketingAttribution(
        request,
        NextResponse.next(),
      );
      for (const name of [
        ATTRIBUTION_VISITOR_COOKIE,
        ATTRIBUTION_FIRST_COOKIE,
        ATTRIBUTION_LAST_COOKIE,
        "cos_ref",
        "cos_ref_counted",
      ]) {
        expect(response.cookies.get(name)).toBeUndefined();
      }
    },
  );
  it.each(["", "__Host-cos_consent=unknown; "])("preserves dormant attribution while undecided (%s)", (prefix) => {
    const response = captureMarketingAttribution(new NextRequest("https://conference.example/?utm_source=new", {
      headers: { cookie: `${prefix}cos_vid=old; cos_utm_first=old; cos_utm_last=old` },
    }), NextResponse.next());
    expect(response.headers.get("set-cookie")).toBeNull();
  });
  it("expires old attribution cookies on the first navigation after withdrawal", () => {
    const response = captureMarketingAttribution(
      new NextRequest("https://conference.example/events/demo", {
        headers: {
          cookie:
            "__Host-cos_consent=denied; cos_vid=old-visitor; cos_utm_first=old; cos_utm_last=old; cos_ref=old; cos_ref_counted=old",
        },
      }),
      NextResponse.next(),
    );
    for (const name of [ATTRIBUTION_VISITOR_COOKIE, ATTRIBUTION_FIRST_COOKIE, ATTRIBUTION_LAST_COOKIE, "cos_ref", "cos_ref_counted"]) {
      expect(response.cookies.get(name)?.value).toBe("");
      expect(response.cookies.get(name)?.expires).toEqual(new Date(0));
    }
  });
  it("leaves consented landing writes to the tracking POST", () => {
    const response = captureMarketingAttribution(
      new NextRequest(
        "https://conference.example/events/demo?utm_source=search",
        {
          headers: { cookie: "__Host-cos_consent=granted" },
        },
      ),
      NextResponse.next(),
    );
    // The browser POST owns attribution writes, including an already-consented landing.
    expect(response.headers.get("set-cookie")).toBeNull();
  });
});
