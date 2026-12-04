/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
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
        "__Host-cos_consent=granted",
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
          "__Host-cos_consent=granted",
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
          "__Host-cos_consent=granted",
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
  it.each([undefined, "denied", "yes", "GRANTED", "", "%67ranted", "granted%20", "granted; __Host-cos_consent=denied", "denied; __Host-cos_consent=granted", "granted; __Host-cos_consent", '"granted"'])(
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
          choice === undefined ? [] : [`__Host-cos_consent=${choice}`],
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
        "__Host-cos_consent=granted",
      ]),
    );
    expect(mocks.pageViewCreate).toHaveBeenCalledTimes(1);
    const response = await POST(
      request(
        { path: "/events/demo/register", clickIds: { gclid: "new-click" } },
        [
          "__Host-cos_consent=denied",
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

it("starts fresh after accepting, without reusing pre-consent cookies (#529)", async () => {
  const response = await POST(request({ path: "/events/demo", utm: { source: "new" } }, [
    "__Host-cos_consent=granted", "__Host-cos_consent_reset=1", "cos_vid=legacy",
    `cos_utm_first=${encodeUtmTouch({ source: "legacy" })}`, "cos_ref=legacy", "cos_ref_counted=legacy",
  ]));
  expect(response).toBeInstanceOf(NextResponse);
  if (!(response instanceof NextResponse)) throw new Error("Tracking did not reset cookies");
  const visitor = response.cookies.get(ATTRIBUTION_VISITOR_COOKIE)?.value;
  expect(visitor).toBeTruthy();
  expect(visitor).not.toBe("legacy");
  expect(mocks.pageViewCreate.mock.calls[0][0].data.visitorId).toBe(visitor);
  expect(response.cookies.get(ATTRIBUTION_FIRST_COOKIE)?.value).toBe(encodeUtmTouch({ source: "new" }));
  expect(response.cookies.get("cos_ref")?.value).toBe("");
  expect(response.cookies.get("cos_ref_counted")?.value).toBe("");
  expect(response.cookies.get("__Host-cos_consent_reset")?.maxAge).toBe(0);
});
