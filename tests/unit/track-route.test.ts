/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  ATTRIBUTION_FIRST_COOKIE,
  ATTRIBUTION_LAST_COOKIE,
  ATTRIBUTION_VISITOR_COOKIE,
  encodeUtmTouch,
} from "@/lib/marketing-attribution";

const mocks = vi.hoisted(() => ({
  eventFindUnique: vi.fn(),
  pageViewCreate: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    pageView: { create: mocks.pageViewCreate },
  },
}));

import { POST } from "@/app/api/track/route";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.pageViewCreate.mockResolvedValue({ id: "view-1" });
});

function request(body: Record<string, unknown>, cookies: string[]) {
  return new NextRequest("https://conference.example/api/track", {
    method: "POST",
    body: JSON.stringify(body),
    headers: {
      "content-type": "application/json",
      "user-agent": "ConferenceOS browser test",
      cookie: cookies.join("; "),
    },
  });
}

describe("page-view attribution tracking", () => {
  it("records a stored last touch without extending its cookie lifetime", async () => {
    const response = await POST(
      request({ path: "/events/demo" }, [
        "marketing-consent=granted",
        `${ATTRIBUTION_VISITOR_COOKIE}=visitor-1`,
        `${ATTRIBUTION_FIRST_COOKIE}=${encodeUtmTouch({ source: "newsletter" })}`,
        `${ATTRIBUTION_LAST_COOKIE}=${encodeUtmTouch({ source: "linkedin", medium: "social" })}`,
      ]),
    );

    expect(response.status).toBe(204);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(mocks.pageViewCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        visitorId: "visitor-1",
        utmSource: "linkedin",
        utmMedium: "social",
      }),
    });
  });

  it("refreshes first and last cookies only for a new UTM touch", async () => {
    const response = await POST(
      request(
        {
          path: "/events/demo",
          utm: { source: "google", medium: "cpc", campaign: "launch" },
        },
        [
          "marketing-consent=granted",
          `${ATTRIBUTION_VISITOR_COOKIE}=visitor-1`,
          `${ATTRIBUTION_FIRST_COOKIE}=${encodeUtmTouch({ source: "newsletter" })}`,
        ],
      ),
    );

    const setCookie = response.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${ATTRIBUTION_FIRST_COOKIE}=`);
    expect(setCookie).toContain(`${ATTRIBUTION_LAST_COOKIE}=`);
    expect(mocks.pageViewCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        utmSource: "google",
        utmMedium: "cpc",
        utmCampaign: "launch",
      }),
    });
  });

  it("persists allowlisted click-ID keys from the track body", async () => {
    const response = await POST(
      request(
        {
          path: "/events/demo/c/ops",
          eventSlug: "demo",
          clickIds: { gclid: "Cjw123", fbclid: "IwAR456", keyword: "ai+conf" },
        },
        [
          "marketing-consent=granted",
          `${ATTRIBUTION_VISITOR_COOKIE}=visitor-1`,
        ],
      ),
    );

    expect(response.status).toBe(204);
    expect(mocks.pageViewCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        visitorId: "visitor-1",
        path: "/events/demo/c/ops",
        gclid: "Cjw123",
        fbclid: "IwAR456",
        keyword: "ai+conf",
      }),
    });
  });
});

describe("first-party tracking consent (#529)", () => {
  it.each([undefined, "denied", "yes", "GRANTED", "", "%67ranted", "granted%20", "granted; marketing-consent=denied", "denied; marketing-consent=granted", "granted; marketing-consent", '"granted"'])(
    "records nothing and sets no identifier without an explicit grant (%s)",
    async (choice) => {
      const response = await POST(
        request(
          {
            path: "/events/demo",
            eventSlug: "demo",
            referrer: "https://search.example/",
            utm: { source: "search" },
            clickIds: {
              gclid: "click-test",
              fbclid: "social-test",
              msclkid: "search-test",
            },
          },
          choice === undefined ? [] : [`marketing-consent=${choice}`],
        ),
      );
      expect(response.status).toBe(204);
      expect(response.headers.get("set-cookie")).toBeNull();
      expect(mocks.pageViewCreate).not.toHaveBeenCalled();
      expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    },
  );

  it("preserves dormant attribution without reading a tracking body while undecided", async () => {
    const req = request({ path: "/events/demo" }, ["cos_vid=old", "cos_utm_first=old", "cos_utm_last=old"]);
    const body = vi.spyOn(req, "json");
    const response = await POST(req);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(body).not.toHaveBeenCalled();
    expect(mocks.pageViewCreate).not.toHaveBeenCalled();
  });
  it("stops on the next request after withdrawal, even with an old visitor cookie", async () => {
    await POST(
      request({ path: "/events/demo", clickIds: { gclid: "click-test" } }, [
        "marketing-consent=granted",
      ]),
    );
    expect(mocks.pageViewCreate).toHaveBeenCalledTimes(1);
    const response = await POST(
      request(
        { path: "/events/demo/register", clickIds: { gclid: "new-click" } },
        [
          "marketing-consent=denied",
          `${ATTRIBUTION_VISITOR_COOKIE}=old-visitor`,
        ],
      ),
    );
    expect(mocks.pageViewCreate).toHaveBeenCalledTimes(1);
    expect(response.headers.get("set-cookie")).toContain("cos_vid=;");
    expect(response.headers.get("set-cookie")).toContain(
      "Expires=Thu, 01 Jan 1970",
    );
  });
});
