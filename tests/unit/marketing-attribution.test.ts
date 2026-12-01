/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { hasMarketingConsent, parseMarketingConsent } from "@/lib/marketing-consent-contract";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { NextResponse } from "next/server";
import {
  TRACKING_COOKIE_NAMES,
  ATTRIBUTION_FIRST_COOKIE,
  ATTRIBUTION_COOKIE_MAX_LENGTH,
  ATTRIBUTION_LAST_COOKIE,
  ATTRIBUTION_VISITOR_COOKIE,
  UTM_VALUE_MAX_LENGTH,
  decodeUtmTouch,
  encodeUtmTouch,
  normalizeUtmTouch,
  registrationAttributionDataFromCookies,
  utmTouchFromSearchParams,
} from "@/lib/marketing-attribution";
import {
  attributionRegistrationRange,
  eventDateBoundary,
} from "@/lib/marketing-attribution-report";

describe("marketing attribution capture", () => {
  it("reads only bounded UTM fields from a landing URL", () => {
    const params = new URLSearchParams({
      utm_source: "  newsletter\u0000 ",
      utm_medium: "email",
      utm_campaign: "x".repeat(UTM_VALUE_MAX_LENGTH + 20),
      email: "private@example.com",
    });

    expect(utmTouchFromSearchParams(params)).toEqual({
      source: "newsletter",
      medium: "email",
      campaign: "x".repeat(UTM_VALUE_MAX_LENGTH),
    });
    expect(normalizeUtmTouch({ source: 42, term: "  builders  " })).toEqual({
      term: "builders",
    });
  });

  it("round-trips safe first-party cookie values and rejects malformed data", () => {
    const encoded = encodeUtmTouch({
      source: "The AIE newsletter",
      medium: "email",
      campaign: "2027 launch",
    });
    expect(decodeUtmTouch(encoded)).toEqual({
      source: "The AIE newsletter",
      medium: "email",
      campaign: "2027 launch",
    });
    expect(decodeUtmTouch("%not-json")).toBeNull();
    expect(decodeUtmTouch(encodeURIComponent(JSON.stringify([])))).toBeNull();
  });

  it("keeps international UTM cookies below the encoded browser limit", () => {
    const encoded = encodeUtmTouch({
      source: "源".repeat(UTM_VALUE_MAX_LENGTH),
      medium: "媒".repeat(UTM_VALUE_MAX_LENGTH),
      campaign: "会".repeat(UTM_VALUE_MAX_LENGTH),
      content: "内".repeat(UTM_VALUE_MAX_LENGTH),
      term: "語".repeat(UTM_VALUE_MAX_LENGTH),
    });

    expect(encoded.length).toBeLessThanOrEqual(ATTRIBUTION_COOKIE_MAX_LENGTH);
    expect(decodeUtmTouch(encoded)).toMatchObject({
      source: expect.stringMatching(/^源+$/),
      campaign: expect.stringMatching(/^会+$/),
    });

    const response = new NextResponse(null, { status: 204 });
    response.cookies.set(ATTRIBUTION_LAST_COOKIE, encoded, {
      httpOnly: true,
      maxAge: 90 * 24 * 60 * 60,
      path: "/",
      sameSite: "lax",
      secure: true,
    });
    const serialized = response.headers.get("set-cookie") ?? "";
    expect(new TextEncoder().encode(serialized).length).toBeLessThan(4_096);
  });

  it("keeps first touch immutable while refreshing last touch", () => {
    const cookies = new Map([
      [
        ATTRIBUTION_FIRST_COOKIE,
        encodeUtmTouch({ source: "newsletter", medium: "email" }),
      ],
      [
        ATTRIBUTION_LAST_COOKIE,
        encodeUtmTouch({ source: "organic", medium: "search" }),
      ],
      [ATTRIBUTION_VISITOR_COOKIE, "visitor-123"],
    ]);

    expect(
      registrationAttributionDataFromCookies(
        (name) => cookies.get(name),
        { source: "linkedin", medium: "social", campaign: "retarget" },
      ),
    ).toMatchObject({
      attributionVisitorId: "visitor-123",
      firstTouchUtmSource: "newsletter",
      firstTouchUtmMedium: "email",
      lastTouchUtmSource: "linkedin",
      lastTouchUtmMedium: "social",
      lastTouchUtmCampaign: "retarget",
    });
  });
});

