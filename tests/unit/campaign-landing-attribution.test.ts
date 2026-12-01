/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ATTRIBUTION_FIRST_COOKIE,
  ATTRIBUTION_LAST_COOKIE,
  ATTRIBUTION_VISITOR_COOKIE,
  encodeUtmTouch,
  mergeClickIdsOntoAttribution,
  pageViewClickIdData,
  pageViewUtmData,
  registrationAttributionDataFromCookies,
} from "@/lib/marketing-attribution";

const mocks = vi.hoisted(() => ({
  cookieGet: vi.fn(),
  rawCookie: "__Host-cos_consent=granted",
  pageViewFindMany: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: mocks.cookieGet }),
  headers: async () => new Headers({ cookie: mocks.rawCookie }),
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    pageView: { findMany: mocks.pageViewFindMany },
  },
}));

const { registrationAttributionData } =
  await import("@/lib/marketing-attribution-server");

describe("campaign landing click-ID attribution round-trip (#979)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.rawCookie = "__Host-cos_consent=granted";
  });

  it("copies first/last-touch UTMs and click IDs onto the registration write payload", async () => {
    const visitorId = "visitor-campaign-1";
    mocks.cookieGet.mockImplementation((name: string) => {
      if (name === "__Host-cos_consent") return { value: "granted" };
      if (name === ATTRIBUTION_VISITOR_COOKIE) return { value: visitorId };
      if (name === ATTRIBUTION_FIRST_COOKIE) {
        return {
          value: encodeUtmTouch({
            source: "google",
            medium: "cpc",
            campaign: "ops-track",
          }),
        };
      }
      if (name === ATTRIBUTION_LAST_COOKIE) {
        return {
          value: encodeUtmTouch({
            source: "google",
            medium: "cpc",
            campaign: "ops-track",
            content: "hero",
          }),
        };
      }
      return undefined;
    });
    mocks.pageViewFindMany.mockResolvedValue([
      {
        createdAt: new Date("2026-08-01T12:00:00.000Z"),
        ...pageViewUtmData({
          source: "google",
          medium: "cpc",
          campaign: "ops-track",
        }),
        ...pageViewClickIdData({ gclid: "CjwFIRST", keyword: "ai+conference" }),
      },
      {
        createdAt: new Date("2026-08-02T12:00:00.000Z"),
        ...pageViewUtmData({
          source: "google",
          medium: "cpc",
          campaign: "ops-track",
        }),
        ...pageViewClickIdData({ gclid: "CjwLAST" }),
      },
    ]);

    const attribution = await registrationAttributionData(undefined, "evt_1");
    expect(mocks.pageViewFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { visitorId, eventId: "evt_1" },
      }),
    );
    expect(attribution).toMatchObject({
      attributionVisitorId: visitorId,
      firstTouchUtmSource: "google",
      firstTouchUtmMedium: "cpc",
      firstTouchUtmCampaign: "ops-track",
      lastTouchUtmSource: "google",
      lastTouchUtmMedium: "cpc",
      lastTouchUtmCampaign: "ops-track",
      firstTouchClickIds: { gclid: "CjwFIRST", keyword: "ai+conference" },
      lastTouchClickIds: { gclid: "CjwLAST" },
    });

    const registrationRow = {
      eventId: "evt_1",
      ...attribution,
    };
    expect(registrationRow.firstTouchUtmCampaign).toBe("ops-track");
    expect(registrationRow.lastTouchUtmCampaign).toBe("ops-track");
    expect(registrationRow.firstTouchClickIds).toEqual({
      gclid: "CjwFIRST",
      keyword: "ai+conference",
    });
    expect(registrationRow.lastTouchClickIds).toEqual({ gclid: "CjwLAST" });
  });

  it("bounds click IDs with the same sanitizer as UTM fields", () => {
    const fromCookies = registrationAttributionDataFromCookies(() => null);
    const merged = mergeClickIdsOntoAttribution(fromCookies, [
      {
        gclid: `  ${"x".repeat(200)}\u0000  `,
        fbclid: "  keep-me  ",
        keyword: 12 as unknown as string,
      },
    ]);
    expect(merged.firstTouchClickIds?.gclid).toHaveLength(120);
    expect(merged.firstTouchClickIds?.fbclid).toBe("keep-me");
    expect(merged.firstTouchClickIds?.keyword).toBeUndefined();
  });

  it("does not copy event A's click IDs onto a registration for event B", async () => {
    const visitorId = "visitor-shared-cookie";
    mocks.cookieGet.mockImplementation((name: string) => {
      if (name === "__Host-cos_consent") return { value: "granted" };
      if (name === ATTRIBUTION_VISITOR_COOKIE) return { value: visitorId };
      return undefined;
    });
    const eventAView = {
      createdAt: new Date("2026-08-01T12:00:00.000Z"),
      ...pageViewClickIdData({ gclid: "CjwFROM_EVENT_A" }),
    };
    mocks.pageViewFindMany.mockImplementation(
      async (args: { where?: { visitorId?: string; eventId?: string } }) => {
        // Simulate Prisma: an eventId filter excludes the other event's rows.
        // An unscoped visitorId query would leak event A's click ID.
        if (args.where?.eventId && args.where.eventId !== "event-a") return [];
        return [eventAView];
      },
    );

    const attribution = await registrationAttributionData(undefined, "event-b");

    expect(mocks.pageViewFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { visitorId, eventId: "event-b" },
      }),
    );
    expect(attribution.firstTouchClickIds).toBeUndefined();
    expect(attribution.lastTouchClickIds).toBeUndefined();
  });
});

describe("registration attribution consent (#529)", () => {
  it.each([undefined, "denied", "yes", "%67ranted", "granted%20", "granted; __Host-cos_consent=denied", "denied; __Host-cos_consent=granted", "granted; __Host-cos_consent", '"granted"'])(
    "does not join historic identifiers or submitted UTMs without consent (%s)",
    async (choice) => {
      vi.clearAllMocks();
      mocks.rawCookie = choice === undefined ? "" : `__Host-cos_consent=${choice}`;
      mocks.cookieGet.mockImplementation((name: string) => {
        if (name === "__Host-cos_consent")
          return choice ? { value: choice.includes("granted") || choice === "%67ranted" ? "granted" : choice } : undefined;
        if (name === ATTRIBUTION_VISITOR_COOKIE)
          return { value: "old-visitor" };
        return { value: encodeUtmTouch({ source: "historic" }) };
      });
      mocks.pageViewFindMany.mockResolvedValue([{ gclid: "old-click" }]);
      const attribution = await registrationAttributionData(
        { source: "submitted" },
        "evt_1",
      );
      expect(attribution).toEqual({});
      expect(mocks.pageViewFindMany).not.toHaveBeenCalled();
    },
  );
});

it("does not attach legacy history while consent reset is pending (#529)", async () => {
  mocks.rawCookie = "__Host-cos_consent=granted; __Host-cos_consent_reset=1";
  mocks.cookieGet.mockImplementation((name: string) => ({ value: name === "__Host-cos_consent_reset" ? "1" : "legacy" }));
  mocks.pageViewFindMany.mockClear();
  expect(await registrationAttributionData(undefined, "evt_1")).toEqual({});
  expect(mocks.pageViewFindMany).not.toHaveBeenCalled();
});