describe("attribution report date boundaries", () => {
  it("uses event-local inclusive calendar dates across DST", () => {
    expect(
      eventDateBoundary("2026-03-08", "America/New_York").toISOString(),
    ).toBe("2026-03-08T05:00:00.000Z");
    expect(
      attributionRegistrationRange(
        { from: "2026-03-08", to: "2026-03-08" },
        "America/New_York",
      ),
    ).toEqual({
      from: new Date("2026-03-08T05:00:00.000Z"),
      through: new Date("2026-03-09T04:00:00.000Z"),
    });
  });

  it("uses the first valid instant when DST skips local midnight", () => {
    expect(
      eventDateBoundary("2026-09-06", "America/Santiago").toISOString(),
    ).toBe("2026-09-06T04:00:00.000Z");
    expect(
      attributionRegistrationRange(
        { from: "2026-09-06", to: "2026-09-06" },
        "America/Santiago",
      ),
    ).toEqual({
      from: new Date("2026-09-06T04:00:00.000Z"),
      through: new Date("2026-09-07T03:00:00.000Z"),
    });
  });

  it("includes the repeated hour when DST falls back", () => {
    expect(
      attributionRegistrationRange(
        { from: "2026-11-01", to: "2026-11-01" },
        "America/New_York",
      ),
    ).toEqual({
      from: new Date("2026-11-01T04:00:00.000Z"),
      through: new Date("2026-11-02T05:00:00.000Z"),
    });
  });
});


it.each([undefined, null, "", "denied", "yes", "GRANTED", "granted"])(
  "requires the exact marketing consent cookie value %s (#529)", (value) => {
    expect(hasMarketingConsent(value == null ? value : `__Host-cos_consent=${value}`)).toBe(value === "granted");
  },
);

it("lists every first-party attribution cookie for withdrawal (#529)", () => {
  expect(TRACKING_COOKIE_NAMES).toEqual(["cos_vid", "cos_utm_first", "cos_utm_last", "cos_ref", "cos_ref_counted"]);
});

it.each([
  ["other=granted", false],
  ["other=x; __Host-cos_consent=granted; extra=y", true],
  ["__Host-cos_consent=granted ", false],
  ["__Host-cos_consent =granted", false],
  ["__Host-cos_consent=granted; __Host-cos_consent =denied", false],
  ["__Host-cos_consent=granted; __Host-cos_consent=", false],
] as const)("reads the exact raw consent cookie in %s (#529)", (header, expected) => {
  expect(hasMarketingConsent(header)).toBe(expected);
});

it("preserves exact declaration and mutation-subject entries (#529)", () => {
  expect(execFileSync(process.execPath, ["--test", "scripts/check-middleware-split.test.mjs"], { encoding: "utf8" })).toContain("# fail 0");
});

it.each([
  ["__Host-cos_consent=granted", "granted"],
  ["__Host-cos_consent=denied", "denied"],
  ["__Host-cos_consent=unknown", null],
  ["__Host-cos_consent=granted; __Host-cos_consent=denied", "denied"],
  ["__Host-cos_consent=denied; __Host-cos_consent=granted", "denied"],
  ["__Host-cos_consent=unknown; __Host-cos_consent=denied", "denied"],
  ["__Host-cos_consent=granted; __Host-cos_consent=granted", "granted"],
] as const)("preserves the banner choice for raw cookie %s (#529)", (header, expected) => {
  expect(parseMarketingConsent(header)).toBe(expected);
});

it("never accepts the legacy generic consent cookie (#529)", () => {
  expect(hasMarketingConsent("marketing-consent=granted")).toBe(false);
});
